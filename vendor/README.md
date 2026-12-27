# Vendored libraries

Zero-build, no-CDN. Every dependency is downloaded here with a version-pinned
folder name and imported directly (no bundler, no npm install at runtime).

## modern-screenshot@4.4.30
DOM → PNG rasteriser. Loaded globally as `window.modernScreenshot` via a plain
`<script>` tag in index.html. Used by js/export.js (still frame) and reused by
js/export-video.js (the static base plate for the moving-format pipeline).
License: MIT.

## gifenc@1.0.3
GIF encoder that works from raw canvas pixels. ESM module
(`gifenc.esm.mjs`, the file unpkg serves as the package default). Imported by
js/export-video.js. Exports used: `GIFEncoder`, `quantize`, `applyPalette`.
License: MIT.

Downloaded from: https://unpkg.com/gifenc@1.0.3/dist/gifenc.esm.js

## mediabunny@1.16.0
WebCodecs-based muxer for MP4 (H.264) and WebM (VP9). Single-file minified ESM
bundle (`mediabunny.min.mjs`). Imported by js/export-video.js. Exports used:
`Output`, `Mp4OutputFormat`, `WebMOutputFormat`, `BufferTarget`, `CanvasSource`,
`QUALITY_HIGH`/`QUALITY_MEDIUM`. Falls back to canvas.captureStream +
MediaRecorder when WebCodecs is unavailable or a codec isn't encodable.
License: MPL-2.0.

Downloaded from: https://unpkg.com/mediabunny@1.16.0/dist/bundles/mediabunny.min.mjs

## simplex-noise@4.0.3
Tiny simplex-noise generator, ESM module (`simplex-noise.esm.js`), no
dependencies. Imported by js/colour-layer.js to drive the "Motion" option on
gradient colour layers (aurora/blobs/waves). Exports used: `createNoise2D`.
License: MIT.

Downloaded from: https://cdn.jsdelivr.net/npm/simplex-noise@4.0.3/dist/esm/simplex-noise.js

## chroma-js@3.1.2
Colour manipulation library (lighten/darken/hue-shift, contrast ratio, scales),
ESM module (`chroma.esm.js`, jsDelivr's `+esm` bundle — resolves to a single
self-contained file, no runtime deps). Imported by js/colour-layer.js
(auto-gradient from one colour) and js/text-layer.js (contrast warning row).
Default export used as `chroma`; named export `contrast` also used.
License: MIT.

Downloaded from: https://cdn.jsdelivr.net/npm/chroma-js@3.1.2/+esm

## tsparticles-slim@2.9.3
Particle-engine "slim" bundle (the trimmed build with no external-interaction/
preset packages) from the tsParticles project. Single-file UMD bundle
(`tsparticles.slim.bundle.min.js`), loaded as a plain global script
(`window.tsParticles`) — no CDN, matching modern-screenshot's pattern. Used by
js/effect-layer.js for the particle-overlay Effect layer:
`tsParticles.load(id, options)`. License: MIT.

Deliberately pinned to the 2.x line, not the newer 3.x (`@tsparticles/slim`):
3.x's engine renders via `OffscreenCanvas` + a Worker, which produced a
genuinely blank canvas in testing here (confirmed empty both by screenshot and
by a pixel readback, despite the container reporting `started: true` and a
non-zero particle count) — apparently a rendering-path issue with that engine
in this environment. 2.x renders synchronously on the main thread, which also
matters beyond just fixing the blank canvas: js/export-video.js samples this
layer's live canvas by `drawImage`-ing it into the export's compositor every
output frame, and that only works reliably against a canvas that isn't been
handed off to a worker.

Downloaded from: https://cdn.jsdelivr.net/npm/tsparticles-slim@2.9.3/tsparticles.slim.bundle.min.js

## lottie-web@5.13.0
Lottie animation player, canvas-renderer-only build (`lottie_canvas.min.js` —
smaller than the bundle that also ships the svg/html renderers, and the only
one whose output is a plain `<canvas>` an export capture can sample directly).
Loaded as a plain global script (`window.lottie`) — no CDN. Used by
js/sticker-layer.js for the Lottie Sticker layer:
`lottie.loadAnimation({ container, renderer:'canvas', path })`. Note: the
canvas renderer has known limits with masks, track-mattes and text layers —
the starter set below was checked against those before vendoring (see
lottie-stickers below). License: MIT.

Downloaded from: https://cdn.jsdelivr.net/npm/lottie-web@5.13.0/build/player/lottie_canvas.min.js

## lottie-stickers/ (starter set for the Sticker layer)
Two small Lottie JSON animations (`ripple.json`, `lights.json`) vendored as
the Sticker layer's bundled starter set. Sourced from lottie-web's own npm
package (`test/animations/`), which ships under the same MIT license as the
player itself (airbnb/lottie-web). Users can add their own via the layer's
"Upload .json" tile — this set only decides what ships out of the box.

A third candidate, `starfish.json`, was tried and dropped: it passed the
static check (no masks/track-mattes/text layers — the canvas renderer's
documented weak spots) but rendered a fully blank canvas in testing here,
sampled repeatedly across its whole ~5s loop. Likely a precomp-layer +
null-layer parenting combination the canvas renderer doesn't handle, which
the static check has no way to catch — worth re-testing against a future
lottie-web release rather than re-adding as-is.

Downloaded from: https://cdn.jsdelivr.net/npm/lottie-web@5.13.0/test/animations/{ripple,lights}.json

## jsfontpicker@a7b91f0
Google/system/custom font browser for the Brand Manager's Fonts tab:
live specimens, fuzzy search, favourites, metrics filters. Not
published to npm (no releases/tags on the source repo), so pinned by commit
SHA instead of semver — `a7b91f0` is the short form of
`a7b91f08fe5c9d087d32543b1469cd624d7f3d8d`, the repo's `main` branch tip as of
2026-07-18. IIFE bundle (`fontpicker.iife.min.js`, exposes `window.FontPicker`)
+ its required stylesheet (`fontpicker.min.css`), loaded as plain global
scripts in index.html — same no-CDN pattern as modern-screenshot/tsParticles/
lottie-web above. Used by js/brand-manager.js: `new FontPicker(el, config)`,
then `await picker.open()` resolves the picked `Font` (`.family`, `.weight`)
or `null` if cancelled. License: MIT.

Downloaded from (dist/ is committed to the source repo, not built locally):
https://raw.githubusercontent.com/wipeautcrafter/jsfontpicker/a7b91f08fe5c9d087d32543b1469cd624d7f3d8d/dist/fontpicker.iife.min.js
https://raw.githubusercontent.com/wipeautcrafter/jsfontpicker/a7b91f08fe5c9d087d32543b1469cd624d7f3d8d/dist/fontpicker.min.css

## gsap@3.15.0 (core + SplitText)
Animation engine for the Text layer's "Animation" section:
fade-up-per-word, slide-in-per-char, typewriter and scramble presets, driven
by GSAP timelines over SplitText's word/char DOM splitting. Genuine ESM
sources (not the UMD `dist/` bundle) so they import like every other vendored
ESM lib here: `import gsap from '../vendor/gsap@3.15.0/index.js'` (already
bundles the CSSPlugin GSAP needs to animate opacity/transform) and
`import { SplitText } from '../vendor/gsap@3.15.0/SplitText.js'`, then
`gsap.registerPlugin(SplitText)` once at module load (js/text-layer.js).
Four files: `index.js` (core + CSSPlugin re-export), `gsap-core.js`,
`CSSPlugin.js`, `SplitText.js`.

**Licence note:** GSAP (including every former "Club GreenSock" bonus plugin,
SplitText among them) became free for all use — commercial included — in a
2025 licence change following Webflow's acquisition of GreenSock; each file's
header reads "Subject to the terms at https://gsap.com/standard-license" (the
GreenSock Standard License, not MIT/BSD, but zero-cost and unrestricted for
this kind of use). It is not an open source (OSI) licence. The one limit: GSAP
may not be used in no-code animation builders that compete with Webflow. This
app is a small graphics tool with four text presets. If you build on it, check
the licence covers your own use.

Downloaded from (genuine ESM sources, not `dist/`):
https://cdn.jsdelivr.net/npm/gsap@3.15.0/index.js
https://cdn.jsdelivr.net/npm/gsap@3.15.0/gsap-core.js
https://cdn.jsdelivr.net/npm/gsap@3.15.0/CSSPlugin.js
https://cdn.jsdelivr.net/npm/gsap@3.15.0/SplitText.js
