# Roadmap

Phases follow the specification. A phase is done when its features are tested
(see FEATURE_MATRIX.md for the evidence per feature). Rule: core features come
before secondary ones.

## Done

| Phase | Scope | State |
|---|---|---|
| 0 | Research, architecture, clean-room reference analysis, docs | Done |
| 1 | ZIP/XML/EPUB foundations; converters for every format pair; PDF analysis and PDF → EPUB; EPUB → PDF typesetter; DOCX writer; native AZW3/MOBI writers | Done (Kindle formats need external checking, below) |
| 2 | Validator, repair engine (safe/risky), metadata, modernizer, optimizer | Done; every EPUBCheck error found became a check, a repair and a test |
| 3 | Deterministic restoration with a Turkish profile; OCR adapters and page cleaning; AI restoration with consent and guardrails | Done; live AI providers and EasyOCR/PaddleOCR not exercised |
| 4 | Web studio: tool pages, Web Worker engine, hand-off between tools, batch, server jobs with visible routing | Done |
| 5 | Editor (source, visual, chapters, TOC, images, fonts, find/replace, undo/redo, export) and reader | Done |
| 6 | Server queue and workers, static hosting, Docker, SEO, CSP, E2E, EPUBCheck harness, OCR benchmark | Done; no load test yet |

## Next — closing verification gaps

These are the items that stop features from being ✅. They come first.

1. **Kindle formats.** Open LibrePub's AZW3/MOBI output in Kindle Previewer and
   on a device; collect a small set of Kindle-generated, DRM-free files
   (public domain) as reader fixtures.
2. **Encrypted PDF fixture.** Produce one with a permissive tool (e.g. qpdf,
   Apache-2.0) at test time and cover the permission/DRM refusal path.
3. **Turkish engine messages.** Give validator findings, repair names and
   warnings message ids and translate them; today they are English in the
   Turkish UI.
4. **E2E for every editor panel and reader control** (reorder, images, fonts,
   TOC editor, find/replace, visual mode; themes, bookmarks, scroll mode,
   full screen).
5. **Real scans.** A public-domain Turkish scan set for the OCR benchmark, with
   ground truth.
6. **CI.** Unit, integration, E2E and EPUBCheck on every push; build the Docker
   image and run the OCR benchmark on it.
7. **Load test** of the job API (queue limits, memory caps under concurrency).

## Later

* tesseract.js wired into the studio for small scans without a server, behind a
  size limit and a clear "runs on your device" label.
* EasyOCR and PaddleOCR sidecar images and a measured comparison with
  Tesseract on the same benchmark.
* AI restoration tested against a local Ollama model in CI.
* FB2 and RTF importers (detected today, not converted).
* Fixed-layout EPUB support in the reader and editor.
* Accessibility audit (WCAG 2.2 AA) of the studio with assistive technology.
* PWA / offline install.

## Never

* DRM removal or circumvention.
* Using user books for AI training.
* Sending book content anywhere without explicit, per-job consent.
