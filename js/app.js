// Entry module. Imports every feature module, wires the inline HTML handler
// attributes to `window` in one documented place, then runs each module's
// self-executing setup.
//
// Why the window assignments below: the markup (and several JS-generated
// template strings) use inline `onclick="fn()"` / `oninput="fn()"` attributes.
// Those run in the global scope, so every referenced function must be a
// property of `window`. Rather than scatter `window.fn = fn` through the
// modules, they are collected here. (Future work: replace inline attributes
// with addEventListener wiring and drop these globals.)

import { applyCanvasCSSVars } from './config/canvas.js';
import { renderDefaultCardData } from './config/render-defaults.js';

import { LAYER_ELS, LAYER_STORE, layerStore, hydrateStoreFromDOM } from './state.js';

import {
  zoomIn, zoomOut, zoom100, zoomFit, togglePanels, initCanvasZoom,
} from './canvas-zoom.js';

import {
  setLayerBgType, setGradientStyle, setGradientPos, syncHexFromColor, onHexInput,
  applyLayerBgColour, initColourLayer,
  setMeshPointColour, addMeshPoint, removeMeshPoint, randomiseMesh,
  toggleMotion, setMotionStyle, setMotionSpeed,
  autoGradientFromColour, shuffleAutoGradient,
} from './colour-layer.js';

import {
  setOverlay, setToken, setField, addImage, addImageFromHeader,
  handleImageFile, setStaticOption, openDeleteModal,
  setLayerOpacity, initStaticImageLayers,
  _appendOptionItem, syncPickerVisibility,
} from './static-image-layer.js';

import {
  selectLayer, duplicateLayer, toggleVis, toggleLayerMenu, addLayer,
  setLayerHTML, initLayersPanel, updateCanvasEmptyState,
} from './layers-panel.js';

import { initAddLayerMenu } from './add-layer-menu.js';
import { initTextLayer } from './text-layer.js';
import { initEffectLayer } from './effect-layer.js';
import { initStickerLayer } from './sticker-layer.js';
import { initAudioLayer } from './audio-layer.js';
import { initNewProject, openNewProject, closeNewProject } from './new-project.js';

import { openLayerDeleteModal } from './modals.js';
import { openConfirm, cancelConfirm, acceptConfirm } from './confirm-modal.js';

import { exportPNG } from './export.js';
import { initExportMenu } from './export-menu.js';

import {
  setVideoTab, handleVideoUpload, clearVideo, _updateVideoControls,
  toggleVideoPlay, toggleVideoMute, searchPexels,
  searchPixabay, initVideoLayer, openVideoProviderSettings,
  setVideoSrc, showVideoReuploadPlaceholder, restoreVideoPlaylist,
} from './video-layer.js';

import {
  initPersistence, saveProjectFile, openProjectFile, handleProjectFile,
  startFreshProject, dismissRestoreNotice, onCommit,
} from './persistence.js';

import { openProjectLibrary, closeProjectLibrary } from './project-library.js';

import {
  initHistory, captureHistory, undo, redo,
} from './history.js';

import { initKeyboard } from './keyboard.js';

import {
  togglePlatMenu, toggleTypeMenu, selectPlatform, selectPostType,
  initPlatformSelector, syncPlatformSelector,
} from './platform-selector.js';

import {
  checkLocalProxy, useHistoryPrompt,
  generateHTMLLayer, cancelHTMLGeneration, clearHTMLLayer, startFreshHTMLPrompt,
  initAiHtmlLayer, openClaudeSettings,
} from './ai-html-layer.js';

import { startTitleEdit } from './title-editor.js';

import {
  openSettings, closeSettings, onSettingsOverlayClick,
  saveSettingsKey, clearSettingsKey, toggleSettingsKeyVisibility,
  setSettingsSourceMode, initSettingsPanel,
} from './settings-panel.js';

// ── Expose everything the inline HTML attributes reference ──
Object.assign(window, {
  // registry needed by the generated video-upload inline handler
  LAYER_ELS,
  // layer store — exposed for save/load work and manual inspection
  // (e.g. `JSON.stringify(LAYER_STORE)` in the console).
  LAYER_STORE, layerStore,
  // canvas / zoom
  zoomIn, zoomOut, zoom100, zoomFit, togglePanels,
  // colour layer
  setLayerBgType, setGradientStyle, setGradientPos, syncHexFromColor, onHexInput, applyLayerBgColour,
  // colour layer — mesh gradients
  setMeshPointColour, addMeshPoint, removeMeshPoint, randomiseMesh,
  // colour layer — living gradient motion
  toggleMotion, setMotionStyle, setMotionSpeed,
  // colour layer — colour intelligence auto-gradient
  autoGradientFromColour, shuffleAutoGradient,
  // static image layers + option delete + cards fields
  setOverlay, setToken, setField, addImage, addImageFromHeader, handleImageFile,
  setStaticOption, openDeleteModal, setLayerOpacity,
  // static helpers used by restore
  _appendOptionItem, syncPickerVisibility,
  // layers panel
  selectLayer, duplicateLayer, toggleVis, toggleLayerMenu, addLayer, setLayerHTML,
  updateCanvasEmptyState,
  // modals — layer delete entry + the generic confirm modal
  openLayerDeleteModal, openConfirm, cancelConfirm, acceptConfirm,
  // export
  exportPNG,
  // video layer
  setVideoTab, handleVideoUpload, clearVideo, _updateVideoControls,
  toggleVideoPlay, toggleVideoMute, searchPexels, searchPixabay,
  openVideoProviderSettings,
  setVideoSrc, showVideoReuploadPlaceholder, restoreVideoPlaylist,
  // persistence — save/open/restore
  saveProjectFile, openProjectFile, handleProjectFile,
  startFreshProject, dismissRestoreNotice,
  // saved-projects library (top-bar Open button)
  openProjectLibrary, closeProjectLibrary,
  // new-project picker (blank canvas / template)
  openNewProject, closeNewProject,
  // undo / redo (also driven by Cmd+Z; exposed for any top-bar buttons)
  undo, redo,
  // platform selector
  togglePlatMenu, toggleTypeMenu, selectPlatform, selectPostType, syncPlatformSelector,
  // AI html layer
  checkLocalProxy, useHistoryPrompt,
  generateHTMLLayer, cancelHTMLGeneration, clearHTMLLayer, startFreshHTMLPrompt,
  openClaudeSettings,
  // title editor
  startTitleEdit,
  // settings panel
  openSettings, closeSettings, onSettingsOverlayClick,
  saveSettingsKey, clearSettingsKey, toggleSettingsKeyVisibility,
  setSettingsSourceMode,
});

// ── Run each module's self-executing setup (order mirrors the original) ──
applyCanvasCSSVars();      // push CANVAS config onto :root before first layout
hydrateStoreFromDOM();     // build the layer store from the seeded layer list (source of truth)
renderDefaultCardData();   // seed canvas cards + options-panel editors from config/defaults.js (+ store card props)
initCanvasZoom();          // pan handlers + resize/fonts.ready → scaleCanvas
initLayersPanel();         // drag, z-indexes, panel resize, add-menu outside-click
initAddLayerMenu();        // register the brand-aware add-layer menu renderer
initTextLayer();           // register the text-layer type (window handlers + hooks)
initEffectLayer();         // register the particle-overlay effect-layer type (window handlers + hooks)
initStickerLayer();        // register the Lottie sticker-layer type (window handlers + hooks)
initAudioLayer();          // register the audio-layer type (window handlers + hooks)
initNewProject();          // register the New project picker (blank / template)
initStaticImageLayers();   // seed default header/footer pickers
initColourLayer();         // apply initial background colour
initPlatformSelector();    // build top bar + outside-click close
initVideoLayer();          // load stored video API keys
initAiHtmlLayer();         // seed iframe, source UI, key/prompt listeners
initSettingsPanel();       // settings panel is populated lazily on open
initExportMenu();          // turn the Export button into the format dropdown
// title-editor sets up its ruler on import; no explicit init needed.
initKeyboard();            // one central keydown handler (shortcuts + undo/redo, text-entry guarded)

// Undo/redo history is fed by the same debounced signal as autosave: register
// the commit hook, then seed the history baseline only AFTER autosave restore
// finishes — so the restored session is the starting point, not an undoable edit.
onCommit(captureHistory);
initPersistence().finally(() => initHistory());  // restore autosave (if any), then baseline history
