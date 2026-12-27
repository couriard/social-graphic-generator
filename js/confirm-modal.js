// Generic confirm-modal component.
//
// Replaces the two near-identical delete-confirmation systems (layer delete +
// image/video variant delete). One overlay in the markup (#confirmModal), one
// open function that takes a message and a confirm callback.
//
// Usage:
//   openConfirm({ title, sub, confirmLabel, onConfirm });
// The callback runs on confirm; the modal closes itself either way.
//
// Dialog semantics: the markup carries role="dialog" aria-modal="true"
// aria-labelledby (pointing at the title). This module owns focus
// management: focus moves to the primary (confirm) button on open, is
// trapped inside the modal via Tab/Shift+Tab while open, and is returned to
// whatever triggered the modal on close. Escape-to-close is NOT handled
// here — js/keyboard.js is the one central document-level keydown handler
// for the whole app (see its _closeTopOverlay), and it already calls
// window.cancelConfirm() for this modal. Keeping Escape out of this module
// avoids two listeners racing on the same key.

let _onConfirm = null;
let _lastTrigger = null;

function _els() {
  return {
    overlay: document.getElementById('confirmModal'),
    title:   document.getElementById('confirmModalTitle'),
    sub:     document.getElementById('confirmModalSub'),
    confirm: document.getElementById('confirmModalConfirm'),
  };
}

function _focusableEls(overlay) {
  return Array.from(overlay.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
  )).filter(el => !el.disabled && el.offsetParent !== null);
}

// Tab-trap only; Escape is owned by js/keyboard.js's central handler.
function _onKeydown(e) {
  if (e.key !== 'Tab') return;
  const { overlay } = _els();
  if (!overlay || overlay.style.display === 'none') return;
  const focusable = _focusableEls(overlay);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

export function openConfirm({ title = 'Are you sure?', sub = "This can't be undone.", confirmLabel = 'Delete', onConfirm } = {}) {
  const { overlay, title: t, sub: s, confirm } = _els();
  if (!overlay) return;
  t.textContent = title;
  s.textContent = sub;
  confirm.textContent = confirmLabel;
  _onConfirm = typeof onConfirm === 'function' ? onConfirm : null;
  _lastTrigger = document.activeElement;
  overlay.style.display = 'flex';
  document.addEventListener('keydown', _onKeydown);
  // Move focus synchronously (not via requestAnimationFrame, which is
  // throttled/skipped entirely in a backgrounded/hidden document) — the
  // overlay's display is already set to flex above so the button is laid
  // out and focusable immediately.
  confirm.focus();
}

function _close() {
  const { overlay } = _els();
  if (overlay) overlay.style.display = 'none';
  document.removeEventListener('keydown', _onKeydown);
  if (_lastTrigger && typeof _lastTrigger.focus === 'function') {
    _lastTrigger.focus();
  }
  _lastTrigger = null;
}

// Close without acting. Guarded so an overlay-background click only closes when
// the click landed on the overlay itself (mirrors the old modals' behaviour).
export function cancelConfirm(e) {
  const { overlay } = _els();
  if (e && overlay && e.target !== overlay) return;
  _onConfirm = null;
  _close();
}

export function acceptConfirm() {
  const cb = _onConfirm;
  _onConfirm = null;
  _close();
  if (cb) cb();
}
