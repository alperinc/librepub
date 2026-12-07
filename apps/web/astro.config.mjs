// @ts-check
import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';

// The public URL is used for canonical links, hreflang, the sitemap and Open
// Graph. Set SITE_URL when deploying under another domain.
const site = process.env.SITE_URL ?? 'https://librepub.org';
const api = process.env.LIBREPUB_API_PROXY ?? 'http://127.0.0.1:8787';
// An API on another origin (PUBLIC_LIBREPUB_API) must be allowed in connect-src.
const apiOrigin = (() => {
  try {
    return process.env.PUBLIC_LIBREPUB_API ? new URL(process.env.PUBLIC_LIBREPUB_API).origin : null;
  } catch {
    return null;
  }
})();

export default defineConfig({
  site,
  trailingSlash: 'never',
  build: { format: 'file' },
  integrations: [preact()],
  security: {
    // Every page gets a CSP <meta>: scripts only from this origin plus the
    // hashes of Astro's own inline scripts. Book previews are srcdoc iframes,
    // which inherit this policy as well as their own stricter one.
    csp: {
      directives: [
        "default-src 'self'",
        `connect-src 'self' blob: https://openlibrary.org${apiOrigin ? ` ${apiOrigin}` : ''}`,
        "img-src 'self' blob: data: https://covers.openlibrary.org",
        "font-src 'self' blob: data:",
        "media-src 'self' blob:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ],
      // Book styles inside previews are inline <style> elements and attributes;
      // with 'unsafe-inline' Astro emits no style hashes (scripts keep theirs).
      styleDirective: { resources: ["'self'", 'blob:', "'unsafe-inline'"] },
    },
  },
  vite: {
    worker: { format: 'es' },
    server: { proxy: { '/api': { target: api, changeOrigin: false } } },
    optimizeDeps: { exclude: ['pdfjs-dist'] },
    build: { chunkSizeWarningLimit: 3000 },
  },
});
