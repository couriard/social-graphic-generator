// Static image layers: variant pickers, upload, delete of options, plus the
// seeded card icon/field editors and the generic opacity slider.
import { LAYER_ELS, layerStore } from './state.js';
import { CANVAS } from './config/canvas.js';
import { openConfirm } from './confirm-modal.js';
import { createBlobURL, release, newMediaId, putMedia, getMedia } from './media-store.js';
import { notePersistenceWarning, scheduleAutosave } from './persistence.js';
import { getLibrary, getLogoPath, resolvePath, getTemplate, getPalette, addLibraryAsset } from './brand.js';
import { mountTemplatePicker } from './template-picker.js';
import { renderEmptyState } from './empty-state.js';

// Rebuild a static layer's props.options list + activeSrc from its picker DOM.
// Called after any option add / delete / select so the store mirrors the
// variant picker exactly.
function _syncStaticProps(layer) {
  const picker = document.getElementById('picker-' + layer);
  if (!picker || !layerStore.has(layer)) return;
  const options = [...picker.querySelectorAll('.variant-thumb')].map(t => ({
    src:      t.dataset.src,
    label:    t.querySelector('.variant-thumb-label')?.textContent || '',
    // mediaId links an uploaded variant to its bytes in IndexedDB so it can be
    // restored after reload. Bundled/default variants have no mediaId.
    mediaId:  t.dataset.mediaId || null,
  }));
  const active = picker.querySelector('.variant-thumb.active');
  layerStore.setProps(layer, {
    options,
    activeSrc: active?.dataset.src || LAYER_ELS[layer]?.getAttribute?.('src') || '',
    src:       active?.dataset.src || LAYER_ELS[layer]?.getAttribute?.('src') || '',
  });
  scheduleAutosave();
}
export { _syncStaticProps };

// ── Image template picker (js/template-picker.js) ──────────────────────────
// Every static image layer gets a "Choose from templates / Save as template"
// block — the three built-in ones (overlay/header/footer) AND any runtime-
// added Image layer (js/layers-panel.js mounts the
// `tmplpicker-<id>` div for an added layer and calls mountImageTemplatePicker
// right after building it). The adapter below already reads/writes by layer
// id generically, so nothing else here needed to change.

// Clear a layer's template origin (props.templateId) whenever its image
// changes by any path OTHER than choosing a template tile — upload, picking
// an existing (non-template) variant, delete of the active
// variant. Keeps "Save as template" correctly hidden only while the current
// image genuinely still IS the template it came from.
function _clearTemplateOrigin(layer) {
  if (!layerStore.has(layer)) return;
  const l = layerStore.get(layer);
  if (l.props.templateId) layerStore.setProps(layer, { templateId: null });
  _refreshImageTemplatePicker(layer);
}

function _refreshImageTemplatePicker(layer) {
  const mount = document.getElementById('tmplpicker-' + layer);
  if (mount) mountTemplatePicker(mount, 'image', _imageTemplateAdapter(layer));
}

// Read the bytes behind a {mediaId, src} pair (see _currentImage below) so
// they can be handed to saveTemplate('image', {file}). Uploaded variants
// keep their bytes in IndexedDB (mediaId); bundled/library variants are
// same-origin static files, fetchable directly.
async function _blobForOption({ mediaId, src } = {}) {
  if (mediaId) {
    const blob = await getMedia(mediaId);
    if (blob) return blob;
  }
  if (!src) return null;
  try {
    const res = await fetch(src, { cache: 'no-cache' });
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

// Build the adapter mountTemplatePicker needs for one image layer.
function _imageTemplateAdapter(layer) {
  return {
    // getCurrent/getSaveData/nameFor read the current-image row (via
    // _currentImage), not the hidden variant-tile grid directly — task
    // removed the browsable tile list from the panel, and the row
    // is now the single place that tracks "what image is actually on the
    // canvas" for anything outside this module.
    getCurrent() {
      const l = layerStore.get(layer);
      return {
        templateId: l?.props.templateId || null,
        hasContent: !!_currentImage(layer),
      };
    },
    async getSaveData() {
      const cur = _currentImage(layer);
      if (!cur) return null;
      const blob = await _blobForOption(cur);
      if (!blob) return null;
      // Capture the panel's Fit setting (Cover/Contain/Stretch) alongside the
      // picture itself, so applying this template later reproduces the whole
      // panel state, not just the image (a template is just what's in
      // the options panel). Header/Footer have no Fit control — omit it there.
      const fit = _isFitEligible(layer) ? (layerStore.get(layer)?.props.fit || 'cover') : null;
      const filters = layerStore.get(layer)?.props.filters || null;
      return { file: blob, ...(fit ? { fit } : {}), ...(filters ? { filters } : {}) };
    },
    applyChosen(entry) {
      const src = resolvePath(entry.file);
      if (!src) { window.toast?.("That template's image couldn't be found.", 'error'); return false; }
      const label = entry.name || 'Template';
      const picker = document.getElementById('picker-' + layer);
      // Reuse this template's existing variant tile if choosing it again
      // (avoids piling up duplicate thumbs each time), else append one.
      // Template-sourced tiles are tagged data-template-id so they're
      // findable without joining the per-layer variant pool to the brand's
      // template pool otherwise.
      let el = picker?.querySelector(`.variant-thumb[data-template-id="${entry.id}"]`);
      if (el) {
        picker.querySelectorAll('.variant-thumb').forEach(t => t.classList.remove('active'));
        el.classList.add('active');
        LAYER_ELS[layer].src = el.dataset.src;
      } else {
        // Choosing a template the layer hasn't used before genuinely replaces
        // its image — drop any earlier session-upload tile first so picking
        // between templates doesn't quietly pile up unreachable variants now
        // that the tile grid is hidden. Library-backed tiles
        // (data-lib-id) are left alone; they belong to the brand pool.
        _dropSessionUploadTiles(layer);
        _appendOptionItem(layer, src, label, /* activate */ true, null, null);
        el = picker?.lastElementChild;
        if (el) el.dataset.templateId = entry.id;
      }
      _syncStaticProps(layer);
      layerStore.setProps(layer, {
        templateId: entry.id,
        ...(entry.fit && _isFitEligible(layer) ? { fit: entry.fit } : {}),
        ...(entry.filters ? { filters: entry.filters } : {}),
      });
      // Re-render the Fit <select> and Filters block (and re-apply object-fit +
      // filter/box-shadow to the canvas element) so the panel reflects the
      // template's saved state immediately.
      syncPickerVisibility(layer);
      scheduleAutosave();
      return true;
    },
    onSaved(entry) {
      // Tag the tile that was just saved so re-choosing this template later
      // reuses it (see applyChosen) instead of appending a near-duplicate.
      const active = document.querySelector(`#picker-${layer} .variant-thumb.active`);
      if (active) active.dataset.templateId = entry.id;
      layerStore.setProps(layer, { templateId: entry.id });
      scheduleAutosave();
      _refreshImageTemplatePicker(layer);
    },
    onDeleted(id) {
      const l = layerStore.get(layer);
      if (l?.props.templateId === id) {
        // Detach: keep the current image, just drop the origin link so the
        // layer doesn't silently point at a template that no longer exists.
        layerStore.setProps(layer, { templateId: null });
      }
    },
    nameFor() {
      return _currentImage(layer)?.label || '';
    },
  };
}

// Mount (or refresh) the template picker block for one image layer. Called
// once per layer at init (or at add-layer time) and again whenever that
// layer's active image changes for any reason. Works for any static image
// layer id — built-in or runtime-added — since the adapter above is generic.
export function mountImageTemplatePicker(layer) {
  _refreshImageTemplatePicker(layer);
}

export function initImageTemplatePickers() {
  Object.keys(STATIC_LAYER_SECTIONS).forEach(mountImageTemplatePicker);
}

// ── Overlay variant (legacy helper kept for parity) ──
export function setOverlay(el) {
  document.querySelectorAll('#opts-overlay .variant-thumb').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  document.getElementById('layerOverlay').src = el.dataset.src;
}

// ── Token swap (seeded cards) ──
// The logo path comes from the active brand's manifest (logos[].file), not a
// hardcoded folder pattern, so icons follow the brand.
export function setToken(n, protocol) {
  document.getElementById(`c${n}-logo`).src = getLogoPath(protocol);
  _setCardField(n, 'token', protocol);
}

// ── Field update (seeded cards) ──
export function setField(n, field, val) {
  const ids = { id: `c${n}-id`, discount: `c${n}-discount`, locked: `c${n}-locked`, price: `c${n}-price` };
  document.getElementById(ids[field]).textContent = field === 'id' ? `#${val}` : val;
  _setCardField(n, field, val);
}

// Store the seeded 'cards' HTML-layer field values under props.cards so the
// composition is fully described. n is 1-based (Card 1..4).
function _setCardField(n, field, val) {
  if (!layerStore.has('cards')) return;
  const cards = layerStore.get('cards').props.cards || [];
  const i = n - 1;
  cards[i] = Object.assign({}, cards[i], { [field]: val });
  layerStore.setProps('cards', { cards });
  scheduleAutosave();
}

// ── Static layer image options, driven by the active brand's library ──
// Each static image layer maps to a library group in the active brand's
// manifest (SCHEMA.md §4.5). initStaticImageLayers() seeds the pickers from
// these groups; no brand paths are hardcoded here any more.
const STATIC_LAYER_SECTIONS = {
  overlay: 'overlays',
  header:  'headers',
  footer:  'footers',
};

// Which library entry each static layer starts on, read from the active
// template's layer stack (layer.asset), falling back to the first entry.
function _activeAssetIdFor(layer) {
  const tmpl = getTemplate();
  const section = STATIC_LAYER_SECTIONS[layer];
  const tLayer = (tmpl?.layers || []).find(l => l.section === section && l.asset);
  return tLayer?.asset || null;
}

export function addImage(layer) {
  document.getElementById('file-' + layer).click();
}

export function addImageFromHeader() {
  const layer = document.querySelector('.layer-item.active')?.dataset.layer;
  if (layer) addImage(layer);
}

export function updateAddImageBtn(layer) {
  const btn = document.getElementById('btnAddImage');
  if (!btn) return;
  btn.style.display = document.getElementById('picker-' + layer) ? '' : 'none';
}

export function handleImageFile(layer, input) {
  const file = input.files[0];
  if (!file) return;
  const url = createBlobURL(file);
  const img = new Image();
  img.onload = () => {
    // Off-size images used to be hard-rejected with a blocking alert(). Every
    // static-image layer renders with object-fit: cover (overlay) or
    // width:100%/height:auto (header, footer), so any aspect ratio already
    // displays sensibly — there's nothing to actually reject. Accept the
    // image and just let the user know it'll be scaled to fit, via a toast
    // instead of a blocking dialog.
    if (img.width !== CANVAS.width || img.height !== CANVAS.height) {
      window.toast?.(`Image is ${img.width}×${img.height}px, not ${CANVAS.width}×${CANVAS.height}px — it'll be scaled to fit.`, 'info');
    }
    const label = file.name.replace(/\.[^.]+$/, '');
    // Persist the bytes to IndexedDB so this variant survives a reload; the
    // mediaId is stamped on the DOM node and flows into the store via
    // _syncStaticProps. A quota/IDB failure is non-fatal — the variant still
    // works this session, it just won't restore, so we warn rather than crash.
    const mediaId = newMediaId();
    putMedia(mediaId, file)
      .then(() => scheduleAutosave())
      .catch(() => notePersistenceWarning());
    // A fresh upload replaces the layer's image outright —
    // drop any earlier session-upload tile first so repeated replacements
    // don't quietly pile up unreachable variants now that the tile grid is
    // hidden. Library-backed tiles are untouched; they stay reachable via
    // "Choose from template".
    _dropSessionUploadTiles(layer);
    _appendOptionItem(layer, url, label, /* activate */ true, mediaId);
    // Remember the File so this session upload can be promoted into the brand
    // library ("Save to library") from its variant tile.
    const node = document.getElementById('picker-' + layer)?.lastElementChild;
    if (node) _pendingUploadFiles.set(node, file);
    // Must run BEFORE _clearTemplateOrigin below: that call refreshes the
    // "Choose from template" dropdown + bookmark, which read getCurrent(),
    // which now reads the current-image row rather than the picker DOM
    // directly — refreshing first would read the row's
    // still-stale pre-upload content.
    syncPickerVisibility(layer);
    // A fresh upload detaches this layer from any template it was using.
    _clearTemplateOrigin(layer);
    input.value = '';
  };
  img.src = url;
}

// Session-upload File handles, keyed by their variant DOM node, so a one-off
// layer upload can be promoted to a permanent brand-library asset.
const _pendingUploadFiles = new WeakMap();

// Which library group a layer's uploads belong to.
function _layerGroup(layer) { return STATIC_LAYER_SECTIONS[layer] || null; }

// Drop every tile in a layer's picker that is NOT backed by the brand library
// (i.e. every plain session upload or unreused template pick — tagged
// .is-session-upload by _appendOptionItem), releasing each one's blob URL.
// Called right before a genuinely new image becomes this layer's one-and-
// only image (upload, or choosing a template for the first time), so the
// hidden picker never accumulates variants nothing can reach any more now
// that the browsable tile grid is gone.
function _dropSessionUploadTiles(layer) {
  document.querySelectorAll(`#picker-${layer} .variant-thumb.is-session-upload`)
    .forEach(t => { release(t.dataset.src); t.remove(); });
}

// Promote a session-uploaded variant into the active brand's library so it
// persists across projects and reloads (SCHEMA.md §4.5). Wired to window.
export async function promoteVariantToLibrary(layer, el, e) {
  if (e) e.stopPropagation();
  const group = _layerGroup(layer);
  const file = _pendingUploadFiles.get(el);
  if (!group || !file) return;
  const name = el.querySelector('.variant-thumb-label')?.textContent || file.name;
  const entry = await addLibraryAsset(group, file, name);
  if (entry) {
    _pendingUploadFiles.delete(el);
    // The upload is now a library entry; drop the transient session node so the
    // refresh doesn't leave the same image showing twice (once each way).
    const wasActive = el.classList.contains('active');
    release(el.dataset.src);
    el.remove();
    if (window.toast) window.toast(`Saved "${entry.name}" to the brand library`, 'success');
    _refreshAllStaticPickers();
    // Keep the same image active by selecting the new library variant.
    if (wasActive) {
      const newNode = document.querySelector(`#picker-${layer} .variant-thumb[data-lib-id="${entry.id}"]`);
      if (newNode) setStaticOption(layer, newNode);
    }
  } else if (window.toast) {
    window.toast("Couldn't save to library (storage may be full).", 'error');
  }
}

export function _appendOptionItem(layer, src, label, activate, mediaId = null, libId = null) {
  const picker = document.getElementById('picker-' + layer);
  const item = document.createElement('div');
  item.className = 'variant-thumb';
  // A variant is a promotable session upload only if it is NOT backed by a
  // brand-library entry. Library variants carry data-lib-id; session uploads do
  // not, and are the only ones offered a "Save to library" action.
  if (libId) item.dataset.libId = libId;
  else item.classList.add('is-session-upload');
  item.dataset.src = src;
  if (mediaId) item.dataset.mediaId = mediaId;
  item.onclick = () => setStaticOption(layer, item);

  const labelEl = document.createElement('div');
  labelEl.className = 'variant-thumb-label';
  labelEl.textContent = label;

  const imgWrap = document.createElement('div');
  imgWrap.className = 'option-img-wrap';

  const imgEl = document.createElement('img');
  imgEl.className = 'variant-thumb-img';
  imgEl.src = src;
  imgEl.alt = label;

  const actions = document.createElement('div');
  actions.className = 'option-actions';
  // Archive is not a thing in this app: the only removal affordance
  // on a variant tile is delete-with-confirm.
  actions.innerHTML = `
    <button class="option-action promote-btn" title="Save to brand library" onclick="promoteVariantToLibrary('${layer}',this.closest('.variant-thumb'),event)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
        <path d="M7.5 3.75H6A2.25 2.25 0 003.75 6v12A2.25 2.25 0 006 20.25h12A2.25 2.25 0 0020.25 18V6A2.25 2.25 0 0018 3.75h-1.5m-9 0h9m-9 0v4.5h9v-4.5"/>
      </svg>
    </button>
    <button class="option-action delete" title="Delete" onclick="openDeleteModal('${layer}',this.closest('.variant-thumb'),event)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
        <path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/>
      </svg>
    </button>`;

  imgWrap.appendChild(imgEl);
  imgWrap.appendChild(actions);
  item.appendChild(labelEl);
  item.appendChild(imgWrap);
  picker.appendChild(item);

  if (activate) {
    picker.querySelectorAll('.variant-thumb').forEach(t => t.classList.remove('active'));
    item.classList.add('active');
    LAYER_ELS[layer].src = src;
  }
  _syncStaticProps(layer);
}

export function setStaticOption(layer, el) {
  const picker = document.getElementById('picker-' + layer);
  picker.querySelectorAll('.variant-thumb').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  LAYER_ELS[layer].src = el.dataset.src;
  _syncStaticProps(layer);
  // Picking an existing variant (not a template tile) detaches this layer
  // from whatever template it may have come from.
  _clearTemplateOrigin(layer);
}

// Clear a layer's canvas element and props back to the true "no image" state.
// Needed whenever the active variant is deleted and no replacement variant
// remains — without this the <img> keeps its stale src attribute (the
// browser goes on showing the already-decoded bitmap even after the blob URL
// behind it is revoked), so the canvas silently disagrees with the panel's
// empty state.
function _clearActiveImage(layer) {
  const el = LAYER_ELS[layer];
  if (el) el.removeAttribute('src');
}

// ── Option delete (archive is not a thing in this app) ──
// Variant/option delete — uses the shared generic confirm modal. This is now
// also what the current-image row's "Remove image" button calls (via
// clearStaticImage below) — the tile grid it originally lived on is hidden.
export function openDeleteModal(layer, el, e) {
  e.stopPropagation();
  openConfirm({
    title:        'Delete this option?',
    sub:          "This can't be undone.",
    confirmLabel: 'Delete',
    onConfirm:    () => _deleteVariant(layer, el),
  });
}

function _deleteVariant(layer, el) {
  const wasActive = el.classList.contains('active');
  if (wasActive) {
    // The variant grid is hidden now — there is no UI left
    // for picking a different remaining tile, so removing the active image
    // wipes every tile this layer was holding (not just the one deleted) and
    // genuinely returns to the empty state, instead of silently reactivating
    // some other still-seeded but invisible library variant.
    const picker = document.getElementById('picker-' + layer);
    picker?.querySelectorAll('.variant-thumb').forEach(t => release(t.dataset.src));
    if (picker) picker.innerHTML = '';
    _clearActiveImage(layer);
    // An emptied layer isn't "saved as a template" any more either — without
    // this the header bookmark keeps showing its filled/saved state (and
    // "Choose from template" keeps highlighting the old entry) even though
    // there's now nothing on the canvas to have come from that template.
    if (layerStore.get(layer)?.props.templateId) layerStore.setProps(layer, { templateId: null });
  } else {
    // Free the blob bytes this variant held. Each uploaded variant owns its
    // own object URL, so deleting the DOM node must also revoke the URL or
    // the file stays pinned in memory for the whole session. No-op for
    // bundled assets.
    release(el.dataset.src);
    el.remove();
  }
  syncPickerVisibility(layer);
  _syncStaticProps(layer);
  // Must run AFTER syncPickerVisibility above: the bookmark/dropdown refresh
  // reads getCurrent(), which now reads the current-image row rather than the
  // picker DOM directly — refreshing before the row itself
  // is updated would read its still-stale pre-delete content.
  if (wasActive) _refreshImageTemplatePicker(layer);
}

// Current-image row "Remove image" button — reuses the
// existing delete-with-confirm flow above, just triggered from the row
// instead of a tile's own (now hidden) delete button.
export function clearStaticImage(layer, e) {
  const active = document.querySelector(`#picker-${layer} .variant-thumb.active`);
  if (active) openDeleteModal(layer, active, e);
}

// The layer's current image, read from the current-image
// row rather than the hidden variant-tile grid — the row is what everything
// OUTSIDE this module (the template adapter, "Save as template") should treat
// as "what image is on the canvas". mediaId still comes from the layer store
// (the row itself has no need to carry it) since that's what a save-as-
// template blob lookup needs. Kept accurate by _updateImageCurrentRow, which
// runs on every state change (upload, template pick, delete, restore).
function _currentImage(layer) {
  const row = document.getElementById('imgCurrent-' + layer);
  if (!row || row.style.display === 'none') return null;
  const thumb = document.getElementById('imgCurrentThumb-' + layer);
  const name  = document.getElementById('imgCurrentName-' + layer);
  const src = thumb?.getAttribute('src') || '';
  if (!src) return null;
  const opt = (layerStore.get(layer)?.props.options || []).find(o => o.src === src);
  return { src, label: name?.textContent || '', mediaId: opt?.mediaId || null };
}

// Populate + show/hide the current-image row from the (hidden) picker's
// active tile — the one place left that still reads .variant-thumb.active
// directly, since that hidden tile remains the actual data source (it's what
// persistence.js rebuilds on reload). Everything else reads the row itself
// via _currentImage above.
function _updateImageCurrentRow(layer, hasContent) {
  const row = document.getElementById('imgCurrent-' + layer);
  if (!row) return;
  if (!hasContent) { row.style.display = 'none'; return; }
  const active = document.querySelector(`#picker-${layer} .variant-thumb.active`);
  const thumb  = document.getElementById('imgCurrentThumb-' + layer);
  const name   = document.getElementById('imgCurrentName-' + layer);
  const src    = active?.dataset.src || LAYER_ELS[layer]?.getAttribute?.('src') || '';
  const label  = active?.querySelector('.variant-thumb-label')?.textContent || '';
  if (thumb) thumb.src = src;
  if (name)  name.textContent = label || 'Image';
  row.style.display = '';
}

export function syncPickerVisibility(layer) {
  const picker = document.getElementById('picker-' + layer);
  if (!picker) return;
  const totalCount = picker.querySelectorAll('.variant-thumb').length;
  const es = document.getElementById('es-' + layer);
  const opacityRow = document.getElementById('opacity-row-' + layer);
  const showEmpty = totalCount === 0;
  // The variant-tile grid is internal bookkeeping only now (// it still backs persistence and "Save as template", see _currentImage
  // above) and is never shown; css/options-panel.css also forces it hidden
  // as a belt-and-braces backstop. The current-image row stands in for it.
  picker.style.display = 'none';
  if (showEmpty) {
    if (es) {
      es.style.display = '';
      _renderImageEmptyState(layer, es);
    }
  } else if (es) {
    es.style.display = 'none';
  }
  _updateImageCurrentRow(layer, !showEmpty);
  // Opacity only appears once the layer actually has content — hidden in the
  // empty state. The row markup lives in index.html; here we
  // just gate its visibility off the same has-content signal as the picker.
  if (opacityRow) opacityRow.style.display = showEmpty ? 'none' : '';
  // Fit control follows the same has-content gate, and is
  // (re)applied to the canvas element every time picker state changes so a
  // freshly-created layer, a restored one, and a normal edit all stay in sync.
  _mountFitControl(layer, showEmpty);
  _mountFilterControls(layer, showEmpty);
  _applyImageFit(layer);
  _applyImageFilters(layer);
}

// ── Image fit (Cover / Contain / Stretch) ──────────────────────────────────
// A plain "+ Add layer → Image" (and any brand-driven image
// layer built the same way in js/layers-panel.js) renders with
// width:100%;height:100% and no object-fit, which silently stretches/distorts
// any image whose aspect ratio doesn't match the canvas. Overlay already
// forces object-fit:cover in css/canvas.css so it never distorted; Header/
// Footer use height:auto (an aspect-preserving banner, not a fixed box) so
// they can't distort either and a "fit" concept doesn't apply to them without
// changing their whole layout model — excluded here rather than risking the
// default baseline for a layer type that was never actually broken.
const _FIT_EXCLUDED = new Set(['header', 'footer']);
function _isFitEligible(layer) { return !_FIT_EXCLUDED.has(layer); }

// Apply the layer's props.fit as the canvas element's object-fit, on a
// consistent full-bleed box (inset:0, 100%x100%) so cover/contain/stretch all
// have a fixed frame to fit within. No-op for header/footer (see above).
function _applyImageFit(layer) {
  if (!_isFitEligible(layer)) return;
  const el = LAYER_ELS[layer];
  if (!el) return;
  const fit = layerStore.get(layer)?.props.fit || 'cover';
  el.style.position  = 'absolute';
  el.style.inset     = '0';
  el.style.width     = '100%';
  el.style.height    = '100%';
  el.style.objectFit = fit === 'contain' ? 'contain' : fit === 'fill' ? 'fill' : 'cover';
}

export function setImageFit(layer, fit) {
  layerStore.setProps(layer, { fit });
  _applyImageFit(layer);
  scheduleAutosave();
}
export { _applyImageFit };

// ── Image filters ──────────────────────────────────────────
// A "Filters" section on every image layer's options panel: preset row (None,
// B&W, Sepia, Duotone, Vintage, Vignette) plus fine-tune sliders (brightness/
// contrast/saturation/blur). Everything is native CSS `filter`/`box-shadow` —
// no library — so it renders identically live and in every export: the
// modern-screenshot capture (js/export.js, js/export-video.js) serialises the
// #graphic subtree through an SVG foreignObject and rasterises that with the
// real browser engine, so standard CSS filters just carry over. Duotone is the
// one thing CSS alone can't do (a two-colour remap), so it's built from a
// hand-rolled SVG <feColorMatrix> + <feComponentTransfer> filter referenced via
// `filter:url(#id)` — chainable with the CSS filter functions in the same
// property. That SVG lives INSIDE #graphic (not floating elsewhere in the
// document) specifically so it travels with the captured subtree: an id
// reference to defs outside the serialised fragment would not resolve once
// modern-screenshot turns the fragment into a standalone data-URI image.
const SVG_NS = 'http://www.w3.org/2000/svg';

const _FILTER_PRESETS = [
  { id: 'none',     label: 'None' },
  { id: 'bw',        label: 'B&W' },
  { id: 'sepia',     label: 'Sepia' },
  { id: 'duotone',   label: 'Duotone' },
  { id: 'vintage',   label: 'Vintage' },
  { id: 'vignette',  label: 'Vignette' },
];

// Duotone defaults to two roles from the active brand's palette (SCHEMA.md
// §4.2) — not a hardcoded colour — so "brand duotone" means what it says
// for any brand, including one with a totally different palette.
function _defaultFilters() {
  const pal = getPalette();
  return {
    preset: 'none',
    brightness: 100, contrast: 100, saturation: 100, blur: 0,
    duotoneShadow:    pal.pageBackground || '#000000',
    duotoneHighlight: pal.accent         || '#0EA5E9',
  };
}

function _getFilters(layer) {
  return Object.assign(_defaultFilters(), layerStore.get(layer)?.props.filters || {});
}

// One shared, hidden SVG root appended to #graphic (once) holding every image
// layer's duotone <filter> def, so it is always part of whatever subtree gets
// captured for export — see the comment block above for why location matters.
function _duotoneDefsRoot() {
  let root = document.getElementById('image-filter-defs');
  if (!root) {
    root = document.createElementNS(SVG_NS, 'svg');
    root.id = 'image-filter-defs';
    root.setAttribute('aria-hidden', 'true');
    root.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;';
    root.appendChild(document.createElementNS(SVG_NS, 'defs'));
    const graphic = document.getElementById('graphic');
    if (graphic) graphic.appendChild(root);
    else document.body.appendChild(root); // defensive fallback, shouldn't happen
  }
  return root.querySelector('defs');
}

function _hexToRgb01(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '') || [];
  const n = m[1] ? parseInt(m[1], 16) : 0;
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

// Create (once) and update the per-layer duotone SVG filter: a grayscale pass
// (feColorMatrix) feeds a 2-stop lookup table per channel (feComponentTransfer)
// that maps black→shadow colour, white→highlight colour, everything between
// interpolated — the standard CSS duotone recipe.
function _updateDuotoneFilter(layer, shadowHex, highlightHex) {
  const defs = _duotoneDefsRoot();
  const id = `duotone-filter-${layer}`;
  let filt = defs.querySelector('#' + id);
  if (!filt) {
    filt = document.createElementNS(SVG_NS, 'filter');
    filt.id = id;
    filt.setAttribute('color-interpolation-filters', 'sRGB');
    const grey = document.createElementNS(SVG_NS, 'feColorMatrix');
    grey.setAttribute('type', 'matrix');
    grey.setAttribute('values', '0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0 0 0 1 0');
    const xfer = document.createElementNS(SVG_NS, 'feComponentTransfer');
    ['feFuncR', 'feFuncG', 'feFuncB'].forEach(tag => {
      const f = document.createElementNS(SVG_NS, tag);
      f.setAttribute('type', 'table');
      f.setAttribute('tableValues', '0 1');
      xfer.appendChild(f);
    });
    filt.appendChild(grey);
    filt.appendChild(xfer);
    defs.appendChild(filt);
  }
  const s = _hexToRgb01(shadowHex);
  const h = _hexToRgb01(highlightHex);
  filt.querySelector('feFuncR').setAttribute('tableValues', `${s.r} ${h.r}`);
  filt.querySelector('feFuncG').setAttribute('tableValues', `${s.g} ${h.g}`);
  filt.querySelector('feFuncB').setAttribute('tableValues', `${s.b} ${h.b}`);
  return id;
}

// Build the live CSS filter/box-shadow from a layer's saved filter state and
// apply it to the layer's canvas <img>. Inline styles (not a CSS class) so
// export.js's img→div swap (which copies `img.style.cssText` verbatim, see
// _swapImages) carries filters into every export format unmodified.
function _applyImageFilters(layer) {
  const el = LAYER_ELS[layer];
  if (!el) return;
  const f = _getFilters(layer);
  const parts = [];
  if (f.preset === 'duotone') {
    const id = _updateDuotoneFilter(layer, f.duotoneShadow, f.duotoneHighlight);
    parts.push(`url(#${id})`);
  } else if (f.preset === 'bw') {
    parts.push('grayscale(1)');
  } else if (f.preset === 'sepia') {
    parts.push('sepia(1)');
  } else if (f.preset === 'vintage') {
    parts.push('sepia(0.35) saturate(1.2) contrast(0.92) brightness(1.05)');
  } else if (f.preset === 'vignette') {
    parts.push('contrast(1.05)');
  }
  if (f.brightness !== 100) parts.push(`brightness(${f.brightness / 100})`);
  if (f.contrast   !== 100) parts.push(`contrast(${f.contrast / 100})`);
  if (f.saturation !== 100) parts.push(`saturate(${f.saturation / 100})`);
  if (f.blur > 0)           parts.push(`blur(${f.blur}px)`);
  el.style.filter = parts.length ? parts.join(' ') : '';
  // Vignette is a hand-rolled inset shadow (CSS `filter` can't darken edges
  // radially) — an inline box-shadow, so it survives the export img→div swap
  // exactly like the filter string above.
  el.style.boxShadow = f.preset === 'vignette' ? 'inset 0 0 140px 46px rgba(0,0,0,0.6)' : '';
}
export { _applyImageFilters };

function _setSliderUI(layer, prop, val, unit) {
  const input = document.getElementById(`filter-${prop}-${layer}`);
  if (input) input.value = val;
  const out = document.getElementById(`filter-${prop}-val-${layer}`);
  if (out) out.textContent = val + unit;
}

// Sync the mounted Filters block's controls (preset pills, sliders, duotone
// swatches) to the layer's current filter state, without rebuilding the DOM —
// keeps a slider drag from losing focus mid-gesture.
function _refreshFilterUI(layer) {
  const f = _getFilters(layer);
  const presetsEl = document.getElementById('filter-presets-' + layer);
  if (presetsEl) {
    presetsEl.querySelectorAll('.filter-preset-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.preset === f.preset));
  }
  const duotoneRow = document.getElementById('filter-duotone-' + layer);
  if (duotoneRow) duotoneRow.style.display = f.preset === 'duotone' ? '' : 'none';
  _setSliderUI(layer, 'brightness', f.brightness, '%');
  _setSliderUI(layer, 'contrast',   f.contrast,   '%');
  _setSliderUI(layer, 'saturation', f.saturation, '%');
  _setSliderUI(layer, 'blur',       f.blur,        'px');
  const sw  = document.getElementById('dt-shadow-' + layer);
  const swp = document.getElementById('dt-shadow-preview-' + layer);
  if (sw)  sw.value = f.duotoneShadow;
  if (swp) swp.style.background = f.duotoneShadow;
  const hl  = document.getElementById('dt-highlight-' + layer);
  const hlp = document.getElementById('dt-highlight-preview-' + layer);
  if (hl)  hl.value = f.duotoneHighlight;
  if (hlp) hlp.style.background = f.duotoneHighlight;
}
export { _refreshFilterUI as refreshImageFilterUI };

export function setImageFilterPreset(layer, preset) {
  const f = _getFilters(layer);
  f.preset = preset;
  layerStore.setProps(layer, { filters: f });
  _applyImageFilters(layer);
  _refreshFilterUI(layer);
  scheduleAutosave();
}

export function setImageFilterSlider(layer, prop, val) {
  const f = _getFilters(layer);
  f[prop] = prop === 'blur' ? parseFloat(val) : parseInt(val, 10);
  layerStore.setProps(layer, { filters: f });
  _applyImageFilters(layer);
  _setSliderUI(layer, prop, f[prop], prop === 'blur' ? 'px' : '%');
  scheduleAutosave();
}

export function setDuotoneColour(layer, which, hex) {
  const f = _getFilters(layer);
  f[which] = hex;
  layerStore.setProps(layer, { filters: f });
  _applyImageFilters(layer);
  const previewId = (which === 'duotoneShadow' ? 'dt-shadow-preview-' : 'dt-highlight-preview-') + layer;
  const prev = document.getElementById(previewId);
  if (prev) prev.style.background = hex;
  scheduleAutosave();
}

// Build (once) and refresh the Filters block for one image layer. Anchored off
// the existing `picker-<layer>` mount, same rationale as _mountFitControl:
// every static image layer (built-in or dynamically added) already has that
// node, so this works everywhere without an index.html/layers-panel.js edit.
function _mountFilterControls(layer, hideForEmpty) {
  const picker = document.getElementById('picker-' + layer);
  if (!picker) return;
  let row = document.getElementById('filters-row-' + layer);
  if (!row) {
    row = document.createElement('div');
    row.id = 'filters-row-' + layer;
    const presetBtns = _FILTER_PRESETS.map(p =>
      `<button type="button" class="filter-preset-btn" data-preset="${p.id}" onclick="setImageFilterPreset('${layer}','${p.id}')">${p.label}</button>`
    ).join('');
    const slider = (prop, label, min, max, unit) => `
      <div class="colour-angle-row">
        <span class="filter-slider-label">${label}</span>
        <input type="range" id="filter-${prop}-${layer}" min="${min}" max="${max}"
               oninput="setImageFilterSlider('${layer}','${prop}',this.value)">
        <span class="colour-angle-val" id="filter-${prop}-val-${layer}"></span>
      </div>`;
    row.innerHTML = `
      <div class="section-label">Filters</div>
      <div class="filter-preset-row" id="filter-presets-${layer}">${presetBtns}</div>
      <div class="filter-duotone-row" id="filter-duotone-${layer}" style="display:none">
        <div class="colour-row-header" style="border-top:none;padding-top:0">
          <span>Shadow</span>
          <div class="colour-row-right">
            <div class="colour-mini-swatch">
              <div class="colour-pick-preview" id="dt-shadow-preview-${layer}"></div>
              <input type="color" id="dt-shadow-${layer}" oninput="setDuotoneColour('${layer}','duotoneShadow',this.value)">
            </div>
          </div>
        </div>
        <div class="colour-row-header">
          <span>Highlight</span>
          <div class="colour-row-right">
            <div class="colour-mini-swatch">
              <div class="colour-pick-preview" id="dt-highlight-preview-${layer}"></div>
              <input type="color" id="dt-highlight-${layer}" oninput="setDuotoneColour('${layer}','duotoneHighlight',this.value)">
            </div>
          </div>
        </div>
      </div>
      ${slider('brightness', 'Brightness', 40, 160, '%')}
      ${slider('contrast',   'Contrast',   40, 160, '%')}
      ${slider('saturation', 'Saturation', 0, 200, '%')}
      ${slider('blur',       'Blur',       0, 20, 'px')}
    `;
    picker.parentNode.insertBefore(row, picker);
  }
  row.style.display = hideForEmpty ? 'none' : '';
  _refreshFilterUI(layer);
}
export { _mountFilterControls as mountImageFilterControls };

// Build (once) and refresh the Fit <select> row for one image layer, matching
// the existing "field-row" pattern used elsewhere in the options panels (see
// css/options-panel.css) so it looks native without adding new CSS. Inserted
// as a DOM node from here rather than in index.html/js/layers-panel.js markup
// — those two files' `picker-<layer>` mount
// point already exists for every static layer, built-in or dynamically added,
// so anchoring off it works for both without touching either file.
function _mountFitControl(layer, hideForEmpty) {
  if (!_isFitEligible(layer)) return;
  const picker = document.getElementById('picker-' + layer);
  if (!picker) return;
  let row = document.getElementById('fit-row-' + layer);
  if (!row) {
    row = document.createElement('div');
    row.className = 'field-row full';
    row.id = 'fit-row-' + layer;
    row.innerHTML = `
      <div class="field-wrap">
        <label for="fit-select-${layer}">Fit</label>
        <select id="fit-select-${layer}" onchange="setImageFit('${layer}', this.value)">
          <option value="cover">Cover (fill, may crop)</option>
          <option value="contain">Contain (show whole image)</option>
          <option value="fill">Stretch (fill exactly)</option>
        </select>
      </div>`;
    picker.parentNode.insertBefore(row, picker);
  }
  const sel = document.getElementById('fit-select-' + layer);
  if (sel) sel.value = layerStore.get(layer)?.props.fit || 'cover';
  row.style.display = hideForEmpty ? 'none' : '';
}

// Render the shared empty state into an image panel's mount: no options at
// all → "No images yet" + primary "Add image".
function _renderImageEmptyState(layer, mount) {
  renderEmptyState(mount, {
    icon: 'image',
    title: 'No images yet',
    tone: 'static',
    actionLabel: 'Add image',
    onAction: () => addImage(layer),
  });
}

// ── Generic layer opacity slider ──
export function setLayerOpacity(layer, val) {
  const pct = parseInt(val);
  document.getElementById('opacity-val-' + layer).textContent = pct + '%';
  layerStore.setOpacity(layer, pct);
  // Find the layer canvas element
  const el = LAYER_ELS ? LAYER_ELS[layer] : document.getElementById('layer' + layer.charAt(0).toUpperCase() + layer.slice(1));
  if (el) el.style.opacity = pct / 100;
  scheduleAutosave();
}

// Seed each static image layer's picker from the active brand's library
// (overlays / headers / footers). The variant marked active is the one the
// active template references (layer.asset), else the group's first entry.
// Runs on module load.
export function initStaticImageLayers() {
  Object.keys(STATIC_LAYER_SECTIONS).forEach(_seedStaticPicker);
  // Let the Brand Manager tell us when the brand library changed (upload /
  // rename / delete), so pickers refresh live without a reload.
  window.__onBrandLibraryChanged = _refreshAllStaticPickers;
  // Mount the Image-templates picker (choose / save / delete) into each
  // static image layer's panel, once the variant pickers above exist.
  initImageTemplatePickers();
}

// Build one static layer's picker from the active brand's library group. The
// variant marked active is the template's referenced entry, else the group's
// first entry. Every library entry shows — archive is not a thing in this
// app, so a stale archived:true left on an entry from before that
// rule no longer hides it.
function _seedStaticPicker(layer) {
  const section = STATIC_LAYER_SECTIONS[layer];
  const entries = (getLibrary()[section] || []).filter(e => !!e.file);
  const activeId = _activeAssetIdFor(layer);
  const activeEntry = entries.find(e => e.id === activeId) || entries[0] || null;
  entries.forEach(entry => {
    const src = resolvePath(entry.file);
    if (!src) return;
    const isActive = entry === activeEntry;
    _appendOptionItem(layer, src, entry.name || entry.id, isActive, null, entry.id);
  });
  syncPickerVisibility(layer);
}

// Seed the variant picker of a *dynamically created* static layer (added via
// "+ Add layer → From your brand") from one library group, marking the chosen
// entry active. Unlike _seedStaticPicker this works for any layer id (not just
// the three built-in ones) and does not consult the template. Group is one of
// backgrounds/overlays/headers/footers; only entries with a `file` are shown.
export function seedPickerForBrandGroup(layer, group, activeLibId) {
  const picker = document.getElementById('picker-' + layer);
  if (!picker) return;
  const entries = (getLibrary()[group] || []).filter(e => !!e.file);
  if (!entries.length) return;
  const activeEntry = entries.find(e => e.id === activeLibId) || entries[0];
  entries.forEach(entry => {
    const src = resolvePath(entry.file);
    if (!src) return;
    _appendOptionItem(layer, src, entry.name || entry.id, entry === activeEntry, null, entry.id);
  });
  syncPickerVisibility(layer);
}

// Rebuild every static picker from the current library, preserving the active
// variant where possible. Session-only uploads (blob: with a mediaId but no
// library entry) are kept — they are re-appended from the existing DOM first.
function _refreshAllStaticPickers() {
  Object.keys(STATIC_LAYER_SECTIONS).forEach(layer => {
    const picker = document.getElementById('picker-' + layer);
    if (!picker) return;
    const activeSrc = picker.querySelector('.variant-thumb.active')?.dataset.src || null;
    // Preserve session uploads only — variants NOT backed by a library entry
    // (no data-lib-id). Library-backed variants (including idb assets that
    // resolve to blob: URLs) are rebuilt from the manifest, so preserving them
    // here too would double them up.
    const sessionUploads = [...picker.querySelectorAll('.variant-thumb')]
      .filter(t => !t.dataset.libId)
      .map(t => ({ src: t.dataset.src, label: t.querySelector('.variant-thumb-label')?.textContent || '', mediaId: t.dataset.mediaId || null }));
    picker.innerHTML = '';
    _seedStaticPicker(layer);
    // Re-append preserved session uploads after the library entries.
    sessionUploads.forEach(u => {
      _appendOptionItem(layer, u.src, u.label, false, u.mediaId);
    });
    // Restore the previously active variant if it still exists.
    if (activeSrc) {
      const match = [...picker.querySelectorAll('.variant-thumb')].find(t => t.dataset.src === activeSrc);
      if (match) setStaticOption(layer, match);
    }
    syncPickerVisibility(layer);
  });
}

// ── Seed the non-picker brand-driven DOM (title, background colour, layer imgs) ──
// Runs BEFORE the other layer inits in app.js so downstream code (colour-layer,
// title-editor, the layer store) sees the active brand's values, not stale
// placeholders. Everything here comes from the active brand's manifest/template;
// nothing is hardcoded. See brands/SCHEMA.md.
export function seedBrandDOM() {
  // Document / top-bar title from the active template.
  const tmpl = getTemplate();
  const title = tmpl?.title || tmpl?.name || '';
  const titleEl = document.getElementById('topBarTitle');
  if (titleEl && title) titleEl.textContent = title;
  if (title) document.title = title;

  // Background layer colour: the template's background layer resolves to a
  // library background preset (kind: colour → value). Seed both the canvas
  // element and the colour-picker inputs so colour-layer.js renders it.
  const bgColour = _templateBackgroundColour();
  if (bgColour) {
    const hex = bgColour.toUpperCase();
    const bgEl = document.getElementById('layerBg');
    if (bgEl) bgEl.style.background = bgColour;
    _setColourInput('solid-color-background', 'solid-preview-background', 'solid-hex-background', bgColour, hex);
    _setColourInput('grad-color1-background', 'grad-preview1-background', 'grad-hex1-background', bgColour, hex);
  }

  // Static image layers on the canvas (overlay/header/footer) get their src
  // from the active template entry so the first paint matches the picker.
  Object.entries(STATIC_LAYER_SECTIONS).forEach(([layer, section]) => {
    const library = getLibrary();
    const entries = library[section] || [];
    const activeId = _activeAssetIdFor(layer);
    const entry = entries.find(e => e.id === activeId) || entries.find(e => !!e.file) || null;
    if (entry?.file && LAYER_ELS[layer]) LAYER_ELS[layer].src = resolvePath(entry.file);
  });
}

// The active template's background layer → its library colour preset value.
function _templateBackgroundColour() {
  const tmpl = getTemplate();
  const bgLayer = (tmpl?.layers || []).find(l => l.section === 'backgrounds' && l.asset);
  const library = getLibrary();
  const bgEntries = library.backgrounds || [];
  const entry = bgEntries.find(e => e.id === bgLayer?.asset)
             || bgEntries.find(e => e.kind === 'colour')
             || null;
  if (entry?.kind === 'colour' && entry.value) return entry.value;
  // Fall back to the palette's page background if no colour preset is referenced.
  return getPalette().pageBackground || null;
}

function _setColourInput(colorId, previewId, hexId, colour, hex) {
  const colorEl   = document.getElementById(colorId);
  const previewEl = document.getElementById(previewId);
  const hexEl     = document.getElementById(hexId);
  if (colorEl)   colorEl.value = colour;
  if (previewEl) previewEl.style.background = colour;
  if (hexEl)     hexEl.value = hex;
}

// Seed the brand-driven DOM at module-import time. This runs while app.js's
// import graph resolves — i.e. BEFORE app.js calls hydrateStoreFromDOM(), which
// reads these same colour inputs and image src attributes into the layer store.
// The app is an ES module loaded after the DOM is parsed (see the deferred
// <script type="module"> in index.html), so the elements exist here.
seedBrandDOM();

// Self-wire the promote handler (app.js's window-binding block predates this
// function and this file must not require an app.js edit; mirrors seedBrandDOM's
// self-execution above). The other static-layer handlers are wired via app.js.
window.promoteVariantToLibrary = promoteVariantToLibrary;

// Current-image row "Remove image" button — same rationale
// as promoteVariantToLibrary above: it's referenced by an inline onclick
// string built into index.html/layers-panel.js markup, so self-wire here
// rather than requiring an app.js edit.
window.clearStaticImage = clearStaticImage;

// Exposed so persistence.js can force a fresh render of this layer's template
// picker after restore re-stamps props.templateId back onto the store (the
// content replay through setStaticOption() already nulled it once as part of
// its normal "this is a user edit" behaviour).
window.mountImageTemplatePicker = mountImageTemplatePicker;

// setImageFit is called from the Fit <select>'s inline onchange (built as a
// DOM string in _mountFitControl, same pattern as the other option-tile
// buttons above), so it must exist on window like those. _applyImageFit is
// exposed too so persistence.js can re-apply a restored fit value onto the
// canvas element without this file needing an app.js wiring edit (same
// rationale as the two bindings above).
window.setImageFit = setImageFit;
window._applyImageFit = _applyImageFit;

// Filters — same rationale as the Fit bindings above: the
// preset buttons/sliders are built as inline-onclick/oninput DOM strings, and
// persistence.js needs to reapply + resync the panel on restore without an
// app.js wiring edit.
window.setImageFilterPreset = setImageFilterPreset;
window.setImageFilterSlider = setImageFilterSlider;
window.setDuotoneColour = setDuotoneColour;
window._applyImageFilters = _applyImageFilters;
window.refreshImageFilterUI = _refreshFilterUI;
