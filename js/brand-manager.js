// Brand Manager — a large modal for viewing and managing the active brand and
// switching between brands. This is a NEW area. It is a UI over
// the brand data model (brands/SCHEMA.md, js/brand.js). The asset-variant task
// layered upload/rename/delete onto the library grids this file
// builds; a later hygiene pass extended hover rename +
// delete (trash icon, with tooltips) to every tile type and removed the
// archive concept entirely — archive is not a thing in this app.
//
// It is loaded as its own <script type="module"> from index.html (app.js does
// not import it), so it self-wires its inline handlers to window and self-inits
// at import time, mirroring how js/brand.js bootstraps.
//
// Persistence model (documented in the modal footer): brands live as files on
// disk, which the browser cannot write. In-app changes go to an IndexedDB
// overlay merged over the file manifest at load; "Export brand" downloads the
// merged brand.json so the user can commit it back to the folder.

import {
  brandRegistry, activeBrandId, setActiveBrand,
  brandName, brandDisplayName, brandDescription,
  getPalette, getFonts, getLogos, getLogoPath,
  getLibrary, getLibrarySection, getTextStyles, resolvePath, exportManifestJSON,
  addLibraryAsset, renameLogo, deleteLogo, deleteLibraryEntry, renameLibraryEntry,
  getExtrasGroups, addExtrasGroup, renameExtrasGroup, deleteExtrasGroup,
  getExtraFonts, addExtraFont, deleteExtraFont,
  exportBrandAssets,
} from './brand.js';
import { getComponent, getComponents, loadComponentHtml } from './brand.js';
import { listTemplates, thumbnailFor, renameTemplate, deleteTemplate, paletteTintShadeSteps } from './templates.js';
import { openConfirm } from './confirm-modal.js';
import { LAYER_STORE } from './state.js';
import { renderEmptyState } from './empty-state.js';

// The library groups that support UPLOAD in this task. The four old image
// categories (backgrounds/overlays/headers/footers) are now the single merged
// `image` pool (js/templates.js listTemplates('image')); only it has an
// "Upload" button — there is no create-from-scratch UI for the other types,
// so their tiles only appear once something elsewhere calls saveTemplate /
// saveComponent, or (for text styles / logos) are authored in the brand
// manifest. Rename + delete, by contrast, apply to EVERY tile type below
// (see _tileActionsHTML) — this set only gates the upload toolbar.
const MANAGED_IMAGE_GROUPS = new Set(['image']);

// Let other modules (the layer pickers) refresh their variants when the brand
// library changes here, without a reload. Set by static-image-layer.js.
function _notifyLibraryChanged() {
  if (typeof window.__onBrandLibraryChanged === 'function') {
    try { window.__onBrandLibraryChanged(); } catch (e) { /* non-fatal */ }
  }
  // Also live-refresh every open layer panel's "Choose from template" dropdown
  // (js/template-picker.js) so a rename/delete/add here shows in the dropdown
  // lists too, not just the image variant thumbs above.
  if (typeof window.__onBrandTemplatesChanged === 'function') {
    try { window.__onBrandTemplatesChanged(); } catch (e) { /* non-fatal */ }
  }
}

// Human labels for palette role keys: camelCase → "Sentence case".
function _humaniseRole(key) {
  return key
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, c => c.toUpperCase())
    .trim();
}

function _escape(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Library tab definitions (order shown to the user) ──
// Tabs match LAYER TYPES (js/templates.js TEMPLATE_TYPES) plus two asset
// homes: Fonts (brand font specimens + text-style presets) and Extras (asset
// groups that don't fit a layer-type tab — Logos is the first group). There
// is no Overview tab: brand identity (name/description) lives in the Manager
// header next to the switcher (see _renderSwitcher), and every other
// Overview section moved into the tab that now owns its data (palette →
// Colour, fonts → Fonts, logos → Extras).
// templateType: the js/templates.js type key this tab reads via
// listTemplates()/thumbnailFor(), where applicable (image/colour/video).
const LIBRARY_TABS = [
  { id: 'image',      label: 'Image',  templateType: 'image' },
  { id: 'colour',     label: 'Colour', templateType: 'colour' },
  { id: 'video',      label: 'Video',  templateType: 'video' },
  // Audio: reads listTemplates('audio') through the shared
  // per-type service, same as Colour/Video (folded in from a direct-brand.js
  // path — see js/audio-layer.js's file header).
  { id: 'audio',      label: 'Audio' },
  // Effects: saved particle-overlay configurations
  // (js/effect-layer.js). Its own tab rather than folded into Colour — an
  // effect preset isn't a fill an image/colour/video layer could ever use,
  // so nesting it under Colour would misdescribe what it's for; a dedicated
  // tab keeps the "one tab per layer type with saveable templates" pattern
  // Colour/Video/Audio already establish, and stays equally discoverable.
  { id: 'effect',     label: 'Effects', templateType: 'effect' },
  { id: 'components', label: 'HTML' },
  { id: 'textStyles', label: 'Fonts' },
  { id: 'extras',     label: 'Extras' },
];

let _activeTab = 'image';

// ── Build the modal shell once, lazily, and append to <body> ──
function _ensureModal() {
  let overlay = document.getElementById('brandModal');
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'brandModal';
  overlay.className = 'modal-overlay bm-overlay';
  overlay.style.display = 'none';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeBrandManager(); });

  const panel = document.createElement('div');
  panel.className = 'bm-panel';
  panel.id = 'brandPanel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'bmTitle');
  panel.addEventListener('click', (e) => e.stopPropagation());

  panel.innerHTML = `
    <div class="bm-header">
      <div class="bm-header-left">
        <div class="bm-identity" id="bmIdentity"></div>
        <div class="bm-switcher" id="bmSwitcher"></div>
      </div>
      <button class="bm-close" id="bmClose" title="Close" aria-label="Close">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="bm-tabs" id="bmTabs" role="tablist"></div>
    <div class="bm-body" id="bmBody"></div>
    <div class="bm-footer">
      <p class="bm-footer-note">
        Brands are files on disk. Changes you make here are saved in this browser
        as an overlay. Use <strong>Export brand</strong> to download the updated
        <code>brand.json</code> and asset files to commit back into the brand folder.
      </p>
      <button class="bm-export-btn" id="bmExport">Export brand</button>
    </div>`;

  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  panel.querySelector('#bmClose').addEventListener('click', closeBrandManager);
  panel.querySelector('#bmExport').addEventListener('click', exportActiveBrand);
  return overlay;
}

// ── Brand identity (compact, header, next to the switcher) ──
// Replaces the old Overview tab's identity block. Name is the modal's title
// (an <h2> would duplicate it); description sits under it only when present,
// truncated by CSS rather than hidden, so the header never grows tall.
function _renderIdentity() {
  const el = document.getElementById('bmIdentity');
  if (!el) return;
  const desc = brandDescription();
  el.innerHTML = `
    <h2 id="bmTitle" class="bm-identity-name">${_escape(brandDisplayName())}</h2>
    ${desc ? `<div class="bm-identity-desc" title="${_escape(desc)}">${_escape(desc)}</div>` : ''}`;
}

// ── Brand switcher (top of the modal) ──
// No ACTIVE badge and no "Active brand" label (both redundant: the selected
// option already shows the active brand). The select is wrapped so a CSS
// arrow can sit inside it, reading as a proper dropdown rather than plain text.
function _renderSwitcher() {
  const wrap = document.getElementById('bmSwitcher');
  if (!wrap) return;
  const active = activeBrandId();
  const brands = brandRegistry();
  wrap.innerHTML = `
    <div class="bm-switcher-row">
      <div class="bm-select-wrap">
        <select id="bmBrandSelect" class="bm-select">
          ${brands.map(b => `<option value="${_escape(b)}"${b === active ? ' selected' : ''}>${_escape(b)}</option>`).join('')}
        </select>
      </div>
    </div>`;
  const select = document.getElementById('bmBrandSelect');
  select.addEventListener('change', () => _onSwitchBrand(select.value, () => { select.value = active; }));
}

// Switching brand swaps the whole library. Because brand values are resolved at
// import time, applying the switch means reloading. Warn first if the current
// composition draws on the old brand's assets (any layer present), then reload.
function _onSwitchBrand(id, revert) {
  if (id === activeBrandId()) return;
  const hasComposition = LAYER_STORE && LAYER_STORE.length > 0;
  const apply = () => {
    if (!setActiveBrand(id)) { revert && revert(); return; }
    // Clear the autosaved composition so the reload starts on the new brand's
    // template rather than restoring assets from the previous brand.
    try { localStorage.removeItem('sgg_autosave'); } catch { /* ignore */ }
    location.reload();
  };
  if (hasComposition) {
    openConfirm({
      title: `Switch to "${id}"?`,
      sub: 'Your current composition will be replaced with this brand\'s starting template. Export or save it first if you want to keep it.',
      confirmLabel: 'Switch brand',
      onConfirm: apply,
      onCancel: () => revert && revert(),
    });
  } else {
    apply();
  }
}

// ── Tabs ──
function _renderTabs() {
  const wrap = document.getElementById('bmTabs');
  if (!wrap) return;
  wrap.innerHTML = LIBRARY_TABS.map(t =>
    `<button class="bm-tab${t.id === _activeTab ? ' active' : ''}" role="tab"
       aria-selected="${t.id === _activeTab}" data-tab="${t.id}">${_escape(t.label)}</button>`
  ).join('');
  wrap.querySelectorAll('.bm-tab').forEach(btn => {
    btn.addEventListener('click', () => { _activeTab = btn.dataset.tab; _renderTabs(); _renderBody(); });
  });
}

// ── Body: a library grid per tab ──
function _renderBody() {
  const body = document.getElementById('bmBody');
  if (!body) return;
  const tab = LIBRARY_TABS.find(t => t.id === _activeTab);
  if (_componentPreviewObserver) { _componentPreviewObserver.disconnect(); _componentPreviewObserver = null; }
  _pendingEmptyStates = [];
  body.innerHTML = tab ? _libraryGridHTML(tab) : '';
  // Hydrate every shared empty-state placeholder the string above dropped in
  // (see _emptyStateHTML) — same "mount div now, fill it after the innerHTML
  // pass" trick js/audio-layer.js and js/video-layer.js use for their panels.
  _pendingEmptyStates.forEach(({ id, opts }) => renderEmptyState(id, opts));
  _pendingEmptyStates = [];
  if (tab && tab.id === 'components') _hydrateComponentPreviews(body);
  _wireBodyEvents(body, tab);
}

// Placeholder + pending-hydration queue for the shared empty-state component
// (js/empty-state.js). This module builds each tab's body as one big HTML
// string (see _libraryGridHTML and friends below), but buildEmptyState()
// returns a detached DOM node rather than a string — so a call here can't
// build the empty state directly. It queues {id, opts} and drops a mount
// <div> into the string instead; _renderBody() assigns the finished string to
// #bmBody.innerHTML, then hydrates every queued mount in one pass.
let _pendingEmptyStates = [];
function _emptyStateHTML(opts) {
  const id = `es-bm-${_pendingEmptyStates.length}`;
  _pendingEmptyStates.push({ id, opts });
  return `<div class="es-mount" id="${id}"></div>`;
}

// Delegated wiring for the current tab's management controls. Upload stays
// gated to the managed image group (only "Image" has an Upload button) plus,
// as of the Extras-as-store task, any user-created Extras group; rename +
// delete apply to every tab (see _tileActionsHTML) — archive is gone,
// so those two are the only tile-level actions left
// besides click-to-preview, now joined by rename-group/delete-group for Extras.
//
// Handlers are assigned via .onclick/.onchange (a single slot), not
// addEventListener, because _renderBody() re-wires the SAME persistent #bmBody
// node on every tab switch and every rename/delete re-render — addEventListener
// would stack a new listener each time and fire an action once per stale
// listener still attached.
function _wireBodyEvents(body, tab) {
  if (!tab) return;

  if (MANAGED_IMAGE_GROUPS.has(tab.id)) {
    const fileInput = body.querySelector('input[data-upload-group]');
    if (fileInput) {
      fileInput.addEventListener('change', async () => {
        const files = [...(fileInput.files || [])];
        fileInput.value = '';
        if (!files.length) return;
        let added = 0;
        for (const f of files) {
          if (!f.type.startsWith('image/')) continue;
          const entry = await addLibraryAsset(tab.id, f);
          if (entry) added++;
        }
        if (added && window.toast) window.toast(`Added ${added} ${tab.label.toLowerCase()} to ${activeBrandId()}`, 'success');
        else if (!added && window.toast) window.toast("Couldn't save upload to this browser (storage may be full).", 'error');
        _renderBody();
        _notifyLibraryChanged();
      });
    }
  }

  // Extras: upload into a specific user-created group. Delegated (unlike the
  // single Image upload button above, the Extras tab can show many groups'
  // upload inputs at once) so one handler covers every group's file input.
  body.onchange = async (e) => {
    const fileInput = e.target.closest('input[data-upload-extras-group]');
    if (!fileInput) return;
    const groupId = fileInput.dataset.uploadExtrasGroup;
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    if (!files.length) return;
    let added = 0;
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      const entry = await addLibraryAsset(groupId, f);
      if (entry) added++;
    }
    if (added && window.toast) window.toast(`Added ${added} item${added === 1 ? '' : 's'}`, 'success');
    else if (!added && window.toast) window.toast("Couldn't save upload to this browser (storage may be full).", 'error');
    _renderBody();
    _notifyLibraryChanged();
  };

  body.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    const kind = btn.dataset.kind;
    if (act === 'add-group')    return _openAddGroupModal();
    if (act === 'add-font')     return _openAddFontDialog();
    if (act === 'apply-colour') return _applyColourToSelectedLayer(btn.dataset.hex, btn.dataset.entryId);
    if (act === 'rename')       return _startRename(kind, id);
    if (act === 'delete')       return _confirmDelete(kind, id);
    if (act === 'preview')      return _openPreview(tab, id);
    if (act === 'rename-group') return _startGroupRename(id);
    if (act === 'delete-group') return _confirmDeleteGroup(id);
  };
}

// Hover-revealed action buttons for a manageable tile: rename (pencil) +
// delete (trash), each with a title tooltip naming the action. `kind` is a
// templates.js template type ('image'|'colour'|'video'|'html'|'text') or the
// special 'logo' kind for Extras — the click delegate above reads it back off
// the button to route to the right rename/delete function, so one dispatcher
// serves every tile type in the Manager.
function _tileActionsHTML(kind, id) {
  return `
    <div class="bm-tile-actions">
      <button class="bm-tile-action" data-act="rename" data-kind="${_escape(kind)}" data-id="${_escape(id)}" title="Rename" aria-label="Rename">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z"/></svg>
      </button>
      <button class="bm-tile-action bm-tile-action-danger" data-act="delete" data-kind="${_escape(kind)}" data-id="${_escape(id)}" title="Delete" aria-label="Delete">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>
      </button>
    </div>`;
}

// Inline rename: swap the name label for an input. `kind` selects which
// underlying store to write to (see _tileActionsHTML).
function _startRename(kind, id) {
  const nameEl = document.querySelector(`.bm-tile-name[data-name-for="${CSS.escape(kind)}:${CSS.escape(id)}"], .bm-logo-label[data-name-for="${CSS.escape(kind)}:${CSS.escape(id)}"]`);
  if (!nameEl || nameEl.querySelector('input')) return;
  const current = nameEl.textContent;
  const input = document.createElement('input');
  input.className = 'bm-rename-input';
  input.value = current;
  input.setAttribute('aria-label', 'Rename asset');
  nameEl.textContent = '';
  nameEl.appendChild(input);
  input.focus();
  input.select();
  const commit = async (save) => {
    const val = input.value.trim();
    if (save && val && val !== current) {
      if (kind === 'logo') await renameLogo(id, val);
      // 'extra:<groupId>' — an item inside a user-created Extras group; its
      // items are plain library entries under library.<groupId> (see
      // js/brand.js addExtrasGroup), so the generic rename primitive applies.
      else if (kind.startsWith('extra:')) await renameLibraryEntry(kind.slice(6), id, val);
      else await renameTemplate(kind, id, val);
      _notifyLibraryChanged();
    }
    _renderBody();
  };
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); commit(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); commit(false); }
  });
  input.addEventListener('blur', () => commit(true));
}

function _confirmDelete(kind, id) {
  const isFont = kind === 'font';
  const font = isFont ? getExtraFonts().find(f => f.id === id) : null;
  openConfirm({
    title: isFont ? `Remove "${font?.family || 'this font'}"?` : 'Delete this asset?',
    sub: isFont
      ? 'Text layers using it fall back to the brand\'s primary font.'
      : "It will be removed from this brand's library. Layers already using it keep a working copy.",
    confirmLabel: isFont ? 'Remove' : 'Delete',
    onConfirm: async () => {
      if (kind === 'logo') await deleteLogo(id);
      else if (isFont) {
        await deleteExtraFont(id);
        // Any text layer set to this exact family falls back to the brand's
        // primary font rather than silently rendering a browser default —
        // js/text-layer.js owns the layer-side reset.
        if (font?.family) window.releaseFontFamily?.(font.family);
      }
      else if (kind.startsWith('extra:')) await deleteLibraryEntry(kind.slice(6), id);
      else await deleteTemplate(kind, id);
      _renderBody();
      _notifyLibraryChanged();
    },
  });
}

// Rename/delete for a whole Extras GROUP (not one of its items) — the group's
// own registry entry (id/label/description), distinct from _startRename/
// _confirmDelete above which only ever act on one item. Targets the section
// title via data-group-title-for rather than the .bm-tile-name/.bm-logo-label
// selector _startRename uses, so the two rename paths can't collide.
function _startGroupRename(id) {
  const titleEl = document.querySelector(`.bm-section-title[data-group-title-for="${CSS.escape(id)}"]`);
  if (!titleEl || titleEl.querySelector('input')) return;
  const group = getExtrasGroups().find(g => g.id === id);
  const current = group?.label || titleEl.textContent;
  const input = document.createElement('input');
  input.className = 'bm-rename-input';
  input.value = current;
  input.setAttribute('aria-label', 'Rename group');
  titleEl.textContent = '';
  titleEl.appendChild(input);
  input.focus();
  input.select();
  const commit = async (save) => {
    const val = input.value.trim();
    if (save && val && val !== current) {
      await renameExtrasGroup(id, val);
      _notifyLibraryChanged();
    }
    _renderBody();
  };
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); commit(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); commit(false); }
  });
  input.addEventListener('blur', () => commit(true));
}

function _confirmDeleteGroup(id) {
  const group = getExtrasGroups().find(g => g.id === id);
  openConfirm({
    title: `Delete "${group?.label || 'this group'}"?`,
    sub: 'The group and every item in it will be removed. Layers already using an item keep a working copy.',
    confirmLabel: 'Delete group',
    onConfirm: async () => {
      await deleteExtrasGroup(id);
      _renderBody();
      _notifyLibraryChanged();
    },
  });
}

// Click-to-enlarge preview overlay.
function _openPreview(tab, id) {
  const entry = getLibrary()[tab.id]?.find(e => e.id === id);
  if (!entry) return;
  const src = entry.thumb ? resolvePath(entry.thumb) : (entry.file ? resolvePath(entry.file) : '');
  if (!src) return;
  let ov = document.getElementById('bmPreview');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'bmPreview';
    ov.className = 'bm-preview-overlay';
    ov.addEventListener('click', () => { ov.style.display = 'none'; ov.innerHTML = ''; });
    document.body.appendChild(ov);
  }
  ov.innerHTML = `<img src="${_escape(src)}" alt="${_escape(entry.name || entry.id)}"><div class="bm-preview-caption">${_escape(entry.name || entry.id)}</div>`;
  ov.style.display = 'flex';
}

// ── Extras tab: asset GROUPS that don't belong to a layer-type tab ──
// Logos is the built-in first group (its own top-level manifest section,
// unchanged by this task — see js/brand.js getLogos/renameLogo/deleteLogo).
// Every group after it is a user-created "Extras group" (js/brand.js
// getExtrasGroups/addExtrasGroup/renameExtrasGroup/deleteExtrasGroup): a named
// pool whose items live in library.<groupId>, addable via the "+ Add group"
// modal and resolvable by an HTML component field via
// optionsFrom:"<groupId>" (js/ai-html-layer.js) exactly like optionsFrom:"logos"
// already works. `builtin: true` on the Logos group hides the group-level
// rename/delete actions (Logos keeps its own dedicated ones) while every
// tile-level rename/delete still applies via _tileActionsHTML.
function _extrasGroups() {
  const logos = getLogos();
  const logoTiles = logos.map(l => `
    <div class="bm-logo-tile" data-id="${_escape(l.id)}">
      <div class="bm-logo-thumb">
        <img src="${_escape(getLogoPath(l.id))}" alt="${_escape(l.label || l.id)}" loading="lazy">
        ${_tileActionsHTML('logo', l.id)}
      </div>
      <span class="bm-logo-label" data-name-for="logo:${_escape(l.id)}">${_escape(l.label || l.id)}</span>
    </div>`).join('');

  const groups = [
    {
      id: 'logos',
      title: `Logos${logos.length ? ` (${logos.length})` : ''}`,
      html: logoTiles ? `<div class="bm-logo-grid">${logoTiles}</div>` : _emptyStateHTML({ icon: 'image', title: 'No logos in this brand', tone: 'static' }),
      builtin: true,
    },
  ];

  getExtrasGroups().forEach(g => {
    const items = getLibrarySection(g.id);
    const tiles = items.map(it => _extrasItemTileHTML(g.id, it)).join('');
    const toolbar = `
      <div class="bm-tab-toolbar">
        <label class="bm-upload-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16.5V3m0 0L7.5 7.5M12 3l4.5 4.5M3.75 16.5v2.25A2.25 2.25 0 006 21h12a2.25 2.25 0 002.25-2.25V16.5"/></svg>
          Upload
          <input type="file" accept="image/*" multiple hidden data-upload-extras-group="${_escape(g.id)}">
        </label>
        ${g.description ? `<span class="bm-tab-hint" title="${_escape(g.description)}">AI note: ${_escape(g.description)}</span>` : ''}
      </div>`;
    groups.push({
      id: g.id,
      title: `${_escape(g.label)}${items.length ? ` (${items.length})` : ''}`,
      html: `${toolbar}${tiles ? `<div class="bm-logo-grid">${tiles}</div>` : _emptyStateHTML({ icon: 'folder', title: 'No items yet', sub: 'Upload to get started.', tone: 'neutral' })}`,
      builtin: false,
    });
  });

  return groups;
}

// One item tile inside a user-created Extras group. Reuses the same tile
// markup as a logo tile (Logos and Extras groups are both "small square
// thumbnail + label" pools) so the two look like one visual family. `kind` for
// rename/delete dispatch is 'extra:<groupId>' — see _startRename/_confirmDelete.
function _extrasItemTileHTML(groupId, item) {
  const src = item.thumb ? resolvePath(item.thumb) : (item.file ? resolvePath(item.file) : '');
  const kind = `extra:${groupId}`;
  return `
    <div class="bm-logo-tile" data-id="${_escape(item.id)}">
      <div class="bm-logo-thumb">
        ${src ? `<img src="${_escape(src)}" alt="${_escape(item.name || item.id)}" loading="lazy">` : `<div class="bm-thumb-fill bm-thumb-empty"></div>`}
        ${_tileActionsHTML(kind, item.id)}
      </div>
      <span class="bm-logo-label" data-name-for="${_escape(kind)}:${_escape(item.id)}">${_escape(item.name || item.id)}</span>
    </div>`;
}

function _extrasHTML() {
  const groups = _extrasGroups();
  return `
    <div class="bm-extras">
      <div class="bm-extras-toolbar">
        <button class="bm-upload-btn" type="button" data-act="add-group">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v15m7.5-7.5h-15"/></svg>
          Add group
        </button>
      </div>
      ${groups.map(g => `
        <section class="bm-section bm-extras-section" data-group="${_escape(g.id)}">
          <div class="bm-section-head">
            <h3 class="bm-section-title" data-group-title-for="${_escape(g.id)}">${g.title}</h3>
            ${g.builtin ? '' : `
              <div class="bm-section-actions">
                <button class="bm-tile-action" data-act="rename-group" data-id="${_escape(g.id)}" title="Rename group" aria-label="Rename group">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z"/></svg>
                </button>
                <button class="bm-tile-action bm-tile-action-danger" data-act="delete-group" data-id="${_escape(g.id)}" title="Delete group" aria-label="Delete group">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>
                </button>
              </div>`}
          </div>
          ${g.html}
        </section>`).join('')}
    </div>`;
}

// ── Extras: "Add group" modal ──────────────────────────────────────────────
// A transient overlay built fresh on each open and removed on close (mirrors
// js/template-picker.js's _promptName), not the cached #brandModal shell,
// because it needs form fields that single-purpose shell doesn't have. Name is
// required; description and upload are both optional, but at least a name
// creates a usable (empty) group the user can upload into afterwards.
//
// AI-assisted generation from the description is NOT wired: this app has no
// image-generation pipeline (js/ai-html-layer.js only generates HTML/CSS
// documents, never standalone raster assets), so there is nothing "cleanly
// reachable" to call. The description is recorded on the group (js/brand.js
// addExtrasGroup) for later use; plain upload is the reliable path
// today, per the task brief.
function _openAddGroupModal() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay bm-add-group-overlay';
  overlay.innerHTML = `
    <div class="modal bm-add-group-modal" role="dialog" aria-modal="true" aria-labelledby="bmAddGroupTitle">
      <div class="modal-title" id="bmAddGroupTitle" style="text-align:left">Add a group</div>
      <label class="bm-form-label">Group name
        <input type="text" class="bm-form-input" id="bmAddGroupName" placeholder="e.g. Icons" aria-label="Group name">
      </label>
      <label class="bm-form-label">Describe what you want (optional)
        <textarea class="bm-form-textarea" id="bmAddGroupPrompt" rows="3" placeholder="e.g. A set of rounded payment method icons matching the brand palette" aria-label="Group description"></textarea>
      </label>
      <div class="bm-form-hint">Saved with the group for future AI-assisted generation. For now, add items by uploading files below.</div>
      <label class="bm-form-label">Upload files (optional)
        <input type="file" class="bm-form-file" id="bmAddGroupFiles" accept="image/*" multiple>
      </label>
      <div class="modal-btns">
        <button class="modal-btn cancel" type="button" id="bmAddGroupCancel">Cancel</button>
        <button class="modal-btn primary" type="button" id="bmAddGroupCreate">Create group</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.style.display = 'flex';

  const nameInput  = overlay.querySelector('#bmAddGroupName');
  const descInput  = overlay.querySelector('#bmAddGroupPrompt');
  const filesInput = overlay.querySelector('#bmAddGroupFiles');
  const createBtn  = overlay.querySelector('#bmAddGroupCreate');
  const cancelBtn  = overlay.querySelector('#bmAddGroupCancel');

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  };
  cancelBtn.onclick = close;
  overlay.onclick = (e) => { if (e.target === overlay) close(); };
  document.addEventListener('keydown', onKey, true);
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); createBtn.click(); }
  });

  createBtn.onclick = async () => {
    const label = (nameInput.value || '').trim();
    if (!label) { nameInput.focus(); return; }
    createBtn.disabled = true;
    createBtn.textContent = 'Creating…';
    try {
      const group = await addExtrasGroup({ label, description: descInput.value || '' });
      const files = [...(filesInput.files || [])];
      let added = 0;
      for (const f of files) {
        if (!f.type.startsWith('image/')) continue;
        const entry = await addLibraryAsset(group.id, f);
        if (entry) added++;
      }
      close();
      if (window.toast) {
        window.toast(added ? `Added "${label}" with ${added} item${added === 1 ? '' : 's'}` : `Added "${label}"`, 'success');
      }
      _renderBody();
      _notifyLibraryChanged();
    } catch (err) {
      console.error('[brand-manager] add group failed', err);
      if (window.toast) window.toast(err.message || "Couldn't create the group.", 'error');
      createBtn.disabled = false;
      createBtn.textContent = 'Create group';
    }
  };

  nameInput.focus();
}

// A thumbnail grid for one library section. Upload is Image-only (no
// create-from-scratch UI exists for the other types yet — they only gain
// tiles once something elsewhere calls saveTemplate/saveComponent). Hover
// rename + delete apply to every tile, managed or not (see _tileActionsHTML).
function _libraryGridHTML(tab) {
  if (tab.id === 'textStyles') return _fontsTabHTML();
  if (tab.id === 'extras') return _extrasHTML();
  if (tab.id === 'components') return _componentsHTML();
  if (tab.id === 'audio') return _audioTabHTML();
  if (tab.id === 'colour' || tab.id === 'video' || tab.id === 'effect') return _templateGridHTML(tab);

  const managed = MANAGED_IMAGE_GROUPS.has(tab.id);
  const library = getLibrary();
  const entries = library[tab.id] || [];

  // No helper text under the button (the button
  // speaks for itself).
  const toolbar = managed ? `
    <div class="bm-tab-toolbar">
      <label class="bm-upload-btn">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16.5V3m0 0L7.5 7.5M12 3l4.5 4.5M3.75 16.5v2.25A2.25 2.25 0 006 21h12a2.25 2.25 0 002.25-2.25V16.5"/></svg>
        Upload ${_escape(tab.label.toLowerCase())}
        <input type="file" accept="image/*" multiple hidden data-upload-group="${_escape(tab.id)}">
      </label>
    </div>` : '';

  if (!entries.length) {
    return `${toolbar}${_emptyStateHTML({
      icon: 'image',
      title: `No ${tab.label.toLowerCase()} yet`,
      sub: managed ? 'Upload one to get started.' : undefined,
      tone: 'static',
    })}`;
  }

  const tiles = entries.map(e => _managedTileHTML(e, tab, managed)).join('');
  return `${toolbar}<div class="bm-grid" data-section="${_escape(tab.id)}">${tiles}</div>`;
}

// Read-only grid for Colour / Video templates, sourced from js/templates.js
// (listTemplates/thumbnailFor) rather than the managed image library. Video
// templates have no still image, so thumbnailFor returns a placeholder and
// the tile shows a generic video icon instead.
//
// Colour is split into two labelled groups: "Palette" (the brand's named
// colour roles — listTemplates('colour') prepends these, marked
// `fromPalette: true`) and "Colour templates" (user-saved fills/gradients).
// Same grid, same tile markup, same apply path a colour layer's own picker
// uses (js/template-picker.js → js/colour-layer.js) — the palette group is a
// display grouping only, not a different kind of data.
function _templateGridHTML(tab) {
  const entries = listTemplates(tab.templateType);
  if (!entries.length) {
    return _emptyStateHTML({
      icon: tab.templateType === 'video' ? 'video' : 'sparkles',
      title: `No ${tab.label.toLowerCase()} templates in this brand yet`,
      tone: tab.templateType === 'video' ? 'video' : (tab.templateType === 'colour' ? 'colour' : 'neutral'),
    });
  }
  if (tab.templateType === 'colour') {
    // Base palette roles only — their tint/shade steps render
    // as a compact strip under each tile via _paletteTileWithScaleHTML, not as
    // separate grid tiles of their own.
    const paletteEntries = entries.filter(e => e.fromPalette && !e.fromScale);
    const savedEntries = entries.filter(e => !e.fromPalette);
    const paletteSection = paletteEntries.length ? `
      <section class="bm-section">
        <h3 class="bm-section-title">Palette</h3>
        <div class="bm-grid" data-section="palette">${paletteEntries.map(e => _paletteTileWithScaleHTML(e)).join('')}</div>
      </section>` : '';
    const savedSection = `
      <section class="bm-section">
        <h3 class="bm-section-title">Colour templates</h3>
        ${savedEntries.length
          ? `<div class="bm-grid" data-section="colour">${savedEntries.map(e => _templateTileHTML(e, tab)).join('')}</div>`
          : _emptyStateHTML({ icon: 'sparkles', title: 'No saved colour templates yet', sub: "Save one from a colour layer's panel.", tone: 'colour' })}
      </section>`;
    return `<div class="bm-colour-tab">${paletteSection}${savedSection}</div>`;
  }
  const tiles = entries.map(e => _templateTileHTML(e, tab)).join('');
  return `<div class="bm-grid" data-section="${_escape(tab.id)}">${tiles}</div>`;
}

function _templateTileHTML(entry, tab) {
  const thumb = thumbnailFor(tab.templateType, entry);
  let thumbHTML;
  if (thumb.kind === 'image') {
    thumbHTML = `<img src="${_escape(thumb.src)}" alt="${_escape(entry.name || entry.id)}" loading="lazy">`;
  } else if (thumb.kind === 'colour') {
    thumbHTML = `<div class="bm-thumb-fill" style="background:${_escape(thumb.value)}"></div>`;
  } else if (thumb.kind === 'gradient') {
    thumbHTML = `<div class="bm-thumb-fill" style="background:${thumb.css}"></div>`;
  } else if (tab.templateType === 'video') {
    // No still stored for a video template — a generic video tile.
    thumbHTML = `<div class="bm-thumb-fill bm-thumb-video"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M15.75 10.5l4.72-2.36a.75.75 0 011.03.67v10.38a.75.75 0 01-1.03.67l-4.72-2.36M4.5 6h9a1.5 1.5 0 011.5 1.5v9a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 013 16.5v-9A1.5 1.5 0 014.5 6z"/></svg></div>`;
  } else {
    thumbHTML = `<div class="bm-thumb-fill bm-thumb-empty"></div>`;
  }
  // Palette entries show the hex value under the name (named + hex, per the
  // acceptance criteria), matching the old Overview swatch's role+value pair.
  const sub = entry.fromPalette && entry.solid
    ? `<div class="bm-tile-sub">${_escape(String(entry.solid).toUpperCase())}</div>` : '';
  // Palette roles aren't a saved template (they're edited elsewhere) — no
  // rename/delete on those; every user-saved colour/video template gets both.
  const manageable = !entry.fromPalette;
  const actions = manageable ? _tileActionsHTML(tab.templateType, entry.id) : '';
  return `
    <div class="bm-tile" data-id="${_escape(entry.id)}">
      <div class="bm-tile-thumb">${thumbHTML}${actions}</div>
      <div class="bm-tile-name"${manageable ? ` data-name-for="${_escape(tab.templateType)}:${_escape(entry.id)}"` : ''}>${_escape(entry.name || entry.id)}</div>
      ${sub}
    </div>`;
}

// A palette role's tile plus its tint/shade scale: a strip of
// 4 clickable swatches (2 lighter, 2 darker, generated via the vendored
// chroma-js — see paletteTintShadeSteps in js/templates.js) shown right below
// the role's own swatch. Every swatch — the base tile and each scale step —
// applies to whichever colour layer is currently selected in the canvas, via
// the exact function the per-layer "Choose from template" dropdown itself
// calls (js/colour-layer.js applyColourTemplateToLayer), so this is a real
// apply action, not a decorative preview.
function _paletteTileWithScaleHTML(entry) {
  const steps = paletteTintShadeSteps(entry.solid);
  const swatches = steps.map((s, i) => `
    <button type="button" class="bm-scale-swatch" style="background:${_escape(s.hex)}"
      data-act="apply-colour" data-hex="${_escape(s.hex)}"
      data-entry-id="palette-${_escape(entry.role)}-scale-${i}"
      title="${_escape(entry.name)} ${_escape(s.label)} — ${_escape(s.hex.toUpperCase())}"
      aria-label="Apply ${_escape(entry.name)} ${_escape(s.label)}"></button>`).join('');
  return `
    <div class="bm-palette-with-scale">
      <button type="button" class="bm-tile bm-tile-clickable" data-act="apply-colour" data-hex="${_escape(entry.solid)}" data-entry-id="${_escape(entry.id)}"
        title="Apply ${_escape(entry.name)} — ${_escape(String(entry.solid).toUpperCase())}">
        <div class="bm-tile-thumb"><div class="bm-thumb-fill" style="background:${_escape(entry.solid)}"></div></div>
        <div class="bm-tile-name">${_escape(entry.name)}</div>
        <div class="bm-tile-sub">${_escape(String(entry.solid).toUpperCase())}</div>
      </button>
      <div class="bm-scale-row">${swatches}</div>
    </div>`;
}

// Click a base palette tile or one of its tint/shade steps: apply that exact
// colour to the currently-selected layer if (and only if) it's a colour
// layer — same "which layer" lookup addImageFromHeader() already uses
// elsewhere in the app (js/static-image-layer.js) for the same reason: the
// Brand Manager is a global modal, not scoped to one layer, so it has to ask
// the canvas which layer is active.
function _applyColourToSelectedLayer(hex, entryId) {
  const layerId = document.querySelector('.layer-item.active')?.dataset.layer;
  const layer = layerId ? LAYER_STORE.find(l => l.id === layerId) : null;
  if (!layer || layer.type !== 'colour') {
    if (window.toast) window.toast('Select a colour layer on the canvas first, then click a swatch to apply it.', 'info');
    return;
  }
  const ok = window.applyColourTemplateToLayer?.(layerId, { id: entryId, fill: 'solid', solid: hex });
  if (ok && window.toast) window.toast(`Applied ${hex.toUpperCase()} to "${layer.name}"`, 'success');
}

// Audio tab: reads listTemplates('audio') through the same
// shared per-type template service Colour/Video/Image/Text use, now that
// js/templates.js carries an 'audio' TYPE_CONFIG entry. Rename/delete dispatch
// through the standard `kind` path (js/brand-manager.js's body.onclick
// delegate → renameTemplate('audio', …) / deleteTemplate('audio', …)), same
// as every other template type — no more 'extra:<group>' special-casing.
// No upload toolbar: audio templates are only created from the Audio layer
// panel's "Save as template" (js/audio-layer.js), same as Colour/Video.
const AUDIO_TILE_KIND = 'audio';
function _audioTabHTML() {
  const entries = listTemplates('audio');
  if (!entries.length) {
    return _emptyStateHTML({ icon: 'audio', title: 'No audio templates in this brand yet', sub: "Save one from an Audio layer's panel.", tone: 'neutral' });
  }
  const tiles = entries.map(e => `
    <div class="bm-tile" data-id="${_escape(e.id)}">
      <div class="bm-tile-thumb">
        <div class="bm-thumb-fill bm-thumb-audio">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zm12-2a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
        </div>
        ${_tileActionsHTML(AUDIO_TILE_KIND, e.id)}
      </div>
      <div class="bm-tile-name" data-name-for="${AUDIO_TILE_KIND}:${_escape(e.id)}">${_escape(e.name || e.id)}</div>
      ${e.author ? `<div class="bm-tile-sub">${_escape(e.author)}</div>` : ''}
    </div>`).join('');
  return `<div class="bm-grid" data-section="audio">${tiles}</div>`;
}

function _managedTileHTML(e, tab, managed) {
  const actions = managed ? _tileActionsHTML('image', e.id) : '';
  return `
    <div class="bm-tile" data-id="${_escape(e.id)}">
      <div class="bm-tile-thumb" data-act="preview" data-id="${_escape(e.id)}">${_entryThumbHTML(e, tab)}${actions}</div>
      <div class="bm-tile-name" data-name-for="image:${_escape(e.id)}">${_escape(e.name || e.id)}</div>
    </div>`;
}

// Thumbnail for a background / overlay / header / footer entry.
function _entryThumbHTML(entry, tab) {
  // Colour / gradient background presets render a swatch, not an image.
  if (entry.kind === 'colour') {
    return `<div class="bm-thumb-fill" style="background:${_escape(entry.value || '#000')}"></div>`;
  }
  if (entry.kind === 'gradient' && entry.gradient) {
    const g = entry.gradient;
    const css = g.style === 'radial'
      ? `radial-gradient(circle, ${_escape(g.from)}, ${_escape(g.to)})`
      : `linear-gradient(${Number(g.angle) || 0}deg, ${_escape(g.from)}, ${_escape(g.to)})`;
    return `<div class="bm-thumb-fill" style="background:${css}"></div>`;
  }
  const src = entry.thumb ? resolvePath(entry.thumb) : (entry.file ? resolvePath(entry.file) : '');
  if (src) return `<img src="${_escape(src)}" alt="${_escape(entry.name || entry.id)}" loading="lazy">`;
  return `<div class="bm-thumb-fill bm-thumb-empty"></div>`;
}

// Static fallback shown immediately (and kept if the live preview below
// can't load): the saved thumb image if the component has one, else the
// generic component icon.
function _componentFallbackThumbHTML(c) {
  if (c.thumb) return `<img src="${_escape(resolvePath(c.thumb))}" alt="${_escape(c.name || c.id)}" loading="lazy">`;
  return `<div class="bm-thumb-fill bm-thumb-component"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8l-4 4 4 4M17 8l4 4-4 4M14 4l-4 16"/></svg></div>`;
}

function _componentsHTML() {
  const comps = getComponents();
  if (!comps.length) return _emptyStateHTML({ icon: 'component', title: 'No components in this brand yet', tone: 'html' });
  const tiles = comps.map(c => {
    const dims = (c.width && c.height) ? `${c.width} × ${c.height}` : '';
    return `
      <div class="bm-tile" data-id="${_escape(c.id)}">
        <div class="bm-tile-thumb bm-html-preview" data-comp-preview="${_escape(c.id)}">${_componentFallbackThumbHTML(c)}${_tileActionsHTML('html', c.id)}</div>
        <div class="bm-tile-name" data-name-for="html:${_escape(c.id)}">${_escape(c.name || c.id)}</div>
        ${dims ? `<div class="bm-tile-sub">${_escape(dims)} px</div>` : ''}
      </div>`;
  }).join('');
  return `<div class="bm-grid" data-section="components">${tiles}</div>`;
}

// ── HTML tab: live component previews ───────────────────────────────────────
// Each card shows the component's actual markup rendered small, not just a
// stale thumb or a generic icon. Lazy: an IntersectionObserver
// only mounts a sandboxed iframe once a card actually scrolls into view, so a
// library of dozens of components doesn't spin up dozens of iframes at once —
// brands/SCHEMA.md flags exactly that cost for "render an iframe on every menu
// open". The saved static thumb (or the generic icon) stays visible as the
// immediate fallback and is only swapped out once the live preview is ready,
// so a slow-loading or missing component HTML never leaves a blank tile.
//
// Every iframe is sandbox="allow-scripts" only — never
// allow-same-origin — and non-interactive (pointer-events:none, tabindex -1,
// aria-hidden), scaled down via a CSS transform so it renders at the
// component's real pixel size and shrinks to fit the tile, matching what it
// actually looks like once placed on the canvas.
let _componentPreviewObserver = null;
function _hydrateComponentPreviews(body) {
  const wraps = body.querySelectorAll('[data-comp-preview]');
  if (!wraps.length) return;
  const root = document.getElementById('bmBody');
  _componentPreviewObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      _componentPreviewObserver.unobserve(entry.target);
      _mountComponentPreview(entry.target, entry.boundingClientRect);
    });
  }, { root, rootMargin: '200px', threshold: 0.01 });
  wraps.forEach(el => _componentPreviewObserver.observe(el));
}

async function _mountComponentPreview(el, rect) {
  const id = el.dataset.compPreview;
  const comp = getComponent(id);
  if (!comp) return;
  let html = comp.html || null;
  if (!html) {
    try { html = await loadComponentHtml(id); } catch (e) { /* keep the static fallback */ }
  }
  if (!html) return; // no source HTML reachable — leave the thumb/icon showing
  // The Manager may have moved on (tab switched, re-rendered) while the fetch
  // was in flight; bail rather than mount into a detached tile.
  if (!el.isConnected) return;
  const w = Number(comp.width) || 1080;
  const h = Number(comp.height) || 1080;
  const boxW = (rect && rect.width) || el.clientWidth || 160;
  const boxH = (rect && rect.height) || el.clientHeight || 90;
  const scale = Math.min(boxW / w, boxH / h) || 0.15;
  const iframe = document.createElement('iframe');
  iframe.className = 'bm-html-preview-frame';
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('tabindex', '-1');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.width = w + 'px';
  iframe.style.height = h + 'px';
  iframe.style.transform = `scale(${scale})`;
  iframe.srcdoc = html;
  el.querySelectorAll('img, .bm-thumb-fill').forEach(n => n.remove());
  el.prepend(iframe);
}

// Font specimen rows (was the Overview tab's "Fonts" section). One row per
// named font role (`fonts.primary`, `fonts.mono`, …), showing the family in
// its own face.
function _fontSpecimensHTML() {
  const fonts = getFonts();
  const rows = Object.entries(fonts).map(([role, f]) => {
    const family = f?.family || '';
    const stack = [family, f?.fallback].filter(Boolean).join(', ');
    return `
      <div class="bm-font-row">
        <span class="bm-font-role">${_escape(_humaniseRole(role))}</span>
        <span class="bm-font-sample" style="font-family:${_escape(stack)}">${_escape(family)} — Aa Bb Cc 123</span>
      </div>`;
  }).join('');
  return rows ? `<div class="bm-font-list">${rows}</div>` : _emptyStateHTML({ icon: 'text', title: 'No fonts defined for this brand', tone: 'text' });
}

// Text-style preset cards. Each card names the font it uses (the text
// cards should show the name of the font), resolved the same way the preview
// itself resolves it: literal fontFamily wins, else the fontRole's family.
function _textStylesHTML() {
  const styles = getTextStyles();
  if (!styles.length) return _emptyStateHTML({ icon: 'text', title: 'No text styles in this brand yet', tone: 'text' });
  const palette = getPalette();
  const fonts = getFonts();
  const tiles = styles.map(s => {
    const family = s.fontFamily || fonts[s.fontRole]?.family || 'inherit';
    const colour = s.colour || palette[s.colourRole] || 'var(--text-primary)';
    const previewStyle = [
      `font-family:${_escape(family)}`,
      `font-weight:${Number(s.weight) || 400}`,
      s.letterSpacing ? `letter-spacing:${_escape(s.letterSpacing)}` : '',
      s.transform ? `text-transform:${_escape(s.transform)}` : '',
      `color:${_escape(colour)}`,
    ].filter(Boolean).join(';');
    return `
      <div class="bm-tile bm-text-tile" data-id="${_escape(s.id)}">
        <div class="bm-text-preview" style="${previewStyle}">Ag${_tileActionsHTML('text', s.id)}</div>
        <div class="bm-tile-name" data-name-for="text:${_escape(s.id)}">${_escape(s.name || s.id)}</div>
        <div class="bm-tile-sub bm-tile-font">${_escape(family)}</div>
        <div class="bm-tile-sub">${Number(s.size) || ''}px · ${Number(s.weight) || ''}</div>
      </div>`;
  }).join('');
  return `<div class="bm-grid bm-grid-text" data-section="textStyles">${tiles}</div>`;
}

// Added-font rows: fonts browsed via jsfontpicker and added
// to this brand. Distinct from the brand-authored role rows above (Fonts tab
// "Brand fonts") — these are additive, removable, and offered to text layers'
// font dropdown (js/text-layer.js). Each row's specimen renders in the added
// font's own face so you can confirm it actually loaded.
function _addedFontsHTML() {
  const fonts = getExtraFonts();
  if (!fonts.length) return _emptyStateHTML({ icon: 'text', title: 'No fonts added yet', sub: 'Use "Add font" to browse Google Fonts.', tone: 'text' });
  const rows = fonts.map(f => `
    <div class="bm-font-row bm-font-row-added">
      <span class="bm-font-role">Added</span>
      <span class="bm-font-sample" style="font-family:'${_escape(f.family)}', sans-serif">${_escape(f.family)} — Aa Bb Cc 123</span>
      ${_tileActionsHTML('font', f.id)}
    </div>`).join('');
  return `<div class="bm-font-list">${rows}</div>`;
}

// Fonts tab body: font specimens, then added fonts, then the text-style preset
// cards.
function _fontsTabHTML() {
  return `
    <div class="bm-fonts-tab">
      <section class="bm-section">
        <h3 class="bm-section-title">Brand fonts</h3>
        ${_fontSpecimensHTML()}
      </section>
      <section class="bm-section">
        <div class="bm-section-head">
          <h3 class="bm-section-title">Added fonts</h3>
          <button type="button" class="bm-upload-btn" data-act="add-font">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v15m7.5-7.5h-15"/></svg>
            Add font
          </button>
        </div>
        ${_addedFontsHTML()}
      </section>
      <section class="bm-section">
        <h3 class="bm-section-title">Text styles</h3>
        ${_textStylesHTML()}
      </section>
    </div>`;
}

// One shared FontPicker instance, lazily created and bound to a hidden trigger
// element (jsfontpicker requires an anchor element even though we drive it
// purely via .open()'s promise, never showing the bound element itself).
let _fontPickerInstance = null;
function _getFontPicker() {
  if (_fontPickerInstance) return _fontPickerInstance;
  const anchor = document.createElement('button');
  anchor.type = 'button';
  anchor.style.display = 'none';
  anchor.setAttribute('aria-hidden', 'true');
  document.body.appendChild(anchor);
  _fontPickerInstance = new window.FontPicker(anchor, {
    defaultSubset: 'latin',
    showCancelButton: true,
  });
  return _fontPickerInstance;
}

// "Add font": opens the vendored jsfontpicker Google Fonts browser; picking a
// family adds it to the active brand (persisted via the overlay, loaded via a
// Google Fonts stylesheet link immediately — see addExtraFont in js/brand.js)
// and refreshes both this tab and any open text layer's font dropdown.
async function _openAddFontDialog() {
  if (typeof window.FontPicker !== 'function') {
    if (window.toast) window.toast("The font browser didn't load — check your connection and reload.", 'error');
    return;
  }
  let font;
  try {
    font = await _getFontPicker().open();
  } catch (e) {
    console.error('[brand-manager] font picker failed', e);
    return;
  }
  if (!font) return; // cancelled
  const family = (font.family && font.family.toString && font.family.toString()) || String(font.family || '').trim();
  if (!family) return;
  if (getExtraFonts().some(f => f.family.toLowerCase() === family.toLowerCase())) {
    if (window.toast) window.toast(`"${family}" is already added to ${activeBrandId()}.`, 'info');
    return;
  }
  try {
    await addExtraFont({ family, weight: font.weight });
    if (window.toast) window.toast(`Added "${family}" to ${activeBrandId()}`, 'success');
    _renderBody();
    _notifyLibraryChanged();
  } catch (e) {
    console.error('[brand-manager] add font failed', e);
    if (window.toast) window.toast(e.message || "Couldn't add that font.", 'error');
  }
}

// ── Export the active brand's merged manifest as a download ──
function _download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportActiveBrand() {
  const id = activeBrandId();
  _download(new Blob([exportManifestJSON()], { type: 'application/json' }), `${id}-brand.json`);
  // Also offer the uploaded asset blobs, named to match the rewritten paths in
  // the exported brand.json (SCHEMA.md §2.4).
  let assets = [];
  try { assets = await exportBrandAssets(); } catch { /* ignore */ }
  assets.forEach(a => {
    const filename = a.path.split('/').pop();
    _download(a.blob, filename);
  });
  const note = assets.length
    ? `Exported brand.json + ${assets.length} asset file(s). Put brand.json in brands/${id}/ and the images in brands/${id}/assets/.`
    : `Exported ${id}-brand.json — place it in brands/${id}/.`;
  if (window.toast) window.toast(note, 'success');
}

// ── Open / close ──
export function openBrandManager() {
  const overlay = _ensureModal();
  _renderIdentity();
  _renderSwitcher();
  _activeTab = 'image';
  _renderTabs();
  _renderBody();
  overlay.style.display = 'flex';
  document.addEventListener('keydown', _onKeydown);
}

export function closeBrandManager() {
  const overlay = document.getElementById('brandModal');
  if (overlay) overlay.style.display = 'none';
  document.removeEventListener('keydown', _onKeydown);
}

function _onKeydown(e) { if (e.key === 'Escape') closeBrandManager(); }

// ── Top-bar button: reflect the active brand name, open on click ──
function _initTopBarButton() {
  const btn = document.getElementById('brandBtn');
  if (btn) {
    const nameEl = document.getElementById('brandBtnName');
    if (nameEl) nameEl.textContent = brandName();
    btn.addEventListener('click', openBrandManager);
  }
}

// ── Self-wire inline handlers + init (app.js does not import this module) ──
Object.assign(window, { openBrandManager, closeBrandManager, exportActiveBrand });

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initTopBarButton);
} else {
  _initTopBarButton();
}
