// Canvas dimensions — single source of truth.
//
// Consumed by: canvas-zoom.js (getAutoScale/applyScale), static-image-layer.js
// (upload dimension validator), export.js (exportPNG). Also mirrored onto CSS
// custom properties (--canvas-width/--canvas-height) by applyCanvasCSSVars()
// so css/canvas.css never hardcodes the numbers either.
//
// The platform picker drives real canvas resizing (see platform-selector.js):
// these are the *current* dimensions, seeded to the YouTube Thumbnail default
// and reassigned in place by setCanvasSize(). Everything that reads canvas size
// (canvas-zoom, static-image-layer, export, ai-html-layer) reads these live, so
// mutating the object in place propagates without re-importing.
export const CANVAS = {
  width: 1280,
  height: 720,
};

// The current platform/format selection, so export can name the file and any
// caller can report what the canvas represents. Kept alongside the dimensions
// as the single source of truth.
export const CANVAS_SELECTION = {
  platformId:   'youtube',
  platformName: 'YouTube',
  typeName:     'Thumbnail',
};

// Resize the canvas: reassign the live dimensions in place, record the
// selection, and re-push the CSS custom properties so #graphic and the scaler
// resize immediately. Callers re-run the fit logic afterwards.
export function setCanvasSize(width, height, selection = {}) {
  CANVAS.width  = width;
  CANVAS.height = height;
  Object.assign(CANVAS_SELECTION, selection);
  applyCanvasCSSVars();
}

// Push the dimensions onto :root as CSS custom properties so stylesheets can
// read var(--canvas-width) / var(--canvas-height) instead of a literal.
export function applyCanvasCSSVars() {
  document.documentElement.style.setProperty('--canvas-width', `${CANVAS.width}px`);
  document.documentElement.style.setProperty('--canvas-height', `${CANVAS.height}px`);
}
