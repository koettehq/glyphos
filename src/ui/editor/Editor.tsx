import { useEffect, useState, type PointerEvent as RPointerEvent } from 'react';
import { RENDER_MODES, serializeDocument } from '../../engine';
import { useEditor } from '../store';
import { download, getEditorEngine, slug } from '../engine-host';
import { TopBar } from './TopBar';
import { Hierarchy } from './Hierarchy';
import { Inspector } from './Inspector';
import { Viewport } from './Viewport';
import { BottomPanel } from './BottomPanel';
import { saveCurrentProject } from './ProjectsDialog';

const LAYOUT_KEY = 'glyphos.layout.v1';
interface Layout { left: number; right: number; bottom: number; leftC: boolean; rightC: boolean; bottomC: boolean }
const DEFAULT_LAYOUT: Layout = { left: 248, right: 330, bottom: 200, leftC: false, rightC: false, bottomC: false };

function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Partial<Layout>) };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function Editor() {
  const present = useEditor((s) => s.present);
  const bottomMax = useEditor((s) => s.bottomMax);
  const [layout, setLayout] = useState<Layout>(loadLayout);
  const [dragging, setDragging] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      /* ignore */
    }
  }, [layout]);

  // ?preset=… in the hash loads that preset (and is then removed so reloads keep edits).
  useEffect(() => {
    const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
    const pid = q.get('preset');
    if (pid) {
      const st = useEditor.getState();
      if (st.presetId !== pid || st.past.length) st.loadPreset(pid);
      history.replaceState(null, '', '#/editor');
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      const st = useEditor.getState();
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        st.redo();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveCurrentProject(false);
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        download(`${slug(st.doc.meta.name)}.glyphos.json`, serializeDocument(st.doc), 'application/json');
      } else if (e.key === ' ') {
        e.preventDefault();
        st.setPlaying(!st.playing);
      } else if (e.key === '.') {
        getEditorEngine()?.stepFrame();
      } else if (e.key === 'f' || e.key === 'F') {
        st.setPresent(!st.present);
      } else if (e.key === 'Escape') {
        st.setPresent(false);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selection.kind === 'object') {
        st.removeObject(st.selection.id);
      } else if (/^[1-5]$/.test(e.key) && !mod) {
        st.setSectionParam('render', 'mode', RENDER_MODES[Number(e.key) - 1][0]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const startDrag = (which: 'left' | 'right' | 'bottom') => (e: RPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDragging(which);
    const x0 = e.clientX, y0 = e.clientY;
    const start = layout[which];
    const move = (ev: PointerEvent) => {
      const d = which === 'left' ? ev.clientX - x0 : which === 'right' ? x0 - ev.clientX : y0 - ev.clientY;
      const lim = which === 'bottom' ? [90, window.innerHeight * 0.7] : [180, window.innerWidth * 0.4];
      setLayout((l) => ({ ...l, [which]: Math.min(lim[1], Math.max(lim[0], start + d)) }));
    };
    const up = () => {
      setDragging(null);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const style = {
    '--left-w': `${layout.leftC ? 22 : layout.left}px`,
    '--right-w': `${layout.rightC ? 22 : layout.right}px`,
    '--bottom-h': layout.bottomC ? '22px' : bottomMax ? '62vh' : `${layout.bottom}px`,
  } as React.CSSProperties;
  const toggle = (k: 'leftC' | 'rightC' | 'bottomC') => setLayout((l) => ({ ...l, [k]: !l[k] }));

  return (
    <div className={`editor${present ? ' present' : ''}`} style={style}>
      <TopBar />
      <div className={`panel left${layout.leftC ? ' collapsed' : ''}`}>
        <div className="rail" onClick={() => toggle('leftC')}>SCENE ▸</div>
        <Hierarchy />
        <button className="btn ghost" style={{ position: 'absolute', right: 2, bottom: 2, zIndex: 2 }} onClick={() => toggle('leftC')} title="Collapse">◂</button>
        <div className={`resizer${dragging === 'left' ? ' drag' : ''}`} onPointerDown={startDrag('left')} />
      </div>
      <Viewport />
      <div className={`panel right${layout.rightC ? ' collapsed' : ''}`}>
        <div className="rail" onClick={() => toggle('rightC')}>◂ INSPECTOR</div>
        <div className="phead">
          <span>Inspector</span>
          <span className="actions">
            <button className="btn ghost" onClick={() => toggle('rightC')} title="Collapse">▸</button>
          </span>
        </div>
        <div className="pscroll">
          <Inspector />
        </div>
        <div className={`resizer${dragging === 'right' ? ' drag' : ''}`} onPointerDown={startDrag('right')} />
      </div>
      <div className={`panel bottom${layout.bottomC ? ' collapsed' : ''}`}>
        <div className="rail" onClick={() => toggle('bottomC')}>▴ CONSOLE · PROFILER · JSON</div>
        <BottomPanel />
        <button className="btn ghost" style={{ position: 'absolute', right: 4, top: 2, zIndex: 2 }} onClick={() => toggle('bottomC')} title="Collapse">▾</button>
        <div className={`resizer${dragging === 'bottom' ? ' drag' : ''}`} onPointerDown={startDrag('bottom')} />
      </div>
    </div>
  );
}
