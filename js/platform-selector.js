// Platform / post-type selector (top bar).
import { PLATFORMS, PLATFORM_ICONS } from './config/platforms.js';
import { CANVAS, setCanvasSize } from './config/canvas.js';
import { zoomFit } from './canvas-zoom.js';
import { openConfirm } from './confirm-modal.js';

let _activePlatId = 'youtube';
let _activeTypeIdx = 0;

// Resize the canvas to a selected type, then re-fit. `commit` records the
// selection and updates the top-bar labels. Same-ratio switches apply straight
// away; a switch that changes the aspect ratio (which can leave layers designed
// for the old ratio looking wrong) asks for confirmation first.
function _applyType(plat, idx) {
  const type = plat.types[idx];
  const sameRatio = Math.abs((CANVAS.width / CANVAS.height) - (type.w / type.h)) < 0.01;

  const commit = () => {
    _activePlatId  = plat.id;
    _activeTypeIdx = idx;
    setCanvasSize(type.w, type.h, {
      platformId:   plat.id,
      platformName: plat.name,
      typeName:     type.name,
    });
    zoomFit();          // re-run auto-scale/fit at the new size
    _updateTopBar();
  };

  if (sameRatio) {
    commit();
  } else {
    openConfirm({
      title:        `Switch to ${type.w} × ${type.h}?`,
      sub:          'Layers were arranged for a different shape and may need adjusting.',
      confirmLabel: 'Switch size',
      onConfirm:    commit,
    });
  }
}

function _buildPlatMenu() {
  const menu = document.getElementById('platMenu');
  menu.innerHTML = PLATFORMS.map(p => `
    <div class="plat-option${p.id === _activePlatId ? ' active' : ''}" onclick="selectPlatform('${p.id}')">
      ${PLATFORM_ICONS[p.id]}
      ${p.name}
    </div>
  `).join('');
}

function _buildTypeMenu() {
  const plat = PLATFORMS.find(p => p.id === _activePlatId);
  const menu = document.getElementById('typeMenu');
  menu.innerHTML = plat.types.map((t, i) => `
    <div class="type-option${i === _activeTypeIdx ? ' active' : ''}" onclick="selectPostType(${i})">
      <span>${t.name}</span>
      <span class="type-option-dims">${t.w} × ${t.h}</span>
    </div>
  `).join('');
}

function _updateTopBar() {
  const plat = PLATFORMS.find(p => p.id === _activePlatId);
  const type = plat.types[_activeTypeIdx];
  document.getElementById('platBtnIcon').innerHTML = PLATFORM_ICONS[_activePlatId];
  document.getElementById('platBtnName').textContent = plat.name;
  document.getElementById('typeBtnName').textContent = type.name;
  document.getElementById('typeBtnDims').textContent = `${type.w} × ${type.h}`;
}

export function togglePlatMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById('platMenu');
  const typeMenu = document.getElementById('typeMenu');
  typeMenu.style.display = 'none';
  if (menu.style.display === 'none') {
    _buildPlatMenu();
    menu.style.display = '';
  } else {
    menu.style.display = 'none';
  }
}

export function toggleTypeMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById('typeMenu');
  const platMenu = document.getElementById('platMenu');
  platMenu.style.display = 'none';
  if (menu.style.display === 'none') {
    _buildTypeMenu();
    menu.style.display = '';
  } else {
    menu.style.display = 'none';
  }
}

export function selectPlatform(id) {
  document.getElementById('platMenu').style.display = 'none';
  const plat = PLATFORMS.find(p => p.id === id);
  if (!plat) return;
  // Switching platform resets to its first format.
  _applyType(plat, 0);
}

export function selectPostType(idx) {
  document.getElementById('typeMenu').style.display = 'none';
  const plat = PLATFORMS.find(p => p.id === _activePlatId);
  if (!plat || !plat.types[idx]) return;
  _applyType(plat, idx);
}

// Sync the selector's internal active platform/type and the top-bar labels to a
// restored canvas size (called by persistence after setCanvasSize). Does not
// resize — the caller already did that — it only keeps this module's state and
// the top bar consistent so the next menu open shows the right selection.
export function syncPlatformSelector(platformId, width, height) {
  const plat = PLATFORMS.find(p => p.id === platformId);
  if (plat) {
    const idx = plat.types.findIndex(t => t.w === width && t.h === height);
    _activePlatId  = plat.id;
    _activeTypeIdx = idx > -1 ? idx : 0;
    _updateTopBar();
  }
}

// Self-executing setup on load.
export function initPlatformSelector() {
  // Close menus on outside click
  document.addEventListener('click', () => {
    document.getElementById('platMenu').style.display = 'none';
    document.getElementById('typeMenu').style.display = 'none';
  });
  _updateTopBar();
}
