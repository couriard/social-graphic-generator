// Saved-projects library modal — opened from the top-bar Open button.
//
// Repurposes what used to be a direct file-picker trigger into a proper
// library: every project saved via the top-bar Save button
// (js/persistence.js saveCurrentProjectToLibrary, wired into saveProjectFile)
// is listed here — name, saved date, and open/rename/delete actions — plus
// an "Open file…" row that still reaches the original external-file picker
// (js/persistence.js openProjectFile), so that path stays available.
//
// UNSAVED-WORK GUARD: opening a library item replaces the whole canvas. If the
// current session has edits since its last save/open (js/persistence.js
// isDirty()), the generic confirm modal (js/confirm-modal.js) is shown first,
// Cancel included, before anything is applied — error prevention over a
// destructive action (NN heuristic #5).

import {
  listLibraryProjects, openLibraryProject, renameLibraryProject,
  deleteLibraryProject, isDirty, getCurrentProjectId,
} from './persistence.js';
import { openConfirm } from './confirm-modal.js';

// ── Modal open / close ──────────────────────────────────────────────────────

export function openProjectLibrary() {
  const overlay = document.getElementById('projectLibraryModal');
  if (!overlay) return;
  overlay.style.display = 'flex';
  _render();
}

export function closeProjectLibrary(e) {
  const overlay = document.getElementById('projectLibraryModal');
  if (e && overlay && e.target !== overlay) return; // ignore clicks inside the panel
  if (overlay) overlay.style.display = 'none';
}

// ── List rendering ───────────────────────────────────────────────────────────

async function _render() {
  const body = document.getElementById('plBody');
  if (!body) return;
  body.innerHTML = '<div class="pl-loading">Loading your projects…</div>';
  const projects = await listLibraryProjects();
  body.innerHTML = '';
  if (!projects.length) {
    body.appendChild(_emptyState());
    return;
  }
  const activeId = getCurrentProjectId();
  projects.forEach(p => body.appendChild(_row(p, p.id === activeId)));
}

function _emptyState() {
  const el = document.createElement('div');
  el.className = 'pl-empty';
  el.innerHTML = `
    <p class="pl-empty-title">No saved projects yet.</p>
    <p class="pl-empty-sub">Hit Save in the top bar to add this one.</p>`;
  return el;
}

function _row(project, isActive) {
  const row = document.createElement('div');
  row.className = 'pl-row' + (isActive ? ' is-active' : '');
  row.dataset.id = project.id;

  // Whole-row click target (name + date). A plain div, not a <button>, so it
  // can safely host the inline rename <input> later without nesting one
  // interactive control inside another.
  const info = document.createElement('div');
  info.className = 'pl-row-info';
  info.tabIndex = 0;
  info.setAttribute('role', 'button');
  info.title = isActive ? 'Currently open' : 'Open this project';
  info.innerHTML = `
    <span class="pl-row-name">${_esc(project.name || 'Untitled')}</span>
    <span class="pl-row-date">${_esc(_formatDate(project.savedAt))}${isActive ? ' · Currently open' : ''}</span>`;
  const activate = () => _confirmOpen(project);
  info.addEventListener('click', activate);
  info.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
  });
  row.appendChild(info);

  const actions = document.createElement('div');
  actions.className = 'pl-row-actions';
  actions.appendChild(_iconBtn('Rename', _renameIconSVG(), () => _startRename(row, project)));
  actions.appendChild(_iconBtn('Delete', _deleteIconSVG(), () => _confirmDelete(project), 'danger'));
  row.appendChild(actions);

  return row;
}

function _iconBtn(label, svg, onClick, variant) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pl-row-icon-btn' + (variant ? ` pl-row-icon-btn-${variant}` : '');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.innerHTML = svg;
  btn.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return btn;
}

function _renameIconSVG() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z"/><path d="M19.5 12v7.5A2.25 2.25 0 0117.25 21.75H4.5A2.25 2.25 0 012.25 19.5V6.75A2.25 2.25 0 014.5 4.5H12"/></svg>`;
}

function _deleteIconSVG() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>`;
}

function _formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const datePart = d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const timePart = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${datePart} · ${timePart}`;
}

function _esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ── Open (guarded by the unsaved-work confirm) ───────────────────────────────

function _confirmOpen(project) {
  // Already the open project — nothing to lose, nothing to reload.
  if (project.id === getCurrentProjectId()) { closeProjectLibrary(); return; }
  const doOpen = async () => {
    closeProjectLibrary();
    const ok = await openLibraryProject(project.id);
    window.toast?.(
      ok ? `Opened "${project.name || 'Untitled'}".` : "Couldn't open that project.",
      ok ? 'success' : 'error'
    );
  };
  if (isDirty()) {
    openConfirm({
      title: 'Open this project?',
      sub: "You'll lose your unsaved changes to the current project.",
      confirmLabel: 'Open anyway',
      onConfirm: doOpen,
    });
  } else {
    doOpen();
  }
}

// ── Rename (click-anywhere inline edit — mirrors js/title-editor.js) ────────

function _startRename(row, project) {
  const info = row.querySelector('.pl-row-info');
  const nameEl = row.querySelector('.pl-row-name');
  if (!info || !nameEl || info.querySelector('.pl-row-rename-input')) return;
  const current = project.name || 'Untitled';
  nameEl.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'pl-row-rename-input';
  input.value = current;
  info.insertBefore(input, nameEl);
  input.focus();
  input.select();
  // The input lives inside .pl-row-info, which owns its own click/keydown
  // handlers for "open this project" — stop those from firing while editing.
  input.addEventListener('click', (e) => e.stopPropagation());
  const commit = async () => {
    const val = input.value.trim();
    input.remove();
    nameEl.style.display = '';
    if (!val || val === current) return;
    const updated = await renameLibraryProject(project.id, val);
    if (updated) {
      project.name = updated.name;
      nameEl.textContent = updated.name;
      info.title = project.id === getCurrentProjectId() ? 'Currently open' : 'Open this project';
      window.toast?.('Renamed.', 'success');
    } else {
      window.toast?.("Couldn't rename that project.", 'error');
    }
  };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { input.value = current; input.blur(); }
  });
}

// ── Delete (trash icon → confirm, error prevention before a destructive act) ─

function _confirmDelete(project) {
  openConfirm({
    title: `Delete "${project.name || 'Untitled'}"?`,
    sub: "This can't be undone.",
    confirmLabel: 'Delete',
    onConfirm: async () => {
      await deleteLibraryProject(project.id);
      window.toast?.('Project deleted.', 'success');
      _render();
    },
  });
}
