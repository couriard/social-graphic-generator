// Shared registries, the single layer state model, and cross-cutting mutable
// state.
//
// Object exports (LAYER_ELS, ALL_LAYERS, _bgTypeMap, _gradStyleMap) are mutated
// in place by other modules — that works across module boundaries because the
// binding stays the same, only its contents change.
//
// Scalars that get *reassigned* from more than one module (zoom, pan, the
// layer counter) live on the `state` object below.
// A plain `export let x` cannot be reassigned by an importing module (imported
// bindings are read-only), so every reassignable scalar is a property of a
// single shared object instead.

// ── Graphic layer elements ──
// DOM-element lookup by layer id. The store (below) is the source of truth for
// a layer's *data*; this map is only how we reach the element that renders it.
export const LAYER_ELS = {
  background: document.getElementById('layerBg'),
  overlay:    document.getElementById('layerOverlay'),
  header:     document.getElementById('layerHeader'),
  cards:      document.getElementById('layerCards'),
  cards2:     document.getElementById('layerCards2'),
  video:      document.getElementById('layerVideo'),
  footer:     document.getElementById('layerFooter'),
};

// ── Layer id registry (order-independent membership list) ──
export const ALL_LAYERS = ['background', 'overlay', 'header', 'cards', 'cards2', 'video', 'footer'];

// ── Colour-layer per-layer type/style maps ──
// Retained as thin mirrors of the store's colour props so the existing
// colour-layer.js reads keep working; the store is authoritative and these are
// kept in sync by layerStore.setProps().
export const _bgTypeMap    = { background: 'solid' };
export const _gradStyleMap = { background: 'linear' };

// ─────────────────────────────────────────────────────────────────────────────
//  SINGLE LAYER STATE MODEL
// ─────────────────────────────────────────────────────────────────────────────
//
// One ordered array of plain layer objects is the source of truth for the whole
// composition. The DOM (layer-list items, canvas elements, options panels) is a
// rendering of this array — every layer operation reads and writes here first,
// then reflects the change into the DOM.
//
// LAYER OBJECT SHAPE
// ------------------
//   {
//     id:      string   unique layer id (matches data-layer + LAYER_ELS key)
//     type:    string   'colour' | 'static' | 'video' | 'html'  (canonical type)
//     name:    string   display name shown in the layer list
//     visible: boolean  false === visually hidden (CSS visibility:hidden)
//     opacity: number   0–100 (percent)
//     order:   number   z-stacking hint; index 0 === top of the layer list.
//                       Recomputed from list order on every reorder.
//     props:   object   type-specific state (see below)
//   }
//
// props BY TYPE
//   colour : { fill:'solid'|'gradient', gradStyle:'linear'|'radial', angle:number,
//              solid:'#hex', gradFrom:'#hex', gradTo:'#hex' }
//   static : { src:string, options:[{ src, label }],
//              activeSrc:string, fit:'cover'|'contain'|'fill' }  // fit gates the
//              canvas element's object-fit; header/footer are
//              excluded (auto-height band layout, not a fit-box — see
//              js/static-image-layer.js's _FIT_EXCLUDED)
//   video  : { src:string, name:string, provider:string|null }  // src is a blob:
//              or remote URL — binary media itself is NOT serialised
//   html   : { content:string, fields:[…], vars:{…} }  // 'cards' seed keeps
//              content:'' since its markup is seeded from config; 'cards2' and
//              new HTML layers hold their iframe srcdoc in content.
//   text   : { content:string, fontRole:string|null, fontFamily:string|null,
//              size:number, weight:number, colour:'#hex', align:'left'|'center'|
//              'right', anchor:'top-left'…'bottom-right' (9-cell grid),
//              padding:number, letterSpacing:string, lineHeight:number,
//              transform:'none'|'uppercase'|'lowercase'|'capitalize' }
//              The layer is a full-canvas flex container; anchor positions the
//              text box within it (free drag-positioning is future work).
//   audio  : { src:string, name:string, mediaId:string|null, provider:string|null,
//              sourceName:string|null, author:string|null, volume:number (0-100),
//              muted:boolean, loop:boolean, startOffset:number (seconds),
//              templateId:string|null }
//              No visual presence on the canvas (a badge-only row in the layer
//              list); js/audio-layer.js owns its own <audio> element, kept
//              outside #graphic so it never touches the PNG/GIF/video capture
//              pipelines, and mixes into video exports via
//              js/export-video.js's audio-mix region.
//   effect : { preset:'dots'|'snow'|'network'|'embers'|'bokeh', density:number,
//              speed:number, size:number, colours:['#hex',…] }  // tsParticles
//              overlay (js/effect-layer.js). colours defaults
//              from the active brand palette at add-time.
//   sticker: { stickerId:string, source:'bundled'|'upload', name:string,
//              mediaId:string|null, anchor:'top-left'…'bottom-right' (9-cell
//              grid, same map as text), size:number }  // Lottie animation
//              (js/sticker-layer.js). mediaId is set for an
//              uploaded .json (bytes in IndexedDB via media-store.js);
//              bundled stickers instead resolve stickerId to a vendored path.
//
// SERIALISATION
//   JSON.stringify(LAYER_STORE) fully describes the composition minus binary
//   media (uploaded image/video bytes live behind blob: URLs, which are runtime
//   handles, not persistable data — save/load will re-attach media separately).
//
export const LAYER_STORE = [];

// Canonical type for a layer id already present in the DOM at startup.
// (Order here mirrors the seeded markup; used only for the initial hydrate.)
const _SEED_TYPES = {
  background: 'colour',
  overlay:    'static',
  header:     'static',
  cards:      'html',
  cards2:     'html',
  video:      'video',
  footer:     'static',
};

// Build a fresh layer object with sensible per-type defaults.
export function makeLayer(id, type, name, overrides = {}) {
  const base = { id, type, name, visible: true, opacity: 100, order: 0, props: _defaultProps(type) };
  return Object.assign(base, overrides, { props: Object.assign(base.props, overrides.props || {}) });
}

function _defaultProps(type) {
  switch (type) {
    case 'colour': return { fill: 'solid', gradStyle: 'linear', angle: 135, solid: '#3730a3', gradFrom: '#3730a3', gradTo: '#3b82f6' };
    case 'static': return { src: '', options: [], activeSrc: '', fit: 'cover' };
    case 'video':  return { src: '', name: '', provider: null };
    case 'html':   return { content: '', fields: [], vars: {} };
    case 'text':   return { content: 'Your text', fontRole: 'primary', fontFamily: null,
                            size: 64, weight: 800, colour: '#FFFFFF', align: 'center',
                            anchor: 'middle-center', padding: 48, letterSpacing: 'normal',
                            lineHeight: 1.15, transform: 'none' };
    case 'effect': return { preset: 'dots', density: 60, speed: 2, size: 4, colours: [] };
    case 'sticker': return { stickerId: 'ripple', source: 'bundled', name: 'Ripple',
                            mediaId: null, anchor: 'middle-center', size: 240 };
    case 'audio':  return { src: '', name: '', mediaId: null, provider: null,
                            sourceName: null, author: null, volume: 100, muted: true,
                            loop: false, startOffset: 0, templateId: null };
    default:       return {};
  }
}

// ── Structural-change notifier ──
// The set of layers (add / delete) and their order are structural changes to the
// composition. Not every caller of these mutations also remembers to schedule a
// save (notably the layer-delete path lives in a module that predates autosave),
// so the store itself announces structural changes. persistence.js subscribes and
// schedules an autosave (which in turn drives an undo-history capture), meaning a
// layer delete/add/reorder is persisted and undoable without each call site
// having to know about either system. Property edits already schedule saves at
// their own call sites, so setProps/setVisible/etc. deliberately do NOT notify
// here (avoids double work). Safe during undo/redo restore: scheduleAutosave and
// captureHistory both no-op while a snapshot is being applied.
const _structuralSubs = [];
export function onStructuralChange(fn) { if (typeof fn === 'function') _structuralSubs.push(fn); }
function _notifyStructural() { for (const fn of _structuralSubs) { try { fn(); } catch (e) { console.error('[state] structural sub', e); } } }

// The store API. All mutations go through here so the array stays the one place
// that describes the composition. Each setter returns the affected layer.
export const layerStore = {
  all()        { return LAYER_STORE; },
  get(id)      { return LAYER_STORE.find(l => l.id === id) || null; },
  has(id)      { return LAYER_STORE.some(l => l.id === id); },
  index(id)    { return LAYER_STORE.findIndex(l => l.id === id); },

  add(layer, atTop = true) {
    if (atTop) LAYER_STORE.unshift(layer); else LAYER_STORE.push(layer);
    this.reindex();
    _notifyStructural();
    return layer;
  },

  remove(id) {
    const i = this.index(id);
    if (i > -1) LAYER_STORE.splice(i, 1);
    this.reindex();
    _notifyStructural();
  },

  // Reorder the store to match an array of ids (top-to-bottom list order).
  reorder(idsTopToBottom) {
    idsTopToBottom = idsTopToBottom.filter(id => this.has(id));
    LAYER_STORE.sort((a, b) => idsTopToBottom.indexOf(a.id) - idsTopToBottom.indexOf(b.id));
    this.reindex();
    _notifyStructural();
  },

  // Recompute the `order` field from current array position (0 === top).
  reindex() { LAYER_STORE.forEach((l, i) => { l.order = i; }); },

  setVisible(id, visible) { const l = this.get(id); if (l) l.visible = visible; return l; },
  setOpacity(id, pct)     { const l = this.get(id); if (l) l.opacity = pct;      return l; },
  setName(id, name)       { const l = this.get(id); if (l) l.name = name;        return l; },

  // Merge a patch into a layer's type-specific props, keeping the legacy
  // colour mirrors (_bgTypeMap / _gradStyleMap) in sync for colour layers.
  setProps(id, patch) {
    const l = this.get(id);
    if (!l) return null;
    Object.assign(l.props, patch);
    if (l.type === 'colour') {
      if (patch.fill      != null) _bgTypeMap[id]    = patch.fill;
      if (patch.gradStyle != null) _gradStyleMap[id] = patch.gradStyle;
    }
    return l;
  },
};

// Populate the store from the layers already present in the seeded DOM. Runs
// once at startup (called from app.js before other init) so the store mirrors
// the initial composition top-to-bottom.
export function hydrateStoreFromDOM() {
  LAYER_STORE.length = 0;
  const items = document.querySelectorAll('#layerList .layer-item');
  items.forEach(li => {
    const id   = li.dataset.layer;
    const type = _SEED_TYPES[id] || 'static';
    const name = li.querySelector('.layer-name')?.textContent.trim() || id;
    const visBtn = li.querySelector('.layer-vis');
    const visible = !(visBtn && visBtn.classList.contains('hidden'));
    const layer = makeLayer(id, type, name, { visible });
    if (type === 'colour') {
      // Seed the background colour props from its options-panel inputs.
      layer.props.solid    = document.getElementById('solid-color-' + id)?.value  || layer.props.solid;
      layer.props.gradFrom = document.getElementById('grad-color1-' + id)?.value  || layer.props.gradFrom;
      layer.props.gradTo   = document.getElementById('grad-color2-' + id)?.value  || layer.props.gradTo;
      _bgTypeMap[id]    = layer.props.fill;
      _gradStyleMap[id] = layer.props.gradStyle;
    } else if (type === 'static') {
      const el = LAYER_ELS[id];
      if (el && el.getAttribute) layer.props.src = layer.props.activeSrc = el.getAttribute('src') || '';
    }
    LAYER_STORE.push(layer);
  });
  layerStore.reindex();
}

// ── Reassignable cross-module scalars ──
export const state = {
  // canvas zoom / pan
  manualZoom: null,
  _prevZoom:  null,
  panX: 0,
  panY: 0,
  // add-layer counter
  _layerCounter: 0,
};
