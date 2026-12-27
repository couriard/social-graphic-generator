// Undo / redo — a bounded stack of project snapshots.
//
// A snapshot is exactly the serialise() structure persistence already produces:
// a structural description of the composition (layers + props + metadata) that
// references media by URL / mediaId and never copies binary bytes, so the stack
// stays small (~4KB per entry) no matter how heavy the media.
//
// HOW IT'S FED: every discrete state change in the app already calls
// scheduleAutosave() (colour, rename, reorder, visibility, add/delete/duplicate,
// variant selection, video set/clear, card edit). persistence.js forwards that
// same debounced signal here, so history captures the identical set of moments
// without scattering push() calls through every module. Rapid continuous inputs
// (colour drag, typing) collapse into one entry via that shared ~1s debounce.
//
// Cmd/Ctrl+Z undoes, Cmd/Ctrl+Shift+Z (or Cmd/Ctrl+Y) redoes — but never while
// focus is in a text field, so the browser's own text-undo keeps working there.

import { serialise, applyProject, persistNow } from './persistence.js';
import { LAYER_ELS, ALL_LAYERS, layerStore, onStructuralChange } from './state.js';

const LIMIT = 50;

// Detached DOM nodes for layers removed from the document, keyed by layer id.
// applyProject() only patches layers that still exist, so undoing a *delete*
// needs the removed layer's original nodes back. We stash them here the moment a
// snapshot restore removes a layer and re-insert the exact same nodes when a
// later undo/redo brings it back — ids stay stable, so the layer returns exactly
// (content, order, visibility) as the acceptance criteria require.
const _detached = new Map();

let _past = [];       // snapshots before the current state (most recent last)
let _future = [];     // snapshots undone, available to redo (most recent last)
let _current = null;  // the snapshot representing what's on screen right now
let _applying = false; // guard: suppress capture while we restore a snapshot

function _snapshot() {
  return JSON.stringify(serialise());
}

// Last-known set of live layer ids, tracked so a structural change can tell us
// which layer just left (so we can grab its DOM before the page loses it).
let _lastIds = [];

// When a layer is deleted through the normal app flow (modals._deleteLayer), its
// list item is removed and its canvas/opts nodes are only hidden — none are
// cached anywhere, so a later undo would have nothing to re-insert. We can't edit
// that delete path (other module's lane), so instead we listen for the store's
// structural-change signal: the moment a layer drops out of the store, its DOM
// nodes are still in the document, so we stash them for _reattachLayer. No-op
// during undo/redo (our own detach path already caches).
function _onStructural() {
  if (_applying) return;
  const nowIds = layerStore.all().map(l => l.id);
  const now = new Set(nowIds);
  for (const id of _lastIds) {
    if (!now.has(id) && !_detached.has(id)) _cacheLayerDom(id);
  }
  _lastIds = nowIds;
}

// The canvas element id for a layer. Seeded layers have bespoke ids
// (background→layerBg, overlay→layerOverlay, …); layers added at runtime use
// 'layer-<id>'. The delete path nulls LAYER_ELS[id] before the store change
// fires, so we resolve the node straight from the document by its id instead.
const _SEED_CANVAS_IDS = {
  background: 'layerBg', overlay: 'layerOverlay', header: 'layerHeader',
  cards: 'layerCards', cards2: 'layerCards2', video: 'layerVideo', footer: 'layerFooter',
};
function _canvasNode(id) {
  return LAYER_ELS[id] ||
         document.getElementById(_SEED_CANVAS_IDS[id] || ('layer-' + id));
}

// Grab a (just-)removed layer's DOM nodes while they still exist. The list item
// is still in the tree at store-change time (the delete path removes it after),
// and the canvas/opts nodes are only hidden, not removed.
function _cacheLayerDom(id) {
  const li     = document.querySelector(`.layer-item[data-layer="${id}"]`);
  const canvas = _canvasNode(id);
  const opts   = document.getElementById('opts-' + id);
  if (li || canvas || opts) _detached.set(id, { li, canvas, opts });
}

// Seed the baseline once the app has finished init + any autosave restore. The
// first captured change diffs against this.
export function initHistory() {
  _current = _snapshot();
  _past = [];
  _future = [];
  _lastIds = layerStore.all().map(l => l.id);
  onStructuralChange(_onStructural);
}

// Capture the current state as a new history entry. Called (debounced upstream)
// after every discrete change. No-op while a snapshot is being applied, and
// skipped when nothing actually changed since the last entry.
export function captureHistory() {
  if (_applying) return;
  const snap = _snapshot();
  if (snap === _current) return;      // nothing meaningful changed
  if (_current != null) _past.push(_current);
  if (_past.length > LIMIT) _past.shift();
  _current = snap;
  _future = [];                       // a new edit invalidates the redo branch
}

export function canUndo() { return _past.length > 0; }
export function canRedo() { return _future.length > 0; }

export async function undo() {
  if (!_past.length) return;
  _future.push(_current);
  _current = _past.pop();
  await _apply(_current);
}

export async function redo() {
  if (!_future.length) return;
  _past.push(_current);
  _current = _future.pop();
  await _apply(_current);
}

async function _apply(snapJSON) {
  _applying = true;
  try {
    const data = JSON.parse(snapJSON);
    // First make the live set of layers match the snapshot: re-attach any layer
    // that was deleted and detach any that was added since. applyProject then
    // patches every layer's props onto the reconciled set.
    _reconcileLayerSet(data);
    // Media is referenced by mediaId (IndexedDB) / URL, so 'idb' restores blobs
    // and re-references CDN/bundled sources exactly like autosave restore.
    await applyProject(data, 'idb');
    // The restored state is now the truth — persist it without re-capturing it
    // as a new history entry.
    persistNow();
  } finally {
    _applying = false;
  }
}

// Reconcile which layers exist so it matches the snapshot, then fix list order.
function _reconcileLayerSet(data) {
  const wanted  = new Set(data.layers.map(l => l.id));
  const present = new Set(layerStore.all().map(l => l.id));

  // Re-attach layers the snapshot has but the document no longer does (undoing a
  // delete, or redoing an add).
  for (const saved of data.layers) {
    if (!present.has(saved.id)) _reattachLayer(saved);
  }
  // Detach layers present now but absent from the snapshot (undoing an add, or
  // redoing a delete).
  for (const live of [...layerStore.all()]) {
    if (!wanted.has(live.id)) _detachLayer(live.id);
  }
  // Restore top-to-bottom list order + canvas z-stacking to match the snapshot.
  _applyLayerOrder(data.layers.map(l => l.id));
}

// Detach a layer's DOM (list item, canvas element, opts panel), remembering the
// nodes so a later undo/redo can re-insert them untouched. Mirrors the essential
// bookkeeping of modals._deleteLayer without importing that module.
function _detachLayer(id) {
  const li     = document.querySelector(`.layer-item[data-layer="${id}"]`);
  const canvas = LAYER_ELS[id];
  const opts   = document.getElementById('opts-' + id);
  _detached.set(id, { li, canvas, opts });
  if (li)     li.remove();
  if (canvas) canvas.remove();
  if (opts)   opts.remove();
  LAYER_ELS[id] = null;
  const ai = ALL_LAYERS.indexOf(id);
  if (ai > -1) ALL_LAYERS.splice(ai, 1);
  layerStore.remove(id);
}

// Re-insert a previously detached layer using its saved DOM nodes. Order is
// fixed up afterwards by _applyLayerOrder. If we have no cached nodes (history
// predating this session), we still re-register the store entry so applyProject
// has something to patch — degrade rather than throw.
function _reattachLayer(saved) {
  const cached  = _detached.get(saved.id);
  const list    = document.getElementById('layerList');
  const body    = document.getElementById('optsBody');
  const graphic = document.getElementById('graphic');
  if (cached) {
    const { li, canvas, opts } = cached;
    if (li && list)        list.appendChild(li);
    if (canvas && graphic) graphic.appendChild(canvas);
    if (opts && body)      body.appendChild(opts);
    if (canvas) { canvas.style.display = ''; LAYER_ELS[saved.id] = canvas; }
    _detached.delete(saved.id);
  }
  if (!ALL_LAYERS.includes(saved.id)) ALL_LAYERS.push(saved.id);
  if (!layerStore.has(saved.id)) layerStore.add(JSON.parse(JSON.stringify(saved)), false);
}

// Reorder the layer-list DOM + store to the snapshot's top-to-bottom ids, then
// re-stack canvas z-indexes (top of list = highest) so canvas mirrors the list.
function _applyLayerOrder(idsTopToBottom) {
  const list = document.getElementById('layerList');
  if (list) {
    idsTopToBottom.forEach(id => {
      const li = list.querySelector(`.layer-item[data-layer="${id}"]`);
      if (li) list.appendChild(li);   // appending in order re-lays them top→bottom
    });
  }
  layerStore.reorder(idsTopToBottom);
  const items = list ? [...list.querySelectorAll('.layer-item')] : [];
  items.forEach((item, i) => {
    const el = LAYER_ELS[item.dataset.layer];
    if (el) el.style.zIndex = items.length - i;
  });
}

// NOTE: the Cmd/Ctrl+Z keydown wiring lives in js/keyboard.js (the single
// central keyboard handler), which imports undo()/redo() above. History does not
// install its own keydown listener, so there is exactly one shortcut owner.
