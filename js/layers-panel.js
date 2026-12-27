// Layers panel: select, drag-reorder, visibility, duplicate, rename, add-layer
// menu, z-index sync, panel resize.
import { LAYER_ELS, ALL_LAYERS, _bgTypeMap, _gradStyleMap, state, layerStore, makeLayer } from './state.js';
import { scaleCanvas } from './canvas-zoom.js';
import { updateAddImageBtn, setLayerOpacity, handleImageFile, seedPickerForBrandGroup, syncPickerVisibility, mountImageTemplatePicker } from './static-image-layer.js';
import { applyLayerBgColour, _colourOptsHtml } from './colour-layer.js';
import { activateHtmlLayer } from './ai-html-layer.js';
import { syncTemplateBookmark } from './template-picker.js';
import { scheduleAutosave } from './persistence.js';
import { resolvePath } from './brand.js';
import { renderEmptyState } from './empty-state.js';
import { buildVideoPanelHtml, initAddedVideoPanel } from './video-layer.js';

// HTML layers that use the shared AI editor panel. The seeded 'cards' layer is
// type 'html' too but keeps its own card-field editor, so it is excluded.
function _usesAiPanel(id) {
  const l = layerStore.get(id);
  return !!l && l.type === 'html' && id !== 'cards';
}

const _layerList = document.getElementById('layerList');

// ── Layer selection ──
export function selectLayer(el) {
  document.querySelectorAll('.layer-item').forEach(li => li.classList.remove('active'));
  el.classList.add('active');
  const layer = el.dataset.layer;
  // Relocate the shared AI editor panel into this layer's opts container before
  // toggling visibility, so it shows in the right place.
  if (_usesAiPanel(layer)) activateHtmlLayer(layer);
  ALL_LAYERS.forEach(id => {
    const opts = document.getElementById(`opts-${id}`);
    if (opts) opts.style.display = id === layer ? '' : 'none';
  });
  updateAddImageBtn(layer);
  // Bind the global header bookmark to this layer's template adapter (hides it
  // for layers with no template support, e.g. the bespoke Cards editor).
  syncTemplateBookmark(layer);
}

// ── Duplicate layer ──
export function duplicateLayer(e) {
  e.stopPropagation();
  const li = e.currentTarget.closest('.layer-item');
  const id = li.dataset.layer;
  const layer = layerStore.get(id);
  // Text/effect/sticker layers carry rich per-type props (typography, particle
  // config, Lottie reference), so they duplicate through their own builder
  // (which copies the source props) rather than the generic path.
  if (layer && layer.type === 'text') {
    if (typeof window.duplicateTextLayer === 'function') window.duplicateTextLayer(id);
    return;
  }
  if (layer && layer.type === 'effect') {
    if (typeof window.duplicateEffectLayer === 'function') window.duplicateEffectLayer(id);
    return;
  }
  if (layer && layer.type === 'sticker') {
    if (typeof window.duplicateStickerLayer === 'function') window.duplicateStickerLayer(id);
    return;
  }
  // Audio layer: own builder too (js/audio-layer.js).
  if (layer && layer.type === 'audio') {
    if (typeof window.duplicateAudioLayer === 'function') window.duplicateAudioLayer(id);
    return;
  }
  // The seeded 'cards' layer is a one-off deal-card grid with its own bespoke
  // token/field editor (js/config/render-defaults.js + js/static-image-layer.js),
  // not a generic HTML layer — there is no second copy of that editor to wire
  // up. Duplicating it used to silently create a blank generic "HTML N" layer
  // with an empty AI panel (wrong name, wrong content, wrong editor). Rather
  // than hand back a broken half-copy, say so.
  if (id === 'cards') {
    window.toast?.('The Cards layer is a one-off component and can\'t be duplicated. Use "+ Add layer" to add another HTML component instead.', 'info');
    return;
  }
  const badge = li.querySelector('.layer-badge')?.textContent.trim().toLowerCase();
  const type = badge === 'html' ? 'html' : badge === 'colour' ? 'colour' : badge === 'video' ? 'video' : 'static';
  const srcOpacity = layer?.opacity;
  addLayer(type);
  // Carry the source layer's opacity onto the freshly-created duplicate so the
  // opacity setting survives duplication (the new layer is now at the top).
  if (srcOpacity != null && srcOpacity !== 100) {
    const dup = layerStore.all()[0];
    if (dup) {
      layerStore.setOpacity(dup.id, srcOpacity);
      const el = LAYER_ELS[dup.id];
      if (el) el.style.opacity = srcOpacity / 100;
      const slider  = document.querySelector(`#opts-${dup.id} input[type="range"][oninput*="setLayerOpacity"]`);
      const readout = document.getElementById('opacity-val-' + dup.id);
      if (slider)  slider.value = srcOpacity;
      if (readout) readout.textContent = srcOpacity + '%';
      // HTML layers share one editor panel — resync its opacity row to the dup.
      if (dup.type === 'html') {
        const hSlider  = document.getElementById('opacity-input-html');
        const hReadout = document.getElementById('opacity-val-html');
        if (hSlider)  hSlider.value = srcOpacity;
        if (hReadout) hReadout.textContent = srcOpacity + '%';
      }
    }
  }
}

// ── Visibility toggle ──
export function toggleVis(e, layerId) {
  e.stopPropagation();
  const btn    = e.currentTarget;
  const isHide = btn.classList.toggle('hidden');
  // Store is the source of truth; the DOM below renders it.
  layerStore.setVisible(layerId, !isHide);
  const el = LAYER_ELS[layerId];
  btn.querySelector('.eye-on').style.display  = isHide ? 'none' : '';
  btn.querySelector('.eye-off').style.display = isHide ? ''     : 'none';
  if (el) el.style.visibility = isHide ? 'hidden' : '';
  updateCanvasEmptyState();
  if (layerStore.get(layerId)?.type === 'video') window._updateVideoControls?.(layerId);
  scheduleAutosave();
}

export function updateCanvasEmptyState() {
  // No layers at all (a blank project, or everything deleted) → dashed
  // light-grey outline at the format's dimensions with the shared empty-state
  // component centred inside, offering "Add layer".
  const noLayers = layerStore.all().length === 0;
  document.getElementById('graphic')?.classList.toggle('canvas-empty', noLayers);
  document.getElementById('canvasNoLayers')?.classList.toggle('visible', noLayers);
  // Layers exist but every one is hidden → the quieter "No layers are visible".
  // Audio layers have no visual presence on the canvas at
  // all, so whether one is "visible" per its own toggle can't make this check
  // true or false — excluded, otherwise an audio layer left visible while
  // every real graphic layer is hidden would wrongly suppress this notice.
  const visualEntries = Object.entries(LAYER_ELS).filter(([id]) => layerStore.get(id)?.type !== 'audio');
  const allHidden = !noLayers && visualEntries.length > 0 &&
    visualEntries.every(([, el]) => el && el.style.visibility === 'hidden');
  document.getElementById('canvasAllHidden').classList.toggle('visible', allHidden);
}

// ── Drag-to-reorder (pointer events, smooth CSS transitions) ──
export function initLayerItem(item) {
  const nameSpan = item.querySelector('.layer-name');
  if (nameSpan) {
    nameSpan.addEventListener('dblclick', e => {
      e.stopPropagation();
      startLayerRename(item);
    });
  }

  item.addEventListener('mousedown', e => {
    if (e.target.closest('.layer-vis') || e.target.closest('.layer-dup') || e.target.closest('.layer-del')) return;
    if (item.dataset.renaming) return;
    e.preventDefault();

    const startX = e.clientX, startY = e.clientY;
    const THRESHOLD = 5;
    let isDrag = false;

    function onMoveCheck(ev) {
      if (Math.abs(ev.clientX - startX) > THRESHOLD || Math.abs(ev.clientY - startY) > THRESHOLD) {
        document.removeEventListener('mousemove', onMoveCheck);
        document.removeEventListener('mouseup',   onUpCheck);
        isDrag = true;
        startDrag(e, item);
      }
    }

    function onUpCheck() {
      document.removeEventListener('mousemove', onMoveCheck);
      document.removeEventListener('mouseup',   onUpCheck);
      if (!isDrag) selectLayer(item);
    }

    document.addEventListener('mousemove', onMoveCheck);
    document.addEventListener('mouseup',   onUpCheck);
  });
}

function startDrag(e, item) {
    const items    = [..._layerList.querySelectorAll('.layer-item')];
    const dragIdx  = items.indexOf(item);
    const rects    = items.map(el => el.getBoundingClientRect());
    const dragRect = rects[dragIdx];
    const slotH    = dragRect.height + 3; // height + gap

    // Floating clone that follows cursor
    const clone = item.cloneNode(true);
    Object.assign(clone.style, {
      position:      'fixed',
      left:          dragRect.left + 'px',
      top:           dragRect.top  + 'px',
      width:         dragRect.width + 'px',
      margin:        '0',
      zIndex:        '9999',
      pointerEvents: 'none',
      background:    'rgba(25,18,48,0.97)',
      border:        '1px solid rgba(14,165,233,0.5)',
      boxShadow:     '0 12px 40px rgba(0,0,0,0.6)',
      borderRadius:  '9px',
      opacity:       '0.97',
      transition:    'none',
    });
    document.body.appendChild(clone);

    // Ghost: hide original but keep its space in the list
    item.style.opacity       = '0';
    item.style.pointerEvents = 'none';

    // Arm smooth shift transitions on siblings
    items.forEach((el, i) => {
      if (i !== dragIdx) {
        el.style.transition = 'transform 0.18s cubic-bezier(0.25, 0.46, 0.45, 0.94)';
      }
    });

    let currentIdx = dragIdx;

    function getTargetIdx(mouseY) {
      for (let i = 0; i < items.length; i++) {
        if (i === dragIdx) continue;
        if (mouseY < rects[i].top + rects[i].height / 2) return i;
      }
      return items.length - 1;
    }

    function shiftSiblings(targetIdx) {
      items.forEach((el, i) => {
        if (i === dragIdx) return;
        let shift = 0;
        if (dragIdx < targetIdx && i > dragIdx && i <= targetIdx) shift = -slotH;
        if (dragIdx > targetIdx && i >= targetIdx && i < dragIdx) shift =  slotH;
        el.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    }

    function onMove(ev) {
      // Move clone with cursor
      clone.style.top = (dragRect.top + ev.clientY - e.clientY) + 'px';

      const newIdx = getTargetIdx(ev.clientY);
      if (newIdx !== currentIdx) {
        currentIdx = newIdx;
        shiftSiblings(currentIdx);
      }
    }

    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);

      clone.remove();

      // Clear transitions and transforms before DOM reorder
      items.forEach(el => {
        el.style.transition = '';
        el.style.transform  = '';
      });
      item.style.opacity       = '';
      item.style.pointerEvents = '';

      // Commit reorder
      if (currentIdx !== dragIdx) {
        const ref = currentIdx > dragIdx
          ? items[currentIdx].nextSibling
          : items[currentIdx];
        _layerList.insertBefore(item, ref);
        applyZIndexes();
        syncStoreOrder();
      }
    }

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup',   onUp);
}

export function initDrag() {
  _layerList.querySelectorAll('.layer-item').forEach(initLayerItem);
}

export function applyZIndexes() {
  const items = [...document.querySelectorAll('.layer-item')];
  items.forEach((item, i) => {
    const el = LAYER_ELS[item.dataset.layer];
    if (el) el.style.zIndex = items.length - i;
  });
}

// Reflect the current DOM list order (top-to-bottom) into the store.
export function syncStoreOrder() {
  const ids = [...document.querySelectorAll('#layerList .layer-item')].map(li => li.dataset.layer);
  layerStore.reorder(ids);
  scheduleAutosave();
}

// ── Panel resize ──
function initResize(handleId, panelId, side) {
  const handle = document.getElementById(handleId);
  const panel  = document.getElementById(panelId);
  const main   = document.getElementById('mainArea');

  handle.addEventListener('mousedown', e => {
    e.preventDefault();
    handle.classList.add('resizing');
    document.body.style.cursor    = 'col-resize';
    document.body.style.userSelect = 'none';
    // Freeze pointer events on canvas so it doesn't interfere
    main.style.pointerEvents = 'none';

    const startX = e.clientX;
    const startW = panel.offsetWidth;
    let   rafId  = null;
    let   lastX  = startX;

    const onMove = e => {
      lastX = e.clientX;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const dx   = side === 'left' ? lastX - startX : startX - lastX;
        const newW = Math.max(180, Math.min(500, startW + dx));
        panel.style.width    = newW + 'px';
        panel.style.minWidth = '0';
        scaleCanvas();
      });
    };

    const onUp = () => {
      if (rafId) cancelAnimationFrame(rafId);
      handle.classList.remove('resizing');
      document.body.style.cursor     = '';
      document.body.style.userSelect = '';
      main.style.pointerEvents       = '';
      scaleCanvas();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

// ── Layer rename ──
export function startLayerRename(li) {
  if (li.dataset.renaming) return;
  const nameSpan = li.querySelector('.layer-name');
  const original = nameSpan.textContent;
  li.dataset.renaming = '1';

  nameSpan.contentEditable = 'true';
  nameSpan.classList.add('renaming');
  nameSpan.focus();

  // Select all text
  const range = document.createRange();
  range.selectNodeContents(nameSpan);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  function finish(save) {
    if (!li.dataset.renaming) return;
    nameSpan.removeEventListener('keydown', onKey);
    nameSpan.removeEventListener('blur', onBlur);
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    const val = nameSpan.textContent.trim();
    nameSpan.contentEditable = 'false';
    nameSpan.classList.remove('renaming');
    const finalName = (save && val) ? val : original;
    nameSpan.textContent = finalName;
    layerStore.setName(li.dataset.layer, finalName);
    delete li.dataset.renaming;
  }

  function onKey(e) {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    e.stopPropagation();
  }
  function onBlur() { finish(true); }
  // Deactivate on a press ANYWHERE outside the name field.
  // blur alone is not enough: most app surfaces call preventDefault() on
  // mousedown (canvas pan, layer drag, panel resize), which stops the focus
  // change so blur never fires. pointerdown in the capture phase sees every
  // press first, regardless of what the target does with the event, and does
  // not swallow the click — the press still performs its normal action.
  // Commit what's typed (finish(true) falls back to the original name when
  // the field is empty or unchanged).
  function onDocPointerDown(e) {
    if (nameSpan.contains(e.target)) return;
    finish(true);
  }

  nameSpan.addEventListener('keydown', onKey);
  nameSpan.addEventListener('blur', onBlur);
  document.addEventListener('pointerdown', onDocPointerDown, true);
  nameSpan.addEventListener('mousedown', e => e.stopPropagation());
}

// ── Add layer menu ──
// The "From your brand" section is rendered on open by a hook registered from
// js/add-layer-menu.js (kept as a hook to avoid a circular import between the
// two modules).
let _onMenuOpen = null;
export function setAddMenuOpenHook(fn) { _onMenuOpen = fn; }

export function toggleLayerMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById('layerAddMenu');
  const isOpening = menu.style.display === 'none';
  if (isOpening && typeof _onMenuOpen === 'function') { try { _onMenuOpen(); } catch (err) { console.error('[add-layer] render brand section', err); } }
  menu.style.display = isOpening ? '' : 'none';
  const btn = document.getElementById('btnAddLayer');
  btn.querySelector('.icon-plus').style.display  = isOpening ? 'none' : '';
  btn.querySelector('.icon-close').style.display = isOpening ? '' : 'none';
}

// Add a new layer.
//   type  : 'static' | 'colour' | 'video' | 'html'  (Text handled in text-layer.js)
//   opts  : optional configuration for brand-driven "Add layer" entries —
//           { name, props, rename:false, brandGroup, brandImage:{src,label},
//             brandColour:{solid|gradient…} }. When omitted the layer is a blank
//           one and the inline-rename affordance opens (the historical behaviour).
//           Restore/rebuild callers (js/persistence.js) also pass { id, select }:
//           `id` reuses a saved layer's identity (its props, DOM element ids and
//           template links all key off it) instead of minting a fresh one, and
//           `select:false` rebuilds the layer without stealing selection or
//           moving the shared HTML editor panel.
export function addLayer(type, opts = {}) {
  document.getElementById('layerAddMenu').style.display = 'none';
  _resetAddLayerBtn();
  // Text/effect/sticker layers each own a dedicated builder (js/text-layer.js,
  // js/effect-layer.js, js/sticker-layer.js) — delegate to it so this generic
  // path stays focused on the image/colour/video/html types.
  if (type === 'text') {
    if (typeof window.addTextLayer === 'function') window.addTextLayer(opts);
    updateCanvasEmptyState();
    return;
  }
  if (type === 'effect') {
    if (typeof window.addEffectLayer === 'function') window.addEffectLayer(opts);
    updateCanvasEmptyState();
    return;
  }
  if (type === 'sticker') {
    if (typeof window.addStickerLayer === 'function') window.addStickerLayer(opts);
    updateCanvasEmptyState();
    return;
  }
  // Audio layer: own builder too (js/audio-layer.js) — no
  // visual presence on the canvas, so it never reaches the graphic/opts-panel
  // building below.
  if (type === 'audio') {
    if (typeof window.addAudioLayer === 'function') window.addAudioLayer(opts);
    updateCanvasEmptyState();
    return;
  }
  // A restore/rebuild caller passes an explicit id so the reconstructed layer
  // keeps its saved identity. Keep the add-counter ahead of any restored
  // newlayer<N> id so a later blank "+ Add layer" can't mint a colliding id.
  let id;
  if (opts.id) {
    id = opts.id;
    const _n = /^newlayer(\d+)$/.exec(id);
    if (_n) state._layerCounter = Math.max(state._layerCounter, parseInt(_n[1], 10));
  } else {
    state._layerCounter++;
    id = `newlayer${state._layerCounter}`;
  }
  const name = opts.name || (type === 'html' ? `HTML ${state._layerCounter}` : type === 'colour' ? `Colour ${state._layerCounter}` : type === 'video' ? `Video ${state._layerCounter}` : `Image ${state._layerCounter}`);

  // Register the layer in the store first — the DOM built below renders it.
  // New layers are inserted at the top of the list (atTop=true).
  const storeLayer = makeLayer(id, type, name);
  if (type === 'colour') { storeLayer.props.solid = storeLayer.props.gradFrom = '#3730a3'; }
  if (opts.props) Object.assign(storeLayer.props, opts.props);
  layerStore.add(storeLayer, /* atTop */ true);

  // Graphic element. HTML layers now render into a sandboxed iframe (same as
  // the built-in Cards 2 layer) — no more raw-innerHTML <div>.
  const graphic = document.getElementById('graphic');
  const el = type === 'static' ? document.createElement('img')
           : type === 'video'  ? document.createElement('video')
           : type === 'html'   ? document.createElement('iframe')
           : document.createElement('div');
  el.id = 'layer-' + id;
  if (type === 'video') {
    // Paused-by-default, muted, poster-frame-on-load — matches the built-in
    // video layer exactly, now that added video layers get
    // the same rich transport controls instead of a silent autoplay loop.
    el.muted = true; el.loop = true;
    el.setAttribute('playsinline', '');
    el.setAttribute('preload', 'auto');
    el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;visibility:hidden;';
  } else if (type === 'html') {
    // Sandboxed iframe (allow-scripts only, matching the built-in Cards layer).
    el.setAttribute('scrolling', 'no');
    el.setAttribute('sandbox', 'allow-scripts');
    el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:none;display:block;';
  } else {
    el.style.cssText = type === 'colour'
      ? 'position:absolute;inset:0;width:100%;height:100%;background:#3730a3;'
      : 'position:absolute;inset:0;width:100%;height:100%;';
  }
  graphic.appendChild(el);
  LAYER_ELS[id] = el;
  ALL_LAYERS.push(id);

  // Opts panel
  const optsDiv = document.createElement('div');
  optsDiv.id = 'opts-' + id;
  optsDiv.style.display = 'none';
  const imgIconPath = `<path d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"/>`;
  const plusIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v15m7.5-7.5h-15"/></svg>`;
  if (type === 'static') {
    // Empty state, opacity gating and thumbnails match the built-in image
    // layers: the es-mount below is filled by the shared
    // empty-state component (js/empty-state.js) via syncPickerVisibility(),
    // which also hides the opacity row until an image exists. No hand-rolled
    // empty markup here any more, so a blank added image layer looks and
    // behaves exactly like Overlay/Header/Footer.
    optsDiv.innerHTML = `
      <!-- Choose from template dropdown (js/template-picker.js). -->
      <div class="template-picker-mount" id="tmplpicker-${id}"></div>
      <!-- Current image — mirrors the built-in Overlay/
           Header/Footer panels in index.html: thumbnail + name of the image
           actually on the canvas, with replace/remove affordances, instead
           of a browsable variant-tile list. Shown/hidden and kept in sync by
           syncPickerVisibility() in js/static-image-layer.js. -->
      <div class="img-current-info" id="imgCurrent-${id}" style="display:none">
        <div class="img-current-preview"><img id="imgCurrentThumb-${id}" alt=""></div>
        <span class="img-current-name" id="imgCurrentName-${id}"></span>
        <button class="img-current-btn" onclick="addImage('${id}')" title="Replace image" aria-label="Replace image">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99"/></svg>
        </button>
        <button class="img-current-btn img-current-btn-danger" onclick="clearStaticImage('${id}', event)" title="Remove image" aria-label="Remove image">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>
      <div class="opacity-row" id="opacity-row-${id}" style="display:none">
        <div class="field-row">
          <label>Opacity</label>
          <span class="opacity-val" id="opacity-val-${id}">100%</span>
        </div>
        <input type="range" min="0" max="100" value="100"
               oninput="setLayerOpacity('${id}', this.value)"
               style="width:100%; accent-color: rgba(14,165,233,0.9); margin: 4px 0 12px;">
      </div>
      <div class="es-mount" id="es-${id}" style="min-height:260px"></div>
      <div class="variant-picker" id="picker-${id}" style="display:none"></div>
      <input type="file" id="file-${id}" accept="image/*" style="display:none" onchange="handleImageFile('${id}', this)">`;
  } else if (type === 'colour') {
    optsDiv.innerHTML = _colourOptsHtml(id, '#3730a3');
    _bgTypeMap[id]    = 'solid';
    _gradStyleMap[id] = 'linear';
  } else if (type === 'video') {
    // Full rich panel (playlist, Pexels/Pixabay tabs, template picker,
    // transport controls) replaced the old upload-only stub
    // so an added video layer matches the built-in one exactly.
    optsDiv.innerHTML = buildVideoPanelHtml(id);
  } else {
    // HTML layers share the single AI editor panel; it is moved in on select
    // (see activateHtmlLayer). Leave the opts container empty here.
    optsDiv.innerHTML = '';
  }
  document.getElementById('optsBody').appendChild(optsDiv);

  // Paint the shared empty state + gate the opacity row for a blank image layer.
  // A brand-seeded image layer re-runs this after its picker
  // is filled below, flipping to the picker + opacity view.
  if (type === 'static') syncPickerVisibility(id);
  // Mount the "Choose from template" dropdown + header bookmark
  // (a +-added image layer gets the same picker the built-in
  // overlay/header/footer layers have).
  if (type === 'static') mountImageTemplatePicker(id);
  // Wire the added video layer's panel (key notices, template picker, canvas
  // playback events, empty-state paint).
  if (type === 'video') initAddedVideoPanel(id);

  // Layer list item
  const iconClass  = type === 'static' ? 'icon-static' : type === 'colour' ? 'icon-colour' : type === 'video' ? 'icon-video' : 'icon-html';
  const badgeClass = type === 'static' ? 'badge-static' : type === 'colour' ? 'badge-colour' : type === 'video' ? 'badge-video' : 'badge-html';
  const badgeText  = type === 'static' ? 'Image' : type === 'colour' ? 'Colour' : type === 'video' ? 'Video' : 'HTML';
  const colourIconPath = `<path d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42"/>`;
  const iconSvg    = type === 'static'
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${imgIconPath}</svg>`
    : type === 'colour'
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${colourIconPath}</svg>`
    : type === 'video'
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25h-9A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M17.25 6.75L22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3l-4.5 16.5"/></svg>`;
  const eyeOn  = `<svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>`;
  const eyeOff = `<svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="display:none"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/></svg>`;
  const dupSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;

  const li = document.createElement('li');
  li.className = 'layer-item';
  li.dataset.layer = id;
  li.innerHTML = `
    <span class="layer-icon ${iconClass}">${iconSvg}</span>
    <div class="layer-info">
      <span class="layer-name">${name}</span>
      <span class="layer-badge ${badgeClass}">${badgeText}</span>
    </div>
    <div class="layer-actions">
      <button class="layer-del" title="Delete layer" onclick="openLayerDeleteModal(event,'${id}')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>
      </button>
      <button class="layer-dup" title="Duplicate layer" onclick="duplicateLayer(event)">${dupSvg}</button>
      <button class="layer-vis" title="Toggle visibility" onclick="toggleVis(event,'${id}')">${eyeOn}${eyeOff}</button>
    </div>`;

  _layerList.insertBefore(li, _layerList.firstChild);
  initLayerItem(li);
  applyZIndexes();

  // ── Brand-driven configuration (from the "+ Add layer → From your brand"
  //    section). A brand entry pre-fills the new layer so it lands ready-made:
  //    an image variant already active in its picker, or a colour/gradient
  //    preset already applied to the colour controls. Blank layers skip all of
  //    this and open the inline-rename affordance as before.
  if (type === 'static' && opts.brandImage) {
    const el = LAYER_ELS[id];
    if (el && el.setAttribute) el.setAttribute('src', opts.brandImage.src);
    // Seed the variant picker from the whole brand group so the user can swap
    // to a sibling asset, with the chosen one active. Falls back to a single
    // entry when the group can't be resolved.
    seedPickerForBrandGroup(id, opts.brandGroup, opts.brandImage.libId);
    layerStore.setProps(id, { src: opts.brandImage.src, activeSrc: opts.brandImage.src });
  }
  if (type === 'colour' && opts.brandColour) {
    _applyBrandColourPreset(id, opts.brandColour);
  }

  syncStoreOrder();
  updateCanvasEmptyState();
  // Colour layers mount their template-picker adapter (js/template-picker.js's
  // _byLayer registry) as a side effect of applyLayerBgColour — this must run
  // BEFORE selectLayer below, whose syncTemplateBookmark(id) call only shows
  // the header bookmark for a layer already in that registry. Getting this
  // backwards left a freshly-added colour layer's bookmark hidden until the
  // user clicked away and back.
  if (type === 'colour') applyLayerBgColour(id);
  // Restore rebuilds layers quietly (opts.select === false): no selection change,
  // no shared-HTML-panel move. Interactive adds still auto-select the new layer.
  if (opts.select !== false) selectLayer(li);
  // Only offer inline rename for blank layers; brand entries are named already.
  if (opts.rename !== false && !opts.name) startLayerRename(li);
}

// Reset the + button glyph after the menu closes (mirrors toggleLayerMenu).
function _resetAddLayerBtn() {
  const btn = document.getElementById('btnAddLayer');
  if (!btn) return;
  const plus = btn.querySelector('.icon-plus'), close = btn.querySelector('.icon-close');
  if (plus)  plus.style.display  = '';
  if (close) close.style.display = 'none';
}

// Seed a freshly-created colour layer's controls from a brand background preset
// (kind: colour | gradient — SCHEMA.md §4.5), then render it. The colour panel
// reads its inputs, so we write the inputs and let applyLayerBgColour() (called
// by addLayer after this) push them onto the canvas + store.
function _applyBrandColourPreset(id, preset) {
  if (preset.kind === 'gradient' && preset.gradient) {
    const g = preset.gradient;
    _bgTypeMap[id]    = 'gradient';
    _gradStyleMap[id] = g.style === 'radial' ? 'radial' : 'linear';
    const set = (el, v) => { const n = document.getElementById(el); if (n) n.value = v; };
    set('grad-color1-' + id, g.from); set('grad-hex1-' + id, (g.from || '').toUpperCase());
    set('grad-color2-' + id, g.to);   set('grad-hex2-' + id, (g.to   || '').toUpperCase());
    set('grad-angle-' + id, g.angle != null ? String(g.angle) : '135');
    const av = document.getElementById('grad-angle-val-' + id);
    if (av) av.textContent = (g.angle != null ? g.angle : 135) + '°';
    // Reflect the toggle + control visibility for the gradient path.
    document.getElementById('type-solid-' + id)?.classList.remove('active');
    document.getElementById('type-gradient-' + id)?.classList.add('active');
    const sc = document.getElementById('solid-controls-' + id);
    const gc = document.getElementById('gradient-controls-' + id);
    if (sc) sc.style.display = 'none';
    if (gc) gc.style.display = '';
    const angleRow = document.getElementById('grad-angle-row-' + id);
    if (angleRow) angleRow.style.display = (g.style === 'radial') ? 'none' : '';
    document.getElementById('grad-linear-' + id)?.classList.toggle('active', g.style !== 'radial');
    document.getElementById('grad-radial-' + id)?.classList.toggle('active', g.style === 'radial');
  } else if (preset.value) {
    _bgTypeMap[id] = 'solid';
    const set = (el, v) => { const n = document.getElementById(el); if (n) n.value = v; };
    set('solid-color-' + id, preset.value);
    set('solid-hex-' + id, (preset.value || '').toUpperCase());
    const prev = document.getElementById('solid-preview-' + id);
    if (prev) prev.style.background = preset.value;
  }
}

export function setLayerHTML(id, html) {
  // Store holds the content; the sandboxed iframe renders it via srcdoc.
  layerStore.setProps(id, { content: html });
  const el = LAYER_ELS[id];
  if (el && el.tagName === 'IFRAME') el.srcdoc = html;
}

// Self-executing setup on load.
export function initLayersPanel() {
  initDrag();
  applyZIndexes();
  initResize('leftResize',  'leftPanel',  'left');
  initResize('rightResize', 'rightPanel', 'right');

  // Canvas empty state: the shared empty-state component,
  // centred on the canvas whenever the project has no layers. Its action
  // opens the same + Add layer menu as the button in the Layers panel.
  renderEmptyState('canvasNoLayers', {
    icon: '<path d="M12 2l9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 17l9 5 9-5"/>',
    title: 'No layers yet',
    sub: 'Add a layer to start building this graphic.',
    actionLabel: 'Add layer',
    tone: 'neutral',
    onAction: e => {
      // Stop this click reaching the document listener that closes the menu
      // we are about to open.
      e.stopPropagation();
      document.getElementById('btnAddLayer')?.click();
    },
  });
  updateCanvasEmptyState();

  // Close add-layer menu on any outside click
  document.addEventListener('click', () => {
    document.getElementById('layerAddMenu').style.display = 'none';
    const btn = document.getElementById('btnAddLayer');
    btn.querySelector('.icon-plus').style.display  = '';
    btn.querySelector('.icon-close').style.display = 'none';
  });
}
