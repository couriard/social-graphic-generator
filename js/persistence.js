// Project persistence — the one serialisation format shared by autosave
// (localStorage + IndexedDB media) and file save/open (JSON export/import).
//
// FORMAT (version 1)
// ------------------
//   {
//     version: 1,
//     app:     'social-graphic-generator',
//     title:   string,                     // top-bar project title
//     canvas:  { platformId, platformName, typeName, width, height },
//     layers:  [ …LAYER_STORE snapshot… ], // full layer objects incl. props
//   }
//
// The layer store (js/state.js) is the single source of truth for the
// composition, so serialising is just a structural snapshot of it plus a little
// project metadata. Binary media is NOT inlined here: uploaded images/videos are
// referenced by a `mediaId` inside their layer props and their bytes live in
// IndexedDB (autosave) — file export inlines small images as base64 and stock
// videos by URL (see toFileJSON below).
//
// Restore drives the existing per-layer setters rather than rebuilding DOM from
// scratch, so it stays in step with how each layer normally renders itself.

import { CANVAS, CANVAS_SELECTION, setCanvasSize } from './config/canvas.js';
import { PLATFORMS } from './config/platforms.js';
import { STORAGE_KEYS } from './config/storage-keys.js';
import { LAYER_STORE, layerStore, LAYER_ELS, ALL_LAYERS, onStructuralChange } from './state.js';
import { urlForMedia, deleteMediaExcept } from './media-store.js';
import { isFontAvailable } from './local-fonts.js';

// A layer add / delete / reorder is a structural change some call sites don't
// themselves schedule a save for (the layer-delete path predates autosave), so
// the store announces them and we schedule a save here. scheduleAutosave already
// no-ops during restore, so this is safe to wire unconditionally.
onStructuralChange(() => scheduleAutosave());

export const FORMAT_VERSION = 1;

// ─────────────────────────────────────────────────────────────────────────────
//  SERIALISE
// ─────────────────────────────────────────────────────────────────────────────

function _title() {
  return document.getElementById('topBarTitle')?.textContent.trim() || 'Untitled';
}

// Build the common composition object from live state. `deep` clones props so a
// caller can safely mutate (e.g. strip blob URLs) without touching the store.
export function serialise() {
  return {
    version: FORMAT_VERSION,
    app:     'social-graphic-generator',
    title:   _title(),
    canvas: {
      platformId:   CANVAS_SELECTION.platformId,
      platformName: CANVAS_SELECTION.platformName,
      typeName:     CANVAS_SELECTION.typeName,
      width:        CANVAS.width,
      height:       CANVAS.height,
    },
    layers: JSON.parse(JSON.stringify(LAYER_STORE)),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  AUTOSAVE (localStorage, debounced)
// ─────────────────────────────────────────────────────────────────────────────

let _debounceTimer = null;
let _restoring = false;        // suppress autosave writes while restoring
let _armed = false;            // suppress autosave until init + restore finish
let _warned = false;           // only surface one persistence warning at a time
let _onCommit = null;          // optional post-write hook (history capture)
// "Unsaved work since the last save/open" — set on every real autosave commit,
// cleared by the project-library checkpoints (saveCurrentProjectToLibrary /
// openLibraryProject, near the bottom of this file) and by clearAutosave().
// js/project-library.js reads isDirty() before swapping the canvas for a
// library item, to show the lose-your-work confirm.
let _dirty = false;

// Register a callback fired after each debounced autosave write, at the same
// moments history should snapshot. Kept as a registration (not an import) so
// persistence.js has no dependency back on history.js — avoids a cycle.
export function onCommit(fn) { _onCommit = fn; }

// True while a snapshot is being applied (undo/redo/restore). History registers
// this so persistence can also suppress its own writes during a programmatic
// restore, and expose the flag to callers.
export function isRestoring() { return _restoring; }

// Called from every meaningful mutation. Debounced ~1s so a burst of edits
// (dragging a slider, typing) writes once. No-op during restore or before the
// app has finished its own init (so the seeded default doesn't self-save and
// then falsely offer to "restore" an unedited session on the next load).
export function scheduleAutosave() {
  if (_restoring || !_armed) return;
  clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(_writeAutosave, 1000);
}

function _writeAutosave() {
  try {
    localStorage.setItem(STORAGE_KEYS.autosave, JSON.stringify(serialise()));
    _clearPersistenceWarning();
  } catch (e) {
    // Quota or serialisation failure — degrade gracefully with a visible notice
    // instead of crashing the editor.
    notePersistenceWarning();
  }
  // A real edit just committed — the session now has unsaved work relative to
  // whatever library entry (if any) it's linked to.
  _dirty = true;
  // Fire the commit hook (history capture) at the same debounced moment, so
  // undo entries line up exactly with meaningful saved changes.
  if (_onCommit) { try { _onCommit(); } catch (e) { console.error('[persistence] onCommit', e); } }
}

// True if there's been a real edit (autosave commit) since the last time this
// session was saved to or opened from the project library.
export function isDirty() { return _dirty; }

// Persist the current state immediately, WITHOUT firing the history commit hook.
// Used by undo/redo so the restored state becomes the new autosave without being
// re-captured as a fresh history entry.
export function persistNow() {
  try {
    localStorage.setItem(STORAGE_KEYS.autosave, JSON.stringify(serialise()));
    _clearPersistenceWarning();
  } catch { notePersistenceWarning(); }
}

export function hasAutosave() {
  return !!localStorage.getItem(STORAGE_KEYS.autosave);
}

export function readAutosave() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.autosave) || 'null'); }
  catch { return null; }
}

// Deliberate wipe — "New project" / start-fresh clears the composition JSON
// and sweeps any media that was ONLY held by the discarded session. It no
// longer blindly wipes every stored blob: that used to also
// delete images/videos a project saved in the library still pointed at,
// silently losing them the next time that saved project was reopened.
// keepLiveSession is false here on purpose — this session is being thrown
// away, so its own not-saved-elsewhere media should go too; anything a saved
// library project (or the previous session, if it was ever saved) still
// references is protected inside sweepOrphanedMedia().
export async function clearAutosave() {
  localStorage.removeItem(STORAGE_KEYS.autosave);
  await sweepOrphanedMedia(/* keepLiveSession */ false);
  // This session is no longer continuing whatever library entry it was linked
  // to (if any) — without this, hitting Save after "New project" would silently
  // overwrite that old saved project instead of starting a fresh one.
  _setCurrentProjectId(null);
  _dirty = false;
}

// ─────────────────────────────────────────────────────────────────────────────
//  VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

// Returns { ok, reason } — used before applying any imported/restored project.
export function validateProject(data) {
  if (!data || typeof data !== 'object') return { ok: false, reason: 'Not a valid project file.' };
  if (data.app !== 'social-graphic-generator') return { ok: false, reason: 'This is not a Social Graphic Generator project.' };
  if (data.version !== FORMAT_VERSION) return { ok: false, reason: `Unsupported project version (${data.version}).` };
  if (!Array.isArray(data.layers)) return { ok: false, reason: 'Project has no layers.' };
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
//  RESTORE / APPLY
// ─────────────────────────────────────────────────────────────────────────────

// Apply a validated project object onto the live editor. `mediaSource` decides
// how uploaded media is re-attached:
//   'idb'  — pull blobs from IndexedDB by mediaId (autosave restore)
//   'file' — media is inline in the layer props (dataUrl) or a remote URL
// Anything that can't be restored leaves a re-upload placeholder, never drops
// the layer. Returns { droppedCount } — the number of saved layers that could
// not be reconstructed at all (added non-text layers; see the loop below) so
// the caller can surface that loss instead of restoring silently.
export async function applyProject(data, mediaSource = 'idb') {
  _restoring = true;
  let droppedCount = 0;
  try {
    // Title
    const titleEl = document.getElementById('topBarTitle');
    if (titleEl && data.title) titleEl.textContent = data.title;

    // Canvas platform/format
    _restoreCanvas(data.canvas);

    // Remove any seeded layer that the saved project doesn't contain — otherwise
    // a layer the user deleted before saving/reloading would reappear (the markup
    // seeds all default layers, so restore must prune the ones not in the file).
    const savedIds = new Set((data.layers || []).map(l => l.id));
    for (const live of [...layerStore.all()]) {
      if (!savedIds.has(live.id)) _removeSeededLayer(live.id);
    }

    // Layers — apply saved props onto the seeded default layers.
    for (const saved of (data.layers || [])) {
      let live = layerStore.get(saved.id);
      // A layer added at runtime via "+ Add layer" isn't in the seeded markup, so
      // on restore its live entry is missing — rebuild it from the saved snapshot
      // (canvas element, layer-list row, options panel) before patching props.
      // Anything with no reconstruction path is counted as dropped (the fallback
      // warning below), never silently ignored.
      if (!live) live = _rebuildAddedLayer(saved);
      if (!live) { droppedCount++; continue; }
      // One layer failing to restore must not abort every layer after it —
      // count it as dropped (surfacing the existing "couldn't be fully
      // restored" notice) and carry on. Found in the round-7 audit: opening a
      // library project from a blank-canvas session crashed on the bespoke
      // cards layer and silently lost the remaining five layers.
      try { await _restoreLayer(live, saved, mediaSource); }
      catch (e) { console.error('[persistence] layer restore failed:', saved.id, e); droppedCount++; }
    }
    // Reflect the saved top-to-bottom order (reconstructed layers were appended
    // at the top/bottom of the list; this places them where they belong).
    if (Array.isArray(data.layers) && data.layers.length) {
      const order = data.layers.map(l => l.id).filter(id => layerStore.has(id));
      layerStore.reorder(order);
      const list = document.getElementById('layerList');
      if (list) {
        order.forEach(id => {
          const li = list.querySelector(`.layer-item[data-layer="${id}"]`);
          if (li) list.appendChild(li);
        });
        [...list.querySelectorAll('.layer-item')].forEach((item, i, arr) => {
          const el = LAYER_ELS[item.dataset.layer];
          if (el) el.style.zIndex = arr.length - i;
        });
      }
    }

    // Re-fit and refresh chrome that reads the store.
    window.zoomFit?.();
    window.updateCanvasEmptyState?.();
    // Every layer (including any colour layer a text layer's contrast warning
    // reads) has now finished restoring — re-check text-layer contrast warnings
    // here rather than only at each text layer's own restore point, which can
    // run before the Background layer it compares against.
    window.recheckAllTextContrast?.();
  } finally {
    _restoring = false;
  }
  return { droppedCount };
}

// Reconstruct a runtime-added layer (Image / Colour / Video / HTML / Text) whose
// live entry is absent on restore — the app seeds only the default layers, so an
// added layer must be rebuilt before its saved props can be applied. Text owns a
// dedicated builder (no binary media); the other four share the generic addLayer
// factory (js/layers-panel.js), rebuilt with the saved id + name and NO selection
// or rename side effects so restore stays quiet. Returns the live layer, or null
// when the type has no reconstruction path (kept as the dropped-layer fallback).
// _restoreLayer patches the saved props afterwards, exactly as for a seeded layer.
function _rebuildAddedLayer(saved) {
  if (!saved) return null;
  if (layerStore.has(saved.id)) return layerStore.get(saved.id);
  if (saved.type === 'text') {
    return window.rebuildTextLayerFromSaved?.(saved) ? layerStore.get(saved.id) : null;
  }
  if (saved.type === 'effect') {
    return window.rebuildEffectLayerFromSaved?.(saved) ? layerStore.get(saved.id) : null;
  }
  if (saved.type === 'sticker') {
    return window.rebuildStickerLayerFromSaved?.(saved) ? layerStore.get(saved.id) : null;
  }
  if (saved.type === 'audio') {
    return window.rebuildAudioLayerFromSaved?.(saved) ? layerStore.get(saved.id) : null;
  }
  if ((saved.type === 'colour' || saved.type === 'static' || saved.type === 'video' || saved.type === 'html')
      && typeof window.addLayer === 'function') {
    window.addLayer(saved.type, { id: saved.id, name: saved.name, rename: false, select: false });
    return layerStore.get(saved.id);
  }
  return null;
}

// Remove a seeded/live layer that the restored project doesn't include. Mirrors
// the essential bookkeeping of the layer-delete path (store + ALL_LAYERS + DOM)
// without importing that out-of-scope module. Runs during restore only.
function _removeSeededLayer(id) {
  const li     = document.querySelector(`.layer-item[data-layer="${id}"]`);
  const canvas = LAYER_ELS[id];
  const opts   = document.getElementById('opts-' + id);
  if (canvas) { canvas.style.display = 'none'; LAYER_ELS[id] = null; }
  if (opts)   opts.style.display = 'none';
  if (li)     li.remove();
  const ai = ALL_LAYERS.indexOf(id);
  if (ai > -1) ALL_LAYERS.splice(ai, 1);
  layerStore.remove(id);
}

function _restoreCanvas(canvas) {
  if (!canvas) return;
  const plat = PLATFORMS.find(p => p.id === canvas.platformId);
  const typeIdx = plat ? plat.types.findIndex(t => t.w === canvas.width && t.h === canvas.height) : -1;
  // Prefer the exact platform/type; fall back to raw dimensions if the format
  // list changed since the project was saved.
  if (plat && typeIdx > -1) {
    setCanvasSize(canvas.width, canvas.height, {
      platformId: plat.id, platformName: plat.name, typeName: plat.types[typeIdx].name,
    });
  } else if (canvas.width && canvas.height) {
    setCanvasSize(canvas.width, canvas.height, {
      platformId: canvas.platformId, platformName: canvas.platformName, typeName: canvas.typeName,
    });
  }
  window.syncPlatformSelector?.(canvas.platformId, canvas.width, canvas.height);
}

async function _restoreLayer(live, saved, mediaSource) {
  // Common per-layer fields.
  if (saved.name != null) {
    layerStore.setName(live.id, saved.name);
    const nameEl = document.querySelector(`.layer-item[data-layer="${live.id}"] .layer-name`);
    if (nameEl) nameEl.textContent = saved.name;
  }
  if (saved.visible != null) _applyVisibility(live.id, saved.visible);
  if (saved.opacity != null) _applyOpacity(live.id, saved.opacity);

  const p = saved.props || {};
  switch (saved.type) {
    case 'colour': _restoreColour(live.id, p); break;
    case 'static': await _restoreStatic(live.id, p, mediaSource); break;
    case 'video':  await _restoreVideo(live.id, p, mediaSource); break;
    case 'html':   _restoreHtml(live.id, p); break;
    case 'text':   window.restoreTextLayer?.(live.id, p); _checkLocalFontFallback(live.id, p); break;
    case 'effect': window.restoreEffectLayer?.(live.id, p); break;
    case 'sticker': window.restoreStickerLayer?.(live.id, p); break;
    case 'audio':  window.restoreAudioLayer?.(live.id, p); break;
  }
}

// Local-font portability guard: a text layer's fontFamily
// sourced from THIS machine's installed fonts (fontSource:'local') only
// renders correctly where that font is actually installed. On restore —
// which may be a different machine, or the same one after the font was
// removed — re-verify it's still present; if not, fall back to the brand's
// primary font and say so once. The layer keeps working either way (export
// always rasterises whatever legitimately renders), this only prevents a
// silent, invisible font swap.
function _checkLocalFontFallback(id, p) {
  if (p.fontSource !== 'local' || !p.fontFamily) return;
  const family = String(p.fontFamily).replace(/['"]/g, '').split(',')[0].trim();
  if (!family || isFontAvailable(family)) return;
  const fallbackProps = { fontFamily: null, fontRole: 'primary', fontSource: null };
  layerStore.setProps(id, fallbackProps);
  window.restoreTextLayer?.(id, fallbackProps);
  window.toast?.(`Font "${family}" isn't on this machine — using the brand font instead.`, 'info');
}

function _applyVisibility(id, visible) {
  layerStore.setVisible(id, visible);
  const el = LAYER_ELS[id];
  if (el) el.style.visibility = visible ? '' : 'hidden';
  const btn = document.querySelector(`.layer-item[data-layer="${id}"] .layer-vis`);
  if (btn) {
    btn.classList.toggle('hidden', !visible);
    const on = btn.querySelector('.eye-on'), off = btn.querySelector('.eye-off');
    if (on)  on.style.display  = visible ? '' : 'none';
    if (off) off.style.display = visible ? 'none' : '';
  }
}

function _applyOpacity(id, pct) {
  layerStore.setOpacity(id, pct);
  const el = LAYER_ELS[id];
  if (el) el.style.opacity = pct / 100;
  const slider = document.getElementById('opacity-' + id);
  const label  = document.getElementById('opacity-val-' + id);
  if (slider) slider.value = pct;
  if (label)  label.textContent = pct + '%';
}

function _restoreColour(id, p) {
  // Write the saved values into the colour panel inputs, then let the existing
  // applyLayerBgColour() render + re-persist from those inputs.
  const setVal = (elId, v) => { const el = document.getElementById(elId); if (el != null && v != null) el.value = v; };
  setVal('solid-color-' + id, p.solid);
  setVal('solid-hex-'   + id, (p.solid || '').toUpperCase());
  setVal('grad-color1-' + id, p.gradFrom);
  setVal('grad-hex1-'   + id, (p.gradFrom || '').toUpperCase());
  setVal('grad-color2-' + id, p.gradTo);
  setVal('grad-hex2-'   + id, (p.gradTo || '').toUpperCase());
  setVal('grad-angle-'  + id, p.angle);
  // Mesh: stamp the saved colour points onto the store
  // BEFORE setGradientStyle('mesh') runs below, so it finds them already
  // present instead of generating fresh palette defaults.
  if (Array.isArray(p.meshPoints) && p.meshPoints.length) {
    layerStore.setProps(id, { meshPoints: p.meshPoints.map(pt => ({ ...pt })) });
  }
  if (p.gradStyle) window.setGradientStyle?.(id, p.gradStyle);
  window.setLayerBgType?.(id, p.fill || 'solid');
  // Motion: stamp the saved motion state onto the store so
  // the applyLayerBgColour() call below (which syncs the motion canvas to
  // whatever is in the store) resumes animating if it was on when saved.
  if (p.motion) layerStore.setProps(id, { motion: { ...p.motion } });
  window.applyLayerBgColour?.(id);
  window.renderMeshPointsUI?.(id);
  window.refreshMotionUI?.(id);
  // applyLayerBgColour() treats this replay as a user edit and explicitly nulls
  // props.templateId — re-stamp the saved origin link back onto the store so a
  // template-derived layer still shows its active tile / hidden "Save as
  // template" after reload (Gate 3 finding: templateId survives serialisation
  // but was dropped on restore-replay), then force the picker to re-render
  // against the corrected value (its own refresh already ran once, inside
  // applyLayerBgColour, against the stale nulled value).
  layerStore.setProps(id, { templateId: p.templateId ?? null });
  window.mountColourTemplatePicker?.(id);
}

async function _restoreStatic(id, p, mediaSource) {
  const picker = document.getElementById('picker-' + id);
  if (!picker) return;
  // Clear the seeded default options and rebuild from the saved list, resolving
  // each option's live URL (bundled asset, remote URL, IndexedDB blob, or a
  // placeholder when the bytes are gone).
  picker.querySelectorAll('.variant-thumb').forEach(el => el.remove());
  const options = p.options || [];
  let activeItem = null;
  for (const opt of options) {
    const { url, missing } = await _resolveMediaUrl(opt, mediaSource);
    window._appendOptionItem?.(id, url || '', opt.label || '', false, opt.mediaId || null);
    const item = picker.lastElementChild;
    if (missing && item) _markPlaceholder(item);
    if (item && (opt.src === p.activeSrc || opt.mediaId && p.activeSrc === opt.src)) activeItem = item;
  }
  // Pick the active option (or the first one).
  if (!activeItem) activeItem = picker.querySelector('.variant-thumb');
  if (activeItem) window.setStaticOption?.(id, activeItem);
  // props.fit isn't touched by setStaticOption's replay above,
  // so restore it explicitly and re-apply it to the canvas element.
  layerStore.setProps(id, { fit: p.fit || 'cover' });
  window._applyImageFit?.(id);
  // props.filters isn't touched by setStaticOption's replay
  // above either — restore it explicitly, re-apply the CSS filter/box-shadow
  // to the canvas element, and resync the Filters panel's pills/sliders.
  layerStore.setProps(id, { filters: p.filters || null });
  window._applyImageFilters?.(id);
  window.refreshImageFilterUI?.(id);
  window.syncPickerVisibility?.(id);
  // setStaticOption() treats this replay as a user edit and explicitly nulls
  // props.templateId (via _clearTemplateOrigin) — re-stamp the saved origin
  // link back onto the store so a template-derived image layer still shows
  // its active tile / hidden "Save as template" after reload, then force the
  // picker to re-render against the corrected value.
  layerStore.setProps(id, { templateId: p.templateId ?? null });
  window.mountImageTemplatePicker?.(id);
}

// The saved clip list for a video layer. Newer projects store props.clips (a
// playlist); older single-clip projects have none, so synthesise one clip from
// the legacy top-level src/mediaId/provider fields.
function _savedVideoClips(p) {
  if (Array.isArray(p.clips) && p.clips.length) return p.clips;
  if (p.src || p.mediaId) {
    return [{ src: p.src || '', mediaId: p.mediaId || null, provider: p.provider || null,
              name: p.name || '', in: 0, out: null }];
  }
  return [];
}

// Resolve one saved clip to a live, playable URL. Stock/CDN (and any inlined
// data:) src is reused directly; an uploaded clip's bytes come back from
// IndexedDB by mediaId. A dead blob: src from a previous session is ignored.
async function _resolveClipUrl(c) {
  if (c.src && !c.src.startsWith('blob:')) return c.src;
  if (c.mediaId) { const url = await urlForMedia(c.mediaId); if (url) return url; }
  return '';
}

// Resolve every saved clip to a live URL, dropping any whose bytes are gone.
async function _resolveClips(savedClips) {
  const out = [];
  for (const c of savedClips) {
    const url = await _resolveClipUrl(c);
    if (url) out.push({ ...c, src: url });
  }
  return out;
}

// Restore a video layer's playlist — the built-in seeded layer and any
// runtime-added one alike (both now share the identical rich
// panel + restoreVideoPlaylist path, so there is no longer a split here).
async function _restoreVideo(id, p, mediaSource) {
  const el = LAYER_ELS[id];
  if (!el) return;
  // A file opened with an uploaded video was flagged for re-upload at save time.
  if (p.needsReupload) { window.showVideoReuploadPlaceholder?.(p.name || '', id); return; }
  const savedClips = _savedVideoClips(p);
  if (!savedClips.length) return;              // nothing loaded
  const clips = await _resolveClips(savedClips);
  // Every clip's bytes are gone → surface the re-upload placeholder.
  if (!clips.length) { window.showVideoReuploadPlaceholder?.(p.name || '', id); return; }
  // Rebuild the playlist (paused-by-default poster). The saved templateId is
  // passed through so the template picker's active tile / hidden "Save as
  // template" survive reload.
  await window.restoreVideoPlaylist?.(id, clips, p.transition || null, p.templateId ?? null);
}

function _restoreHtml(id, p) {
  // The seeded 'cards' layer stores its field values under props.cards; replay
  // them through the existing card setters so canvas + editors both update.
  if (id === 'cards' && Array.isArray(p.cards)) {
    p.cards.forEach((c, i) => {
      const n = i + 1;
      if (c.token != null)    window.setToken?.(n, c.token);
      if (c.id != null)       window.setField?.(n, 'id', c.id);
      if (c.discount != null) window.setField?.(n, 'discount', c.discount);
      if (c.locked != null)   window.setField?.(n, 'locked', c.locked);
      if (c.price != null)    window.setField?.(n, 'price', c.price);
    });
    return;
  }
  // Free-form HTML layers (e.g. cards2 / AI-built): restore the iframe srcdoc via
  // ai-html-layer's own export if present. If that export is missing we leave the
  // seeded content rather than reach into that module.
  if (p.content && window.setHtmlLayerContent) {
    window.setHtmlLayerContent(id, p.content, p.fields || [], p.vars || {});
  }
}

// Resolve an option's displayable URL. Returns { url, missing }.
async function _resolveMediaUrl(opt, mediaSource) {
  // Non-uploaded (bundled asset or remote/stock or an inlined data: URL): use
  // the saved src directly.
  if (opt.src && !opt.src.startsWith('blob:')) return { url: opt.src, missing: false };
  // Uploaded: recover bytes from IndexedDB by mediaId.
  if (opt.mediaId) {
    const url = await urlForMedia(opt.mediaId);
    if (url) return { url, missing: false };
  }
  // Bytes are gone (cleared storage, file-import without embedded data): keep
  // the layer but flag it for re-upload.
  return { url: '', missing: true };
}

function _markPlaceholder(item) {
  item.classList.add('media-missing');
  item.title = 'Media could not be restored — re-upload to replace';
}

// ─────────────────────────────────────────────────────────────────────────────
//  PERSISTENCE WARNING (visibility of status on failure)
// ─────────────────────────────────────────────────────────────────────────────

export function notePersistenceWarning() {
  if (_warned) return;
  _warned = true;
  const bar = _warningBar();
  if (bar) bar.classList.add('visible');
}

function _clearPersistenceWarning() {
  _warned = false;
  const bar = _warningBar();
  if (bar) bar.classList.remove('visible');
}

function _warningBar() {
  return document.getElementById('persistWarning');
}

// ─────────────────────────────────────────────────────────────────────────────
//  FILE SAVE / OPEN (JSON export / import)
// ─────────────────────────────────────────────────────────────────────────────
//
// Same version-1 format as autosave, but self-contained: uploaded images are
// inlined as base64 data URLs (so a saved file is portable), stock videos keep
// their CDN URL, and local uploaded videos are flagged for re-upload (too large
// to reasonably inline). Media is read from IndexedDB by mediaId at save time.

import { getMedia } from './media-store.js';

// Build the portable file object. Async because it reads media out of IndexedDB
// and base64-encodes the small (image) ones.
export async function toFileJSON() {
  const doc = serialise();
  for (const layer of doc.layers) {
    if (layer.type === 'static') {
      const options = layer.props.options || [];
      // Find the option that matches the current activeSrc BEFORE it gets
      // rewritten below, so activeSrc can be pointed at wherever that same
      // option resolves to afterwards.
      const activeIdx = options.findIndex(o => o.src === layer.props.activeSrc);
      for (const opt of options) {
        if (opt.mediaId) {
          const blob = await getMedia(opt.mediaId);
          if (blob) { opt.src = await _blobToDataURL(blob); opt.mediaId = null; }
        }
      }
      // Keep activeSrc pointing at whatever the active option now resolves to.
      if (activeIdx !== -1 && layer.props.activeSrc && layer.props.activeSrc.startsWith('blob:')) {
        layer.props.activeSrc = layer.props.src = options[activeIdx].src;
      }
    }
    if (layer.type === 'video') {
      // Stock video keeps its CDN URL; an uploaded (blob) video can't be inlined
      // sensibly, so flag it for re-upload on open.
      if (layer.props.src && layer.props.src.startsWith('blob:')) {
        layer.props = { ...layer.props, src: '', mediaId: null, needsReupload: true };
      }
    }
  }
  return doc;
}

function _blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// Trigger a browser download of the current project as a .sgg.json file, AND
// register/update it in the browser's saved-projects library (js/project-library.js's
// modal, opened from the top-bar Open button) so it shows up there next time.
// The library write is best-effort: if it fails the user still gets their file.
export async function saveProjectFile() {
  const doc = await toFileJSON();
  const safe = (doc.title || 'project').replace(/[^a-z0-9\-_ ]/gi, '').trim() || 'project';
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safe}.sgg.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  try {
    await saveCurrentProjectToLibrary();
    window.toast?.('Saved.', 'success');
  } catch (e) {
    console.error('[persistence] saveCurrentProjectToLibrary', e);
    window.toast?.("Saved to file, but couldn't add it to your project library.", 'error');
  }
}

// Open the file picker.
export function openProjectFile() {
  document.getElementById('openProjectInput')?.click();
}

// Handle a chosen file: parse, validate, confirm (current work will be
// replaced), then apply. Media comes inline ('file' source).
export function handleProjectFile(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try { data = JSON.parse(reader.result); }
    catch { alert('That file isn\'t a valid project (couldn\'t read the JSON).'); return; }
    const check = validateProject(data);
    if (!check.ok) { alert(check.reason); return; }
    window.openConfirm?.({
      title: 'Open this project?',
      sub: 'Your current work will be replaced by the opened project.',
      confirmLabel: 'Open',
      onConfirm: async () => {
        await applyProject(data, 'file');
        // An externally opened file isn't a library entry, and this is a fresh
        // checkpoint — nothing "unsaved" relative to it yet.
        _setCurrentProjectId(null);
        _dirty = false;
        // A freshly opened file becomes the new autosave baseline.
        scheduleAutosave();
      },
    });
  };
  reader.readAsText(file);
}

// ─────────────────────────────────────────────────────────────────────────────
//  BOOTSTRAP — autosave restore on load + New-project controls
// ─────────────────────────────────────────────────────────────────────────────

// Called from app.js after all layers are seeded. If an autosave exists, restore
// it and show the dismissible notice.
export async function initPersistence() {
  // Snapshot which layer ids the page seeded from markup, BEFORE any restore
  // prunes them. openLibraryProject() needs this list: a seeded layer (the
  // bespoke cards, the rich video panel) cannot be rebuilt in-session by the
  // generic addLayer factory, so opening a doc that needs one falls back to a
  // reload (the boot path re-seeds everything and then applies the doc).
  _seededLayerIds = new Set(layerStore.all().map(l => l.id));
  const saved = readAutosave();
  if (!saved) { _armed = true; return; }
  const check = validateProject(saved);
  if (!check.ok) { localStorage.removeItem(STORAGE_KEYS.autosave); _armed = true; return; }
  try {
    const { droppedCount } = await applyProject(saved, 'idb');
    _showRestoreNotice(droppedCount);
    if (droppedCount > 0) {
      const layerWord = droppedCount === 1 ? 'layer' : 'layers';
      window.toast?.(`${droppedCount} ${layerWord} couldn't be fully restored.`, 'error');
    }
  } catch (e) {
    console.error('[persistence] restore failed', e);
  } finally {
    // Arm autosave only now — after init setters and any restore have run — so
    // the first write reflects a real user edit, not the seeded default.
    _armed = true;
  }
}

function _showRestoreNotice(droppedCount = 0) {
  const el = document.getElementById('restoreNotice');
  if (!el) return;
  const textEl = el.querySelector('.restore-notice-text');
  // Don't over-promise: if some layers couldn't be brought back, say so instead
  // of claiming a faithful restore.
  if (textEl) {
    textEl.textContent = droppedCount > 0
      ? 'Restored most of your last session.'
      : 'Restored your last session.';
  }
  el.style.display = '';
}

export function dismissRestoreNotice() {
  const el = document.getElementById('restoreNotice');
  if (el) el.style.display = 'none';
}

// "New project" — wipe the autosave + media and reload to the clean default
// template. Confirmed first because it discards the restored work.
export function startFreshProject() {
  window.openConfirm?.({
    title: 'Start a new project?',
    sub: 'This clears the restored session and returns to a blank template.',
    confirmLabel: 'New project',
    onConfirm: async () => {
      await clearAutosave();
      location.reload();
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
//  PROJECT LIBRARY (IndexedDB) — saved, named projects browsable from the
//  top-bar Open button (js/project-library.js owns the modal UI; this section
//  owns the storage + the "which project is this session" bookkeeping it reads).
// ─────────────────────────────────────────────────────────────────────────────
//
// A separate IndexedDB database from js/media-store.js's blob store (own name,
// own version) so this ships without touching that module's schema. Each entry
// is { id, name, savedAt, doc } where `doc` is the same serialise() snapshot the
// autosave writes — media stays referenced by mediaId rather than inlined, since
// it already lives in this same browser's IndexedDB (js/media-store.js).
//
// MEDIA LIFETIME: "New project" used to call media-store's
// clearAllMedia(), which wiped EVERY stored blob, not just the ones the
// current session referenced — so a library entry saved earlier that still
// pointed at those mediaIds silently lost its image/video the next time it
// was opened (falling back to the existing re-upload placeholder, which
// masked the loss rather than causing a crash). Fixed by orphan-sweeping
// instead of blanket-wiping: sweepOrphanedMedia() below deletes only blobs
// nothing references any more — every saved library project's doc, plus
// (unless explicitly discarding the live session, i.e. "New project") the
// live composition. It runs after every event that can change what's
// referenced: New project (clearAutosave, above), Save, and Delete project.

const LIB_DB_NAME = 'sgg_projects';
const LIB_STORE = 'library';
let _libDbPromise = null;

function _openLibDB() {
  if (_libDbPromise) return _libDbPromise;
  _libDbPromise = new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(LIB_DB_NAME, 1); }
    catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LIB_STORE)) db.createObjectStore(LIB_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
  return _libDbPromise;
}

async function _libStore(mode) {
  const db = await _openLibDB();
  return db.transaction(LIB_STORE, mode).objectStore(LIB_STORE);
}

// Walk an arbitrary saved-project JSON tree (any layer prop shape, current or
// future) and collect every `mediaId` value found anywhere in it, into `into`.
// Generic on purpose — it doesn't special-case static/video/playlist layer
// shapes, so it keeps working as those evolve without needing edits here.
function _collectMediaIds(node, into) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(n => _collectMediaIds(n, into)); return; }
  for (const [key, val] of Object.entries(node)) {
    if (key === 'mediaId' && typeof val === 'string' && val) into.add(val);
    else if (val && typeof val === 'object') _collectMediaIds(val, into);
  }
}

// Every media id still referenced by something that matters: every saved
// library project's doc, plus — unless the caller is explicitly discarding it
// (New project) — the live composition. Best-effort: an IndexedDB failure
// here just means the sweep below keeps everything rather than deleting on
// bad data.
async function _referencedMediaIds(keepLiveSession) {
  const ids = new Set();
  try {
    const store = await _libStore('readonly');
    const all = await new Promise((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror   = () => reject(req.error);
    });
    all.forEach(entry => _collectMediaIds(entry?.doc, ids));
  } catch (e) {
    console.error('[persistence] _referencedMediaIds', e);
  }
  if (keepLiveSession) _collectMediaIds(serialise(), ids);
  return ids;
}

// Delete every stored media blob that nothing referenced above still needs.
// Called after New project, Save, and Delete project — the three actions that
// can change what's referenced. Best-effort and never
// throws, so it can't turn a save/delete into a failure.
export async function sweepOrphanedMedia(keepLiveSession = true) {
  try {
    const keep = await _referencedMediaIds(keepLiveSession);
    await deleteMediaExcept(keep);
  } catch (e) {
    console.error('[persistence] sweepOrphanedMedia', e);
  }
}

let _projSeq = 0;
function _newProjectId() { return `p${Date.now().toString(36)}${(_projSeq++).toString(36)}`; }

// The library id this session is linked to (null until the first Save, or after
// an Open from the library) — so Save updates that same entry on every
// subsequent call instead of forking a new one. Mirrored to localStorage so a
// page reload (autosave restore) doesn't lose the link.
let _currentProjectId = null;
try { _currentProjectId = localStorage.getItem(STORAGE_KEYS.currentProjectId) || null; }
catch { /* private mode — in-memory only for this tab */ }

// Layer ids seeded by the page markup, snapshotted at boot by initPersistence()
// (before any restore prunes them). See openLibraryProject() for why.
let _seededLayerIds = new Set();

function _setCurrentProjectId(id) {
  _currentProjectId = id;
  try {
    if (id) localStorage.setItem(STORAGE_KEYS.currentProjectId, id);
    else localStorage.removeItem(STORAGE_KEYS.currentProjectId);
  } catch { /* private mode — in-memory only for this tab */ }
}

// The library id the live session is linked to, or null. js/project-library.js
// uses this to mark the currently-open row and to skip the guard/reload when
// re-"opening" the project that's already open.
export function getCurrentProjectId() { return _currentProjectId; }

// List every saved project, newest first. Resolves to [] on any IndexedDB
// failure rather than throwing, so the library modal can always render (just
// empty, with the "Open file…" fallback still reachable).
export async function listLibraryProjects() {
  try {
    const store = await _libStore('readonly');
    const all = await new Promise((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror   = () => reject(req.error);
    });
    return all
      .map(({ id, name, savedAt }) => ({ id, name, savedAt }))
      .sort((a, b) => b.savedAt - a.savedAt);
  } catch (e) {
    console.error('[persistence] listLibraryProjects', e);
    return [];
  }
}

// Fetch one saved project's full record (including its doc). Returns null if
// missing or on any IndexedDB failure.
export async function getLibraryProject(id) {
  try {
    const store = await _libStore('readonly');
    return await new Promise((resolve, reject) => {
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror   = () => reject(req.error);
    });
  } catch (e) {
    console.error('[persistence] getLibraryProject', e);
    return null;
  }
}

async function _putLibraryProject(entry) {
  const store = await _libStore('readwrite');
  return new Promise((resolve, reject) => {
    const req = store.put(entry);
    req.onsuccess = () => resolve(entry);
    req.onerror   = () => reject(req.error);
  });
}

// Save (or update) the CURRENT live composition as a library entry — called
// from saveProjectFile() above, alongside the file download. Creates a new
// entry the first time a session saves (or after "New project" cleared the
// link); every subsequent Save in that same session updates that one entry.
// This is also a "checkpoint": it clears the unsaved-work dirty flag.
export async function saveCurrentProjectToLibrary() {
  const doc = serialise();
  const id = _currentProjectId || _newProjectId();
  const entry = { id, name: doc.title || 'Untitled', savedAt: Date.now(), doc };
  await _putLibraryProject(entry);
  _setCurrentProjectId(id);
  _dirty = false;
  // A save can be what makes previously session-only media referenced for the
  // first time (or make an old library entry's media orphaned, if this save
  // overwrote it with different images/videos) — sweep so cleanup catches up.
  // Fire-and-forget: sweepOrphanedMedia() is best-effort and never throws.
  sweepOrphanedMedia();
  return { id: entry.id, name: entry.name, savedAt: entry.savedAt };
}

// Rename a saved project in place. If it's the one currently open, the live
// top-bar title is kept in step so the two never drift apart.
export async function renameLibraryProject(id, name) {
  const trimmed = (name || '').trim();
  if (!trimmed) return null;
  const entry = await getLibraryProject(id);
  if (!entry) return null;
  entry.name = trimmed;
  entry.doc = { ...entry.doc, title: trimmed };
  await _putLibraryProject(entry);
  if (id === _currentProjectId) {
    const titleEl = document.getElementById('topBarTitle');
    if (titleEl) titleEl.textContent = trimmed;
    persistNow();
  }
  return { id: entry.id, name: entry.name, savedAt: entry.savedAt };
}

// Delete a saved project. If it was the one open in this session, the session
// keeps its current canvas but is no longer linked to that (now-gone) entry —
// the next Save creates a fresh one rather than erroring.
export async function deleteLibraryProject(id) {
  const store = await _libStore('readwrite');
  await new Promise((resolve, reject) => {
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
  if (id === _currentProjectId) _setCurrentProjectId(null);
  // The deleted project may have been the only thing still referencing some
  // of its media — sweep so that becomes orphaned and gets cleaned up.
  // Fire-and-forget: sweepOrphanedMedia() is best-effort and never throws.
  sweepOrphanedMedia();
}

// Open a saved project from the library onto the live editor, replacing the
// current composition. The caller (js/project-library.js) owns the
// unsaved-work confirm — this just applies once the user has agreed. Also a
// checkpoint: clears the dirty flag and becomes the new autosave baseline.
export async function openLibraryProject(id) {
  const entry = await getLibraryProject(id);
  if (!entry) return false;
  // If the doc contains a SEEDED layer that the live session no longer has
  // (blank-canvas session, or the user deleted it), the in-session rebuild
  // can't recreate it faithfully — the generic addLayer factory produces a
  // plain layer, not the bespoke seeded markup (cards' card editors, the rich
  // video panel), and restoring onto that crashes or degrades. Fall back to
  // the boot path: stage the doc as the autosave, keep the library link
  // (already mirrored to localStorage), and reload — the page re-seeds every
  // default layer and then applies the doc, exactly like a normal restore.
  const missingSeeded = (entry.doc?.layers || [])
    .some(l => _seededLayerIds.has(l.id) && !layerStore.get(l.id));
  if (missingSeeded) {
    try {
      localStorage.setItem(STORAGE_KEYS.autosave, JSON.stringify(entry.doc));
      _setCurrentProjectId(id);
      location.reload();
      return true;
    } catch (e) {
      // Quota/private-mode failure — fall through to the in-session path,
      // which restores what it can and counts the rest as dropped.
      console.error('[persistence] staged open failed, falling back', e);
    }
  }
  await applyProject(entry.doc, 'idb');
  _setCurrentProjectId(id);
  _dirty = false;
  scheduleAutosave();
  return true;
}
