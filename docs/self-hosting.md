# Self-hosting LibrePub

Most of LibrePub runs in the visitor's browser, so the studio is a static site.
The server adds the things a browser cannot do well: server-side OCR with native Tesseract,
optional AI restoration, and very large files. It also serves the static
site next to the API.

## Docker (recommended)

```bash
docker compose up -d --build
# http://127.0.0.1:8080
```

The image (Node 24, Tesseract 5 with Turkish and English models) runs as a
non-root user on a read-only filesystem with all capabilities dropped, a
process limit and a memory limit (see [`docker-compose.yml`](../docker-compose.yml)).
The port is bound to `127.0.0.1`: put a TLS-terminating reverse proxy
(Caddy, nginx, Traefik) in front and set `LIBREPUB_TRUST_PROXY=1` so rate
limits see real client addresses.

Set `SITE_URL` at build time to your public address; it is used for canonical
URLs, the sitemap and social previews:

```bash
SITE_URL=https://books.example.org docker compose up -d --build
```

## From source

Requirements: Node.js 22 or newer (24 recommended).

```bash
npm install
npm run build
npm run serve          # studio + API at http://127.0.0.1:8080
```

OCR needs the `tesseract` executable with the `tur` and `eng` models on `PATH`
(or `LIBREPUB_TESSERACT=/path/to/tesseract`). Browser OCR on the static site does not require this executable. Without it the server still
works: scanned pages are kept as images and the page says so.

## Static only

`apps/web/dist` (after `npm run build`) can be hosted on any static host.
Build the web app with PUBLIC_LIBREPUB_STATIC=1. Browser tools, including Turkish and English OCR via bundled Tesseract.js, work without an API. Optional AI restoration and other server jobs are unavailable. To use a
server on another origin, build with `PUBLIC_LIBREPUB_API=https://api.example.org`
and list the site in `LIBREPUB_CORS_ORIGINS` on the server.

## Windows / IIS (Plesk)

Run the following on the Windows build machine with Node.js 22+ installed.

```powershell
npm ci
$env:SITE_URL = "https://books.example.org"
.\build-plesk.ps1
```

The script builds the static site with browser OCR enabled, prepares startup scripts and includes the IIS configuration. Upload the generated ZIP contents to the document root. IIS requires URL Rewrite. See [Plesk instructions](../PLESK-TR.md).

Behind Cloudflare in "Full (strict)" mode the origin needs a certificate
Cloudflare trusts, for example a Cloudflare Origin CA certificate for the
domain and its subdomains.

## Configuration

All settings are environment variables with safe defaults
([`packages/server/src/config.ts`](../packages/server/src/config.ts)):

| Variable | Default | Meaning |
|---|---|---|
| `LIBREPUB_HOST` / `LIBREPUB_PORT` | `127.0.0.1` / `8787` | Listen address |
| `LIBREPUB_WEB_ROOT` | – | Built studio (`apps/web/dist`) to serve next to the API |
| `LIBREPUB_MAX_UPLOAD_MB` | `100` | Largest upload |
| `LIBREPUB_JOB_TIMEOUT_S` | `300` | Worker is killed after this |
| `LIBREPUB_CONCURRENCY` | CPUs − 1 | Jobs running at once |
| `LIBREPUB_PER_CLIENT_JOBS` | `2` | Jobs one client may have open |
| `LIBREPUB_QUEUE_MAX` | `50` | Waiting jobs |
| `LIBREPUB_RESULT_TTL_MIN` | `30` | Results deleted after this |
| `LIBREPUB_RATE_LIMIT` / `LIBREPUB_JOBS_PER_MINUTE` | `120` / `10` | Per client, `/api` only |
| `LIBREPUB_TESSERACT` | `tesseract` | Path, or `off` |
| `LIBREPUB_AI_PROVIDER` | – | `openai`, `qwen` or `ollama`; needs `LIBREPUB_AI_MODEL` |
| `LIBREPUB_AI_BASE_URL` / `LIBREPUB_AI_API_KEY` | – | Provider endpoint and key |
| `LIBREPUB_AI_ALLOW_PRIVATE` | – | `1` to allow a provider on a private address (local Ollama) |
| `LIBREPUB_CORS_ORIGINS` | – | Comma-separated origins; empty = same origin |
| `LIBREPUB_TRUST_PROXY` | – | `1` behind a reverse proxy |
| `LIBREPUB_TMP_DIR` | OS temp | Parent of per-job temp directories |

The web build reads `SITE_URL` (canonical URLs, sitemap) and, when the API lives
on another origin, `PUBLIC_LIBREPUB_API`.

AI restoration stays off unless a provider is configured, and even then each
user must consent per job. Book content is never stored by the server beyond
the job's lifetime and never used for training.

