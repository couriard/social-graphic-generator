// Multi-clip video playlists.
//
// A video LAYER used to hold exactly one clip. It now holds an ordered list of
// clips that play back-to-back through the single on-canvas <video> element,
// with an optional GL transition (crossfade / wipe / radial) blended at each
// boundary. This module owns that timeline: the clip model, the sequential
// player that drives the real <video>, per-clip mute, and the transition engine.
//
// One Playlist instance exists per video layer (the built-in `video` layer and
// any runtime-added video layer), keyed by layer id, resolved lazily.
//
// WHY drive one <video> rather than N: the composition already places exactly
// one <video> element per video layer on the canvas (z-index ordered against the
// other layers). Sequencing clips through that same element keeps live preview,
// z-ordering and the export capture pipeline all pointed at one source of truth.
// For a transition we briefly cover that element with an overlay <canvas>: we
// freeze the outgoing clip's last frame, reload the element with the incoming
// clip, and blend frozen-outgoing → live-incoming onto the overlay for the
// transition's duration. The overlay carries the same z-index as the video, so
// header/footer layers still paint on top.

import { CANVAS } from './config/canvas.js';
import { LAYER_ELS } from './state.js';
import { createTransitionRenderer } from '../vendor/gl-transitions/renderer.js';

// ── Clip model helpers ──────────────────────────────────────────────────────

let _clipSeq = 0;
export function newClipId() {
  return `c${Date.now().toString(36)}${(_clipSeq++).toString(36)}`;
}

// Normalise a partial clip descriptor into the full shape the player expects.
// in/out are absolute seconds within the source media (out=null means "to the
// end", resolved once the media reports its duration).
export function makeClip(partial = {}) {
  return {
    id: partial.id || newClipId(),
    src: partial.src || '',
    mediaId: partial.mediaId || null,
    provider: partial.provider || null,
    name: partial.name || '',
    in: Math.max(0, Number(partial.in) || 0),
    out: partial.out == null ? null : Number(partial.out),
    muted: !!partial.muted,
    duration: partial.duration == null ? null : Number(partial.duration),
  };
}

// The serialisable form (drops the live blob: src for uploaded clips, since blob
// URLs die with the page — the mediaId recovers the bytes on restore; stock/CDN
// clips keep their src).
export function clipToSaved(clip) {
  const saved = {
    id: clip.id,
    name: clip.name || '',
    provider: clip.provider || null,
    mediaId: clip.mediaId || null,
    in: clip.in || 0,
    out: clip.out == null ? null : clip.out,
    muted: !!clip.muted,
    duration: clip.duration == null ? null : clip.duration,
  };
  // Only persist a src that survives a reload (not a blob: URL).
  if (clip.src && !clip.src.startsWith('blob:')) saved.src = clip.src;
  return saved;
}

// object-fit: cover — draw `src` (a <video> or <canvas>) into a dest 2D canvas
// filling it entirely, centre-cropping the overflow. Returns false if the source
// has no decoded pixels yet.
function drawCover(ctx, src, dw, dh) {
  const sw = src.videoWidth || src.width;
  const sh = src.videoHeight || src.height;
  if (!sw || !sh) return false;
  const scale = Math.max(dw / sw, dh / sh);
  const cw = dw / scale, ch = dh / scale;
  const cx = (sw - cw) / 2, cy = (sh - ch) / 2;
  try { ctx.drawImage(src, cx, cy, cw, ch, 0, 0, dw, dh); } catch { return false; }
  return true;
}

// ── Playlist registry ───────────────────────────────────────────────────────

const _registry = new Map();
export function playlistFor(layerId) {
  if (!_registry.has(layerId)) _registry.set(layerId, new Playlist(layerId));
  return _registry.get(layerId);
}
export function hasPlaylist(layerId) { return _registry.has(layerId); }
export function allPlaylists() { return [..._registry.values()]; }
export function forgetPlaylist(layerId) {
  const p = _registry.get(layerId);
  if (p) { p.destroy(); _registry.delete(layerId); }
}

// ── Playlist controller ─────────────────────────────────────────────────────

class Playlist {
  constructor(layerId) {
    this.layerId = layerId;
    this.clips = [];
    this.transition = { type: 'none', duration: 0.5 };
    this.index = 0;
    this._loadedIndex = -1;      // which clip's src is currently in the <video>
    this._playing = false;
    this._globalMuted = true;    // preview mute (the on-canvas mute button)
    this._transitioning = false;
    this._raf = null;
    this._overlay = null;        // transition overlay <canvas> (created lazily)
    this._renderer = null;
    this._fromFrame = null;      // frozen outgoing frame (offscreen 2D canvas)
    this._toFrame = null;        // live incoming frame (offscreen 2D canvas)
    this._tx = null;             // active-transition bookkeeping
    this._changeCbs = [];
  }

  get videoEl() { return LAYER_ELS[this.layerId] || null; }

  // Remote (http/https) clips — stock Pexels/Pixabay sources — must be loaded
  // with crossOrigin set, or the browser taints any canvas/texture the video is
  // later drawn into (drawCover() below, then the GL transition's texImage2D)
  // and throws a SecurityError the first time a transition tries to blend one
  // in. blob: sources (our own uploads) are same-origin and unaffected. Mirrors
  // the same guard already applied to the PNG export path in export.js.
  _setVideoSrc(v, src) {
    if (/^https?:/i.test(src || '') && !v.crossOrigin) v.crossOrigin = 'anonymous';
    v.src = src;
  }

  onChange(cb) { if (typeof cb === 'function') this._changeCbs.push(cb); }
  _notify() { for (const cb of this._changeCbs) { try { cb(this); } catch (e) { console.error('[playlist] change cb', e); } } }

  // ── Public model API ──

  getClips() { return this.clips; }
  getTransition() { return this.transition; }
  activeIndex() { return this.index; }
  isPlaying() { return this._playing; }
  isTransitioning() { return this._transitioning; }
  isEmpty() { return this.clips.length === 0; }

  // Replace the whole clip list (used by single-clip setVideoSrc, template apply
  // and restore). Stops playback and shows the first clip's poster frame.
  setClips(clips, transition, { autoplay = false } = {}) {
    this._stopTick();
    this._endOverlay();
    this.clips = (clips || []).map(makeClip);
    if (transition) this.transition = { type: transition.type || 'none', duration: Number(transition.duration) || 0.5 };
    this.index = 0;
    this._loadedIndex = -1;
    this._playing = false;
    if (this.clips.length) this._loadClip(0, { autoplay });
    else this._clearVideoEl();
    this._notify();
  }

  setTransition(type, duration) {
    this.transition = {
      type: type || 'none',
      duration: duration == null ? this.transition.duration : Number(duration),
    };
    this._notify();
  }

  // Append a clip to the end of the playlist. If it's the first clip, show it.
  addClip(partial) {
    const clip = makeClip(partial);
    const wasEmpty = this.clips.length === 0;
    this.clips.push(clip);
    if (wasEmpty) { this.index = 0; this._loadClip(0, { autoplay: false }); }
    this._notify();
    return clip;
  }

  removeClip(clipId) {
    const i = this.clips.findIndex(c => c.id === clipId);
    if (i === -1) return;
    const wasActive = i === this.index;
    this.clips.splice(i, 1);
    if (this.clips.length === 0) {
      this._stopTick(); this._endOverlay(); this._playing = false;
      this.index = 0; this._loadedIndex = -1; this._clearVideoEl();
    } else {
      if (i < this.index) this.index--;
      if (this.index >= this.clips.length) this.index = this.clips.length - 1;
      if (wasActive) { this._loadedIndex = -1; this._loadClip(this.index, { autoplay: this._playing }); }
    }
    this._notify();
  }

  moveClip(fromIdx, toIdx) {
    if (fromIdx === toIdx) return;
    const clips = this.clips;
    if (fromIdx < 0 || fromIdx >= clips.length || toIdx < 0 || toIdx >= clips.length) return;
    const activeId = clips[this.index]?.id;
    const [moved] = clips.splice(fromIdx, 1);
    clips.splice(toIdx, 0, moved);
    // Keep the currently-playing clip pointed at, wherever it landed.
    const ni = clips.findIndex(c => c.id === activeId);
    if (ni > -1) this.index = ni;
    this._notify();
  }

  // Patch a clip's fields (trim in/out, mute). Re-applies live if it's active.
  updateClip(clipId, patch) {
    const clip = this.clips.find(c => c.id === clipId);
    if (!clip) return;
    Object.assign(clip, patch);
    if (clip.in < 0) clip.in = 0;
    if (clip.out != null && clip.out <= clip.in) clip.out = clip.in + 0.1;
    const active = this.clips[this.index];
    if (active && active.id === clipId && !this._transitioning) {
      this._applyMute(clip);
      const v = this.videoEl;
      if (v && (v.currentTime < clip.in || (clip.out != null && v.currentTime > clip.out))) {
        try { v.currentTime = clip.in; } catch {}
      }
    }
    this._notify();
  }

  // Split one clip into two adjacent entries at an absolute media time.
  splitClip(clipId, atTime) {
    const i = this.clips.findIndex(c => c.id === clipId);
    if (i === -1) return null;
    const clip = this.clips[i];
    const outEnd = clip.out == null ? (clip.duration || atTime) : clip.out;
    const t = Math.max(clip.in + 0.05, Math.min(atTime, outEnd - 0.05));
    const a = makeClip({ ...clip, id: newClipId(), in: clip.in, out: t });
    const b = makeClip({ ...clip, id: newClipId(), in: t, out: outEnd });
    this.clips.splice(i, 1, a, b);
    if (this.index > i) this.index++;
    this._notify();
    return [a, b];
  }

  setGlobalMuted(muted) {
    this._globalMuted = muted;
    const active = this.clips[this.index];
    if (active) this._applyMute(active);
  }
  isGlobalMuted() { return this._globalMuted; }

  // ── Transport ──

  play() {
    if (!this.clips.length) return;
    this._playing = true;
    const v = this.videoEl;
    if (!v) return;
    if (this._loadedIndex !== this.index) this._loadClip(this.index, { autoplay: true });
    else { const c = this.clips[this.index]; this._applyMute(c); v.play?.().catch(() => {}); }
    this._startTick();
    this._notify();
  }

  pause() {
    this._playing = false;
    this._stopTick();
    if (this._transitioning) this._finishTransition();  // settle onto the incoming clip
    const v = this.videoEl;
    try { v?.pause(); } catch {}
    this._notify();
  }

  toggle() { this._playing ? this.pause() : this.play(); }

  seekToStart() {
    this._stopTick();
    this._endOverlay();
    this.index = 0;
    this._loadClip(0, { autoplay: this._playing });
    if (this._playing) this._startTick();
  }

  // Total wall-clock length of one pass (used to plan an export). Sum of each
  // clip's own length, minus the overlap each transition steals between pairs.
  totalDuration() {
    let total = 0;
    for (const c of this.clips) total += this._clipLen(c);
    if (this.transition.type !== 'none' && this.clips.length > 1) {
      for (let i = 0; i < this.clips.length - 1; i++) {
        total -= this._txDuration(this.clips[i], this.clips[i + 1]);
      }
    }
    return Math.max(0.1, total);
  }

  // The overlay canvas iff a transition is rendering right now (export reads it).
  transitionCanvas() { return this._transitioning ? this._overlay : null; }

  destroy() {
    this._stopTick();
    this._endOverlay();
    if (this._renderer) { try { this._renderer.dispose(); } catch {} this._renderer = null; }
    if (this._overlay?.parentNode) this._overlay.parentNode.removeChild(this._overlay);
    this._overlay = null;
  }

  // ── Internals ──

  _clipLen(c) {
    const out = c.out == null ? (c.duration || 0) : c.out;
    return Math.max(0.1, out - (c.in || 0));
  }

  // How long the transition into `next` should last: the configured duration,
  // clamped so it can't exceed a large fraction of either neighbouring clip.
  _txDuration(cur, next) {
    if (this.transition.type === 'none') return 0;
    const d = this.transition.duration || 0.5;
    return Math.max(0.05, Math.min(d, this._clipLen(cur) * 0.5, this._clipLen(next) * 0.5));
  }

  _nextIndex() { return this.clips.length ? (this.index + 1) % this.clips.length : 0; }

  _effOut(clip, v) {
    if (clip.out != null) return clip.out;
    return Number.isFinite(v?.duration) ? v.duration : Infinity;
  }

  _applyMute(clip) {
    const v = this.videoEl;
    if (v) v.muted = this._globalMuted || !!clip.muted;
  }

  _clearVideoEl() {
    const v = this.videoEl;
    if (!v) return;
    try { v.pause(); } catch {}
  }

  // Load clip[i] into the <video>. Reloads the source only when it changes;
  // otherwise just seeks (adjacent split halves share a source). Shows a paused
  // poster frame unless autoplay is requested.
  _loadClip(i, { autoplay }) {
    const v = this.videoEl;
    const clip = this.clips[i];
    if (!v || !clip) return;
    v.loop = false;  // the playlist manages looping itself
    this.index = i;
    const sameSrc = this._loadedIndex > -1 && this.clips[this._loadedIndex]?.src === clip.src && v.src === clip.src;
    this._loadedIndex = i;
    this._applyMute(clip);

    const seekAndGo = () => {
      const target = Math.max(clip.in || 0, 0);
      try { if (Math.abs(v.currentTime - target) > 0.01) v.currentTime = target; } catch {}
      if (clip.duration == null && Number.isFinite(v.duration)) clip.duration = v.duration;
      if (autoplay) v.play?.().catch(() => {});
      else try { v.pause(); } catch {}
    };

    if (sameSrc && v.readyState >= 1) { seekAndGo(); return; }

    const onMeta = () => {
      v.removeEventListener('loadedmetadata', onMeta);
      seekAndGo();
    };
    v.addEventListener('loadedmetadata', onMeta, { once: true });
    if (v.src !== clip.src) this._setVideoSrc(v, clip.src);
    try { v.load(); } catch {}
    // If metadata is already available (cached src), fire immediately.
    if (v.readyState >= 1) { v.removeEventListener('loadedmetadata', onMeta); seekAndGo(); }
  }

  _startTick() {
    if (this._raf != null) return;
    const loop = () => {
      this._raf = requestAnimationFrame(loop);
      this._onTick();
    };
    this._raf = requestAnimationFrame(loop);
  }
  _stopTick() {
    if (this._raf != null) { cancelAnimationFrame(this._raf); this._raf = null; }
  }

  _onTick() {
    const v = this.videoEl;
    if (!v) return;
    if (this._transitioning) { this._renderTransition(); return; }
    if (!this._playing || this.clips.length === 0) return;
    const clip = this.clips[this.index];
    if (!clip) return;
    const effOut = this._effOut(clip, v);
    if (!Number.isFinite(effOut)) return;                 // stream — play forever
    const single = this.clips.length === 1;
    const td = single ? 0 : this._txDuration(clip, this.clips[this._nextIndex()]);
    if (td > 0 && v.currentTime >= effOut - td) { this._beginTransition(); return; }
    if (v.currentTime >= effOut - 0.03) { this._advanceHard(); }
  }

  // Jump straight to the next clip (no transition, or single-clip loop).
  _advanceHard() {
    const next = this._nextIndex();
    this._loadClip(next, { autoplay: this._playing });
    this._notify();
  }

  // ── Transition engine ──

  _ensureOverlay() {
    const v = this.videoEl;
    if (!v || !v.parentNode) return null;
    if (!this._overlay) {
      const c = document.createElement('canvas');
      c.className = 'video-tx-overlay';
      c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;visibility:hidden;';
      c.style.zIndex = getComputedStyle(v).zIndex || '2';
      v.parentNode.insertBefore(c, v.nextSibling);
      this._overlay = c;
      this._renderer = createTransitionRenderer(c);
      this._fromFrame = document.createElement('canvas');
      this._toFrame = document.createElement('canvas');
    }
    return this._overlay;
  }

  _beginTransition() {
    const v = this.videoEl;
    const overlay = this._ensureOverlay();
    if (!overlay) { this._advanceHard(); return; }
    const nextIdx = this._nextIndex();
    const cur = this.clips[this.index];
    const next = this.clips[nextIdx];
    const w = CANVAS.width, h = CANVAS.height;
    overlay.width = w; overlay.height = h;
    this._fromFrame.width = w; this._fromFrame.height = h;
    this._toFrame.width = w; this._toFrame.height = h;

    // Freeze the outgoing frame (fall back to a black frame if not decodable).
    const fctx = this._fromFrame.getContext('2d');
    if (!drawCover(fctx, v, w, h)) { fctx.fillStyle = '#000'; fctx.fillRect(0, 0, w, h); }

    // Reveal the overlay (covers the <video> while it reloads the incoming clip).
    overlay.style.visibility = '';

    // Point the <video> at the incoming clip, seeked to its in-point, playing.
    this._loadedIndex = nextIdx;
    v.loop = false;
    this._applyMute(next);
    const seekIncoming = () => {
      try { v.currentTime = Math.max(next.in || 0, 0); } catch {}
      v.play?.().catch(() => {});
    };
    if (v.src !== next.src) {
      const onMeta = () => { v.removeEventListener('loadedmetadata', onMeta); seekIncoming(); };
      v.addEventListener('loadedmetadata', onMeta, { once: true });
      this._setVideoSrc(v, next.src);
      try { v.load(); } catch {}
    } else {
      seekIncoming();
    }

    this._tx = { start: performance.now(), duration: this._txDuration(cur, next) * 1000, nextIdx, type: this.transition.type };
    this._transitioning = true;
    this._notify();
  }

  _renderTransition() {
    const v = this.videoEl;
    const tx = this._tx;
    if (!tx) { this._transitioning = false; return; }
    const progress = Math.min(1, (performance.now() - tx.start) / tx.duration);
    // Update the live incoming frame.
    const tctx = this._toFrame.getContext('2d');
    if (!drawCover(tctx, v, this._toFrame.width, this._toFrame.height)) {
      // No decoded incoming frame yet — hold the outgoing so we don't flash black.
      tctx.drawImage(this._fromFrame, 0, 0);
    }
    this._renderer.render(tx.type, this._fromFrame, this._toFrame, progress);
    if (progress >= 1) this._finishTransition();
  }

  _finishTransition() {
    const tx = this._tx;
    this._transitioning = false;
    this._tx = null;
    this._endOverlay();
    if (tx) { this.index = tx.nextIdx; this._loadedIndex = tx.nextIdx; }
    const v = this.videoEl;
    if (this._playing) v?.play?.().catch(() => {});
    else try { v?.pause(); } catch {}
    this._notify();
  }

  _endOverlay() {
    if (this._overlay) this._overlay.style.visibility = 'hidden';
  }
}
