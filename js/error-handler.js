// Global safety net: surfaces uncaught errors and unhandled promise
// rejections as a toast, so a failure never happens silently with zero
// visible feedback. This is a backstop, not a replacement for specific
// in-context error handling — modules should still catch and report their
// own errors with a specific message where possible.
import { toast } from './toast.js';

function _messageFrom(reasonOrError) {
  if (!reasonOrError) return 'Something went wrong.';
  if (typeof reasonOrError === 'string') return reasonOrError;
  if (reasonOrError.message) return reasonOrError.message;
  try {
    return String(reasonOrError);
  } catch {
    return 'Something went wrong.';
  }
}

window.addEventListener('unhandledrejection', (event) => {
  toast(_messageFrom(event.reason), 'error');
});

window.addEventListener('error', (event) => {
  // Ignore resource load errors (img/script/link failing to load) — those
  // fire as plain Events with no .message and aren't actionable here.
  if (!(event.error || event.message)) return;
  toast(_messageFrom(event.error || event.message), 'error');
});
