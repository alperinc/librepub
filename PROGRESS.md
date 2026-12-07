# LibrePub — Progress Log

This file is the hand-off point between work sessions. Read it first; then
FEATURE_MATRIX.md for per-feature status.

## How to resume

```powershell
cd D:\Github\alperinc\librepub
npm install
npm test            # core + server + web tests
npm run build
$env:PW_CHANNEL="msedge"; npm run test:e2e   # Playwright against the production build
npm run epubcheck   # W3C EPUBCheck via Java or Docker (Git Bash: MSYS_NO_PATHCONV=1)
npm run serve       # production server + studio at http://127.0.0.1:8080
npm run dev:web     # studio at http://localhost:4321
npm run dev:server  # API at http://localhost:8787
```

## Current state (2026-12-07)

### Done and tested
- Monorepo scaffold (npm workspaces, TypeScript 7, Vitest).
- `@librepub/core`:
  - hardened ZIP reader/writer (limits, traversal, lying headers, recovery);
  - safe XML layer (XXE / entity-expansion refusal) and HTML→XHTML recovery;
  - EPUB parsing (container, OPF, manifest, spine, nav, NCX, guide, DRM);
  - IR document model + EPUB 3.3 builder (nav, NCX, cover, notes, a11y metadata);
  - validator (~120 checks, 4 severities, fix ids);
  - multi-pass repair engine (safe/risky);
  - metadata reading/writing (EPUB 2 & 3, calibre series, cover replacement);
  - EPUB 2 → 3.3 modernizer.
  - converters: TXT, Markdown, HTML, DOCX → IR; EPUB → IR; IR/EPUB → TXT,
    Markdown (+zip), single-file HTML, KEPUB;
  - format detection by signature (EPUB, KEPUB, PDF, MOBI, AZW3, AZW/Topaz,
    KFX, DOCX, HTML, MD, TXT, FB2, RTF, DjVu, images) + suggested actions;
  - PDF (pdf.js): analysis (digital/scanned/mixed/blank, garbled text,
    permissions, outline, columns, headers/footers, fonts, language) and
    PDF → IR (reading order with column detection, header/footer and page
    number removal, headings by size/bold, paragraphs, de-hyphenation,
    footnote linking, image extraction with original JPEG bytes, outline
    chapters, injected OCR for scanned pages, page-image fallback);
    copy-forbidding and non-standard (DRM) security handlers are refused;
  - MOBI 6 / AZW3 (KF8) reader: PalmDB, PalmDOC + HUFF/CDIC, trailing
    entries, EXTH, INDX/CNCX, NCX chapters, filepos links, recindex images,
    KF8 skeleton/fragment rebuild, kindle:embed / kindle:pos resolution,
    DRM detection;
  - native writers: EPUB → AZW3 (KF8) and IR → MOBI 6;
  - PNG codec (decode/encode/lossless optimise) and OCR pre-processing
    (grayscale, contrast, median denoise, Otsu, deskew, margin crop);
  - PDF typesetter (IR/EPUB → PDF with pdf-lib + embedded Literata): A4/A5/
    B5/Letter/6×9/5×8, justification, Turkish syllable hyphenation, running
    heads, page numbers, TOC with page numbers, outline, internal links,
    two-way note links, lists, tables, JPEG/PNG images, cover and title page;
    verified by re-reading the output with pdf.js and by rendering pages;
  - DOCX writer (styles, headings, lists, footnotes, bookmarks for internal
    links, tables, images), verified by reading it back with the DOCX importer;
  - conversion dispatcher `convertBook()`: every supported source → EPUB,
    KEPUB, AZW3, MOBI, PDF, TXT, Markdown, HTML, DOCX, with safe repair of
    broken EPUB input, optional restoration, route and warnings;
  - EPUB optimizer: lossless PNG recompression, JPEG metadata removal (EXIF
    kept when it carries a rotation), duplicate merging, CSS minification,
    junk-file removal, ZIP recompression; risky steps (unused resources/CSS
    rules, font removal, downscaling through an injected resizer) are opt-in;
    device profiles; before/after sizes and validation;
  - text restoration (`src/restore`): 19 explicit rules with change records,
    safe/review risk, stable change ids, accept/reject by change or rule;
    Turkish profile (UTF-8/cp1252 mojibake incl. double encoding, Turkish
    code-page damage with evidence thresholds, dotted i, apostrophes before
    suffixes, hyphen joins checked against the book's own vocabulary), OCR
    digit/letter confusions, page-number paragraphs, broken paragraphs;
    works on the IR and in place on EPUB content documents;
  - text-quality scoring (explainable reasons) and a Myers token diff;
  - AI restoration (`src/restore/ai.ts`): OpenAI-compatible, Qwen
    (DashScope compatible mode) and Ollama; refuses to run without consent;
    sends only suspect paragraphs, without metadata; guardrails (length
    ±10 %, ≤15 % edits, numbers kept, no added/removed/rewritten words, no
    markup); word-level proposals applied only when accepted, inside the
    original inline formatting;
  - OCR adapters: tesseract.js worker wrapper, Tesseract CLI argument
    builder (validated, for execFile) and TSV parser, EasyOCR and PaddleOCR
    (2.x and 3.x) parsers, HTTP sidecar client, CER/WER engine comparison.
- Core tests (133 in 15 files, incl. 11 EPUBCheck regressions): build/validate, repair, security, modernize/
  metadata, converters and the full conversion matrix, PDF import (real PDFs
  generated with pdf-lib), PDF typesetting, DOCX, detection/PNG/
  preprocessing, MOBI/AZW3 round trips and corruption/DRM cases, optimizer,
  restoration (IR, plain text, EPUB in place), AI restoration against a
  stubbed service, OCR parsers/adapters.
- Server (packages/server, 22 tests incl. static hosting): Fastify API (POST /api/jobs, status,
  result download, cancel/delete, SSE progress, health, operations); job
  queue with global concurrency, per-client and queue limits; one worker
  thread per job with a memory cap, killed on timeout or cancel; per-job temp
  directories (uploads deleted when the job ends, results after a TTL, stale
  dirs removed at start-up); hashed bearer tokens, unknown or foreign jobs
  return 404; content-based format detection; rate limits; helmet/CSP;
  query strings never logged; Tesseract CLI runner (execFile, no shell,
  validated args, minimal environment, timeout); SSRF-guarded AI proxy that
  needs explicit consent. Also smoke-tested by hand: built server started,
  a TXT → EPUB job ran over real HTTP in a worker thread.

- Web studio (apps/web, Astro static + Preact islands, 35 pages EN/TR):
  every tool page from the spec; engine in a module Web Worker (pdf.js
  inside); hand-off between tools through IndexedDB; batch → ZIP; server
  jobs with upload progress, SSE status and deletion, with the route shown;
  validator → repair with approval for risky fixes (risky fixes uncovered
  by safe ones are listed up front via a dry run); optimizer; metadata
  editor with Open Library lookup on request; restoration with per-change
  review; reader (paged/scroll, themes, fonts, TOC, search, bookmarks,
  progress, full screen, touch); editor (CodeMirror source, visual mode,
  chapters, styles, images, fonts, TOC editor, regex find/replace,
  transactional undo/redo, export with validation). Build-time CSP with
  script hashes; SEO (canonical, hreflang, sitemap, robots, OG, JSON-LD,
  noindex 404); icons generated from /assets.
- Server serves the built studio (LIBREPUB_WEB_ROOT); Docker image (Node 24,
  Tesseract 5.3.0 tur+eng, non-root, read-only, cap-drop ALL) built and run.
- Independent validation: W3C EPUBCheck 5.3.0 on 16 samples from every
  pipeline — all pass (the safe-only repair sample keeps its expected,
  approval-only errors).
- E2E: 18 Playwright tests (desktop + Pixel 7) against the production build.
- OCR benchmark through the real server path (docs/ocr-benchmark.md):
  CER 0.16 %, 0.00 %, 0.65 %, 0.32 % on four synthetic Turkish pages
  (the skewed noisy page was 97.4 % before page cleaning was wired in).
- Docs: README, ARCHITECTURE, ROADMAP, FEATURE_MATRIX (status with evidence),
  SECURITY, THIRD_PARTY_LICENSES, docs/ocr-benchmark.md. Licence audit:
  112 shipped packages, all permissive.

### Known gaps (not yet verified externally)
- MOBI/AZW3 files have only been tested against LibrePub's own writer; they
  still need checking with real Kindle-generated files and on a device or
  Kindle Previewer. HUFF/CDIC is tested with a hand-built table only.
- No encrypted-PDF fixture yet (pdf-lib cannot encrypt): the
  permission/DRM refusal paths are untested.
- AI restoration is tested against a stubbed HTTP service that speaks the
  OpenAI and Ollama formats, not against live providers.
- OCR: Tesseract is measured (Docker image, synthetic pages only — no real
  scan set yet). EasyOCR and PaddleOCR are tested against recorded output
  formats only, never run (no Python here). tesseract.js is not wired into
  the studio.
- Server: not load-tested; no CI pipeline yet; the AI route is tested for
  refusal (no consent, no provider), not end to end with a stub provider.
- Validator findings, repair names and engine warnings are English in the
  Turkish interface.
- Editor panels other than source/new chapter/undo/export, and reader
  controls other than paging/search/progress, have no E2E test (checked by
  hand; operations unit-tested in apps/web/test).

### In progress / next
ROADMAP.md "Next — closing verification gaps", top to bottom.

## Checklist

- [x] Phase 0 — research, architecture, docs
- [x] Phase 1 — ZIP, XML, EPUB parse/build, IR
- [x] Phase 2 — validation, repair, metadata, modernization
- [x] Phase 1 — converters (TXT, MD, HTML, DOCX, MOBI/AZW3 → EPUB; EPUB → TXT/MD/HTML/KEPUB/AZW3/MOBI)
- [x] Phase 1 — PDF analysis + PDF → EPUB/TXT/MD
- [x] Phase 1 — EPUB → PDF typesetter, DOCX writer, convert dispatcher
- [x] Phase 2 — optimizer
- [x] Phase 3 — text restoration (rules, Turkish profile), OCR adapters, AI restoration (live engines/providers not yet exercised, see Known gaps)
- [x] Phase 6 (pulled forward) — server: Fastify API, job queue with workers, limits, cancel/timeout, Tesseract CLI runner, SSRF-guarded AI proxy
- [x] Phase 4 — web studio (E2E)
- [x] Phase 5 — editor, reader (E2E for core flows; see Known gaps)
- [x] Phase 6 — server static hosting, Docker, SEO, CSP, EPUBCheck harness, OCR benchmark (no load test, no CI yet)

## Session log

### Session 1 — 2026-12-07
- Analysed both reference projects (behaviour only; see docs/reference-analysis.md).
- Chose the TypeScript isomorphic architecture (ARCHITECTURE.md §3, §10).
- Built and tested the core engine through Phase 2.

### Session 2 — 2026-12-07
- PDF typesetter, DOCX writer, conversion dispatcher, optimizer.
- Text restoration (rules, Turkish profile, EPUB in place), AI restoration
  with consent and guardrails, OCR engine adapters; docs/ocr-engines.md.
- packages/server: API, queue, worker threads, limits, Tesseract runner,
  SSRF guard (14 tests). Fixed optimizeEpub crashing when an option was
  passed as undefined (regression test added).
- Next: the web studio (apps/web).

### Session 3 — 2026-12-07
- Web studio: all tool pages, Web Worker engine, batch, server jobs,
  reader, editor (BookSession with undo/redo), metadata editor; production
  build with CSP; server serves the static site.
- W3C EPUBCheck harness: fixed every error it found in core (NCX playOrder,
  doc-cover role, links to non-spine documents, obsolete elements, EPUB 2
  doctype, broken fragments) with validator checks, repairs and 11
  regression tests; editor's EPUB 2 chapter template.
- Playwright E2E (18 tests); fixed issues it found (repair list missing
  risky fixes uncovered later, stale preview on new chapter, Turkish
  letters in chapter file names).
- Docker image built and run with Tesseract; OCR benchmark; fixed OCR
  headings from accented capitals (size snapping) and wired page cleaning
  into PDF import.
- Server test: AI restoration is refused without explicit consent even
  with a provider configured.
- Wrote README, ROADMAP, FEATURE_MATRIX, SECURITY, THIRD_PARTY_LICENSES,
  docs/ocr-benchmark.md; root scripts test (all workspaces), test:e2e,
  serve, epubcheck, benchmark:ocr.
- Final run: 164 unit/integration tests, typecheck clean, 18/18 E2E,
  EPUBCheck 16/16.

### Session 4 — 2026-12-08
- New visual identity "Sarı Sinyal" (chosen from design concepts on a
  canvas): Archivo + JetBrains Mono (self-hosted, OFL-1.1) replace Literata
  and IBM Plex in the interface; white, ink and signal yellow tokens for
  light and dark; square ink-ruled components, drop-zone crop marks,
  numbered tool blocks, mono labels.
- Home hero rebuilt as a format picker (source/target over the nine formats
  core writes) that opens the real tool for the pair; the converter accepts a
  whitelisted `?to=` preset. Facts band with numbers backed by code (9
  formats, 14 tools, 120+ validator checks, 0 uploads).
- Fixed: Turkish uppercase turned the brand into "LİBREPUB" (brand marked
  `lang="en"`); download buttons keep the file name's own case.
- Tests: `apps/web/test/press.test.ts` (every offered pair is a conversion
  core performs and opens an existing tool page); browser check of TXT →
  AZW3 through `/convert?to=azw3`, mobile width, Turkish and dark theme.
- Favicon, apple-touch-icon and og.png redrawn in the new identity by
  `make-icons.mjs` (logo geometry + Archivo/JetBrains Mono outlines via
  @pdf-lib/fontkit, own anti-aliased rasteriser, core PNG encoder); `/assets`
  left untouched.
- Wordmark now reads LIBR + EPUB with the format on a signal-yellow block
  (header and og.png); plain yellow letters would fail contrast on white.
