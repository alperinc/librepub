import { readZip, writeZip, type ZipArchive, type ZipIssue, type ReadZipOptions } from '../zip/zip.js';
import { decodeText, encodeUtf8 } from '../util/bytes.js';

/**
 * The file set of an OCF container: ordered paths → bytes. Mutable; every
 * LibrePub operation works on a copy so the user's original is never changed.
 */
export class Container {
  private files = new Map<string, Uint8Array>();
  /** Lower-cased path → real path, for case-insensitive lookups during repair. */
  private lower = new Map<string, string>();

  static fromZip(bytes: Uint8Array, options?: ReadZipOptions): { container: Container; zip: ZipArchive } {
    const zip = readZip(bytes, options);
    const c = new Container();
    for (const e of zip.entries) if (e.data) c.set(e.name, e.data);
    return { container: c, zip };
  }

  static fromEntries(entries: Iterable<[string, Uint8Array]>): Container {
    const c = new Container();
    for (const [p, d] of entries) c.set(p, d);
    return c;
  }

  clone(): Container {
    const c = new Container();
    for (const [p, d] of this.files) c.set(p, d);
    return c;
  }

  has(path: string): boolean {
    return this.files.has(path);
  }

  get(path: string): Uint8Array | undefined {
    return this.files.get(path);
  }

  /** Find a path ignoring case (EPUB paths are case-sensitive; readers on Windows are not). */
  findCaseInsensitive(path: string): string | undefined {
    return this.lower.get(path.toLowerCase());
  }

  text(path: string): string | undefined {
    const b = this.files.get(path);
    return b ? decodeText(b).text : undefined;
  }

  set(path: string, data: Uint8Array | string): void {
    const bytes = typeof data === 'string' ? encodeUtf8(data) : data;
    this.files.set(path, bytes);
    this.lower.set(path.toLowerCase(), path);
  }

  delete(path: string): boolean {
    this.lower.delete(path.toLowerCase());
    return this.files.delete(path);
  }

  rename(from: string, to: string): void {
    const d = this.files.get(from);
    if (!d) return;
    this.delete(from);
    this.set(to, d);
  }

  paths(): string[] {
    return [...this.files.keys()];
  }

  get size(): number {
    return this.files.size;
  }

  totalBytes(): number {
    let n = 0;
    for (const d of this.files.values()) n += d.length;
    return n;
  }

  /** Write as an OCF ZIP: "mimetype" first and stored, everything else deflated. */
  toZip(options: { level?: number } = {}): Uint8Array {
    const entries = [] as { name: string; data: Uint8Array; store?: boolean }[];
    entries.push({ name: 'mimetype', data: encodeUtf8('application/epub+zip'), store: true });
    const rest = this.paths().filter((p) => p !== 'mimetype');
    // META-INF first after mimetype, then the rest in their existing order.
    rest.sort((a, b) => Number(!a.startsWith('META-INF/')) - Number(!b.startsWith('META-INF/')));
    for (const p of rest) entries.push({ name: p, data: this.files.get(p)! });
    return writeZip(entries, { level: options.level ?? 9 });
  }
}

export type { ZipIssue };
