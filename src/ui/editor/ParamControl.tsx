import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { ParamDef, ParamValue } from '../../engine';

const decimals = (step: number | undefined) => (!step || step >= 1 ? 0 : Math.min(5, Math.ceil(-Math.log10(step) - 1e-9)));
const fmt = (v: number, step?: number) => v.toFixed(decimals(step));

const toHex = (c: number[]) =>
  '#' + c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
const fromHex = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

/** Numeric text input that commits on Enter/blur and reverts on Escape. */
function NumInput({ value, step, onCommit, className }: { value: number; step?: number; onCommit: (v: number) => void; className?: string }) {
  const [text, setText] = useState(fmt(value, step));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(fmt(value, step));
  }, [value, step]);
  const commit = () => {
    const v = Number(text);
    if (Number.isFinite(v)) onCommit(v);
    else setText(fmt(value, step));
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      className={className}
      value={text}
      onFocus={(e) => {
        focused.current = true;
        e.target.select();
      }}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(fmt(value, step));
          (e.target as HTMLInputElement).blur();
        }
        e.stopPropagation();
      }}
    />
  );
}

/** Drag on a label to scrub a numeric value (Shift = fine). */
function makeScrub(get: () => number, set: (v: number) => void, range: number) {
  return (e: RPointerEvent<HTMLLabelElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const v0 = get();
    const move = (ev: PointerEvent) => {
      const k = ev.shiftKey ? 0.1 : 1;
      set(v0 + ((ev.clientX - x0) / 240) * range * k);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
}

export function ParamControl({ def, value, onChange }: { def: ParamDef; value: ParamValue | undefined; onChange: (v: ParamValue) => void }) {
  const v = value ?? def.default;
  const changed = JSON.stringify(v) !== JSON.stringify(def.default);
  const reset = () => onChange(Array.isArray(def.default) ? [...def.default] : def.default);
  const label = (scrub?: (e: RPointerEvent<HTMLLabelElement>) => void) => (
    <label className={scrub ? '' : 'static'} title={`${def.label}${def.hint ? ` — ${def.hint}` : ''}\nDouble-click: reset`} onDoubleClick={reset} onPointerDown={scrub}>
      {def.label}
    </label>
  );

  if (def.kind === 'number' || def.kind === 'int') {
    const num = v as number;
    const isInt = def.kind === 'int';
    const step = isInt ? 1 : def.step ?? 0.01;
    const clampV = (x: number) => {
      const c = Math.min(def.max, Math.max(def.min, x));
      return isInt ? Math.round(c) : Math.round(c / step) * step;
    };
    const log = !!def.log && def.min > 0;
    const toSlider = (x: number) => (log ? (Math.log(x / def.min) / Math.log(def.max / def.min)) * 1000 : x);
    const fromSlider = (s: number) => (log ? def.min * Math.pow(def.max / def.min, s / 1000) : s);
    const scrub = makeScrub(() => num, (x) => onChange(clampV(x)), log ? num * 2 : def.max - def.min);
    return (
      <div className={`row${changed ? ' changed' : ''}`}>
        {label(scrub)}
        <div className="ctl">
          <input
            type="range"
            min={log ? 0 : def.min}
            max={log ? 1000 : def.max}
            step={log ? 1 : step}
            value={toSlider(num)}
            onChange={(e) => onChange(clampV(fromSlider(Number(e.target.value))))}
          />
          <NumInput className="num" value={num} step={step} onCommit={(x) => onChange(clampV(x))} />
        </div>
      </div>
    );
  }
  if (def.kind === 'bool') {
    return (
      <div className={`row${changed ? ' changed' : ''}`}>
        {label()}
        <div className="ctl">
          <button className={`toggle${v ? ' on' : ''}`} onClick={() => onChange(!v)}>
            {v ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>
    );
  }
  if (def.kind === 'enum') {
    return (
      <div className={`row${changed ? ' changed' : ''}`}>
        {label()}
        <div className="ctl">
          <select value={v as string} onChange={(e) => onChange(e.target.value)}>
            {def.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    );
  }
  if (def.kind === 'color') {
    const c = v as number[];
    return (
      <div className={`row${changed ? ' changed' : ''}`}>
        {label()}
        <div className="ctl">
          <input type="color" value={toHex(c)} onChange={(e) => onChange(fromHex(e.target.value))} />
          <input
            type="text"
            defaultValue={toHex(c)}
            key={toHex(c)}
            onKeyDown={(e) => e.stopPropagation()}
            onBlur={(e) => /^#[0-9a-f]{6}$/i.test(e.target.value) && onChange(fromHex(e.target.value))}
          />
        </div>
      </div>
    );
  }
  if (def.kind === 'vec3') {
    const a = v as number[];
    const step = def.step ?? 0.01;
    const setAt = (i: number, x: number) => {
      const n = [...a];
      n[i] = Math.min(def.max, Math.max(def.min, x));
      onChange(n);
    };
    return (
      <div className={`row${changed ? ' changed' : ''}`}>
        {label()}
        <div className="vec3">
          {[0, 1, 2].map((i) => (
            <NumInput key={i} value={a[i]} step={step} onCommit={(x) => setAt(i, x)} />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className={`row${changed ? ' changed' : ''}`}>
      {label()}
      <div className="ctl">
        <input
          type="text"
          value={v as string}
          maxLength={def.maxLength}
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </div>
  );
}
