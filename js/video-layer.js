// Video layer: source tabs, upload, playback controls, Pexels / Pixabay search.
//
// Every function here is parameterised by `layerId` so a
// runtime-ADDED video layer ("+ Add layer → Video") gets the exact same
// playlist panel, stock-search tabs, template picker and playback controls as
// the built-in `video` layer — not the old upload-only stub. The built-in
// layer's markup in index.html is untouched (its ids stay bare, e.g.
// `#es-video`); an added layer's markup is built here (buildVideoPanelHtml)
// with every id suffixed `-<layerId>` (see _eid), mirroring how colour/image
// layers already do this. The on-canvas transport bar (#videoControls) is a
// SINGLE shared element (there's only one video visible at a time in the
// layers panel's selection model) — it always reflects whichever video layer
// is currently selected, resolved via _selectedVideoLayerId().
import { API } from './config/api.js';
import { layerStore, LAYER_ELS } from './state.js';
import * as settings from './settings.js';
import { openSettings } from './settings-panel.js';
import { createBlobURL, release, newMediaId, putMedia, getMedia } from './media-store.js';
import { openConfirm } from './confirm-modal.js';
import { scheduleAutosave, notePersistenceWarning } from './persistence.js';
import { mountTemplatePicker } from './template-picker.js';
import { renderEmptyState } from './empty-state.js';
import { playlistFor, makeClip, clipToSaved } from './video-playlist.js';
import { TRANSITION_TYPES } from '../vendor/gl-transitions/shaders.js';
import { openClipEditor } from './clip-editor.js';

// Element-id helper: the built-in 'video' layer keeps its original bare ids
// (unchanged index.html markup); any other (runtime-added) video layer gets
// ids suffixed with its own layer id, matching buildVideoPanelHtml() below.
function _eid(base, layerId) {
  return layerId === 'video' ? base : `${base}-${layerId}`;
}

// Transparent video is real (Chromium decodes VP9-alpha WebM
// and composites it correctly, in the UI and in GIF/WebM export) — this is the
// one-line hint that tells a designer how to get it, plus the one browser
// where it doesn't work yet. Shared by the built-in layer (index.html's static
// markup is patched at runtime by _applyAlphaHintText below, since that file
// is out of scope for this task) and every runtime-added layer's own markup
// (buildVideoPanelHtml uses these constants directly).
const VIDEO_HINT_TEXT =
  'Search free stock video (Pexels / Pixabay) or upload your own. ' +
  'For transparency, upload a WebM with alpha (VP9) — not supported in Safari.';
const VIDEO_UPLOAD_SUB_TEXT = 'MP4, WebM, MOV · WebM with alpha (VP9) for transparency';

// Patches the built-in 'video' layer's static index.html hint text to match
// buildVideoPanelHtml()'s copy above, so the one-line alpha hint reaches both
// the built-in layer and every added one from a single source of truth without
// hand-editing index.html (out of scope for this task).
function _applyAlphaHintText() {
  const hintSpan = document.querySelector('#videoHint span');
  if (hintSpan) hintSpan.textContent = VIDEO_HINT_TEXT;
  const subSpan = document.querySelector('#videoUploadZone .vuz-sub');
  if (subSpan) subSpan.textContent = VIDEO_UPLOAD_SUB_TEXT;
}

// The video layer currently selected in the layers panel, or null when the
// selection isn't a video layer at all. Drives the shared on-canvas transport
// bar, which only ever shows/controls one layer at a time.
function _selectedVideoLayerId() {
  const id = document.querySelector('.layer-item.active')?.dataset.layer;
  return (id && layerStore.get(id)?.type === 'video') ? id : null;
}

// True when a video is currently loaded on the given layer (so a change would
// be destructive). Reads the store, which is the source of truth for src.
function _hasLoadedVideo(layerId = 'video') {
  return !!(layerStore.get(layerId)?.props.src);
}

// Tracks the canvas <video>'s current load-failure listener so it can be
// detached explicitly — both when a new load starts (so listeners from
// replaced loads don't stack up, since each is added with {once:true} and
// only self-removes once ITS OWN error fires) and before we clear the video
// (see _doClearVideo). Leaving a stale listener attached let a
// later, unrelated 'error' event fire a false "couldn't load" toast. Kept as a
// single slot (not per-layer) — this only ever guards the seeded layer's
// legacy _loadPausedPoster path below, which nothing currently calls.
let _videoErrorListener = null;

// Start playback and surface genuine failures instead of swallowing them.
// play() rejects for autoplay policy, decode failure and dead CDN URLs — the
// old `.catch(()=>{})` hid all of these and the layer just looked blank.
// AbortError is benign (fires when the src is swapped again before play settles,
// or when we pause immediately) so we ignore only that; everything else is
// reported once via the supplied onFail (or a default video toast).
function _playVideo(el, onFail) {
  if (!el) return;
  const p = el.play?.();
  if (!p || typeof p.catch !== 'function') return;
  p.catch(err => {
    if (err && err.name === 'AbortError') return;   // interrupted by a newer load — not a real failure
    console.warn('[video] playback failed:', err);
    if (typeof onFail === 'function') onFail(err);
    else window.toast?.("Video couldn't play — try re-selecting it", 'error');
  });
}

// Guard a destructive video change behind the app's standard confirm modal —
// but only when a video is actually loaded. With nothing loaded there is
// nothing to lose, so the action runs immediately (no needless prompt).
function _confirmVideoChange({ title, sub, confirmLabel }, action, layerId = 'video') {
  if (!_hasLoadedVideo(layerId)) { action(); return; }
  openConfirm({ title, sub, confirmLabel, onConfirm: action });
}

export function setVideoTab(tab, layerId = 'video') {
  ['upload', 'pexels', 'pixabay'].forEach(t => {
    document.getElementById(_eid('vTab-'   + t, layerId))?.classList.toggle('active', t === tab);
    document.getElementById(_eid('vPanel-' + t, layerId))?.classList.toggle('active', t === tab);
  });
  _updateAllKeyNotices(layerId);
}

export function handleVideoUpload(input, layerId = 'video') {
  const file = input.files[0];
  if (!file) return;
  // Clear the input up front so the same file can be re-picked later.
  input.value = '';
  // Uploading ADDS a clip to the playlist (no destructive "replace" prompt —
  // removing a clip is per-clip in the list). Persist bytes to IndexedDB so the
  // uploaded clip survives reload; the mediaId travels with the clip.
  const mediaId = newMediaId();
  putMedia(mediaId, file).then(() => scheduleAutosave()).catch(() => notePersistenceWarning());
  addVideoClip(createBlobURL(file), file.name, null, mediaId, layerId);
}

// templateId: set when this call comes from choosing a template tile, or from
// persistence.js's restore path re-stamping a saved origin link (stamps origin
// so "Save as template" hides and this tile shows active); omitted (or
// explicitly null) for every other path — upload, stock search — which
// detaches the layer from whatever template it used to reference (SCHEMA.md
// mirrors static-image-layer.js's _clearTemplateOrigin behaviour).
export function setVideoSrc(url, name, provider = null, mediaId = null, templateId = null, layerId = 'video') {
  const vid = LAYER_ELS[layerId];
  if (!vid) return;
  // "Set the video" now means "make the playlist a single clip". Release the
  // blob(s) backing whatever clips were there before (large video bytes leak
  // fast otherwise; release() is a no-op for remote/CDN sources).
  _releaseLayerClips(layerId, url);
  vid.style.visibility = '';
  const clip = makeClip({ src: url, name: name || '', provider, mediaId });
  const pl = playlistFor(layerId);
  pl.setClips([clip], pl.getTransition());
  _afterPlaylistChange(layerId, { templateId });
}

// Append a clip to a video layer's playlist (used by upload + stock pick).
// The layer keeps playing paused-by-default; the new clip joins the end.
export function addVideoClip(url, name, provider = null, mediaId = null, layerId = 'video') {
  const vid = LAYER_ELS[layerId];
  if (!vid) return;
  vid.style.visibility = '';
  playlistFor(layerId).addClip(makeClip({ src: url, name: name || '', provider, mediaId }));
  _clearVideoPlaceholder(layerId);
  // Adding content detaches the layer from any template origin (matches the
  // colour/image "content change clears origin" rule).
  _afterPlaylistChange(layerId, { templateId: null });
}

// Rebuild a layer's playlist on restore (persistence.js). `clips` already carry
// live, resolved URLs. Every video layer — built-in or runtime-added — restores
// paused-by-default (poster frame) with its full panel refreshed, since both
// now share the identical rich panel + transport controls.
export async function restoreVideoPlaylist(layerId, clips, transition, templateId = null) {
  const pl = playlistFor(layerId);
  pl.setClips((clips || []).map(makeClip), transition || { type: 'none', duration: 0.5 });
  const first = pl.getClips()[0] || null;
  layerStore.setProps(layerId, {
    clips: pl.getClips().map(clipToSaved),
    transition: { ...pl.getTransition() },
    src: first?.src || '', name: first?.name || '',
    provider: first?.provider || null, mediaId: first?.mediaId || null,
    templateId,
  });
  const vid = LAYER_ELS[layerId];
  if (vid) vid.style.visibility = '';
  _clearVideoPlaceholder(layerId);
  renderVideoPlaylist(layerId);
  _updateVideoControls(layerId);
  _syncVideoMuteBtn(layerId);
  _syncVideoPlayBtn(layerId);
  _refreshVideoTemplatePicker(layerId);
  scheduleAutosave();
}

// Release the blob URLs of every clip currently on a layer (optionally keeping
// one url that is about to be reused). Blob bytes are ref-counted in media-store.
function _releaseLayerClips(layerId, keepUrl = null) {
  const pl = playlistFor(layerId);
  for (const c of pl.getClips()) {
    if (c.src && c.src !== keepUrl) release(c.src);
  }
}

// Runs after any change to a layer's playlist: mirror the first clip onto the
// legacy top-level props (so template picker / export detection / _hasLoadedVideo
// keep working), persist the full clip list + transition, and refresh the panel.
function _afterPlaylistChange(layerId, { templateId } = {}) {
  const pl = playlistFor(layerId);
  const clips = pl.getClips();
  const first = clips[0] || null;
  const patch = {
    clips: clips.map(clipToSaved),
    transition: { ...pl.getTransition() },
    src: first?.src || '',
    name: first?.name || '',
    provider: first?.provider || null,
    mediaId: first?.mediaId || null,
  };
  if (templateId !== undefined) patch.templateId = templateId;
  layerStore.setProps(layerId, patch);
  _clearVideoPlaceholder(layerId);
  renderVideoPlaylist(layerId);
  _updateVideoControls(layerId);
  _syncVideoMuteBtn(layerId);
  _syncVideoPlayBtn(layerId);
  _refreshVideoTemplatePicker(layerId);
  scheduleAutosave();
}

// ── Re-upload placeholder (media that couldn't be restored) ──
export function showVideoReuploadPlaceholder(name, layerId = 'video') {
  const zone = document.getElementById(_eid('videoReupload', layerId));
  if (zone) {
    zone.style.display = '';
    const label = document.getElementById(_eid('videoReuploadName', layerId));
    if (label) label.textContent = name ? `"${name}" couldn't be restored` : 'Your video couldn\'t be restored';
  }
}

function _clearVideoPlaceholder(layerId = 'video') {
  const zone = document.getElementById(_eid('videoReupload', layerId));
  if (zone) zone.style.display = 'none';
}

// Load the canvas video paused, showing a still first frame (poster), and
// report a genuine load failure (dead URL / decode error) via the media
// element's own error event — we no longer call play() here, so there is no
// play() rejection to lean on. Seeking a touch past 0 forces a frame to paint
// even though we never start playback.
//
// Legacy path: nothing currently calls this (the playlist engine in
// js/video-playlist.js owns poster-frame loading for every layer now) — kept
// only because _doClearVideo still defensively detaches its listener.
function _loadPausedPoster(vid) {
  // Detach any listener left over from a previous load before attaching a
  // fresh one, so replacing a video twice in a row can't leave an orphaned
  // listener sitting on the element.
  if (_videoErrorListener) {
    vid.removeEventListener('error', _videoErrorListener);
    _videoErrorListener = null;
  }
  const onLoaded = () => {
    vid.removeEventListener('loadeddata', onLoaded);
    try { vid.pause(); } catch (_) {}
    if (vid.currentTime === 0) {
      const target = Math.min(0.1, (vid.duration || 0) * 0.1 || 0.1);
      try { vid.currentTime = target; } catch (_) {}
    }
    _syncVideoPlayBtn();
  };
  const onError = () => {
    vid.removeEventListener('error', onError);
    _videoErrorListener = null;
    // This listener only exists while a real source is loading (see the
    // lifecycle notes above and in _doClearVideo), so any error it catches is
    // a genuine failure — no need to second-guess vid.src here.
    window.toast?.("Video couldn't load — try re-selecting it", 'error');
  };
  vid.addEventListener('loadeddata', onLoaded, { once: true });
  vid.addEventListener('error', onError, { once: true });
  _videoErrorListener = onError;
  try { vid.load(); } catch (_) {}
}

// Show a still poster frame in the panel's current-video row. We point the
// <video> at the source, seek a little past the start (frame 0 is often black
// on encoded clips), then pause on the first painted frame. Muted throughout so
// it never makes sound. If seeking/decoding fails we simply leave frame 0 —
// there is nothing to toast about here (the canvas video reports real failures).
//
// Legacy path: nothing currently calls this either (per-clip thumbnails use
// _clipThumb below, which the playlist panel actually renders).
function _setThumbPosterFrame(thumb, url) {
  thumb.muted = true;
  thumb.src = url;
  const onLoaded = () => {
    thumb.removeEventListener('loadeddata', onLoaded);
    const target = Math.min(0.1, (thumb.duration || 0) * 0.1 || 0.1);
    const settle = () => { thumb.removeEventListener('seeked', settle); try { thumb.pause(); } catch (_) {} };
    thumb.addEventListener('seeked', settle);
    try { thumb.currentTime = target; } catch (_) { try { thumb.pause(); } catch (_) {} }
  };
  thumb.addEventListener('loadeddata', onLoaded);
  // Kick a load so loadeddata fires even when the element was previously ended.
  try { thumb.load(); } catch (_) {}
}

// Public Clear (×) entry — asks first when a video is loaded, then clears.
export function clearVideo(layerId = 'video') {
  _confirmVideoChange(
    { title: 'Remove the current video?', sub: 'The video will be taken off the canvas.', confirmLabel: 'Remove' },
    () => _doClearVideo(layerId),
    layerId
  );
}

function _doClearVideo(layerId = 'video') {
  const vid = LAYER_ELS[layerId];
  if (!vid) return;
  // Detach the load-failure listener before touching the source. Bug
  // `vid.src = ''` makes the element re-resolve `.src` to the
  // page's own URL (a DOM quirk — an empty src attribute is still present,
  // so it reflects as the document base URL, not ''), the element then fails
  // to load that as video and fires a real 'error' event, and the stale
  // listener mistook that for a genuine failure and toasted every time.
  if (_videoErrorListener) {
    vid.removeEventListener('error', _videoErrorListener);
    _videoErrorListener = null;
  }
  // Free the blob bytes of every clip being cleared (no-op for remote sources).
  _releaseLayerClips(layerId);
  playlistFor(layerId).setClips([], playlistFor(layerId).getTransition());
  layerStore.setProps(layerId, { src: '', name: '', provider: null, templateId: null, clips: [] });
  renderVideoPlaylist(layerId);
  vid.pause();
  // removeAttribute + load() (rather than src = '') takes the source away
  // entirely instead of setting it to an empty-but-present attribute, so
  // there is nothing for the browser to try (and fail) to fetch.
  vid.removeAttribute('src');
  vid.load();
  vid.style.visibility = 'hidden';
  const currentEl = document.getElementById(_eid('videoCurrent', layerId));
  if (currentEl) currentEl.style.display = 'none';
  const thumb = document.getElementById(_eid('videoPreviewThumb', layerId));
  if (thumb) thumb.removeAttribute('src');
  _clearVideoPlaceholder(layerId);
  _updateVideoControls(layerId);
  _refreshVideoTemplatePicker(layerId);
  scheduleAutosave();
}

// True when `layerId` is the one currently selected in the layers panel. The
// shared controls sit on the canvas but only make sense while editing that
// specific video layer, so we gate on selection as well as on there being one.
function _videoLayerSelected(layerId) {
  return document.querySelector('.layer-item.active')?.dataset.layer === layerId;
}

// Updates BOTH the shared on-canvas transport bar (only when `layerId` is the
// one currently selected — guarded so a background change on an unselected
// video layer, e.g. during restore, can never steal or hide the bar from
// whichever layer the user is actually looking at) and this layer's own panel
// gating (hint / empty state / opacity row), which is safe to update even
// while hidden.
export function _updateVideoControls(layerId = 'video') {
  const vid = LAYER_ELS[layerId];
  const hasVideo = _hasLoadedVideo(layerId);
  const isVisible = vid && vid.style.visibility !== 'hidden';
  if (_videoLayerSelected(layerId)) {
    const ctrl = document.getElementById('videoControls');
    if (ctrl) ctrl.classList.toggle('visible', !!(hasVideo && isVisible));
  }
  // First-use hint only while no video is loaded.
  const hint = document.getElementById(_eid('videoHint', layerId));
  if (hint) hint.style.display = hasVideo ? 'none' : '';
  _syncVideoEmptyState(hasVideo, layerId);
}

// Called whenever the layers-panel selection changes (see the MutationObserver
// in initVideoLayer): resolves which video layer (if any) is now selected and
// syncs the shared transport bar to it, or hides the bar outright when the
// newly-selected layer isn't a video layer at all.
function _refreshSharedVideoControls() {
  const id = _selectedVideoLayerId();
  if (id) { _updateVideoControls(id); return; }
  document.getElementById('videoControls')?.classList.remove('visible');
}

// Empty state + opacity gating for a video panel, matching
// the image panels: with no video loaded we show the shared empty state (video
// icon, message, primary "Upload video") in place of the old dashed box, and
// keep the opacity slider hidden. Once a video is loaded the empty state gives
// way to the compact "upload a different video" re-upload affordance and the
// opacity row appears.
function _syncVideoEmptyState(hasVideo, layerId = 'video') {
  const esMount = document.getElementById(_eid('es-video', layerId));
  const uploadZone = document.getElementById(_eid('videoUploadZone', layerId));
  const opacityRow = document.getElementById('opacity-row-' + layerId);
  if (opacityRow) opacityRow.style.display = hasVideo ? '' : 'none';
  if (uploadZone) uploadZone.style.display = hasVideo ? '' : 'none';
  if (!esMount) return;
  if (hasVideo) {
    esMount.style.display = 'none';
    esMount.textContent = '';
  } else {
    esMount.style.display = '';
    renderEmptyState(esMount, {
      icon: 'video',
      title: 'No video yet',
      tone: 'video',
      actionLabel: 'Upload video',
      onAction: () => document.getElementById(_eid('file-video', layerId))?.click(),
    });
  }
}

// Shared transport bar entry points — always act on whichever video layer is
// currently selected (there is exactly one bar in the DOM).
export function toggleVideoPlay() {
  const id = _selectedVideoLayerId();
  if (!id) return;
  const pl = playlistFor(id);
  if (pl.isEmpty()) return;
  pl.toggle();   // plays the clips in sequence, or pauses on the current frame
  _syncVideoPlayBtn(id);
}

function _syncVideoPlayBtn(layerId) {
  if (!layerId || layerId !== _selectedVideoLayerId()) return;
  const playing = playlistFor(layerId).isPlaying();
  const playIcon  = document.querySelector('#videoBtnPlayPause .icon-play');
  const pauseIcon = document.querySelector('#videoBtnPlayPause .icon-pause');
  if (playIcon)  playIcon.style.display  = playing ? 'none' : '';
  if (pauseIcon) pauseIcon.style.display = playing ? '' : 'none';
}

// The on-canvas mute button toggles the GLOBAL preview mute for the selected
// layer. It sits on top of each clip's own mute flag: a clip is silent if
// either the global preview mute OR that clip's own mute is on.
export function toggleVideoMute() {
  const id = _selectedVideoLayerId();
  if (!id) return;
  const vid = LAYER_ELS[id];
  const pl = playlistFor(id);
  const nowMuted = !pl.isGlobalMuted();
  pl.setGlobalMuted(nowMuted);
  // Unmuting with the level slid all the way down would be silent and confusing;
  // give it an audible level and reflect that on the slider.
  if (!nowMuted && vid && vid.volume === 0) {
    vid.volume = 1;
    const slider = document.getElementById('videoVolume');
    if (slider) slider.value = '100';
  }
  _syncVideoMuteBtn(id);
}

function _syncVideoMuteBtn(layerId) {
  if (!layerId || layerId !== _selectedVideoLayerId()) return;
  const muted = playlistFor(layerId).isGlobalMuted();
  const mutedIcon   = document.querySelector('#videoBtnMute .icon-muted');
  const unmutedIcon = document.querySelector('#videoBtnMute .icon-unmuted');
  if (mutedIcon)   mutedIcon.style.display   = muted ? '' : 'none';
  if (unmutedIcon) unmutedIcon.style.display = muted ? 'none' : '';
}

// Wire the canvas <video>'s own play/pause/ended events for one layer, so the
// shared transport icon stays truthful even when playback state changes for a
// reason other than the button (autoplay policy settling, a clip ending).
// Called once per video layer (built-in at initVideoLayer, added ones at
// initAddedVideoPanel) — safe to call multiple times, each listener just
// re-syncs the (self-gated) shared bar.
function _wireCanvasPlaybackEvents(layerId) {
  const el = LAYER_ELS[layerId];
  if (!el) return;
  ['play', 'pause', 'ended'].forEach(ev => el.addEventListener(ev, () => _syncVideoPlayBtn(layerId)));
}

// ── Playlist panel (clip list + reorder + per-clip mute + transition) ────────
//
// Injected above the source tabs (which act as "add another clip") in each
// video layer's opts panel — the built-in panel's mount is `#videoPlaylist`;
// an added layer's is `#videoPlaylist-<layerId>` (see _eid). The old
// single-video info bar (#videoCurrent[-<id>]) is hidden in favour of this list.

function _fmtTime(s) {
  s = Math.max(0, Math.round(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Lazily build (and return) the playlist container inside a layer's opts panel.
function _ensurePlaylistContainer(layerId) {
  const boxId = _eid('videoPlaylist', layerId);
  let box = document.getElementById(boxId);
  if (box) return box;
  const panel = document.getElementById('opts-' + layerId);
  const tabs = panel?.querySelector('.video-source-tabs');
  if (!panel || !tabs) return null;
  box = document.createElement('div');
  box.id = boxId;
  box.className = 'video-playlist';
  box.style.display = 'none';
  panel.insertBefore(box, tabs);
  // The single-clip info bar is superseded by the list.
  const legacy = document.getElementById(_eid('videoCurrent', layerId));
  if (legacy) legacy.style.display = 'none';
  return box;
}

// Show a still poster frame (seeked to the clip's in-point) in a list thumbnail.
function _clipThumb(clip) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'metadata';
  v.className = 'vc-thumb-video';
  v.src = clip.src;
  const onMeta = () => {
    v.removeEventListener('loadeddata', onMeta);
    const target = clip.in && clip.in > 0 ? clip.in
      : Math.min(0.1, (v.duration || 0) * 0.1 || 0.1);
    const settle = () => { v.removeEventListener('seeked', settle); try { v.pause(); } catch {} };
    v.addEventListener('seeked', settle);
    try { v.currentTime = target; } catch { try { v.pause(); } catch {} }
  };
  v.addEventListener('loadeddata', onMeta);
  try { v.load(); } catch {}
  return v;
}

const _icon = {
  drag:   '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>',
  muted:  '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.63 3.63a.996.996 0 000 1.41L7.29 8.7 7 9H4c-.55 0-1 .45-1 1v4c0 .55.45 1 1 1h3l3.29 3.29c.63.63 1.71.18 1.71-.71v-4.17l4.18 4.18c-.49.37-1.02.68-1.6.91-.36.15-.58.53-.58.92 0 .72.73 1.18 1.39.91.8-.33 1.55-.77 2.22-1.31l1.34 1.34a.996.996 0 101.41-1.41L5.05 3.63c-.39-.39-1.02-.39-1.42 0zM19 12c0 .82-.15 1.61-.41 2.34l1.53 1.53c.56-1.17.88-2.48.88-3.87 0-3.83-2.4-7.11-5.78-8.4-.59-.23-1.22.23-1.22.86v.19c0 .38.25.71.61.85C17.18 6.54 19 9.06 19 12z"/></svg>',
  unmuted:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"/></svg>',
  edit:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12"/></svg>',
};

let _dragFromIdx = -1;

export function renderVideoPlaylist(layerId = 'video') {
  const box = _ensurePlaylistContainer(layerId);
  if (!box) return;
  const pl = playlistFor(layerId);
  const clips = pl.getClips();
  if (!clips.length) { box.style.display = 'none'; box.textContent = ''; return; }
  box.style.display = '';
  box.textContent = '';

  const list = document.createElement('ul');
  list.className = 'video-clip-list';
  clips.forEach((clip, idx) => list.appendChild(_buildClipRow(clip, idx, layerId)));
  box.appendChild(list);

  // Transition selector (only meaningful with 2+ clips).
  if (clips.length >= 2) box.appendChild(_buildTransitionRow(pl, layerId));
  _highlightActiveClip(layerId);
}

function _buildClipRow(clip, idx, layerId) {
  const li = document.createElement('li');
  li.className = 'video-clip';
  li.dataset.id = clip.id;
  li.dataset.idx = String(idx);
  li.draggable = true;

  const handle = document.createElement('span');
  handle.className = 'vc-handle';
  handle.innerHTML = _icon.drag;

  const thumb = document.createElement('div');
  thumb.className = 'vc-thumb';
  thumb.appendChild(_clipThumb(clip));

  const info = document.createElement('div');
  info.className = 'vc-info';
  const nameEl = document.createElement('span');
  nameEl.className = 'vc-name';
  nameEl.textContent = clip.name || 'clip';
  const timeEl = document.createElement('span');
  timeEl.className = 'vc-time';
  const len = clip.out != null ? clip.out - (clip.in || 0) : (clip.duration || 0) - (clip.in || 0);
  const trimmed = (clip.in && clip.in > 0.05) || (clip.out != null && clip.duration && clip.out < clip.duration - 0.05);
  timeEl.textContent = _fmtTime(len) + (trimmed ? ' · trimmed' : '');
  info.append(nameEl, timeEl);

  const muteBtn = document.createElement('button');
  muteBtn.className = 'vc-btn vc-mute' + (clip.muted ? ' active' : '');
  muteBtn.title = clip.muted ? 'Clip muted — click to unmute' : 'Mute this clip';
  muteBtn.innerHTML = clip.muted ? _icon.muted : _icon.unmuted;
  muteBtn.addEventListener('click', () => {
    playlistFor(layerId).updateClip(clip.id, { muted: !clip.muted });
    _afterPlaylistChange(layerId);
  });

  const editBtn = document.createElement('button');
  editBtn.className = 'vc-btn vc-edit';
  editBtn.title = 'Trim or split this clip';
  editBtn.innerHTML = _icon.edit;
  editBtn.addEventListener('click', () => _openClipEditor(clip, layerId));

  const rmBtn = document.createElement('button');
  rmBtn.className = 'vc-btn vc-remove';
  rmBtn.title = 'Remove this clip';
  rmBtn.innerHTML = _icon.remove;
  rmBtn.addEventListener('click', () => {
    openConfirm({
      title: 'Remove this clip?', sub: 'It will be taken out of the playlist.', confirmLabel: 'Remove',
      onConfirm: () => {
        const url = clip.src;
        playlistFor(layerId).removeClip(clip.id);
        if (url) release(url);
        _afterPlaylistChange(layerId);
      },
    });
  });

  li.append(handle, thumb, info, muteBtn, editBtn, rmBtn);
  _wireClipDrag(li, layerId);
  return li;
}

function _wireClipDrag(li, layerId) {
  li.addEventListener('dragstart', e => {
    _dragFromIdx = Number(li.dataset.idx);
    li.classList.add('dragging');
    try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', li.dataset.id); } catch {}
  });
  li.addEventListener('dragend', () => {
    li.classList.remove('dragging');
    document.querySelectorAll('.video-clip.drop-target').forEach(el => el.classList.remove('drop-target'));
  });
  li.addEventListener('dragover', e => {
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch {}
    li.classList.add('drop-target');
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-target'));
  li.addEventListener('drop', e => {
    e.preventDefault();
    li.classList.remove('drop-target');
    const to = Number(li.dataset.idx);
    if (_dragFromIdx > -1 && _dragFromIdx !== to) {
      playlistFor(layerId).moveClip(_dragFromIdx, to);
      _afterPlaylistChange(layerId);
    }
    _dragFromIdx = -1;
  });
}

function _buildTransitionRow(pl, layerId) {
  const t = pl.getTransition();
  const wrap = document.createElement('div');
  wrap.className = 'video-transition-row';

  const label = document.createElement('div');
  label.className = 'section-label';
  label.textContent = 'Transition between clips';
  label.style.cssText = 'border-top:none;padding-top:0;margin-bottom:6px';

  const sel = document.createElement('select');
  sel.className = 'video-transition-select';
  sel.id = _eid('videoTransitionType', layerId);
  for (const opt of TRANSITION_TYPES) {
    const o = document.createElement('option');
    o.value = opt.id; o.textContent = opt.label;
    if (opt.id === t.type) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener('change', () => {
    playlistFor(layerId).setTransition(sel.value, pl.getTransition().duration);
    _afterPlaylistChange(layerId);
  });

  wrap.append(label, sel);

  if (t.type !== 'none') {
    const durRow = document.createElement('div');
    durRow.className = 'video-transition-duration';
    const durLbl = document.createElement('span');
    durLbl.textContent = 'Length';
    const range = document.createElement('input');
    range.type = 'range'; range.min = '0.2'; range.max = '2'; range.step = '0.1';
    range.value = String(t.duration);
    const val = document.createElement('span');
    val.className = 'vtd-val';
    val.textContent = t.duration.toFixed(1) + 's';
    range.addEventListener('input', () => {
      val.textContent = Number(range.value).toFixed(1) + 's';
      playlistFor(layerId).setTransition(pl.getTransition().type, Number(range.value));
      scheduleAutosave();
    });
    range.addEventListener('change', () => _afterPlaylistChange(layerId));
    durRow.append(durLbl, range, val);
    wrap.appendChild(durRow);
  }
  return wrap;
}

function _openClipEditor(clip, layerId) {
  const wasPlaying = playlistFor(layerId).isPlaying();
  if (wasPlaying) playlistFor(layerId).pause();
  openClipEditor(clip, {
    onTrim: ({ in: inT, out: outT }) => {
      playlistFor(layerId).updateClip(clip.id, { in: inT, out: outT });
      _afterPlaylistChange(layerId);
    },
    onSplit: (atTime) => {
      playlistFor(layerId).splitClip(clip.id, atTime);
      _afterPlaylistChange(layerId);
    },
  });
}

// Toggle the .active highlight on the clip row that is currently playing.
function _highlightActiveClip(layerId) {
  const idx = playlistFor(layerId).activeIndex();
  document.querySelectorAll('#' + _eid('videoPlaylist', layerId) + ' .video-clip').forEach(li => {
    li.classList.toggle('playing', Number(li.dataset.idx) === idx);
  });
}

// Task 3: Pexels/Pixabay keys are now set exclusively via Settings — the tabs
// just reflect whether a key is present and point there when it isn't.
function _updateKeyNotice(service, layerId) {
  const notice = document.getElementById(_eid(service + 'KeyNotice', layerId));
  if (notice) notice.style.display = settings.hasKey(service) ? 'none' : '';
}

function _updateAllKeyNotices(layerId = 'video') {
  ['pexels', 'pixabay'].forEach(s => _updateKeyNotice(s, layerId));
}

export function openVideoProviderSettings(service) { openSettings(service); }

// ── Stock-video provider adapters ──
// One search pipeline (searchProvider) drives every provider, for any video
// layer. Adding a third stock provider is now just another entry here: an
// endpoint builder, an auth style, and a response→results mapper. Each mapper
// returns the common shape { image, video_files:[{link,quality}], duration }
// that _renderVideoResults consumes.
const VIDEO_PROVIDERS = {
  pexels: {
    inputIds(layerId) {
      return { search: _eid('pexelsSearch', layerId), status: _eid('pexelsStatus', layerId), results: _eid('pexelsResults', layerId) };
    },
    request(key, q) {
      return fetch(`${API.pexels.videoSearchUrl}?query=${encodeURIComponent(q)}&per_page=${API.perPage}`,
        { headers: { Authorization: key } });
    },
    map(data) { return data.videos || []; },
  },
  pixabay: {
    inputIds(layerId) {
      return { search: _eid('pixabaySearch', layerId), status: _eid('pixabayStatus', layerId), results: _eid('pixabayResults', layerId) };
    },
    request(key, q) {
      return fetch(`${API.pixabay.videoSearchUrl}?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&per_page=${API.perPage}`);
    },
    map(data) {
      return (data.hits || []).map(h => ({
        image:       h.videos?.medium?.thumbnail || h.videos?.small?.thumbnail || '',
        video_files: [{ link: h.videos?.large?.url || h.videos?.medium?.url || '', quality: 'hd' }],
        duration:    h.duration,
      }));
    },
  },
};

// Single provider-parameterised search, for one video layer's panel.
// `provider` is a key of VIDEO_PROVIDERS.
export async function searchProvider(provider, layerId = 'video') {
  const cfg = VIDEO_PROVIDERS[provider];
  if (!cfg) return;
  const ids = cfg.inputIds(layerId);
  const key     = settings.getKey(provider);
  const q       = document.getElementById(ids.search)?.value.trim();
  const status  = document.getElementById(ids.status);
  const results = document.getElementById(ids.results);
  if (!key) { openVideoProviderSettings(provider); return; }
  if (!q)   { if (status) status.textContent = 'Enter a search term'; return; }
  if (status) { status.textContent = 'Searching…'; status.style.display = ''; }
  results.querySelectorAll('.video-result-thumb').forEach(el => el.remove());
  try {
    const res = await cfg.request(key, q);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (status) status.textContent = '';
    _renderVideoResults(results, cfg.map(data), provider, layerId);
  } catch (err) {
    if (status) status.textContent = `Error: ${err.message}`;
  }
}

// Thin wrappers kept because the inline onclick/onkeydown handlers reference
// these names directly. They just point the single pipeline at a provider,
// for whichever video layer's panel called them.
export function searchPexels(layerId = 'video')  { return searchProvider('pexels', layerId); }
export function searchPixabay(layerId = 'video') { return searchProvider('pixabay', layerId); }

function _renderVideoResults(container, videos, source, layerId = 'video') {
  if (!container) return;
  if (!videos.length) {
    const s = container.querySelector('.video-status');
    if (s) s.textContent = 'No results found';
    return;
  }
  const statusEl = container.querySelector('.video-status');
  if (statusEl) statusEl.style.display = 'none';
  videos.forEach((v, i) => {
    const files   = v.video_files || [];
    const hd      = files.find(f => f.quality === 'hd') || files.find(f => f.quality === 'sd') || files[0];
    const fileUrl = hd?.link || '';
    if (!fileUrl) return;
    const thumb    = v.image || '';
    const duration = v.duration || 0;
    const durStr   = duration ? `${Math.floor(duration/60)}:${String(duration%60).padStart(2,'0')}` : '';
    const el = document.createElement('div');
    el.className = 'video-result-thumb';
    el.innerHTML = `<img src="${thumb}" alt="" loading="lazy">${durStr ? `<span class="vr-duration">${durStr}</span>` : ''}`;
    el.onclick = () => {
      // Picking a stock clip ADDS it to the playlist (no destructive replace).
      container.querySelectorAll('.video-result-thumb').forEach(t => t.classList.remove('active'));
      el.classList.add('active');
      addVideoClip(fileUrl, `${source}-${i+1}`, source, null, layerId);
    };
    container.appendChild(el);
  });
}

// ── Video template picker (js/template-picker.js) ───────────────────────────
// Every video layer — built-in or runtime-added — gets its own "Choose from
// template" dropdown + the shared header bookmark, mounted at `#tmplpicker-
// <layerId>` (same convention colour/image/effect/text layers already use).
function _refreshVideoTemplatePicker(layerId = 'video') {
  const mount = document.getElementById('tmplpicker-' + layerId);
  if (mount) mountTemplatePicker(mount, 'video', _videoTemplateAdapter(layerId));
}

function _videoTemplateAdapter(layerId) {
  return {
    getCurrent() {
      const l = layerStore.get(layerId);
      return {
        templateId: l?.props.templateId || null,
        hasContent: !!l?.props.src,
      };
    },
    getSaveData() {
      const p = layerStore.get(layerId)?.props || {};
      if (!p.src) return null;
      return { entry: { src: p.src, provider: p.provider || null, mediaId: p.mediaId || null, name: p.name } };
    },
    applyChosen(entry) {
      if (entry.mediaId) {
        // Uploaded clip: bytes live in IndexedDB, resolve a fresh blob URL.
        getMedia(entry.mediaId).then(blob => {
          if (!blob) { window.toast?.("That template's video couldn't be found.", 'error'); return; }
          setVideoSrc(createBlobURL(blob), entry.name || entry.sourceName || '', null, entry.mediaId, entry.id, layerId);
        }).catch(() => window.toast?.("That template's video couldn't be found.", 'error'));
        return true; // async — the picker's success toast still fires immediately, matching the image adapter's fire-and-forget style
      }
      if (entry.src) {
        setVideoSrc(entry.src, entry.name || entry.sourceName || '', entry.provider || null, null, entry.id, layerId);
        return true;
      }
      window.toast?.("That template's video couldn't be found.", 'error');
      return false;
    },
    onSaved(entry) {
      layerStore.setProps(layerId, { templateId: entry.id });
      scheduleAutosave();
      _refreshVideoTemplatePicker(layerId);
    },
    onDeleted(id) {
      const l = layerStore.get(layerId);
      if (l?.props.templateId === id) layerStore.setProps(layerId, { templateId: null });
    },
    nameFor() {
      const l = layerStore.get(layerId);
      return l?.props.name || '';
    },
  };
}

// ── Runtime-added video layer: panel markup + one-time wiring ───────────────
// index.html is left alone (the built-in layer's markup stays
// exactly as it is) — this builds the equivalent panel for a "+ Add layer →
// Video" layer, id-suffixed via _eid so N video layers can each carry their
// own independent panel + on-canvas state. Mirrors index.html's #opts-video
// block line for line (see SCHEMA.md's per-layer-type template-picker note).
export function buildVideoPanelHtml(id) {
  const e = base => _eid(base, id);
  return `
    <!-- Choose from template dropdown (js/template-picker.js). -->
    <div class="template-picker-mount" id="tmplpicker-${id}"></div>
    <!-- Opacity (matches the Background/Overlay/Header/Footer panels). -->
    <div class="opacity-row" id="opacity-row-${id}">
      <div class="field-row">
        <label for="opacity-input-${id}">Opacity</label>
        <span class="opacity-val" id="opacity-val-${id}">100%</span>
      </div>
      <input type="range" id="opacity-input-${id}" min="0" max="100" value="100"
             oninput="setLayerOpacity('${id}', this.value)"
             style="width:100%; accent-color: rgba(14,165,233,0.9); margin: 4px 0 12px;">
    </div>
    <!-- First-use hint: shown while no video is loaded. -->
    <div class="panel-hint" id="${e('videoHint')}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25h-9A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z"/></svg>
      <span>${VIDEO_HINT_TEXT}</span>
    </div>
    <!-- Source tabs -->
    <div class="video-source-tabs">
      <button class="video-tab-btn active" id="${e('vTab-upload')}"  onclick="setVideoTab('upload','${id}')">Upload</button>
      <button class="video-tab-btn"        id="${e('vTab-pexels')}"  onclick="setVideoTab('pexels','${id}')">Pexels</button>
      <button class="video-tab-btn"        id="${e('vTab-pixabay')}" onclick="setVideoTab('pixabay','${id}')">Pixabay</button>
    </div>

    <!-- Current video info bar (superseded by the playlist once a clip exists). -->
    <div class="video-current-info" id="${e('videoCurrent')}" style="display:none">
      <div class="video-current-preview">
        <video id="${e('videoPreviewThumb')}" muted loop autoplay playsinline></video>
      </div>
      <span class="video-current-name" id="${e('videoCurrentName')}"></span>
      <button class="video-clear-btn" onclick="clearVideo('${id}')" title="Remove video" aria-label="Remove video">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12"/></svg>
      </button>
    </div>

    <!-- Re-upload placeholder: shown when a restored video's bytes are gone -->
    <div class="video-reupload-notice" id="${e('videoReupload')}" style="display:none">
      <span id="${e('videoReuploadName')}">Your video couldn't be restored</span>
      <button class="video-reupload-btn" onclick="document.getElementById('${e('file-video')}').click()">Re-upload</button>
    </div>

    <!-- Upload tab -->
    <div class="video-tab-panel active" id="${e('vPanel-upload')}">
      <div class="es-mount" id="${e('es-video')}"></div>
      <div class="video-upload-zone" id="${e('videoUploadZone')}" style="display:none" onclick="document.getElementById('${e('file-video')}').click()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"/>
        </svg>
        <span class="vuz-title">Upload a different video</span>
        <span class="vuz-sub">${VIDEO_UPLOAD_SUB_TEXT}</span>
      </div>
      <input type="file" id="${e('file-video')}" accept="video/*" style="display:none" onchange="handleVideoUpload(this,'${id}')">
    </div>

    <!-- Pexels tab -->
    <div class="video-tab-panel" id="${e('vPanel-pexels')}">
      <div class="settings-pointer-notice" id="${e('pexelsKeyNotice')}" style="display:none">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z"/></svg>
        <span>Pexels needs a free API key — add it in Settings</span>
        <button onclick="openVideoProviderSettings('pexels')">Open Settings</button>
      </div>
      <div class="video-search-row">
        <input id="${e('pexelsSearch')}" type="text" placeholder="Search free videos…" onkeydown="if(event.key==='Enter')searchPexels('${id}')">
        <button class="video-search-btn" onclick="searchPexels('${id}')">Search</button>
      </div>
      <div class="video-results" id="${e('pexelsResults')}">
        <div class="video-status" id="${e('pexelsStatus')}"></div>
      </div>
    </div>

    <!-- Pixabay tab -->
    <div class="video-tab-panel" id="${e('vPanel-pixabay')}">
      <div class="settings-pointer-notice" id="${e('pixabayKeyNotice')}" style="display:none">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z"/></svg>
        <span>Pixabay needs a free API key — add it in Settings</span>
        <button onclick="openVideoProviderSettings('pixabay')">Open Settings</button>
      </div>
      <div class="video-search-row">
        <input id="${e('pixabaySearch')}" type="text" placeholder="Search free videos…" onkeydown="if(event.key==='Enter')searchPixabay('${id}')">
        <button class="video-search-btn" onclick="searchPixabay('${id}')">Search</button>
      </div>
      <div class="video-results" id="${e('pixabayResults')}">
        <div class="video-status" id="${e('pixabayStatus')}"></div>
      </div>
    </div>`;
}

// One-time wiring for a freshly-created added video layer's panel — called
// once by js/layers-panel.js's addLayer() right after buildVideoPanelHtml()'s
// markup is inserted into the DOM. Mirrors what initVideoLayer() does for the
// built-in layer below.
export function initAddedVideoPanel(id) {
  _updateAllKeyNotices(id);
  _refreshVideoTemplatePicker(id);
  _wireCanvasPlaybackEvents(id);
  playlistFor(id).onChange(() => { _syncVideoPlayBtn(id); _highlightActiveClip(id); });
  renderVideoPlaylist(id);
  _updateVideoControls(id);
}

// Self-executing setup on load (built-in 'video' layer).
export function initVideoLayer() {
  _applyAlphaHintText();
  _updateAllKeyNotices('video');
  // Keep every mounted video panel's key notices in sync if a key is set/
  // cleared from Settings while that panel is open — not just the built-in
  // layer's, since any number of added video layers may have their own
  // Pexels/Pixabay tabs mounted too.
  settings.onChange(service => {
    if (service !== 'pexels' && service !== 'pixabay') return;
    layerStore.all().filter(l => l.type === 'video').forEach(l => _updateKeyNotice(service, l.id));
  });
  _refreshVideoTemplatePicker('video');
  // The on-canvas controls are gated on a video layer being selected, but the
  // layers panel owns selection (selectLayer in layers-panel.js) toggles the
  // `.active` class and does not know about the video controls. Rather than reach
  // across modules, we watch the layers list for `.active` changing and
  // re-evaluate control visibility for whichever video layer (if any) is now
  // selected. A MutationObserver reacts the instant the class swaps —
  // deterministic, unlike a click+rAF which can miss in a tab that isn't painting.
  const layerList = document.getElementById('layerList');
  if (layerList) {
    new MutationObserver(_refreshSharedVideoControls).observe(layerList, {
      subtree: true, attributes: true, attributeFilter: ['class'],
    });
  }
  // Volume slider: drives the SELECTED video layer's canvas video volume live.
  // Unmuting is a separate deliberate action (the mute button); moving volume
  // while muted just sets the level the audio will use once unmuted.
  document.getElementById('videoVolume')?.addEventListener('input', e => {
    const id = _selectedVideoLayerId();
    const vid = id ? LAYER_ELS[id] : null;
    if (vid) vid.volume = Math.max(0, Math.min(1, Number(e.target.value) / 100));
  });
  _wireCanvasPlaybackEvents('video');
  // Keep the play button + active-clip highlight glued to the playlist's live
  // state (advancing between clips, transitions, autoplay pauses) without
  // rebuilding the whole list (which would reload every thumbnail).
  playlistFor('video').onChange(() => { _syncVideoPlayBtn('video'); _highlightActiveClip('video'); });
  // Paint the initial empty state + opacity gating for the default (video-less)
  // composition. Runs after restore too, so a restored video shows the loaded
  // state instead of the empty one.
  renderVideoPlaylist('video');
  _updateVideoControls('video');
}

// Exposed (mirrors static-image-layer.js's window.mountImageTemplatePicker and
// colour-layer.js's window.mountColourTemplatePicker) so persistence.js can
// force a fresh render of a video layer's template picker after restore
// re-stamps props.templateId back onto the store.
window.mountVideoTemplatePicker = _refreshVideoTemplatePicker;
