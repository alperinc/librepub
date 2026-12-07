import { writeZip, encodeUtf8 } from '../../src/index.js';
import { PNG_1x1 } from './sample.js';

const e = (name: string, text: string | Uint8Array, store = false) => ({ name, data: typeof text === 'string' ? encodeUtf8(text) : text, store });

export const CONTAINER_XML = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

/** An EPUB 2 book with many classic defects. */
export function brokenEpub2(): Uint8Array {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="missing-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Bozuk Kitap</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Yazar, Deneme">Deneme Yazar</dc:creator>
    <dc:language>Turkish</dc:language>
    <dc:identifier id="bookid">urn:uuid:12345678-1234-4123-8123-123456789abc</dc:identifier>
    <dc:date>May 3, 2010</dc:date>
    <dc:subject></dc:subject>
    <meta name="cover" content="cover.png"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/CH2.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="Styles/missing.css" media-type="text/css"/>
    <item id="img" href="Images/cover.png" media-type="image/jpeg"/>
    <item id="ch1" href="Text/ch1-copy.xhtml" media-type="application/xhtml+xml"/>
    <item id="font" href="Fonts/f.ttf" media-type="application/x-font-ttf"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ghost"/>
  </spine>
  <guide><reference type="toc" title="TOC" href="Text/nothere.xhtml"/></guide>
</package>`;
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="wrong-uid"/></head>
  <docTitle><text>Bozuk Kitap</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>Bir</text></navLabel><content src="Text/ch1.xhtml"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>İki</text></navLabel><content src="Text/ch2.xhtml"/></navPoint>
    <navPoint id="n3" playOrder="3"><navLabel><text>Yok</text></navLabel><content src="Text/gone.xhtml"/></navPoint>
  </navMap>
</ncx>`;
  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Bir</title><link rel="stylesheet" href="../Styles/missing.css" type="text/css"/></head>
<body>
<h1 id="top">Birinci&nbsp;Bölüm</h1>
<p id="p">Şöyle&mdash;böyle bir gün.</p>
<p id="p">İkinci paragraf.</p>
<p id="1st">Geçersiz kimlik. <a href="#1st">kendine</a> <a href="extra.xhtml">ek</a></p>
<p><img src="../Images/cover.png"/></p>
</body>
</html>`;
  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>İki</title></head>
<body>
<h1>İkinci Bölüm</h1>
<p>Kapanmamış paragraf<br>
<p>Bir diğeri</b> ve son.
</body>
</html>`;
  const extra = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ek</title></head><body><p>Ek sayfa.</p></body></html>`;
  const copy = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Kopya</title></head><body><p>Kopya.</p></body></html>`;
  return writeZip([
    e('META-INF/container.xml', CONTAINER_XML),
    e('mimetype', 'application/epub+zip'),
    e('OEBPS/content.opf', opf),
    e('OEBPS/toc.ncx', ncx),
    e('OEBPS/Text/ch1.xhtml', ch1),
    e('OEBPS/Text/ch2.xhtml', ch2),
    e('OEBPS/Text/extra.xhtml', extra),
    e('OEBPS/Text/ch1-copy.xhtml', copy),
    e('OEBPS/Images/cover.png', PNG_1x1),
    e('OEBPS/Fonts/f.ttf', new Uint8Array([0, 1, 0, 0, 0, 0])),
    e('__MACOSX/OEBPS/._ch1.xhtml', 'junk'),
  ]);
}

/** EPUB 3 with no nav and no dcterms:modified, an empty title and missing language. */
export function brokenEpub3(): Uint8Array {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:aaaaaaaa-1234-4123-8123-123456789abc</dc:identifier>
    <dc:title></dc:title>
  </metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`;
  const doc = (t: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${t}</title></head><body>${body}</body></html>`;
  const words = 'Bu bir deneme metnidir ve bu kitap için yazıldı. Çok güzel bir gün daha başladı ama her şey değişti. Sonra o gün bir kez daha geldi ve ben de gittim. '.repeat(5);
  return writeZip([
    e('mimetype', 'application/epub+zip', true),
    e('META-INF/container.xml', CONTAINER_XML.replace('OEBPS/content.opf', 'content.opf')),
    e('content.opf', opf),
    e('c1.xhtml', doc('Bir', `<h1>Başlangıç</h1><p>${words}</p><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`)),
    e('c2.xhtml', doc('İki', `<h1>Son</h1><p>${words}</p>`)),
  ]);
}

/** A clean, typical calibre-era EPUB 2 book. */
export function validEpub2(): Uint8Array {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Eski Kitap</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Kaya, Ali">Ali Kaya</dc:creator>
    <dc:contributor opf:role="trl">Zeynep Ak</dc:contributor>
    <dc:language>tr</dc:language>
    <dc:identifier id="BookId" opf:scheme="UUID">0f8fad5b-d9cb-469f-a165-70867728950e</dc:identifier>
    <dc:identifier opf:scheme="ISBN">9780306406157</dc:identifier>
    <dc:date opf:event="publication">2001-04-02</dc:date>
    <meta name="cover" content="cover-img"/>
    <meta name="calibre:series" content="Eskiler"/>
    <meta name="calibre:series_index" content="3.0"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-img" href="cover.png" media-type="image/png"/>
    <item id="css" href="style.css" media-type="text/css"/>
  </manifest>
  <spine toc="ncx"><itemref idref="cover"/><itemref idref="c1"/><itemref idref="c2"/></spine>
  <guide><reference type="cover" title="Kapak" href="cover.xhtml"/><reference type="text" title="Metin" href="c1.xhtml"/></guide>
</package>`;
  const xhtml = (t: string, body: string) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr">
<head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"/><title>${t}</title><link href="style.css" rel="stylesheet" type="text/css"/></head>
<body>${body}</body></html>`;
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="0f8fad5b-d9cb-469f-a165-70867728950e"/></head>
  <docTitle><text>Eski Kitap</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>Birinci</text></navLabel><content src="c1.xhtml"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>İkinci</text></navLabel><content src="c2.xhtml#s2"/></navPoint>
  </navMap>
</ncx>`;
  return writeZip([
    e('mimetype', 'application/epub+zip', true),
    e('META-INF/container.xml', CONTAINER_XML),
    e('OEBPS/content.opf', opf),
    e('OEBPS/toc.ncx', ncx),
    e('OEBPS/cover.xhtml', xhtml('Kapak', '<div><img src="cover.png" alt="Kapak"/></div>')),
    e('OEBPS/c1.xhtml', xhtml('Birinci', '<h1>Birinci&nbsp;Bölüm</h1><p>Metin bir.</p><p><big>Büyük</big> yazı.</p>')),
    e('OEBPS/c2.xhtml', xhtml('İkinci', '<h1 id="s2">İkinci Bölüm</h1><p>Metin iki.</p>')),
    e('OEBPS/cover.png', PNG_1x1),
    e('OEBPS/style.css', 'p { text-indent: 1em; }'),
  ]);
}
