# OCR engines

LibrePub reads scanned pages through one engine-neutral contract, so the
PDF importer, the restoration rules and the comparison tools do not care
which engine produced the text.

```ts
type OcrFunction = (image: RasterImage /* RGBA */, ctx: { page; language; signal? }) => Promise<OcrPageResult>;
// OcrPageResult = { engine, confidence (0–1, mean of words), lines: [{ words: [{ text, x, y, w, h, confidence }] }], ms? }
```

Code: `packages/core/src/ocr/types.ts` (contract), `packages/core/src/ocr/engines.ts`
(adapters, parsers, comparison), `packages/core/src/image/preprocess.ts`
(pre-processing), `packages/core/src/pdf/pdf.ts` (`pdfToIr({ ocr })`, `ocrToRuns`).

## Engines

| | tesseract.js | Tesseract CLI | EasyOCR | PaddleOCR |
|---|---|---|---|---|
| Runs | browser (WebAssembly) or Node | server, `tesseract` 5.x binary | server sidecar (Python, PyTorch) | server sidecar (Python, PaddlePaddle) |
| Licence | Apache-2.0 | Apache-2.0 | Apache-2.0 | Apache-2.0 |
| Turkish | `tur` traineddata | `tur` traineddata | language code `tr` | Latin-script recognition model, `lang="tr"` (check the version you deploy) |
| LibrePub adapter | `tesseractJsOcr(worker)` | `buildTesseractArgs()` + `parseTesseractTsv()` | `httpOcr({ engine: 'easyocr' })`, `parseEasyOcr()` | `httpOcr({ engine: 'paddleocr' })`, `parsePaddleOcr()` |
| Where the page goes | stays on the device | stays on the server | stays on the server (sidecar on 127.0.0.1) | same |
| Weight | language data downloaded once per browser (self-hosted) | small native binary | large (PyTorch, models) | large (PaddlePaddle, models) |

Default choice: tesseract.js in the browser, so a scan never has to leave
the user's device. The Tesseract CLI is the server default. EasyOCR and
PaddleOCR are optional sidecars that an operator can enable.

### tesseract.js

The caller creates the worker with **self-hosted** worker, core and
language files; no CDN is used, for privacy and the Content-Security-Policy:

```ts
const worker = await createWorker(tesseractLanguages('tr'), 1, { workerPath, corePath, langPath });
const ocr = tesseractJsOcr(worker);           // OcrFunction
await pdfToIr(bytes, { ocr, language: 'tr' });
```

The worker's languages are fixed when it is created. The adapter encodes
the page as PNG, asks for the `blocks` output and falls back to the `words`
or `tsv` output of older versions.

### Tesseract CLI

`buildTesseractArgs(imagePath, 'tur+eng', { psm, oem, dpi })` returns the
argument array for `tesseract <image> stdout -l <langs> --psm N --oem N tsv`.
The language list, the path and the numbers are validated, so nothing can
be read as an extra option. The server runs it with `execFile`, never a
shell, in a per-job temporary directory with a timeout and
`OMP_THREAD_LIMIT=1`. `parseTesseractTsv()` reads the output: level-5 rows
are words, confidences are divided by 100, and words are grouped by
block/paragraph/line.

### EasyOCR and PaddleOCR sidecars

Contract: `POST <url>?lang=<code>` with an `image/png` body. The sidecar
answers in the engine's native JSON:

- EasyOCR `readtext()`: `[[box, text, confidence], …]`, where `box` is four `[x, y]` points (objects with `bbox`/`text`/`confidence` are accepted too);
- PaddleOCR 2.x: `[[box, [text, score]], …]`, optionally one list per page;
- PaddleOCR 3.x: `{ rec_texts, rec_scores, rec_polys | rec_boxes }`, optionally under `res`.

Sidecar URLs come from the operator's configuration, never from users. They
listen on 127.0.0.1 only, and requests do not follow redirects.

## Pre-processing

`preprocessForOcr(image, options)` runs these steps (defaults in brackets):

1. grayscale;
2. contrast stretch between the 1st and 99th percentiles [on];
3. 3×3 median denoise [on];
4. deskew by projection-profile variance, ±5° in 0.25° steps [on];
5. crop to the content box, ignoring dark scanner edges [on];
6. Otsu binarisation [off, because LSTM engines usually read grayscale better].

Pages are rendered at 300 DPI by default (`ocrDpi`). The importer works
out the scale between pixels and PDF points, so text runs land at the right
place.

## Turkish

- Tesseract gets `tur+eng`: the English model helps with embedded English words and Latin abbreviations. Whether `tur` alone is better for purely Turkish books is one of the benchmark questions below.
- Typical recognition errors:
  - ı/i, İ/I, ş/s, ğ/g, ç/c, ö/o, ü/u;
  - "rn" read as "m";
  - 0/O and 1/l/I;
  - a space around the apostrophe before a suffix ("İstanbul ’da");
  - words split at line-end hyphens.
- The deterministic restoration (`src/restore/restore.ts`) handles these:

  | Error | Treatment |
  |---|---|
  | Apostrophe spacing | fixed (safe) |
  | Hyphenation | fixed automatically when the joined word occurs elsewhere in the book; otherwise proposed |
  | Digit/letter confusions (`ka1em`, `19O5`) | proposed |
  | Code-page damage (`ý`/`þ`/`ð`, `Ã§`/`Ä±`) | fixed, only with evidence from the same chapter |

  Diacritic confusions are *not* fixed by rules, because both spellings are often real words ("kır"/"kir", "sınır"/"sinir"). Fixing them needs context. The optional AI pass can supply it, but its output is only ever a proposal that passed the guardrails (`src/restore/ai.ts`).

## Confidence

Each word carries a 0–1 confidence, and each page carries the mean of its
words. The PDF import report counts the words below `lowConfidence` (default
0.7), and the studio highlights those pages for review. `ocrMetrics()` gives
the counts for one result.

## Comparing engines

`compareOcr(results, reference?)` computes the following for each engine:

- mean confidence;
- number of words, and of low-confidence words;
- processing time;
- CER and WER, when a reference transcription is given.

Engines are ranked by CER when there is a reference and by confidence
otherwise. The studio can run two engines on a sample page and show this
table before a long job starts.

### Measured results

**None yet.** No OCR engine is installed in the development environment
used so far. The adapters and parsers have been tested against fixtures
written in each engine's documented output format, but not against live
engines. This table stays empty until real runs fill it:

| Test set | Engine | CER | WER | s/page |
|---|---|---|---|---|
| — | — | — | — | — |

Benchmark plan:

1. **Synthetic Turkish pages with exact ground truth.**
   1. Typeset known public-domain Turkish text with LibrePub's own PDF typesetter (Literata, A5).
   2. Render the pages at 300 DPI.
   3. Degrade them: 0.5–3° skew, Gaussian noise, JPEG artefacts, low contrast, a darker scanner edge.
   4. Compare each engine (± pre-processing) against the source text.
2. **Real scans** of public-domain Turkish books, with hand-checked transcriptions of a few pages.
3. **Report**:
   - CER/WER per engine and per degradation;
   - `tur` against `tur+eng`;
   - the effect of each pre-processing step;
   - time and memory per page.
