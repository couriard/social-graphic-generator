// Local-fonts helper: lets a text layer use a font that's
// installed on THIS computer rather than one shipped by the brand or loaded
// from Google Fonts.
//
// Two mechanisms, tried in this order:
//  1. The Local Font Access API (`window.queryLocalFonts()`) — Chromium-only,
//     gated behind a permission prompt that must be triggered by a real user
//     click. Returns every installed font, so it's the good path when it's
//     there.
//  2. A curated list of ~30 common system fonts (Helvetica, Arial, Georgia,
//     etc.), filtered down to only the ones actually present in this browser
//     via `document.fonts.check()` — the fallback for Firefox/Safari, or for
//     Chrome if the user declines the permission prompt.
//
// Nothing here is brand-specific: this is a browser
// capability, not a brand asset.

// Curated fallback list: common system fonts across macOS and Windows.
// document.fonts.check() below trims this down to only what's genuinely on
// the machine running the app — nothing here is ever shown unverified.
const FALLBACK_FONT_NAMES = [
  'Helvetica Neue', 'Helvetica', 'Arial', 'Arial Black', 'Verdana', 'Tahoma',
  'Trebuchet MS', 'Segoe UI', 'Calibri', 'Cambria', 'Consolas',
  'Georgia', 'Times New Roman', 'Times', 'Palatino', 'Garamond', 'Baskerville',
  'Didot', 'Bookman Old Style', 'Century Gothic', 'Rockwell',
  'Futura', 'Gill Sans', 'Avenir', 'Avenir Next', 'Optima',
  'Franklin Gothic Medium', 'American Typewriter', 'Copperplate', 'Papyrus',
  'Courier New', 'Courier', 'Menlo', 'Monaco', 'Consolas', 'Lucida Console',
  'Comic Sans MS', 'Impact',
];

export function isLocalFontAccessSupported() {
  return typeof window.queryLocalFonts === 'function';
}

// Availability check, used both to build the fallback list and to re-verify
// a saved local font on restore.
//
// document.fonts.check() alone is NOT reliable here: verified empirically
// (2026-07-19) that Chrome returns true for it even for a fabricated family
// name that matches nothing installed and nothing loaded — because check()
// really answers "would using this font stack require a network fetch",
// and a plain system-font request never does, real family or not. Using it
// alone would make the restore-fallback toast (the whole
// portability point) effectively never fire.
//
// So this uses the classic, more reliable probe: render a wide test string
// in "<name>, <generic>" and compare its measured canvas width against the
// generic alone. If the named family is genuinely installed, its glyph
// metrics differ from the generic's and the width changes; if it isn't, the
// browser silently falls back to the generic and the width matches exactly.
// Checked against three generic families (a real font matching one
// coincidentally by pixel-width is very unlikely to match all three).
const _MEASURE_TEXT = 'mmmmmmmmmmlli';
const _MEASURE_SIZE = '72px';
const _GENERIC_FAMILIES = ['monospace', 'sans-serif', 'serif'];

let _measureCtx = null;
function _getMeasureCtx() {
  if (!_measureCtx) _measureCtx = document.createElement('canvas').getContext('2d');
  return _measureCtx;
}

let _genericWidths = null;
function _getGenericWidths() {
  if (_genericWidths) return _genericWidths;
  const ctx = _getMeasureCtx();
  _genericWidths = {};
  _GENERIC_FAMILIES.forEach(fam => {
    ctx.font = `${_MEASURE_SIZE} ${fam}`;
    _genericWidths[fam] = ctx.measureText(_MEASURE_TEXT).width;
  });
  return _genericWidths;
}

export function isFontAvailable(family) {
  const name = (family || '').trim().replace(/"/g, '\\"');
  if (!name) return false;
  try {
    const ctx = _getMeasureCtx();
    const generics = _getGenericWidths();
    return _GENERIC_FAMILIES.some(fam => {
      ctx.font = `${_MEASURE_SIZE} "${name}", ${fam}`;
      return Math.abs(ctx.measureText(_MEASURE_TEXT).width - generics[fam]) > 0.5;
    });
  } catch { return false; }
}

// Computed once per page load (the set of installed system fonts doesn't
// change mid-session) and reused by every panel that asks.
let _fallbackCache = null;
export function getFallbackFonts() {
  if (_fallbackCache) return _fallbackCache;
  _fallbackCache = FALLBACK_FONT_NAMES.filter(isFontAvailable);
  return _fallbackCache;
}

// Session cache of the last successful queryLocalFonts() browse — null until
// the user has browsed at least once. Kept in module state (not
// sessionStorage): the raw family list itself carries no reason to survive a
// reload, and re-browsing is one click away behind the same permission the
// browser already remembers for the origin.
let _localFamiliesCache = null;
export function getCachedLocalFamilies() { return _localFamiliesCache; }

// Set once a browse attempt is denied (SecurityError / NotAllowedError, or
// the user dismissing the browser's own font-picker/consent UI) so later
// panel renders skip straight to the fallback list instead of re-offering a
// browse button that will just fail again silently.
let _permissionDenied = false;
export function wasLocalFontAccessDenied() { return _permissionDenied; }

// Trigger the Local Font Access permission prompt and return the deduped,
// sorted list of installed family names. Must be called from a real user
// gesture (a click handler) — the browser rejects it otherwise. Throws an
// Error with `.code` of 'unsupported' (non-Chromium) or 'denied' (permission
// refused / API call failed) so the caller can show the right message.
export async function browseLocalFonts() {
  if (!isLocalFontAccessSupported()) {
    const err = new Error('Local Font Access API is not available in this browser.');
    err.code = 'unsupported';
    throw err;
  }
  try {
    const fonts = await window.queryLocalFonts();
    const families = [...new Set(fonts.map(f => f.family))].sort((a, b) => a.localeCompare(b));
    _localFamiliesCache = families;
    _permissionDenied = false;
    return families;
  } catch (e) {
    _permissionDenied = true;
    const err = new Error('Local font access was denied.');
    err.code = 'denied';
    err.cause = e;
    throw err;
  }
}
