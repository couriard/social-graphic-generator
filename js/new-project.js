// New project picker.
//
// Offers "Blank canvas" or a template to start from, replacing the implicit
// "always the same template" behaviour. Built as a simple picker whose template
// list comes from the active brand's `templates` (SCHEMA.md §4.7), so brand
// templates slot in without markup changes. Also the "start fresh" path that
// coordinates with autosave/restore: choosing anything clears the recovered
// session first.
//
//   • Blank canvas  → NO layers at all, title "Untitled";
//     the canvas shows its dashed-outline "Add layer" empty state. Built
//     in-session (no reload) after clearing the autosave, so the blank state
//     becomes the new autosave.
//   • A template    → clears the autosave and reloads; the app seeds that
//     template on the clean load (one today; the picker is ready for more).

import { LAYER_ELS, ALL_LAYERS, layerStore } from './state.js';
import { getTemplates, getPalette, resolvePath } from './brand.js';
import { clearAutosave, persistNow, dismissRestoreNotice } from './persistence.js';
import { openConfirm } from './confirm-modal.js';
import { forgetPlaylist } from './video-playlist.js';

// ── Modal open / close ──────────────────────────────────────────────────────
export function openNewProject() {
  _renderGrid();
  const overlay = document.getElementById('newProjectModal');
  if (overlay) overlay.style.display = 'flex';
}

export function closeNewProject(e) {
  const overlay = document.getElementById('newProjectModal');
  if (e && overlay && e.target !== overlay) return;   // ignore inner clicks
  if (overlay) overlay.style.display = 'none';
}

// ── Picker grid ──────────────────────────────────────────────────────────────
function _renderGrid() {
  const grid = document.getElementById('npGrid');
  if (!grid) return;
  grid.innerHTML = '';

  // Blank canvas card (always first).
  grid.appendChild(_card({
    title: 'Blank canvas',
    sub: 'Start with no layers',
    thumbHtml: `<div class="np-thumb-blank">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v15m7.5-7.5h-15"/></svg>
    </div>`,
    onClick: chooseBlank,
  }));

  // Template cards from the active brand.
  getTemplates().forEach(t => {
    grid.appendChild(_card({
      title: t.name || t.id,
      sub: t.title && t.title !== t.name ? t.title : 'Template',
      thumbHtml: `<div class="np-thumb-tmpl">${_templateThumbInner(t)}</div>`,
      onClick: () => chooseTemplate(t.id),
    }));
  });
}

// A best-effort visual for a template card: its background colour preset as the
// fill, with a small stacked-layers glyph. (A real rendered preview belongs with
// the export/thumbnail work; this keeps the card legible and on-brand.)
function _templateThumbInner(t) {
  const bgLayer = (t.layers || []).find(l => l.section === 'backgrounds' && l.asset);
  const palette = getPalette();
  let fill = palette.pageBackground || '#13122a';
  return `<div style="position:absolute;inset:0;background:${fill}"></div>
    <svg viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.5)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" style="position:relative;width:22px;height:22px">
      <path d="M12 2l9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 17l9 5 9-5"/>
    </svg>`;
}

function _card({ title, sub, thumbHtml, onClick }) {
  const card = document.createElement('button');
  card.className = 'np-card';
  card.type = 'button';
  card.innerHTML = `
    <div class="np-thumb">${thumbHtml}</div>
    <div class="np-card-title">${_esc(title)}</div>
    <div class="np-card-sub">${_esc(sub)}</div>`;
  card.addEventListener('click', onClick);
  return card;
}

function _esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ── Blank canvas ─────────────────────────────────────────────────────────────
// Confirm (it discards current work), then remove every layer, retitle
// "Untitled", clear the autosave and persist the blank (zero-layer) state.
export function chooseBlank() {
  closeNewProject();
  openConfirm({
    title: 'Start a blank project?',
    sub: 'This clears the current composition and starts an empty canvas.',
    confirmLabel: 'Blank canvas',
    onConfirm: async () => {
      await clearAutosave();
      _clearAllLayers();
      persistNow();
      // The user has now acted on the restored session (replaced it), so the
      // "Restored your last session" banner is stale — clear it immediately
      // rather than leaving it lingering.
      dismissRestoreNotice();
      window.toast?.('New blank project', 'success');
    },
  });
}

// Remove EVERY layer — a blank project starts with none.
// The canvas's dashed-outline "Add layer" empty state takes over (shown by
// updateCanvasEmptyState, which reads the now-empty layer store).
function _clearAllLayers() {
  for (const layer of [...layerStore.all()]) _removeLayer(layer.id);

  // Title → "Untitled".
  const titleEl = document.getElementById('topBarTitle');
  if (titleEl) titleEl.textContent = 'Untitled';
  document.title = 'Untitled';

  // Nothing left to select; refresh the canvas chrome.
  window.updateCanvasEmptyState?.();
  window.zoomFit?.();
}

// Remove one layer's DOM + store bookkeeping (mirrors modals._deleteLayer's
// essential steps without the sibling-select / confirm behaviour).
function _removeLayer(id) {
  // Release any Playlist this layer owns (rAF tick loop + transition overlay
  // canvas + GL renderer) — mirrors modals._deleteLayer's same guard so New
  // project / blank-canvas doesn't leak a running video layer.
  forgetPlaylist(id);
  const li     = document.querySelector(`.layer-item[data-layer="${id}"]`);
  const canvas = LAYER_ELS[id];
  const opts   = document.getElementById('opts-' + id);
  if (canvas) { canvas.remove(); LAYER_ELS[id] = null; }
  if (opts)   opts.remove();
  if (li)     li.remove();
  const ai = ALL_LAYERS.indexOf(id);
  if (ai > -1) ALL_LAYERS.splice(ai, 1);
  layerStore.remove(id);
}

// ── Start from a template ────────────────────────────────────────────────────
// Confirm, clear the autosave, then reload — the app seeds the brand's template
// on a clean load. (With one template today this is the brand default; the id is
// recorded for when multiple templates exist and the seeder can honour it.)
export function chooseTemplate(templateId) {
  closeNewProject();
  openConfirm({
    title: 'Start from this template?',
    sub: 'This clears the current session and loads the template fresh.',
    confirmLabel: 'Use template',
    onConfirm: async () => {
      await clearAutosave();
      // Acted on immediately even though the reload below will also start with
      // a clean autosave — avoids the banner lingering on screen during the
      // brief moment before the page actually reloads.
      dismissRestoreNotice();
      try { sessionStorage.setItem('sgg_pending_template', templateId || ''); } catch { /* private mode */ }
      location.reload();
    },
  });
}

export function initNewProject() {
  Object.assign(window, { openNewProject, closeNewProject });
}
