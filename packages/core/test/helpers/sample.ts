import type { BookDoc } from '../../src/doc/model.js';

/** 1×1 PNG. */
export const PNG_1x1 = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

export function sampleBook(): BookDoc {
  return {
    meta: {
      title: 'Kayıp Şehir',
      subtitle: 'Bir Deneme',
      creators: [{ name: 'Ayşe Yılmaz', role: 'aut', fileAs: 'Yılmaz, Ayşe' }, { name: 'Can Öz', role: 'trl' }],
      language: 'tr',
      publisher: 'Örnek Yayınları',
      date: '2024-05-01',
      isbn: '978-0-306-40615-7',
      description: 'Bir test kitabı.',
      subjects: ['Roman', 'Deneme'],
      rights: 'CC BY 4.0',
      series: 'Şehirler',
      seriesIndex: '2',
    },
    chapters: [
      {
        id: 'c1',
        title: 'Birinci Bölüm',
        blocks: [
          { t: 'h', level: 1, c: [{ t: 'text', v: 'Birinci Bölüm' }] },
          { t: 'p', c: [{ t: 'text', v: 'Şehrin ' }, { t: 'em', c: [{ t: 'text', v: 'ışıkları' }] }, { t: 'text', v: ' söndü.' }, { t: 'noteref', note: 'n1', label: '1' }] },
          { t: 'h', level: 2, id: 'kisim', c: [{ t: 'text', v: 'Kısım' }] },
          { t: 'p', c: [{ t: 'strong', c: [{ t: 'text', v: 'Güçlü' }] }, { t: 'text', v: ' & <özel> karakterler. ' }, { t: 'link', href: '#son', c: [{ t: 'text', v: 'Son' }] }] },
          { t: 'figure', src: 'img1', alt: 'Bir nokta', caption: [{ t: 'text', v: 'Şekil 1' }] },
        ],
        notes: [{ id: 'n1', label: '1', c: [{ t: 'p', c: [{ t: 'text', v: 'Dipnot metni.' }] }] }],
      },
      {
        id: 'c2',
        title: 'İkinci Bölüm',
        blocks: [
          { t: 'h', level: 1, c: [{ t: 'text', v: 'İkinci Bölüm' }] },
          { t: 'quote', c: [{ t: 'p', c: [{ t: 'text', v: 'Alıntı.' }] }] },
          { t: 'list', ordered: true, items: [[{ t: 'p', c: [{ t: 'text', v: 'Bir' }] }], [{ t: 'p', c: [{ t: 'text', v: 'İki' }] }]] },
          { t: 'hr' },
          { t: 'p', id: 'son', c: [{ t: 'text', v: 'Son.' }] },
        ],
        notes: [],
      },
    ],
    resources: [
      { id: 'img1', name: 'nokta.png', mediaType: 'image/png', data: PNG_1x1 },
      { id: 'cover', name: 'kapak.png', mediaType: 'image/png', data: PNG_1x1 },
    ],
    cover: 'cover',
    warnings: [],
  };
}
