/**
 * Local project library in IndexedDB (documents + JPEG thumbnails). Everything stays in the
 * browser profile; nothing is uploaded.
 */
import { validateDocument, type SceneDocument } from '../engine';

export interface ProjectRecord {
  id: string;
  name: string;
  updated: number;
  created: number;
  thumb: string; // data URL (JPEG)
  doc: SceneDocument;
}

const DB = 'glyphos';
const STORE = 'projects';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }).createIndex('updated', 'updated');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      }),
  );
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const all = await tx<ProjectRecord[]>('readonly', (s) => s.getAll() as IDBRequest<ProjectRecord[]>);
  return all.sort((a, b) => b.updated - a.updated);
}

export async function getProject(id: string): Promise<ProjectRecord | undefined> {
  const r = await tx<ProjectRecord | undefined>('readonly', (s) => s.get(id) as IDBRequest<ProjectRecord | undefined>);
  if (!r) return undefined;
  return { ...r, doc: validateDocument(r.doc).doc };
}

export async function putProject(p: ProjectRecord): Promise<void> {
  await tx('readwrite', (s) => s.put(p));
}

export async function deleteProject(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

/** Downscale a PNG data URL to a small JPEG thumbnail. */
export function makeThumbnail(pngDataUrl: string, w = 320, h = 200): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d')!;
      g.fillStyle = '#000';
      g.fillRect(0, 0, w, h);
      const s = Math.max(w / img.width, h / img.height);
      g.drawImage(img, (w - img.width * s) / 2, (h - img.height * s) / 2, img.width * s, img.height * s);
      resolve(c.toDataURL('image/jpeg', 0.78));
    };
    img.onerror = () => resolve('');
    img.src = pngDataUrl;
  });
}

export function newProjectId(): string {
  return `p_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}
