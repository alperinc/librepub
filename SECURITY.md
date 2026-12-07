# Security

## Reporting a vulnerability

Please report security problems privately through GitHub's **"Report a
vulnerability"** button (Security → Advisories) on the repository, not in a
public issue. Include a sample file if the problem is triggered by one; mark it
as malicious so nobody opens it by accident. We aim to acknowledge reports
within a week and to publish a fix and an advisory together.

Supported versions: the latest release only (the project is pre-1.0).

## What LibrePub handles

Every input is an untrusted file from an unknown source: ZIP containers (EPUB,
KEPUB, DOCX), XML and HTML, PDF, MOBI/AZW3 binary records, images. Most
processing happens in the user's browser; the optional server runs the same
engine for OCR and large jobs.

## Threats and defences

Each defence below has a test; the file is named in brackets.

| Threat | Defence |
|---|---|
| **Fake file types** | The type comes from the file's signature and structure, never its name or the browser's MIME type. A PDF renamed `.epub` is treated as a PDF. [`detect-image.test.ts`, server `api.test.ts`] |
| **ZIP bombs** | Limits on entry count (20 000), entry size (512 MiB), total size (1 GiB) and compression ratio (250:1 above 1 MiB). Sizes are checked while inflating, not trusted from headers, so lying headers fail too. [`security.test.ts`] |
| **Path traversal (zip-slip)** | Entry names containing NUL, a drive letter, an absolute path, or `..` segments that climb out of the root (with `/` or `\`) are dropped and reported; archives are read in memory, nothing is ever extracted to disk by entry name. The static server checks real paths stay inside the web root and refuses dotfiles. [`security.test.ts`, `static.test.ts`] |
| **XXE, entity expansion** | XML whose DOCTYPE declares entities is refused before parsing (billion laughs, external entities); external DTDs are never fetched, so no external resource is ever loaded. [`security.test.ts`] |
| **Script execution from books** | Book content is shown only in `<iframe sandbox>` **without** `allow-scripts`, with its own CSP; resources are `blob:` URLs. The page's CSP allows scripts only from the site plus build-time hashes. The editor's visual mode is disabled for chapters with scripts or forms. Exports never add scripts. [e2e `security-seo.spec.ts`: a hostile EPUB with `<script>`, `onerror`, `javascript:` links, iframes, objects, forms and remote images — nothing runs or loads] |
| **SSRF** | The server fetches nothing on behalf of users. The only outbound call is the operator-configured AI provider; its address is resolved and checked against private, loopback, link-local and metadata ranges (unless the operator allows a private one for local Ollama), redirects are not followed. [server `api.test.ts`, `runtime.test.ts`] |
| **Command injection** | The only external program is Tesseract, run with `execFile` (no shell), a validated argument array (language codes from an allow-list), a minimal environment, inside the job's temp directory, with a timeout. [`ocr-engines.test.ts`, `runtime.test.ts`] |
| **Resource exhaustion** | Upload size, job timeout, global concurrency, per-client jobs, queue length and per-client rate limits on `/api`. Each job runs in its own worker thread with a memory cap and is terminated on timeout or cancel. In the browser, the engine runs in a Web Worker that is terminated on cancel. [server `api.test.ts`, `runtime.test.ts`] |
| **Leftover files** | Each job gets its own temp directory. The upload is deleted when the job ends, the result after a TTL (30 min default) or when the user deletes it; stale directories are removed at start-up. [`runtime.test.ts`] |
| **Job enumeration** | Job ids are random; every request needs the job's bearer token, which the server stores only as a hash. Unknown and foreign jobs both return 404. [`api.test.ts`] |
| **Overwriting originals** | Nothing writes back to the user's file. Every result is a new download with a new name. |
| **DRM** | DRM is detected (EPUB `encryption.xml` with non-font algorithms, Adobe/Apple/Kindle schemes, MOBI encryption flags, PDF security handlers and copy restrictions) and the file is refused with an explanation. There is no removal code. [`security.test.ts`, `mobi.test.ts`, e2e] |
| **Clickjacking, framing** | `frame-ancestors 'none'` on every page; `base-uri 'none'`, `object-src 'none'`. [e2e `security-seo.spec.ts`] |

## Privacy

* No accounts, no analytics, no cookies. The browser keeps reader progress and
  bookmarks in `localStorage`, and a file handed between tools in IndexedDB for
  at most ten minutes.
* The server logs no query strings, file names or contents; uploads live only
  in the job's temp directory.
* AI restoration is **off** unless the operator configures a provider *and* the
  user ticks consent for that job. Only suspect paragraphs are sent, without
  metadata. Without consent the request is refused by the server, not only
  hidden in the UI (server `api.test.ts`). Books are never used for training by LibrePub; check your
  provider's own terms.
* Optional cover and metadata lookup in the metadata editor goes to Open Library
  only when the user presses the button.

## Deployment checklist

* Run the Docker image as shipped: non-root, read-only filesystem, `tmpfs` for
  `/tmp`, `cap_drop: ALL`, `no-new-privileges`, memory and PID limits
  (`docker-compose.yml`).
* Terminate TLS in a reverse proxy and set `LIBREPUB_TRUST_PROXY=1` so rate
  limits see client addresses; do not set it without a proxy.
* Keep `LIBREPUB_CORS_ORIGINS` empty unless the studio is served from another
  origin.
* Tune `LIBREPUB_MAX_UPLOAD_MB`, `LIBREPUB_CONCURRENCY` and the memory limit
  together.

## Known limits

* No encrypted-PDF fixture exists yet, so the PDF DRM refusal path is tested
  with stubs, not real encrypted files.
* The server has not been load-tested.
* No third-party penetration test has been done.
