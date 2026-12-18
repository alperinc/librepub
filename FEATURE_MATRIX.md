# Feature matrix

Status of every feature in the specification, and **how** it was verified.
A feature is marked ✅ only when an automated test exercises it.

| Mark | Meaning |
|---|---|
| ✅ | Built and covered by automated tests (named) |
| 🟡 | Built and working when checked by hand, or tested only against stubs/fixtures; the gap is stated |
| ⬜ | Not built |
| 🚫 | Deliberately not built |

Test locations: core `packages/core/test/*.test.ts` (138 tests), server
`packages/server/test/*.test.ts` (22), web `apps/web/test` (12), end-to-end
`e2e/*.spec.ts` (Playwright against the production build), independent
validation `scripts/epubcheck.mjs` (W3C EPUBCheck 5.3.0, 16 sample outputs),
OCR accuracy `scripts/ocr-benchmark.mjs`.

## Conversion

| From → to | Status | Verified by |
|---|---|---|
| TXT, Markdown, HTML, DOCX → EPUB 3 | ✅ | `convert.test.ts`, `convert-matrix.test.ts`; EPUBCheck; E2E (TXT → EPUB, no uploads) |
| EPUB 2 → EPUB 3 | ✅ | `modernize-metadata.test.ts`; EPUBCheck |
| MOBI / AZW3 → EPUB | 🟡 | `mobi.test.ts` round-trips, corruption and DRM cases; EPUBCheck. Only LibrePub-written files tested — no Kindle-generated files yet |
| EPUB → AZW3 (KF8), IR → MOBI 6 | 🟡 | Read back by LibrePub's own reader. Not yet opened in Kindle Previewer or on a device |
| EPUB → KEPUB | ✅ | `convert.test.ts`; EPUBCheck; E2E (server job) |
| EPUB → PDF (typesetter) | ✅ | `typeset.test.ts` (re-read with pdf.js, page rendering); E2E |
| EPUB → DOCX | ✅ | `convert-matrix.test.ts` (read back with the DOCX importer) |
| EPUB → TXT, Markdown, single-file HTML | ✅ | `convert.test.ts`, `convert-matrix.test.ts` |
| PDF → EPUB (digital) | ✅ | `pdf.test.ts` (headings, paragraphs, de-hyphenation, footnotes, images, columns, outline, headers/footers); EPUBCheck; E2E |
| PDF → TXT / Markdown | ✅ | `pdf.test.ts`, `convert-matrix.test.ts` |
| FB2, RTF, DjVu, KFX, AZW/Topaz | 🟡 detected only | `detect-image.test.ts`; the UI explains the format; no converter |

## PDF analysis and OCR

| Feature | Status | Verified by |
|---|---|---|
| Digital / scanned / mixed / blank page classification, garbled text, columns, headers, fonts, language | ✅ | `pdf.test.ts` |
| Page cleaning before OCR (grayscale, contrast, denoise, deskew, crop) | ✅ | `detect-image.test.ts`, `pdf.test.ts`; benchmark |
| Tesseract on the server (Turkish + English) | ✅ | `runtime.test.ts` (fake executable); OCR benchmark against the Docker image with real Tesseract 5.3.0: CER 0–0.65 % on four synthetic Turkish pages (`docs/ocr-benchmark.md`) |
| Turkish optimisation (tur+eng models, Turkish letters, OCR digit/letter fixes) | ✅ | benchmark; `restore.test.ts` |
| EasyOCR / PaddleOCR | 🟡 | Parsers and HTTP adapter tested with recorded responses (`ocr-engines.test.ts`). **Not run or measured** — no Python stack available |
| Tesseract.js in the browser (Turkish + English) | Built | e2e/ocr-local.spec.ts (static build, local recognition without API or external requests) |
| Engine comparison (CER/WER, confidence) | ✅ | `ocr-engines.test.ts`; used by the benchmark |
| Real-scan accuracy | ⬜ | Benchmark uses synthetic pages only |
| Novel PDF mode | Built | packages/core/test/novel.test.ts (numbered headings, dialogue, verse, quotations, Turkish word joins and notes) |
| Scanned page fixed layout | Built | packages/core/test/scan-layout.test.ts (one spine item per page, cover and viewport) |

## File loading

| Feature | Status | Verified by |
|---|---|---|
| Loading dialog and cancellation | Built | e2e/file-loading.spec.ts |
| Unavailable browser storage and invalid input recovery | Built | e2e/file-loading.spec.ts |

## Validation and repair

| Feature | Status | Verified by |
|---|---|---|
| Validator (~120 checks, 4 severities, fix ids) | ✅ | `build-validate.test.ts`, `epubcheck-regressions.test.ts` (each EPUBCheck error found became a check) |
| Repair: safe fixes automatically, risky fixes only when approved | ✅ | `repair.test.ts`; EPUBCheck on safe-only and all-fixes outputs; E2E (validator → repair hand-off, every risky box ticked, zero errors after) |
| Modernize (EPUB 2 → 3.3) | ✅ | `modernize-metadata.test.ts`; EPUBCheck |
| Optimizer (lossless images, CSS, duplicates, device profiles; risky steps opt-in) | ✅ | `optimize.test.ts`; EPUBCheck (Kobo profile); E2E |
| DRM detection and refusal | ✅ | `security.test.ts`, `mobi.test.ts`, E2E (EPUB). PDF DRM path: no encrypted-PDF fixture |
| DRM removal | 🚫 | Never built, by design |

## Editor (`/epub-editor`)

| Feature | Status | Verified by |
|---|---|---|
| Source editing (CodeMirror), live preview | ✅ | E2E |
| Add chapter, undo/redo, export with validation | ✅ | E2E; `book-session.test.ts`; EPUBCheck (EPUB 3 and EPUB 2 editor outputs) |
| Reorder/delete chapters, styles, images (insert, replace, cover), fonts, TOC editor, regex find/replace, history | 🟡 | `book-session.test.ts` covers the operations; the panels were checked by hand in the browser, no E2E per panel |
| Visual (WYSIWYG) editing | 🟡 | Checked by hand; disabled for chapters with scripts or forms; no automated test |
| Metadata editor (title, authors, series, language, identifiers, subjects, cover; Open Library lookup on request) | ✅ | `modernize-metadata.test.ts`; EPUBCheck; E2E. Open Library lookup checked by hand only |

## Reader (`/epub-reader`)

| Feature | Status | Verified by |
|---|---|---|
| Opens EPUB, paged navigation, search, progress kept after reload | ✅ | E2E (desktop) |
| Mobile layout, Turkish UI | ✅ | E2E (Pixel 7 profile) |
| Hostile content cannot run or load anything | ✅ | E2E (`security-seo.spec.ts`) |
| Themes, font and size, line height, scroll mode, TOC, bookmarks, full screen, keyboard and touch | 🟡 | Built; no automated test for each control |

## Restoration

| Feature | Status | Verified by |
|---|---|---|
| Deterministic rules (19), Turkish profile, accept/reject per change | ✅ | `restore.test.ts`; EPUBCheck; E2E |
| AI restoration (OpenAI-compatible, Qwen, Ollama), off by default, consent per job, guardrails | 🟡 | `ai-restore.test.ts` against a stubbed HTTP service (OpenAI and Ollama formats); the server refuses without consent (even with a provider configured) and when no provider is configured (`api.test.ts`). **Not run against live providers**; the server route has no end-to-end test with a configured provider |

## Batch and server

| Feature | Status | Verified by |
|---|---|---|
| Batch conversion / validation / repair → ZIP | ✅ | E2E |
| Job API, queue, worker threads, limits, timeout, cancel, temp cleanup, tokens | ✅ | `api.test.ts`, `runtime.test.ts`; E2E (KEPUB job incl. DELETE) |
| UI shows where each file is processed (browser / server) | ✅ | E2E (no uploads for browser tools; server job shows its route) |
| Static hosting of the studio by the server | ✅ | `static.test.ts`; E2E runs against it |
| Docker image (read-only, no capabilities, Tesseract) | ✅ by hand | Built and run; the OCR benchmark ran against it. No CI job yet |
| Load / throughput | ⬜ | Not load-tested |

## Site, SEO, i18n

| Feature | Status | Verified by |
|---|---|---|
| English and Turkish pages, tool pages for every slug in the spec | ✅ | Build (35 pages); E2E |
| Canonical, hreflang, sitemap, robots, Open Graph, JSON-LD, 404 | ✅ | E2E (`security-seo.spec.ts`) |
| CSP, frame-ancestors, security headers | ✅ | E2E; `static.test.ts` |
| Light and dark themes | 🟡 | Built; checked by hand |
| Engine messages (validator findings, warnings) in Turkish | ⬜ | Shown in English in the Turkish interface |

## Compliance

| Requirement | Status | Verified by |
|---|---|---|
| Never overwrite the original | ✅ | Every result is a new download; E2E checks new file names |
| Permissive dependencies only | ✅ | `npm run licenses` |
| No books used for AI training, no unnecessary personal data | ✅ by design | No analytics, accounts or cookies; see SECURITY.md |


