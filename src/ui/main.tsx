import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import '@fontsource/inter-tight/latin-400.css';
import '@fontsource/inter-tight/latin-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/space-mono/latin-400.css';
import './styles.css';
import { Landing } from './landing/Landing';
import { Editor } from './editor/Editor';
import { Bench } from './bench/Bench';
import { Stage } from './stage/Stage';

function route(): 'landing' | 'editor' | 'bench' | `scene/${string}` {
  const h = location.hash;
  if (h.startsWith('#/editor')) return 'editor';
  if (h.startsWith('#/bench')) return 'bench';
  if (h.startsWith('#/scene/')) return `scene/${h.slice(8)}`;
  return 'landing';
}

function App() {
  const [r, setR] = useState(route);
  useEffect(() => {
    const on = () => setR(route());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    document.title = r === 'editor' ? 'GLYPHOS — Editor' : r === 'bench' ? 'GLYPHOS — Benchmark' : 'GLYPHOS — procedural glyph engine';
  }, [r]);
  if (r === 'editor') return <Editor />;
  if (r === 'bench') return <Bench />;
  if (r.startsWith('scene/')) return <Stage key={r} id={r.slice(6)} />;
  return <Landing />;
}

createRoot(document.getElementById('root')!).render(<App />);
