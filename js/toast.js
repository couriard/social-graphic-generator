// Toast notification component — the one consistent feedback pattern for
// global actions (export, save, restore) and for errors that have no visible
// home panel to report into.
//
// Rule of thumb: keep the existing inline-status pattern (with spinners) for
// operations that already have a home panel — AI generate, video search —
// since the user is already looking at that panel. Reach for a toast when
// the action is global (export, save/open project) or the failure has no
// natural place to appear (a rejected promise, a thrown error far from any
// panel). Don't double-notify: if a panel already shows inline status for an
// operation, don't also toast it.
//
// Usage: window.toast('Exported fernway-spring-sale.png', 'success')
// Types: 'success' | 'error' | 'info' (default 'info')

const ICONS = {
  success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.75l6 6 9-13.5"/></svg>',
  error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z"/></svg>',
};

const DEFAULT_DURATION = 4500;

function _stack() {
  let stack = document.getElementById('toastStack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'toastStack';
    stack.setAttribute('role', 'region');
    stack.setAttribute('aria-label', 'Notifications');
    document.body.appendChild(stack);
  }
  return stack;
}

/**
 * Show a toast notification.
 * @param {string} message - specific, human-readable text.
 * @param {'success'|'error'|'info'} [type='info']
 * @param {number} [duration=4500] - ms before auto-dismiss; 0 disables auto-dismiss.
 */
export function toast(message, type = 'info', duration = DEFAULT_DURATION) {
  const stack = _stack();
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');

  const icon = document.createElement('span');
  icon.className = 'toast-icon';
  icon.innerHTML = ICONS[type] || ICONS.info;
  icon.setAttribute('aria-hidden', 'true');

  const msg = document.createElement('span');
  msg.className = 'toast-message';
  msg.textContent = message;

  const closeBtn = document.createElement('button');
  closeBtn.className = 'toast-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12"/></svg>';

  let dismissed = false;
  let timer = null;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    if (timer) clearTimeout(timer);
    el.classList.remove('toast-visible');
    el.classList.add('toast-leaving');
    el.addEventListener('transitionend', () => el.remove(), { once: true });
    // Safety net in case transitionend doesn't fire (e.g. reduced-motion).
    setTimeout(() => el.remove(), 300);
  };
  closeBtn.addEventListener('click', dismiss);

  el.appendChild(icon);
  el.appendChild(msg);
  el.appendChild(closeBtn);
  stack.appendChild(el);

  // Force layout then add the visible class so the transition runs.
  requestAnimationFrame(() => el.classList.add('toast-visible'));

  if (duration > 0) {
    timer = setTimeout(dismiss, duration);
  }

  return dismiss;
}

// Expose globally so any module
// can call window.toast(...) without an import, and so it's reachable from
// inline onclick handlers without a wiring change.
window.toast = toast;
