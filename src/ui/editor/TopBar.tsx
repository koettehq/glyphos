import { useEffect, useRef, useState } from 'react';
import { RENDER_MODES, emptyDocument, serializeDocument, validateDocument } from '../../engine';
import { useEditor } from '../store';
import { download, getEditorEngine, slug } from '../engine-host';
import { ProjectsDialog, saveCurrentProject } from './ProjectsDialog';

function Menu({ label, children }: { label: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button className={`btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)}>
        {label} ▾
      </button>
      {open && <div className="menu-pop">{children(() => setOpen(false))}</div>}
    </div>
  );
}

export function TopBar() {
  const doc = useEditor((s) => s.doc);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const playing = useEditor((s) => s.playing);
  const simTime = useEditor((s) => s.stats?.simTime ?? 0);
  const st = useEditor.getState();
  const fileRef = useRef<HTMLInputElement>(null);
  const [rec, setRec] = useState(false);
  const [projects, setProjects] = useState(false);
  const mode = doc.render.mode as string;
  const name = slug(doc.meta.name);

  const openFile = async (f: File) => {
    try {
      const { doc: d, issues } = validateDocument(JSON.parse(await f.text()));
      st.loadDocument(d);
      st.pushLog({ level: issues.length ? 'warn' : 'info', msg: `Opened "${f.name}"${issues.length ? ` with ${issues.length} repaired issue(s): ${issues.slice(0, 6).map((i) => `${i.path}: ${i.message}`).join('; ')}` : ''}`, time: performance.now() });
    } catch (e) {
      st.pushLog({ level: 'error', msg: `Cannot open "${f.name}": ${e instanceof Error ? e.message : String(e)}`, time: performance.now() });
    }
  };

  const toggleRec = async () => {
    const e = getEditorEngine();
    if (!e) return;
    if (!e.isRecording) {
      setRec(e.startRecording(60));
    } else {
      const blob = await e.stopRecording();
      setRec(false);
      if (blob) download(`${name}.webm`, blob);
    }
  };

  return (
    <div className="topbar">
      <a className="logo" href="#/" title="Landing page">
        GLYPH<b>/</b>OS
      </a>
      <Menu label="File">
        {(close) => (
          <>
            <button onClick={() => (st.loadDocument(emptyDocument('Untitled')), st.setProjectId(null), close())}>New empty scene</button>
            <button onClick={() => (setProjects(true), close())}>Project library…</button>
            <button onClick={() => (void saveCurrentProject(false), close())}>Save to library <span className="kbd">⇧⌘S</span></button>
            <hr />
            <button onClick={() => (fileRef.current?.click(), close())}>Open JSON… <span className="kbd">⌘O</span></button>
            <button onClick={() => (download(`${name}.glyphos.json`, serializeDocument(doc), 'application/json'), close())}>
              Save JSON <span className="kbd">⌘S</span>
            </button>
          </>
        )}
      </Menu>
      <Menu label="Export">
        {(close) => (
          <>
            <button
              onClick={() => {
                const e = getEditorEngine();
                if (e) fetch(e.exportPNG()).then((r) => r.blob()).then((b) => download(`${name}.png`, b));
                close();
              }}
            >
              PNG frame
            </button>
            <button
              disabled={!['ascii', 'braille', 'blocks'].includes(mode)}
              title="Available for ASCII, Braille and Blocks modes"
              onClick={() => {
                const t = getEditorEngine()?.exportText();
                if (t) download(`${name}.txt`, t, 'text/plain;charset=utf-8');
                close();
              }}
            >
              Text frame (.txt)
            </button>
            <button onClick={() => (download(`${name}.glyphos.json`, serializeDocument(doc), 'application/json'), close())}>Scene JSON</button>
            <hr />
            <button onClick={() => (void toggleRec(), close())}>{rec ? 'Stop WebM recording' : 'Record WebM'}</button>
          </>
        )}
      </Menu>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openFile(f);
          e.target.value = '';
        }}
      />
      <span className="sep" />
      <button className="btn ghost" disabled={!canUndo} onClick={st.undo} title="Undo (⌘Z)">↶</button>
      <button className="btn ghost" disabled={!canRedo} onClick={st.redo} title="Redo (⇧⌘Z)">↷</button>
      <span className="sep" />
      <div className="seg" title="Render mode (1–5)">
        {RENDER_MODES.map(([id, label]) => (
          <button key={id} className={mode === id ? 'on' : ''} onClick={() => st.setSectionParam('render', 'mode', id)}>
            {label.toUpperCase()}
          </button>
        ))}
      </div>
      <span className="sep" />
      <button className={`btn${playing ? '' : ' on'}`} onClick={() => st.setPlaying(!playing)} title="Play/pause (Space)">
        {playing ? '❚❚' : '▶'}
      </button>
      <button className="btn ghost" title="Step one frame (.)" onClick={() => getEditorEngine()?.stepFrame()} disabled={playing}>
        ▸|
      </button>
      <span className="dim" style={{ minWidth: 64 }}>
        t={simTime.toFixed(2)}s
      </span>
      {rec && (
        <button className="btn rec" onClick={() => void toggleRec()}>
          ● REC
        </button>
      )}
      {projects && <ProjectsDialog onClose={() => setProjects(false)} />}
      <span style={{ flex: 1 }} />
      <span className="dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220 }}>
        {doc.meta.name}
      </span>
      <button className="btn" onClick={() => st.setPresent(true)} title="Present mode (F)">
        PRESENT
      </button>
    </div>
  );
}
