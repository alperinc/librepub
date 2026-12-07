/**
 * Serves the built web studio (apps/web/dist) when LIBREPUB_WEB_ROOT is set,
 * so one process can host pages and API. Only GET/HEAD, only files inside the
 * root (no traversal, no dotfiles, no symlinks out), clean URLs map to
 * `<slug>.html`, and unknown paths get the 404 page.
 */
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.wasm': 'application/wasm',
};

/**
 * Pages carry their own CSP <meta> (script hashes from the build); the header
 * adds what a meta element cannot express. Scripts (the engine worker takes
 * its policy from this header) may load same-origin data and use WebAssembly.
 */
const PAGE_CSP = "frame-ancestors 'none'; base-uri 'none'; object-src 'none'";
const ASSET_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob: data:; img-src 'self' blob: data:; font-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export interface StaticSite {
  /** Serves the request, or returns false when it is not a static path. */
  handle(req: FastifyRequest, reply: FastifyReply): Promise<boolean>;
}

export async function createStaticSite(rootDir: string): Promise<StaticSite> {
  const root = await realpath(resolve(rootDir));

  async function file(rel: string): Promise<{ path: string; size: number; mtime: Date } | null> {
    const full = resolve(root, rel);
    if (full !== root && !full.startsWith(root + sep)) return null;
    try {
      const real = await realpath(full);
      if (real !== root && !real.startsWith(root + sep)) return null;
      const s = await stat(real);
      return s.isFile() ? { path: real, size: s.size, mtime: s.mtime } : null;
    } catch {
      return null;
    }
  }

  /** Candidate files for a URL path, most specific first. */
  function candidates(pathname: string): string[] | null {
    let p: string;
    try {
      p = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    if (p.includes('\0') || p.includes('\\')) return null;
    const parts = p.split('/').filter(Boolean);
    if (parts.some((x) => x === '..' || x === '.' || x.startsWith('.'))) return null;
    if (parts.length === 0) return ['index.html'];
    const rel = parts.join('/');
    if (extname(rel)) return [rel];
    return [`${rel}.html`, `${rel}/index.html`];
  }

  async function send(req: FastifyRequest, reply: FastifyReply, f: { path: string; size: number; mtime: Date }, status = 200) {
    const ext = extname(f.path).toLowerCase();
    const etag = `W/"${f.size.toString(16)}-${f.mtime.getTime().toString(16)}"`;
    reply.header('Content-Type', TYPES[ext] ?? 'application/octet-stream');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Security-Policy', ext === '.html' ? PAGE_CSP : ASSET_CSP);
    // Hashed build assets never change; everything else is revalidated.
    reply.header('Cache-Control', f.path.includes(`${sep}_astro${sep}`) ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate');
    reply.header('ETag', etag);
    if (ext === '.html') reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (status === 200 && req.headers['if-none-match'] === etag) return reply.code(304).send();
    reply.header('Content-Length', f.size);
    reply.code(status);
    if (req.method === 'HEAD') return reply.send();
    return reply.send(createReadStream(f.path));
  }

  return {
    async handle(req, reply) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return false;
      const pathname = req.url.split('?')[0];
      if (pathname === '/api' || pathname.startsWith('/api/')) return false;
      // Canonical URLs have no trailing slash and no .html.
      if (pathname.length > 1 && pathname.endsWith('/')) {
        await reply.redirect(pathname.replace(/\/+$/, '') || '/', 301);
        return true;
      }
      if (pathname.endsWith('.html') && pathname !== '/404.html') {
        const clean = pathname.slice(0, -5).replace(/\/index$/, '') || '/';
        await reply.redirect(clean, 301);
        return true;
      }
      for (const c of candidates(pathname) ?? []) {
        const f = await file(c);
        if (f) {
          await send(req, reply, f);
          return true;
        }
      }
      const nf = await file('404.html');
      if (nf) {
        await send(req, reply, nf, 404);
        return true;
      }
      return false;
    },
  };
}
