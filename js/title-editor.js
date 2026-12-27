// Editable top-bar title.
import { scheduleAutosave } from './persistence.js';

// Hidden ruler for measuring input text width.
const _titleRuler = (() => {
  const el = document.createElement('span');
  el.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;font-size:12px;font-weight:600;font-family:inherit;letter-spacing:-0.01em;white-space:pre;padding:3px 9px;';
  document.body.appendChild(el);
  return el;
})();

function _sizeTitleInput(input) {
  _titleRuler.textContent = input.value || ' ';
  input.style.width = _titleRuler.offsetWidth + 'px';
}

export function startTitleEdit() {
  const span = document.getElementById('topBarTitle');
  if (!span || document.getElementById('topBarTitleInput')) return;
  const current = span.textContent.trim();
  span.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'top-bar-title-input';
  input.id = 'topBarTitleInput';
  input.value = current;
  span.parentNode.appendChild(input);
  _sizeTitleInput(input);
  input.focus();
  input.select();
  input.addEventListener('input', () => _sizeTitleInput(input));
  function commit() {
    span.textContent = input.value.trim() || current;
    span.style.display = '';
    input.remove();
    scheduleAutosave();
  }
  function onOutsideDown(e) {
    if (e.target !== input) { commit(); document.removeEventListener('mousedown', onOutsideDown, true); }
  }
  document.addEventListener('mousedown', onOutsideDown, true);
  input.addEventListener('blur', () => { document.removeEventListener('mousedown', onOutsideDown, true); commit(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { input.value = current; input.blur(); }
  });
}
