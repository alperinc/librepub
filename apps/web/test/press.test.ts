import { describe, expect, it } from 'vitest';
import { targetsFor } from '@librepub/core';
import { PRESS_FORMATS, toolFor } from '../src/islands/Press';
import { TOOLS } from '../src/i18n/tools';

describe('home format picker', () => {
  it('offers only formats core can write', () => {
    for (const f of PRESS_FORMATS) expect(targetsFor('epub').concat('epub')).toContain(f);
  });

  it('every pair it offers is a conversion core performs', () => {
    for (const from of PRESS_FORMATS)
      for (const to of PRESS_FORMATS) if (from !== to) expect(targetsFor(from)).toContain(to);
  });

  it('opens a real tool page for every pair', () => {
    const slugs = new Set(TOOLS.map((t) => t.slug));
    for (const from of PRESS_FORMATS)
      for (const to of PRESS_FORMATS) {
        if (from === to) continue;
        const [slug, query] = toolFor(from, to).split('?');
        expect(slugs.has(slug)).toBe(true);
        if (slug === 'convert') expect(query).toBe(`to=${to}`);
      }
    expect(toolFor('pdf', 'epub')).toBe('pdf-to-epub');
    expect(toolFor('epub', 'kepub')).toBe('epub-to-kepub');
  });
});
