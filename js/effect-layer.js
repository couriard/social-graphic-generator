// Effect layer type — particle overlays.
//
// A first-class layer type alongside colour / image / video / html / text. Each
// effect layer is a full-canvas, pointer-events-none <div> (`.effect-layer`)
// holding a host <div> that tsParticles (vendored slim bundle, see
// vendor/tsparticles-slim@4.3.2/) takes over and fills with its own <canvas>,
// transparent by default so it overlays whatever is beneath it — the same
// visual role as the existing overlay images, but animated.
//
// tsParticles is loaded as a plain global script (window.tsParticles — see the
// <script> tag in index.html), not an ES module, matching how modern-screenshot
// is loaded. Presets (floating dots / snow / network lines / embers / bokeh
// bubbles) are plain option-object builders below, not the @tsparticles/preset-*
// packages (those aren't part of the slim bundle) — kept intentionally simple so
// the whole feature stays "vendor one file, no build step".
//
// EXPORT: a real DOM <canvas> renders its current bitmap natively when
// modern-screenshot rasterises the page, so PNG/JPEG export needs no special
// handling — it just captures whatever frame tsParticles last painted. For
// GIF/video, js/export-video.js samples this layer's live canvas every output
// frame (see `data-animated-layer="true"` on the wrapper below, and the
// generalised multi-plate compositor there) so the motion is preserved rather
// than baked into a single frozen plate.
//
// TEMPLATE SAVING: effect configurations (preset +
// density/speed/size/colours) save as per-brand templates through
// js/templates.js's TYPE_CONFIG.effect, via the same "Choose from template"
// dropdown + header bookmark every other layer type uses (js/template-picker.js)
// — the five built-in presets stay as starting points; a tweaked configuration
// bookmarks into a reusable brand template exactly like a colour/video layer's
// panel state does. (This module originally shipped preset-only, before
// templates.js's TYPE_CONFIG was free to extend — see brands/SCHEMA.md.)

import { LAYER_ELS, ALL_LAYERS, state, layerStore, makeLayer } from './state.js';
import { getPalette } from './brand.js';
import {
  initLayerItem, applyZIndexes, syncStoreOrder, selectLayer, startLayerRename,
} from './layers-panel.js';
import { scheduleAutosave } from './persistence.js';
import { mountTemplateDropdown } from './template-picker.js';

const _layerList = document.getElementById('layerList');

// id -> live tsParticles Container, so controls can destroy-and-reload instead
// of stacking multiple canvases on repeated preset/control changes.
const _instances = new Map();
// id -> debounce timer for slider-driven reloads (density/speed/size).
const _reloadTimers = new Map();

// ── Presets ──────────────────────────────────────────────────────────────────
export const PRESET_LABELS = {
  dots:    'Floating dots',
  snow:    'Snow',
  network: 'Network lines',
  embers:  'Embers',
  bokeh:   'Bokeh bubbles',
};

function _presetOptions(preset, { density, speed, size, colours }) {
  const base = {
    fpsLimit: 60,
    fullScreen: { enable: false },
    detectRetina: true,
    background: { color: { value: 'transparent' } },
    particles: {
      color: { value: colours },
      shape: { type: 'circle' },
    },
  };
  switch (preset) {
    case 'snow':
      return _merge(base, {
        particles: {
          number: { value: density, density: { enable: true, area: 800 } },
          opacity: { value: { min: 0.4, max: 0.9 } },
          size: { value: { min: size * 0.4, max: size } },
          move: { enable: true, speed, direction: 'bottom', random: true, straight: false,
                  outModes: { default: 'out' } },
        },
      });
    case 'network':
      return _merge(base, {
        particles: {
          number: { value: Math.round(density * 0.6), density: { enable: true, area: 900 } },
          opacity: { value: 0.7 },
          size: { value: { min: 1, max: size } },
          links: { enable: true, distance: 140, color: colours[0] || '#ffffff', opacity: 0.35, width: 1 },
          move: { enable: true, speed, direction: 'none', random: true, straight: false,
                  outModes: { default: 'bounce' } },
        },
      });
    case 'embers':
      return _merge(base, {
        particles: {
          number: { value: density, density: { enable: true, area: 800 } },
          opacity: { value: { min: 0.15, max: 0.9 }, animation: { enable: true, speed: 1.2, sync: false } },
          size: { value: { min: size * 0.3, max: size * 0.8 } },
          move: { enable: true, speed, direction: 'top', random: true, straight: false, drift: 0.5,
                  outModes: { default: 'out' } },
        },
      });
    case 'bokeh':
      return _merge(base, {
        particles: {
          number: { value: Math.max(6, Math.round(density * 0.3)), density: { enable: true, area: 900 } },
          opacity: { value: { min: 0.12, max: 0.45 }, animation: { enable: true, speed: 0.5, sync: false } },
          size: { value: { min: size * 1.5, max: size * 3 } },
          move: { enable: true, speed: speed * 0.35, direction: 'none', random: true, straight: false,
                  outModes: { default: 'out' } },
        },
      });
    case 'dots':
    default:
      return _merge(base, {
        particles: {
          number: { value: density, density: { enable: true, area: 800 } },
          opacity: { value: { min: 0.3, max: 0.8 } },
          size: { value: { min: size * 0.5, max: size } },
          move: { enable: true, speed: speed * 0.6, direction: 'none', random: true, straight: false,
                  outModes: { default: 'out' } },
        },
      });
  }
}

// Shallow-merge two option objects one level into `particles` (good enough for
// the fixed shapes above; avoids a generic deep-merge dependency).
function _merge(base, extra) {
  return { ...base, particles: { ...base.particles, ...extra.particles } };
}

// ── Load / reload the tsParticles instance for a layer ─────────────────────
async function _loadParticles(id) {
  const layer = layerStore.get(id);
  if (!layer || layer.type !== 'effect' || !window.tsParticles) return;
  const containerId = 'fx-canvas-' + id;
  if (!document.getElementById(containerId)) return;

  const existing = _instances.get(id);
  if (existing) { try { existing.destroy(); } catch (e) { /* already gone */ } _instances.delete(id); }

  const p = layer.props;
  const colours = (p.colours && p.colours.length) ? p.colours : Object.values(getPalette());
  const options = _presetOptions(p.preset || 'dots', {
    density: p.density || 60, speed: p.speed || 2, size: p.size || 4,
    colours: colours.length ? colours : ['#3730a3'],
  });
  try {
    const container = await window.tsParticles.load(containerId, options);
    if (container) _instances.set(id, container);
  } catch (e) {
    console.error('[effect-layer] tsParticles load failed', e);
  }
}

export function renderEffectLayer(id) { _loadParticles(id); }

function _scheduleReload(id) {
  clearTimeout(_reloadTimers.get(id));
  _reloadTimers.set(id, setTimeout(() => _loadParticles(id), 120));
}

// ── Create the canvas element for an effect layer ───────────────────────────
// `data-animated-layer="true"` is the contract js/export-video.js reads to
// sample this layer's live canvas per output frame instead of baking a single
// frozen snapshot into the static plate (see that file's animatedLayerCanvases()).
function _makeCanvasEl(id) {
  const el = document.createElement('div');
  el.id = 'layer-' + id;
  el.className = 'effect-layer';
  el.dataset.animatedLayer = 'true';
  el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  const host = document.createElement('div');
  host.id = 'fx-canvas-' + id;
  host.className = 'effect-canvas-host';
  host.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
  el.appendChild(host);
  _watchForRemoval(id, el);
  return el;
}

// The generic layer-delete path (js/modals.js) hides a deleted layer's canvas
// element via style.display:'none' rather than removing it from the DOM (so
// undo can bring it straight back). Without this, a deleted effect layer's
// tsParticles instance would keep animating forever in the background — a
// silent CPU leak. Watching for that display flip lets this module clean up
// itself without js/modals.js needing to know effect layers exist.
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

function _optsHtml(id, p) {
  const palette = getPalette();
  const activeColours = (p.colours && p.colours.length) ? p.colours : Object.values(palette);

  const presetTiles = Object.entries(PRESET_LABELS).map(([key, label]) =>
    `<button class="fx-preset-tile ${p.preset === key ? 'active' : ''}" data-preset="${key}"
       onclick="onEffectPreset('${id}','${key}')">${_esc(label)}</button>`).join('');

  const swatches = Object.entries(palette).map(([role, hex]) =>
    `<button class="text-swatch ${activeColours.some(c => c.toLowerCase() === hex.toLowerCase()) ? 'active' : ''}"
       data-colour="${hex}" style="background:${hex}" title="${_esc(role)}"
       onclick="onEffectColourToggle('${id}','${hex}')"></button>`).join('');

  return `
    <div class="template-picker-mount" id="tmplpicker-${id}"></div>

    <div class="opacity-row" id="opacity-row-${id}">
      <div class="field-row"><label>Opacity</label><span class="opacity-val" id="opacity-val-${id}">${layerStore.get(id)?.opacity ?? 100}%</span></div>
      <input type="range" min="0" max="100" value="${layerStore.get(id)?.opacity ?? 100}"
             oninput="setLayerOpacity('${id}', this.value)"
             style="width:100%; accent-color: rgba(14,165,233,0.9); margin: 4px 0 12px;">
    </div>

    <div class="section-label">Preset</div>
    <div class="fx-preset-grid">${presetTiles}</div>

    <div class="section-label">Density</div>
    <div class="field-row"><label>Particles</label><span class="text-ctrl-val" id="fx-density-val-${id}">${p.density}</span></div>
    <input type="range" class="text-range" id="fx-density-${id}" min="5" max="200" value="${p.density}" oninput="onEffectDensity('${id}', this.value)">

    <div class="text-two-col text-two-col-spaced">
      <div>
        <div class="field-row"><label>Speed</label><span class="text-ctrl-val" id="fx-speed-val-${id}">${p.speed}</span></div>
        <input type="range" class="text-range" id="fx-speed-${id}" min="0.2" max="6" step="0.1" value="${p.speed}" oninput="onEffectSpeed('${id}', this.value)">
      </div>
      <div>
        <div class="field-row"><label>Size</label><span class="text-ctrl-val" id="fx-size-val-${id}">${p.size}px</span></div>
        <input type="range" class="text-range" id="fx-size-${id}" min="1" max="14" value="${p.size}" oninput="onEffectSize('${id}', this.value)">
      </div>
    </div>

    <div class="section-label">Colours <span class="fx-hint">from the brand palette</span></div>
    <div class="text-swatches">${swatches}</div>`;
}

function _refreshOptsPanel(id) {
  const opts = document.getElementById('opts-' + id);
  const layer = layerStore.get(id);
  if (opts && layer) {
    opts.innerHTML = _optsHtml(id, layer.props);
    _mountEffectTemplateDropdown(id);
  }
}

// Sync the preset tiles / sliders / colour swatches to the layer's current
// props, without touching the template-picker mount (see applyChosen's
// comment for why that stays out of this function specifically).
function _syncEffectControlsUI(id) {
  const p = layerStore.get(id)?.props || {};
  document.querySelectorAll(`#opts-${id} .fx-preset-tile`).forEach(t =>
    t.classList.toggle('active', t.dataset.preset === p.preset));
  const setSlider = (key, val, suffix = '') => {
    const input = document.getElementById(`fx-${key}-${id}`);
    if (input) input.value = val;
    const out = document.getElementById(`fx-${key}-val-${id}`);
    if (out) out.textContent = val + suffix;
  };
  setSlider('density', p.density ?? 60);
  setSlider('speed', p.speed ?? 2);
  setSlider('size', p.size ?? 4, 'px');
  const activeColours = (p.colours && p.colours.length) ? p.colours : Object.values(getPalette());
  document.querySelectorAll(`#opts-${id} .text-swatch[data-colour]`).forEach(s =>
    s.classList.toggle('active', activeColours.some(c => c.toLowerCase() === s.dataset.colour.toLowerCase())));
}

// ── Effect template picker (js/template-picker.js) ─────────
// Same adapter contract every other layer type implements — see the doc
// comment at the top of js/template-picker.js.
function _effectTemplateAdapter(id) {
  return {
    getCurrent() {
      const l = layerStore.get(id);
      return { templateId: l?.props.templateId || null, hasContent: true };
    },
    getSaveData() {
      const p = layerStore.get(id)?.props || {};
      return { entry: { preset: p.preset, density: p.density, speed: p.speed, size: p.size, colours: p.colours } };
    },
    applyChosen(entry) {
      layerStore.setProps(id, {
        preset: entry.preset || 'dots',
        density: entry.density ?? 60,
        speed: entry.speed ?? 2,
        size: entry.size ?? 4,
        colours: Array.isArray(entry.colours) && entry.colours.length ? [...entry.colours] : Object.values(getPalette()),
        templateId: entry.id,
      });
      // Update the preset/slider/swatch controls in place — NOT a full
      // _refreshOptsPanel (that would tear down and rebuild the very
      // template-picker mount this call is already running inside of;
      // js/template-picker.js's own _applyEntry() re-renders the dropdown
      // itself right after this returns).
      _syncEffectControlsUI(id);
      _loadParticles(id);
      scheduleAutosave();
      return true;
    },
    onSaved(entry) {
      layerStore.setProps(id, { templateId: entry.id });
      scheduleAutosave();
    },
    onDeleted(deletedId) {
      const l = layerStore.get(id);
      if (l?.props.templateId === deletedId) layerStore.setProps(id, { templateId: null });
    },
    nameFor() {
      return layerStore.get(id)?.name || 'Untitled';
    },
  };
}

function _mountEffectTemplateDropdown(id) {
  const mount = document.getElementById('tmplpicker-' + id);
  if (mount) mountTemplateDropdown(mount, 'effect', _effectTemplateAdapter(id), id);
}

// ── Options-panel setters ────────────────────────────────────────────────────
export function setEffectProp(id, key, value) {
  layerStore.setProps(id, { [key]: value });
  scheduleAutosave();
}

export function onEffectPreset(id, key) {
  setEffectProp(id, 'preset', key);
  document.querySelectorAll(`#opts-${id} .fx-preset-tile`).forEach(t => t.classList.toggle('active', t.dataset.preset === key));
  _loadParticles(id); // discrete change — reload immediately, no debounce
}

export function onEffectDensity(id, value) {
  setEffectProp(id, 'density', parseInt(value, 10) || 0);
  const lbl = document.getElementById(`fx-density-val-${id}`); if (lbl) lbl.textContent = value;
  _scheduleReload(id);
}
export function onEffectSpeed(id, value) {
  setEffectProp(id, 'speed', parseFloat(value) || 0);
  const lbl = document.getElementById(`fx-speed-val-${id}`); if (lbl) lbl.textContent = value;
  _scheduleReload(id);
}
export function onEffectSize(id, value) {
  setEffectProp(id, 'size', parseInt(value, 10) || 1);
  const lbl = document.getElementById(`fx-size-val-${id}`); if (lbl) lbl.textContent = value + 'px';
  _scheduleReload(id);
}

export function onEffectColourToggle(id, hex) {
  const layer = layerStore.get(id);
  if (!layer) return;
  const palette = getPalette();
  let colours = (layer.props.colours && layer.props.colours.length) ? [...layer.props.colours] : Object.values(palette);
  const idx = colours.findIndex(c => c.toLowerCase() === hex.toLowerCase());
  if (idx > -1) { if (colours.length > 1) colours.splice(idx, 1); }
  else colours.push(hex);
  setEffectProp(id, 'colours', colours);
  document.querySelectorAll(`#opts-${id} .text-swatch`).forEach(s => {
    s.classList.toggle('active', colours.some(c => c.toLowerCase() === (s.dataset.colour || '').toLowerCase()));
  });
  _scheduleReload(id);
}

// ── Layer-list item ──────────────────────────────────────────────────────────
function _svgIcon(paths) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

function _makeListItem(id, name) {
  const iconSvg = _svgIcon('<path d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z"/>');
  const eyeOn  = `<svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>`;
  const eyeOff = `<svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="display:none"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/></svg>`;
  const dupSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
  const delSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>`;

  const li = document.createElement('li');
  li.className = 'layer-item';
  li.dataset.layer = id;
  li.innerHTML = `
    <span class="layer-icon icon-effect">${iconSvg}</span>
    <div class="layer-info">
      <span class="layer-name">${_esc(name)}</span>
      <span class="layer-badge badge-effect">Effect</span>
    </div>
    <div class="layer-actions">
      <button class="layer-del" title="Delete layer" onclick="openLayerDeleteModal(event,'${id}')">${delSvg}</button>
      <button class="layer-dup" title="Duplicate layer" onclick="duplicateLayer(event)">${dupSvg}</button>
      <button class="layer-vis" title="Toggle visibility" onclick="toggleVis(event,'${id}')">${eyeOn}${eyeOff}</button>
    </div>`;
  return li;
}

// ── Create + insert an effect layer ─────────────────────────────────────────
// Called via layers-panel.addLayer('effect', opts) → window.addEffectLayer.
export function addEffectLayer(opts = {}) {
  state._layerCounter++;
  const id   = `newlayer${state._layerCounter}`;
  const name = opts.name || `Effect ${state._layerCounter}`;

  const storeLayer = makeLayer(id, 'effect', name);
  if (opts.props) Object.assign(storeLayer.props, opts.props);
  if (!storeLayer.props.colours || !storeLayer.props.colours.length) {
    storeLayer.props.colours = Object.values(getPalette());
  }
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
  _mountEffectTemplateDropdown(id);

  const li = _makeListItem(id, name);
  _layerList.insertBefore(li, _layerList.firstChild);
  initLayerItem(li);
  applyZIndexes();
  syncStoreOrder();

  renderEffectLayer(id);
  selectLayer(li);
  if (opts.rename !== false && !opts.name) startLayerRename(li);
  return id;
}

// ── Duplicate ────────────────────────────────────────────────────────────────
export function duplicateEffectLayer(sourceId) {
  const src = layerStore.get(sourceId);
  if (!src || src.type !== 'effect') return;
  const newId = addEffectLayer({ name: `${src.name} copy`, props: { ...src.props } });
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
export function restoreEffectLayer(id, props) {
  const layer = layerStore.get(id);
  if (!layer) return;
  Object.assign(layer.props, props || {});
  _refreshOptsPanel(id);
  renderEffectLayer(id);
}

// ── Rebuild from a saved snapshot (reload restore of a runtime-added layer) ──
export function rebuildEffectLayerFromSaved(saved) {
  if (!saved || saved.type !== 'effect' || layerStore.has(saved.id)) return false;
  // Keep the shared add-layer counter (js/state.js) ahead of this restored id,
  // or a later blank "+ Add layer" could mint a colliding newlayer<N> id (the
  // generic js/layers-panel.js addLayer() does this for colour/static/video/
  // html restores; this dedicated builder needs its own copy of the same fix).
  const _n = /^newlayer(\d+)$/.exec(saved.id);
  if (_n) state._layerCounter = Math.max(state._layerCounter, parseInt(_n[1], 10));
  const layer = makeLayer(saved.id, 'effect', saved.name || 'Effect',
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
  _mountEffectTemplateDropdown(saved.id);

  const li = _makeListItem(saved.id, saved.name || 'Effect');
  if (saved.visible === false) {
    const visBtn = li.querySelector('.layer-vis');
    visBtn?.classList.add('hidden');
    const on = visBtn?.querySelector('.eye-on'), off = visBtn?.querySelector('.eye-off');
    if (on)  on.style.display  = 'none';
    if (off) off.style.display = '';
  }
  _layerList.appendChild(li);
  initLayerItem(li);
  renderEffectLayer(saved.id);
  return true;
}

// Expose the inline-handler + cross-module hooks on window.
export function initEffectLayer() {
  Object.assign(window, {
    addEffectLayer, duplicateEffectLayer,
    onEffectPreset, onEffectDensity, onEffectSpeed, onEffectSize, onEffectColourToggle,
  });
  window.restoreEffectLayer = restoreEffectLayer;
  window.rebuildEffectLayerFromSaved = rebuildEffectLayerFromSaved;
}
