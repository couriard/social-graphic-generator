// Text layer type.
//
// A first-class layer type alongside colour / image / video / html. Each text
// layer is a full-canvas flex container (`.text-layer`) holding one text box
// (`.text-layer-box`); the flex alignment is driven by a 9-position anchor grid
// (top-left … bottom-right) with a padding inset. Free drag-positioning is a
// larger feature and is deliberately deferred.
//
// Typography comes from the store's text props; brand `fonts` and `palette`
// (js/brand.js) feed the font list and colour swatches, and brand `textStyles`
// appear as one-click presets that set every control at once. Nothing brand-
// specific is hardcoded here (SCHEMA.md §4.3/§4.6).
//
// The layer is a plain styled <div>, so it renders in PNG export natively
// (export.js already awaits document.fonts.ready) and round-trips through undo/
// redo (history.js caches the DOM nodes) and save-restore prop-patching (a
// 'text' case in persistence.js). It supports the standard layer behaviours —
// visibility, duplicate, delete, reorder, opacity, rename — via the shared
// layer-list machinery in js/layers-panel.js.

import { LAYER_ELS, ALL_LAYERS, state, layerStore, makeLayer } from './state.js';
import { getFonts, primaryFont, getPalette, getTextStyles, activeBrandId, getExtraFonts } from './brand.js';
import {
  initLayerItem, applyZIndexes, syncStoreOrder, selectLayer, startLayerRename,
} from './layers-panel.js';
import { scheduleAutosave } from './persistence.js';
import { mountTemplateDropdown } from './template-picker.js';
import chroma from '../vendor/chroma-js@3.1.2/chroma.esm.js';
// Text animations: GSAP core + SplitText, vendored locally as
// genuine ESM (not the UMD dist/ bundle) — see vendor/README.md. SplitText
// self-registers against whatever `gsap` instance it's handed; registering it
// explicitly (rather than relying on its window.gsap fallback) keeps this
// feature working even though nothing else in the app sets window.gsap.
import gsap from '../vendor/gsap@3.15.0/index.js';
import { SplitText } from '../vendor/gsap@3.15.0/SplitText.js';
gsap.registerPlugin(SplitText);

// Local fonts: a "Fonts on this computer" section lets a
// text layer pick a font installed on this machine — see js/local-fonts.js
// for the two mechanisms (Local Font Access API, curated availability-
// filtered fallback list) and the restore-portability contract they exist
// to support.
import {
  isLocalFontAccessSupported, getFallbackFonts, getCachedLocalFamilies,
  wasLocalFontAccessDenied, browseLocalFonts,
} from './local-fonts.js';

// ── Text-style templates: unifying the brand's apply-only presets with a
// user save/delete picker ──────────────────────────────────
//
// js/templates.js intentionally marks 'text' as readonlySave (SCHEMA.md: brand
// textStyles are authored in the brand manifest, not through the generic
// per-type save service every other layer type shares), and getTextStyles()
// reads straight off the live brand object rather than a library section
// addManifestEntry/deleteManifestEntry can reach. So the generic
// saveTemplate/deleteTemplate('text') paths would throw.
//
// The shared "Choose from template" dropdown + header bookmark (js/template-
// picker.js) still drive the UI: this file supplies a text adapter whose
// saveEntry/deleteEntry hooks bypass the generic service and instead push/remove
// entries on the live array getTextStyles() returns. Because getTextStyles()
// returns `_brand.textStyles` by reference (not a copy), a push/splice here is
// immediately visible to every other reader of that same accessor — including
// the Brand Manager's Text tab and js/templates.js's listTemplates('text') —
// with no js/brand.js edit needed. The localStorage shim below is only what
// makes user-saved entries survive a reload (brand.js's own overlay/IndexedDB
// mechanism doesn't cover textStyles today); the app already keys other
// transient state on localStorage this way (see js/config/storage-keys.js).
const _USER_TEXT_STYLES_KEY = () => `sgg_user_text_styles_${activeBrandId()}`;

function _loadUserTextStyles() {
  try {
    const raw = localStorage.getItem(_USER_TEXT_STYLES_KEY());
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function _persistUserTextStyles(list) {
  try { localStorage.setItem(_USER_TEXT_STYLES_KEY(), JSON.stringify(list)); }
  catch { window.toast?.("Couldn't save (storage may be full).", 'error'); }
}

// Merge any locally-saved user text styles into the live brand textStyles
// array once, at module load — so every reader of getTextStyles() (this
// panel, the Brand Manager) sees them without further plumbing. Runs after
// js/brand.js's top-level await resolves (this module imports from it), and
// before any panel renders. Guards against double-insertion by id.
(function _seedUserTextStyles() {
  const live = getTextStyles();
  const saved = _loadUserTextStyles();
  saved.forEach(s => { if (!live.some(e => e.id === s.id)) live.push({ ...s }); });
})();

function _saveUserTextStyle(entry) {
  const list = _loadUserTextStyles();
  list.push(entry);
  _persistUserTextStyles(list);
  getTextStyles().push({ ...entry }); // reflect into the live array immediately
}

function _deleteUserTextStyle(id) {
  _persistUserTextStyles(_loadUserTextStyles().filter(s => s.id !== id));
  const live = getTextStyles();
  const i = live.findIndex(e => e.id === id);
  if (i >= 0) live.splice(i, 1);
}

const _layerList = document.getElementById('layerList');

// ── Colour intelligence — contrast warning row ────────────
//
// A non-blocking hint in the text panel when this layer's text colour reads
// poorly against what's behind it. "What's behind it" is approximated by the
// Background colour layer's own resolved colour (solid, or the midpoint of
// its gradient/mesh stops) — not a full pixel read of the composited canvas,
// which the task brief itself calls out as the expected level of fidelity
// ("approximate by sampling the dominant background layer colour") for what
// is meant to stay a small, surgical warning row.
const CONTRAST_AA_NORMAL = 4.5; // WCAG AA, normal-weight text

function _dominantBackgroundColour() {
  const bg = layerStore.get('background');
  if (!bg || bg.type !== 'colour') return null;
  const p = bg.props || {};
  if (p.fill !== 'gradient') return p.solid || null;
  try {
    if (p.gradStyle === 'mesh' && Array.isArray(p.meshPoints) && p.meshPoints.length) {
      return chroma.average(p.meshPoints.map(pt => pt.c)).hex();
    }
    return chroma.mix(p.gradFrom || '#000000', p.gradTo || '#ffffff', 0.5).hex();
  } catch { return p.gradFrom || p.solid || null; }
}

// Recompute and repaint the warning row for one text layer. Safe no-op if the
// panel isn't open (no mount in the DOM) or there's no background to compare.
function _updateContrastWarning(id) {
  const row = document.getElementById('text-contrast-warn-' + id);
  if (!row) return;
  const textColour = layerStore.get(id)?.props.colour;
  const bgColour = _dominantBackgroundColour();
  if (!textColour || !bgColour) { row.style.display = 'none'; return; }
  let ratio;
  try { ratio = chroma.contrast(textColour, bgColour); } catch { row.style.display = 'none'; return; }
  if (ratio >= CONTRAST_AA_NORMAL) { row.style.display = 'none'; return; }
  row.style.display = '';
  row.textContent = `Low contrast against the background (${ratio.toFixed(1)}:1) — may be hard to read.`;
}

// ── Anchor grid → flex alignment ────────────────────────────────────────────
// The 9 cells map to (justify-content, align-items) on the container. justify
// is the horizontal axis, align the vertical.
const _ANCHORS = {
  'top-left':      ['flex-start', 'flex-start'],
  'top-center':    ['center',     'flex-start'],
  'top-right':     ['flex-end',   'flex-start'],
  'middle-left':   ['flex-start', 'center'],
  'middle-center': ['center',     'center'],
  'middle-right':  ['flex-end',   'center'],
  'bottom-left':   ['flex-start', 'flex-end'],
  'bottom-center': ['center',     'flex-end'],
  'bottom-right':  ['flex-end',   'flex-end'],
};

// A handful of safe web-standard fonts offered after the brand fonts.
const _SAFE_FONTS = [
  { label: 'System sans', value: "-apple-system, 'Segoe UI', Roboto, Arial, sans-serif" },
  { label: 'Helvetica / Arial', value: "Helvetica, Arial, sans-serif" },
  { label: 'Georgia (serif)', value: "Georgia, 'Times New Roman', serif" },
  { label: 'Courier (mono)', value: "'Courier New', monospace" },
];

// Resolve a text layer's effective CSS font-family from its props: an explicit
// fontFamily wins, otherwise the brand font role, otherwise the primary brand
// font, otherwise a system stack.
function _resolveFontFamily(p) {
  if (p.fontFamily) return p.fontFamily;
  const fonts = getFonts();
  const role = p.fontRole && fonts[p.fontRole] ? fonts[p.fontRole] : primaryFont();
  if (role && role.family) return `'${role.family}', ${role.fallback || 'system-ui, sans-serif'}`;
  return 'system-ui, sans-serif';
}

// ── Render the store's text props onto the canvas element ───────────────────
export function renderTextLayer(id) {
  const el = LAYER_ELS[id];
  const layer = layerStore.get(id);
  if (!el || !layer || layer.type !== 'text') return;
  const p = layer.props;
  const box = el.querySelector('.text-layer-box');
  if (!box) return;

  const [justify, align] = _ANCHORS[p.anchor] || _ANCHORS['middle-center'];
  el.style.justifyContent = justify;
  el.style.alignItems     = align;
  el.style.padding        = (p.padding || 0) + 'px';

  // Skip the textContent rewrite while an animation preview or export capture
  // is actively running on this layer (see _previewingIds below) — SplitText
  // has wrapped the text into word/char spans for the animation to play on,
  // and reassigning textContent here would wipe that structure mid-play. Every
  // OTHER style line below still applies normally (harmless to keep restyling
  // a playing preview), only the content line is guarded.
  if (!_previewingIds.has(id)) box.textContent = p.content || '';
  box.style.fontFamily     = _resolveFontFamily(p);
  box.style.fontSize       = (p.size || 64) + 'px';
  box.style.fontWeight     = p.weight || 400;
  box.style.color          = p.colour || '#FFFFFF';
  box.style.textAlign      = p.align || 'center';
  box.style.letterSpacing  = p.letterSpacing || 'normal';
  box.style.lineHeight     = p.lineHeight != null ? p.lineHeight : 1.15;
  box.style.textTransform  = p.transform || 'none';
  box.style.whiteSpace     = 'pre-wrap';   // honour typed line breaks

  // Every render (initial build, colour/style edits, template apply, restore)
  // is a point where the effective text colour may have changed, so re-check
  // contrast here rather than at each individual call site.
  _updateContrastWarning(id);
}

// ── Text animation ─────────────────────────────────────────
// An "Animation" section on the Text panel: style presets (fade-up per word,
// slide-in per char, typewriter, scramble) + duration/stagger/loop, driven by
// a GSAP timeline over SplitText's word/char split of the layer's own
// `.text-layer-box`. Idle state (no Preview running, no export in progress) is
// always the plain settled text — nothing here changes what a text layer looks
// like until the user explicitly plays Preview or runs a GIF/video export, so
// "no animation configured" stays pixel-identical to a layer with no animation
// section at all (acceptance criteria: "no animation = exactly current
// behaviour").
const _ANIM_PRESETS = [
  { id: 'none',           label: 'None' },
  { id: 'fade-up-word',   label: 'Fade up (word)' },
  { id: 'slide-in-char',  label: 'Slide in (char)' },
  { id: 'typewriter',     label: 'Typewriter' },
  { id: 'scramble',       label: 'Scramble' },
];

// Layer ids currently mid-animation (a live Preview, or an active export
// capture) — see the renderTextLayer guard above. Shared by both paths since
// they must never stomp on each other's split spans.
const _previewingIds = new Set();

function _defaultAnimation() {
  return { style: 'none', duration: 1, stagger: 0.05, loop: false };
}
function _getAnimation(id) {
  return Object.assign(_defaultAnimation(), layerStore.get(id)?.props.animation || {});
}

// Characters cycled through by the Scramble preset before each char settles
// on its real value.
const _SCRAMBLE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

// Build a paused, one-shot GSAP timeline for `cfg.style` over an already-split
// `box`. Caller decides play/repeat/kill. `.from()` presets read the spans'
// CURRENT (already-correct) rendered values as the animation's END state, so
// the visible text is always exactly right once the timeline finishes —
// there's nothing to "reset" afterwards beyond SplitText's own revert().
function _buildAnimTimeline(split, cfg) {
  const tl = gsap.timeline({ paused: true });
  const dur = Math.max(0.05, cfg.duration);
  const stg = Math.max(0, cfg.stagger);
  if (cfg.style === 'fade-up-word' && split.words.length) {
    tl.from(split.words, { opacity: 0, y: 24, duration: dur, stagger: stg, ease: 'power2.out' });
  } else if (cfg.style === 'slide-in-char' && split.chars.length) {
    tl.from(split.chars, { opacity: 0, x: -16, duration: dur, stagger: stg, ease: 'power2.out' });
  } else if (cfg.style === 'typewriter' && split.chars.length) {
    tl.set(split.chars, { opacity: 0 });
    tl.to(split.chars, { opacity: 1, duration: 0.01, stagger: stg, ease: 'none' });
  } else if (cfg.style === 'scramble' && split.chars.length) {
    // No ScrambleText plugin is vendored (only GSAP core + SplitText, per the
    // task brief) — this hand-rolls the classic "cycle random chars, then
    // settle" look directly with a plain tweened progress value per char.
    split.chars.forEach((ch, i) => {
      const final = ch.textContent;
      if (final == null || final.trim() === '') return; // leave spaces alone
      const obj = { p: 0 };
      tl.to(obj, {
        p: 1, duration: dur, ease: 'none',
        onUpdate: () => {
          ch.textContent = obj.p < 0.82
            ? _SCRAMBLE_CHARS[(Math.random() * _SCRAMBLE_CHARS.length) | 0]
            : final;
        },
        onComplete: () => { ch.textContent = final; },
      }, i * stg);
    });
  }
  return tl;
}

// Split `box`, play one full pass of `cfg`'s animation on it, then revert the
// DOM back to plain text. Shared by the live Preview button and the export
// hook below — both need exactly this "split → play → settle → revert" shape.
function _runAnimationOnce(id, box, cfg) {
  return new Promise(resolve => {
    _previewingIds.add(id);
    const split = SplitText.create(box, { type: 'words,chars' });
    const tl = _buildAnimTimeline(split, cfg);
    if (!tl.duration()) { split.revert(); _previewingIds.delete(id); resolve(); return; }
    tl.eventCallback('onComplete', () => {
      split.revert();
      _previewingIds.delete(id);
      resolve();
    });
    tl.play(0);
  });
}

// "Preview" button: plays the configured animation once on the live canvas.
export async function previewTextAnimation(id) {
  const cfg = _getAnimation(id);
  if (cfg.style === 'none') { window.toast?.('Choose an animation style first.', 'info'); return; }
  if (_previewingIds.has(id)) return; // already playing — ignore a double-click
  const el = LAYER_ELS[id];
  const box = el?.querySelector('.text-layer-box');
  if (!box) return;
  const btn = document.getElementById('text-anim-preview-' + id);
  if (btn) { btn.disabled = true; btn.textContent = 'Playing…'; }
  await _runAnimationOnce(id, box, cfg);
  if (btn) { btn.disabled = false; btn.textContent = '▶ Preview'; }
}

// ── Animation panel controls ─────────────────────────────────────────────────
export function setTextAnimationStyle(id, style) {
  const cfg = _getAnimation(id);
  cfg.style = style;
  layerStore.setProps(id, { animation: cfg });
  document.querySelectorAll(`#text-anim-presets-${id} .filter-preset-btn`).forEach(b =>
    b.classList.toggle('active', b.dataset.preset === style));
  const previewBtn = document.getElementById('text-anim-preview-' + id);
  if (previewBtn) previewBtn.disabled = style === 'none';
  scheduleAutosave();
}

export function setTextAnimationProp(id, key, value) {
  const cfg = _getAnimation(id);
  cfg[key] = parseFloat(value) || 0;
  layerStore.setProps(id, { animation: cfg });
  const out = document.getElementById(`text-anim-${key}-val-${id}`);
  if (out) out.textContent = cfg[key] + (key === 'duration' ? 's' : 's');
  scheduleAutosave();
}

export function setTextAnimationLoop(id, checked) {
  const cfg = _getAnimation(id);
  cfg.loop = !!checked;
  layerStore.setProps(id, { animation: cfg });
  scheduleAutosave();
}

// The Animation section's markup, built from the layer's current config. Pills
// mirror the Filters preset-row pattern (css/options-panel.css, already global)
// so it reads as the same one preset-row idiom the app uses elsewhere.
function _animationSectionHtml(id) {
  const cfg = _getAnimation(id);
  const presetBtns = _ANIM_PRESETS.map(a =>
    `<button type="button" class="filter-preset-btn ${cfg.style === a.id ? 'active' : ''}" data-preset="${a.id}" onclick="setTextAnimationStyle('${id}','${a.id}')">${_esc(a.label)}</button>`
  ).join('');
  return `
    <div class="section-label">Animation</div>
    <div class="filter-preset-row" id="text-anim-presets-${id}">${presetBtns}</div>
    <div class="colour-angle-row">
      <span class="filter-slider-label">Duration</span>
      <input type="range" id="text-anim-duration-${id}" min="0.2" max="3" step="0.1" value="${cfg.duration}"
             oninput="setTextAnimationProp('${id}','duration',this.value)">
      <span class="colour-angle-val" id="text-anim-duration-val-${id}">${cfg.duration}s</span>
    </div>
    <div class="colour-angle-row">
      <span class="filter-slider-label">Stagger</span>
      <input type="range" id="text-anim-stagger-${id}" min="0" max="0.25" step="0.01" value="${cfg.stagger}"
             oninput="setTextAnimationProp('${id}','stagger',this.value)">
      <span class="colour-angle-val" id="text-anim-stagger-val-${id}">${cfg.stagger}s</span>
    </div>
    <div class="text-anim-footer-row">
      <label class="text-anim-loop-label">
        <input type="checkbox" id="text-anim-loop-${id}" ${cfg.loop ? 'checked' : ''} onchange="setTextAnimationLoop('${id}',this.checked)">
        Loop in export
      </label>
      <button type="button" class="text-anim-preview-btn" id="text-anim-preview-${id}" ${cfg.style === 'none' ? 'disabled' : ''} onclick="previewTextAnimation('${id}')">▶ Preview</button>
    </div>`;
}

// ── Export hook ─────────────────────────────────────────────
// Called once by js/export-video.js at the very start of a GIF/video export
// (before it inventories live sources), for every text layer with a configured
// animation. Marks the layer's own top-level element `data-animated-layer=
// "true"` — the SAME contract effect/sticker layers already use (see
// js/effect-layer.js, js/sticker-layer.js, and export-video.js's
// animatedLayerCanvases()/_capturePlate) — with a same-size companion <canvas>
// the moving-format compositor samples every output frame instead of baking a
// single frozen instant into the static plate. Unlike a particle/Lottie
// canvas, the "live" pixels here come from repeatedly rasterising just the
// small text box (not the whole #graphic — far cheaper) while a real GSAP
// timeline plays on it, restarted from t=0 for this export (loop:true repeats
// it for the whole export duration; loop:false plays once and holds the
// settled frame). Returns an undo function; export-video.js calls it in a
// `finally` so a failed/aborted export still cleans up. The live #graphic view
// is untouched (the canvas is `display:none`, sampled only via drawImage into
// the compositor's own offscreen frame canvas), so the layer keeps animating
// normally on-screen while the export runs.
export function prepareTextAnimationsForExport(root) {
  const restores = [];
  layerStore.all().forEach(l => {
    if (l.type !== 'text' || l.visible === false) return;
    const cfg = _getAnimation(l.id);
    if (cfg.style === 'none') return;
    const el = LAYER_ELS[l.id];
    const box = el?.querySelector('.text-layer-box');
    if (!el || !box || !root || !root.contains(el)) return;
    const undo = _wireExportCanvas(l.id, el, box, cfg);
    if (undo) restores.push(undo);
  });
  return () => restores.forEach(fn => { try { fn(); } catch {} });
}

function _wireExportCanvas(id, wrap, box, cfg) {
  const wrapRect = wrap.getBoundingClientRect();
  if (!wrapRect.width || !wrapRect.height) return null;

  const canvas = document.createElement('canvas');
  canvas.width  = Math.max(1, Math.round(wrapRect.width));
  canvas.height = Math.max(1, Math.round(wrapRect.height));
  canvas.style.display = 'none'; // never shown live — sampled via drawImage only
  wrap.appendChild(canvas);
  wrap.dataset.animatedLayer = 'true';

  _previewingIds.add(id);
  const split = SplitText.create(box, { type: 'words,chars' });
  const tl = _buildAnimTimeline(split, cfg);
  tl.pause(0);
  const dur = tl.duration() || 0.001;

  let stopped = false;
  const ctx = canvas.getContext('2d');
  // Drive the timeline from wall-clock elapsed time via .time(), NOT
  // gsap.ticker's default requestAnimationFrame loop: rAF is throttled or
  // fully paused by the browser while a tab is backgrounded/occluded, which
  // would otherwise silently freeze the exported animation if someone switches
  // away mid-export (a real scenario for anything longer than a couple of
  // seconds) — timeline.time() is a synchronous, ticker-independent setter,
  // so this keeps advancing regardless of tab visibility.
  const t0 = performance.now();

  (async function loop() {
    while (!stopped) {
      const elapsed = (performance.now() - t0) / 1000;
      tl.time(cfg.loop ? (elapsed % dur) : Math.min(elapsed, dur), false);
      const boxRect = box.getBoundingClientRect();
      const w = Math.max(1, Math.round(boxRect.width));
      const h = Math.max(1, Math.round(boxRect.height));
      try {
        const dataUrl = await modernScreenshot.domToPng(box, { width: w, height: h, scale: 1, font: false });
        if (stopped) break;
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
        if (stopped) break;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, boxRect.left - wrapRect.left, boxRect.top - wrapRect.top);
      } catch { /* a transient render hiccup — next tick recovers */ }
      await new Promise(r => setTimeout(r, 30)); // ~30fps cap on this render loop
    }
  })();

  return () => {
    stopped = true;
    tl.kill();
    split.revert();
    _previewingIds.delete(id);
    delete wrap.dataset.animatedLayer;
    canvas.remove();
  };
}

// ── Create the canvas element for a text layer ──────────────────────────────
function _makeCanvasEl(id) {
  const el = document.createElement('div');
  el.id = 'layer-' + id;
  el.className = 'text-layer';
  el.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:flex;';
  const box = document.createElement('div');
  box.className = 'text-layer-box';
  el.appendChild(box);
  return el;
}

// Typography keys that make up a text-style template's shape (SCHEMA.md
// §4.6). Editing any of these by hand means the layer's styling has diverged
// from whatever template it came from, so its origin link clears — same as
// _clearTemplateOrigin in static-image-layer.js / the colour-layer.js
// equivalent. Editing content or the anchor (position) does NOT count: those
// aren't part of a text-style template, so they don't detach it.
const _STYLE_TEMPLATE_KEYS = new Set([
  'fontFamily', 'fontRole', 'size', 'weight', 'colour',
  'letterSpacing', 'lineHeight', 'transform', 'align',
]);

// ── Options-panel setters (wired to window for inline handlers) ─────────────
export function setTextProp(id, key, value) {
  const patch = { [key]: value };
  if (_STYLE_TEMPLATE_KEYS.has(key) && layerStore.get(id)?.props.templateId) patch.templateId = null;
  layerStore.setProps(id, patch);
  renderTextLayer(id);
  if (_STYLE_TEMPLATE_KEYS.has(key)) _refreshOptsPanelTemplatesOnly(id);
  scheduleAutosave();
}

// Content textarea.
export function onTextContent(id, value) { setTextProp(id, 'content', value); }

// Numeric controls that also echo a value label.
export function onTextSize(id, value) {
  setTextProp(id, 'size', parseInt(value, 10) || 0);
  const lbl = document.getElementById(`text-size-val-${id}`); if (lbl) lbl.textContent = value + 'px';
}
export function onTextLineHeight(id, value) {
  setTextProp(id, 'lineHeight', parseFloat(value) || 1);
  const lbl = document.getElementById(`text-lh-val-${id}`); if (lbl) lbl.textContent = value;
}
export function onTextLetterSpacing(id, value) {
  const v = value === '0' || value === 0 ? 'normal' : value + 'px';
  setTextProp(id, 'letterSpacing', v);
  const lbl = document.getElementById(`text-ls-val-${id}`); if (lbl) lbl.textContent = value + 'px';
}
export function onTextWeight(id, value) { setTextProp(id, 'weight', parseInt(value, 10) || 400); }
export function onTextTransform(id, value) { setTextProp(id, 'transform', value); }

// Font family — value is either "role:<name>" (brand role) or a literal stack.
// Picking anything from this dropdown is a deliberate move away from a local
// font (if one was active), so it clears fontSource — see onPickLocalFont
// for the counterpart that sets it.
export function onTextFont(id, value) {
  if (value.startsWith('role:')) {
    setTextProp(id, 'fontFamily', null);
    setTextProp(id, 'fontRole', value.slice(5));
  } else {
    setTextProp(id, 'fontRole', null);
    setTextProp(id, 'fontFamily', value);
  }
  if (layerStore.get(id)?.props.fontSource) setTextProp(id, 'fontSource', null);
}

// Colour — from a brand swatch or the free colour picker.
export function onTextColour(id, value) {
  setTextProp(id, 'colour', value);
  const picker = document.getElementById(`text-colour-${id}`);
  if (picker && /^#[0-9a-f]{6}$/i.test(value)) picker.value = value;
  // Reflect the active swatch.
  document.querySelectorAll(`#opts-${id} .text-swatch`).forEach(s => {
    s.classList.toggle('active', s.dataset.colour?.toLowerCase() === value.toLowerCase());
  });
}

// Alignment segmented control.
export function onTextAlign(id, value) {
  setTextProp(id, 'align', value);
  ['left', 'center', 'right'].forEach(a => {
    document.getElementById(`text-align-${a}-${id}`)?.classList.toggle('active', a === value);
  });
}

// 9-cell anchor grid.
export function onTextAnchor(id, value) {
  setTextProp(id, 'anchor', value);
  document.querySelectorAll(`#opts-${id} .text-anchor-cell`).forEach(c => {
    c.classList.toggle('active', c.dataset.anchor === value);
  });
}

// Apply a text-style template (brand-authored or user-saved — both now live in
// the same getTextStyles() list): set every typography control at once, stamp
// the origin so "Save as template" hides and this tile shows active, then
// reflect the panel state.
export function applyTextStyle(id, styleId) {
  const style = getTextStyles().find(s => s.id === styleId);
  if (!style) return;
  // A text-style template never names a local font, so applying one always
  // moves the layer off whatever local font it may have had (mirrors
  // onTextFont's own fontSource-clearing rule above).
  const patch = { templateId: styleId, fontSource: null };
  if (style.fontFamily) { patch.fontFamily = style.fontFamily; patch.fontRole = null; }
  else if (style.fontRole) { patch.fontRole = style.fontRole; patch.fontFamily = null; }
  if (style.size   != null) patch.size = style.size;
  if (style.weight != null) patch.weight = style.weight;
  if (style.colour) patch.colour = style.colour;
  else if (style.colourRole) { const c = getPalette()[style.colourRole]; if (c) patch.colour = c; }
  if (style.letterSpacing != null) patch.letterSpacing = style.letterSpacing;
  if (style.lineHeight != null) patch.lineHeight = style.lineHeight;
  if (style.transform) patch.transform = style.transform;
  if (style.align) patch.align = style.align;
  layerStore.setProps(id, patch);
  renderTextLayer(id);
  _refreshOptsPanel(id);       // rebuilds the panel (and re-mounts the dropdown)
  scheduleAutosave();
  // The toast is fired by the template-picker that invoked this.
}

// Any manual typography edit detaches the layer from whatever style template
// it came from (mirrors static-image-layer.js's _clearTemplateOrigin /
// colour-layer.js's equivalent), so "Save as template" reappears once the
// current styling has genuinely diverged. setTextProp is the single funnel
// every manual control (font, size, colour, alignment, anchor, etc.) already
// goes through — see _STYLE_TEMPLATE_KEYS above.

// Re-render just the template dropdown + bookmark (not the whole panel — a full
// _refreshOptsPanel would drop focus out of whatever input the user is mid-edit
// in). Safe no-op if the mount isn't there (panel not yet built).
function _refreshOptsPanelTemplatesOnly(id) {
  _mountTextDropdown(id);
}

// ── Text template dropdown (shared js/template-picker.js) ────────────────────
// Text can't use the generic templates.js save/delete service (it marks 'text'
// as readonlySave — brand textStyles are authored in the manifest, and user
// styles live in a localStorage shim, see the block comment up top). So the
// adapter supplies its own saveEntry/deleteEntry hooks; everything else (list,
// apply, thumbnails, the header bookmark) flows through the shared module.
function _textTemplateAdapter(id) {
  return {
    getCurrent() {
      const l = layerStore.get(id);
      // A text layer always has *some* styling to save.
      return { templateId: l?.props.templateId || null, hasContent: true };
    },
    applyChosen(entry) { applyTextStyle(id, entry.id); return true; },
    nameFor() { return layerStore.get(id)?.name || 'Untitled'; },
    // Save the current styling as a user text-style template (u- id), reflecting
    // it into the live brand textStyles array + the localStorage shim.
    saveEntry(name) {
      const p = layerStore.get(id)?.props || {};
      const entry = {
        id: 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name,
        ...(p.fontFamily ? { fontFamily: p.fontFamily } : {}),
        ...(p.fontRole   ? { fontRole: p.fontRole }     : {}),
        size: p.size, weight: p.weight,
        colour: p.colour,
        ...(p.letterSpacing != null ? { letterSpacing: p.letterSpacing } : {}),
        ...(p.lineHeight    != null ? { lineHeight: p.lineHeight }       : {}),
        ...(p.transform ? { transform: p.transform } : {}),
        ...(p.align     ? { align: p.align }         : {}),
      };
      _saveUserTextStyle(entry);
      layerStore.setProps(id, { templateId: entry.id });
      scheduleAutosave();
      return entry;
    },
    // Remove a user text style; detach every text layer that referenced it
    // (keeps their current styling), matching the fan-out for other types.
    deleteEntry(entry) {
      _deleteUserTextStyle(entry.id);
      layerStore.all().forEach(l => {
        if (l.type === 'text' && l.props.templateId === entry.id) layerStore.setProps(l.id, { templateId: null });
      });
    },
    onDeleted(styleId) {
      if (layerStore.get(id)?.props.templateId === styleId) layerStore.setProps(id, { templateId: null });
    },
  };
}

// Mount (or re-render) the dropdown into this text layer's panel mount. The
// panel rebuilds its own innerHTML on preset apply, so this is called after
// every panel render to (re)attach the dropdown to the fresh mount node.
function _mountTextDropdown(id) {
  const mount = document.getElementById('tmplpicker-' + id);
  if (mount) mountTemplateDropdown(mount, 'text', _textTemplateAdapter(id), id);
}

// ── Options panel markup ────────────────────────────────────────────────────
function _svgIcon(paths) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

// Strip the CSS quoting/fallback stack a stored fontFamily carries (e.g.
// "'Georgia', sans-serif" → "Georgia") down to the bare family name, for
// display and for the document.fonts.check() lookups below.
function _familyNameOnly(fontFamily) {
  return (fontFamily || '').replace(/['"]/g, '').split(',')[0].trim();
}

// ── "Fonts on this computer" section ───────────────────────
// Sits under the main Font dropdown. Three states depending on what the
// browser can offer:
//  - Local Font Access API available, not yet browsed: a single "Browse local
//    fonts…" button. Clicking it is the required user gesture that triggers
//    the browser's permission prompt (js/local-fonts.js: browseLocalFonts()).
//  - API available and already browsed this session (or the API is missing,
//    or permission was denied): a search box + scrollable list of font
//    buttons — the real installed-font list when available, otherwise the
//    curated fallback list filtered down to fonts actually present here.
//  - A plain one-line note underneath always says which of the two is
//    showing, so it's never ambiguous which mechanism produced the list.
function _localFontsSectionHtml(id, p) {
  const supported = isLocalFontAccessSupported();
  const denied = wasLocalFontAccessDenied();
  const browsed = getCachedLocalFamilies(); // array once browsed this session, else null
  const activeLocalFamily = p.fontSource === 'local' ? _familyNameOnly(p.fontFamily) : '';

  let body;
  if (supported && !denied && !browsed) {
    body = `
      <button type="button" class="text-localfonts-browse-btn" id="text-localfonts-browsebtn-${id}"
        onclick="onBrowseLocalFonts('${id}')">Browse local fonts&hellip;</button>
      <div class="text-note">Your browser will ask permission to read the fonts installed on this computer.</div>`;
  } else {
    const usingRealList = supported && !denied && Array.isArray(browsed);
    const list = usingRealList ? browsed : getFallbackFonts();
    const mechNote = usingRealList
      ? `${list.length} font${list.length === 1 ? '' : 's'} found on this computer.`
      : (supported && denied)
        ? 'Local font access was blocked. Showing fonts we can detect in this browser instead.'
        : "This browser can't browse every font on your computer. Showing the ones we can detect.";
    const items = list.length
      ? list.map(fam => `
          <button type="button" class="text-localfonts-item ${activeLocalFamily.toLowerCase() === fam.toLowerCase() ? 'active' : ''}"
            style="font-family:'${_esc(fam)}', sans-serif" onclick="onPickLocalFont('${id}','${_esc(fam)}')">${_esc(fam)}</button>`).join('')
      : `<div class="text-note">No matching system fonts detected.</div>`;
    body = `
      <input type="text" class="text-localfonts-search" placeholder="Search fonts…"
        oninput="filterLocalFontList('${id}', this.value)">
      <div class="text-note">${mechNote}</div>
      <div class="text-localfonts-list" id="text-localfonts-list-${id}">${items}</div>
      ${supported && !denied ? `<button type="button" class="text-localfonts-rebrowse-btn" onclick="onBrowseLocalFonts('${id}')">Refresh from this computer</button>` : ''}`;
  }

  return `
    <div class="section-label">Fonts on this computer</div>
    <div class="text-localfonts" id="text-localfonts-${id}">${body}</div>`;
}

// Live-filter the local-fonts list by substring, without touching the rest of
// the panel (a full _refreshOptsPanel would drop focus out of the search box
// on every keystroke).
export function filterLocalFontList(id, query) {
  const q = (query || '').trim().toLowerCase();
  document.querySelectorAll(`#text-localfonts-list-${id} .text-localfonts-item`).forEach(btn => {
    btn.style.display = !q || btn.textContent.toLowerCase().includes(q) ? '' : 'none';
  });
}

// "Browse local fonts…" / "Refresh from this computer" — must run directly
// off the click that invoked it (the Local Font Access permission prompt
// requires a live user gesture, not a promise chain started earlier).
export async function onBrowseLocalFonts(id) {
  const btn = document.getElementById('text-localfonts-browsebtn-' + id)
    || document.querySelector(`#text-localfonts-${id} .text-localfonts-rebrowse-btn`);
  if (btn) { btn.disabled = true; btn.textContent = 'Requesting…'; }
  try {
    await browseLocalFonts();
  } catch (e) {
    window.toast?.(
      e.code === 'denied'
        ? "Local font access was blocked. Showing fonts we can detect instead."
        : "This browser can't browse local fonts. Showing fonts we can detect instead.",
      'info'
    );
  }
  // Rebuilds the panel in place — the established gotcha: _optsHtml is a
  // template string, so any dynamic control (this section, the template
  // dropdown mount) has to be re-mounted after an innerHTML rebuild, which
  // _refreshOptsPanel already does for the template dropdown.
  _refreshOptsPanel(id);
}

// Apply a font picked from the local-fonts list (either mechanism). Sets
// fontSource:'local' so persistence.js can re-verify it's still present on
// whatever machine later restores the project (SCHEMA.md-style portability
// guard).
export function onPickLocalFont(id, family) {
  const patch = { fontFamily: `'${family}', sans-serif`, fontRole: null, fontSource: 'local' };
  if (layerStore.get(id)?.props.templateId) patch.templateId = null; // manual font pick detaches a style template, same rule as setTextProp
  layerStore.setProps(id, patch);
  renderTextLayer(id);
  _refreshOptsPanel(id);
  scheduleAutosave();
}

function _optsHtml(id, p) {
  const fonts = getFonts();
  const palette = getPalette();
  // "Choose from template" dropdown mount — filled by _mountTextDropdown(id)
  // after the panel renders (js/template-picker.js).
  const templatesHtml = `<div class="template-picker-mount" id="tmplpicker-${id}"></div>`;

  // Font options: brand roles first, then safe defaults.
  const currentFontVal = p.fontFamily ? p.fontFamily : `role:${p.fontRole || 'primary'}`;
  const brandFontOpts = Object.entries(fonts).map(([role, f]) =>
    `<option value="role:${role}" ${currentFontVal === `role:${role}` ? 'selected' : ''}>${_esc(f.family)} (brand ${role})</option>`).join('');
  const safeFontOpts = _SAFE_FONTS.map(f =>
    `<option value="${_esc(f.value)}" ${currentFontVal === f.value ? 'selected' : ''}>${_esc(f.label)}</option>`).join('');
  // Fonts browsed and added to this brand via the Brand Manager's Fonts tab
  // (js/brand-manager.js "Add font" → js/brand.js addExtraFont).
  // Literal font-family values (like the Standard-fonts group), not brand
  // roles, so onTextFont's existing role:/literal split needs no changes.
  const extraFonts = getExtraFonts();
  const extraFontOpts = extraFonts.map(f => {
    const val = `'${f.family}', sans-serif`;
    return `<option value="${_esc(val)}" ${currentFontVal === val ? 'selected' : ''}>${_esc(f.family)}</option>`;
  }).join('');
  // When a local font is active, surface it here too so the
  // dropdown never shows blank — picking anything ELSE from this list is what
  // clears fontSource (see onTextFont), so this option only ever appears
  // alongside the font it's already describing.
  const localFontOpt = (p.fontSource === 'local' && p.fontFamily)
    ? `<optgroup label="This computer"><option value="${_esc(p.fontFamily)}" selected>${_esc(_familyNameOnly(p.fontFamily))}</option></optgroup>`
    : '';

  // Palette swatches first, then a free colour picker.
  const swatches = Object.entries(palette).map(([role, hex]) =>
    `<button class="text-swatch ${hex.toLowerCase() === (p.colour||'').toLowerCase() ? 'active' : ''}" data-colour="${hex}" style="background:${hex}" title="${_esc(role)}" onclick="onTextColour('${id}','${hex}')"></button>`).join('');

  const alignBtn = (a, icon) =>
    `<button class="text-align-btn ${p.align === a ? 'active' : ''}" id="text-align-${a}-${id}" onclick="onTextAlign('${id}','${a}')" title="Align ${a}">${icon}</button>`;

  const anchorCell = (pos) =>
    `<button class="text-anchor-cell ${p.anchor === pos ? 'active' : ''}" data-anchor="${pos}" onclick="onTextAnchor('${id}','${pos}')" title="${pos}"><span></span></button>`;
  const anchorGrid = Object.keys(_ANCHORS).map(anchorCell).join('');

  const lsNum = p.letterSpacing && p.letterSpacing !== 'normal' ? parseFloat(p.letterSpacing) : 0;

  return `
    ${templatesHtml}

    <div class="opacity-row" id="opacity-row-${id}">
      <div class="field-row"><label>Opacity</label><span class="opacity-val" id="opacity-val-${id}">${layerStore.get(id)?.opacity ?? 100}%</span></div>
      <input type="range" min="0" max="100" value="${layerStore.get(id)?.opacity ?? 100}"
             oninput="setLayerOpacity('${id}', this.value)"
             style="width:100%; accent-color: rgba(14,165,233,0.9); margin: 4px 0 12px;">
    </div>

    <div class="section-label">Text</div>
    <textarea class="text-content-input" id="text-content-${id}" rows="3"
      oninput="onTextContent('${id}', this.value)" placeholder="Type your text…">${_esc(p.content || '')}</textarea>

    <!-- Alignment sits directly under the text field it governs,
         rather than further down the panel away from the content it affects. -->
    <div class="text-align-group text-align-group-under-field">
      ${alignBtn('left',   _svgIcon('<path d="M3 6h18M3 12h12M3 18h15"/>'))}
      ${alignBtn('center', _svgIcon('<path d="M3 6h18M6 12h12M4 18h16"/>'))}
      ${alignBtn('right',  _svgIcon('<path d="M3 6h18M9 12h12M6 18h15"/>'))}
    </div>

    <div class="section-label">Font</div>
    <select class="text-select" id="text-font-${id}" onchange="onTextFont('${id}', this.value)">
      <optgroup label="Brand fonts">${brandFontOpts || '<option disabled>No brand fonts</option>'}</optgroup>
      ${extraFonts.length ? `<optgroup label="Added fonts">${extraFontOpts}</optgroup>` : ''}
      <optgroup label="Standard fonts">${safeFontOpts}</optgroup>
      ${localFontOpt}
    </select>

    ${_localFontsSectionHtml(id, p)}

    <div class="text-two-col">
      <div>
        <div class="field-row"><label>Size</label><span class="text-ctrl-val" id="text-size-val-${id}">${p.size}px</span></div>
        <input type="range" class="text-range" min="8" max="240" value="${p.size}" oninput="onTextSize('${id}', this.value)">
      </div>
      <div>
        <label class="text-mini-label">Weight</label>
        <select class="text-select" id="text-weight-${id}" onchange="onTextWeight('${id}', this.value)">
          ${[300,400,500,600,700,800,900].map(w => `<option value="${w}" ${p.weight===w?'selected':''}>${w}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="section-label">Colour</div>
    <div class="text-colour-row">
      <div class="text-swatches">${swatches}</div>
      <div class="colour-mini-swatch">
        <div class="colour-pick-preview" style="background:${p.colour}"></div>
        <input type="color" id="text-colour-${id}" value="${/^#[0-9a-f]{6}$/i.test(p.colour)?p.colour:'#ffffff'}" oninput="onTextColour('${id}', this.value)">
      </div>
    </div>
    <!-- Contrast warning (colour intelligence) — non-blocking
         hint, hidden by default; _updateContrastWarning() below shows it only
         when the text colour reads poorly against the Background layer.
         Styled inline (token colours only) rather than
         via a new stylesheet rule, to keep this edit confined to the one row
         as scoped. -->
    <div class="text-contrast-warn" id="text-contrast-warn-${id}" style="display:none;margin-top:8px;padding:8px 10px;border-radius:var(--radius-sm);background:rgba(var(--warning-rgb),0.12);border:1px solid rgba(var(--warning-rgb),0.3);color:rgba(var(--warning-rgb),0.95);font-size:11px;line-height:1.4;"></div>

    <div class="section-label">Position (anchor)</div>
    <div class="text-anchor-grid">${anchorGrid}</div>
    <div class="text-note">Nine-point anchor. Free drag-positioning is planned for a future update.</div>

    <div class="text-two-col text-two-col-spaced">
      <div>
        <div class="field-row"><label>Line height</label><span class="text-ctrl-val" id="text-lh-val-${id}">${p.lineHeight}</span></div>
        <input type="range" class="text-range" min="0.8" max="2.5" step="0.05" value="${p.lineHeight}" oninput="onTextLineHeight('${id}', this.value)">
      </div>
      <div>
        <div class="field-row"><label>Letter spacing</label><span class="text-ctrl-val" id="text-ls-val-${id}">${lsNum}px</span></div>
        <input type="range" class="text-range" min="-5" max="20" step="0.5" value="${lsNum}" oninput="onTextLetterSpacing('${id}', this.value)">
      </div>
    </div>

    <div class="section-label">Case</div>
    <select class="text-select" id="text-transform-${id}" onchange="onTextTransform('${id}', this.value)">
      ${[['none','Normal'],['uppercase','UPPERCASE'],['lowercase','lowercase'],['capitalize','Capitalize']]
        .map(([v,l]) => `<option value="${v}" ${p.transform===v?'selected':''}>${l}</option>`).join('')}
    </select>

    ${_animationSectionHtml(id)}`;
}

// Rebuild the opts panel HTML in place (after a preset changes many controls).
function _refreshOptsPanel(id) {
  const opts = document.getElementById('opts-' + id);
  const layer = layerStore.get(id);
  if (opts && layer) {
    opts.innerHTML = _optsHtml(id, layer.props);
    _mountTextDropdown(id);   // (re)attach the dropdown to the fresh mount
  }
}

function _esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ── Create + insert a text layer ────────────────────────────────────────────
// Called via layers-panel.addLayer('text', opts) → window.addTextLayer(opts).
export function addTextLayer(opts = {}) {
  state._layerCounter++;
  const id   = `newlayer${state._layerCounter}`;
  const name = opts.name || `Text ${state._layerCounter}`;

  const storeLayer = makeLayer(id, 'text', name);
  if (opts.props) Object.assign(storeLayer.props, opts.props);
  layerStore.add(storeLayer, /* atTop */ true);

  // Canvas element.
  const el = _makeCanvasEl(id);
  document.getElementById('graphic').appendChild(el);
  LAYER_ELS[id] = el;
  ALL_LAYERS.push(id);

  // Options panel.
  const optsDiv = document.createElement('div');
  optsDiv.id = 'opts-' + id;
  optsDiv.style.display = 'none';
  optsDiv.innerHTML = _optsHtml(id, storeLayer.props);
  document.getElementById('optsBody').appendChild(optsDiv);
  _mountTextDropdown(id);

  // Layer-list item (violet text badge/icon).
  const li = _makeListItem(id, name);
  _layerList.insertBefore(li, _layerList.firstChild);
  initLayerItem(li);
  applyZIndexes();
  syncStoreOrder();

  renderTextLayer(id);
  selectLayer(li);
  // Blank text layers open inline rename; brand-named ones don't.
  if (opts.rename !== false && !opts.name) startLayerRename(li);
  return id;
}

// Build the layer-list <li> for a text layer, matching the shared markup used
// by the seeded layers and layers-panel.addLayer().
function _makeListItem(id, name) {
  const iconSvg = _svgIcon('<path d="M4 7V5h16v2M9 5v14m-3 0h6"/>');
  const eyeOn  = `<svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>`;
  const eyeOff = `<svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="display:none"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/></svg>`;
  const dupSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
  const delSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>`;

  const li = document.createElement('li');
  li.className = 'layer-item';
  li.dataset.layer = id;
  li.innerHTML = `
    <span class="layer-icon icon-text">${iconSvg}</span>
    <div class="layer-info">
      <span class="layer-name">${_esc(name)}</span>
      <span class="layer-badge badge-text">Text</span>
    </div>
    <div class="layer-actions">
      <button class="layer-del" title="Delete layer" onclick="openLayerDeleteModal(event,'${id}')">${delSvg}</button>
      <button class="layer-dup" title="Duplicate layer" onclick="duplicateLayer(event)">${dupSvg}</button>
      <button class="layer-vis" title="Toggle visibility" onclick="toggleVis(event,'${id}')">${eyeOn}${eyeOff}</button>
    </div>`;
  return li;
}

// ── Duplicate: build a fresh text layer carrying the source's props ─────────
// layers-panel.duplicateLayer only knows the four legacy types; the text badge
// routes here. Called from js/layers-panel.js via window.duplicateTextLayer.
export function duplicateTextLayer(sourceId) {
  const src = layerStore.get(sourceId);
  if (!src || src.type !== 'text') return;
  const newId = addTextLayer({ name: `${src.name} copy`, props: { ...src.props } });
  // Carry the source opacity onto the copy (survives duplication).
  if (src.opacity != null && src.opacity !== 100 && newId) {
    layerStore.setOpacity(newId, src.opacity);
    const el = LAYER_ELS[newId];
    if (el) el.style.opacity = src.opacity / 100;
    const slider  = document.querySelector(`#opts-${newId} input[type="range"][oninput*="setLayerOpacity"]`);
    const readout = document.getElementById('opacity-val-' + newId);
    if (slider)  slider.value = src.opacity;
    if (readout) readout.textContent = src.opacity + '%';
  }
}

// ── Restore prop-patch (called by persistence.js during save-restore / undo) ─
// The canvas element + list item already exist (re-attached by history, or seed-
// created); this writes the saved props back and re-renders.
export function restoreTextLayer(id, props) {
  const layer = layerStore.get(id);
  if (!layer) return;
  Object.assign(layer.props, props || {});
  // If the opts panel exists, rebuild it so open controls reflect the restore.
  _refreshOptsPanel(id);
  renderTextLayer(id);
}

// ── Rebuild a text layer from a saved snapshot (autosave restore across reload)
// Unlike image/video/html/colour layers, a text layer has no binary media and
// is fully described by its props, so an *added* text layer can be reconstructed
// on reload. persistence.js calls this for saved text layers whose live layer is
// missing (the generic added-layer gap). Returns true if it rebuilt one.
export function rebuildTextLayerFromSaved(saved) {
  if (!saved || saved.type !== 'text' || layerStore.has(saved.id)) return false;
  const layer = makeLayer(saved.id, 'text', saved.name || 'Text',
    { visible: saved.visible !== false, opacity: saved.opacity ?? 100, props: { ...(saved.props || {}) } });
  // Register store entry at the bottom; persistence re-applies list order after.
  layerStore.add(layer, /* atTop */ false);

  const el = _makeCanvasEl(saved.id);
  if (saved.visible === false) el.style.visibility = 'hidden';
  if (saved.opacity != null) el.style.opacity = saved.opacity / 100;
  document.getElementById('graphic').appendChild(el);
  LAYER_ELS[saved.id] = el;
  if (!ALL_LAYERS.includes(saved.id)) ALL_LAYERS.push(saved.id);

  const optsDiv = document.createElement('div');
  optsDiv.id = 'opts-' + saved.id;
  optsDiv.style.display = 'none';
  optsDiv.innerHTML = _optsHtml(saved.id, layer.props);
  document.getElementById('optsBody').appendChild(optsDiv);
  _mountTextDropdown(saved.id);

  const li = _makeListItem(saved.id, saved.name || 'Text');
  if (saved.visible === false) {
    const visBtn = li.querySelector('.layer-vis');
    visBtn?.classList.add('hidden');
    const on = visBtn?.querySelector('.eye-on'), off = visBtn?.querySelector('.eye-off');
    if (on)  on.style.display  = 'none';
    if (off) off.style.display = '';
  }
  _layerList.appendChild(li);
  initLayerItem(li);
  renderTextLayer(saved.id);
  return true;
}

// Expose the inline-handler + cross-module hooks on window.
export function initTextLayer() {
  Object.assign(window, {
    addTextLayer, duplicateTextLayer,
    onTextContent, onTextSize, onTextLineHeight, onTextLetterSpacing,
    onTextWeight, onTextTransform, onTextFont, onTextColour, onTextAlign,
    onTextAnchor, applyTextStyle,
    setTextAnimationStyle, setTextAnimationProp, setTextAnimationLoop, previewTextAnimation,
    onBrowseLocalFonts, onPickLocalFont, filterLocalFontList,
  });
  // Hooks consumed by other modules (kept on window to avoid import cycles).
  window.restoreTextLayer = restoreTextLayer;
  window.rebuildTextLayerFromSaved = rebuildTextLayerFromSaved;
  window.recheckAllTextContrast = recheckAllTextContrast;
  window.releaseFontFamily = releaseFontFamily;
  // Export hook — js/export-video.js calls this once at the
  // start of a GIF/video export; kept on window like the hooks above to avoid
  // a static import cycle between the two files.
  window.prepareTextAnimationsForExport = prepareTextAnimationsForExport;
}

// Re-check every text layer's contrast warning against the (now fully
// restored) Background layer. persistence.js restores every saved layer in
// one sequential pass in whatever order they were saved — a text layer can
// restore before the Background colour layer finishes, so its warning would
// otherwise be computed against a stale background and never revisited.
// Called once by persistence.js after a project finishes restoring.
export function recheckAllTextContrast() {
  layerStore.all().forEach(l => { if (l.type === 'text') _updateContrastWarning(l.id); });
}

// Called by js/brand-manager.js when a font is removed from the brand
// ("removing a brand font works … text layers using it fall back
// gracefully to the primary font"). Any text layer whose literal fontFamily
// names the removed family resets to the brand's primary font role rather
// than silently rendering whatever generic fallback is left in the CSS stack.
export function releaseFontFamily(family) {
  const needle = (family || '').trim().toLowerCase();
  if (!needle) return;
  layerStore.all().forEach(l => {
    if (l.type !== 'text') return;
    const current = (l.props.fontFamily || '').replace(/['"]/g, '').split(',')[0].trim().toLowerCase();
    if (current !== needle) return;
    setTextProp(l.id, 'fontFamily', null);
    setTextProp(l.id, 'fontRole', 'primary');
    const sel = document.getElementById('text-font-' + l.id);
    if (sel) sel.value = 'role:primary';
  });
}
