/** Browser file helpers: reading, downloading, handing a file to another tool. */

export interface LoadedFile {
  bytes: Uint8Array;
  fileName: string;
  size: number;
}

export async function readFile(f: File): Promise<LoadedFile> {
  return { bytes: new Uint8Array(await f.arrayBuffer()), fileName: f.name, size: f.size };
}

/** Save bytes as a download. The object URL is revoked shortly after. */
export function download(bytes: Uint8Array, fileName: string, mediaType = 'application/octet-stream'): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mediaType.split(';')[0] }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/*
 * Hand-off between tools ("Open in the reader"): the file is put in this
 * browser's IndexedDB under one key and removed as soon as the next page
 * reads it. Nothing leaves the device.
 */
const DB = 'librepub';
const STORE = 'handoff';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function handOff(file: LoadedFile): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ bytes: file.bytes, fileName: file.fileName, at: Date.now() }, 'file');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** Take the handed-off file, if any (and if it is recent), and delete it. */
export async function takeHandOff(): Promise<LoadedFile | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openDb();
    const v = await new Promise<{ bytes: Uint8Array; fileName: string; at: number } | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const get = store.get('file');
      get.onsuccess = () => {
        store.delete('file');
        resolve(get.result);
      };
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    if (!v || Date.now() - v.at > 10 * 60_000) return null;
    return { bytes: v.bytes, fileName: v.fileName, size: v.bytes.length };
  } catch {
    return null;
  }
}

/** Navigate to another tool with a file. */
export async function openIn(file: LoadedFile, href: string): Promise<void> {
  await handOff(file);
  location.href = `${href}${href.includes('?') ? '&' : '?'}file=handoff`;
}

export function wantsHandOff(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('file') === 'handoff';
}
