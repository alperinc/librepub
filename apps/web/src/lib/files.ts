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
    const timer = window.setTimeout(() => reject(new Error('Storage timeout')), 15000);
    req.onblocked = () => reject(new Error('Storage blocked'));
    req.onsuccess = () => {
      clearTimeout(timer);
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => { clearTimeout(timer); reject(req.error); };
  });
}

async function transaction<T>(action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('Transfer aborted'));
    });
  } finally {
    db.close();
  }
}

// Blob storage avoids serializing a large typed array into a single IDB value.
export async function handOff(file: LoadedFile): Promise<void> {
  const blob = new Blob([file.bytes as BlobPart]);
  await transaction(store => store.put({ blob, fileName: file.fileName, at: Date.now() }, 'file'));
}

export async function takeHandOff(): Promise<LoadedFile | null> {
  try {
    const v = await transaction(store => {
      const request = store.get('file');
      store.delete('file');
      return request;
    });
    if (!v || Date.now() - v.at > 600000) return null;
    const bytes = v.blob ? new Uint8Array(await v.blob.arrayBuffer()) : v.bytes;
    return { bytes, fileName: v.fileName, size: bytes.length };
  } catch {
    return null;
  }
}

export async function openIn(file: LoadedFile, href: string): Promise<void> {
  const tr = document.documentElement.lang.startsWith('tr');
  const dialog = document.createElement('dialog');
  dialog.className = 'lp-loading';
  const status = document.createElement('strong');
  status.setAttribute('role', 'status');
  status.textContent = tr ? 'Kitap aktarılıyor…' : 'Transferring book…';
  const title = document.createElement('span');
  title.textContent = file.fileName;
  const bar = document.createElement('div');
  bar.className = 'lp-track';
  dialog.append(status, title, bar);
  dialog.setAttribute('aria-label', status.textContent);
  document.body.append(dialog);
  dialog.showModal();
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.oncancel = e => e.preventDefault();
  window.addEventListener('pagehide', close, { once: true });
  let timeout = 0;
  try {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await Promise.race([handOff(file), new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => reject(new Error('Storage timeout')), 30000);
    })]);
    location.href = href + (href.includes('?') ? '&' : '?') + 'file=handoff';
  } catch {
    status.textContent = tr ? 'Dosya aktarılamadı. Araçta tekrar seçin.' : 'Transfer failed. Select the file directly in the tool.';
    bar.remove();
    const link = document.createElement('a');
    link.href = href;
    link.textContent = tr ? 'Aracı aç' : 'Open tool';
    const back = document.createElement('button');
    back.className = 'btn btn--ghost';
    back.textContent = tr ? 'Geri dön' : 'Go back';
    back.onclick = close;
    dialog.oncancel = close;
    dialog.append(link, back);
    link.focus();
  } finally { clearTimeout(timeout); }
}

export function wantsHandOff(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('file') === 'handoff';
}
