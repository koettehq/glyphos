import { hierarchyOrder, PRESETS } from '../../engine';
import { useEditor, type Section } from '../store';

const SECTIONS: [Section, string, string][] = [
  ['scene', '◇', 'Scene'],
  ['camera', '◎', 'Camera'],
  ['lighting', '☼', 'Lighting'],
  ['render', '▦', 'Renderer'],
  ['dither', '░', 'Dithering'],
  ['forces', '≈', 'Forces & audio'],
  ['effects', '≋', 'Post FX'],
];

const ICON: Record<string, string> = { sdf: '●', points: '∴', group: '▢', particles: '⁂', creature: '§', flock: '»', automaton: '▦', nbody: '✶' };

export function Hierarchy() {
  const doc = useEditor((s) => s.doc);
  const selection = useEditor((s) => s.selection);
  const presetId = useEditor((s) => s.presetId);
  const { select, addObject, setObjectField, loadPreset } = useEditor.getState();
  const order = hierarchyOrder(doc.objects);
  const isSel = (id: string) => selection.kind === 'object' && selection.id === id;

  return (
    <>
      <div className="phead">
        <span>Scene</span>
        <span className="actions">
          <button className="btn ghost" title="Add SDF solid" onClick={() => addObject('sdf')}>+●</button>
          <button className="btn ghost" title="Add point cloud" onClick={() => addObject('points')}>+∴</button>
          <button className="btn ghost" title="Add group" onClick={() => addObject('group')}>+▢</button>
          <button className="btn ghost" title="Add GPU particle system" onClick={() => addObject('particles')}>+⁂</button>
          <button className="btn ghost" title="Add creature" onClick={() => addObject('creature')}>+§</button>
          <button className="btn ghost" title="Add flock / school" onClick={() => addObject('flock')}>+»</button>
          <button className="btn ghost" title="Add GPU grid simulation (life, reaction–diffusion, crystal, slime mould)" onClick={() => addObject('automaton')}>+▦</button>
          <button className="btn ghost" title="Add N-body gravity" onClick={() => addObject('nbody')}>+✶</button>
        </span>
      </div>
      <div className="pscroll">
        {SECTIONS.map(([id, ico, label]) => (
          <div
            key={id}
            className={`tree-row${selection.kind === 'section' && selection.section === id ? ' sel' : ''}`}
            onClick={() => select({ kind: 'section', section: id })}
          >
            <span className="ico">{ico}</span>
            <span className="name">{label}</span>
            {id === 'effects' && <span className="dim">{doc.effects.filter((e) => e.enabled).length}</span>}
          </div>
        ))}
        <div className="tree-group">Objects · {doc.objects.length}</div>
        {order.map(({ obj, depth }) => (
          <div
            key={obj.id}
            className={`tree-row${isSel(obj.id) ? ' sel' : ''}${obj.visible ? '' : ' hidden'}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            onClick={() => select({ kind: 'object', id: obj.id })}
          >
            <span className="ico">{ICON[obj.type]}</span>
            <span className="name">{obj.name}</span>
            <span
              className={`vis${obj.visible ? ' on' : ''}`}
              title={obj.visible ? 'Hide' : 'Show'}
              onClick={(e) => {
                e.stopPropagation();
                setObjectField(obj.id, 'visible', !obj.visible);
              }}
            >
              {obj.visible ? '◉' : '○'}
            </span>
          </div>
        ))}
        {doc.objects.length === 0 && <div className="note">Empty scene. Add a solid (+●), points (+∴), a group (+▢), particles (+⁂), a creature (+§) or a flock (+»).</div>}
        <div className="tree-group">Presets · {PRESETS.length}</div>
        {PRESETS.map((p) => (
          <div key={p.id} className={`preset-row${presetId === p.id ? ' sel' : ''}`} onClick={() => loadPreset(p.id)} title={p.features.join(' · ')}>
            <div className="t">{p.name}</div>
            <div className="s">{p.summary}</div>
          </div>
        ))}
      </div>
    </>
  );
}
