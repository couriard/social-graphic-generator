// Colour / gradient layer logic.
import { LAYER_ELS, _bgTypeMap, _gradStyleMap, layerStore } from './state.js';
import { scheduleAutosave } from './persistence.js';
import { mountTemplatePicker } from './template-picker.js';
import { getPalette } from './brand.js';
import { CANVAS } from './config/canvas.js';
import { createNoise2D } from '../vendor/simplex-noise@4.0.3/simplex-noise.esm.js';
import chroma from '../vendor/chroma-js@3.1.2/chroma.esm.js';

export function setLayerBgType(id, type) {
  _bgTypeMap[id] = type;
  layerStore.setProps(id, { fill: type });
  document.getElementById('type-solid-'    + id).classList.toggle('active', type === 'solid');
  document.getElementById('type-gradient-' + id).classList.toggle('active', type === 'gradient');
  document.getElementById('solid-controls-'    + id).style.display = type === 'solid'    ? '' : 'none';
  document.getElementById('gradient-controls-' + id).style.display = type === 'gradient' ? '' : 'none';
  applyLayerBgColour(id);
}

// Gradient types: linear (angle), radial (centre position, "circle" pattern),
// conic (angle + centre position — a cheap addition since CSS conic-gradient
// takes the same stops), and mesh (3–5 colour points, Stripe-style soft
// multi-point blur). Kept in the same _gradStyleMap/
// props.gradStyle string used throughout — nothing downstream needs to know
// the full set of values.
const GRAD_STYLES = ['linear', 'radial', 'conic', 'mesh'];

// Named centre presets for radial/conic gradients — plain-language positions
// rather than raw percentages, since that is all this tool needs.
const GRAD_POSITIONS = {
  center:       'center',
  'top-left':   'top left',
  'top-right':  'top right',
  'bottom-left':  'bottom left',
  'bottom-right': 'bottom right',
};

export function setGradientStyle(id, style) {
  _gradStyleMap[id] = style;
  layerStore.setProps(id, { gradStyle: style });
  GRAD_STYLES.forEach(s => {
    document.getElementById('grad-' + s + '-' + id)?.classList.toggle('active', style === s);
  });
  const angleRow = document.getElementById('grad-angle-row-' + id);
  if (angleRow) angleRow.style.display = (style === 'linear' || style === 'conic') ? '' : 'none';
  const posRow = document.getElementById('grad-pos-row-' + id);
  if (posRow) posRow.style.display = (style === 'radial' || style === 'conic') ? '' : 'none';
  const angleLabel = document.getElementById('grad-angle-label-' + id);
  if (angleLabel) angleLabel.textContent = style === 'conic' ? 'Start angle' : 'Angle';
  // Mesh uses its own 3–5 colour-point list instead of the From/To pair, so
  // swap which control block is visible rather than repurposing From/To.
  const fromToRow = document.getElementById('grad-fromto-' + id);
  if (fromToRow) fromToRow.style.display = style === 'mesh' ? 'none' : '';
  const meshRow = document.getElementById('mesh-points-' + id);
  if (meshRow) {
    meshRow.style.display = style === 'mesh' ? '' : 'none';
    if (style === 'mesh') { _ensureMeshPoints(id); _renderMeshPointsUI(id); }
  }
  applyLayerBgColour(id);
}

export function setGradientPos(id, pos) {
  layerStore.setProps(id, { gradPos: pos });
  const sel = document.getElementById('grad-pos-' + id);
  if (sel) sel.value = pos;
  applyLayerBgColour(id);
}

export function syncHexFromColor(colorId, hexId) {
  const colorEl = document.getElementById(colorId);
  const hexEl   = document.getElementById(hexId);
  if (colorEl && hexEl) hexEl.value = colorEl.value.toUpperCase();
}

export function onHexInput(colorId, hexEl, layerId) {
  let val = hexEl.value.trim();
  if (!val.startsWith('#')) val = '#' + val;
  // Expand 3-char shorthand
  if (/^#[0-9A-Fa-f]{3}$/.test(val)) {
    val = '#' + val[1]+val[1]+val[2]+val[2]+val[3]+val[3];
  }
  if (/^#[0-9A-Fa-f]{6}$/.test(val)) {
    const colorEl = document.getElementById(colorId);
    if (colorEl) { colorEl.value = val; applyLayerBgColour(layerId); }
  }
}

export function applyLayerBgColour(id) {
  const el = LAYER_ELS[id];
  if (!el) return;
  const type = _bgTypeMap[id] || 'solid';
  // Persist the resolved colour state into the store as we read the inputs, so
  // the store fully describes this layer (the DOM below is just the render).
  const patch = { fill: type };
  // Opacity
  const opacityEl  = document.getElementById('opacity-' + id);
  const opacityVal = document.getElementById('opacity-val-' + id);
  if (opacityEl) {
    const pct = parseFloat(opacityEl.value);
    el.style.opacity = pct / 100;
    if (opacityVal) opacityVal.textContent = pct + '%';
    layerStore.setOpacity(id, pct);
  }
  // Background
  if (type === 'solid') {
    const c    = document.getElementById('solid-color-' + id).value;
    const prev = document.getElementById('solid-preview-' + id);
    if (prev) prev.style.background = c;
    el.style.background = c;
    patch.solid = c;
  } else {
    const gradStyle = _gradStyleMap[id] || 'linear';
    if (gradStyle === 'mesh') {
      // Mesh has its own 3–5 colour-point list (set via setMeshPointColour /
      // randomiseMesh, already in the store) instead of a From/To pair —
      // leave gradFrom/gradTo untouched so switching back to Linear/Radial/
      // Conic later still has something sensible to show.
      patch.gradStyle = 'mesh';
      _renderMeshBackground(id);
    } else {
      const c1 = document.getElementById('grad-color1-' + id).value;
      const c2 = document.getElementById('grad-color2-' + id).value;
      const p1 = document.getElementById('grad-preview1-' + id);
      const p2 = document.getElementById('grad-preview2-' + id);
      if (p1) p1.style.background = c1;
      if (p2) p2.style.background = c2;
      const angle = document.getElementById('grad-angle-' + id)?.value || '135';
      const gradPos = document.getElementById('grad-pos-' + id)?.value || 'center';
      const pos = GRAD_POSITIONS[gradPos] || 'center';
      if (gradStyle === 'linear') {
        el.style.background = `linear-gradient(${angle}deg, ${c1}, ${c2})`;
      } else if (gradStyle === 'radial') {
        el.style.background = `radial-gradient(circle at ${pos}, ${c1}, ${c2})`;
      } else {
        el.style.background = `conic-gradient(from ${angle}deg at ${pos}, ${c1}, ${c2})`;
      }
      patch.gradFrom = c1; patch.gradTo = c2; patch.gradStyle = gradStyle; patch.angle = parseFloat(angle); patch.gradPos = gradPos;
    }
  }
  layerStore.setProps(id, patch);
  // Motion redraws from whatever gradient colours are now in the store — keep
  // its noise-to-colour lookup in step with every background edit while it's
  // running, and leave it stopped (plain CSS background) otherwise.
  _syncMotion(id);
  scheduleAutosave();
  // Any colour edit (typing a hex, dragging the angle, swapping fill type)
  // detaches this layer from whatever template it may have come from — mirrors
  // static-image-layer.js's _clearTemplateOrigin. A choose from the picker sets
  // templateId right back via applyChosen, so re-choosing the same tile doesn't
  // fight this.
  if (layerStore.get(id)?.props.templateId) layerStore.setProps(id, { templateId: null });
  _refreshColourTemplatePicker(id);
}

// ── Mesh gradient ───────────────────────────────────────────
//
// Approach chosen: layered CSS radial-gradients (soft transparent falloff),
// NOT @mesh-gradient/core or a WebGL canvas. Reasoning: a plain CSS
// `background` string is captured identically to the existing linear/radial/
// conic gradients everywhere the app already rasterises a layer (PNG/JPEG via
// modern-screenshot, and the GIF/video pipeline's static plate capture in
// js/export-video.js) — no coordination with the capture pipeline is needed,
// unlike a canvas/WebGL surface would require. The generous `transparent 65%`
// stops blend where the circles overlap, giving the soft Stripe-style blur
// look without a literal CSS filter:blur() (which would need overflow/edge
// handling on the layer element to avoid revealing hard edges).

const MESH_MIN_POINTS = 3;
const MESH_MAX_POINTS = 5;

// Pleasant default scatter positions (percent) for 3–5 points, roughly an
// even spread across the canvas so no corner is left bare.
const MESH_LAYOUTS = {
  3: [[20, 25], [80, 30], [50, 85]],
  4: [[15, 20], [85, 15], [80, 85], [20, 80]],
  5: [[15, 20], [85, 15], [90, 85], [15, 85], [50, 50]],
};

// Build a fresh mesh point list from the active brand palette (falls back to
// the layer's current solid/gradFrom colour, then a couple of generated
// tints via chroma, if the palette has fewer roles than points needed) — a
// palette-derived starting point rather than an arbitrary one, matching the
// "defaulting from the brand palette" requirement.
function _defaultMeshPoints(id, count = 4) {
  const layout = MESH_LAYOUTS[count] || MESH_LAYOUTS[4];
  const paletteColours = Object.values(getPalette());
  const seed = layerStore.get(id)?.props.solid || layerStore.get(id)?.props.gradFrom || '#3730a3';
  const colours = [];
  for (let i = 0; i < count; i++) {
    if (paletteColours[i]) colours.push(paletteColours[i]);
    else {
      // Not enough named palette roles — derive a tasteful tint/shade of the
      // seed colour so every point still has something on-brand.
      try { colours.push(chroma(seed).set('hsl.h', `+${i * 47}`).hex()); }
      catch { colours.push(seed); }
    }
  }
  return layout.map(([x, y], i) => ({ x, y, c: colours[i] }));
}

// Ensure the layer's store has a meshPoints array before Mesh is rendered or
// its UI is built (first time selecting Mesh, or restoring a project saved
// before this feature existed).
function _ensureMeshPoints(id) {
  const l = layerStore.get(id);
  if (!l) return [];
  if (!Array.isArray(l.props.meshPoints) || l.props.meshPoints.length < MESH_MIN_POINTS) {
    layerStore.setProps(id, { meshPoints: _defaultMeshPoints(id) });
  }
  return l.props.meshPoints;
}

function _meshCss(points) {
  const base = points[points.length - 1]?.c || '#000000';
  const radials = points
    .map(p => `radial-gradient(circle at ${p.x}% ${p.y}%, ${p.c}, transparent 65%)`)
    .join(', ');
  return `${radials}, ${base}`;
}

// Paint the mesh background from the store's current point list (does not
// itself persist — applyLayerBgColour's patch already carries gradStyle, and
// the point-editing setters below write meshPoints to the store directly).
function _renderMeshBackground(id) {
  const el = LAYER_ELS[id];
  const points = _ensureMeshPoints(id);
  if (el) el.style.background = _meshCss(points);
}

function _meshPointsRowHtml(id) {
  return `
      <div id="mesh-points-${id}" style="display:none">
        <div class="section-label" style="border-top:none;padding-top:4px">Colour points</div>
        <div class="mesh-points-list" id="mesh-points-list-${id}"></div>
        <div class="mesh-points-actions">
          <button type="button" class="mesh-action-btn" id="mesh-add-${id}" onclick="addMeshPoint('${id}')">+ Add point</button>
          <button type="button" class="mesh-action-btn mesh-action-btn-primary" onclick="randomiseMesh('${id}')">Randomise</button>
        </div>
      </div>`;
}

// Re-render just the point rows (colour swatch + hex + remove) inside the
// mesh panel — called after any point add/remove/randomise, and once when the
// panel first opens on a mesh layer.
function _renderMeshPointsUI(id) {
  const list = document.getElementById('mesh-points-list-' + id);
  if (!list) return;
  const points = _ensureMeshPoints(id);
  list.innerHTML = points.map((p, i) => `
    <div class="mesh-point-row">
      <div class="colour-mini-swatch">
        <div class="colour-pick-preview" style="background:${p.c}"></div>
        <input type="color" value="${p.c}" oninput="setMeshPointColour('${id}',${i},this.value)">
      </div>
      <input type="text" class="colour-hex-input" value="${(p.c || '').toUpperCase()}" oninput="setMeshPointColour('${id}',${i},this.value)">
      <button type="button" class="mesh-point-remove" title="Remove point" onclick="removeMeshPoint('${id}',${i})" ${points.length <= MESH_MIN_POINTS ? 'disabled' : ''}>&times;</button>
    </div>`).join('');
  const addBtn = document.getElementById('mesh-add-' + id);
  if (addBtn) addBtn.disabled = points.length >= MESH_MAX_POINTS;
}

export function setMeshPointColour(id, index, value) {
  let val = (value || '').trim();
  if (!val.startsWith('#')) val = '#' + val;
  if (/^#[0-9A-Fa-f]{3}$/.test(val)) val = '#' + val[1]+val[1]+val[2]+val[2]+val[3]+val[3];
  if (!/^#[0-9A-Fa-f]{6}$/.test(val)) return;
  const points = _ensureMeshPoints(id).slice();
  if (!points[index]) return;
  points[index] = { ...points[index], c: val };
  layerStore.setProps(id, { meshPoints: points });
  _renderMeshPointsUI(id);
  _renderMeshBackground(id);
  _syncMotion(id);
  scheduleAutosave();
  if (layerStore.get(id)?.props.templateId) layerStore.setProps(id, { templateId: null });
  _refreshColourTemplatePicker(id);
}

export function addMeshPoint(id) {
  const points = _ensureMeshPoints(id).slice();
  if (points.length >= MESH_MAX_POINTS) return;
  const layout = MESH_LAYOUTS[points.length + 1] || MESH_LAYOUTS[4];
  const [x, y] = layout[points.length] || [50, 50];
  const palette = Object.values(getPalette());
  const c = palette[points.length] || chroma(points[points.length - 1]?.c || '#3730a3').set('hsl.h', '+47').hex();
  points.push({ x, y, c });
  layerStore.setProps(id, { meshPoints: points });
  _renderMeshPointsUI(id);
  _renderMeshBackground(id);
  _syncMotion(id);
  scheduleAutosave();
}

export function removeMeshPoint(id, index) {
  const points = _ensureMeshPoints(id).slice();
  if (points.length <= MESH_MIN_POINTS) return;
  points.splice(index, 1);
  layerStore.setProps(id, { meshPoints: points });
  _renderMeshPointsUI(id);
  _renderMeshBackground(id);
  _syncMotion(id);
  scheduleAutosave();
}

// Subtle randomise: re-scatter positions (small jitter around the preset
// layout, not fully arbitrary — keeps the tasteful even spread) while keeping
// the current colours, so repeated clicks give pleasing variations rather
// than chaotic ones.
export function randomiseMesh(id) {
  const points = _ensureMeshPoints(id);
  const layout = MESH_LAYOUTS[points.length] || MESH_LAYOUTS[4];
  const jittered = points.map((p, i) => {
    const [bx, by] = layout[i] || [50, 50];
    const jitter = () => (Math.random() - 0.5) * 24; // ±12% around the preset slot
    return { ...p, x: Math.min(95, Math.max(5, bx + jitter())), y: Math.min(95, Math.max(5, by + jitter())) };
  });
  layerStore.setProps(id, { meshPoints: jittered });
  _renderMeshPointsUI(id);
  _renderMeshBackground(id);
  _syncMotion(id);
  scheduleAutosave();
}

// ── Motion — living gradient backgrounds ──────────────────
//
// A canvas sits on top of the layer's plain CSS gradient/mesh background,
// drawing a slowly-morphing noise field through the layer's own gradient
// colours. Off by default: the canvas stays hidden and the static CSS
// background (already painted by applyLayerBgColour/_renderMeshBackground
// above) is exactly today's behaviour, at zero extra perf cost.
//
// Export: PNG/JPEG capture (js/export.js) is a single DOM screenshot, so a
// live canvas is naturally rasterised at whatever frame it's on when the
// button is clicked — "frozen" falls out of the existing capture, no special
// handling needed here.
// GIF/video (js/export-video.js): marking the layer's wrapper element with
// `data-animated-layer="true"` (in _startMotion below) plugs Motion straight
// into the generalised live-canvas plate model already
// built for the particle-overlay Effect layer / Lottie Sticker layer (see
// export-video.js's animatedLayerCanvases()/captureMoving()) — no change to
// export-video.js needed. The layer is excluded from the static plate and its
// canvas is sampled fresh on every output frame instead, so Motion genuinely
// animates in GIF/video too. One pre-existing constraint carries over
// unchanged: captureMoving() still requires at least one real video layer
// with content to run at all (GIF/video export is gated on that regardless of
// Motion/effect/sticker layers) — a Motion-only composition with no video
// still exports PNG only, same as before this task.

const MOTION_STYLES = ['aurora', 'blobs', 'waves'];
const _motion = new Map(); // id -> { canvas, ctx, noise, rafId, lut, startTime, style, speed }

function _motionState(id) {
  let m = _motion.get(id);
  if (!m) {
    m = { canvas: null, ctx: null, noise: createNoise2D(), rafId: null, lut: null, startTime: 0, style: 'aurora', speed: 5 };
    _motion.set(id, m);
  }
  return m;
}

// The layer's own gradient colours, in stop order — 2 for linear/radial/
// conic, 3–5 for mesh. Motion always reads from the store (not the DOM
// inputs) so it stays correct through restore/undo.
function _currentGradientColours(id) {
  const p = layerStore.get(id)?.props || {};
  if (p.gradStyle === 'mesh' && Array.isArray(p.meshPoints) && p.meshPoints.length) {
    return p.meshPoints.map(pt => pt.c);
  }
  return [p.gradFrom || '#3730a3', p.gradTo || '#3b82f6'];
}

// Downsampled resolution the noise field is computed at, then upscaled with
// bilinear smoothing — full canvas resolution is unnecessary for a soft blur
// and would cost far more per frame for no visible gain.
const MOTION_FIELD_W = 64, MOTION_FIELD_H = 36;

function _rebuildMotionLut(m, colours) {
  const scale = chroma.scale(colours.length > 1 ? colours : [colours[0], colours[0]]).mode('lch');
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = scale(i / 255).rgb();
    lut[i * 3] = r; lut[i * 3 + 1] = g; lut[i * 3 + 2] = b;
  }
  m.lut = lut;
}

// Style presets: noise-field frequency/warp so Aurora/Blobs/Waves read as
// distinct movement, all driven by the same simplex field.
const MOTION_STYLE_PARAMS = {
  aurora: { fx: 0.9,  fy: 1.6,  warp: 0.0 },
  blobs:  { fx: 2.2,  fy: 2.2,  warp: 1.4 },
  waves:  { fx: 0.5,  fy: 3.0,  warp: 0.0 },
};

function _drawMotionFrame(id, t) {
  const m = _motion.get(id);
  if (!m || !m.ctx || !m.lut) return;
  const { fx, fy, warp } = MOTION_STYLE_PARAMS[m.style] || MOTION_STYLE_PARAMS.aurora;
  const img = m.ctx.createImageData(MOTION_FIELD_W, MOTION_FIELD_H);
  const noise = m.noise;
  for (let y = 0; y < MOTION_FIELD_H; y++) {
    const ny = (y / MOTION_FIELD_H) * fy;
    for (let x = 0; x < MOTION_FIELD_W; x++) {
      const nx = (x / MOTION_FIELD_W) * fx;
      let v = noise(nx + t, ny - t);
      if (warp) v = (v + noise(ny * 1.3 - t * 1.4, nx * 1.3 + t)) / 2;
      const tt = Math.max(0, Math.min(255, Math.round(((v + 1) / 2) * 255)));
      const i = (y * MOTION_FIELD_W + x) * 4;
      img.data[i]     = m.lut[tt * 3];
      img.data[i + 1] = m.lut[tt * 3 + 1];
      img.data[i + 2] = m.lut[tt * 3 + 2];
      img.data[i + 3] = 255;
    }
  }
  // Draw the low-res field into an offscreen canvas then scale it up with
  // smoothing — cheaper than computing noise at full resolution.
  if (!m._field) m._field = document.createElement('canvas');
  m._field.width = MOTION_FIELD_W; m._field.height = MOTION_FIELD_H;
  m._field.getContext('2d').putImageData(img, 0, 0);
  m.ctx.imageSmoothingEnabled = true;
  m.ctx.clearRect(0, 0, m.canvas.width, m.canvas.height);
  m.ctx.drawImage(m._field, 0, 0, m.canvas.width, m.canvas.height);
}

function _motionTick(id) {
  const m = _motion.get(id);
  if (!m) return;
  const t = (performance.now() - m.startTime) / 1000 * (m.speed / 5) * 0.06;
  _drawMotionFrame(id, t);
  m.rafId = requestAnimationFrame(() => _motionTick(id));
}

function _startMotion(id) {
  const el = LAYER_ELS[id];
  if (!el) return;
  const m = _motionState(id);
  const p = layerStore.get(id)?.props || {};
  m.style = p.motion?.style || 'aurora';
  m.speed = p.motion?.speed ?? 5;
  if (!m.canvas) {
    m.canvas = document.createElement('canvas');
    m.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
    el.appendChild(m.canvas);
    m.ctx = m.canvas.getContext('2d');
  }
  // Fixed capture-resolution canvas (matches the design canvas, capped for
  // perf) — CSS stretches it to the layer box exactly like the video layer's
  // <video> element already is.
  const cap = 640;
  const ar = CANVAS.width / CANVAS.height;
  m.canvas.width  = ar >= 1 ? cap : Math.round(cap * ar);
  m.canvas.height = ar >= 1 ? Math.round(cap / ar) : cap;
  m.canvas.style.display = '';
  // `data-animated-layer="true"` on the layer's own wrapper is the contract
  // js/export-video.js's animatedLayerCanvases() reads (built for the
  // particle-overlay Effect layer / Lottie Sticker layer — see that file):
  // it excludes this element from the static plate and instead samples
  // el.querySelector('canvas') live on every GIF/video output frame, so
  // Motion genuinely animates in exports too, not just the on-canvas
  // preview. PNG/JPEG need no equivalent — a single DOM screenshot just
  // rasterises whatever frame the canvas is on, which is the "frozen"
  // behaviour by construction.
  el.dataset.animatedLayer = 'true';
  _rebuildMotionLut(m, _currentGradientColours(id));
  if (!m.rafId) { m.startTime = performance.now(); _motionTick(id); }
}

function _stopMotion(id) {
  const m = _motion.get(id);
  const el = LAYER_ELS[id];
  if (el) delete el.dataset.animatedLayer;
  if (!m) return;
  if (m.rafId) cancelAnimationFrame(m.rafId);
  m.rafId = null;
  if (m.canvas) m.canvas.style.display = 'none';
}

// Called after every background render — starts/refreshes/stops the canvas
// to match the layer's current motion.enabled state. Motion only ever paints
// over a Gradient fill (Solid has no gradient colours to animate through, and
// its options panel doesn't even show the Motion row) — switching a layer
// back to Solid must suspend the canvas rather than leave the last gradient's
// noise animating on top of the solid colour underneath. motion.enabled
// itself is left untouched so switching back to Gradient resumes it.
function _syncMotion(id) {
  const p = layerStore.get(id)?.props || {};
  if (p.fill === 'gradient' && p.motion?.enabled) _startMotion(id); else _stopMotion(id);
}

export function toggleMotion(id, enabled) {
  const p = layerStore.get(id)?.props?.motion || {};
  layerStore.setProps(id, { motion: { style: p.style || 'aurora', speed: p.speed ?? 5, enabled: !!enabled } });
  const controls = document.getElementById('motion-controls-' + id);
  if (controls) controls.style.display = enabled ? '' : 'none';
  const btn = document.getElementById('motion-toggle-' + id);
  if (btn) btn.classList.toggle('active', !!enabled);
  _syncMotion(id);
  scheduleAutosave();
}

export function setMotionStyle(id, style) {
  const p = layerStore.get(id)?.props?.motion || {};
  layerStore.setProps(id, { motion: { ...p, style } });
  MOTION_STYLES.forEach(s => document.getElementById('motion-style-' + s + '-' + id)?.classList.toggle('active', s === style));
  _syncMotion(id);
  scheduleAutosave();
}

export function setMotionSpeed(id, speed) {
  const p = layerStore.get(id)?.props?.motion || {};
  const v = parseFloat(speed) || 5;
  layerStore.setProps(id, { motion: { ...p, speed: v } });
  const m = _motion.get(id);
  if (m) m.speed = v;
  const lbl = document.getElementById('motion-speed-val-' + id);
  if (lbl) lbl.textContent = v;
  scheduleAutosave();
}

function _motionRowHtml(id) {
  const styleBtn = (s, label) =>
    `<button class="colour-type-btn" id="motion-style-${s}-${id}" onclick="setMotionStyle('${id}','${s}')">${label}</button>`;
  return `
      <div class="colour-row-header" style="border-top:1px solid var(--border-subtle);padding-top:var(--space-4)">
        <span>Motion</span>
        <button type="button" class="motion-toggle-btn" id="motion-toggle-${id}" onclick="toggleMotion('${id}', !this.classList.contains('active'))" title="Slowly morph this gradient"></button>
      </div>
      <div id="motion-controls-${id}" style="display:none">
        <div class="colour-type-toggle" style="margin-bottom:var(--space-3)">
          ${styleBtn('aurora', 'Aurora')}${styleBtn('blobs', 'Blobs')}${styleBtn('waves', 'Waves')}
        </div>
        <div class="section-label">Speed</div>
        <div class="colour-angle-row">
          <input type="range" id="motion-speed-${id}" min="1" max="10" step="1" value="5" oninput="setMotionSpeed('${id}', this.value)">
          <span id="motion-speed-val-${id}" class="colour-angle-val">5</span>
        </div>
      </div>`;
}

// Re-sync the panel controls (toggle active state, style buttons, speed) with
// the store — called whenever a mesh/gradient panel (re)opens.
function _refreshMotionUI(id) {
  const p = layerStore.get(id)?.props?.motion;
  const btn = document.getElementById('motion-toggle-' + id);
  const controls = document.getElementById('motion-controls-' + id);
  if (btn) btn.classList.toggle('active', !!p?.enabled);
  if (controls) controls.style.display = p?.enabled ? '' : 'none';
  MOTION_STYLES.forEach(s => document.getElementById('motion-style-' + s + '-' + id)?.classList.toggle('active', s === (p?.style || 'aurora')));
  const speedEl = document.getElementById('motion-speed-' + id);
  const speedLbl = document.getElementById('motion-speed-val-' + id);
  if (speedEl) speedEl.value = p?.speed ?? 5;
  if (speedLbl) speedLbl.textContent = p?.speed ?? 5;
}

// ── Colour intelligence — auto-gradient from one colour ────
//
// One click turns the layer's current solid (or gradient "From") colour into
// a tasteful 2-stop gradient: a smart lighten/darken/hue-shift pairing via
// chroma.js, with a shuffle for alternatives. Uses chroma's LCH space so the
// generated partner colour reads as a deliberate pairing, not a random hue.
const _AUTO_GRADIENT_STRATEGIES = [
  c => chroma(c).brighten(1.4).saturate(0.3),
  c => chroma(c).darken(1.3),
  c => chroma(c).set('hsl.h', '+28').brighten(0.4),
  c => chroma(c).set('hsl.h', '-28').darken(0.3),
  c => chroma(c).set('hsl.h', '+150').brighten(0.2),
];

function _autoGradientPair(seedHex, avoidIndex = -1) {
  let idx;
  do { idx = Math.floor(Math.random() * _AUTO_GRADIENT_STRATEGIES.length); }
  while (idx === avoidIndex && _AUTO_GRADIENT_STRATEGIES.length > 1);
  let partner;
  try { partner = _AUTO_GRADIENT_STRATEGIES[idx](seedHex).hex(); }
  catch { partner = seedHex; }
  return { partner, idx };
}

// Apply an auto-generated gradient built from the layer's current colour,
// switching the layer to Gradient/Linear if it isn't already.
export function autoGradientFromColour(id) {
  const p = layerStore.get(id)?.props || {};
  const seed = p.fill === 'gradient' ? (p.gradFrom || p.solid || '#3730a3') : (p.solid || '#3730a3');
  const { partner, idx } = _autoGradientPair(seed);
  const layer = layerStore.get(id);
  if (layer) layer._autoGradIdx = idx; // remembered only for the shuffle button, not persisted
  const setVal = (elId, v) => { const el = document.getElementById(elId); if (el) el.value = v; };
  setVal('grad-color1-' + id, seed);
  setVal('grad-hex1-' + id, seed.toUpperCase());
  setVal('grad-color2-' + id, partner);
  setVal('grad-hex2-' + id, partner.toUpperCase());
  _bgTypeMap[id] = 'gradient';
  if ((_gradStyleMap[id] || 'linear') === 'mesh') _gradStyleMap[id] = 'linear';
  setLayerBgType(id, 'gradient');
  setGradientStyle(id, _gradStyleMap[id] || 'linear');
}

// Re-roll the generated partner colour, keeping the current "From" as the
// anchor — lets the designer click through a few alternatives.
export function shuffleAutoGradient(id) {
  const p = layerStore.get(id)?.props || {};
  const seed = p.gradFrom || p.solid || '#3730a3';
  const layer = layerStore.get(id);
  const { partner, idx } = _autoGradientPair(seed, layer?._autoGradIdx ?? -1);
  if (layer) layer._autoGradIdx = idx;
  const setVal = (elId, v) => { const el = document.getElementById(elId); if (el) el.value = v; };
  setVal('grad-color2-' + id, partner);
  setVal('grad-hex2-' + id, partner.toUpperCase());
  applyLayerBgColour(id);
}

// ── Colour template picker (js/template-picker.js) ──────────────────────────
// Mounted into every colour layer's panel: the fixed `background` layer (its
// mount div lives in index.html) and any dynamically-added colour layer (its
// mount div is appended below, inside _colourOptsHtml, since layers-panel.js's
// addLayer() injects that markup verbatim for every new colour layer id).
function _refreshColourTemplatePicker(id) {
  const mount = document.getElementById('tmplpicker-' + id);
  if (mount) mountTemplatePicker(mount, 'colour', _colourTemplateAdapter(id));
}

// Apply a colour-template entry (solid or gradient) to a colour layer — the
// one real "apply" mutation every colour-template consumer shares: the
// per-layer "Choose from template" dropdown (via the adapter below) AND the
// Brand Manager's Colour tab palette tint/shade steps (which
// calls this directly by id since it has no adapter of its own — the Brand
// Manager isn't scoped to one layer). Same code path either way, so "applies
// through the existing palette-as-templates path" is literally true, not just
// same data shape.
export function applyColourTemplateToLayer(id, entry) {
  if (!layerStore.has(id)) return false;
  const fill = entry.fill === 'gradient' || entry.gradFrom || entry.meshPoints ? 'gradient' : 'solid';
  _bgTypeMap[id] = fill;
  if (entry.gradStyle) _gradStyleMap[id] = entry.gradStyle;
  const setVal = (elId, v) => { const el = document.getElementById(elId); if (el != null && v != null) el.value = v; };
  if (fill === 'solid') {
    setVal('solid-color-' + id, entry.solid);
    setVal('solid-hex-'   + id, (entry.solid || '').toUpperCase());
  } else {
    setVal('grad-color1-' + id, entry.gradFrom);
    setVal('grad-hex1-'   + id, (entry.gradFrom || '').toUpperCase());
    setVal('grad-color2-' + id, entry.gradTo);
    setVal('grad-hex2-'   + id, (entry.gradTo || '').toUpperCase());
    setVal('grad-angle-'  + id, entry.angle ?? 135);
    setVal('grad-pos-'    + id, entry.gradPos || 'center');
    const angleVal = document.getElementById('grad-angle-val-' + id);
    if (angleVal) angleVal.textContent = (entry.angle ?? 135) + '°';
    if (entry.gradStyle === 'mesh' && Array.isArray(entry.meshPoints)) {
      layerStore.setProps(id, { meshPoints: entry.meshPoints.map(p => ({ ...p })) });
    }
  }
  if (entry.motion) layerStore.setProps(id, { motion: { ...entry.motion } });
  setLayerBgType(id, fill);
  if (fill === 'gradient' && entry.gradStyle) setGradientStyle(id, entry.gradStyle);
  _renderMeshPointsUI(id);
  _refreshMotionUI(id);
  // setLayerBgType/setGradientStyle already call applyLayerBgColour, which
  // would otherwise clear templateId as a "user edit" — stamp it back on.
  layerStore.setProps(id, { templateId: entry.id });
  scheduleAutosave();
  return true;
}

function _colourTemplateAdapter(id) {
  return {
    getCurrent() {
      const l = layerStore.get(id);
      return {
        templateId: l?.props.templateId || null,
        // A colour layer always has *some* fill (solid defaults to indigo), so
        // there is always something to save — unlike image, there's no "empty"
        // state to gate on.
        hasContent: true,
      };
    },
    getSaveData() {
      const l = layerStore.get(id);
      const p = l?.props || {};
      // Only carry the fields for the *current* fill type — layer props keep
      // stale solid/gradient values around from whichever type isn't active
      // (state.js's default props seed both), and thumbnailFor()/applyChosen()
      // both treat a present gradFrom as "this is a gradient" regardless of
      // `fill`, so a stale gradFrom on a solid layer would mis-render the tile.
      const entry = p.fill === 'gradient'
        ? { fill: 'gradient', gradStyle: p.gradStyle, angle: p.angle, gradPos: p.gradPos, gradFrom: p.gradFrom, gradTo: p.gradTo,
            ...(p.gradStyle === 'mesh' && p.meshPoints ? { meshPoints: p.meshPoints } : {}),
            ...(p.motion ? { motion: p.motion } : {}) }
        : { fill: 'solid', solid: p.solid };
      return { entry };
    },
    applyChosen(entry) { return applyColourTemplateToLayer(id, entry); },
    onSaved(entry) {
      layerStore.setProps(id, { templateId: entry.id });
      scheduleAutosave();
      _refreshColourTemplatePicker(id);
    },
    onDeleted(deletedId) {
      const l = layerStore.get(id);
      if (l?.props.templateId === deletedId) layerStore.setProps(id, { templateId: null });
    },
    nameFor() {
      const l = layerStore.get(id);
      return l?.name || 'Untitled';
    },
  };
}

// Mount (or refresh) the colour-template picker for one colour layer id. Safe
// to call for any id — a no-op if that layer's panel has no mount div yet.
export function mountColourTemplatePicker(id) {
  _refreshColourTemplatePicker(id);
}

// The gradient "Style" toggle (Linear / Radial / Conic) plus the position
// selector shown only for Radial/Conic. Shared by _colourOptsHtml (new colour
// layers get this markup verbatim) and by _enhanceStaticBackgroundPanel below
// (which splices the same markup into the built-in background panel's static
// HTML at init, since that panel's markup lives in index.html).
function _gradientTypeRowHtml(id) {
  return `
      <div class="colour-type-toggle" style="margin-bottom:12px">
        <button class="colour-type-btn active" id="grad-linear-${id}" onclick="setGradientStyle('${id}','linear')">Linear</button>
        <button class="colour-type-btn" id="grad-radial-${id}" onclick="setGradientStyle('${id}','radial')">Radial</button>
        <button class="colour-type-btn" id="grad-conic-${id}" onclick="setGradientStyle('${id}','conic')">Conic</button>
        <button class="colour-type-btn" id="grad-mesh-${id}" onclick="setGradientStyle('${id}','mesh')">Mesh</button>
      </div>`;
}

function _gradientPosRowHtml(id) {
  return `
      <div id="grad-pos-row-${id}" style="display:none">
        <div class="section-label">Centre</div>
        <select class="colour-pos-select" id="grad-pos-${id}" onchange="setGradientPos('${id}', this.value)">
          <option value="center">Centre</option>
          <option value="top-left">Top left</option>
          <option value="top-right">Top right</option>
          <option value="bottom-left">Bottom left</option>
          <option value="bottom-right">Bottom right</option>
        </select>
      </div>`;
}

export function _colourOptsHtml(id, defaultColor) {
  const c  = defaultColor || '#3730a3';
  const c2 = '#3b82f6';
  const cU  = c.toUpperCase();
  const c2U = c2.toUpperCase();
  return `
    <!-- Choose from template dropdown (js/template-picker.js). -->
    <div class="template-picker-mount" id="tmplpicker-${id}"></div>
    <div class="opacity-row" id="opacity-row-${id}">
      <div class="field-row"><label for="opacity-${id}">Opacity</label><span id="opacity-val-${id}" class="opacity-val">100%</span></div>
      <input type="range" id="opacity-${id}" min="0" max="100" value="100" oninput="applyLayerBgColour('${id}')"
             style="width:100%; accent-color: rgba(14,165,233,0.9); margin: 4px 0 12px;">
    </div>
    <div class="section-label">Fill Type</div>
    <div class="colour-type-toggle">
      <button class="colour-type-btn active" id="type-solid-${id}" onclick="setLayerBgType('${id}','solid')">Solid</button>
      <button class="colour-type-btn" id="type-gradient-${id}" onclick="setLayerBgType('${id}','gradient')">Gradient</button>
    </div>
    <div id="solid-controls-${id}">
      <div class="colour-row-header">
        <span>Colour</span>
        <div class="colour-row-right">
          <div class="colour-mini-swatch">
            <div class="colour-pick-preview" id="solid-preview-${id}" style="background:${c}"></div>
            <input type="color" id="solid-color-${id}" value="${c}" oninput="applyLayerBgColour('${id}');syncHexFromColor('solid-color-${id}','solid-hex-${id}')">
          </div>
          <input type="text" class="colour-hex-input" id="solid-hex-${id}" value="${cU}" oninput="onHexInput('solid-color-${id}',this,'${id}')">
        </div>
      </div>
      <button type="button" class="auto-gradient-btn" onclick="autoGradientFromColour('${id}')">Auto-gradient from this colour</button>
    </div>
    <div id="gradient-controls-${id}" style="display:none">
      <div class="section-label" style="border-top:none;padding-top:4px">Style</div>
      ${_gradientTypeRowHtml(id)}
      <div id="grad-fromto-${id}">
        <div class="colour-row-header" style="border-top:none;padding-top:0">
          <span>From</span>
          <div class="colour-row-right">
            <div class="colour-mini-swatch">
              <div class="colour-pick-preview" id="grad-preview1-${id}" style="background:${c}"></div>
              <input type="color" id="grad-color1-${id}" value="${c}" oninput="applyLayerBgColour('${id}');syncHexFromColor('grad-color1-${id}','grad-hex1-${id}')">
            </div>
            <input type="text" class="colour-hex-input" id="grad-hex1-${id}" value="${cU}" oninput="onHexInput('grad-color1-${id}',this,'${id}')">
          </div>
        </div>
        <div class="colour-row-header">
          <span>To</span>
          <div class="colour-row-right">
            <div class="colour-mini-swatch">
              <div class="colour-pick-preview" id="grad-preview2-${id}" style="background:${c2}"></div>
              <input type="color" id="grad-color2-${id}" value="${c2}" oninput="applyLayerBgColour('${id}');syncHexFromColor('grad-color2-${id}','grad-hex2-${id}')">
            </div>
            <input type="text" class="colour-hex-input" id="grad-hex2-${id}" value="${c2U}" oninput="onHexInput('grad-color2-${id}',this,'${id}')">
          </div>
        </div>
        <button type="button" class="auto-gradient-btn auto-gradient-btn-shuffle" onclick="shuffleAutoGradient('${id}')">Shuffle auto-gradient</button>
      </div>
      <div id="grad-angle-row-${id}">
        <div class="section-label" id="grad-angle-label-${id}">Angle</div>
        <div class="colour-angle-row">
          <input type="range" id="grad-angle-${id}" min="0" max="360" value="135" oninput="applyLayerBgColour('${id}');document.getElementById('grad-angle-val-${id}').textContent=this.value+'°'">
          <span id="grad-angle-val-${id}" class="colour-angle-val">135°</span>
        </div>
      </div>
      ${_gradientPosRowHtml(id)}
      ${_meshPointsRowHtml(id)}
      ${_motionRowHtml(id)}
    </div>`;
}

// The built-in "background" layer's options panel is static markup in
// index.html (not built from _colourOptsHtml like every other colour layer),
// so it predates the Radial-position and Conic gradient type added here. Bring
// it up to the same feature set from JS, rather than hand-editing index.html:
// swap its Linear/Radial toggle for the shared Linear/Radial/Conic row, and
// splice in the Centre position row after the angle control. Idempotent (the
// swapped-in nodes carry the same ids as before, so re-running is harmless).
function _enhanceStaticBackgroundPanel() {
  const id = 'background';
  if (document.getElementById('grad-conic-' + id)) return; // already enhanced
  const oldToggle = document.getElementById('grad-linear-' + id)?.parentElement;
  if (oldToggle) oldToggle.outerHTML = _gradientTypeRowHtml(id).trim();
  const angleRow = document.getElementById('grad-angle-row-' + id);
  if (angleRow) {
    angleRow.insertAdjacentHTML('afterend', _gradientPosRowHtml(id));
    // The static markup's angle label has no id (unlike _colourOptsHtml's
    // generated version) — give it one so setGradientStyle can retext it
    // to "Start angle" when Conic is selected.
    const staticAngleLabel = angleRow.querySelector('.section-label');
    if (staticAngleLabel && !staticAngleLabel.id) staticAngleLabel.id = 'grad-angle-label-' + id;
  }

  // Wrap the static From/To rows in a grad-fromto-<id> container (the static
  // index.html markup predates Mesh and has no such wrapper) so
  // setGradientStyle can hide the pair when Mesh is selected, matching the
  // generated layers built by _colourOptsHtml.
  const fromRow = document.getElementById('grad-color1-' + id)?.closest('.colour-row-header');
  const toRow   = document.getElementById('grad-color2-' + id)?.closest('.colour-row-header');
  if (fromRow && toRow) {
    const wrap = document.createElement('div');
    wrap.id = 'grad-fromto-' + id;
    fromRow.parentNode.insertBefore(wrap, fromRow);
    wrap.appendChild(fromRow);
    wrap.appendChild(toRow);
    const shuffleBtn = document.createElement('button');
    shuffleBtn.type = 'button';
    shuffleBtn.className = 'auto-gradient-btn auto-gradient-btn-shuffle';
    shuffleBtn.textContent = 'Shuffle auto-gradient';
    shuffleBtn.setAttribute('onclick', `shuffleAutoGradient('${id}')`);
    wrap.appendChild(shuffleBtn);
  }

  // Auto-gradient button under the solid colour row (colour intelligence).
  const solidControls = document.getElementById('solid-controls-' + id);
  if (solidControls) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'auto-gradient-btn';
    btn.textContent = 'Auto-gradient from this colour';
    btn.setAttribute('onclick', `autoGradientFromColour('${id}')`);
    solidControls.appendChild(btn);
  }

  // Mesh colour-points row + Motion row,
  // appended after the position row spliced in above.
  const gradControls = document.getElementById('gradient-controls-' + id);
  if (gradControls) gradControls.insertAdjacentHTML('beforeend', _meshPointsRowHtml(id) + _motionRowHtml(id));
}

// Apply initial background colour (runs on module load, after DOM is parsed).
export function initColourLayer() {
  _enhanceStaticBackgroundPanel();
  applyLayerBgColour('background');
}

// Exposed so persistence.js can force a fresh render of this layer's template
// picker after restore re-stamps props.templateId back onto the store (the
// content replay through applyLayerBgColour() already nulled it once as part
// of its normal "this is a user edit" behaviour). Mirrors the existing
// window.restoreTextLayer / window.rebuildTextLayerFromSaved pattern used for
// the same purpose in text-layer.js.
window.mountColourTemplatePicker = mountColourTemplatePicker;

// Same restore-hook pattern for the Mesh points row and the Motion controls —
// persistence.js's _restoreColour writes meshPoints/motion straight onto the
// store (no DOM inputs to replay through, unlike solid/gradFrom/gradTo), then
// calls these so the freshly-restored panel reflects it and Motion starts
// animating again if it was on when the project was saved.
window.renderMeshPointsUI = _renderMeshPointsUI;
window.refreshMotionUI = _refreshMotionUI;
window.syncColourMotion = _syncMotion;
// The Brand Manager's Colour tab applies a palette tint/shade
// step to the currently-selected layer through this same function — see the
// comment on applyColourTemplateToLayer above.
window.applyColourTemplateToLayer = applyColourTemplateToLayer;
