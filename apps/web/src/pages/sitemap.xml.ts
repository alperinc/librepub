import type { APIRoute } from 'astro';
import { LOCALES, localePath } from '../i18n/ui';
import { TOOLS } from '../i18n/tools';

/** Sitemap with hreflang alternates for every page in both languages. */
export const GET: APIRoute = ({ site }) => {
  const slugs = ['', ...TOOLS.map((t) => t.slug), 'privacy', 'about'];
  const href = (l: (typeof LOCALES)[number], s: string) => new URL(localePath(l, s), site).href;
  const urls = slugs.flatMap((s) =>
    LOCALES.map(
      (l) => `  <url>
    <loc>${href(l, s)}</loc>
${LOCALES.map((a) => `    <xhtml:link rel="alternate" hreflang="${a}" href="${href(a, s)}"/>`).join('\n')}
    <xhtml:link rel="alternate" hreflang="x-default" href="${href('en', s)}"/>
  </url>`,
    ),
  );
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join('\n')}
</urlset>
`;
  return new Response(body, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
};
