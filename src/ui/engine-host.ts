/** Holds the editor's Engine instance so non-viewport UI (top bar, profiler) can reach it. */
import type { Engine } from '../engine';

let current: Engine | null = null;
const listeners = new Set<(e: Engine | null) => void>();

export function setEditorEngine(e: Engine | null): void {
  current = e;
  for (const l of listeners) l(e);
}

export function getEditorEngine(): Engine | null {
  return current;
}

export function onEditorEngine(fn: (e: Engine | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function download(name: string, data: Blob | string, type = 'application/octet-stream'): void {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'scene';
}
