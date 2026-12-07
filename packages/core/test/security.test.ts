import { describe, it, expect } from 'vitest';
import { deflateSync } from 'fflate';
import { readZip, writeZip, encodeUtf8, ZipLimitError, validateEpubBytes, parseXml, safeEntryName } from '../src/index.js';
import { CONTAINER_XML } from './helpers/broken.js';

const e = (name: string, text: string | Uint8Array) => ({ name, data: typeof text === 'string' ? encodeUtf8(text) : text });

describe('ZIP hardening', () => {
  it('rejects path traversal and absolute entry names', () => {
    expect(safeEntryName('../../evil.txt')).toBeNull();
    expect(safeEntryName('a/../../evil.txt')).toBeNull();
    expect(safeEntryName('/etc/passwd')).toBeNull();
    expect(safeEntryName('C:/Windows/x')).toBeNull();
    expect(safeEntryName(['a', '..', '..', 'x'].join(String.fromCharCode(92)))).toBeNull();
    expect(safeEntryName('ok/./file.txt')).toBe('ok/file.txt');
    const z = writeZip([e('mimetype', 'application/epub+zip'), e('../../evil.txt', 'x'), e('/abs.txt', 'y'), e('fine.txt', 'z')]);
    const r = readZip(z);
    expect(r.entries.map((x) => x.name)).toEqual(['mimetype', 'fine.txt']);
    expect(r.issues.filter((i) => i.code === 'unsafe-path')).toHaveLength(2);
  });

  it('refuses entries with a bomb-like compression ratio', () => {
    const zeros = new Uint8Array(64 * 1024 * 1024);
    const z = writeZip([e('mimetype', 'application/epub+zip'), { name: 'bomb.bin', data: zeros }]);
    expect(z.length).toBeLessThan(200 * 1024);
    expect(() => readZip(z)).toThrow(ZipLimitError);
  });

  it('enforces total-size and entry-count limits', () => {
    const z = writeZip(Array.from({ length: 50 }, (_, i) => e(`f${i}.txt`, 'abc')));
    expect(() => readZip(z, { limits: { maxEntries: 10 } })).toThrow(ZipLimitError);
    const big = writeZip([{ name: 'a.bin', data: new Uint8Array(2 * 1024 * 1024).map((_, i) => (i * 7919) & 255) }]);
    expect(() => readZip(big, { limits: { maxTotalSize: 1024 * 1024 } })).toThrow(ZipLimitError);
  });

  it('never allocates more than a lying header declares', () => {
    const payload = new Uint8Array(1024 * 1024).fill(65);
    const z = writeZip([{ name: 'lie.txt', data: payload }]);
    // Patch declared uncompressed size (local @22, central @24) down to 100 bytes.
    const dv = new DataView(z.buffer);
    const cdOffset = dv.getUint32(z.length - 22 + 16, true);
    dv.setUint32(22, 100, true);
    dv.setUint32(cdOffset + 24, 100, true);
    const r = readZip(z);
    expect(r.entries[0].data!.length).toBe(100);
    expect(r.issues.some((i) => i.code === 'crc-mismatch')).toBe(true);
  });

  it('validator reports a bomb as a security finding instead of crashing', () => {
    const z = writeZip([e('mimetype', 'application/epub+zip'), { name: 'bomb.bin', data: new Uint8Array(64 * 1024 * 1024) }]);
    const report = validateEpubBytes(z);
    expect(report.valid).toBe(false);
    expect(report.findings[0].code).toBe('SEC-001');
  });
});

describe('XML hardening', () => {
  it('refuses external entities (XXE)', () => {
    const r = parseXml('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><x>&xxe;</x>');
    expect(r.doc).toBeNull();
    expect(r.problems[0].message).toMatch(/refused/);
  });

  it('refuses entity expansion bombs', () => {
    const r = parseXml('<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><lolz>&lol2;</lolz>');
    expect(r.doc).toBeNull();
  });

  it('an EPUB whose OPF carries an XXE payload is reported, not processed', () => {
    const opf = `<?xml version="1.0"?><!DOCTYPE package [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>&xxe;</dc:title></metadata><manifest/><spine/></package>`;
    const z = writeZip([{ name: 'mimetype', data: encodeUtf8('application/epub+zip'), store: true }, e('META-INF/container.xml', CONTAINER_XML), e('OEBPS/content.opf', opf)]);
    const report = validateEpubBytes(z);
    expect(report.valid).toBe(false);
    expect(report.findings.some((f) => f.severity === 'critical')).toBe(true);
    expect(JSON.stringify(report)).not.toContain('root:');
  });

  it('detects DRM and refuses to treat the book as editable', () => {
    const enc = `<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/c1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>`;
    const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="u"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="u">x</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2020-01-01T00:00:00Z</meta></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`;
    const z = writeZip([{ name: 'mimetype', data: encodeUtf8('application/epub+zip'), store: true }, e('META-INF/container.xml', CONTAINER_XML), e('META-INF/encryption.xml', enc), e('META-INF/rights.xml', '<rights xmlns="http://ns.adobe.com/adept"/>'), e('OEBPS/content.opf', opf), e('OEBPS/c1.xhtml', 'ENCRYPTEDBYTES')]);
    const report = validateEpubBytes(z);
    expect(report.drm.protected).toBe(true);
    expect(report.drm.scheme).toBe('adobe-adept');
    expect(report.findings.find((f) => f.code === 'DRM-001')?.severity).toBe('critical');
  });
});
