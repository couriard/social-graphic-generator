// Export dropdown: turns the single "Export PNG" button into a menu offering
// PNG, JPEG, Animated GIF, WebM and MP4, each with a quality preset. GIF and
// video rows are disabled (with a tooltip explaining why) until a video layer
// holds a clip.
//
// Built entirely in JS and attached to the existing top-bar Export button, so
// index.html needs no edit. The button's inline
// onclick="exportPNG()" is neutralised on init and replaced with menu wiring.

import { captureStill, stillFilename } from './export.js';
import { captureMoving, friendlyMovingError, hasVideoContent } from './export-video.js';

const NO_VIDEO_TIP = 'Add a video layer with a clip to export a GIF or video.';

// Format catalogue. `moving` items need video content; `preset` is the default
// quality preset offered.
const FORMATS = [
  { id: 'png',  label: 'PNG',          hint: 'Sharp, transparent',  moving: false },
  { id: 'jpeg', label: 'JPEG',         hint: 'Smaller, white bg',   moving: false },
  { id: 'gif',  label: 'Animated GIF', hint: 'Looping, wide reach', moving: true  },
  { id: 'webm', label: 'WebM video',   hint: 'Best quality/size',   moving: true  },
  { id: 'mp4',  label: 'MP4 video',    hint: 'Most compatible',     moving: true  },
];

// Quality presets offered for GIF/video export (PNG/JPEG ignore these — they
// have no frame rate or resolution scale to trade off). Labelled exactly
// "High" / "Medium" / "Low" ("Balanced"/"Smaller" didn't
// tell people what they'd actually get). `backend` is the preset key the encoding
// pipeline (js/export-video.js) understands — each label maps to its own
// tier ('balanced' / 'medium' / 'small'). High is the default, matching the
// previous "Balanced" default.
const PRESETS = [
  { id: 'high',   label: 'High',   backend: 'balanced', hint: 'Full resolution, smoothest' },
  { id: 'medium', label: 'Medium', backend: 'medium',   hint: 'Balanced size and quality' },
  { id: 'low',    label: 'Low',    backend: 'small',    hint: 'Smallest file, fastest' },
];

let menuEl = null;
let btnEl = null;
let busy = false;

// ── Build ────────────────────────────────────────────────────────────────────

function _svgDownload() {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3"/></svg>';
}

function _resetButton() {
  if (!btnEl) return;
  btnEl.disabled = false;
  btnEl.classList.remove('is-busy');
  btnEl.innerHTML = `${_svgDownload()}Export<svg class="export-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`;
}

function _buildMenu() {
  const menu = document.createElement('div');
  menu.className = 'export-menu';
  menu.id = 'exportMenu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;

  const hasVideo = hasVideoContent();

  FORMATS.forEach(f => {
    const row = document.createElement('div');
    row.className = 'export-menu-row';
    const disabled = f.moving && !hasVideo;
    if (disabled) row.classList.add('is-disabled');

    row.innerHTML = `
      <button class="export-item" data-format="${f.id}" ${disabled ? 'disabled' : ''}
              role="menuitem" ${disabled ? `title="${NO_VIDEO_TIP}"` : ''}>
        <span class="export-item-label">${f.label}</span>
        <span class="export-item-hint">${f.hint}</span>
      </button>
    `;

    // Preset chooser appears on hover/focus for exports that have presets.
    const item = row.querySelector('.export-item');
    if (!disabled) {
      item.addEventListener('click', () => _startExport(f.id, item.dataset.preset || 'balanced'));
    }
    menu.appendChild(row);
  });

  // Preset toggle at the foot of the menu (applies to whichever format you pick).
  const presetBar = document.createElement('div');
  presetBar.className = 'export-preset-bar';
  presetBar.innerHTML = `<span class="export-preset-label">Quality</span>`;
  PRESETS.forEach((p, i) => {
    const b = document.createElement('button');
    b.className = 'export-preset' + (i === 0 ? ' is-active' : '');
    b.dataset.preset = p.backend; // key the encoding pipeline understands
    b.title = p.hint;
    b.textContent = p.label;
    b.addEventListener('click', () => {
      presetBar.querySelectorAll('.export-preset').forEach(x => x.classList.remove('is-active'));
      b.classList.add('is-active');
    });
    presetBar.appendChild(b);
  });
  menu.appendChild(presetBar);

  return menu;
}

function _activePreset() {
  return menuEl?.querySelector('.export-preset.is-active')?.dataset.preset || 'balanced';
}

// ── Open / close ──────────────────────────────────────────────────────────────

function _openMenu() {
  if (busy || !menuEl) return;
  // Rebuild rows so disabled state reflects current video content.
  const fresh = _buildMenu();
  menuEl.replaceWith(fresh);
  menuEl = fresh;
  menuEl.hidden = false;
  btnEl.setAttribute('aria-expanded', 'true');
  setTimeout(() => document.addEventListener('click', _onOutside, { once: true }), 0);
}

function _closeMenu() {
  if (!menuEl) return;
  menuEl.hidden = true;
  btnEl?.setAttribute('aria-expanded', 'false');
}

function _onOutside(e) {
  if (menuEl && !menuEl.hidden && !menuEl.contains(e.target) && e.target !== btnEl && !btnEl.contains(e.target)) {
    _closeMenu();
  } else if (menuEl && !menuEl.hidden) {
    document.addEventListener('click', _onOutside, { once: true });
  }
}

// ── Progress UI on the button ─────────────────────────────────────────────────

function _setProgress(label, frac) {
  if (!btnEl) return;
  const pct = frac == null ? '' : ` ${Math.round(frac * 100)}%`;
  btnEl.classList.add('is-busy');
  btnEl.innerHTML = `<span class="export-spinner"></span>${label}${pct}`;
}

// ── Download helper ────────────────────────────────────────────────────────────

function _downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.download = filename; a.href = url;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function _movingFilename(ext) {
  return stillFilename('png').replace(/\.png$/, `.${ext}`);
}

// ── Run an export ──────────────────────────────────────────────────────────────

async function _startExport(format, _presetHint) {
  if (busy) return;
  _closeMenu();
  busy = true;
  btnEl.disabled = true;
  const preset = _activePreset();

  try {
    if (format === 'png' || format === 'jpeg') {
      _setProgress(`Rendering ${format.toUpperCase()}…`, null);
      const dataUrl = await captureStill(format);
      _downloadBlob(await (await fetch(dataUrl)).blob(), stillFilename(format));
      window.toast?.(`Exported ${stillFilename(format)}`, 'success');
    } else {
      const labels = { gif: 'GIF', webm: 'WebM', mp4: 'MP4' };
      _setProgress(`Encoding ${labels[format]}…`, 0);
      const { blob, ext, note } = await captureMoving({
        format, preset,
        onProgress: frac => _setProgress(`Encoding ${labels[format]}…`, frac),
      });
      const filename = _movingFilename(ext);
      _downloadBlob(blob, filename);
      const kb = Math.round(blob.size / 1024);
      window.toast?.(`Exported ${filename} (${kb > 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB'})`, 'success');
      if (note) window.toast?.(note, 'info', 6000);
    }
  } catch (e) {
    console.error('[export-menu]', e);
    const msg = (format === 'png' || format === 'jpeg')
      ? 'Export failed — see console for details.'
      : friendlyMovingError(e);
    window.toast?.(msg, 'error', 6000);
  } finally {
    busy = false;
    _resetButton();
  }
}

// ── Init ───────────────────────────────────────────────────────────────────────

// Inject the menu stylesheet once (added from here
// rather than in index.html).
function _injectStyles() {
  if (document.getElementById('exportMenuStyles')) return;
  const link = document.createElement('link');
  link.id = 'exportMenuStyles';
  link.rel = 'stylesheet';
  link.href = 'css/export-menu.css';
  document.head.appendChild(link);
}

export function initExportMenu() {
  _injectStyles();
  // The Export button is the first .top-bar-btn without an icon-only class,
  // carrying onclick="exportPNG()". Find it robustly.
  btnEl = [...document.querySelectorAll('.top-bar-btn')]
    .find(b => /exportPNG/.test(b.getAttribute('onclick') || ''));
  if (!btnEl) { console.warn('[export-menu] Export button not found'); return; }

  // Neutralise the inline handler; the menu owns the click now.
  btnEl.removeAttribute('onclick');
  btnEl.classList.add('export-btn');
  btnEl.setAttribute('aria-haspopup', 'menu');
  btnEl.setAttribute('aria-expanded', 'false');

  // Wrap the button so the absolutely-positioned menu anchors to it.
  const wrap = document.createElement('div');
  wrap.className = 'export-wrap';
  btnEl.parentNode.insertBefore(wrap, btnEl);
  wrap.appendChild(btnEl);

  menuEl = _buildMenu();
  wrap.appendChild(menuEl);
  _resetButton();

  btnEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menuEl.hidden) _openMenu(); else _closeMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menuEl && !menuEl.hidden) _closeMenu();
  });
}
