// Canvas scale / zoom / pan.
import { state } from './state.js';
import { CANVAS } from './config/canvas.js';

export function getAutoScale() {
  const main = document.getElementById('mainArea');
  const pad  = document.body.classList.contains('panels-hidden') ? 124 : 56;
  return Math.min(
    (main.clientWidth  - pad) / CANVAS.width,
    (main.clientHeight - pad) / CANVAS.height
  );
}

export function applyScale(scale) {
  // Outer wrap: tells flex container how much space to allocate (layout)
  const wrap   = document.getElementById('canvasWrap');
  wrap.style.width  = `${Math.round(CANVAS.width  * scale)}px`;
  wrap.style.height = `${Math.round(CANVAS.height * scale)}px`;
  wrap.style.transform = state.panX || state.panY ? `translate(${state.panX}px, ${state.panY}px)` : '';
  // Inner scaler: always CANVAS.width×CANVAS.height, only the transform changes
  const scaler = document.getElementById('canvasScaler');
  scaler.style.transform = `scale(${scale})`;
  document.getElementById('zoomLabel').textContent = Math.round(scale * 100) + '%';
}

export function scaleCanvas() {
  applyScale(state.manualZoom ?? getAutoScale());
}

export function zoomIn() {
  const cur = state.manualZoom ?? getAutoScale();
  state.manualZoom = Math.min(2.0, Math.round((cur + 0.1) * 10) / 10);
  applyScale(state.manualZoom);
}

export function zoom100() {
  if (state.manualZoom === 1.0) {
    // Toggle back to previous zoom
    state.manualZoom = state._prevZoom;
    applyScale(state.manualZoom ?? getAutoScale());
  } else {
    state._prevZoom  = state.manualZoom ?? getAutoScale();
    state.manualZoom = 1.0;
    applyScale(1.0);
  }
}

export function zoomOut() {
  const cur = state.manualZoom ?? getAutoScale();
  state.manualZoom = Math.max(0.1, Math.round((cur - 0.1) * 10) / 10);
  applyScale(state.manualZoom);
}

export function zoomFit() {
  state.manualZoom = null;
  state.panX = 0; state.panY = 0;
  scaleCanvas();
}

export function togglePanels() {
  const hidden = document.body.classList.toggle('panels-hidden');
  document.getElementById('btnTogglePanels').classList.toggle('active', hidden);
  state.manualZoom = null;
  state.panX = 0; state.panY = 0;
  scaleCanvas();
}

// ── Canvas drag-to-pan ──
function initPan() {
  const main = document.getElementById('mainArea');
  let dragging = false, startX, startY, startPanX, startPanY;

  main.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    dragging  = true;
    startX    = e.clientX;
    startY    = e.clientY;
    startPanX = state.panX;
    startPanY = state.panY;
    main.style.cursor = 'grabbing';
    e.preventDefault();
  });

  window.addEventListener('mousemove', e => {
    if (!dragging) return;
    state.panX = startPanX + (e.clientX - startX);
    state.panY = startPanY + (e.clientY - startY);
    const wrap = document.getElementById('canvasWrap');
    wrap.style.transform = `translate(${state.panX}px, ${state.panY}px)`;
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    main.style.cursor = '';
  });
}

// Self-executing setup on load (matches original inline behaviour).
export function initCanvasZoom() {
  initPan();
  window.addEventListener('resize', scaleCanvas);
  document.fonts.ready.then(scaleCanvas);
}
