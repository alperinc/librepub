# LibrePub — Architecture

LibrePub is an open-source digital publishing studio: convert, validate, repair,
modernize, optimize, edit, restore and read e-books, in the browser first and on
a server only when the work is too heavy for the browser.

This document records the architecture and the reasons behind each decision.
Status of every feature lives in [FEATURE_MATRIX.md](FEATURE_MATRIX.md); the
running log of work is [PROGRESS.md](PROGRESS.md).

## 1. Guiding principles

1. **Browser-first, local-first.** A book that can be processed on the user's
   device never leaves it. The UI always says where a file is processed
   ("in your browser" / "on the LibrePub server").
2. **One engine, two runtimes.** The same TypeScript engine (`@librepub/core`)
   runs in a Web Worker and in Node. There is no second implementation of any
   format rule.
3. **Never touch the original.** Every operation reads bytes and returns new
   bytes. Repairs that guess or change content are opt-in and listed.
4. **Hostile input by default.** Every uploaded file is treated as an attack
   (ZIP bombs, path traversal, XXE, scripts in books, decompression of lying
   headers).
5. **Honest results.** No placeholder features: a feature is "done" only when it
   has tests that exercise real files (see §9).
6. **Few moving parts.** One language, one repository, three packages. No
   microservices.

## 2. Repository layout

```
librepub/
├── packages/
│   ├── core/      @librepub/core   isomorphic engine (browser + Node), no I/O
│   └── server/    @librepub/server Fastify API: job queue, OCR, heavy conversions
├── apps/
│   └── web/       @librepub/web    Astro static site + Preact islands (the studio)
├── assets/        brand assets (logo, icon, wordmark)
├── docs/          research notes (reference analysis, OCR comparison, …)
├── e2e/           Playwright end-to-end tests
└── scripts/       licence audit, EPUBCheck harness, OCR benchmark, serve-built
```

## 3. Technology decisions

| Concern | Choice | Why | Rejected alternatives |
|---|---|---|---|
| Language | **TypeScript** everywhere | One engine in browser and server; strong typing for format code; one toolchain. | Rust+WASM (excellent, but two toolchains and slower iteration for UI-heavy work); Python (cannot run in the browser; PyMuPDF/ebooklib are AGPL). |
| ZIP | own reader/writer over **fflate** (MIT) inflate/deflate | Full control over limits, recovery of damaged central directories, OCF ordering, deterministic output. | JSZip (no hard limits, slower), yauzl (Node only). |
| XML | **@xmldom/xmldom** (MIT) | Pure JS, same behaviour in browser and Node, never resolves external entities; we add a guard that refuses internal-subset entity declarations. | Browser DOMParser (differs per browser, unavailable in Node), libxmljs (native, XXE-prone defaults). |
| Tolerant HTML | **parse5** (MIT) | WHATWG parsing algorithm → deterministic recovery of broken XHTML. | htmlparser2 (not spec-exact). |
| Entities | **entities** (BSD-2-Clause) | Complete HTML5 entity table. | Hand-written table (incomplete). |
| Markdown | **markdown-it** (MIT) | CommonMark, fast, plugin-free core. | marked (less strict), remark (heavy). |
| PDF reading | **pdf.js / pdfjs-dist** (Apache-2.0) | Runs in browser and Node, gives positioned text, fonts, images and outlines. | PyMuPDF (AGPL), poppler (GPL), pdfium (BSD but native). |
| PDF writing (EPUB→PDF) | **pdf-lib** + **@pdf-lib/fontkit** (MIT) | Pure JS; we wrote our own typesetter on top. | Headless Chromium (300 MB, slow, server-only). |
| OCR | native **Tesseract 5** (Apache-2.0) on the server, run with `execFile`; adapters for tesseract.js and HTTP engines (EasyOCR, PaddleOCR) | Best accuracy per CPU second, Turkish model packaged by Debian, no Python stack. Pages are cleaned first (contrast, median denoise, deskew, crop). | EasyOCR/PaddleOCR in-process (PyTorch/Paddle, GB-sized images), cloud OCR (privacy). See `docs/ocr-engines.md` and the measured results in `docs/ocr-benchmark.md`. |
| Server | **Fastify** (MIT) on Node | Fast, schema-validated, first-class multipart/rate-limit/helmet plugins. | Express (slower, weaker validation), FastAPI (second language). |
| Workers | Node `worker_threads` | Hard isolation + hard kill on timeout; no Redis needed for a single node. The queue sits behind an interface so a Redis/BullMQ queue can replace it. | Separate worker service (more ops). |
| Frontend | **Astro** (MIT) static output + **Preact** (MIT) islands | Every tool page is static, indexable HTML (SEO) with interactivity only where needed; Preact keeps islands small (~4 KB). | Next.js (server runtime, heavier), SPA (poor SEO). |
| Styling | Hand-written CSS with design tokens | Print-shop typography, no framework look, tiny CSS. | Tailwind (generic look, utility noise in an editorial design). |
| Code editor | **CodeMirror 6** (MIT) | Accessible, modular, XML/CSS modes. | Monaco (2 MB+, not mobile friendly). |
| Tests | **Vitest** (MIT) | Fast, TS-native, same runner for core and server. | Jest. |

Every dependency is permissively licensed; the list and the audit procedure are
in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## 4. The core engine (`@librepub/core`)

Pure functions over `Uint8Array`, no filesystem, no network, no globals. Major
modules:

| Module | Responsibility |
|---|---|
| `zip/` | Hardened ZIP reader (limits, path checks, recovery from local headers, CRC checks) and deterministic OCF writer (`mimetype` first & stored). |
| `xml/` | Safe XML parsing with problem collection, DOM helpers, HTML→XHTML recovery. |
| `epub/` | Container model, OPF/NAV/NCX parsing, DRM detection, EPUB 3.3 builder, nav/NCX generators, default book CSS. |
| `doc/` | **IR** – LibrePub's intermediate document model (chapters, blocks, inlines, notes, resources, metadata) and the IR→XHTML renderer. |
| `metadata/` | Metadata reading (EPUB 2 & 3, calibre conventions) and writing (refines, collections, cover replacement). |
| `validate/` | ~120 checks across OCF, package, navigation, content, CSS, images, accessibility, security and device compatibility. Each finding has a stable code, severity (critical/error/warning/info), location and an optional repair id. |
| `repair/` | ~50 repairs, each classified **safe** (deterministic, applied by default) or **risky** (needs approval). Multi-pass: plan → apply → revalidate. |
| `modernize/` | EPUB 2 → EPUB 3.3 upgrade. |
| `optimize/` | Lossless optimisation (PNG/JPEG metadata stripping and recompression, duplicate images, CSS comments, unused resources) with device profiles. |
| `convert/` | Importers (TXT, Markdown, HTML, DOCX, MOBI/AZW3, PDF, EPUB) → IR and exporters IR → (EPUB, TXT, Markdown, HTML, PDF, DOCX, KEPUB, MOBI); EPUB → AZW3 (KF8) natively. |
| `pdf/` | Page analysis (digital / scanned / broken encoding / blank), layout reconstruction (lines, columns, reading order, headers/footers, headings, hyphenation). |
| `restore/` | Deterministic text restoration rules with language profiles (Turkish first), producing reviewable change records. |
| `ai/` | Optional AI restoration: provider adapters (OpenAI-compatible, Ollama), anomaly scoring, guardrails and diff-based proposals. Off by default. |

### 4.1 Intermediate representation

All conversions go **source → IR → target**, so N formats need 2N converters
instead of N². The IR keeps exactly what a book needs: chapter structure and
levels, headings, paragraphs (with alignment), quotes, lists, tables, figures,
pre-formatted text, scene breaks, emphasis/strong/underline/strike/sub/sup/
small-caps/code, links (external and internal anchors), footnotes with
back-links, images, language spans and full metadata.

EPUB→EPUB operations (validate, repair, modernize, optimize, metadata, editor)
do **not** go through the IR; they edit the publication in place so nothing is
lost.

## 5. Where work runs

| Operation | Browser | Server |
|---|---|---|
| Format detection, EPUB analysis, validation, repair, modernize, metadata, optimize (lossless) | ✅ default | – |
| TXT / Markdown / HTML / DOCX / MOBI → EPUB, EPUB → TXT / MD / HTML / KEPUB | ✅ default | batch only |
| PDF (digital text) → EPUB/TXT/MD | ✅ up to a size limit | ✅ larger files |
| OCR | – (the tesseract.js adapter exists in core but is not wired into the studio) | ✅ Tesseract, after cleaning each page |
| EPUB → PDF | ✅ | ✅ |
| EPUB → AZW3 / MOBI | ✅ native writers | ✅ |
| AI restoration | user-configured local endpoint (direct from browser) | server-configured provider |
| Batch | ✅ (sequential, in worker) | ✅ (queue) |

The browser runs the engine in a dedicated Web Worker so the UI never blocks.

## 6. Server architecture (`@librepub/server`)

```
HTTP (Fastify) ─► validation, rate limit, size limit, type sniffing
     │
     ▼
JobQueue (in-process, bounded) ─► per-client concurrency limit, global concurrency,
     │                             queue length limit, priorities
     ▼
WorkerPool (worker_threads) ─► each job: own temp dir, AbortSignal, timeout → hard terminate
     │
     ▼
Storage (temp dir per job, random ids, TTL sweeper) ─► result download (one owner token)
```

* Jobs: `POST /api/jobs` (multipart: file + operation + options) → `{ id, token }`.
  `GET /api/jobs/:id` status, `GET /api/jobs/:id/events` (SSE live progress),
  `GET /api/jobs/:id/result`, `DELETE /api/jobs/:id` (cancel + delete).
* Every job response requires the job token (`Authorization: Bearer`), so job
  ids are not guessable capabilities on their own.
* Results and uploads are deleted on download expiry (default 30 min) or
  immediately on `DELETE`.
* The only external tool is the Tesseract CLI, invoked with `execFile` and a
  validated argument array — never a shell — with a minimal environment, inside
  the job's temp dir, with a timeout.
* With `LIBREPUB_WEB_ROOT` set, the same process serves the built studio
  (`src/static.ts`): GET/HEAD only, realpath containment, no dotfiles, clean
  URLs, the 404 page, immutable caching for hashed assets. Static paths are not
  rate-limited; every `/api` route is.
* AI providers on the server come only from server configuration; users cannot
  supply server-side URLs (prevents SSRF).

## 7. Web studio (`@librepub/web`)

* Astro static build, English at `/`, Turkish at `/tr/`, with `hreflang`,
  canonical URLs, sitemap, robots.txt, Open Graph and JSON-LD
  (`SoftwareApplication`, `HowTo` where useful).
* One indexable page per tool (`/pdf-to-epub`, `/epub-validator`, …), each with
  a real, working tool island and unique explanatory content.
* The home page has a large drop zone; the detected format drives the list of
  suggested operations.
* Reader and preview render book XHTML inside `<iframe sandbox>` **without**
  `allow-scripts`, with a restrictive CSP, resources served as `blob:` URLs.
* Every page carries a build-time CSP `<meta>` (Astro `security.csp`): scripts
  only from the site plus hashes of Astro's inline scripts; the server adds
  `frame-ancestors 'none'`. Book previews are `srcdoc` iframes, so they inherit
  the page policy on top of their own.
* The engine runs in a module Web Worker (`src/engine/worker.ts`); pdf.js runs
  inside that worker. Results are transferred, never copied twice; cancelling
  terminates the worker.
* Moving a file between tools keeps it in IndexedDB for at most ten minutes
  (`?file=handoff`); nothing is uploaded.
* The editor (`BookSession`) edits the container in place with transactional
  undo/redo; visual editing maps the sandboxed preview back to XHTML and is
  disabled for chapters with scripts or forms so nothing is silently lost.
* Visual identity "Sarı Sinyal" (print shop): a Swiss grid with Archivo for
  headings and UI (display weight 900, tight tracking) and JetBrains Mono for
  labels and code, both self-hosted through Fontsource (no font CDN). White
  paper `#FFFFFF`, ink `#0B0B0B` and one signal yellow `#FFD60A` (always with
  ink text, never as text on white); square corners, 2 px ink rules instead of
  shadows, crop marks on drop zones, numbered tool blocks under 6 px rules.
  Light and dark themes; no gradients, glow or glassmorphism. Text and
  background pairs meet WCAG AA (4.5:1). Literata stays only as the font
  embedded in generated PDFs. Favicon, touch icon and social image are drawn
  by `apps/web/scripts/make-icons.mjs` from the logo geometry and the bundled
  fonts (no image library); the original brand PNGs in `/assets` are kept as
  they were. The home hero is a working format
  picker: it shows the chosen pair and links to the tool that performs it
  (a dedicated page, otherwise `/convert?to=<format>`, which only accepts
  known targets).

## 8. Security architecture

See [SECURITY.md](SECURITY.md) for the threat model. In short: signature-based
type detection, ZIP limits enforced *during* inflation, normalised and checked
entry names, an XML parser that never resolves external entities plus a refusal
of entity declarations, scripts never executed (sandboxed previews, scripts
stripped on HTML import), no shell invocation, per-job isolation, TTL deletion,
rate limits, no tracking, explicit consent before any content goes to an
external AI service, and DRM detection without removal.

## 9. Quality

* Unit + integration tests per module with real (generated) EPUB/PDF/DOCX/MOBI
  fixtures, including deliberately broken books and attack payloads.
* Every produced EPUB in tests is re-validated with the LibrePub validator;
  `scripts/epubcheck.mjs` builds samples from every pipeline (conversions,
  repair, modernize, optimize, restore, metadata, the editor) and runs W3C
  EPUBCheck 5.3.0 on them (Java, or Docker). Each EPUBCheck error found this
  way became a validator check, a repair and a regression test
  (`packages/core/test/epubcheck-regressions.test.ts`).
* End-to-end tests (Playwright, `e2e/`) drive the production build served by
  the production server in a real browser, desktop and phone sizes.
* `scripts/ocr-benchmark.mjs` measures OCR accuracy (CER/WER) through the real
  product path.
* A feature is listed as ✅ in FEATURE_MATRIX only when its tests pass.

## 10. Decision log

| Date | Decision |
|---|---|
| 2026-12-07 | Clean-room approach: the two reference projects (ePubLift, AGPL-3.0; pdftoepub, MIT with AGPL dependencies) are studied for behaviour only. No code, CSS or assets are copied. Findings are in `docs/reference-analysis.md`. |
| 2026-12-07 | TypeScript monorepo with an isomorphic core instead of Rust/Python: browser-first processing is the product's core promise and requires the engine in JS/WASM; one language minimises maintenance. |
| 2026-12-07 | Own ZIP layer on top of fflate's codecs, to enforce limits during inflation and recover damaged archives. |
| 2026-12-07 | Validation codes are LibrePub's own (`OCF-*`, `OPF-*`, `NAV-*`, `NCX-*`, `XHT-*`, `CSS-*`, `IMG-*`, `ACC-*`, `SEC-*`, `DRM-*`) with four severities, as the product brief requires; EPUBCheck remains the external reference. |
| 2026-12-07 | Repairs are multi-pass and split into safe/risky; risky repairs (guessing a language, rebuilding malformed markup, removing links) always need approval. |
| 2026-12-07 | ~~AZW3/MOBI writing via a Calibre adapter~~ — superseded the same day: native KF8 (AZW3) and MOBI 6 writers were built, so no GPL tool is needed at all. |
| 2026-12-07 | Astro and its build tools are devDependencies: nothing from them ships except the static output. The licence audit (`npm run licenses`) checks what ships. |
| 2026-12-07 | Validator severities follow EPUBCheck where they overlap (obsolete elements, links to missing anchors, links to non-spine documents, NCX playOrder are errors). |
| 2026-12-07 | OCR pages are cleaned before recognition (core `preprocessForOcr`); measured on a skewed, noisy page: CER from 97 % to under 2 %. |
