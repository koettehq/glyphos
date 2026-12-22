# Glyphos

A graphics engine for the browser that draws with characters. Scenes are built from signed distance fields, particles and simulated creatures, lit and projected on the GPU, then written as ASCII, braille, blocks, halftone or dithered pixels in real time.

It is not a filter over a video: the glyphs are the renderer.

![A planet drawn with characters](docs/glyphos.jpg)

## Try it

**[Open it in your browser](https://koette.com/glyphos)**, or run it yourself:

```bash
npm install
npm run dev
```

Open http://localhost:5273 for the tour, `#/editor` for the editor and `#/bench` for the benchmark. You need a browser with WebGL2.

## What is inside

- **31 scenes** you can open, take apart and save as your own: a jellyfish that swims away from the pointer, a spider with eight legs solved by inverse kinematics, a shoal of 700 fish, a city, a black hole.
- **Five ways to draw the same scene**: ASCII, braille, blocks, halftone and pixels.
- **16 dithering algorithms**, from Bayer and blue noise on the GPU to Floyd–Steinberg and Atkinson on the CPU.
- **An editor** with a scene tree, an inspector, a timeline with curves and a graph of 29 node types.
- **Simulations** that run at a fixed step: up to a million GPU particles, soft bodies, flocks, cellular automata and gravity.
- **Export** to PNG, WebM, plain Unicode text or a JSON scene.

![The editor](docs/editor.jpg)

## Use the engine in your own page

`src/engine` is TypeScript and WebGL2, with no dependencies. It does not know about React or the editor.

```ts
import { Engine, PRESETS } from './src/engine';

const engine = await Engine.create(canvas, PRESETS[0].build());
engine.exportText(); // the current frame, as text
engine.dispose();    // frees the GPU
```

## Put a scene on your site

Every scene has its own address, so an iframe is enough. It rests when it is out of view.

```html
<iframe src="https://koette.com/glyphos#/scene/ascii-planet" title="ASCII Planet"></iframe>
```

The identifiers are in [`src/engine/presets/index.ts`](src/engine/presets/index.ts).

## Speed

At 1280×720 on an Apple M2 Pro most scenes take between 1 and 12 ms a frame. Two are heavier: Cosmic Serpent takes 16 ms and Deep Sea Ecosystem 29 ms. Run `#/bench` to measure yours.

## Good to know

- Audio input works in code but has had little testing with a real microphone.
- Scenes marked `artistic` are drawings, not scientific simulations.

## Contributing

Issues and pull requests are welcome. Please run `npm test` and `npm run build` first.

## Licence

[MIT](LICENSE). Third-party code is listed in [THIRD_PARTY.md](THIRD_PARTY.md). Made by [Koette](https://koette.com).
