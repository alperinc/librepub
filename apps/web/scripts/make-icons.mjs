/**
 * Draws public/favicon.png (64 px), public/apple-touch-icon.png (180 px) and
 * public/og.png (1200×630) in the "Sarı Sinyal" identity: the open-book mark
 * (same geometry as src/components/Logo.astro) and text set in the bundled
 * Archivo / JetBrains Mono fonts, rasterised here with an anti-aliased
 * scanline filler and written with the core PNG encoder. No image library,
 * no network. Run: npm run icons -w @librepub/web
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fontkit from '@pdf-lib/fontkit';
import { encodePng } from '@librepub/core';

const require = createRequire(import.meta.url);
const pub = (p) => fileURLToPath(new URL(`../public/${p}`, import.meta.url));
const fontFile = (pkg, file) => readFileSync(require.resolve(`@fontsource/${pkg}/files/${file}`));

const INK = [0x0b, 0x0b, 0x0b];
const PAPER = [0xff, 0xff, 0xff];
const SIGNAL = [0xff, 0xd6, 0x0a];

// ——— Geometry ———————————————————————————————————————————————

/** Flattens a cubic Bézier into points (excluding the start point). */
function cubic(p0, p1, p2, p3, steps = 24) {
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

function quad(p0, p1, p2, steps = 12) {
  return cubic(p0, [p0[0] + (2 / 3) * (p1[0] - p0[0]), p0[1] + (2 / 3) * (p1[1] - p0[1])], [p2[0] + (2 / 3) * (p1[0] - p2[0]), p2[1] + (2 / 3) * (p1[1] - p2[1])], p2, steps);
}

/** Turns path commands ({ command, args } as fontkit gives them) into closed polygons. */
function polygons(commands, map) {
  const polys = [];
  let cur = null;
  let last = [0, 0];
  for (const { command, args } of commands) {
    if (command === 'moveTo') {
      if (cur && cur.length > 2) polys.push(cur);
      last = [args[0], args[1]];
      cur = [map(last)];
    } else if (command === 'lineTo') {
      last = [args[0], args[1]];
      cur.push(map(last));
    } else if (command === 'quadraticCurveTo') {
      const pts = quad(last, [args[0], args[1]], [args[2], args[3]]);
      for (const p of pts) cur.push(map(p));
      last = [args[2], args[3]];
    } else if (command === 'bezierCurveTo') {
      const pts = cubic(last, [args[0], args[1]], [args[2], args[3]], [args[4], args[5]]);
      for (const p of pts) cur.push(map(p));
      last = [args[4], args[5]];
    } else if (command === 'closePath') {
      if (cur && cur.length > 2) polys.push(cur);
      cur = null;
    }
  }
  if (cur && cur.length > 2) polys.push(cur);
  return polys;
}

const area = (poly) => poly.reduce((s, [x, y], i) => {
  const [x2, y2] = poly[(i + 1) % poly.length];
  return s + x * y2 - x2 * y;
}, 0);
/** Same orientation for every piece, so overlapping pieces add up under the non-zero rule. */
const oriented = (poly) => (area(poly) < 0 ? poly.slice().reverse() : poly);

/** Stroke of an open or closed polyline as a union of quads and round joints. */
function stroke(points, width, { closed = false, cap = 'round' } = {}) {
  const r = width / 2;
  const pts = points.slice();
  const pieces = [];
  const segs = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segs; i++) {
    let a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (!len) continue;
    const ux = dx / len, uy = dy / len;
    if (!closed && cap === 'square') {
      if (i === 0) a = [a[0] - ux * r, a[1] - uy * r];
      if (i === segs - 1) b = [b[0] + ux * r, b[1] + uy * r];
    }
    const nx = -uy * r, ny = ux * r;
    pieces.push(oriented([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]));
  }
  const joints = closed ? pts : cap === 'round' ? pts : pts.slice(1, -1);
  for (const [cx, cy] of joints) {
    const circle = [];
    for (let k = 0; k < 20; k++) circle.push([cx + r * Math.cos((k / 20) * 2 * Math.PI), cy + r * Math.sin((k / 20) * 2 * Math.PI)]);
    pieces.push(oriented(circle));
  }
  return pieces;
}

// ——— Raster ————————————————————————————————————————————————

function canvas(w, h, bg) {
  const data = new Float32Array(w * h * 4);
  if (bg) for (let i = 0; i < w * h; i++) data.set([...bg, 255], i * 4);
  return { w, h, data };
}

/** Non-zero fill with exact horizontal coverage and 16 sub-rows per pixel. */
function fill(cv, polys, color, alpha = 1) {
  const SS = 16;
  const edges = [];
  let minY = Infinity, maxY = -Infinity;
  for (const poly of polys)
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (a[1] === b[1]) continue;
      edges.push(a[1] < b[1] ? [a[0], a[1], b[0], b[1], 1] : [b[0], b[1], a[0], a[1], -1]);
      minY = Math.min(minY, a[1], b[1]);
      maxY = Math.max(maxY, a[1], b[1]);
    }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(cv.h - 1, Math.ceil(maxY));
  const cover = new Float32Array(cv.w + 1);
  for (let y = y0; y <= y1; y++) {
    cover.fill(0);
    for (let s = 0; s < SS; s++) {
      const sy = y + (s + 0.5) / SS;
      const xs = [];
      for (const [ax, ay, bx, by, d] of edges) if (sy >= ay && sy < by) xs.push([ax + ((sy - ay) / (by - ay)) * (bx - ax), d]);
      xs.sort((p, q) => p[0] - q[0]);
      let wind = 0;
      for (let i = 0; i < xs.length - 1; i++) {
        wind += xs[i][1];
        if (!wind) continue;
        const l = Math.max(0, xs[i][0]), r = Math.min(cv.w, xs[i + 1][0]);
        if (r <= l) continue;
        const li = Math.floor(l), ri = Math.floor(r);
        if (li === ri) cover[li] += (r - l) / SS;
        else {
          cover[li] += (li + 1 - l) / SS;
          for (let x = li + 1; x < ri; x++) cover[x] += 1 / SS;
          if (ri < cv.w) cover[ri] += (r - ri) / SS;
        }
      }
    }
    for (let x = 0; x < cv.w; x++) {
      const a = Math.min(1, cover[x]) * alpha;
      if (!a) continue;
      const o = (y * cv.w + x) * 4;
      const da = cv.data[o + 3] / 255;
      const oa = a + da * (1 - a);
      for (let c = 0; c < 3; c++) cv.data[o + c] = (color[c] * a + cv.data[o + c] * da * (1 - a)) / (oa || 1);
      cv.data[o + 3] = oa * 255;
    }
  }
}

const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

function png(cv) {
  const out = new Uint8ClampedArray(cv.data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(cv.data[i]);
  return encodePng(out, cv.w, cv.h, 4, 9);
}

// ——— Mark and type ———————————————————————————————————————————

const LEFT = [['moveTo', 3, 5.5], ['lineTo', 3, 26], ['bezierCurveTo', 8.6, 24.4, 14, 25.1, 19, 28.3], ['lineTo', 19, 7.6], ['bezierCurveTo', 14, 4.3, 8.6, 3.6, 3, 5.5], ['closePath']];
const RIGHT = [['moveTo', 21, 7.6], ['lineTo', 21, 28.3], ['bezierCurveTo', 26, 25.1, 31.4, 24.4, 37, 26], ['lineTo', 37, 5.5], ['bezierCurveTo', 31.4, 3.6, 26, 4.3, 21, 7.6], ['closePath']];
const cmds = (list) => list.map(([command, ...args]) => ({ command, args }));

/** The book mark in its 40×30 box, drawn at (x, y) with the given scale. */
function mark(cv, x, y, k, { page = INK, fillRight = SIGNAL } = {}) {
  const map = ([px, py]) => [x + px * k, y + py * k];
  const left = polygons(cmds(LEFT), map)[0];
  const right = polygons(cmds(RIGHT), map)[0];
  fill(cv, [right], fillRight);
  fill(cv, stroke(left, 2.6 * k, { closed: true }), page);
  fill(cv, stroke(right, 2.6 * k, { closed: true }), page);
}

const archivo = (w) => fontkit.create(fontFile('archivo', `archivo-latin-${w}-normal.woff`));
const mono = fontkit.create(fontFile('jetbrains-mono', 'jetbrains-mono-latin-500-normal.woff'));

/** Sets text with its baseline at y; returns the advance width in pixels. */
function text(cv, font, str, x, y, size, color, tracking = 0, measureOnly = false) {
  const k = size / font.unitsPerEm;
  const run = font.layout(str);
  let pen = x;
  const polys = [];
  run.glyphs.forEach((g, i) => {
    const gx = pen + run.positions[i].xOffset * k;
    if (!measureOnly) polys.push(...polygons(g.path.commands, ([px, py]) => [gx + px * k, y - py * k]));
    pen += run.positions[i].xAdvance * k + tracking * size;
  });
  if (!measureOnly && polys.length) fill(cv, polys, color);
  return pen - x - tracking * size;
}

function arrow(cv, x, y, s, color) {
  const map = ([px, py]) => [x + (px / 24) * s, y + (py / 24) * s];
  const w = (2.6 / 24) * s;
  fill(cv, [...stroke([map([3, 12]), map([19, 12])], w, { cap: 'square' }), ...stroke([map([13, 5]), map([20, 12]), map([13, 19])], w, { cap: 'square' })], color);
}

// ——— Icons ————————————————————————————————————————————————

/** Signal-yellow square with the mark in ink: legible on light and dark tabs alike. */
function icon(size, pad) {
  const cv = canvas(size, size, SIGNAL);
  const k = (size - pad * 2) / 40;
  mark(cv, pad, (size - 30 * k) / 2 - 0.4 * k, k, { page: INK, fillRight: INK });
  return png(cv);
}
writeFileSync(pub('favicon.png'), icon(64, 6));
writeFileSync(pub('apple-touch-icon.png'), icon(180, 26));

// ——— Social image ————————————————————————————————————————————

{
  const W = 1200, H = 630, M = 72;
  const cv = canvas(W, H, PAPER);
  const black = archivo(900), bold = archivo(800), semi = archivo(700);

  // Masthead: mark, wordmark, mono meta, ink rule.
  mark(cv, M, 58, 1.5);
  // Wordmark LIBR + EPUB, the format on a signal block (as in the site header).
  const wx = M + 74 + text(cv, bold, 'LIBR', M + 74, 92, 30, INK, 0.14) + 0.14 * 30;
  const we = text(cv, bold, 'EPUB', 0, 0, 30, INK, 0.14, true);
  fill(cv, [rect(wx - 0.02 * 30, 92 - 0.82 * 30, we + 0.32 * 30, 30 * 1.02)], SIGNAL);
  text(cv, bold, 'EPUB', wx + 0.14 * 30, 92, 30, INK, 0.14);
  const meta = 'OPEN SOURCE · IN YOUR BROWSER';
  text(cv, mono, meta, W - M - text(cv, mono, meta, 0, 0, 18, INK, 0.02, true), 89, 18, INK, 0.02);
  fill(cv, [rect(M, 126, W - 2 * M, 4)], INK);

  // The pair, set large.
  // Sized so PDF, the arrow box and EPUB fill the measure exactly.
  const base = 392, gap = 0.16, boxK = 0.63;
  const unit = text(cv, black, 'PDF', 0, 0, 100, INK, -0.05, true) + text(cv, black, 'EPUB', 0, 0, 100, INK, -0.05, true);
  const size = Math.min(210, ((W - 2 * M) / (unit / 100 + 2 * gap + boxK)));
  const wPdf = text(cv, black, 'PDF', 0, 0, size, INK, -0.05, true);
  text(cv, black, 'PDF', M - size * 0.03, base, size, INK, -0.05);
  const box = size * boxK, bx = M + wPdf + size * gap, by = base - box - size * 0.09;
  fill(cv, [rect(bx, by, box, box)], SIGNAL);
  arrow(cv, bx + box * 0.2, by + box * 0.2, box * 0.6, INK);
  text(cv, black, 'EPUB', bx + box + size * gap, base, size, INK, -0.05);
  text(cv, mono, 'SOURCE', M, base + 40, 18, INK, 0.02);
  text(cv, mono, 'TARGET', bx + box + size * gap + size * 0.03, base + 40, 18, INK, 0.02);

  // Signal band with the verbs.
  fill(cv, [rect(0, 488, W, H - 488)], SIGNAL);
  fill(cv, [rect(0, 488, W, 4)], INK);
  text(cv, semi, 'CONVERT · VALIDATE · REPAIR · EDIT · READ', M, 570, 34, INK, 0.08);

  writeFileSync(pub('og.png'), png(cv));
}
console.log('icons written');
