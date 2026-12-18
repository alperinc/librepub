<div align="center">

<img src="apps/web/public/librepub-reader.webp" alt="LibrePub yellow e-reader" width="350">

# LibrePub

**One studio for all your e-books.**

Convert, edit, repair, validate and read books in your browser.

[![MIT licence](https://img.shields.io/badge/licence-MIT-ffd60a?style=flat-square&labelColor=0b0b0b)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/alperinc/librepub?style=flat-square&labelColor=0b0b0b&color=ffd60a)](https://github.com/alperinc/librepub/stargazers)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-ffd60a?style=flat-square&labelColor=0b0b0b&logo=typescript&logoColor=white)](tsconfig.base.json)

**[Try LibrePub online](https://librepub.peekdock.com/)** · [Türkçe](README.tr.md)

[Features](#features) · [PDF conversion](#pdf-conversion) · [Self-hosting](#self-hosting) · [Testing](#testing)

</div>

LibrePub is a free, open-source e-book studio. Drop a book or choose a file and the studio detects its format, shows the available actions and opens the appropriate tool. No account or paid subscription is required.

## Features

| Tool | What it does |
|---|---|
| Converter | Convert between EPUB, KEPUB, PDF, AZW3, MOBI, DOCX, HTML, Markdown and TXT. |
| PDF to EPUB | Rebuild flowing text, headings, paragraphs, footnotes and images, or preserve scanned pages as images. |
| OCR | Recognise Turkish and English text locally using Tesseract.js and WebAssembly. |
| EPUB validator | 120+ checks for container, manifest, spine, navigation, XHTML, CSS, links and accessibility. |
| EPUB repair | Apply safe fixes, review risky fixes and modernise EPUB 2 books to EPUB 3. |
| EPUB optimiser | Recompress images, clean CSS, remove duplicates and apply device profiles. |
| EPUB editor | Edit XHTML, styles, chapter order and navigation with a live preview. |
| Metadata editor | Edit the title, author, cover, series, language, identifiers and subjects. |
| Text restoration | Clean broken characters, OCR errors and split words using rules. Optional AI requires a configured server. |
| EPUB reader | Read with light, dark or sepia themes, bookmarks and saved reading position. |
| Batch processing | Convert, validate, repair or optimise multiple books and download the results as ZIP. |

Available in English and Turkish. File selection and drag-and-drop show a loading dialog while the book is being identified or opened. The studio offers cancellation or recovery where supported, including retrying startup and opening a tool directly if browser storage is unavailable.

## PDF conversion

Choose the appropriate workflow for the source material.

| PDF type | Recommended workflow |
|---|---|
| Digital novels and prose | PDF → EPUB with novel mode for chapter headings, dialogue, verse, quotations and paragraph reconstruction. |
| Scanned text | OCR → EPUB with Turkish, English or both language models. Text recognition runs locally on the static site. |
| Manga, comics and image-heavy scans | PDF → EPUB with OCR disabled to retain the original page images in a fixed-layout EPUB, one spine item per scanned page. |

PDF layout recovery uses heuristics. Complex typography, unusual layouts and low-quality scans can still require manual editing. OCR takes time and large files are limited by available device memory. The browser downloads the OCR engine and language models when needed.

### Supported formats

| Format | Read | Write |
|---|:---:|:---:|
| EPUB 2 / 3 | Yes | Yes (EPUB 3) |
| KEPUB (Kobo) | Yes | Yes |
| PDF | Yes | Yes |
| AZW3 (KF8) / MOBI | Yes | Yes |
| DOCX | Yes | Yes |
| HTML / Markdown / TXT | Yes | Yes |
| FB2, RTF, DjVu, KFX | Detection only | No |
| DRM-protected files | Detection only | No |

Kindle-generated files and physical e-reader compatibility still need broader testing. See the [feature matrix](FEATURE_MATRIX.md) and [roadmap](ROADMAP.md).

## Privacy and deployment

- The hosted static studio processes books in the browser, including OCR, conversion, reading, validation and repair.
- Downloads are new files. Your original file is never overwritten.
- No account is required. LibrePub does not remove DRM.
- Optional self-hosted server jobs can upload the selected book with consent. Server-side AI requires configuration and is disabled on the static site.

## Self-hosting

### Static hosting (Windows Plesk / IIS included)

Use Node.js 22+ on the build machine. The deployed web server only needs to serve static files. No Python, Node.js or Tesseract installation is required on the Windows hosting account.

```powershell
git clone https://github.com/alperinc/librepub.git
cd librepub
npm ci
.\build-plesk.ps1
```

Upload the contents of the generated Plesk ZIP to your site's document root. IIS requires URL Rewrite and the included web.config. See [Plesk instructions (Turkish)](PLESK-TR.md) and [self-hosting](docs/self-hosting.md).

### Docker and optional server

```bash
docker compose up -d --build
# http://127.0.0.1:8080
```

### Development

```bash
npm ci
npm run build
npm run dev:web
# http://localhost:4321
```

For the optional Node server, run npm run serve after building. See [server configuration](docs/self-hosting.md).

## Testing

```bash
npm test
npm run typecheck
npm run build
npx playwright install chromium
npm run test:e2e
```

The unit and integration suites cover conversion, EPUB integrity, PDF layout, OCR adapters and server behaviour. Browser regression tests cover file loading, recovery from unavailable storage, reading and tool handoff. The static OCR tests exercise Turkish, English, both languages and blank pages (run with PUBLIC_LIBREPUB_STATIC=1 and the static web build).

The independent [EPUBCheck harness](scripts/epubcheck.mjs) checks generated sample EPUBs. Individual books may still need review.

## Project structure

| Directory | Purpose |
|---|---|
| packages/core | TypeScript conversion, validation, repair, PDF analysis and EPUB engine. |
| apps/web | Astro frontend, Preact tools and browser workers. |
| packages/server | Optional Fastify API, job queue, Tesseract and AI adapters. |
| deploy/iis | Windows IIS configuration. |
| e2e | Playwright browser tests. |

See [architecture](ARCHITECTURE.md), [security](SECURITY.md) and [third-party licences](THIRD_PARTY_LICENSES.md).

## Contributing

Bug reports, sample files that you have permission to share, translations, e-reader testing and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). If LibrePub helps you, consider giving the repository a star.

## Licence

[MIT](LICENSE). Bundled fonts use the SIL Open Font Licence 1.1. Other third-party components retain their [respective licences](THIRD_PARTY_LICENSES.md).

