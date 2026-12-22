/**
 * Editor store. The SceneDocument is immutable: every edit produces a new document, which is
 * what makes undo/redo, autosave and engine diffing trivial and exact.
 */
import { create } from 'zustand';
import {
  createEffect,
  createObject,
  normalizeObject,
  uid,
  validateDocument,
  type LogEntry,
  type FrameStats,
  type ObjectType,
  type ParamValue,
  type SceneDocument,
  type SceneObject,
  animOps,
} from '../engine';
import { PRESETS, presetById } from '../engine/presets';

export type Section = 'scene' | 'camera' | 'lighting' | 'render' | 'dither' | 'forces' | 'effects';
export type Selection = { kind: 'section'; section: Section } | { kind: 'object'; id: string };

const HISTORY_LIMIT = 200;
const COALESCE_MS = 700;
export const AUTOSAVE_KEY = 'glyphos.autosave.v1';

interface EditorState {
  doc: SceneDocument;
  presetId: string | null;
  selection: Selection;
  past: SceneDocument[];
  future: SceneDocument[];
  lastEdit: { key: string; time: number } | null;
  logs: LogEntry[];
  stats: FrameStats | null;
  playing: boolean;
  present: boolean;
  bottomMax: boolean;
  bottomTab: 'console' | 'profiler' | 'json' | 'timeline' | 'nodes';
  projectId: string | null;

  commit: (next: SceneDocument, key?: string) => void;
  loadDocument: (doc: SceneDocument, presetId?: string | null) => void;
  loadPreset: (id: string) => void;
  undo: () => void;
  redo: () => void;
  select: (s: Selection) => void;
  setSectionParam: (section: 'camera' | 'lighting' | 'render' | 'dither' | 'forces', key: string, value: ParamValue) => void;
  setMeta: (field: 'name' | 'description', value: string) => void;
  setSeed: (seed: number) => void;
  setObjectParam: (id: string, key: string, value: ParamValue) => void;
  setObjectField: (id: string, field: 'name' | 'visible' | 'parent', value: string | boolean | null) => void;
  addObject: (type: ObjectType) => void;
  removeObject: (id: string) => void;
  duplicateObject: (id: string) => void;
  moveObject: (id: string, dir: -1 | 1) => void;
  addEffect: (type: string) => void;
  removeEffect: (id: string) => void;
  moveEffect: (id: string, dir: -1 | 1) => void;
  toggleEffect: (id: string) => void;
  setEffectParam: (id: string, key: string, value: ParamValue) => void;
  pushLog: (e: LogEntry) => void;
  clearLogs: () => void;
  setStats: (s: FrameStats) => void;
  setPlaying: (p: boolean) => void;
  setPresent: (p: boolean) => void;
  setBottom: (tab: EditorState['bottomTab'], max?: boolean) => void;
  setProjectId: (id: string | null) => void;
}

const STRUCTURE_KEYS = new Set(['shape', 'surface', 'morphTo', 'species']);

function initialDocument(): { doc: SceneDocument; presetId: string | null } {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const pid = params.get('preset');
  const p = pid ? presetById(pid) : undefined;
  if (p) return { doc: p.build(), presetId: p.id };
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (raw) return { doc: validateDocument(JSON.parse(raw)).doc, presetId: null };
  } catch {
    /* storage unavailable or corrupt autosave: fall through */
  }
  return { doc: PRESETS[0].build(), presetId: PRESETS[0].id };
}

const mapObjects = (doc: SceneDocument, id: string, fn: (o: SceneObject) => SceneObject): SceneDocument => ({
  ...doc,
  objects: doc.objects.map((o) => (o.id === id ? fn(o) : o)),
});

export const useEditor = create<EditorState>((set, get) => {
  const init = initialDocument();
  return {
    doc: init.doc,
    presetId: init.presetId,
    selection: { kind: 'section', section: 'render' },
    past: [],
    future: [],
    lastEdit: null,
    logs: [],
    stats: null,
    playing: true,
    present: false,
    bottomMax: false,
    bottomTab: 'console',
    projectId: null,

    commit: (next, key) => {
      const { doc, past, lastEdit } = get();
      if (next === doc) return;
      const now = performance.now();
      const coalesce = key && lastEdit && lastEdit.key === key && now - lastEdit.time < COALESCE_MS;
      set({
        doc: next,
        past: coalesce ? past : [...past.slice(-HISTORY_LIMIT + 1), doc],
        future: [],
        lastEdit: key ? { key, time: now } : null,
      });
    },

    loadDocument: (doc, presetId = null) => {
      set({ doc, presetId, past: [], future: [], lastEdit: null, selection: { kind: 'section', section: 'render' } });
    },

    loadPreset: (id) => {
      const p = presetById(id);
      if (p) get().loadDocument(p.build(), id);
    },

    undo: () => {
      const { past, doc, future } = get();
      if (!past.length) return;
      set({ doc: past[past.length - 1], past: past.slice(0, -1), future: [doc, ...future], lastEdit: null });
    },

    redo: () => {
      const { past, doc, future } = get();
      if (!future.length) return;
      set({ doc: future[0], future: future.slice(1), past: [...past, doc], lastEdit: null });
    },

    select: (selection) => set({ selection }),

    setSectionParam: (section, key, value) => {
      const { doc, commit } = get();
      commit({ ...doc, [section]: { ...doc[section], [key]: value } }, `${section}.${key}`);
    },

    setMeta: (field, value) => {
      const { doc, commit } = get();
      commit({ ...doc, meta: { ...doc.meta, [field]: value } }, `meta.${field}`);
    },

    setSeed: (seed) => {
      const { doc, commit } = get();
      commit({ ...doc, seed: Math.max(0, Math.floor(seed)) % 2 ** 31 }, 'seed');
    },

    setObjectParam: (id, key, value) => {
      const { doc, commit } = get();
      commit(
        mapObjects(doc, id, (o) => {
          const next = { ...o, params: { ...o.params, [key]: value } };
          return STRUCTURE_KEYS.has(key) ? normalizeObject(next) : next;
        }),
        `obj.${id}.${key}`,
      );
    },

    setObjectField: (id, field, value) => {
      const { doc, commit } = get();
      if (field === 'parent') {
        // Reject cycles: the new parent may not be a descendant of the object.
        let p = value as string | null;
        while (p) {
          if (p === id) return;
          p = doc.objects.find((o) => o.id === p)?.parent ?? null;
        }
      }
      commit(mapObjects(doc, id, (o) => ({ ...o, [field]: value })), field === 'name' ? `obj.${id}.name` : undefined);
    },

    addObject: (type) => {
      const { doc, commit } = get();
      const n = doc.objects.filter((o) => o.type === type).length + 1;
      const defaults: Record<ObjectType, Record<string, ParamValue>> = {
        sdf: { shape: 'torus', color: [0.9, 0.75, 0.4] },
        points: { surface: 'sphere', count: 6000, render: 'glyph', size: 0.04 },
        group: {},
        particles: { count: 65536, emitterShape: 'sphere', render: 'density' },
        creature: { species: 'jellyfish', render: 'solid' },
        flock: { species: 'birds', count: 400 },
        automaton: { rule: 'life', resolution: 160 },
        nbody: { setup: 'collapse', count: 1024 },
      };
      const LABELS: Record<ObjectType, string> = { sdf: 'Solid', points: 'Points', group: 'Group', particles: 'Particles', creature: 'Creature', flock: 'Flock', automaton: 'Grid sim', nbody: 'N-body' };
      const label = LABELS[type];
      const o = createObject(type, `${label} ${n}`, defaults[type]);
      commit({ ...doc, objects: [...doc.objects, o] });
      set({ selection: { kind: 'object', id: o.id } });
    },

    removeObject: (id) => {
      const { doc, commit, selection } = get();
      const target = doc.objects.find((o) => o.id === id);
      if (!target) return;
      const objects = doc.objects.filter((o) => o.id !== id).map((o) => (o.parent === id ? { ...o, parent: target.parent } : o));
      commit(animOps.cleanupRefs({ ...doc, objects }));
      if (selection.kind === 'object' && selection.id === id) set({ selection: { kind: 'section', section: 'render' } });
    },

    duplicateObject: (id) => {
      const { doc, commit } = get();
      const i = doc.objects.findIndex((o) => o.id === id);
      if (i < 0) return;
      const src = doc.objects[i];
      const copy: SceneObject = { ...src, id: uid(src.type[0]), name: `${src.name} copy`, params: structuredClone(src.params) };
      const objects = [...doc.objects.slice(0, i + 1), copy, ...doc.objects.slice(i + 1)];
      commit({ ...doc, objects });
      set({ selection: { kind: 'object', id: copy.id } });
    },

    moveObject: (id, dir) => {
      const { doc, commit } = get();
      const i = doc.objects.findIndex((o) => o.id === id);
      const parent = doc.objects[i]?.parent ?? null;
      let j = i + dir;
      while (j >= 0 && j < doc.objects.length && doc.objects[j].parent !== parent) j += dir;
      if (i < 0 || j < 0 || j >= doc.objects.length) return;
      const objects = [...doc.objects];
      [objects[i], objects[j]] = [objects[j], objects[i]];
      commit({ ...doc, objects });
    },

    addEffect: (type) => {
      const { doc, commit } = get();
      commit({ ...doc, effects: [...doc.effects, createEffect(type)] });
    },
    removeEffect: (id) => {
      const { doc, commit } = get();
      commit(animOps.cleanupRefs({ ...doc, effects: doc.effects.filter((e) => e.id !== id) }));
    },
    moveEffect: (id, dir) => {
      const { doc, commit } = get();
      const i = doc.effects.findIndex((e) => e.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= doc.effects.length) return;
      const effects = [...doc.effects];
      [effects[i], effects[j]] = [effects[j], effects[i]];
      commit({ ...doc, effects });
    },
    toggleEffect: (id) => {
      const { doc, commit } = get();
      commit({ ...doc, effects: doc.effects.map((e) => (e.id === id ? { ...e, enabled: !e.enabled } : e)) });
    },
    setEffectParam: (id, key, value) => {
      const { doc, commit } = get();
      commit({ ...doc, effects: doc.effects.map((e) => (e.id === id ? { ...e, params: { ...e.params, [key]: value } } : e)) }, `fx.${id}.${key}`);
    },

    pushLog: (e) => set((s) => ({ logs: [...s.logs.slice(-499), e] })),
    clearLogs: () => set({ logs: [] }),
    setStats: (stats) => set({ stats }),
    setPlaying: (playing) => set({ playing }),
    setPresent: (present) => set({ present }),
    setBottom: (bottomTab, max) => set((s) => ({ bottomTab, bottomMax: max ?? s.bottomMax })),
    setProjectId: (projectId) => set({ projectId }),
  };
});

// Autosave (debounced). Storage failures are non-fatal.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
useEditor.subscribe((s, prev) => {
  if (s.doc === prev.doc) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(s.doc));
    } catch {
      /* quota or privacy mode */
    }
  }, 800);
});

// Dev-only handle for automated checks in the browser console.
if (import.meta.env.DEV) (window as unknown as { __store: typeof useEditor }).__store = useEditor;
