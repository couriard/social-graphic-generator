// Settings module — the single owner of every persisted preference (API keys,
// AI source mode, prompt history). No other module should touch localStorage
// directly for these values; call the functions here instead.
//
// Storage key names live in js/config/storage-keys.js and are unchanged from
// the pre-Settings scattered-inline-input era, so anything a user already
// saved (Claude/Pexels/Pixabay keys, prompt history, AI source mode) is still
// picked up after this module took over.
//
// API surface:
//   getKey(service) / setKey(service, value) / clearKey(service) / hasKey(service)
//   getSourceMode() / setSourceMode(mode)
//   getPromptHistory() / pushPromptHistory(prompt)
//   onChange(listener) — subscribe to any settings mutation (used by the
//     Settings panel and by layer panels to react live, e.g. when a key is
//     cleared elsewhere).

import { STORAGE_KEYS } from './config/storage-keys.js';

// service name -> storage key. 'claude' kept as the canonical name; 'anthropic'
// accepted as an alias since the Settings panel copy calls it "Claude (Anthropic)".
const KEY_STORE = {
  claude:  STORAGE_KEYS.claudeApiKey,
  pexels:  STORAGE_KEYS.pexelsKey,
  pixabay: STORAGE_KEYS.pixabayKey,
  jamendo: STORAGE_KEYS.jamendoClientId,
};

function _resolve(service) {
  const key = KEY_STORE[service];
  if (!key) throw new Error(`settings: unknown service "${service}"`);
  return key;
}

const _listeners = new Set();

function _notify(service) {
  _listeners.forEach(fn => { try { fn(service); } catch (e) { console.error('[settings] listener', e); } });
}

/** Subscribe to any key/pref change. Returns an unsubscribe function. */
export function onChange(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

// ── API keys ──

export function getKey(service) {
  return localStorage.getItem(_resolve(service)) || '';
}

export function hasKey(service) {
  return !!getKey(service);
}

export function setKey(service, value) {
  const store = _resolve(service);
  const v = (value || '').trim();
  if (v) localStorage.setItem(store, v);
  else localStorage.removeItem(store);
  _notify(service);
}

export function clearKey(service) {
  localStorage.removeItem(_resolve(service));
  _notify(service);
}

// ── AI generation source mode: 'local' | 'api' ──

export function getSourceMode() {
  return localStorage.getItem(STORAGE_KEYS.htmlSource) || 'local';
}

export function setSourceMode(mode) {
  localStorage.setItem(STORAGE_KEYS.htmlSource, mode);
  _notify('sourceMode');
}

// ── AI prompt history ──

export function getPromptHistory() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.htmlPromptHistory) || '[]'); }
  catch { return []; }
}

export function pushPromptHistory(prompt) {
  const h = [prompt, ...getPromptHistory().filter(p => p !== prompt)].slice(0, 6);
  localStorage.setItem(STORAGE_KEYS.htmlPromptHistory, JSON.stringify(h));
  _notify('promptHistory');
}
