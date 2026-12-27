// Central Settings panel — the one place every API key and AI-generation
// preference is set, viewed and cleared. Opened from the gear icon in the top
// bar; also opened directly (scrolled to a row) from the "add it in Settings"
// notices in the Video and AI HTML layer panels.
//
// Markup lives in index.html (#settingsModal). This module only wires
// behaviour: populate on open, save/clear per row, show/hide password text,
// proxy status, Escape / click-outside to close.

import * as settings from './settings.js';
import { checkLocalProxy, getProxyToken, setProxyToken } from './ai-html-layer.js';

const SERVICES = [
  { id: 'claude',  label: 'Claude (Anthropic)' },
  { id: 'pexels',  label: 'Pexels' },
  { id: 'pixabay', label: 'Pixabay' },
  { id: 'jamendo', label: 'Jamendo' },
];

function _els() {
  return {
    overlay: document.getElementById('settingsModal'),
    panel:   document.getElementById('settingsPanel'),
  };
}

// Reflect the current stored value's status + placeholder for one row.
function _refreshRow(service) {
  const input  = document.getElementById(`settingsKey-${service}`);
  const status = document.getElementById(`settingsStatus-${service}`);
  const clearBtn = document.getElementById(`settingsClear-${service}`);
  if (!input) return;
  const hasKey = settings.hasKey(service);
  // Never echo the real key back into the input; just show a placeholder
  // that communicates "already set" so it can be verified was pasted right
  // only at the moment of typing/pasting, not on every reopen.
  if (document.activeElement !== input) input.value = '';
  input.placeholder = hasKey ? '•••••••••••••••• (set — paste to replace)' : 'Paste API key…';
  if (status) {
    status.textContent = hasKey ? 'Set' : 'Not set';
    status.classList.toggle('is-set', hasKey);
  }
  if (clearBtn) clearBtn.disabled = !hasKey;
}

function _refreshAll() {
  SERVICES.forEach(s => _refreshRow(s.id));
  _refreshAiSection();
}

function _refreshAiSection() {
  const mode = settings.getSourceMode();
  const localRadio = document.getElementById('settingsSrcLocal');
  const apiRadio   = document.getElementById('settingsSrcApi');
  if (localRadio) localRadio.checked = mode === 'local';
  if (apiRadio)   apiRadio.checked   = mode === 'api';
  // Only the chosen option's extra fields show.
  const localFields = document.getElementById('settingsSourceFields-local');
  const apiFields    = document.getElementById('settingsSourceFields-api');
  if (localFields) localFields.style.display = mode === 'local' ? '' : 'none';
  if (apiFields)   apiFields.style.display   = mode === 'api'   ? '' : 'none';
  _buildProxyTokenField();
  _refreshProxyTokenField();
  _buildAiHelp();
}

// Proxy shared-secret field (task: proxy shared-secret). Built in JS and
// injected into the AI-generation section so no index.html edit is needed. The
// proxy prints its token on startup; the user pastes it here once. The value
// lives in localStorage (STORAGE_KEYS.proxyToken) and is sent as x-sgg-token on
// every proxy call.
function _buildProxyTokenField() {
  if (document.getElementById('settingsProxyTokenRow')) return;
  const status = document.getElementById('htmlLocalStatus');
  if (!status) return;

  const row = document.createElement('div');
  row.id = 'settingsProxyTokenRow';
  row.style.cssText = 'margin-top:10px;';

  const label = document.createElement('label');
  label.textContent = 'Proxy token';
  label.htmlFor = 'settingsProxyToken';
  label.style.cssText = 'display:block;font-size:11px;color:var(--text-secondary,rgba(255,255,255,0.55));margin-bottom:5px;';

  const inputWrap = document.createElement('div');
  inputWrap.style.cssText = 'display:flex;gap:6px;align-items:center;';

  const input = document.createElement('input');
  input.id = 'settingsProxyToken';
  input.type = 'password';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = 'Paste the token the proxy printed…';
  input.style.cssText = 'flex:1;min-width:0;font-family:monospace;font-size:12px;padding:7px 9px;border-radius:7px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.04);color:#fff;';

  const saveBtn = document.createElement('button');
  saveBtn.textContent = 'Save';
  saveBtn.type = 'button';
  saveBtn.style.cssText = 'padding:7px 12px;border-radius:7px;border:1px solid rgba(99,102,241,0.4);background:rgba(99,102,241,0.15);color:#c7d2fe;font-size:12px;font-weight:600;cursor:pointer;';
  saveBtn.addEventListener('click', () => {
    setProxyToken(input.value);
    input.value = '';
    _refreshProxyTokenField();
    checkLocalProxy();
  });

  const clearBtn = document.createElement('button');
  clearBtn.textContent = 'Clear';
  clearBtn.type = 'button';
  clearBtn.style.cssText = 'padding:7px 12px;border-radius:7px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.04);color:rgba(255,255,255,0.7);font-size:12px;cursor:pointer;';
  clearBtn.addEventListener('click', () => {
    setProxyToken('');
    input.value = '';
    _refreshProxyTokenField();
    checkLocalProxy();
  });

  const help = document.createElement('div');
  help.id = 'settingsProxyTokenStatus';
  help.style.cssText = 'font-size:11px;margin-top:5px;';

  inputWrap.appendChild(input);
  inputWrap.appendChild(saveBtn);
  inputWrap.appendChild(clearBtn);
  row.appendChild(label);
  row.appendChild(inputWrap);
  row.appendChild(help);
  status.insertAdjacentElement('afterend', row);
}

function _refreshProxyTokenField() {
  const help  = document.getElementById('settingsProxyTokenStatus');
  const input = document.getElementById('settingsProxyToken');
  if (!help) return;
  const set = !!getProxyToken();
  if (input && document.activeElement !== input) {
    input.placeholder = set ? '•••••••••• (set — paste to replace)' : 'Paste the token the proxy printed…';
  }
  help.textContent = set ? 'Token set' : 'No token yet — run node proxy.js, then paste the token it prints';
  help.style.color = set ? 'rgba(34,197,94,0.85)' : 'rgba(251,191,36,0.85)';
}

// ── In-app AI help (task: AI-features help) ─────────────────────────────────
// The AI source toggle had no explanation: "Local Claude" was a dead end unless
// you already knew to run node proxy.js. This adds a "?" affordance next to the
// AI-generation heading, opening a plain-language popover that contrasts Local
// Claude (free, run the proxy) vs Claude API (needs a key, costs per run), with
// a copy button for the proxy command and a jump to the key row. Built in JS so
// no index.html edit is needed.
const _PROXY_COMMAND = 'node proxy.js';

function _buildAiHelp() {
  if (document.getElementById('aiHelpBtn')) return;
  // Anchor: the "AI generation" section heading. Find the section that owns the
  // source toggle, then its title.
  const toggle = document.getElementById('settingsSourceToggle');
  const section = toggle?.closest('.settings-section');
  const title = section?.querySelector('.settings-section-title');
  if (!title) return;

  // Make the heading a flex row so the "?" sits inline at the end.
  title.style.display = 'flex';
  title.style.alignItems = 'center';
  title.style.gap = '8px';

  const btn = document.createElement('button');
  btn.id = 'aiHelpBtn';
  btn.type = 'button';
  btn.setAttribute('aria-label', 'What do these AI options mean?');
  btn.title = 'What do these AI options mean?';
  btn.textContent = '?';
  btn.style.cssText = [
    'flex:0 0 auto', 'width:18px', 'height:18px', 'border-radius:var(--radius-circle,50%)',
    'border:1px solid var(--border-default,rgba(255,255,255,0.1))',
    'background:var(--surface-3,rgba(255,255,255,0.07))',
    'color:var(--text-secondary,rgba(255,255,255,0.65))',
    'font-size:11px', 'font-weight:700', 'line-height:1', 'cursor:pointer', 'padding:0',
  ].join(';');
  btn.addEventListener('click', (e) => { e.stopPropagation(); _toggleAiHelpPopover(btn); });
  title.appendChild(btn);
}

function _toggleAiHelpPopover(anchor) {
  if (document.getElementById('aiHelpPopover')) { _closeAiHelpPopover(); return; }

  const pop = document.createElement('div');
  pop.id = 'aiHelpPopover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'About the AI generation options');
  pop.style.cssText = [
    'position:absolute', 'z-index:60', 'max-width:340px', 'width:min(340px,80vw)',
    'padding:14px 15px', 'border-radius:var(--radius-lg,10px)',
    'border:1px solid var(--border-default,rgba(255,255,255,0.12))',
    'background:var(--bg-menu,#1c1b33)',
    'box-shadow:0 12px 34px rgba(0,0,0,0.5)',
    'color:var(--text-primary,rgba(255,255,255,0.9))',
    'font-size:12px', 'line-height:1.5',
  ].join(';');

  pop.innerHTML = `
    <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">How the AI HTML layer talks to Claude</div>

    <div style="margin-bottom:10px;">
      <div style="font-weight:600;color:var(--text-primary,#fff);margin-bottom:3px;">Local Claude — free</div>
      <div style="color:var(--text-secondary,rgba(255,255,255,0.65));">
        Uses the Claude Code CLI already on your machine. No API key, no per-generation cost.
        You just need to start the proxy once in the project folder:
      </div>
      <div style="display:flex;gap:6px;align-items:center;margin-top:7px;">
        <code id="aiHelpCmd" style="flex:1;font-family:monospace;font-size:12px;background:var(--surface-2,rgba(255,255,255,0.05));border:1px solid var(--border-subtle,rgba(255,255,255,0.07));padding:6px 9px;border-radius:var(--radius-sm,5px);">${_PROXY_COMMAND}</code>
        <button id="aiHelpCopy" type="button" style="flex:0 0 auto;padding:6px 10px;border-radius:var(--radius-sm,5px);border:1px solid var(--border-default,rgba(255,255,255,0.12));background:var(--surface-3,rgba(255,255,255,0.07));color:var(--text-primary,#fff);font-size:11px;cursor:pointer;">Copy</button>
      </div>
      <div style="color:var(--text-muted,rgba(255,255,255,0.4));margin-top:6px;">
        The status dot below shows online/offline; the ↺ button re-checks. The proxy prints a token on
        startup — paste it into the Proxy token box so this app can reach it.
      </div>
    </div>

    <div style="border-top:1px solid var(--border-subtle,rgba(255,255,255,0.07));padding-top:10px;">
      <div style="font-weight:600;color:var(--text-primary,#fff);margin-bottom:3px;">Claude API — works anywhere</div>
      <div style="color:var(--text-secondary,rgba(255,255,255,0.65));">
        No proxy needed, but it uses an Anthropic API key and costs a small amount per generation.
      </div>
      <button id="aiHelpKeyLink" type="button" style="margin-top:7px;padding:6px 10px;border-radius:var(--radius-sm,5px);border:1px solid rgba(99,102,241,0.4);background:rgba(99,102,241,0.15);color:#c7d2fe;font-size:11px;font-weight:600;cursor:pointer;">Set your Claude API key</button>
    </div>
  `;

  document.body.appendChild(pop);

  // Position under the anchor, clamped to the viewport.
  const r = anchor.getBoundingClientRect();
  const top = window.scrollY + r.bottom + 8;
  let left = window.scrollX + r.left - 4;
  const width = pop.offsetWidth;
  if (left + width > window.scrollX + window.innerWidth - 10) {
    left = window.scrollX + window.innerWidth - width - 10;
  }
  pop.style.top = `${top}px`;
  pop.style.left = `${Math.max(10, left)}px`;

  // Copy button
  pop.querySelector('#aiHelpCopy')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ok = await _copyText(_PROXY_COMMAND);
    const b = e.currentTarget;
    b.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { b.textContent = 'Copy'; }, 1500);
  });

  // Jump to the Claude key row in Settings.
  pop.querySelector('#aiHelpKeyLink')?.addEventListener('click', (e) => {
    e.stopPropagation();
    _closeAiHelpPopover();
    openSettings('claude');
  });

  // Close on outside click / Escape. The Escape handler runs in the capture
  // phase and stops propagation so it doesn't also reach the panel's own
  // Escape handler (which would close the whole Settings panel).
  setTimeout(() => {
    document.addEventListener('click', _onAiHelpOutside, true);
    document.addEventListener('keydown', _onAiHelpKeydown, true);
  }, 0);
}

function _closeAiHelpPopover() {
  const pop = document.getElementById('aiHelpPopover');
  if (pop) pop.remove();
  document.removeEventListener('click', _onAiHelpOutside, true);
  document.removeEventListener('keydown', _onAiHelpKeydown, true);
}

function _onAiHelpKeydown(e) {
  if (e.key !== 'Escape') return;
  if (!document.getElementById('aiHelpPopover')) { _closeAiHelpPopover(); return; }
  e.stopPropagation();   // don't let the panel's Escape handler also fire
  _closeAiHelpPopover();
}

function _onAiHelpOutside(e) {
  const pop = document.getElementById('aiHelpPopover');
  const btn = document.getElementById('aiHelpBtn');
  if (!pop) { _closeAiHelpPopover(); return; }
  if (pop.contains(e.target) || btn?.contains(e.target)) return;
  _closeAiHelpPopover();
}

async function _copyText(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch (_) { /* fall through to legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) { return false; }
}

export function saveSettingsKey(service) {
  const input = document.getElementById(`settingsKey-${service}`);
  if (!input) return;
  const value = input.value.trim();
  if (!value) return; // nothing pasted — Clear is the explicit removal action
  settings.setKey(service, value);
  _refreshRow(service);
}

export function clearSettingsKey(service) {
  settings.clearKey(service);
  _refreshRow(service);
}

export function toggleSettingsKeyVisibility(service) {
  const input = document.getElementById(`settingsKey-${service}`);
  const btn   = document.getElementById(`settingsEye-${service}`);
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn?.classList.toggle('is-showing', show);
}

export function setSettingsSourceMode(mode) {
  settings.setSourceMode(mode);
  _refreshAiSection();
  checkLocalProxy();
}

// Open the panel, optionally scrolled/highlighted to a specific row
// ('claude' | 'pexels' | 'pixabay').
export function openSettings(focusService) {
  const { overlay } = _els();
  if (!overlay) return;
  _refreshAll();
  checkLocalProxy();
  overlay.style.display = 'flex';
  document.addEventListener('keydown', _onKeydown);

  if (focusService) {
    // Defer so the panel is laid out before we scroll/focus.
    requestAnimationFrame(() => {
      const row = document.getElementById(`settingsRow-${focusService}`);
      row?.scrollIntoView({ block: 'nearest' });
      row?.classList.add('flash');
      setTimeout(() => row?.classList.remove('flash'), 900);
      document.getElementById(`settingsKey-${focusService}`)?.focus();
    });
  }
}

export function closeSettings() {
  const { overlay } = _els();
  if (overlay) overlay.style.display = 'none';
  document.removeEventListener('keydown', _onKeydown);
  // Tear down the AI-help popover if it was left open.
  _closeAiHelpPopover();
}

// Overlay-background click closes; clicks inside the panel don't propagate
// (panel has onclick="event.stopPropagation()" in markup, mirroring #confirmModal).
export function onSettingsOverlayClick(e) {
  const { overlay } = _els();
  if (e && overlay && e.target !== overlay) return;
  closeSettings();
}

function _onKeydown(e) {
  if (e.key !== 'Escape') return;
  // If the AI-help popover is open, its own capture-phase handler consumes the
  // Escape (stopPropagation) and this never runs. So here, close the panel.
  closeSettings();
}

export function initSettingsPanel() {
  // Nothing to seed eagerly — rows are populated on open (openSettings) so the
  // panel always reflects the live localStorage state instead of going stale.
}
