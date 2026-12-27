// Template controls for the options panels (SCHEMA.md §4.5–§4.7 / js/templates.js).
//
// Two presentation pieces share the per-type adapters defined in each layer
// module (image / colour / video / text / html):
//
//   1. A compact "Choose from template" DROPDOWN at the top of every options
//      panel. It lists the active brand's saved templates for that layer type
//      (thumbnail/swatch + name), applies the chosen one immediately (existing
//      replace semantics — the panel reflects the applied values and switches
//      sub-modes such as solid⇄gradient), and offers a per-entry trash affordance
//      (confirmed) so template deletion still has a home.
//
//   2. A single GLOBAL bookmark button in the options-panel header (top-right).
//      Outline when the selected layer's current content is NOT a saved template;
//      filled when it IS. Click to save the current panel state as a template
//      (styled name prompt), click again to unsave (confirm, layer keeps content).
//
// js/templates.js owns all storage; this module is UI only.
//
// ── The adapter (unchanged from the old grid picker) ────────────────────────
//   getCurrent()   → SYNC { templateId, hasContent }. templateId decides the
//                    bookmark's filled state + which dropdown entry reads active;
//                    hasContent decides whether there is anything to save.
//   getSaveData()  → what to persist ({ file } | { entry }); only called on save.
//   applyChosen(e) → mutate the layer/canvas to use the chosen template; return
//                    true on success (a toast fires), false/throw to abort.
//   onSaved(entry) → stamp props.templateId = entry.id (origin tracking).
//   onDeleted(id)  → detach a layer using a now-deleted template (keep content).
//   nameFor()      → optional default name for the save prompt.
//
//   Optional hooks for types whose save/delete don't route through the generic
//   templates.js service (text styles today):
//   saveEntry(name)  → persist + return the stored entry (bypasses getSaveData).
//   deleteEntry(e)   → remove the template (bypasses deleteTemplate()).
//
// The registry is keyed by LAYER ID (not the DOM node) and the live mount
// element is resolved by id on every render — so a panel that rebuilds its own
// innerHTML (the Text panel) never leaves a stale node behind.

import { listTemplates, saveTemplate, deleteTemplate, thumbnailFor } from './templates.js';
import { openConfirm } from './confirm-modal.js';

// layerId → { type, adapter, mountId }
const _byLayer = new Map();
// The layer whose adapter the header bookmark is currently bound to.
let _active = null; // { layerId, type, adapter }

function _layerIdFor(container, explicit) {
  if (explicit != null) return explicit;
  const id = container.id || '';
  return id.startsWith('tmplpicker-') ? id.slice('tmplpicker-'.length) : id;
}
function _mountElFor(layerId) {
  const rec = _byLayer.get(layerId);
  return rec && rec.mountId ? document.getElementById(rec.mountId) : null;
}

// Mount (or re-render) the "Choose from template" dropdown into `container`.
// `layerId` defaults to the container id minus its `tmplpicker-` prefix; pass it
// explicitly when one shared mount serves several layers (the HTML editor panel).
export function mountTemplatePicker(container, type, adapter = {}, layerId) {
  if (!container) return;
  const lid = _layerIdFor(container, layerId);
  _byLayer.set(lid, { type, adapter, mountId: container.id });
  _renderDropdown(lid);
  if (_active && _active.layerId === lid) syncTemplateBookmark(lid);
}
// Clearer name for new call sites; same function.
export { mountTemplatePicker as mountTemplateDropdown };

// Re-render every dropdown of a type (after a save/delete so all panels of that
// type update their list + selection), plus the header bookmark.
function _refreshAllOfType(type) {
  _byLayer.forEach((rec, layerId) => { if (rec.type === type) _renderDropdown(layerId); });
  if (_active && _active.type === type) _updateBookmark();
}
export function refreshTemplatePickersOfType(type) { _refreshAllOfType(type); }

// Re-render EVERY mounted dropdown regardless of type. Registered on a window
// hook the Brand Manager fires after any library change (rename/delete/add): the
// Manager mutates one type at a time but doesn't know which at the notify site,
// and a full refresh is cheap (only mounted panels re-render). Mirrors the
// existing decoupled `__onBrandLibraryChanged` hook (which refreshes the image
// variant thumbs) so an already-open layer panel's "Choose from template" list
// reflects the rename/delete immediately, not only after the panel re-mounts.
function refreshAllTemplatePickers() {
  _byLayer.forEach((rec, layerId) => _renderDropdown(layerId));
  if (_active) _updateBookmark();
}
window.__onBrandTemplatesChanged = refreshAllTemplatePickers;

// Tell every adapter of a type that template `id` is gone (detach layers using it).
function _notifyDeleted(type, id) {
  _byLayer.forEach((rec) => {
    if (rec.type === type && typeof rec.adapter.onDeleted === 'function') rec.adapter.onDeleted(id);
  });
}

function _el(tag, className, html) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (html != null) e.innerHTML = html;
  return e;
}
function _esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
// camelCase palette role key → "Sentence case" label, for the tint/shade group
// divider. Same transform as templates.js's own _humaniseRole
// (kept local rather than exported — it's a one-line display helper, not part
// of that module's API surface).
function _humaniseRole(key) {
  return String(key).replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()).trim();
}

const _CHEVRON = `<svg class="tmpl-dd-chevron" viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1 1l4 4 4-4"/></svg>`;
const _TRASH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 002 2h8a2 2 0 002-2l1-12M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3"/></svg>`;
const _IMG_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.25 15.75l5.16-5.16a2.25 2.25 0 013.18 0l5.16 5.16m-1.5-1.5l1.41-1.41a2.25 2.25 0 013.18 0l2.91 2.91m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5z"/></svg>`;

// ── Dropdown ────────────────────────────────────────────────────────────────
function _renderDropdown(layerId) {
  const rec = _byLayer.get(layerId);
  const container = _mountElFor(layerId);
  if (!rec || !container) return;
  const { type, adapter } = rec;
  const entries = listTemplates(type);
  const current = (typeof adapter.getCurrent === 'function') ? (adapter.getCurrent() || {}) : {};

  container.innerHTML = '';
  container.classList.add('tmpl-dd-wrap');

  const dd = _el('div', 'tmpl-dd');
  const trigger = _el('button', 'tmpl-dd-trigger',
    `<span class="tmpl-dd-trigger-label">Choose from template</span>${_CHEVRON}`);
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.onclick = (e) => { e.stopPropagation(); _toggleMenu(dd); };

  const menu = _el('div', 'tmpl-dd-menu');
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;

  if (!entries.length) {
    trigger.classList.add('is-empty');
    menu.appendChild(_el('div', 'tmpl-dd-empty', 'No saved templates yet.'));
  } else {
    // Palette tint/shade steps ride right after their parent
    // role's own colour in listPaletteAsColourTemplates()'s output — group
    // them visually with a small non-interactive divider so a role's 4 extra
    // steps read as "shades of X", not as unrelated extra colours dumped into
    // the list ("grouped sensibly" in the acceptance criteria).
    entries.forEach((entry, i) => {
      if (entry.fromScale && entries[i - 1]?.scaleOf !== entry.scaleOf) {
        menu.appendChild(_el('div', 'tmpl-dd-group-label', `${_esc(_humaniseRole(entry.scaleOf))} shades`));
      }
      menu.appendChild(_ddItem(layerId, type, adapter, entry, current));
    });
  }

  dd.appendChild(trigger);
  dd.appendChild(menu);
  container.appendChild(dd);
}

function _ddItem(layerId, type, adapter, entry, current) {
  const item = _el('div', 'tmpl-dd-item');
  item.setAttribute('role', 'option');
  item.tabIndex = 0;
  if (current.templateId && current.templateId === entry.id) item.classList.add('active');

  const swatch = _el('span', 'tmpl-dd-swatch');
  swatch.appendChild(_thumbNode(type, entry));
  const name = _el('span', 'tmpl-dd-name');
  name.textContent = entry.name || 'Untitled';
  item.appendChild(swatch);
  item.appendChild(name);

  if (_canDelete(type, entry)) {
    const del = _el('button', 'tmpl-dd-del', _TRASH);
    del.type = 'button';
    del.title = 'Delete template';
    del.setAttribute('aria-label', `Delete template ${entry.name || 'Untitled'}`);
    del.onclick = (e) => { e.stopPropagation(); _closeAllMenus(); _deleteEntry(type, entry, adapter); };
    item.appendChild(del);
  }

  const choose = () => { _closeAllMenus(); _applyEntry(layerId, type, adapter, entry); };
  item.onclick = choose;
  item.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } };
  return item;
}

// Small thumbnail node for a dropdown row (own classes so the CSS can size it
// independently of the layer element it came from).
function _thumbNode(type, entry) {
  const t = thumbnailFor(type, entry);
  if (t.kind === 'image') {
    const img = _el('img', 'tmpl-dd-thumb');
    img.src = t.src; img.alt = '';
    return img;
  }
  if (t.kind === 'colour')  { const d = _el('div', 'tmpl-dd-thumb'); d.style.background = t.value; return d; }
  if (t.kind === 'gradient'){ const d = _el('div', 'tmpl-dd-thumb'); d.style.background = t.css;  return d; }
  if (t.kind === 'text')    { const d = _el('div', 'tmpl-dd-thumb tmpl-dd-thumb-text', 'Ag'); d.style.color = t.colour; return d; }
  return _el('div', 'tmpl-dd-thumb tmpl-dd-thumb-ph', _IMG_ICON);
}

// Palette-derived colour entries are edited via the palette, not deletable here;
// text/html brand-authored entries (non `u-` ids) stay apply-only.
function _canDelete(type, entry) {
  if (entry.fromPalette) return false;
  if (type === 'text' || type === 'html') return typeof entry.id === 'string' && entry.id.startsWith('u-');
  return true;
}

// ── Open/close menu (one open at a time; outside click / Escape closes) ──────
let _openDD = null;
function _toggleMenu(dd) {
  if (_openDD === dd) { _closeAllMenus(); return; }
  _closeAllMenus();
  const menu = dd.querySelector('.tmpl-dd-menu');
  const trig = dd.querySelector('.tmpl-dd-trigger');
  if (menu) menu.hidden = false;
  if (trig) trig.setAttribute('aria-expanded', 'true');
  dd.classList.add('open');
  _openDD = dd;
}
function _closeAllMenus() {
  if (!_openDD) return;
  const menu = _openDD.querySelector('.tmpl-dd-menu');
  const trig = _openDD.querySelector('.tmpl-dd-trigger');
  if (menu) menu.hidden = true;
  if (trig) trig.setAttribute('aria-expanded', 'false');
  _openDD.classList.remove('open');
  _openDD = null;
}
document.addEventListener('click', () => _closeAllMenus());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') _closeAllMenus(); });

// ── Apply / delete ──────────────────────────────────────────────────────────
function _applyEntry(layerId, type, adapter, entry) {
  if (typeof adapter.applyChosen !== 'function') return;
  let ok = false;
  try {
    ok = adapter.applyChosen(entry) !== false;
  } catch (e) {
    console.error('[template-picker] applyChosen failed', e);
    window.toast?.("Couldn't apply that template.", 'error');
    return;
  }
  if (ok) {
    window.toast?.(`Applied "${entry.name || 'template'}"`, 'success');
    _renderDropdown(layerId);
    if (_active && _active.layerId === layerId) _updateBookmark();
  }
}

function _deleteEntry(type, entry, adapter, fromBookmark) {
  openConfirm({
    title: `Delete "${entry.name || 'this template'}"?`,
    sub: fromBookmark
      ? 'Removes this template. This layer keeps its current content.'
      : "This can't be undone. Layers using it keep their current content.",
    confirmLabel: 'Delete',
    onConfirm: async () => {
      try {
        if (typeof adapter?.deleteEntry === 'function') await adapter.deleteEntry(entry);
        else await deleteTemplate(type, entry.id);
        window.toast?.(`Deleted "${entry.name || 'template'}"`, 'success');
        _notifyDeleted(type, entry.id);
        _refreshAllOfType(type);
        _updateBookmark();
      } catch (e) {
        console.error('[template-picker] delete failed', e);
        window.toast?.("Couldn't delete that template.", 'error');
      }
    },
  });
}

// ── Global header bookmark ──────────────────────────────────────────────────
function _bookmarkEl() { return document.getElementById('optsBookmark'); }

// Bind the header bookmark to a layer (called from selectLayer). A layer with no
// registered template adapter (e.g. the bespoke Cards editor) hides the button.
export function syncTemplateBookmark(layerId) {
  const btn = _bookmarkEl();
  if (!btn) return;
  const rec = layerId != null ? _byLayer.get(layerId) : null;
  if (!rec) { _active = null; btn.style.display = 'none'; return; }
  _active = { layerId, type: rec.type, adapter: rec.adapter };
  btn.style.display = '';
  _updateBookmark();
}

function _updateBookmark() {
  const btn = _bookmarkEl();
  if (!btn || !_active) return;
  const cur = (typeof _active.adapter.getCurrent === 'function') ? (_active.adapter.getCurrent() || {}) : {};
  const saved = !!cur.templateId;
  const hasContent = cur.hasContent !== false;
  btn.classList.toggle('is-saved', saved);
  btn.disabled = !saved && !hasContent;
  btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
  btn.title = saved
    ? 'Saved as a template — click to remove'
    : (hasContent ? 'Save current as a template' : 'Nothing to save yet');
}

// Bookmark click: save when unsaved, unsave (delete + detach) when saved.
export async function toggleTemplateBookmark() {
  if (!_active) return;
  const { type, adapter } = _active;
  const cur = (typeof adapter.getCurrent === 'function') ? (adapter.getCurrent() || {}) : {};

  if (cur.templateId) {
    const entry = _findEntry(type, cur.templateId) || { id: cur.templateId, name: 'this template' };
    _deleteEntry(type, entry, adapter, /* fromBookmark */ true);
    return;
  }
  if (cur.hasContent === false) { window.toast?.('Nothing to save yet.', 'info'); return; }

  const suggested = (typeof adapter.nameFor === 'function' && adapter.nameFor()) || 'Untitled';
  const name = await _promptName({ title: 'Save as template', value: suggested, confirmLabel: 'Save' });
  if (!name) return;

  try {
    let entry;
    if (typeof adapter.saveEntry === 'function') {
      entry = await adapter.saveEntry(name);
    } else {
      const saveData = await adapter.getSaveData?.();
      // A `{ file }` shape (image) may carry sibling fields — e.g. `fit` — that
      // are also part of the panel snapshot; pass the whole object through so
      // saveTemplate() sees them, not just the file. `{ entry }` shapes (colour,
      // video) are already the exact payload to persist.
      const data = saveData && (saveData.file ? saveData : saveData.entry);
      if (!data) { window.toast?.("Couldn't read the current content.", 'error'); return; }
      entry = await saveTemplate(type, data, name);
      if (typeof adapter.onSaved === 'function') adapter.onSaved(entry);
    }
    window.toast?.(`Saved "${entry?.name || name}" as a template`, 'success');
    _refreshAllOfType(type);
    _updateBookmark();
  } catch (e) {
    console.error('[template-picker] save failed', e);
    window.toast?.(e?.message?.includes('storage') ? "Couldn't save (storage may be full)." : "Couldn't save that template.", 'error');
  }
}

function _findEntry(type, id) {
  return listTemplates(type).find(e => e.id === id) || null;
}

// ── Styled name prompt (replaces window.prompt) ─────────────────────────────
function _promptName({ title = 'Save as template', value = '', confirmLabel = 'Save' } = {}) {
  return new Promise(resolve => {
    const overlay = _el('div', 'modal-overlay tmpl-prompt-overlay');
    overlay.innerHTML = `
      <div class="modal tmpl-prompt" role="dialog" aria-modal="true" aria-label="${_esc(title)}">
        <div class="modal-title">${_esc(title)}</div>
        <input type="text" class="tmpl-prompt-input" aria-label="Template name" />
        <div class="modal-btns">
          <button class="modal-btn cancel" type="button">Cancel</button>
          <button class="modal-btn primary tmpl-prompt-ok" type="button">${_esc(confirmLabel)}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.style.display = 'flex';

    const input = overlay.querySelector('.tmpl-prompt-input');
    const okBtn = overlay.querySelector('.tmpl-prompt-ok');
    const cancelBtn = overlay.querySelector('.cancel');
    input.value = value;

    const done = (val) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(val);
    };
    const submit = () => { const v = (input.value || '').trim(); done(v || null); };
    const onKey = (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); e.stopPropagation(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
    };
    okBtn.onclick = submit;
    cancelBtn.onclick = () => done(null);
    overlay.onclick = (e) => { if (e.target === overlay) done(null); };
    document.addEventListener('keydown', onKey, true);
    input.focus();
    input.select();
  });
}

// Wire the header bookmark's inline handler.
window.toggleTemplateBookmark = toggleTemplateBookmark;
