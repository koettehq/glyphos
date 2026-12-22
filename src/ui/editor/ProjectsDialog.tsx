import { useEffect, useState } from 'react';
import { useEditor } from '../store';
import { getEditorEngine } from '../engine-host';
import { deleteProject, getProject, listProjects, makeThumbnail, newProjectId, putProject, type ProjectRecord } from '../projects';

export async function saveCurrentProject(asNew: boolean): Promise<string> {
  const st = useEditor.getState();
  const e = getEditorEngine();
  const thumb = e ? await makeThumbnail(e.exportPNG()) : '';
  const id = !asNew && st.projectId ? st.projectId : newProjectId();
  const prev = !asNew && st.projectId ? await getProject(st.projectId) : undefined;
  const now = Date.now();
  await putProject({ id, name: st.doc.meta.name || 'Untitled', updated: now, created: prev?.created ?? now, thumb, doc: st.doc });
  st.setProjectId(id);
  st.pushLog({ level: 'info', msg: `Project "${st.doc.meta.name}" saved to the local library (IndexedDB).`, time: performance.now() });
  return id;
}

export function ProjectsDialog({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<ProjectRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const projectId = useEditor((s) => s.projectId);
  const refresh = () => listProjects().then(setItems).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="modal-bg" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="phead">
          <span>Project library · local (IndexedDB)</span>
          <span className="actions">
            <button className="btn primary" onClick={() => void run(() => saveCurrentProject(false))}>{projectId ? 'Save' : 'Save current'}</button>
            <button className="btn" onClick={() => void run(() => saveCurrentProject(true))}>Save as new</button>
            <button className="btn ghost" onClick={onClose}>×</button>
          </span>
        </div>
        {error && <div className="note" style={{ color: 'var(--danger)' }}>{error}</div>}
        <div className="proj-grid">
          {items === null && <div className="dim">Loading…</div>}
          {items?.length === 0 && <div className="dim">No saved projects yet. “Save current” stores the open scene with a thumbnail.</div>}
          {items?.map((p) => (
            <div key={p.id} className={`proj-card${p.id === projectId ? ' cur' : ''}`}>
              {p.thumb ? <img src={p.thumb} alt="" /> : <div style={{ aspectRatio: '16 / 10', background: '#000' }} />}
              <div className="meta">
                <span className="n" title={p.name}>{p.name}</span>
                <span className="dim">{new Date(p.updated).toLocaleString()}</span>
                <div className="acts">
                  <button className="btn primary" onClick={() => void run(async () => {
                    const r = await getProject(p.id);
                    if (!r) return;
                    const st = useEditor.getState();
                    st.loadDocument(r.doc);
                    st.setProjectId(r.id);
                    onClose();
                  })}>Open</button>
                  <button className="btn" onClick={() => void run(async () => {
                    const r = await getProject(p.id);
                    if (r) await putProject({ ...r, id: newProjectId(), name: `${r.name} copy`, updated: Date.now(), created: Date.now() });
                  })}>Duplicate</button>
                  <button className="btn" onClick={() => {
                    const name = prompt('Rename project', p.name);
                    if (name) void run(async () => {
                      const r = await getProject(p.id);
                      if (r) await putProject({ ...r, name, doc: { ...r.doc, meta: { ...r.doc.meta, name } }, updated: Date.now() });
                    });
                  }}>Rename</button>
                  <button className="btn danger" onClick={() => {
                    if (confirm(`Delete "${p.name}" from the local library? This cannot be undone.`)) void run(async () => {
                      await deleteProject(p.id);
                      if (useEditor.getState().projectId === p.id) useEditor.getState().setProjectId(null);
                    });
                  }}>Delete</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
