// Layer deletion — now driven by the generic confirm-modal component.
// (Variant/option deletion lives in static-image-layer.js and uses the same
// component.)
import { LAYER_ELS, ALL_LAYERS, layerStore } from './state.js';
import { updateCanvasEmptyState } from './layers-panel.js';
import { openConfirm } from './confirm-modal.js';
import { forgetPlaylist } from './video-playlist.js';

// Is this layer empty with nothing to lose — so deleting it needs no confirm?.
// "Empty/unchanged" is judged from the layer store, the
// source of truth: an image/video layer with no source and no variants, or an
// HTML layer with no content. Colour layers always carry a fill so they never
// count as empty. A layer the store doesn't know about is treated as empty
// (nothing to lose). Anything with real content still prompts.
function _isLayerEmptyUnchanged(layerId) {
  const layer = layerStore.get(layerId);
  if (!layer) return true;
  const p = layer.props || {};
  switch (layer.type) {
    case 'static': {
      const hasSrc = !!(p.src || p.activeSrc);
      const hasOptions = Array.isArray(p.options) && p.options.length > 0;
      return !hasSrc && !hasOptions;
    }
    case 'video':
      return !p.src;
    case 'html':
      // The seeded 'cards' layer has bespoke card content even when props.content
      // is empty, so never treat it as blank; a generic HTML layer is blank
      // until it has generated/typed content.
      return layerId !== 'cards' && !(p.content && p.content.trim());
    // Colour layers always render a fill; treat as never-empty so a genuine
    // colour layer still confirms. Unknown types fall through to confirming too.
    default:
      return false;
  }
}

// Entry point referenced by the inline onclick on every layer's delete button.
export function openLayerDeleteModal(e, layerId) {
  e.stopPropagation();
  // Skip the confirm for a blank/unchanged layer — there's nothing to lose, so
  // delete straight away (still undoable with Cmd+Z). Layers with content or
  // edits still prompt.
  if (_isLayerEmptyUnchanged(layerId)) {
    _deleteLayer(layerId);
    return;
  }
  openConfirm({
    title:        'Delete this layer?',
    sub:          'You can undo with Cmd+Z.',
    confirmLabel: 'Delete',
    onConfirm:    () => _deleteLayer(layerId),
  });
}

function _deleteLayer(id) {
  const li = document.querySelector(`.layer-item[data-layer="${id}"]`);
  // Get a sibling to select after deletion
  const nextLi = li ? (li.nextElementSibling?.classList.contains('layer-item') ? li.nextElementSibling : li.previousElementSibling) : null;
  // A video layer may own a Playlist (rAF tick loop + transition overlay
  // canvas + GL renderer) — release it here or it leaks forever (no-op for
  // any other layer type, since the registry only ever holds video layers).
  forgetPlaylist(id);
  // Hide/remove canvas element
  const canvasEl = LAYER_ELS[id];
  if (canvasEl) {
    canvasEl.style.display = 'none';
    LAYER_ELS[id] = null;
  }
  // Remove from ALL_LAYERS + the layer store (store is source of truth)
  const idx = ALL_LAYERS.indexOf(id);
  if (idx > -1) ALL_LAYERS.splice(idx, 1);
  layerStore.remove(id);
  // Hide opts panel
  const opts = document.getElementById('opts-' + id);
  if (opts) opts.style.display = 'none';
  // Remove layer item from list
  if (li) li.remove();
  // Select next available layer
  if (nextLi && nextLi.classList.contains('layer-item')) {
    const md = new MouseEvent('mousedown', {bubbles: true, clientX: 0, clientY: 0});
    nextLi.dispatchEvent(md);
    const mu = new MouseEvent('mouseup', {bubbles: true, clientX: 0, clientY: 0});
    document.dispatchEvent(mu);
  }
  updateCanvasEmptyState();
}
