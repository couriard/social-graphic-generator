// Audio layer type: upload a track or pick one
// from a free background-music library, volume/mute/loop controls, a
// per-brand template dropdown + save, and mixing into video exports.
//
// NO VISUAL PRESENCE ON THE CANVAS — a badge-only row in the Layers list (like
// a soundtrack track). Consequences of that:
//
//   * The layer's <audio> element lives in a dedicated hidden host OUTSIDE
//     #graphic (see _audioHost() below), never inside it. #graphic is what
//     js/export.js (PNG/JPEG) and js/export-video.js (GIF/WebM/MP4) rasterise
//     frame-by-frame with the bundled modern-screenshot library, which has a
//     documented hang bug on <video> elements — <audio> is the same
//     HTMLMediaElement family, so rather than gamble it's harmless, it is kept
//     out of that tree entirely. js/export-video.js's audio-mix path (this
//     task) reads the layer's props (src/mediaId) directly, not the live
//     element, so this has no effect on export.
//   * It still fully participates in the ordinary layer machinery (select,
//     duplicate, delete, reorder, undo/redo, save/reload) via the same
//     LAYER_ELS/ALL_LAYERS/layerStore registries every other layer type uses —
//     js/history.js's generic delete/undo path re-parents the cached element
//     wherever it finds `graphic`, so a delete+undo cycle CAN leave the
//     element reparented into #graphic; it stays display:none there (see
//     css/audio-layer.css) so it still can't affect a PNG capture, only a
//     rare edge case for the moving-format plate capture — flagged in the
//     completion write-up rather than patched in js/history.js (shared, out
//     of scope here).
//
// TEMPLATES: routed through js/templates.js's shared
// per-type service — listTemplates('audio')/saveTemplate('audio', …)/
// deleteTemplate('audio', …) — exactly like Colour/Video/Image/Text, via the
// TYPE_CONFIG.audio entry that service now carries. This module still renders
// its OWN compact "Choose from template" dropdown + save button rather than
// mounting js/template-picker.js's generic one (audio has no thumbnail image
// to show, and no on-canvas presence to attach a header bookmark to — see
// below), reusing template-picker.css's existing `.tmpl-dd-*` classes for a
// visually identical look. brands/SCHEMA.md documents the resulting
// `library.audioTemplates` shape. (Previously called js/brand.js's generic
// manifest primitives directly, because this file predates templates.js
// having an 'audio' entry — a file-ownership constraint during that batch,
// not a schema decision; now consolidated.)

import { LAYER_ELS, ALL_LAYERS, state, layerStore, makeLayer } from './state.js';
import { createBlobURL, release, newMediaId, putMedia, getMedia } from './media-store.js';
import { openConfirm } from './confirm-modal.js';
import { scheduleAutosave, notePersistenceWarning } from './persistence.js';
import { renderEmptyState } from './empty-state.js';
import * as settings from './settings.js';
import { openSettings } from './settings-panel.js';
import { API } from './config/api.js';
import {
  initLayerItem, applyZIndexes, syncStoreOrder, selectLayer, startLayerRename,
} from './layers-panel.js';
import { listTemplates, saveTemplate, deleteTemplate } from './templates.js';

const _layerList = document.getElementById('layerList');

// ── Hidden host for every <audio> element (kept out of #graphic — see header) ─
let _host = null;
function _audioHost() {
  if (_host) return _host;
  _host = document.getElementById('audioLayerHost');
  if (!_host) {
    _host = document.createElement('div');
    _host.id = 'audioLayerHost';
    _host.className = 'audio-layer-host'; // display:none, css/audio-layer.css
    document.body.appendChild(_host);
  }
  return _host;
}

function _fmtTime(s) {
  s = Math.max(0, Math.round(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function _esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ── Icons ────────────────────────────────────────────────────────────────────
const _icon = {
  audio:   '<path d="M9 18V5l12-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zm12-2a3 3 0 11-6 0 3 3 0 016 0z"/>',
  play:    '<path d="M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.348a1.125 1.125 0 010 1.971l-11.54 6.347a1.125 1.125 0 01-1.667-.985V5.653z"/>',
  pause:   '<path d="M15.75 5.25v13.5m-7.5-13.5v13.5"/>',
  muted:   '<path d="M17.25 9.75L19.5 12m0 0l2.25 2.25M19.5 12l2.25-2.25M19.5 12l-2.25 2.25M3 9v6h4l5 5V4L7 9H3z"/>',
  unmuted: '<path d="M19.114 5.636a9 9 0 010 12.728M16.463 8.288a5.25 5.25 0 010 7.424M6.75 8.25l4.72-4.72a.75.75 0 011.28.53v15.88a.75.75 0 01-1.28.53l-4.72-4.72H4.51c-.88 0-1.59-.71-1.59-1.59v-4.32c0-.88.71-1.59 1.59-1.59h2.24z"/>',
  close:   '<path d="M6 18L18 6M6 6l12 12"/>',
  trash:   '<path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 002 2h8a2 2 0 002-2l1-12M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3"/>',
  chevron: '<path d="M1 1l4 4 4-4"/>',
};
function _svg(paths, cls, hidden) {
  return `<svg${cls ? ` class="${cls}"` : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"${hidden ? ' style="display:none"' : ''}>${paths}</svg>`;
}
// A play/pause icon pair, toggled by CSS-visible-icon convention shared with
// video-layer.js (one <svg> per state, the other display:none).
function _playPauseIcons(playing) {
  return _svg(_icon.play, 'icon-play', playing) + _svg(_icon.pause, 'icon-pause', !playing);
}

// ── Source tabs ──────────────────────────────────────────────────────────────
export function setAudioTab(id, tab) {
  ['upload', 'jamendo'].forEach(t => {
    document.getElementById(`aTab-${t}-${id}`)?.classList.toggle('active', t === tab);
    document.getElementById(`aPanel-${t}-${id}`)?.classList.toggle('active', t === tab);
  });
  _updateJamendoNotice(id);
}

// ── Upload ───────────────────────────────────────────────────────────────────
export function handleAudioUpload(id, input) {
  const file = input.files[0];
  if (!file) return;
  input.value = '';
  const mediaId = newMediaId();
  putMedia(mediaId, file).then(() => scheduleAutosave()).catch(() => notePersistenceWarning());
  setAudioSrc(id, createBlobURL(file), file.name, { mediaId });
}

// Set the layer's track. templateId omitted/null detaches from whatever
// template it came from (matches the image/video/colour "content change
// clears origin" rule); pass it explicitly when applying a saved template.
export function setAudioSrc(id, url, name, opts = {}) {
  const el = LAYER_ELS[id];
  if (!el) return;
  const prevSrc = layerStore.get(id)?.props.src || '';
  if (prevSrc && prevSrc !== url) release(prevSrc);
  el.src = url;
  el.load();
  const patch = {
    src: url, name: name || '',
    mediaId: opts.mediaId || null,
    provider: opts.provider || null,
    sourceName: opts.sourceName || null,
    author: opts.author || null,
    templateId: opts.templateId !== undefined ? opts.templateId : null,
  };
  layerStore.setProps(id, patch);
  _refreshOptsPanel(id);
  scheduleAutosave();
}

export function clearAudio(id) {
  const layer = layerStore.get(id);
  if (!layer || !layer.props.src) { _doClearAudio(id); return; }
  openConfirm({
    title: 'Remove the current track?', sub: 'The audio will be taken off this layer.', confirmLabel: 'Remove',
    onConfirm: () => _doClearAudio(id),
  });
}

function _doClearAudio(id) {
  const el = LAYER_ELS[id];
  const layer = layerStore.get(id);
  if (el) { try { el.pause(); } catch {} if (layer?.props.src) release(layer.props.src); el.removeAttribute('src'); el.load(); }
  layerStore.setProps(id, { src: '', name: '', mediaId: null, provider: null, sourceName: null, author: null, templateId: null });
  _refreshOptsPanel(id);
  scheduleAutosave();
}

// ── Preview playback (muted/paused by default, like video) ──────────────────
export function toggleAudioPlay(id) {
  const el = LAYER_ELS[id];
  if (!el || !el.src) return;
  if (el.paused) el.play().catch(() => window.toast?.("Track couldn't play — try re-selecting it", 'error'));
  else el.pause();
}
function _syncPlayBtn(id) {
  const el = LAYER_ELS[id];
  const btn = document.getElementById('audioPreviewBtn-' + id);
  if (!btn || !el) return;
  const playing = !el.paused;
  btn.querySelector('.icon-play')?.style.setProperty('display', playing ? 'none' : '');
  btn.querySelector('.icon-pause')?.style.setProperty('display', playing ? '' : 'none');
}

export function onAudioVolume(id, value) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const el = LAYER_ELS[id];
  if (el) el.volume = v / 100;
  layerStore.setProps(id, { volume: v });
  const lbl = document.getElementById('audioVolumeVal-' + id);
  if (lbl) lbl.textContent = v + '%';
  scheduleAutosave();
}

export function toggleAudioMute(id) {
  const el = LAYER_ELS[id];
  const layer = layerStore.get(id);
  const nowMuted = !(layer?.props.muted);
  if (el) el.muted = nowMuted;
  layerStore.setProps(id, { muted: nowMuted });
  _syncMuteBtn(id);
  scheduleAutosave();
}
function _syncMuteBtn(id) {
  const layer = layerStore.get(id);
  const btn = document.getElementById('audioMuteBtn-' + id);
  if (!btn) return;
  const muted = !!layer?.props.muted;
  btn.classList.toggle('active', muted);
  btn.title = muted ? 'Muted — click to unmute' : 'Mute';
  btn.querySelector('.icon-muted')?.style.setProperty('display', muted ? '' : 'none');
  btn.querySelector('.icon-unmuted')?.style.setProperty('display', muted ? 'none' : '');
}

export function toggleAudioLoop(id, checked) {
  const el = LAYER_ELS[id];
  if (el) el.loop = !!checked;
  layerStore.setProps(id, { loop: !!checked });
  scheduleAutosave();
}

// ── Jamendo free-music search ───────────────────────────────
// Verified: Jamendo's /v3.0/tracks endpoint sends
// `access-control-allow-origin: *`, so it's callable directly from the browser
// exactly like the Pexels/Pixabay video search, no proxy required.
function _updateJamendoNotice(id) {
  const notice = document.getElementById('jamendoKeyNotice-' + id);
  if (notice) notice.style.display = settings.hasKey('jamendo') ? 'none' : '';
}
export function openAudioProviderSettings() { openSettings('jamendo'); }

// One shared preview element for search results, separate from any layer's
// own track, so previewing a result never disturbs the layer's loaded audio.
let _previewEl = null;
let _previewBtn = null;
function _previewAudio() {
  if (_previewEl) return _previewEl;
  _previewEl = new Audio();
  _previewEl.addEventListener('ended', () => _setPreviewIcon(null));
  return _previewEl;
}
function _setPreviewIcon(btn) {
  if (_previewBtn && _previewBtn !== btn) {
    _previewBtn.querySelector('.icon-play')?.style.setProperty('display', '');
    _previewBtn.querySelector('.icon-pause')?.style.setProperty('display', 'none');
  }
  _previewBtn = btn;
  if (btn) {
    btn.querySelector('.icon-play')?.style.setProperty('display', 'none');
    btn.querySelector('.icon-pause')?.style.setProperty('display', '');
  }
}
function _togglePreview(btn, url) {
  const el = _previewAudio();
  if (_previewBtn === btn && !el.paused) { el.pause(); _setPreviewIcon(null); return; }
  if (el.src !== url) el.src = url;
  el.play().catch(() => window.toast?.("Couldn't preview that track", 'error'));
  _setPreviewIcon(btn);
}

export async function searchJamendo(id) {
  const key = settings.getKey('jamendo');
  const input = document.getElementById('jamendoSearch-' + id);
  const status = document.getElementById('jamendoStatus-' + id);
  const results = document.getElementById('jamendoResults-' + id);
  if (!key) { openAudioProviderSettings(); return; }
  const q = input?.value.trim();
  if (!q) { if (status) status.textContent = 'Enter a search term'; return; }
  if (status) { status.textContent = 'Searching…'; status.style.display = ''; }
  results?.querySelectorAll('.audio-result-row').forEach(el => el.remove());
  try {
    const url = `${API.jamendo.trackSearchUrl}?client_id=${encodeURIComponent(key)}&format=json&limit=${API.perPage}&search=${encodeURIComponent(q)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.headers?.status === 'failed') throw new Error(data.headers.error_message || 'request failed');
    if (status) status.textContent = '';
    _renderJamendoResults(id, results, data.results || []);
  } catch (err) {
    if (status) status.textContent = `Error: ${err.message}`;
  }
}

function _renderJamendoResults(id, container, tracks) {
  if (!container) return;
  if (!tracks.length) {
    const s = container.querySelector('.video-status');
    if (s) s.textContent = 'No results found';
    return;
  }
  const statusEl = container.querySelector('.video-status');
  if (statusEl) statusEl.style.display = 'none';
  tracks.forEach(t => {
    if (!t.audio) return;
    const row = document.createElement('div');
    row.className = 'audio-result-row';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'audio-result-play';
    playBtn.title = 'Preview';
    playBtn.innerHTML = _playPauseIcons(false);
    playBtn.onclick = () => _togglePreview(playBtn, t.audio);
    const meta = document.createElement('div');
    meta.className = 'audio-result-meta';
    meta.innerHTML = `<span class="audio-result-name">${_esc(t.name || 'Untitled')}</span>
      <span class="audio-result-sub">${_esc(t.artist_name || 'Unknown artist')} · ${_fmtTime(t.duration)}</span>`;
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'audio-result-pick';
    pickBtn.textContent = 'Use';
    pickBtn.onclick = () => {
      if (_previewBtn === playBtn) { _previewAudio().pause(); _setPreviewIcon(null); }
      setAudioSrc(id, t.audio, t.name || 'Untitled', { provider: 'jamendo', sourceName: t.name || null, author: t.artist_name || null });
      window.toast?.(`Added "${t.name || 'track'}"`, 'success');
    };
    row.append(playBtn, meta, pickBtn);
    container.appendChild(row);
  });
}

// ── Own compact "Choose from template" dropdown + save (SCHEMA.md §4.5) ─────
// See the module header: list/save/delete all go through js/templates.js's
// shared per-type service now (TYPE_CONFIG.audio) — only the dropdown's own
// markup/rendering stays bespoke to this file.
let _openAudioDD = null;

function _audioTemplates() { return listTemplates('audio'); }

function _closeAudioDD() {
  if (!_openAudioDD) return;
  _openAudioDD.querySelector('.tmpl-dd-menu')?.setAttribute('hidden', '');
  _openAudioDD.classList.remove('open');
  _openAudioDD = null;
}
document.addEventListener('click', () => _closeAudioDD());

function _renderAudioTemplateDD(id) {
  const mount = document.getElementById('audioTmplDD-' + id);
  if (!mount) return;
  const entries = _audioTemplates();
  const layer = layerStore.get(id);
  const currentId = layer?.props.templateId || null;
  mount.innerHTML = '';
  mount.classList.add('tmpl-dd-wrap');

  const dd = document.createElement('div');
  dd.className = 'tmpl-dd';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'tmpl-dd-trigger' + (entries.length ? '' : ' is-empty');
  trigger.innerHTML = `<span class="tmpl-dd-trigger-label">Choose from template</span>${_svg(_icon.chevron, 'tmpl-dd-chevron')}`;
  trigger.onclick = (e) => {
    e.stopPropagation();
    if (_openAudioDD === dd) { _closeAudioDD(); return; }
    _closeAudioDD();
    menu.removeAttribute('hidden');
    dd.classList.add('open');
    _openAudioDD = dd;
  };

  const menu = document.createElement('div');
  menu.className = 'tmpl-dd-menu';
  menu.hidden = true;
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'tmpl-dd-empty';
    empty.textContent = 'No saved templates yet.';
    menu.appendChild(empty);
  } else {
    entries.forEach(entry => {
      const item = document.createElement('div');
      item.className = 'tmpl-dd-item' + (entry.id === currentId ? ' active' : '');
      item.setAttribute('role', 'option');
      item.tabIndex = 0;
      const swatch = document.createElement('span');
      swatch.className = 'tmpl-dd-swatch';
      const ph = document.createElement('div');
      ph.className = 'tmpl-dd-thumb tmpl-dd-thumb-ph';
      ph.innerHTML = _svg(_icon.audio);
      swatch.appendChild(ph);
      const name = document.createElement('span');
      name.className = 'tmpl-dd-name';
      name.textContent = entry.name || 'Untitled';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'tmpl-dd-del';
      del.title = 'Delete template';
      del.innerHTML = _svg(_icon.trash);
      del.onclick = (e) => { e.stopPropagation(); _closeAudioDD(); _deleteAudioTemplate(id, entry); };
      item.append(swatch, name, del);
      const choose = () => { _closeAudioDD(); _applyAudioTemplate(id, entry); };
      item.onclick = choose;
      item.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } };
      menu.appendChild(item);
    });
  }
  dd.append(trigger, menu);
  mount.appendChild(dd);
  _refreshAudioSaveBtn(id);
}

function _applyAudioTemplate(id, entry) {
  const finish = (url) => {
    if (!url) { window.toast?.("That template's track couldn't be found.", 'error'); return; }
    setAudioSrc(id, url, entry.sourceName || entry.name || '', {
      provider: entry.provider || null, mediaId: entry.mediaId || null,
      sourceName: entry.sourceName || null, author: entry.author || null, templateId: entry.id,
    });
    window.toast?.(`Applied "${entry.name || 'template'}"`, 'success');
  };
  if (entry.mediaId) {
    getMedia(entry.mediaId).then(blob => finish(blob ? createBlobURL(blob) : null))
      .catch(() => window.toast?.("That template's track couldn't be found.", 'error'));
  } else if (entry.src) {
    finish(entry.src);
  } else {
    window.toast?.("That template's track couldn't be found.", 'error');
  }
}

async function _deleteAudioTemplate(id, entry) {
  openConfirm({
    title: `Delete "${entry.name || 'this template'}"?`,
    sub: "This can't be undone. Layers using it keep their current content.",
    confirmLabel: 'Delete',
    onConfirm: async () => {
      try {
        await deleteTemplate('audio', entry.id);
        // Detach every audio layer that referenced it (keeps their content).
        layerStore.all().forEach(l => {
          if (l.type === 'audio' && l.props.templateId === entry.id) layerStore.setProps(l.id, { templateId: null });
        });
        window.toast?.(`Deleted "${entry.name || 'template'}"`, 'success');
        document.querySelectorAll('[id^="audioTmplDD-"]').forEach(mount => {
          const lid = mount.id.slice('audioTmplDD-'.length);
          if (layerStore.get(lid)?.type === 'audio') _renderAudioTemplateDD(lid);
        });
      } catch (e) {
        console.error('[audio-layer] delete template failed', e);
        window.toast?.("Couldn't delete that template.", 'error');
      }
    },
  });
}

function _refreshAudioSaveBtn(id) {
  const btn = document.getElementById('audioTmplSaveBtn-' + id);
  if (!btn) return;
  const layer = layerStore.get(id);
  const saved = !!layer?.props.templateId;
  const hasContent = !!layer?.props.src;
  btn.textContent = saved ? 'Saved as template — click to remove' : 'Save as template';
  btn.classList.toggle('is-saved', saved);
  btn.disabled = !saved && !hasContent;
}

export async function toggleAudioTemplate(id) {
  const layer = layerStore.get(id);
  if (!layer) return;
  if (layer.props.templateId) {
    const entry = _audioTemplates().find(e => e.id === layer.props.templateId) || { id: layer.props.templateId, name: 'this template' };
    _deleteAudioTemplate(id, entry);
    return;
  }
  if (!layer.props.src) { window.toast?.('Nothing to save yet.', 'info'); return; }
  const name = await _promptName(layer.props.name || 'Untitled track');
  if (!name) return;
  try {
    const p = layer.props;
    // saveTemplate('audio', …) itself rejects a bare blob: src with no
    // mediaId (mirrors the 'video' rule) — the throw surfaces as the catch
    // below's toast, no separate rollback needed here any more.
    const entry = await saveTemplate('audio', {
      ...(p.mediaId ? { mediaId: p.mediaId } : {}),
      ...(p.src ? { src: p.src } : {}),
      ...(p.provider ? { provider: p.provider } : {}),
      ...(p.sourceName ? { sourceName: p.sourceName } : {}),
      ...(p.author ? { author: p.author } : {}),
    }, name);
    layerStore.setProps(id, { templateId: entry.id });
    scheduleAutosave();
    window.toast?.(`Saved "${entry.name}" as a template`, 'success');
    _renderAudioTemplateDD(id);
  } catch (e) {
    console.error('[audio-layer] save template failed', e);
    window.toast?.(e?.message?.includes('mediaId') ? "Couldn't save — upload the track first so it has stored bytes." : "Couldn't save that template.", 'error');
  }
}

// Minimal styled name prompt (mirrors template-picker.js's _promptName so the
// look matches, without importing from that module).
function _promptName(value) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay tmpl-prompt-overlay';
    overlay.innerHTML = `
      <div class="modal tmpl-prompt" role="dialog" aria-modal="true" aria-label="Save as template">
        <div class="modal-title">Save as template</div>
        <input type="text" class="tmpl-prompt-input" aria-label="Template name" />
        <div class="modal-btns">
          <button class="modal-btn cancel" type="button">Cancel</button>
          <button class="modal-btn primary tmpl-prompt-ok" type="button">Save</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.style.display = 'flex';
    const input = overlay.querySelector('.tmpl-prompt-input');
    input.value = value;
    const done = (val) => { overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve(val); };
    const submit = () => { const v = (input.value || '').trim(); done(v || null); };
    const onKey = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
    };
    overlay.querySelector('.tmpl-prompt-ok').onclick = submit;
    overlay.querySelector('.cancel').onclick = () => done(null);
    overlay.onclick = (e) => { if (e.target === overlay) done(null); };
    document.addEventListener('keydown', onKey, true);
    input.focus(); input.select();
  });
}

// ── Options panel markup ─────────────────────────────────────────────────────
function _optsHtml(id, p) {
  const hasTrack = !!p.src;
  return `
    <div class="audio-tmpl-row">
      <div class="audio-tmpl-dd" id="audioTmplDD-${id}"></div>
    </div>
    <button class="audio-tmpl-save-btn" id="audioTmplSaveBtn-${id}" onclick="toggleAudioTemplate('${id}')">Save as template</button>

    <div class="es-mount" id="es-audio-${id}" style="display:${hasTrack ? 'none' : ''}"></div>

    <div class="audio-current-info" id="audioCurrent-${id}" style="display:${hasTrack ? '' : 'none'}">
      <span class="audio-current-icon">${_svg(_icon.audio)}</span>
      <div class="audio-current-meta">
        <span class="audio-current-name">${_esc(p.name || 'Untitled track')}</span>
        <span class="audio-current-sub">${_esc(p.author || (p.provider === 'jamendo' ? 'Jamendo' : ''))}</span>
      </div>
      <button class="audio-preview-btn" id="audioPreviewBtn-${id}" title="Play/pause preview" onclick="toggleAudioPlay('${id}')">
        ${_playPauseIcons(false)}
      </button>
      <button class="audio-clear-btn" title="Remove audio" aria-label="Remove audio" onclick="clearAudio('${id}')">${_svg(_icon.trash)}</button>
    </div>

    <div class="audio-source-tabs" id="audioTabs-${id}" style="display:${hasTrack ? 'none' : ''}">
      <button class="audio-tab-btn active" id="aTab-upload-${id}" onclick="setAudioTab('${id}','upload')">Upload</button>
      <button class="audio-tab-btn" id="aTab-jamendo-${id}" onclick="setAudioTab('${id}','jamendo')">Jamendo</button>
    </div>

    <div class="audio-tab-panel active" id="aPanel-upload-${id}">
      <div class="audio-upload-zone" id="audioUploadZone-${id}" style="display:${hasTrack ? '' : 'none'}" onclick="document.getElementById('file-audio-${id}').click()">
        ${_svg('<path d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"/>')}
        <span class="vuz-title">Upload a different track</span>
        <span class="vuz-sub">MP3, WAV, OGG, M4A</span>
      </div>
      <input type="file" id="file-audio-${id}" accept="audio/*" style="display:none" onchange="handleAudioUpload('${id}', this)">
    </div>

    <div class="audio-tab-panel" id="aPanel-jamendo-${id}">
      <div class="settings-pointer-notice" id="jamendoKeyNotice-${id}" style="display:none">
        ${_svg('<path d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z"/>')}
        <span>Jamendo needs a free client ID — add it in Settings</span>
        <button onclick="openAudioProviderSettings()">Open Settings</button>
      </div>
      <div class="video-search-row">
        <input id="jamendoSearch-${id}" type="text" placeholder="Search background music…" onkeydown="if(event.key==='Enter')searchJamendo('${id}')">
        <button class="video-search-btn" onclick="searchJamendo('${id}')">Search</button>
      </div>
      <div class="audio-results" id="jamendoResults-${id}">
        <div class="video-status" id="jamendoStatus-${id}"></div>
      </div>
    </div>

    <div class="section-label">Playback</div>
    <div class="audio-controls-row">
      <button class="audio-mute-btn${p.muted ? ' active' : ''}" id="audioMuteBtn-${id}" title="${p.muted ? 'Muted — click to unmute' : 'Mute'}" onclick="toggleAudioMute('${id}')">
        ${_svg(_icon.muted, 'icon-muted', !p.muted)}${_svg(_icon.unmuted, 'icon-unmuted', !!p.muted)}
      </button>
      <input type="range" class="audio-volume" id="audioVolume-${id}" min="0" max="100" value="${p.volume}" oninput="onAudioVolume('${id}', this.value)">
      <span class="audio-volume-val" id="audioVolumeVal-${id}">${p.volume}%</span>
    </div>
    <label class="audio-loop-toggle">
      <input type="checkbox" ${p.loop ? 'checked' : ''} onchange="toggleAudioLoop('${id}', this.checked)"> Loop
    </label>
    <div class="audio-note">Muted and paused by default — turn on sound here to preview, and it will be mixed into video exports.</div>`;
}

function _syncEmptyState(id) {
  const layer = layerStore.get(id);
  const hasTrack = !!layer?.props.src;
  const esMount = document.getElementById('es-audio-' + id);
  const current = document.getElementById('audioCurrent-' + id);
  const tabs = document.getElementById('audioTabs-' + id);
  const uploadZone = document.getElementById('audioUploadZone-' + id);
  if (current) current.style.display = hasTrack ? '' : 'none';
  if (tabs) tabs.style.display = hasTrack ? 'none' : '';
  if (uploadZone) uploadZone.style.display = hasTrack ? '' : 'none';
  if (!esMount) return;
  if (hasTrack) { esMount.style.display = 'none'; esMount.textContent = ''; }
  else {
    esMount.style.display = '';
    renderEmptyState(esMount, {
      icon: 'sparkles', title: 'No audio yet', tone: 'video',
      sub: 'Upload a track or search free background music.',
      actionLabel: 'Add audio',
      onAction: () => document.getElementById('file-audio-' + id)?.click(),
    });
  }
}

function _refreshOptsPanel(id) {
  const opts = document.getElementById('opts-' + id);
  const layer = layerStore.get(id);
  if (!opts || !layer) return;
  opts.innerHTML = _optsHtml(id, layer.props);
  _renderAudioTemplateDD(id);
  _syncEmptyState(id);
  _updateJamendoNotice(id);
  _syncPlayBtn(id);
}

// ── Create + insert an audio layer ──────────────────────────────────────────
export function addAudioLayer(opts = {}) {
  state._layerCounter++;
  const id = `newlayer${state._layerCounter}`;
  const name = opts.name || `Audio ${state._layerCounter}`;

  const storeLayer = makeLayer(id, 'audio', name);
  if (opts.props) Object.assign(storeLayer.props, opts.props);
  layerStore.add(storeLayer, /* atTop */ true);

  const el = document.createElement('audio');
  el.id = 'layer-' + id;
  el.className = 'audio-layer-el';
  el.muted = storeLayer.props.muted;
  el.loop = storeLayer.props.loop;
  el.volume = (storeLayer.props.volume ?? 100) / 100;
  if (storeLayer.props.src) el.src = storeLayer.props.src;
  el.addEventListener('play',  () => _syncPlayBtn(id));
  el.addEventListener('pause', () => _syncPlayBtn(id));
  el.addEventListener('ended', () => _syncPlayBtn(id));
  _audioHost().appendChild(el);
  LAYER_ELS[id] = el;
  ALL_LAYERS.push(id);

  const optsDiv = document.createElement('div');
  optsDiv.id = 'opts-' + id;
  optsDiv.style.display = 'none';
  optsDiv.innerHTML = _optsHtml(id, storeLayer.props);
  document.getElementById('optsBody').appendChild(optsDiv);
  _renderAudioTemplateDD(id);
  _syncEmptyState(id);
  _updateJamendoNotice(id);

  const li = _makeListItem(id, name);
  _layerList.insertBefore(li, _layerList.firstChild);
  initLayerItem(li);
  applyZIndexes();
  syncStoreOrder();

  window.updateCanvasEmptyState?.();
  selectLayer(li);
  if (opts.rename !== false && !opts.name) startLayerRename(li);
  return id;
}

function _makeListItem(id, name) {
  const dupSvg = _svg('<path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/>');
  const eyeOn  = `<svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>`;
  const eyeOff = `<svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="display:none"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/></svg>`;
  const delSvg = _svg('<path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/>');

  const li = document.createElement('li');
  li.className = 'layer-item';
  li.dataset.layer = id;
  li.innerHTML = `
    <span class="layer-icon icon-audio">${_svg(_icon.audio)}</span>
    <div class="layer-info">
      <span class="layer-name">${_esc(name)}</span>
      <span class="layer-badge badge-audio">Audio</span>
    </div>
    <div class="layer-actions">
      <button class="layer-del" title="Delete layer" onclick="openLayerDeleteModal(event,'${id}')">${delSvg}</button>
      <button class="layer-dup" title="Duplicate layer" onclick="duplicateLayer(event)">${dupSvg}</button>
      <button class="layer-vis" title="Toggle visibility" onclick="toggleVis(event,'${id}')">${eyeOn}${eyeOff}</button>
    </div>`;
  return li;
}

// ── Duplicate ────────────────────────────────────────────────────────────────
export function duplicateAudioLayer(sourceId) {
  const src = layerStore.get(sourceId);
  if (!src || src.type !== 'audio') return;
  // A duplicate keeps its own mediaId reference (uploaded bytes are shared,
  // read-only) but starts detached from any template origin — matches every
  // other layer type's duplicate behaviour.
  const newId = addAudioLayer({ name: `${src.name} copy`, props: { ...src.props, templateId: null } });
  if (src.opacity != null && src.opacity !== 100) layerStore.setOpacity(newId, src.opacity);
}

// ── Restore (persistence.js) ─────────────────────────────────────────────────
export function restoreAudioLayer(id, p) {
  const layer = layerStore.get(id);
  const el = LAYER_ELS[id];
  if (!layer || !el) return;
  Object.assign(layer.props, p || {});
  if (layer.props.src) el.src = layer.props.src;
  el.muted = !!layer.props.muted;
  el.loop = !!layer.props.loop;
  el.volume = (layer.props.volume ?? 100) / 100;
  _refreshOptsPanel(id);
}

export function rebuildAudioLayerFromSaved(saved) {
  if (!saved || saved.type !== 'audio' || layerStore.has(saved.id)) return false;
  const layer = makeLayer(saved.id, 'audio', saved.name || 'Audio',
    { visible: saved.visible !== false, opacity: saved.opacity ?? 100, props: { ...(saved.props || {}) } });
  layerStore.add(layer, /* atTop */ false);

  const el = document.createElement('audio');
  el.id = 'layer-' + saved.id;
  el.className = 'audio-layer-el';
  el.muted = layer.props.muted;
  el.loop = layer.props.loop;
  el.volume = (layer.props.volume ?? 100) / 100;
  el.addEventListener('play',  () => _syncPlayBtn(saved.id));
  el.addEventListener('pause', () => _syncPlayBtn(saved.id));
  el.addEventListener('ended', () => _syncPlayBtn(saved.id));
  _audioHost().appendChild(el);
  LAYER_ELS[saved.id] = el;
  if (!ALL_LAYERS.includes(saved.id)) ALL_LAYERS.push(saved.id);

  const optsDiv = document.createElement('div');
  optsDiv.id = 'opts-' + saved.id;
  optsDiv.style.display = 'none';
  optsDiv.innerHTML = _optsHtml(saved.id, layer.props);
  document.getElementById('optsBody').appendChild(optsDiv);
  _renderAudioTemplateDD(saved.id);

  const li = _makeListItem(saved.id, saved.name || 'Audio');
  if (saved.visible === false) {
    const visBtn = li.querySelector('.layer-vis');
    visBtn?.classList.add('hidden');
    const on = visBtn?.querySelector('.eye-on'), off = visBtn?.querySelector('.eye-off');
    if (on) on.style.display = 'none';
    if (off) off.style.display = '';
  }
  _layerList.appendChild(li);
  initLayerItem(li);
  return true;
}

// ── Setup on load ────────────────────────────────────────────────────────────
export function initAudioLayer() {
  settings.onChange(service => {
    if (service === 'jamendo') {
      document.querySelectorAll('[id^="jamendoKeyNotice-"]').forEach(n => {
        n.style.display = settings.hasKey('jamendo') ? 'none' : '';
      });
    }
  });
  Object.assign(window, {
    addAudioLayer, duplicateAudioLayer, restoreAudioLayer, rebuildAudioLayerFromSaved,
    setAudioTab, handleAudioUpload, setAudioSrc, clearAudio, toggleAudioPlay,
    onAudioVolume, toggleAudioMute, toggleAudioLoop,
    searchJamendo, openAudioProviderSettings, toggleAudioTemplate,
  });
}
