# Third-party licences

LibrePub itself is MIT-licensed. This file lists what ships with it and what is
used only to build and test it. `npm run licenses` (`scripts/check-licenses.mjs`)
checks every production package in `package-lock.json` against an allow-list of
permissive licences and fails on anything else; the last run checked **112
packages, all permissive** (97 MIT, 4 BSD-3-Clause, 3 OFL-1.1, 3 ISC,
2 BSD-2-Clause, 1 MIT AND OFL-1.1, 1 PSF-2.0, 1 MIT AND Zlib, 1 Apache-2.0,
1 0BSD).

No code was copied from other e-book projects. The two reference projects
studied for behaviour (see `docs/reference-analysis.md`) are excluded from the
repository and none of their code, CSS, designs or assets are used.

## Shipped: engine (`@librepub/core`, runs in the browser and on the server)

| Package | Version | Licence | Used for |
|---|---|---|---|
| pdfjs-dist (Mozilla pdf.js) | 6.5.438 | Apache-2.0 | Reading and rendering PDFs; its CMaps and standard fonts are copied to `apps/web/public/pdfjs` |
| pdf-lib | 1.17.1 | MIT | Writing PDFs |
| @pdf-lib/fontkit | 1.1.1 | MIT | Embedding fonts in PDFs |
| fflate | 0.8.3 | MIT | Deflate/inflate inside the ZIP layer |
| @xmldom/xmldom | 0.9.12 | MIT | XML DOM |
| parse5 | 8.1.1 | MIT | HTML parsing and recovery |
| entities | 9.0.0 | BSD-2-Clause | HTML entity decoding |
| markdown-it | 15.0.3 | MIT | Markdown import |
| @expo-google-fonts/literata | 0.4.3 | MIT (package) AND OFL-1.1 (font) | Literata TTF embedded in generated PDFs |

Transitive packages of these (pako — MIT AND Zlib, tslib — 0BSD, and others)
are included in the audit above.

## Shipped: web studio (`apps/web`)

| Package | Version | Licence | Used for |
|---|---|---|---|
| preact | 11.3.0 | MIT | Interactive islands |
| codemirror, @codemirror/state, @codemirror/view, @codemirror/lang-html, @codemirror/lang-css | 6.x | MIT | Code editor |
| @fontsource/archivo | 5.3.1 | OFL-1.1 | Interface and display font (self-hosted) |
| @fontsource/jetbrains-mono | 5.3.1 | OFL-1.1 | Labels and code font (self-hosted) |

The fonts are distributed under the SIL Open Font License 1.1
(<https://openfontlicense.org>): they may be bundled and redistributed with
software; they may not be sold on their own, and modified versions may not use
the reserved font names. The licence text ships inside each `@fontsource`
package.

## Shipped: server (`@librepub/server`)

| Package | Version | Licence |
|---|---|---|
| fastify | 5.12.8 | MIT |
| @fastify/multipart | 10.1.9 | MIT |
| @fastify/rate-limit | 11.3.0 | MIT |
| @fastify/helmet | 13.2.1 | MIT |
| @fastify/cors | 11.4.3 | MIT |

Their transitive packages include fast-uri, light-my-request and
secure-json-parse (BSD-3-Clause), fastq, semver and split2 (ISC), and argparse
(PSF-2.0); all are in the audit above.

## In the Docker image (separate programs, not linked)

| Component | Licence | Notes |
|---|---|---|
| Node.js 24 (`node:24-bookworm-slim`) | MIT, bundled components under their own permissive licences | Runtime |
| Tesseract OCR 5.3.0 (Debian `tesseract-ocr`) | Apache-2.0 | Run as a separate process with `execFile` |
| Leptonica (Tesseract dependency) | BSD-2-Clause-style Leptonica licence | |
| Tesseract language data `tur`, `eng` (Debian `tesseract-ocr-tur`, `-eng`) | Apache-2.0 | |
| Debian base packages | Various free licences | See `/usr/share/doc/*/copyright` in the image |

## Optional services the operator may connect

These are not distributed with LibrePub. The operator configures them; users
must consent per job before any text is sent.

| Service | Licence / terms |
|---|---|
| Ollama (local AI) | MIT; the model's own licence applies |
| OpenAI-compatible APIs, Qwen (DashScope) | Provider terms of service |
| EasyOCR / PaddleOCR sidecars (HTTP adapter) | Apache-2.0; not bundled, not measured |
| Open Library (cover/metadata lookup, on button press) | Open Library API terms; covers carry their own rights |

## Build and test only (not shipped)

| Tool | Licence |
|---|---|
| Astro, @astrojs/preact, @astrojs/check | MIT (Astro pulls in sharp, whose libvips binary is LGPL-3.0; it is used at build time only, nothing from it is in the output) |
| TypeScript | Apache-2.0 |
| Vitest | MIT |
| Playwright (@playwright/test) | Apache-2.0 |
| W3C EPUBCheck 5.3.0 (`scripts/epubcheck.mjs`, via Java or Docker) | BSD-3-Clause |
| Eclipse Temurin JDK 21 (EPUBCheck container) | GPL-2.0 with Classpath Exception; run as a tool, not distributed |
