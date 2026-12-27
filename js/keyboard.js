// Central keyboard-shortcut handler.
//
// ONE document-level keydown listener owns every editor shortcut so the rules
// (especially the text-entry guard) live in a single place instead of being
// scattered per-key across modules.
//
// THE GUARD (the #1 shortcut bug): none of these shortcuts may fire while focus
// is in an input, textarea, select or contenteditable — otherwise typing "-" in
// the AI prompt would zoom the canvas, Delete in the title field would delete a
// layer, and Cmd+Z would fight the browser's own text undo. So every shortcut
// except Escape is gated behind _isTextEntry(); Escape is always allowed because
// its job there is to blur/cancel the field.
//
// SHORTCUTS
//   Delete / Backspace     delete the selected layer (via the confirm modal)
//   Cmd/Ctrl + D           duplicate the selected layer
//   Cmd/Ctrl + Z           undo            (Save-parent history task)
//   Cmd/Ctrl + Shift + Z   redo
//   Cmd/Ctrl + Y           redo (Windows convention)
//   + / =                  zoom in
//   - / _                  zoom out
//   0                      zoom to fit
//   Escape                 close the topmost open overlay (modal, add-layer menu,
//                          platform/type menu, settings panel)

import { undo, redo } from './history.js';

// True when focus is somewhere the user is entering text — shortcuts must not
// fire so native editing (including text undo) is untouched.
function _isTextEntry(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

// The id of the currently selected layer, or null.
function _selectedLayerId() {
  return document.querySelector('.layer-item.active')?.dataset.layer || null;
}

// Minimal event stub for the inline handlers that expect an event object.
const _stubEvent = () => ({ stopPropagation() {}, preventDefault() {} });

// ── Escape: close whatever overlay is open (topmost first) ──
// Returns true if something was closed, so the caller can swallow the key.
function _closeTopOverlay() {
  // Confirm / delete modal.
  const confirmModal = document.getElementById('confirmModal');
  if (confirmModal && confirmModal.style.display !== 'none' && confirmModal.style.display !== '') {
    window.cancelConfirm?.();
    return true;
  }
  if (confirmModal && getComputedStyle(confirmModal).display !== 'none') {
    window.cancelConfirm?.();
    return true;
  }
  // Settings panel.
  const settings = document.getElementById('settingsModal');
  if (settings && getComputedStyle(settings).display !== 'none') {
    window.closeSettings?.();
    return true;
  }
  // Add-layer menu.
  const addMenu = document.getElementById('layerAddMenu');
  if (addMenu && addMenu.style.display !== 'none') {
    addMenu.style.display = 'none';
    const btn = document.getElementById('btnAddLayer');
    if (btn) {
      const plus = btn.querySelector('.icon-plus'), close = btn.querySelector('.icon-close');
      if (plus)  plus.style.display  = '';
      if (close) close.style.display = 'none';
    }
    return true;
  }
  // Platform / type menus.
  const platMenu = document.getElementById('platMenu');
  const typeMenu = document.getElementById('typeMenu');
  let closed = false;
  if (platMenu && platMenu.style.display !== 'none') { platMenu.style.display = 'none'; closed = true; }
  if (typeMenu && typeMenu.style.display !== 'none') { typeMenu.style.display = 'none'; closed = true; }
  return closed;
}

function _onKeydown(e) {
  const meta = e.metaKey || e.ctrlKey;
  const key  = e.key;

  // Escape works even from within a field (its job there is to cancel), but let
  // an inline field's own Escape handler run first: if focus is in a text entry
  // we do nothing here and let the field handle it.
  if (key === 'Escape') {
    if (_isTextEntry(e.target)) return;   // title/prompt/rename fields self-cancel
    if (_closeTopOverlay()) e.preventDefault();
    return;
  }

  // Every remaining shortcut is suppressed while typing.
  if (_isTextEntry(e.target)) return;

  // ── Undo / redo (Cmd/Ctrl+Z, +Shift = redo; Cmd/Ctrl+Y = redo) ──
  if (meta && (key.toLowerCase() === 'z' || key.toLowerCase() === 'y')) {
    e.preventDefault();
    const wantsRedo = key.toLowerCase() === 'y' || (key.toLowerCase() === 'z' && e.shiftKey);
    if (wantsRedo) redo(); else undo();
    return;
  }

  // ── Duplicate selected layer (Cmd/Ctrl+D) ──
  if (meta && key.toLowerCase() === 'd') {
    e.preventDefault();
    _duplicateSelected();
    return;
  }

  // The rest are plain keys — ignore if a modifier is held so we don't hijack
  // browser/system chords (Cmd+0 reset zoom, Ctrl+- etc.).
  if (meta || e.altKey) return;

  // ── Delete selected layer (Delete / Backspace) via the confirm modal ──
  if (key === 'Delete' || key === 'Backspace') {
    const id = _selectedLayerId();
    if (id) { e.preventDefault(); window.openLayerDeleteModal?.(_stubEvent(), id); }
    return;
  }

  // ── Zoom ──
  if (key === '+' || key === '=') { e.preventDefault(); window.zoomIn?.();  return; }
  if (key === '-' || key === '_') { e.preventDefault(); window.zoomOut?.(); return; }
  if (key === '0')                { e.preventDefault(); window.zoomFit?.(); return; }
}

// Duplicate the selected layer by driving the existing duplicateLayer handler
// off the active list item (it reads e.currentTarget.closest('.layer-item')).
function _duplicateSelected() {
  const li = document.querySelector('.layer-item.active');
  if (!li) return;
  window.duplicateLayer?.({ currentTarget: li, stopPropagation() {} });
}

// Install the single global listener.
export function initKeyboard() {
  document.addEventListener('keydown', _onKeydown);
}
