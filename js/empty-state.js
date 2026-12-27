// Shared empty-state component — the ONE app-wide empty state.
//
// Every empty panel (image panels, video panel, Brand Manager tabs, future
// panels) renders through this so they are visually identical: a large muted
// icon, a title, an optional one-line subtitle, and an optional primary
// action button.
//
// PUBLIC API
// ----------
//   buildEmptyState({ icon, title, sub, actionLabel, onAction, tone, id })
//     → returns a detached <div class="empty-state"> element. Caller inserts
//       it wherever it wants and toggles its display.
//
//   renderEmptyState(mount, opts)
//     → clears `mount` (an element or element id) and appends a fresh empty
//       state built from `opts`. Returns the created element.
//
//   EMPTY_STATE_ICONS — a small named library of inline-SVG path strings, so
//     call sites reference an icon by name ('image', 'video', 'sparkles', …)
//     instead of pasting raw SVG. Pass a name string OR your own raw
//     '<path .../>' markup as `icon`.
//
// OPTIONS
//   icon        string  icon name (see EMPTY_STATE_ICONS) or raw inner-SVG
//                       markup. Omit for the default 'image' icon.
//   title       string  the headline line (required in practice).
//   sub         string  optional second line, quieter than the title.
//   actionLabel string  optional — when set (with onAction), a primary button
//                       is rendered below the text.
//   onAction    fn      click handler for the action button.
//   tone        string  icon accent colour, one of 'static' | 'html' |
//                       'colour' | 'video' | 'text' | 'neutral'. Defaults to
//                       'static' (emerald) to match the existing image panels.
//   id          string  optional id set on the returned root element.
//
// The component is pure DOM (no innerHTML for untrusted data): title/sub/label
// are set via textContent, so it is safe to pass user-derived strings.

// Named inline-SVG icon library. Values are the inner markup of a
// 24×24 stroke icon (Heroicons-style), reused across panels so every empty
// state pulls from the same visual set. Add new names here, never inline SVG
// at the call site.
export const EMPTY_STATE_ICONS = {
  image:    '<path d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"/>',
  video:    '<path d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9a2.25 2.25 0 002.25-2.25v-9a2.25 2.25 0 00-2.25-2.25h-9A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z"/>',
  sparkles: '<path d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z"/>',
  archive:  '<path d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-.375c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v.375c0 .621.504 1.125 1.125 1.125z"/>',
  document: '<path d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"/>',
  folder:   '<path d="M2.25 12.75V12A2.25 2.25 0 014.5 9.75h15A2.25 2.25 0 0121.75 12v.75m-8.69-6.44l-2.12-2.12a1.5 1.5 0 00-1.061-.44H4.5A2.25 2.25 0 002.25 6v12a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9a2.25 2.25 0 00-2.25-2.25h-5.379a1.5 1.5 0 01-1.06-.44z"/>',
  text:     '<path d="M6.75 3.75h10.5m-8.25 0v16.5m3.75-16.5v3m0 0h-3.75m3.75 0h3.75"/>',
  audio:    '<path d="M9 18V5l12-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zm12-2a3 3 0 11-6 0 3 3 0 016 0z"/>',
  component:'<path d="M7 8l-4 4 4 4M17 8l4 4-4 4M14 4l-4 16"/>',
};

// Which categorical accent a tone maps to (matches css/tokens.css --cat-*).
const _VALID_TONES = new Set(['static', 'html', 'colour', 'video', 'text', 'neutral']);

// Resolve the icon inner-SVG for a given icon option: a known name, raw
// markup, or the default.
function _iconMarkup(icon) {
  if (!icon) return EMPTY_STATE_ICONS.image;
  if (EMPTY_STATE_ICONS[icon]) return EMPTY_STATE_ICONS[icon];
  return icon; // treat as raw inner-SVG markup supplied by the caller
}

export function buildEmptyState({ icon, title = '', sub = '', actionLabel = '', onAction = null, tone = 'static', id = '' } = {}) {
  const root = document.createElement('div');
  root.className = 'empty-state';
  if (id) root.id = id;
  if (tone && _VALID_TONES.has(tone) && tone !== 'static') root.dataset.tone = tone;

  const iconWrap = document.createElement('div');
  iconWrap.className = 'empty-state-icon';
  // Icon markup is from our own controlled library (or caller-supplied SVG,
  // never user text), so building the <svg> shell with innerHTML is safe here.
  iconWrap.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" ' +
    'stroke-linecap="round" stroke-linejoin="round">' + _iconMarkup(icon) + '</svg>';
  root.appendChild(iconWrap);

  const titleEl = document.createElement('span');
  titleEl.className = 'empty-state-title';
  titleEl.textContent = title;
  root.appendChild(titleEl);

  if (sub) {
    const subEl = document.createElement('span');
    subEl.className = 'empty-state-sub';
    subEl.textContent = sub;
    root.appendChild(subEl);
  }

  if (actionLabel) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'empty-state-action';
    btn.textContent = actionLabel;
    if (typeof onAction === 'function') btn.addEventListener('click', onAction);
    root.appendChild(btn);
  }

  return root;
}

export function renderEmptyState(mount, opts = {}) {
  const el = typeof mount === 'string' ? document.getElementById(mount) : mount;
  if (!el) return null;
  el.textContent = '';
  const node = buildEmptyState(opts);
  el.appendChild(node);
  return node;
}
