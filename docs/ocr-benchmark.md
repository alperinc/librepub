# OCR benchmark

Measured on 2026-12-07 with `scripts/ocr-benchmark.mjs` against the production
Docker image (`docker build -t librepub:test .`, run read-only with
`--cap-drop ALL`).

## Method

* Original Turkish text written for the benchmark (four paragraphs, 77 words,
  every Turkish letter: ç ğ ı İ ö ş ü, upper and lower case).
* A real browser renders the text onto an A4 canvas at **200 dpi** in four
  variants. Each rendering becomes the only content of an image-only PDF page —
  no text layer, exactly like a scan.
* The PDF goes through the **real product path**: `POST /api/jobs` with
  `{ to: 'epub', ocr: true, language: 'tr' }`, the server queue, PDF import,
  page cleaning (`preprocessForOcr`: grayscale, contrast, median denoise,
  deskew, margin crop), **Tesseract 5.3.0** (`tur+eng`, Debian packages), layout
  reconstruction, EPUB build. The EPUB that comes back is converted to plain
  text and compared with the original.
* CER/WER are Levenshtein distances over characters/words, divided by the
  length of the original (`errorRates` in `@librepub/core`), after collapsing
  whitespace.

Reproduce:

```sh
docker build -t librepub:test .
docker run -d --rm -p 127.0.0.1:8099:8080 --read-only --tmpfs /tmp librepub:test
PW_CHANNEL=msedge node scripts/ocr-benchmark.mjs http://127.0.0.1:8099
```

Outputs (PDFs, PNGs, EPUBs, `ocr-benchmark.json` with recognised text) go to
`test-output/`.

## Results

| Variant | CER | WER | Time (whole job) |
|---|---:|---:|---:|
| serif 12 pt, clean | 0.16 % | 1.30 % | 2.2 s |
| sans 10 pt, clean | 0.00 % | 0.00 % | 1.9 s |
| serif 9 pt, clean | 0.65 % | 3.90 % | 2.2 s |
| serif 12 pt, skewed 1.5° + 6 % noise | 0.32 % | 1.30 % | 3.1 s |

Remaining errors, word by word:

* serif 12 / serif 9: `Ayşe` → `Ayşc` (e/c confusion in the serif face);
  at 9 pt also `şehrin` → `şchrın`, `sık` → `sik` (dotless ı lost at small size).
* noisy page: one noise speck read as a stray `.` — every word is correct.

## Before the fixes

The same benchmark run earlier on the same day, before two fixes, gave:

| Variant | CER |
|---|---:|
| serif 12 pt, clean | 0 % |
| sans 10 pt, clean | 13.75 % |
| serif 9 pt, clean | 16.5 % |
| serif 12 pt, skewed + noise | 97.4 % |

* Lines starting with accented capitals (`Öğretmenimiz`, `Kütüphanenin`) had
  slightly taller OCR boxes and were taken for headings; the TXT export
  upper-cases headings, which counted as errors. OCR line sizes now snap to the
  page's weighted median when they are within ±25 % of it
  (`ocrToRuns`, test in `ocr-engines.test.ts`).
* Scanned pages went to Tesseract raw. They are now cleaned first
  (`preprocessForOcr`, wired into PDF import; `ocrPreprocess: false` turns it
  off). The noisy, skewed page went from unreadable to 0.32 % CER.

## What was not measured

* **EasyOCR and PaddleOCR.** Adapters exist (`httpOcr`, `parseEasyOcr`, `parsePaddleOcr`; see
  `docs/ocr-engines.md`) and are tested with recorded responses, but neither
  engine was run here: both need a Python stack (PyTorch / PaddlePaddle) that is
  not part of the image and not installed on the benchmark machine. Any
  comparison with them in other documents comes from their published
  documentation, not from this benchmark.
* **tesseract.js in the browser.** The adapter exists in core but is not wired
  into the studio, so it was not benchmarked.
* **Real scans.** These are synthetic renderings with synthetic noise. Real
  scans (paper texture, bleed-through, curved pages, JPEG artefacts, old
  typefaces) will score worse; no public-domain Turkish scan set is bundled yet.
* **Multi-page throughput.** Each job is a single page.
