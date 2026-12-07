# Contributing to LibrePub

Thank you for helping. LibrePub is built for readers, authors, publishers and
librarians, and every report, translation, test and pull request makes it
better for all of them. Türkçe katkılar da memnuniyetle karşılanır: issue ve
PR'ları Türkçe açabilirsiniz.

## Ways to help

- **Report a bug.** Open an issue with the steps, what you expected, and,
  if you can, a small sample file. Only share files you are allowed to share
  (public domain or your own), and never DRM-protected books or files that
  contain personal data.
- **Test on devices.** Open LibrePub's AZW3/MOBI output on a Kindle and KEPUB
  output on a Kobo, and tell us what you see. This is the most wanted help
  right now (see [ROADMAP.md](ROADMAP.md)).
- **Translate.** The interface is in English and Turkish. Every string lives in
  [`apps/web/src/i18n/ui.ts`](apps/web/src/i18n/ui.ts) (interface) and
  [`apps/web/src/i18n/tools.ts`](apps/web/src/i18n/tools.ts) (tool pages).
- **Add a validator check or a repair** in
  [`packages/core/src/validate`](packages/core/src/validate) and
  [`packages/core/src/repair`](packages/core/src/repair), with a test.
- **Improve the docs**, including this file.

Issues labelled `good first issue` are a good place to start.

## Development setup

Requirements: Node.js 22 or newer (24 recommended) and npm.

```bash
npm install
npm run dev:web        # studio at http://localhost:4321
npm run dev:server     # API at http://localhost:8787 (only for server jobs)
```

Production build, served the way it runs in Docker:

```bash
npm run build
npm run serve          # studio + API at http://127.0.0.1:8080
```

## Tests

```bash
npm test               # unit + integration: core, server, web
npm run typecheck      # TypeScript and Astro checks
npm run test:e2e       # Playwright against the production build (npm run build first)
npm run epubcheck      # W3C EPUBCheck on every pipeline's output (Java or Docker)
npm run licenses       # licence audit of what ships
```

Set `PW_CHANNEL=msedge` (or `chrome`) to run Playwright with an installed
browser instead of a downloaded one. `node scripts/screenshots.mjs <url>`
refreshes the README screenshots in `docs/images`.

## Project layout

```
packages/core     the engine: ZIP, XML, EPUB, PDF, MOBI, converters, validator,
                  repair, optimiser, restoration, OCR adapters (browser + Node)
packages/server   Fastify API, job queue, worker threads, Tesseract runner,
                  static site
apps/web          Astro static site with Preact islands; the engine runs in a
                  Web Worker
e2e               Playwright tests
scripts           EPUBCheck harness, OCR benchmark, licence audit, screenshots
docs              self-hosting, OCR notes and benchmark, reference analysis
```

How the pieces fit together: [ARCHITECTURE.md](ARCHITECTURE.md).

## Ground rules

These are part of what LibrePub is, so pull requests that break them cannot be
merged:

1. **Never overwrite the user's original file.** Every operation produces a
   new file.
2. **No DRM removal**, not even partial or "for your own books". DRM is
   detected and explained.
3. **Privacy first.** No tracking, no analytics, no unnecessary personal data.
   Anything that sends book content to an external service (such as AI
   restoration) is off by default and asks for consent every time.
4. **Permissive dependencies only** (MIT, BSD, Apache-2.0, ISC, OFL for fonts
   and similar). `npm run licenses` must pass.
5. **Write it yourself.** Do not copy code, designs or assets from other
   projects, especially copyleft ones. Studying how a format works is fine;
   pasting someone else's implementation is not.
6. **Nothing fake.** A feature is done when it works and a test covers it.
   No placeholder buttons, mocked results or "coming soon" controls in the UI.
   Update [FEATURE_MATRIX.md](FEATURE_MATRIX.md) when a status changes.
7. **Both languages.** New interface text needs an English and a Turkish
   string.

## Pull requests

- Keep a pull request to one topic, and describe what changed and how you
  tested it.
- Add or update tests; `npm test` and `npm run typecheck` must pass.
- For visible changes, attach a screenshot.
- Commit messages: a short imperative summary line ("Add NCX depth check"),
  then details if needed.

## Security

Please do not open public issues for vulnerabilities. See
[SECURITY.md](SECURITY.md) for private reporting.

## Code of conduct

Be kind and assume good intent. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
By contributing you agree that your work is released under the
[MIT licence](LICENSE).
