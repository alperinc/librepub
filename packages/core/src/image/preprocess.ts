/**
 * Image pre-processing for OCR, on plain RGBA/gray buffers so it runs in a
 * browser worker and in Node alike: grayscale, contrast stretch, median
 * denoise, Otsu binarisation, skew estimation and correction, and content
 * (margin) detection.
 */

export interface RasterImage {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel. */
  data: Uint8ClampedArray | Uint8Array;
}

export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export function toGray(img: RasterImage): GrayImage {
  const n = img.width * img.height;
  const out = new Uint8Array(n);
  const d = img.data;
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3] / 255;
    // Rec. 601 luma, composited on white.
    const y = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    out[i] = Math.round(y * a + 255 * (1 - a));
  }
  return { width: img.width, height: img.height, data: out };
}

export function grayToRgba(g: GrayImage): RasterImage {
  const out = new Uint8ClampedArray(g.width * g.height * 4);
  for (let i = 0; i < g.data.length; i++) {
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = g.data[i];
    out[i * 4 + 3] = 255;
  }
  return { width: g.width, height: g.height, data: out };
}

export function histogram(g: GrayImage): Uint32Array {
  const h = new Uint32Array(256);
  for (let i = 0; i < g.data.length; i++) h[g.data[i]]++;
  return h;
}

/** Stretch the 1st–99th percentile range to 0–255. */
export function stretchContrast(g: GrayImage, lowPct = 0.01, highPct = 0.99): GrayImage {
  const h = histogram(g);
  const n = g.data.length;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let i = 0; i < 256; i++) {
    acc += h[i];
    if (acc >= n * lowPct) {
      lo = i;
      break;
    }
  }
  acc = 0;
  for (let i = 255; i >= 0; i--) {
    acc += h[i];
    if (acc >= n * (1 - highPct)) {
      hi = i;
      break;
    }
  }
  if (hi - lo < 10) return g;
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.max(0, Math.min(255, Math.round(((i - lo) * 255) / (hi - lo))));
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = lut[g.data[i]];
  return { width: g.width, height: g.height, data: out };
}

/** 3×3 median filter (removes salt-and-pepper scan noise). */
export function medianDenoise(g: GrayImage): GrayImage {
  const { width: w, height: h, data } = g;
  const out = new Uint8Array(data.length);
  const win = new Uint8Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          win[k++] = data[yy * w + xx];
        }
      }
      win.sort();
      out[y * w + x] = win[4];
    }
  }
  return { width: w, height: h, data: out };
}

/** Otsu's threshold. */
export function otsuThreshold(g: GrayImage): number {
  const h = histogram(g);
  const total = g.data.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * h[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += h[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * h[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

export function binarize(g: GrayImage, threshold = otsuThreshold(g)): GrayImage {
  const out = new Uint8Array(g.data.length);
  for (let i = 0; i < g.data.length; i++) out[i] = g.data[i] > threshold ? 255 : 0;
  return { width: g.width, height: g.height, data: out };
}

function downscale(g: GrayImage, maxSide: number): GrayImage {
  const s = Math.min(1, maxSide / Math.max(g.width, g.height));
  if (s >= 1) return g;
  const w = Math.max(1, Math.round(g.width * s));
  const h = Math.max(1, Math.round(g.height * s));
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(g.height - 1, Math.floor(y / s));
    for (let x = 0; x < w; x++) out[y * w + x] = g.data[sy * g.width + Math.min(g.width - 1, Math.floor(x / s))];
  }
  return { width: w, height: h, data: out };
}

/**
 * Estimate page skew in degrees (positive = text rises to the right) by
 * maximising the variance of horizontal projection profiles of dark pixels.
 */
export function estimateSkew(g: GrayImage, maxAngle = 5, step = 0.25): number {
  const small = downscale(g, 1000);
  const t = otsuThreshold(small);
  const pts: [number, number][] = [];
  for (let y = 0; y < small.height; y++) for (let x = 0; x < small.width; x++) if (small.data[y * small.width + x] <= t) pts.push([x, y]);
  if (pts.length < 100) return 0;
  // Subsample for speed.
  const sample = pts.length > 40000 ? pts.filter((_, i) => i % Math.ceil(pts.length / 40000) === 0) : pts;
  let bestAngle = 0;
  let bestScore = -1;
  const bins = new Float64Array(small.height * 2 + 10);
  for (let a = -maxAngle; a <= maxAngle + 1e-9; a += step) {
    const tan = Math.tan((a * Math.PI) / 180);
    bins.fill(0);
    for (const [x, y] of sample) {
      const yy = Math.round(y - x * tan) + small.height;
      if (yy >= 0 && yy < bins.length) bins[yy]++;
    }
    let mean = 0;
    for (let i = 0; i < bins.length; i++) mean += bins[i];
    mean /= bins.length;
    let v = 0;
    for (let i = 0; i < bins.length; i++) v += (bins[i] - mean) * (bins[i] - mean);
    if (v > bestScore) {
      bestScore = v;
      bestAngle = a;
    }
  }
  return Math.round(bestAngle * 100) / 100;
}

/** Rotate by `degrees` (counter-clockwise positive) around the centre, bilinear, white background. */
export function rotate(g: GrayImage, degrees: number): GrayImage {
  if (Math.abs(degrees) < 0.05) return g;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const { width: w, height: h, data } = g;
  const out = new Uint8Array(w * h).fill(255);
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const sx = cos * dx - sin * dy + cx;
      const sy = sin * dx + cos * dy + cy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) continue;
      const fx = sx - x0;
      const fy = sy - y0;
      const i = y0 * w + x0;
      const v = data[i] * (1 - fx) * (1 - fy) + data[i + 1] * fx * (1 - fy) + data[i + w] * (1 - fx) * fy + data[i + w + 1] * fx * fy;
      out[y * w + x] = Math.round(v);
    }
  }
  return { width: w, height: h, data: out };
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Bounding box of the content (dark pixels), ignoring thin scanner borders. */
export function contentBox(g: GrayImage, padding = 0.01): Box {
  const t = Math.min(200, otsuThreshold(g));
  const { width: w, height: h, data } = g;
  const rowDark = new Uint32Array(h);
  const colDark = new Uint32Array(w);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[y * w + x] <= t) {
        rowDark[y]++;
        colDark[x]++;
      }
  // A row/column that is almost entirely dark is a scanner edge, not content.
  const isContentRow = (y: number) => rowDark[y] > 0 && rowDark[y] < w * 0.9;
  const isContentCol = (x: number) => colDark[x] > 0 && colDark[x] < h * 0.9;
  let top = 0;
  while (top < h && !isContentRow(top)) top++;
  let bottom = h - 1;
  while (bottom > top && !isContentRow(bottom)) bottom--;
  let left = 0;
  while (left < w && !isContentCol(left)) left++;
  let right = w - 1;
  while (right > left && !isContentCol(right)) right--;
  if (top >= bottom || left >= right) return { x: 0, y: 0, width: w, height: h };
  const px = Math.round(w * padding);
  const py = Math.round(h * padding);
  const x = Math.max(0, left - px);
  const y = Math.max(0, top - py);
  return { x, y, width: Math.min(w, right + px) - x, height: Math.min(h, bottom + py) - y };
}

export function crop(g: GrayImage, b: Box): GrayImage {
  const out = new Uint8Array(b.width * b.height);
  for (let y = 0; y < b.height; y++) out.set(g.data.subarray((b.y + y) * g.width + b.x, (b.y + y) * g.width + b.x + b.width), y * b.width);
  return { width: b.width, height: b.height, data: out };
}

export interface PreprocessOptions {
  denoise?: boolean;
  contrast?: boolean;
  deskew?: boolean;
  crop?: boolean;
  binarize?: boolean;
}

export interface PreprocessResult {
  image: GrayImage;
  skew: number;
  box: Box | null;
  steps: string[];
}

export function preprocessForOcr(img: RasterImage, opts: PreprocessOptions = {}): PreprocessResult {
  const o = { denoise: true, contrast: true, deskew: true, crop: true, binarize: false, ...opts };
  const steps: string[] = ['grayscale'];
  let g = toGray(img);
  if (o.contrast) {
    g = stretchContrast(g);
    steps.push('contrast');
  }
  if (o.denoise) {
    g = medianDenoise(g);
    steps.push('denoise');
  }
  let skew = 0;
  if (o.deskew) {
    skew = estimateSkew(g);
    if (Math.abs(skew) >= 0.2) {
      g = rotate(g, skew);
      steps.push(`deskew ${skew}°`);
    }
  }
  let box: Box | null = null;
  if (o.crop) {
    box = contentBox(g);
    if (box.width < g.width || box.height < g.height) {
      g = crop(g, box);
      steps.push('crop margins');
    }
  }
  if (o.binarize) {
    g = binarize(g);
    steps.push('binarize');
  }
  return { image: g, skew, box, steps };
}
