// Sticker layer type — Lottie animations.
//
// A first-class layer type alongside colour / image / video / html / text /
// effect. The design: picking an animation happens from ANIMATED
// THUMBNAIL PREVIEWS live inside this layer's own options panel — not a grid in
// the Brand Manager's Extras tab, and not a static icon list. Every tile in the
// "Animation" section below is a genuinely playing lottie-web canvas instance,
// same as the one that ends up on the actual layer once picked.
//
// Placement mirrors the text layer: a 9-point anchor (top-left … bottom-right)
// positions a fixed-size box within the full-canvas layer via flexbox, plus a
// size slider — no free drag-positioning, matching text's current scope.
//
// lottie-web is vendored in canvas-renderer mode only (vendor/lottie-web@5.13.0/
// lottie_canvas.min.js — smaller than the svg/html renderers, and the one whose
// pixels an export capture can read directly like any other canvas). Its known
// limits (masks/track-mattes/text layers render imperfectly in canvas mode) are
// why the bundled starter set below was hand-checked for none of those before
// vendoring — see vendor/lottie-stickers/README.md.
//
// EXPORT: same contract as js/effect-layer.js — the wrapper carries
// `data-animated-layer="true"` so js/export-video.js samples this layer's live
// canvas per output frame for GIF/video, while PNG/JPEG export needs no special
// handling (modern-screenshot rasterises whatever the canvas currently holds).

import { LAYER_ELS, ALL_LAYERS, state, layerStore, makeLayer } from './state.js';
import { activeBrandId } from './brand.js';
import { newMediaId, putMedia, urlForMedia } from './media-store.js';
import {
  initLayerItem, applyZIndexes, syncStoreOrder, selectLayer, startLayerRename,
} from './layers-panel.js';
import { scheduleAutosave } from './persistence.js';

const _layerList = document.getElementById('layerList');

// ── Bundled starter set (vendored, MIT — see vendor/README.md's lottie-stickers
// entry). A third candidate (starfish.json) was dropped after testing: despite
// passing the static mask/track-matte/text-layer check, it rendered a fully
// blank canvas with lottie-web's canvas renderer (sampled across its whole
// ~5s loop, confirmed empty every time) — likely its precomp layer + null-
// layer parenting chain hitting a canvas-renderer gap the static check can't
// catch. Better a smaller, honest set than a broken tile.
export const STICKER_LIBRARY = [
  { id: 'ripple',   name: 'Ripple',       path: 'vendor/lottie-stickers/ripple.json' },
  { id: 'lights',   name: 'Fairy lights', path: 'vendor/lottie-stickers/lights.json' },
];

// ── User-uploaded stickers (localStorage shim, per brand) ───────────────────
// Mirrors js/text-layer.js's user-text-style shim: the bytes live in IndexedDB
// via media-store.js (mediaId), this just remembers which uploads exist so the
// picker grid can list them again after a reload.
const _USER_STICKERS_KEY = () => `sgg_user_stickers_${activeBrandId()}`;

function _loadUserStickers() {
  try {
    const raw = localStorage.getItem(_USER_STICKERS_KEY());
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function _saveUserSticker(entry) {
  const list = _loadUserStickers();
  list.push(entry);
  try { localStorage.setItem(_USER_STICKERS_KEY(), JSON.stringify(list)); }
  catch { window.toast?.("Couldn't save (storage may be full).", 'error'); }
}

// ── Anchor grid → flex alignment (same map as js/text-layer.js) ────────────
const _ANCHORS = {
  'top-left':      ['flex-start', 'flex-start'],
  'top-center':    ['center',     'flex-start'],
  'top-right':     ['flex-end',   'flex-start'],
  'middle-left':   ['flex-start', 'center'],
  'middle-center': ['center',     'center'],
  'middle-right':  ['flex-end',   'center'],
  'bottom-left':   ['flex-start', 'flex-end'],
  'bottom-center': ['center',     'flex-end'],
  'bottom-right':  ['flex-end',   'flex-end'],
};

// id -> live lottie AnimationItem for the on-canvas sticker.
const _instances = new Map();
// "tile dom id" -> live lottie AnimationItem for an options-panel thumbnail.
const _thumbInstances = new Map();

// Resolve a sticker reference (from a layer's props, or a picker tile) to a
// lottie `path` (URL lottie-web fetches the JSON from — bundled assets are a
// plain relative path, uploads resolve their mediaId to a fresh blob: URL from
// IndexedDB every time, since a blob: URL from a previous session is dead).
async function _resolveSrc(stickerId, source, mediaId) {
  if (source === 'upload') {
    if (!mediaId) return null;
    return await urlForMedia(mediaId);
  }
  const entry = STICKER_LIBRARY.find(s => s.id === stickerId);
  return entry ? entry.path : null;
}

// ── Load / reload the on-canvas lottie instance for a layer ────────────────
async function _loadSticker(id) {
  const layer = layerStore.get(id);
  if (!layer || layer.type !== 'sticker' || !window.lottie) return;
  const host = document.getElementById('sticker-canvas-' + id);
  if (!host) return;

  const existing = _instances.get(id);
  if (existing) { try { existing.destroy(); } catch (e) {} _instances.delete(id); host.innerHTML = ''; }

  const p = layer.props;
  const path = await _resolveSrc(p.stickerId, p.source, p.mediaId);
  if (!path) { console.error('[sticker-layer] no source resolved for', id, p); return; }
  try {
    const anim = window.lottie.loadAnimation({
      container: host, renderer: 'canvas', loop: true, autoplay: true, path,
    });
    _instances.set(id, anim);
  } catch (e) {
    console.error('[sticker-layer] lottie load failed', e);
  }
}

// Apply anchor + size to the DOM without touching the lottie instance (cheap,
// safe to call on every drag tick of the size slider).
function _applyLayout(id, p) {
  const el = LAYER_ELS[id];
  if (!el) return;
  const box = el.querySelector('.sticker-layer-box');
  const [justify, align] = _ANCHORS[p.anchor] || _ANCHORS['middle-center'];
  el.style.justifyContent = justify;
  el.style.alignItems     = align;
  if (box) {
    box.style.width  = (p.size || 240) + 'px';
    box.style.height = (p.size || 240) + 'px';
  }
  _instances.get(id)?.resize?.();
}

export function renderStickerLayer(id) {
  const layer = layerStore.get(id);
  if (!layer || layer.type !== 'sticker') return;
  _applyLayout(id, layer.props);
}

// ── Create the canvas element for a sticker layer ───────────────────────────
function _makeCanvasEl(id) {
  const el = document.createElement('div');
  el.id = 'layer-' + id;
  el.className = 'sticker-layer';
  el.dataset.animatedLayer = 'true';
  el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:flex;pointer-events:none;';
  const box = document.createElement('div');
  box.className = 'sticker-layer-box';
  const host = document.createElement('div');
  host.id = 'sticker-canvas-' + id;
  host.className = 'sticker-canvas-host';
  host.style.cssText = 'width:100%;height:100%;';
  box.appendChild(host);
  el.appendChild(box);
  _watchForRemoval(id, el);
  return el;
}

// Same rationale as js/effect-layer.js: the generic delete path hides the
// canvas element rather than removing it, so watch for that to stop the
// animation loop instead of leaking it (js/modals.js needs no changes).
function _watchForRemoval(id, el) {
  const mo = new MutationObserver(() => {
    if (el.style.display === 'none') {
      const inst = _instances.get(id);
      if (inst) { try { inst.destroy(); } catch (e) {} _instances.delete(id); }
      mo.disconnect();
    }
  });
  mo.observe(el, { attributes: true, attributeFilter: ['style'] });
}

// ── Options panel markup ─────────────────────────────────────────────────────
function _esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function _allTiles() {
  return [
    ...STICKER_LIBRARY.map(s => ({ id: s.id, name: s.name, source: 'bundled', mediaId: null })),
    ..._loadUserStickers().map(u => ({ id: u.id, name: u.name, source: 'upload', mediaId: u.mediaId })),
  ];
}

function _optsHtml(id, p) {
  const tiles = _allTiles();
  const tileHtml = tiles.map(t => `
    <button class="sticker-tile ${p.stickerId === t.id && p.source === t.source ? 'active' : ''}"
      data-sticker-id="${t.id}" data-source="${t.source}"
      onclick="onStickerPick('${id}','${t.id}','${t.source}')" title="${_esc(t.name)}">
      <span class="sticker-thumb" id="sticker-thumb-${id}-${t.source}-${t.id}"></span>
      <span class="sticker-tile-name">${_esc(t.name)}</span>
    </button>`).join('');

  const uploadTile = `
    <label class="sticker-tile sticker-upload-tile" title="Upload your own Lottie .json">
      <span class="sticker-thumb sticker-upload-icon">+</span>
      <span class="sticker-tile-name">Upload .json</span>
      <input type="file" accept="application/json,.json" style="display:none" onchange="onStickerUpload('${id}', this)">
    </label>`;

  const anchorCell = (pos) =>
    `<button class="text-anchor-cell ${p.anchor === pos ? 'active' : ''}" data-anchor="${pos}" onclick="onStickerAnchor('${id}','${pos}')" title="${pos}"><span></span></button>`;
  const anchorGrid = Object.keys(_ANCHORS).map(anchorCell).join('');

  return `
    <div class="section-label">Animation</div>
    <div class="sticker-grid">${tileHtml}${uploadTile}</div>

    <div class="section-label">Position (anchor)</div>
    <div class="text-anchor-grid">${anchorGrid}</div>

    <div class="section-label">Size</div>
    <div class="field-row"><label>Sticker size</label><span class="text-ctrl-val" id="sticker-size-val-${id}">${p.size}px</span></div>
    <input type="range" class="text-range" min="60" max="600" value="${p.size}" oninput="onStickerSize('${id}', this.value)">

    <div class="opacity-row" id="opacity-row-${id}">
      <div class="field-row"><label>Opacity</label><span class="opacity-val" id="opacity-val-${id}">${layerStore.get(id)?.opacity ?? 100}%</span></div>
      <input type="range" min="0" max="100" value="${layerStore.get(id)?.opacity ?? 100}"
             oninput="setLayerOpacity('${id}', this.value)"
             style="width:100%; accent-color: rgba(14,165,233,0.9); margin: 4px 0 4px;">
    </div>`;
}

// Mount a live, playing lottie thumbnail into every tile just rendered.
// Destroys any previous thumbnail instances for this layer id first — called
// after every _optsHtml render, so tiles never accumulate zombie animations.
async function _mountThumbnails(id) {
  for (const [key, inst] of [..._thumbInstances.entries()]) {
    if (key.startsWith(id + '::')) { try { inst.destroy(); } catch (e) {} _thumbInstances.delete(key); }
  }
  if (!window.lottie) return;
  for (const t of _allTiles()) {
    const host = document.getElementById(`sticker-thumb-${id}-${t.source}-${t.id}`);
    if (!host) continue;
    const path = await _resolveSrc(t.id, t.source, t.mediaId);
    if (!path) continue;
    try {
      const anim = window.lottie.loadAnimation({ container: host, renderer: 'canvas', loop: true, autoplay: true, path });
      _thumbInstances.set(`${id}::${t.source}::${t.id}`, anim);
    } catch (e) { /* a bad upload just shows a blank tile, not a crash */ }
  }
}

function _refreshOptsPanel(id) {
  const opts = document.getElementById('opts-' + id);
  const layer = layerStore.get(id);
  if (opts && layer) {
    opts.innerHTML = _optsHtml(id, layer.props);
    _mountThumbnails(id);
  }
}

// ── Options-panel setters ────────────────────────────────────────────────────
export function onStickerPick(id, stickerId, source) {
  const layer = layerStore.get(id);
  if (!layer) return;
  let name = stickerId, mediaId = null;
  if (source === 'bundled') {
    name = STICKER_LIBRARY.find(s => s.id === stickerId)?.name || stickerId;
  } else {
    const u = _loadUserStickers().find(s => s.id === stickerId);
    name = u?.name || 'Sticker';
    mediaId = u?.mediaId || null;
  }
  layerStore.setProps(id, { stickerId, source, name, mediaId });
  document.querySelectorAll(`#opts-${id} .sticker-tile`).forEach(t => {
    t.classList.toggle('active', t.dataset.stickerId === stickerId && t.dataset.source === source);
  });
  scheduleAutosave();
  _loadSticker(id);
}

export async function onStickerUpload(id, input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!/\.json$/i.test(file.name) && file.type !== 'application/json') {
    window.toast?.('Please choose a .json Lottie file.', 'error');
    return;
  }
  try { JSON.parse(await file.text()); }
  catch { window.toast?.("That file isn't valid JSON.", 'error'); return; }

  const mediaId = newMediaId();
  try { await putMedia(mediaId, file); }
  catch { window.toast?.("Couldn't save (storage may be full).", 'error'); return; }

  const name = file.name.replace(/\.json$/i, '');
  const entry = { id: 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, mediaId };
  _saveUserSticker(entry);
  layerStore.setProps(id, { stickerId: entry.id, source: 'upload', name, mediaId });
  scheduleAutosave();
  _refreshOptsPanel(id);
  _loadSticker(id);
  window.toast?.(`Added "${name}"`, 'success');
}

export function onStickerAnchor(id, value) {
  layerStore.setProps(id, { anchor: value });
  document.querySelectorAll(`#opts-${id} .text-anchor-cell`).forEach(c => {
    c.classList.toggle('active', c.dataset.anchor === value);
  });
  renderStickerLayer(id);
  scheduleAutosave();
}

export function onStickerSize(id, value) {
  layerStore.setProps(id, { size: parseInt(value, 10) || 240 });
  const lbl = document.getElementById(`sticker-size-val-${id}`); if (lbl) lbl.textContent = value + 'px';
  renderStickerLayer(id);
  scheduleAutosave();
}

// ── Layer-list item ──────────────────────────────────────────────────────────
function _svgIcon(paths) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

function _makeListItem(id, name) {
  const iconSvg = _svgIcon('<path d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.562.562 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"/>');
  const eyeOn  = `<svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>`;
  const eyeOff = `<svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="display:none"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/></svg>`;
  const dupSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
  const delSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>`;

  const li = document.createElement('li');
  li.className = 'layer-item';
  li.dataset.layer = id;
  li.innerHTML = `
    <span class="layer-icon icon-sticker">${iconSvg}</span>
    <div class="layer-info">
      <span class="layer-name">${_esc(name)}</span>
      <span class="layer-badge badge-sticker">Sticker</span>
    </div>
    <div class="layer-actions">
      <button class="layer-del" title="Delete layer" onclick="openLayerDeleteModal(event,'${id}')">${delSvg}</button>
      <button class="layer-dup" title="Duplicate layer" onclick="duplicateLayer(event)">${dupSvg}</button>
      <button class="layer-vis" title="Toggle visibility" onclick="toggleVis(event,'${id}')">${eyeOn}${eyeOff}</button>
    </div>`;
  return li;
}

// ── Create + insert a sticker layer ─────────────────────────────────────────
export function addStickerLayer(opts = {}) {
  state._layerCounter++;
  const id   = `newlayer${state._layerCounter}`;
  const name = opts.name || `Sticker ${state._layerCounter}`;

  const storeLayer = makeLayer(id, 'sticker', name);
  if (opts.props) Object.assign(storeLayer.props, opts.props);
  layerStore.add(storeLayer, /* atTop */ true);

  const el = _makeCanvasEl(id);
  document.getElementById('graphic').appendChild(el);
  LAYER_ELS[id] = el;
  ALL_LAYERS.push(id);

  const optsDiv = document.createElement('div');
  optsDiv.id = 'opts-' + id;
  optsDiv.style.display = 'none';
  optsDiv.innerHTML = _optsHtml(id, storeLayer.props);
  document.getElementById('optsBody').appendChild(optsDiv);
  _mountThumbnails(id);

  const li = _makeListItem(id, name);
  _layerList.insertBefore(li, _layerList.firstChild);
  initLayerItem(li);
  applyZIndexes();
  syncStoreOrder();

  renderStickerLayer(id);
  _loadSticker(id);
  selectLayer(li);
  if (opts.rename !== false && !opts.name) startLayerRename(li);
  return id;
}

// ── Duplicate ────────────────────────────────────────────────────────────────
export function duplicateStickerLayer(sourceId) {
  const src = layerStore.get(sourceId);
  if (!src || src.type !== 'sticker') return;
  const newId = addStickerLayer({ name: `${src.name} copy`, props: { ...src.props } });
  if (src.opacity != null && src.opacity !== 100 && newId) {
    layerStore.setOpacity(newId, src.opacity);
    const el = LAYER_ELS[newId];
    if (el) el.style.opacity = src.opacity / 100;
    const slider  = document.querySelector(`#opts-${newId} input[type="range"][oninput*="setLayerOpacity"]`);
    const readout = document.getElementById('opacity-val-' + newId);
    if (slider)  slider.value = src.opacity;
    if (readout) readout.textContent = src.opacity + '%';
  }
}

// ── Restore prop-patch (persistence.js) ─────────────────────────────────────
export function restoreStickerLayer(id, props) {
  const layer = layerStore.get(id);
  if (!layer) return;
  Object.assign(layer.props, props || {});
  _refreshOptsPanel(id);
  renderStickerLayer(id);
  _loadSticker(id);
}

// ── Rebuild from a saved snapshot (reload restore of a runtime-added layer) ──
export function rebuildStickerLayerFromSaved(saved) {
  if (!saved || saved.type !== 'sticker' || layerStore.has(saved.id)) return false;
  // See js/effect-layer.js's rebuildEffectLayerFromSaved for why this counter
  // sync is needed — without it a later blank "+ Add layer" can mint a
  // colliding newlayer<N> id.
  const _n = /^newlayer(\d+)$/.exec(saved.id);
  if (_n) state._layerCounter = Math.max(state._layerCounter, parseInt(_n[1], 10));
  const layer = makeLayer(saved.id, 'sticker', saved.name || 'Sticker',
    { visible: saved.visible !== false, opacity: saved.opacity ?? 100, props: { ...(saved.props || {}) } });
  layerStore.add(layer, /* atTop */ false);

  const el = _makeCanvasEl(saved.id);
  if (saved.visible === false) el.style.visibility = 'hidden';
  if (saved.opacity != null) el.style.opacity = saved.opacity / 100;
  document.getElementById('graphic').appendChild(el);
  LAYER_ELS[saved.id] = el;
  if (!ALL_LAYERS.includes(saved.id)) ALL_LAYERS.push(saved.id);

  const optsDiv = document.createElement('div');
  optsDiv.id = 'opts-' + saved.id;
  optsDiv.style.display = 'none';
  optsDiv.innerHTML = _optsHtml(saved.id, layer.props);
  document.getElementById('optsBody').appendChild(optsDiv);
  _mountThumbnails(saved.id);

  const li = _makeListItem(saved.id, saved.name || 'Sticker');
  if (saved.visible === false) {
    const visBtn = li.querySelector('.layer-vis');
    visBtn?.classList.add('hidden');
    const on = visBtn?.querySelector('.eye-on'), off = visBtn?.querySelector('.eye-off');
    if (on)  on.style.display  = 'none';
    if (off) off.style.display = '';
  }
  _layerList.appendChild(li);
  initLayerItem(li);
  renderStickerLayer(saved.id);
  _loadSticker(saved.id);
  return true;
}

// Expose the inline-handler + cross-module hooks on window.
export function initStickerLayer() {
  Object.assign(window, {
    addStickerLayer, duplicateStickerLayer,
    onStickerPick, onStickerUpload, onStickerAnchor, onStickerSize,
  });
  window.restoreStickerLayer = restoreStickerLayer;
  window.rebuildStickerLayerFromSaved = rebuildStickerLayerFromSaved;
}
