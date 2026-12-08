<div align="center">

<img src="apps/web/public/og.png" alt="LibrePub — convert, validate, repair, edit and read e-books" width="760">

# LibrePub

**The open-source e-book studio that runs in your browser.**
Convert, validate, repair, edit and read EPUB, PDF, KEPUB, AZW3 and more, with no upload and no account.

[![MIT licence](https://img.shields.io/badge/licence-MIT-ffd60a?style=flat-square&labelColor=0b0b0b)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/alperinc/librepub?style=flat-square&labelColor=0b0b0b&color=ffd60a)](https://github.com/alperinc/librepub/stargazers)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-ffd60a?style=flat-square&labelColor=0b0b0b&logo=typescript&logoColor=white)](tsconfig.base.json)
[![EPUBCheck](https://img.shields.io/badge/W3C%20EPUBCheck-passing-ffd60a?style=flat-square&labelColor=0b0b0b)](scripts/epubcheck.mjs)
[![No tracking](https://img.shields.io/badge/tracking-none-ffd60a?style=flat-square&labelColor=0b0b0b)](SECURITY.md)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-ffd60a?style=flat-square&labelColor=0b0b0b)](CONTRIBUTING.md)

**[▶ Try it live: librepub.peekdock.com](https://librepub.peekdock.com)**

[Features](#features) · [Screenshots](#screenshots) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Contributing](#contributing) · [Türkçe](README.tr.md)

</div>

<br>

![LibrePub home page: pick a source and a target format, then drop a book](docs/images/home.png)

## Why LibrePub?

- **Your books stay on your device.** Conversion, validation, repair, editing and reading run inside your browser, in a Web Worker. Nothing is uploaded unless you choose a server job (OCR, very large files), and the page always says where the work happens.
- **Real conversions, checked.** Generated EPUBs pass W3C EPUBCheck in the test harness, and every EPUBCheck error found so far became a validator check, a repair and a regression test.
- **It fixes books, not only converts them.** About 120 checks with clear messages; safe fixes are applied for you, risky ones wait for your approval.
- **One studio instead of five tools.** Converter, validator, repair, optimiser, text restoration, editor, metadata editor, reader and batch processing, all in one place.
- **Free and honest.** MIT licence, no ads, no tracking, no account. AI is off by default and asks before each job. Your books are never used for AI training. There is no DRM removal.

## Features

| | |
|---|---|
| 🔁 **Convert** | Any of EPUB, KEPUB, PDF, MOBI, AZW3, DOCX, HTML, Markdown and TXT to any of EPUB 3, KEPUB, AZW3, MOBI, PDF, DOCX, HTML, Markdown and TXT. PDF → EPUB rebuilds chapters, headings, paragraphs, footnotes and images. EPUB → PDF is a real typesetter (hyphenation, running heads, page numbers, table of contents). |
| 🔎 **Validate** | 120+ checks for container, OPF, navigation, XHTML, CSS, links, images and accessibility, with four severities, file and line, and a fix for most of them. |
| 🛠️ **Repair** | Safe fixes are applied automatically, risky ones only after you review them. Modernises EPUB 2 to EPUB 3. Your original file is never overwritten. |
| 🧹 **Optimise** | Lossless image recompression, CSS clean-up, duplicate removal, and device profiles for Kobo, Kindle, Apple Books, Tolino and PocketBook. |
| ✍️ **Restore text** | Fixes broken characters, mojibake, split words and OCR errors, with a Turkish profile. Optional AI restoration (OpenAI-compatible, Qwen or local Ollama) needs your consent for every job. |
| 🔤 **OCR** | Scanned PDFs are cleaned (deskew, denoise, crop) and recognised with Tesseract on the server, tuned for Turkish and English. |
| 📝 **Edit** | Code editor with live preview and a visual mode, chapter reordering, table of contents, styles, images, fonts, find and replace across the book, undo/redo, and validation before export. |
| 🏷️ **Metadata** | Title, authors, series, language, identifiers, subjects and cover. |
| 📖 **Read** | Paginated or scrolling reader with light, dark and sepia themes, search, bookmarks and a saved reading position. |
| 📦 **Batch** | Convert, validate, repair or optimise hundreds of books at once and download a ZIP. |
| 🌍 **Languages** | English and Turkish interface; translations are welcome. |

### Formats

| Format | Read | Write | Notes |
|---|:---:|:---:|---|
| EPUB 2 / 3 | ✅ | ✅ | EPUB 3.3 output |
| KEPUB (Kobo) | ✅ | ✅ | |
| PDF | ✅ | ✅ | Digital and scanned (OCR) input; typeset output |
| AZW3 (KF8) / MOBI | ✅ | ✅ | Native writers; [testing on Kindle devices wanted](ROADMAP.md) |
| DOCX | ✅ | ✅ | |
| HTML / Markdown / TXT | ✅ | ✅ | |
| FB2, RTF, DjVu, KFX | detected | — | Recognised and explained |
| DRM-protected files | detected | — | Refused with an explanation. LibrePub does not remove DRM. |

Per-feature status, with the test that proves each one: [FEATURE_MATRIX.md](FEATURE_MATRIX.md).

## Screenshots

| Validator report | Editor with live preview |
|---|---|
| ![Validator report listing errors with file, line and a "can be repaired" mark](docs/images/validator.png) | ![EPUB editor with chapter list, XHTML source and preview](docs/images/editor.png) |
| **Reader (dark theme)** | **Dark theme** |
| ![Reader showing a chapter with progress bar](docs/images/reader.png) | ![LibrePub home page in the dark theme](docs/images/home-dark.png) |

## Quick start

**Docker** (studio, API and Tesseract OCR in one container):

```bash
git clone https://github.com/alperinc/librepub.git
cd librepub
docker compose up -d --build
# open http://127.0.0.1:8080
```

**From source** (Node.js 22 or newer):

```bash
npm install
npm run build
npm run serve        # http://127.0.0.1:8080
```

Server options, OCR setup and reverse proxy notes: [docs/self-hosting.md](docs/self-hosting.md).

## How it works

```mermaid
flowchart LR
  F[Your book] --> W["Engine in your browser<br/>(Web Worker)"]
  W -->|convert · validate · repair<br/>edit · optimise · read| O[New file you download]
  W -.->|only if you choose:<br/>OCR, very large files| S["LibrePub server<br/>files deleted after 30 min"]
  S -.-> O
```

- **`packages/core`**: the engine, written in TypeScript with no native dependencies. It handles ZIP, XML, EPUB, PDF, MOBI/AZW3, DOCX, the validator, repair, optimiser, typesetter, restoration and OCR adapters, and runs in both the browser and Node.
- **`apps/web`**: an Astro static site with Preact islands and a strict Content Security Policy.
- **`packages/server`**: a Fastify API with a job queue, worker threads and Tesseract, hardened for public hosting.

Design decisions: [ARCHITECTURE.md](ARCHITECTURE.md) · Security model: [SECURITY.md](SECURITY.md)

## Contributing

Contributions of every size are welcome: bug reports with a sample file, translations, Kindle and Kobo device testing, new validator checks, or a whole tool. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the open items in the [roadmap](ROADMAP.md).

```bash
npm install
npm run dev:web      # studio at http://localhost:4321
npm test             # unit and integration tests
```

## Principles

- Your original file is never overwritten; every operation writes a new file.
- No DRM removal. Protected files are detected, and you are told why they cannot be processed.
- No tracking, no account, no unnecessary personal data.
- AI is optional, off by default and needs consent for each job. Books are never used for training.

## Support the project

If LibrePub saves you time, **give it a ⭐**. It is the simplest way to help other readers, authors and publishers find it. Sharing it with your book club or publishing team helps too.

<a href="https://star-history.com/#alperinc/librepub&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=alperinc/librepub&type=Date&theme=dark">
    <img alt="Star history of LibrePub" src="https://api.star-history.com/svg?repos=alperinc/librepub&type=Date" width="600">
  </picture>
</a>

## Licence

[MIT](LICENSE). Bundled fonts are under the SIL Open Font License 1.1; all dependencies are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
