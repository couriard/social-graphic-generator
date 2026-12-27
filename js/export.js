// PNG export via modern-screenshot (loaded globally as `modernScreenshot`).
import { CANVAS, CANVAS_SELECTION } from './config/canvas.js';
import { layerStore } from './state.js';

// Hard ceiling on a single export. The bundled modern-screenshot build can hang
// forever on certain content, so we race the capture against this and always
// restore the button.
const EXPORT_TIMEOUT_MS = 20000;

// ── Filename ──────────────────────────────────────────────────────────────

// Turn a human title into a filesystem-friendly slug.
// "Fernway: Spring sale" → "fernway-spring-sale".
function _slugify(str) {
  return (str || '')
    .toLowerCase()
    .replace(/×/g, 'x')             // multiplication sign → literal x (e.g. ×4 → x4)
    .replace(/[^a-z0-9]+/g, '-')    // any run of non-alphanumerics → single hyphen
    .replace(/^-+|-+$/g, '');       // trim leading/trailing hyphens
}

// Build the download filename from the top-bar project title, falling back to
// the selected platform/format when the title is empty.
function _exportFilename() {
  const title = document.getElementById('topBarTitle')?.textContent.trim() || '';
  let base = _slugify(title);
  if (!base) {
    base = _slugify(`${CANVAS_SELECTION.platformName} ${CANVAS_SELECTION.typeName}`) || 'export';
  }
  const date = new Date().toISOString().slice(0, 10);
  return `${base}-${date}.png`;
}

// ── Capture preparation ────────────────────────────────────────────────────
//
// This bundled modern-screenshot build has two content types it will not
// capture (established empirically 2026-07-03):
//
//   1. Any <img> element makes domToPng hang indefinitely — reproduced with a
//      trivial 2×2 data-URI image, so it is the tag itself, not our assets or
//      cross-origin fetches. Workaround: swap each <img> for a <div> that paints
//      the same picture via background-image (which the library captures fine).
//   2. A <video> with no source hangs the same way (the default template's empty
//      Video layer). Workaround: detach sourceless videos before capture.
//
// Same-origin <iframe srcdoc> layers (the AI/HTML cards) DO render in the export
// natively, so they need no special handling. Everything below is restored after
// capture by the returned undo function.

// A <video> counts as "sourced" only if it has a real src (setting src='' in the
// DOM resolves to the page URL, so a cleared/seed video reports location.href).
// Exported so the moving-format pipeline (export-video.js) shares one definition
// of "this video actually has content" — no second copy of the rule.
export function _hasRealVideoSource(vid) {
  return !!(vid.src && !vid.src.endsWith(window.location.href) && vid.src !== window.location.href);
}

// Rasterise a loaded <img> to a PNG data URI via a canvas. Returns null if the
// image is not ready or the draw taints the canvas (cross-origin without CORS).
function _imgToDataUri(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!img.complete || !w || !h) return null;
  try {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/png');
  } catch {
    return null; // tainted — leave the original in place
  }
}

// Replace every <img> in `root` with a background-image <div> that reproduces its
// box, so the library can capture it. Copies the layout-critical computed styles
// so the substitute sits exactly where the image did.
export function _swapImages(root, undo) {
  root.querySelectorAll('img').forEach(img => {
    let src = img.getAttribute('src') || '';
    if (src && !src.startsWith('data:')) {
      const inlined = _imgToDataUri(img);
      if (!inlined) return; // couldn't rasterise — leave as-is (may hang, caught by timeout)
      src = inlined;
    }
    if (!src) return;

    const cs  = getComputedStyle(img);
    const div = document.createElement('div');
    div.style.cssText = img.style.cssText;
    div.className     = img.className;
    div.style.backgroundImage    = `url(${src})`;
    div.style.backgroundSize      = cs.objectFit === 'cover' ? 'cover'
                                  : cs.objectFit === 'contain' ? 'contain'
                                  : '100% 100%';
    div.style.backgroundPosition  = 'center';
    div.style.backgroundRepeat    = 'no-repeat';
    // Preserve the box: size, placement, stacking, rounding, opacity.
    ['width', 'height', 'position', 'top', 'left', 'right', 'bottom', 'inset',
     'opacity', 'zIndex', 'borderRadius'].forEach(p => {
      if (cs[p] && cs[p] !== 'auto') div.style[p] = cs[p];
    });

    const parent = img.parentNode;
    parent.replaceChild(div, img);
    undo.push(() => parent.replaceChild(img, div));
  });
}

// Detach sourceless videos (they hang the capture) and pause+tag sourced ones so
// the still matches the current frame and the CDN may permit cross-origin frames.
function _prepareVideos(root, undo) {
  root.querySelectorAll('video').forEach(vid => {
    if (_hasRealVideoSource(vid)) {
      const wasPaused = vid.paused;
      try { vid.pause(); } catch {}
      if (!vid.crossOrigin && /^https?:/i.test(vid.src)) vid.crossOrigin = 'anonymous';
      undo.push(() => { if (!wasPaused) vid.play().catch(() => {}); });
    } else {
      const parent = vid.parentNode;
      const next   = vid.nextSibling;
      parent.removeChild(vid);
      undo.push(() => parent.insertBefore(vid, next));
    }
  });
}

// Wait for the canvas fonts AND every same-origin iframe's fonts to settle, so
// text is not captured mid-swap. Bounded so a stalled font load can't wedge the
// export on its own.
export async function _awaitFonts(root) {
  const waits = [document.fonts.ready];
  root.querySelectorAll('iframe').forEach(f => {
    try {
      const doc = f.contentDocument || f.contentWindow?.document;
      if (doc?.fonts?.ready) waits.push(doc.fonts.ready);
    } catch { /* cross-origin iframe — skip */ }
  });
  await Promise.race([
    Promise.all(waits),
    new Promise(res => setTimeout(res, 4000)),
  ]);
}

// ── Export ────────────────────────────────────────────────────────────────

// Translate a raw capture error into a message a designer can act on.
function _friendlyError(err) {
  const msg = String((err && err.message) || err || '');
  if (msg === 'timeout') {
    return 'Export timed out — a layer could not be captured. Try removing or replacing the video or a broken image, then export again.';
  }
  if (/taint|cross-?origin|secur/i.test(msg)) {
    return "A video couldn't be captured due to cross-origin restrictions (Pexels/Pixabay clips can't be baked into a PNG). Remove the video layer or use an uploaded clip.";
  }
  return 'Export failed — see console for details.';
}

// Rasterise the current #graphic to a still image data URL. `format` is 'png'
// or 'jpeg'. Shared by the PNG and JPEG dropdown items; also the base plate for
// the moving pipeline reuses the same _swapImages/_awaitFonts prep helpers
// directly. Throws (timeout / taint) so the caller can surface a message.
export async function captureStill(format = 'png') {
  const graphic = document.getElementById('graphic');
  const undo = [];
  try {
    _swapImages(graphic, undo);
    _prepareVideos(graphic, undo);
    await _awaitFonts(graphic);

    // Dimensions follow the current canvas size (driven by the platform/format
    // picker); scale:2 keeps the retina export factor. An Instagram Story
    // (1080×1920) therefore exports at 2160×3840.
    //
    // font:false is the fix for the ~80s stall (measured 2026-07-04): with fonts
    // left on, the library walks every stylesheet on the page looking for
    // @font-face rules to inline, including the cross-origin Google Fonts
    // stylesheet (throws SecurityError reading cssRules, caught and retried) and
    // css/base.css's `@import "tokens.css"` (re-fetched over the network by the
    // library itself and failing there, logged as "not a 2xx response"). Each
    // failed lookup runs its own fetch/timeout cycle and it repeats per capture
    // context (main document + the Cards 2 iframe), which is what actually eats
    // the time — not image size. We don't need it: _awaitFonts() above already
    // waits for the real @font-face loads to settle in the live DOM before
    // capture, so the text is already rendered in the correct font: the library
    // just needs to rasterise pixels, not re-resolve font sources.
    const opts = { width: CANVAS.width, height: CANVAS.height, scale: 2, font: false };
    // JPEG has no alpha; paint white behind so transparent areas aren't black.
    if (format === 'jpeg') { opts.backgroundColor = '#ffffff'; opts.quality = 0.92; }
    const capture = format === 'jpeg'
      ? modernScreenshot.domToJpeg(graphic, opts)
      : modernScreenshot.domToPng(graphic, opts);
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), EXPORT_TIMEOUT_MS));

    return await Promise.race([capture, timeout]);
  } finally {
    undo.forEach(fn => { try { fn(); } catch {} });
  }
}

// Build the download filename for a still with the right extension.
export function stillFilename(format = 'png') {
  const ext = format === 'jpeg' ? 'jpg' : 'png';
  return _exportFilename().replace(/\.png$/, `.${ext}`);
}

export async function exportPNG() {
  // A blank project has zero layers — there is nothing to
  // export, so refuse politely instead of capturing the empty-state chrome.
  if (layerStore.all().length === 0) {
    window.toast?.('Add a layer before exporting.', 'info');
    return;
  }
  const topBtn = document.querySelector('.top-bar-btn');
  const restoreBtn = () => {
    if (!topBtn) return;
    topBtn.disabled = false;
    topBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3"/></svg>Export PNG';
  };
  if (topBtn) { topBtn.disabled = true; topBtn.textContent = 'Generating…'; }

  try {
    const dataUrl = await captureStill('png');
    const a = document.createElement('a');
    a.download = _exportFilename();
    a.href = dataUrl;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (e) {
    console.error('[export]', e);
    alert(_friendlyError(e));
  } finally {
    restoreBtn();
  }
}
