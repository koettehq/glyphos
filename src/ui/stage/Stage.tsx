import { useEffect, useRef, useState } from 'react';
import { Engine, PRESETS } from '../../engine';
import { presetById } from '../../engine/presets';

/** One scene and nothing else, for an iframe or a full screen: #/scene/golden-jellyfish */
export function Stage({ id }: { id: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState('');

  useEffect(() => {
    const canvas = canvasRef.current!;
    if (!Engine.isSupported()) {
      setFailed('This scene needs a browser with WebGL2.');
      return;
    }
    let engine: Engine | null = null;
    let gone = false;
    let seen = true;
    const run = () => (seen && !document.hidden ? engine?.start() : engine?.stop());

    Engine.create(canvas, (presetById(id) ?? PRESETS[0]).build(), { maxDpr: 1.5 })
      .then((created) => {
        if (gone) return void created.dispose();
        engine = created;
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) engine.pause();
        run();
      })
      .catch((error: unknown) => setFailed(error instanceof Error ? error.message : String(error)));

    // Rests while nobody can see it.
    const visible = new IntersectionObserver(([entry]) => {
      seen = entry.isIntersecting;
      run();
    });
    visible.observe(canvas);
    const move = (event: PointerEvent) => {
      if (engine) engine.setPointer(...engine.clientToNdc(event.clientX, event.clientY), true);
    };
    document.addEventListener('visibilitychange', run);
    window.addEventListener('pointermove', move);
    return () => {
      gone = true;
      visible.disconnect();
      document.removeEventListener('visibilitychange', run);
      window.removeEventListener('pointermove', move);
      engine?.dispose();
    };
  }, [id]);

  return failed ? <p className="stage-note">{failed}</p> : <canvas className="stage" ref={canvasRef} aria-label={presetById(id)?.name} />;
}
