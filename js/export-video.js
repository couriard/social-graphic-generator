// Moving-format export pipeline: Animated GIF, WebM and MP4.
//
// Why this exists separately from export.js: the PNG path rasterises the whole
// #graphic once with modern-screenshot (~0.5–1s). That is far too slow to run
// per frame at 30fps. So for moving formats we rasterise the STATIC parts of the
// composite once into flat "plates" — everything between two consecutive LIVE
// sources in z-order — then per frame we draw: plate → live source → plate →
// live source → … → plate onto a 2D canvas. That canvas is the single source of
// pixels handed to the GIF encoder (gifenc) or the video muxer (mediabunny,
// with a MediaRecorder fallback).
//
// A "live source" is a <video> with real content, or an effect/sticker layer's
// self-animating canvas (marked `data-animated-layer="true"` — see
// js/effect-layer.js / js/sticker-layer.js). With just one video and no effect/
// sticker layers this is the original two-plate model (everything below the
// video's z-index, then everything above it); js/export-video.js generalises to
// N live sources so an arbitrary mix still composites in the right stacking
// order. See _capturePlate's doc comment for the exact z-band rule and its one
// known edge case.

import { CANVAS } from './config/canvas.js';
import {
  _hasRealVideoSource, _swapImages, _awaitFonts,
} from './export.js';
import { playlistFor, hasPlaylist } from './video-playlist.js';
import { layerStore } from './state.js';
import { getMedia } from './media-store.js';

// ── Playlist plumbing ────────────────────────────────────────────────────────
// Map an on-canvas <video> back to its layer's playlist so export can honour a
// multi-clip timeline and blend the transition overlay at clip boundaries.

function _layerIdForVideo(v) {
  if (v.id === 'layerVideo') return 'video';
  if (v.id && v.id.startsWith('layer-')) return v.id.slice(6);
  return null;
}
function _plFor(v) {
  const id = _layerIdForVideo(v);
  return id && hasPlaylist(id) ? playlistFor(id) : null;
}
// A layer needs the real-time playlist path when it holds more than one clip,
// any transition, or a lone clip that's been trimmed (in/out set via the clip
// editor) — the fast seek path below has no notion of trim, it always renders
// from 0 to the raw media duration, so a trimmed lone clip must go through the
// playlist engine (which does apply in/out) or the trim would be silently
// dropped from the export.
function _isPlaylistLayer(v) {
  const pl = _plFor(v);
  if (!pl) return false;
  if (pl.getClips().length > 1 || pl.getTransition().type !== 'none') return true;
  const clip = pl.getClips()[0];
  if (!clip) return false;
  const trimmedIn = (clip.in || 0) > 0;
  const trimmedOut = clip.out != null && (!Number.isFinite(clip.duration) || clip.out < clip.duration);
  return trimmedIn || trimmedOut;
}

// Longest single video clip drives the duration; capped so a GIF stays sane.
const GIF_MAX_SECONDS = 15;
const VIDEO_MAX_SECONDS = 30;
// Hard ceiling per export attempt, mirrors export.js's safety net (but larger:
// encoding many frames legitimately takes longer than one still capture).
const EXPORT_TIMEOUT_MS = 90000;

// ── Video-content detection ────────────────────────────────────────────────
//
// GIF/video export only makes sense when a video layer actually holds a clip.
// One definition, reused by the dropdown's disabled logic and the pipeline.

// Every on-canvas <video> that has a real source (not the empty seed video).
// Uploaded/remote clips set a blob:/https: `src`; a live capture sets srcObject.
// Both count as "has content"; the empty default-template video has neither.
export function sourcedVideos(root = document.getElementById('graphic')) {
  if (!root) return [];
  return [...root.querySelectorAll('video')]
    .filter(v => _hasRealVideoSource(v) || !!v.srcObject);
}

// True when at least one video layer has content to animate.
export function hasVideoContent() {
  return sourcedVideos().length > 0;
}

// Every effect/sticker layer with a live, self-animating canvas — the wrapper
// element carries `data-animated-layer="true"` (js/effect-layer.js,
// js/sticker-layer.js); the actual <canvas> tsParticles/lottie paints into may
// be nested a level or two inside it. Returns { wrap, canvas } pairs so the
// compositor can both position (wrap's box) and sample (canvas's pixels) each
// one. GIF/video export still requires at least one real video layer to run at
// all (see captureMoving's `no-video` guard below) — this only decides whether
// an effect/sticker layer animates WITHIN that export rather than being baked
// into a single frozen frame of the static plate.
export function animatedLayerCanvases(root = document.getElementById('graphic')) {
  if (!root) return [];
  return [...root.querySelectorAll('[data-animated-layer="true"]')]
    .map(wrap => ({ wrap, canvas: wrap.querySelector('canvas') }))
    .filter(x => x.canvas);
}

function _zOf(el) { return parseInt(getComputedStyle(el).zIndex, 10) || 0; }

// ── Duration & frame plan ───────────────────────────────────────────────────

// Longest clip length in seconds, capped for the chosen format. Falls back to a
// short default if a video's metadata hasn't reported a finite duration yet.
function _planDuration(vids, cap) {
  let longest = 0;
  for (const v of vids) {
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    if (d > longest) longest = d;
  }
  if (!longest) longest = 3; // metadata not ready — capture a short loop
  return Math.min(longest, cap);
}

// ── Static plate capture (reuses the PNG path's tricks) ─────────────────────
//
// Render the static composite to a PNG data URI, excluding every LIVE source —
// <video> elements and effect/sticker layers marked `data-animated-layer` —
// since those are drawn fresh per output frame instead (see _makeCompositor).
// `loZ`/`hiZ` bound the z-index band this plate keeps (exclusive on both ends):
// pass -Infinity/+Infinity for the open end. With one video and no effect/
// sticker layers this reduces to exactly the original two-plate split (loZ =
// -Infinity, hiZ = the video's z for the "below" plate; loZ = the video's z,
// hiZ = +Infinity for "above").
//
// GENERALISED N-PLATE MODEL: captureMoving() below
// now captures one plate for each gap BETWEEN consecutive live sources (sorted
// by z-index), so an arbitrary mix of one video plus effect/sticker layers
// composites in the correct stacking order — not just "below/above one video".
// Known limitation: a STATIC layer whose z-index sits between two live layers
// with nothing live at its own z is still captured correctly (it belongs to
// whichever gap-plate its z falls into); what's NOT handled is two live layers
// resolving to the exact same integer z-index (layer z-indices are assigned
// uniquely per layer position today, so this doesn't occur in practice).
// Returns an <img> ready to drawImage, or null if that plate is empty.

async function _capturePlate(graphic, loZ, hiZ) {
  const undo = [];
  const hidden = [];
  const detached = [];
  try {
    [...graphic.children].forEach(el => {
      if (el.id === 'canvasAllHidden') return;
      const z = _zOf(el);
      const onKeptSide = z > loZ && z < hiZ;

      // Detach every live source for the capture: <video> (modern-screenshot
      // hangs on video elements, documented in export.js — hiding isn't enough,
      // it still walks a hidden <video>) and effect/sticker wrappers (their
      // canvas keeps animating; baking a snapshot here would freeze it for the
      // whole export). Both are drawn live per frame instead, and
      // _makeCompositor measures them AFTER this restores them, so removing
      // them here is safe. Remembering the sibling lets us re-insert in place.
      if (el.tagName === 'VIDEO' || el.dataset?.animatedLayer === 'true') {
        const parent = el.parentNode, next = el.nextSibling;
        parent.removeChild(el);
        detached.push(() => parent.insertBefore(el, next));
        return;
      }
      // Hide the layers that belong outside this plate's z-band.
      if (!onKeptSide &&
          el.style.visibility !== 'hidden' && getComputedStyle(el).visibility !== 'hidden') {
        const prev = el.style.visibility;
        el.style.visibility = 'hidden';
        hidden.push(() => { el.style.visibility = prev; });
      }
    });

    _swapImages(graphic, undo);
    await _awaitFonts(graphic);

    const dataUrl = await modernScreenshot.domToPng(graphic, {
      width: CANVAS.width, height: CANVAS.height, scale: 1, font: false,
    });
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res; img.onerror = rej; img.src = dataUrl;
    });
    return img;
  } finally {
    undo.forEach(fn => { try { fn(); } catch {} });
    hidden.forEach(fn => { try { fn(); } catch {} });
    // Restore in REVERSE order of detachment, not forward. Each detached
    // element remembers "reinsert before nodeX" — when two live elements
    // (e.g. an effect layer immediately followed by a sticker layer in DOM
    // order) are adjacent, nodeX can itself be another detached live element
    // that hasn't been reinserted yet. Forward order then calls
    // insertBefore(el, nodeX) while nodeX still isn't a child of parent,
    // which throws (silently swallowed by the catch below) and permanently
    // orphans el — found live during testing: a sticker layer vanished from
    // the canvas entirely after one export. Reverse order guarantees nodeX
    // is already back in the DOM by the time it's needed as a reference,
    // because it was detached AFTER el and so gets restored BEFORE el.
    for (let i = detached.length - 1; i >= 0; i--) { try { detached[i](); } catch {} }
  }
}

// ── Frame compositor ────────────────────────────────────────────────────────
//
// Draws one composited frame at the target resolution: interleaved static
// plate → live source → static plate → live source → … → final static plate,
// where `liveSources` is every video + effect/sticker layer sorted by
// z-index ascending, and `plates[i]` is the static content strictly between
// liveSources[i-1] and liveSources[i] (plates.length === liveSources.length+1
// — see _capturePlate's doc comment for the z-band each one covers).

function _makeCompositor(graphic, plates, liveSources, outW, outH) {
  const gRect = graphic.getBoundingClientRect();
  const sx = outW / gRect.width;   // graphic CSS px → output px
  const sy = outH / gRect.height;

  // Pre-compute each live source's destination box in output pixels, plus (for
  // video) the source crop that reproduces CSS object-fit: cover.
  const placements = liveSources.map(s => {
    const r = s.el.getBoundingClientRect();
    return {
      ...s,
      pl: s.kind === 'video' ? _plFor(s.el) : null,   // playlist (if any) — for boundary-transition overlays
      dx: (r.left - gRect.left) * sx,
      dy: (r.top - gRect.top) * sy,
      dw: r.width * sx,
      dh: r.height * sy,
    };
  });

  const canvas = document.createElement('canvas');
  canvas.width = outW; canvas.height = outH;
  const ctx = canvas.getContext('2d');

  function _drawVideo(p) {
    // Mid-transition: the blended pixels live on the layer's overlay canvas
    // (already cover-cropped at design resolution) — draw that into the box.
    if (p.pl && p.pl.isTransitioning()) {
      const tx = p.pl.transitionCanvas();
      if (tx && tx.width) { ctx.drawImage(tx, 0, 0, tx.width, tx.height, p.dx, p.dy, p.dw, p.dh); return; }
    }
    const vw = p.el.videoWidth, vh = p.el.videoHeight;
    if (!vw || !vh) return;
    // object-fit: cover — scale to fill the box, centre-crop the overflow.
    const scale = Math.max(p.dw / vw, p.dh / vh);
    const cw = p.dw / scale, ch = p.dh / scale;
    const cxs = (vw - cw) / 2, cys = (vh - ch) / 2;
    try {
      ctx.drawImage(p.el, cxs, cys, cw, ch, p.dx, p.dy, p.dw, p.dh);
    } catch {
      // Cross-origin (Pexels/Pixabay) frame taints the canvas — surface it.
      throw new Error('cross-origin-video');
    }
  }

  // Effect/sticker canvases already render at their on-screen box's aspect —
  // no cover-crop math needed, just scale their current bitmap into the box.
  function _drawLiveCanvas(p) {
    if (!p.canvas.width || !p.canvas.height) return;
    try { ctx.drawImage(p.canvas, p.dx, p.dy, p.dw, p.dh); } catch { /* a mid-repaint frame — skip, next tick recovers */ }
  }

  function draw() {
    ctx.clearRect(0, 0, outW, outH);
    plates.forEach((plate, i) => {
      if (plate) ctx.drawImage(plate, 0, 0, outW, outH);
      const p = placements[i];
      if (!p) return; // the final plate (above every live source) has no placement after it
      if (p.kind === 'video') _drawVideo(p); else _drawLiveCanvas(p);
    });
  }

  return { canvas, ctx, draw };
}

// ── Playback helpers ─────────────────────────────────────────────────────────

// A video is frame-addressable by seeking only if it exposes a seekable range.
// Uploaded/remote clips are; live MediaStreams (srcObject) and some streaming
// sources are not, and seeking them stalls (seeked never fires).
function _isSeekable(v) {
  try { return v.seekable && v.seekable.length > 0 && Number.isFinite(v.duration); }
  catch { return false; }
}

// Seek every seekable video to time `t` and wait for the frame. Non-seekable
// videos are left playing (the caller paces frames in real time for those).
function _seekAll(vids, t) {
  return Promise.all(vids.map(v => {
    if (!_isSeekable(v)) return Promise.resolve();     // live/stream — don't stall on a seek
    return new Promise(res => {
      const target = Math.min(t, (v.duration || t));
      if (Math.abs(v.currentTime - target) < 0.001 && v.readyState >= 2) return res();
      const onSeeked = () => { v.removeEventListener('seeked', onSeeked); res(); };
      v.addEventListener('seeked', onSeeked);
      try { v.currentTime = target; } catch { res(); }
      // Safety: some browsers don't fire seeked on tiny deltas.
      setTimeout(() => { v.removeEventListener('seeked', onSeeked); res(); }, 300);
    });
  }));
}

// True when every video is non-seekable, so the whole export must run in
// real-time playback (seeking would produce a frozen frame). Mixed sets still
// seek the seekable ones and let the rest play.
function _allNonSeekable(vids) {
  return vids.length > 0 && vids.every(v => !_isSeekable(v));
}

// Advance one real-time frame: make sure non-seekable videos are playing, then
// wait a frame interval so their picture moves on before we grab it.
async function _playTick(vids, fps) {
  await Promise.all(vids.filter(v => !_isSeekable(v)).map(v => {
    if (v.paused) return v.play().catch(() => {});
    return null;
  }));
  await new Promise(r => setTimeout(r, 1000 / fps));
}

// Advance every encoder's frame loop to time `t`. `realtime` (non-seekable
// video, or a live multi-clip playlist) always paces via _playTick — video
// currentTime isn't driven by seeking in that mode at all. Otherwise every
// seekable video gets an exact seek; `hasFx` additionally waits one frame
// interval afterwards, since effect/sticker canvases animate on their own
// requestAnimationFrame loop (wall-clock time), not by being seeked, so a
// pure seek-and-sample would otherwise re-sample the same particle/Lottie
// frame every tick.
async function _advanceFrame(vids, t, fps, realtime, hasFx) {
  if (realtime) { await _playTick(vids, fps); return; }
  await _seekAll(vids, t);
  if (hasFx) await new Promise(r => setTimeout(r, 1000 / fps));
}

// ── GIF encoding (gifenc) ────────────────────────────────────────────────────

async function _encodeGIF(comp, vids, opts, onProgress) {
  const { GIFEncoder, quantize, applyPalette } = await import(
    '../vendor/gifenc@1.0.3/gifenc.esm.mjs');

  const { fps, duration } = opts;
  const total = Math.max(1, Math.round(duration * fps));
  const delay = Math.round(1000 / fps);
  const gif = GIFEncoder();
  const { canvas, ctx, draw } = comp;
  const realtime = opts.realtime ?? _allNonSeekable(vids);

  for (let i = 0; i < total; i++) {
    const t = (i / fps);
    await _advanceFrame(vids, t, fps, realtime, opts.hasFx);
    draw();
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // Quantise this frame to a 256-colour palette. Per-frame palette keeps
    // video colour reasonably faithful (a single global palette bands badly on
    // video). rgb565 over rgb444: measured on a smooth gradient frame it roughly
    // halves the colour error (RMSE ~2.5 vs ~5.3) and picks far more distinct
    // colours, so gradients and video stills band much less. Cost is a slightly
    // larger palette build per frame, which is negligible next to encode time.
    const palette = quantize(data, 256, { format: 'rgb565' });
    const index = applyPalette(data, palette, 'rgb565');
    gif.writeFrame(index, canvas.width, canvas.height, { palette, delay });
    onProgress?.((i + 1) / total);
    if (i % 4 === 0) await _yield(); // let the UI paint the progress
  }
  gif.finish();
  return new Blob([gif.bytesView()], { type: 'image/gif' });
}

// ── AUDIO MIX ───────────────────────────────────────────────
//
// Pre-renders the export's ENTIRE audio track once via an OfflineAudioContext,
// rather than trying to capture it live: the video frames above may come from
// a fast deterministic seek (no real playback happening at all) or a real-time
// playlist, and an offline render behaves identically either way, trims
// cleanly to the planned export `duration`, and honours each source's volume/
// mute/loop without needing to keep it in sync with the frame loop.
//
// Mixes together (SCHEMA.md's audio-layer props, js/audio-layer.js):
//   - every visible, unmuted Audio-type layer's track (its own volume + loop),
//   - every unmuted <video> in this export that actually has audio (both the
//     video layer's own mute button AND any per-clip mute already collapse
//     onto the live element's `.muted`/`.volume`, per js/video-playlist.js).
// Returns an AudioBuffer, or null when there is nothing to mix — video export
// then proceeds exactly as it did before this task (video-only), so the
// default template (no audio layer, muted-by-default video) is unaffected.
// Never throws: any decode/mix failure degrades to a video-only export with a
// console warning rather than breaking the whole capture.

async function _decodeUrlToBuffer(actx, url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return actx.decodeAudioData(await res.arrayBuffer());
}

// mediaId is the ground truth for an uploaded track (a blob: URL can die
// between page loads); re-resolve straight from IndexedDB rather than
// trusting the layer's live src.
async function _decodeAudioLayer(actx, layer) {
  const p = layer.props;
  if (p.mediaId) {
    const blob = await getMedia(p.mediaId);
    if (blob) return actx.decodeAudioData(await blob.arrayBuffer());
  }
  if (p.src) return _decodeUrlToBuffer(actx, p.src);
  return null;
}

function _unmutedAudioVideos(vids) {
  return vids.filter(v => !v.muted && _hasRealVideoSource(v));
}

export async function buildExportAudioTrack(vids, duration) {
  try {
    const audioLayers = layerStore.all().filter(l =>
      l.type === 'audio' && l.visible !== false && !l.props.muted && (l.props.src || l.props.mediaId));
    const audioVideos = _unmutedAudioVideos(vids);
    if (!audioLayers.length && !audioVideos.length) return null;

    const sr = 48000;
    const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * sr)), sr);
    let any = false;

    for (const layer of audioLayers) {
      let buf;
      try { buf = await _decodeAudioLayer(offline, layer); }
      catch (e) { console.warn('[export-video] audio layer decode failed', layer.id, e); continue; }
      if (!buf) continue;
      const src = offline.createBufferSource();
      src.buffer = buf;
      src.loop = !!layer.props.loop;
      const gain = offline.createGain();
      gain.gain.value = Math.max(0, Math.min(1, (layer.props.volume ?? 100) / 100));
      src.connect(gain).connect(offline.destination);
      src.start(0, Math.max(0, layer.props.startOffset || 0));
      any = true;
    }
    for (const v of audioVideos) {
      const url = v.currentSrc || v.src;
      if (!url) continue;
      let buf;
      try { buf = await _decodeUrlToBuffer(offline, url); }
      catch (e) { console.warn('[export-video] clip audio decode failed', url, e); continue; }
      const src = offline.createBufferSource();
      src.buffer = buf;
      const gain = offline.createGain();
      gain.gain.value = Math.max(0, Math.min(1, v.volume ?? 1));
      src.connect(gain).connect(offline.destination);
      src.start(0);
      any = true;
    }
    if (!any) return null;
    return await offline.startRendering();
  } catch (e) {
    console.warn('[export-video] audio mix failed — exporting video-only', e);
    return null;
  }
}

// ── Video encoding (mediabunny WebCodecs, MediaRecorder fallback) ────────────

async function _encodeWithMediabunny(comp, vids, opts, onProgress) {
  const mb = await import('../vendor/mediabunny@1.16.0/mediabunny.min.mjs');
  const { format, fps, duration, audioBuffer } = opts;
  const { canvas, draw } = comp;

  const isMp4 = format === 'mp4';
  const outputFormat = isMp4 ? new mb.Mp4OutputFormat() : new mb.WebMOutputFormat();
  const codec = isMp4 ? 'avc' : 'vp9';

  // Confirm the browser can actually encode this codec before committing.
  const source = new mb.CanvasSource(canvas, { codec, bitrate: mb.QUALITY_HIGH });
  const output = new mb.Output({ format: outputFormat, target: new mb.BufferTarget() });
  output.addVideoTrack(source, { frameRate: fps });
  // Audio mix: mediabunny's AudioBufferSource takes the whole
  // pre-rendered Web Audio AudioBuffer in one `.add()` call — no per-frame
  // pacing needed, unlike the video CanvasSource above.
  let audioSource = null;
  if (audioBuffer) {
    audioSource = new mb.AudioBufferSource({ codec: isMp4 ? 'aac' : 'opus', bitrate: mb.QUALITY_HIGH });
    output.addAudioTrack(audioSource);
  }
  await output.start();
  if (audioSource) await audioSource.add(audioBuffer);

  const total = Math.max(1, Math.round(duration * fps));
  const dt = 1 / fps;
  const realtime = opts.realtime ?? _allNonSeekable(vids);
  for (let i = 0; i < total; i++) {
    await _advanceFrame(vids, i / fps, fps, realtime, opts.hasFx);
    draw();
    await source.add(i / fps, dt);
    onProgress?.((i + 1) / total);
    if (i % 4 === 0) await _yield();
  }
  await output.finalize();
  const mime = isMp4 ? 'video/mp4' : 'video/webm';
  return new Blob([output.target.buffer], { type: mime });
}

// Fallback: drive the same compositor into a MediaRecorder over a captureStream.
// Used when WebCodecs/mediabunny can't encode the requested codec here.
async function _encodeWithMediaRecorder(comp, vids, opts, onProgress) {
  const { fps, duration, audioBuffer } = opts;
  const { canvas, draw } = comp;
  // Prefer webm/vp9, then vp8, then default. MP4 via MediaRecorder is rarely
  // supported, so a requested MP4 that reaches here becomes a WebM.
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mimeType = candidates.find(t => MediaRecorder.isTypeSupported?.(t));
  if (!mimeType) throw new Error('no-recorder-codec');

  const stream = canvas.captureStream(fps);
  // Audio mix: play the pre-rendered mix out through a live
  // AudioContext into a MediaStreamAudioDestinationNode, and attach its track
  // to the same stream MediaRecorder captures — the standard way to combine a
  // canvas video stream with a Web Audio graph for MediaRecorder.
  let liveCtx = null, liveSrc = null;
  if (audioBuffer) {
    liveCtx = new (window.AudioContext || window.webkitAudioContext)();
    const dest = liveCtx.createMediaStreamDestination();
    liveSrc = liveCtx.createBufferSource();
    liveSrc.buffer = audioBuffer;
    liveSrc.connect(dest);
    dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  }
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8e6 });
  const chunks = [];
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };

  const done = new Promise(res => { rec.onstop = res; });
  rec.start();
  if (liveSrc) liveSrc.start();

  const total = Math.max(1, Math.round(duration * fps));
  const realtime = opts.realtime ?? _allNonSeekable(vids);
  for (let i = 0; i < total; i++) {
    await _advanceFrame(vids, i / fps, fps, realtime, opts.hasFx);
    draw();
    onProgress?.((i + 1) / total);
    if (!realtime) await new Promise(r => setTimeout(r, 1000 / fps));
  }
  rec.stop();
  await done;
  if (liveSrc) { try { liveSrc.stop(); } catch {} }
  if (liveCtx) { try { liveCtx.close(); } catch {} }
  return new Blob(chunks, { type: 'video/webm' });
}

async function _encodeVideo(comp, vids, opts, onProgress) {
  // Try WebCodecs (mediabunny) first; fall back to MediaRecorder on any failure
  // that looks like "this browser can't encode that".
  const webCodecsOk = typeof window.VideoEncoder === 'function';
  if (webCodecsOk) {
    try {
      return { blob: await _encodeWithMediabunny(comp, vids, opts, onProgress), via: 'webcodecs' };
    } catch (e) {
      if (String(e).includes('cross-origin')) throw e;
      console.warn('[export-video] mediabunny failed, trying MediaRecorder', e);
    }
  }
  const blob = await _encodeWithMediaRecorder(comp, vids, opts, onProgress);
  // If MP4 was requested but we recorded WebM, tell the caller so it can rename
  // and warn honestly.
  return { blob, via: 'mediarecorder', downgradedToWebm: opts.format === 'mp4' };
}

// ── Orchestration ────────────────────────────────────────────────────────────

// Yield to let the UI paint progress. Uses setTimeout, not requestAnimationFrame:
// rAF is paused in a backgrounded tab, which would wedge a running export if the
// user switched away; setTimeout keeps advancing (just clamped) so it recovers.
function _yield() { return new Promise(r => setTimeout(r, 0)); }

// Public entry. `format` ∈ 'gif' | 'webm' | 'mp4'. `preset` decides resolution
// scale and fps. `onProgress(frac)` reports 0..1. Returns { blob, ext, note }.
export async function captureMoving({ format, preset = 'balanced', onProgress } = {}) {
  const graphic = document.getElementById('graphic');
  const vids = sourcedVideos(graphic);
  if (!vids.length) throw new Error('no-video');

  // Text animations: any text layer with a configured
  // animation gets wired up to a live, self-sampling canvas and marked
  // data-animated-layer="true" for the duration of this export, so
  // animatedLayerCanvases() below picks it up exactly like an effect/sticker
  // layer. js/text-layer.js owns the whole mechanism; this is the one hook
  // point into it. No-op (returns a no-op undo) if no text layer is animated.
  const _undoTextAnim = window.prepareTextAnimationsForExport?.(graphic) || (() => {});

  // Presets: resolution scale × frame rate.
  const PRESETS = {
    balanced: { scale: 1,    fps: format === 'gif' ? 15 : 30 },
    medium:   { scale: 0.75, fps: format === 'gif' ? 13 : 24 },
    small:    { scale: 0.5,  fps: format === 'gif' ? 12 : 15 },
  };
  const { scale, fps } = PRESETS[preset] || PRESETS.balanced;
  const outW = Math.round(CANVAS.width * scale);
  const outH = Math.round(CANVAS.height * scale);
  const cap = format === 'gif' ? GIF_MAX_SECONDS : VIDEO_MAX_SECONDS;

  // A multi-clip / transitioned layer must be captured in real-time playback
  // (the live playlist engine sequences the clips and renders the transition
  // overlay). A lone untrimmed clip keeps the fast, deterministic seek path.
  const usePlaylist = vids.some(_isPlaylistLayer);
  const plLayers = usePlaylist ? [...new Set(vids.map(_plFor).filter(Boolean))] : [];
  const duration = usePlaylist ? _planPlaylistDuration(vids, cap) : _planDuration(vids, cap);

  // Every effect/sticker layer with a live canvas — captured alongside the
  // video(s) so particles/Lottie animate in the export too,
  // instead of being baked into a single frozen plate.
  const liveFx = animatedLayerCanvases(graphic);
  const hasFx = liveFx.length > 0;

  // Every live source (video + effect/sticker), sorted by z-index ascending —
  // decides how many static plates to cut and where (see _capturePlate's doc
  // comment for the generalised N-plate model).
  const liveSources = [
    ...vids.map(v => ({ kind: 'video', el: v, z: _zOf(v) })),
    ...liveFx.map(x => ({ kind: 'canvas', el: x.wrap, canvas: x.canvas, z: _zOf(x.wrap) })),
  ].sort((a, b) => a.z - b.z);

  // Pause live video playback + remember state; restore afterwards. Effect/
  // sticker canvases keep animating throughout (they have no pause concept
  // that matters here — each frame just samples their current bitmap).
  const restore = vids.map(v => {
    const wasPaused = v.paused; const wasTime = v.currentTime;
    try { v.pause(); } catch {}
    return () => { v.currentTime = wasTime; if (!wasPaused) v.play().catch(() => {}); };
  });

  const run = (async () => {
    // Plates are captured while every video is paused (transition overlays
    // are hidden), one per gap between consecutive live sources — n live
    // sources need n+1 plates (the two open-ended ones use ±Infinity).
    const plates = [];
    for (let i = 0; i <= liveSources.length; i++) {
      const loZ = i === 0 ? -Infinity : liveSources[i - 1].z;
      const hiZ = i === liveSources.length ? Infinity : liveSources[i].z;
      plates.push(await _capturePlate(graphic, loZ, hiZ));
    }
    const comp = _makeCompositor(graphic, plates, liveSources, outW, outH);

    // Start the playlists from the top so the capture covers one full pass.
    if (usePlaylist) for (const pl of plLayers) { pl.seekToStart(); pl.play(); }
    const realtime = usePlaylist || _allNonSeekable(vids);

    if (format === 'gif') {
      // GIF has no audio track — irrelevant here.
      const blob = await _encodeGIF(comp, vids, { fps, duration, realtime, hasFx }, onProgress);
      return { blob, ext: 'gif', note: null };
    }
    // Audio mix: null when there's nothing to mix, so a
    // composition with no Audio layer and no unmuted clip audio produces
    // exactly the video-only output it always did.
    const audioBuffer = await buildExportAudioTrack(vids, duration);
    const { blob, via, downgradedToWebm } = await _encodeVideo(
      comp, vids, { fps, duration, format, realtime, hasFx, audioBuffer }, onProgress);
    return {
      blob,
      ext: downgradedToWebm ? 'webm' : format,
      note: downgradedToWebm
        ? "MP4 isn't encodable in this browser, so a WebM was produced instead."
        : (via === 'mediarecorder' ? 'Encoded with the browser recorder (WebCodecs unavailable).' : null),
    };
  })();

  const timeout = new Promise((_, rej) =>
    setTimeout(() => rej(new Error('timeout')), EXPORT_TIMEOUT_MS));

  try {
    return await Promise.race([run, timeout]);
  } finally {
    if (usePlaylist) for (const pl of plLayers) { try { pl.pause(); pl.seekToStart(); } catch {} }
    restore.forEach(fn => { try { fn(); } catch {} });
    _undoTextAnim();
  }
}

// One-pass length for a playlist export: the longest layer's total playlist
// duration (or a plain clip's length for non-playlist layers), capped.
function _planPlaylistDuration(vids, cap) {
  let longest = 0;
  for (const v of vids) {
    const pl = _plFor(v);
    const d = (pl && _isPlaylistLayer(v))
      ? pl.totalDuration()
      : (Number.isFinite(v.duration) ? v.duration : 0);
    if (d > longest) longest = d;
  }
  if (!longest) longest = 3;
  return Math.min(longest, cap);
}

// Translate a pipeline error into a designer-readable message.
export function friendlyMovingError(err) {
  const msg = String((err && err.message) || err || '');
  if (msg === 'no-video') return 'Add a video layer with a clip before exporting a GIF or video.';
  if (msg === 'timeout') return 'Export timed out. Try the smaller preset, a shorter clip, or GIF over video.';
  if (msg.includes('cross-origin')) {
    return "This clip is a remote stock video (Pexels/Pixabay) the browser won't let us re-encode. Upload the video file instead, then export.";
  }
  if (msg === 'no-recorder-codec') return "This browser can't encode video. Try Chrome, or export a GIF instead.";
  return 'Export failed — see console for details.';
}
