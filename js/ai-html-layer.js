// AI-powered HTML layer: generation pipeline, proxy/API toggle, prompt history,
// dynamic field controls, code view. Renders into the sandboxed #layerCards2
// iframe via srcdoc.
import { API } from './config/api.js';
import { CANVAS } from './config/canvas.js';
import { STORAGE_KEYS } from './config/storage-keys.js';
import { LAYER_ELS, layerStore } from './state.js';
import * as settings from './settings.js';
import { openSettings } from './settings-panel.js';
import {
  getSeedComponent, getComponentHtml, getTokens, getLogoPath,
  getLogos, getPalette, primaryFont, aiBrandLine, aiExtraRules,
  getComponent, loadComponentHtml, getLibrarySection, resolvePath,
  saveComponent, getExtrasGroups,
} from './brand.js';
import { deleteTemplate } from './templates.js';
import { mountTemplateDropdown } from './template-picker.js';

// This module is a SINGLE shared AI-HTML editor. Only one layer is selected at
// a time, so one panel + one pipeline serves every HTML layer: when an HTML
// layer is selected, activateHtmlLayer() points the shared panel at it (moving
// the panel into that layer's opts container, loading its stored state, and
// retargeting the sandboxed iframe). This is the same component the built-in
// 'cards2' layer uses — new HTML layers added via "+ Add layer" get it too,
// replacing the old raw-innerHTML <textarea> path.
let _htmlLayerId = 'cards2';
export function setActiveHtmlLayer(id) { _htmlLayerId = id; }

// The sandboxed iframe that renders the currently-active HTML layer.
function _activeIframe() { return LAYER_ELS[_htmlLayerId] || document.getElementById('layerCards2'); }

// Persist the current working state into the active layer's store entry.
function _persistHtml() {
  if (layerStore.has(_htmlLayerId)) {
    layerStore.setProps(_htmlLayerId, {
      content:    _htmlLayerSrc,
      fields:     _htmlLayerFields,
      vars:       { ..._htmlLayerVars },
      templateId: _htmlTemplateId,   // origin: the brand component this layer IS
    });
  }
}

// The AI-HTML layer seeds from the active brand's seed component (the editable
// single-card "deal-card-strip" for Fernway), not a hardcoded template. Its HTML is
// preloaded by js/brand.js during startup, so these reads are synchronous.
function _seedComponent() { return getSeedComponent(); }
function _seedHtml() {
  const seed = _seedComponent();
  return (seed && getComponentHtml(seed.id)) || '';
}
// The seed field controls come straight from the component's declared fields.
function _seedFields() {
  const seed = _seedComponent();
  return (seed?.fields || []).map(f => ({ ...f }));
}

let _htmlLayerSrc    = '';
let _htmlLayerFields = [];
let _htmlLayerVars   = {};  // accumulated CSS var patches
// Origin link: the brand component (template) id this layer's content came from,
// or null once it diverges (a fresh AI generate/patch, or Clear). Persisted via
// _persistHtml so the header bookmark's filled state survives reload. Field-value
// tweaks are the intended way to customise a component, so they KEEP the origin.
let _htmlTemplateId  = null;

// ── Sandboxed postMessage bridge ──────────────────────────────────────────
// The iframe runs with sandbox="allow-scripts" only (no allow-same-origin), so
// its document is a foreign, opaque origin: the parent CANNOT touch
// contentDocument, and — critically — a <script> inside the generated HTML
// CANNOT reach parent.localStorage to steal API keys (cross-origin throws).
//
// To still patch CSS vars and edit field values, we prepend a tiny bootstrap
// script into every srcdoc. The parent talks to it via postMessage:
//   parent → iframe : {type:'patch-vars', vars:{...}}   apply CSS custom props
//                      {type:'set-field',  selector, value}
//   iframe → parent : {type:'sgg-ready'}                 posted on load
// The bridge is a distinct string constant so it is obviously host-injected
// (never model-authored) and applies uniformly to AI and user-typed HTML.
const _IFRAME_BRIDGE = `<script>(function(){
  function apply(sel,val){
    try{
      var el=document.querySelector(sel);
      if(!el)return false;
      if(el.tagName==='IMG'){el.src=val;}
      else if(el.tagName==='INPUT'||el.tagName==='TEXTAREA'){el.value=val;}
      else{el.textContent=val;}
      return true;
    }catch(e){return false;}
  }
  window.addEventListener('message',function(e){
    var d=e.data||{};
    if(d.type==='patch-vars'&&d.vars){
      var r=document.documentElement;
      for(var k in d.vars){try{r.style.setProperty(k,d.vars[k]);}catch(_){}}
    }else if(d.type==='set-field'){
      var ok=apply(d.selector,d.value);
      // Report back so the parent can flag a field whose selector no longer
      // matches anything (silent-miss surfacing). Foreign origin, so '*'.
      try{parent.postMessage({type:'set-field-result',selector:d.selector,ok:ok},'*');}catch(_){}
    }
  });
  window.addEventListener('load',function(){
    try{parent.postMessage({type:'sgg-ready'},'*');}catch(_){}
  });
})();</script>`;

// Wrap generated/user HTML with the host bootstrap prepended. Placing the
// bridge first guarantees the message listener is installed before the
// component's own scripts run.
function _withBridge(html) {
  return _IFRAME_BRIDGE + (html || '');
}

// Post a message into the active sandboxed iframe (foreign origin, so '*').
function _postToIframe(msg) {
  const win = _activeIframe()?.contentWindow;
  if (win) { try { win.postMessage(msg, '*'); } catch (e) { /* iframe gone */ } }
}

// Set srcdoc on the active iframe with the bridge prepended, and defensively
// force the sandbox back to allow-scripts only. (Dynamically-added HTML layers
// are created in js/layers-panel.js, which is separate and
// still hardcodes allow-same-origin; re-asserting it here closes that hole for
// every iframe the shared panel targets.)
function _setIframeSrc(html) {
  const iframe = _activeIframe();
  if (!iframe) return;
  if (iframe.getAttribute('sandbox') !== 'allow-scripts') {
    iframe.setAttribute('sandbox', 'allow-scripts');
  }
  iframe.srcdoc = _withBridge(html);
}

// Set srcdoc (bridge-wrapped, allow-scripts only) on a SPECIFIC iframe element,
// not necessarily the active one. Used by setHtmlLayerContent to restore layers
// that are not currently selected (autosave/undo can restore any layer).
function _setIframeSrcOn(iframe, html) {
  if (!iframe) return;
  if (iframe.getAttribute('sandbox') !== 'allow-scripts') {
    iframe.setAttribute('sandbox', 'allow-scripts');
  }
  iframe.srcdoc = _withBridge(html);
}

// Post a message into a SPECIFIC iframe element (foreign origin, so '*').
function _postToIframeEl(iframe, msg) {
  const win = iframe?.contentWindow;
  if (win) { try { win.postMessage(msg, '*'); } catch (e) { /* iframe gone */ } }
}

// Apply a CSS var patch to the live iframe without reloading srcdoc
function applyHTMLVarPatch(vars) {
  _postToIframe({ type: 'patch-vars', vars: vars || {} });
}

// Re-apply any accumulated patches after srcdoc reloads
function _reapplyVars() {
  if (Object.keys(_htmlLayerVars).length) applyHTMLVarPatch(_htmlLayerVars);
}

// ── Brand-filled generation prompt ──
// The system prompt is a TEMPLATE filled from the active brand at call time —
// brand name, palette (by role), font, logos, and the target component's real
// dimensions. No brand literals live here; swap the active brand and every
// generation follows that brand. The response-format contract (JSON html +
// fields) is brand-independent and stays in code.

// Target dimensions = the actual size of the layer being generated into (its
// iframe's layout box, unaffected by canvas zoom), falling back to the brand's
// seed component and finally the canvas. Never a hardcoded constant.
function _targetDims() {
  const el = _activeIframe();
  let w = el?.offsetWidth || 0;
  let h = el?.offsetHeight || 0;
  if (!w || !h) {
    const seed = getSeedComponent();
    w = seed?.width  || CANVAS.width;
    h = seed?.height || CANVAS.height;
  }
  return { width: Math.round(w), height: Math.round(h) };
}

function _buildSystemPrompt() {
  const { width, height } = _targetDims();

  const paletteLine = Object.entries(getPalette())
    .map(([role, hex]) => `${role} ${hex}`).join(', ') || '(brand defines no palette)';

  const font = primaryFont();
  const fontLine = font
    ? `Font: ${font.family}${font.source ? ` — load from ${font.source} if needed` : ''}, or fall back to ${font.fallback || 'system-ui, sans-serif'}`
    : 'Font: system-ui, sans-serif';

  const logos = getLogos();
  const logoLine = logos.length
    ? logos.map(l => `${l.id} → ${getLogoPath(l.id)}`).join(', ')
    : '(this brand has no logos)';

  // Extras groups (SCHEMA.md §4.9, js/brand.js getExtrasGroups): user-created
  // asset pools from the Brand Manager's Extras tab. Listed here (id, label,
  // item names) so the AI knows it can declare a select field with
  // optionsFrom:"<groupId>" to offer one as a branded dropdown, generalising
  // the "logos" case above to any group the user has made.
  const extrasGroups = getExtrasGroups();
  const extrasLine = extrasGroups.length
    ? extrasGroups.map(g => {
        const items = getLibrarySection(g.id);
        const names = items.map(i => i.name || i.id).join(', ');
        return `${g.id} (${g.label})${names ? `: ${names}` : ' — empty'}`;
      }).join(' | ')
    : '';

  const extra = aiExtraRules();
  const extraLines = extra.length ? '\n' + extra.map(r => `- ${r}`).join('\n') : '';

  return `You are generating a self-contained HTML component for a social graphic canvas layer.
Dimensions: exactly ${width} × ${height} px. This component sits inside a ${CANVAS.width} × ${CANVAS.height} canvas for social media graphics.
Brand: ${aiBrandLine()}
Colour palette (role → hex — reference colours by their role, e.g. accent for calls to action): ${paletteLine}
${fontLine}
Available logos (id → path — use the path directly as an <img> src): ${logoLine}
${extrasLine ? `Extras asset groups (declare a select field with "optionsFrom": "<groupId>" to offer one of these as a branded dropdown — the chosen item's file path is written automatically): ${extrasLine}` : ''}

Rules:
- Return ONLY a raw JSON object — no markdown fences, no commentary, nothing else
- "html" key: a complete <!DOCTYPE html> document string; self-contained; no external deps except the brand font stylesheet
- html/body must have: width:${width}px; height:${height}px; overflow:hidden; background:transparent; margin:0; padding:0
- "fields" key: REQUIRED — an array of editable-field objects so a NON-CODER can edit the component with on-brand form controls, no code and no regeneration. Declare a field for EVERY meaningful piece of editable content (each text/number the user would want to change) AND for any style knob worth exposing (size, colour, spacing). Never return an empty fields array.
  Each field object:
    { "id": string,                    // unique, stable
      "label": string,                 // short human label shown above the control
      "type": one of "text" | "textarea" | "number" | "select" | "radio" | "color",
      "selector": CSS-selector of the element it drives   // for content/image/text fields
        OR "cssVar": "--custom-prop"                       // for style fields (drives a :root var)
      "value": the current value (string or number),
      // choose the control by the DATA, so the panel renders the RIGHT UI:
      //   a fixed SET of choices  → "select" (or "radio" for 2–5 short choices), with "options": [strings]
      //   a NUMBER within a range → "number" with "min","max","step" (a slider is shown when min AND max are given). Add "unit" (e.g. "px","%") if the value carries one.
      //   a LONG piece of text    → "textarea"
      //   a short line of text    → "text"
      //   a colour                → "color"
      "options": [strings],            // REQUIRED for select/radio
      "optionsFrom": "logos",          // OPTIONAL: populate options from a brand asset group instead of a fixed list; "logos" gives the brand's tokens/logos, or use any Extras group id listed above — either way the chosen value writes that item's resolved image path. Use this for any logo/token/icon/asset picker.
      "min": number, "max": number, "step": number, "unit": string   // for number/slider fields
    }
  Infer the control from what the value IS — do not ask the user to specify controls in the prompt. Do NOT invent options the component can't actually show; each declared field MUST correspond to a real element (selector) or a real :root var (cssVar) in the html you return.
- Use only inline styles or a <style> block — no external CSS files
- CSS animations are fine (they render in screenshot export)
- CRITICAL: Every stylistic value (font-size, color, padding, gap, border-radius, opacity, etc.) MUST be defined as a CSS custom property in :root {} and referenced via var(). Example: :root { --label-size: 13px; --card-bg: #222; } then use font-size: var(--label-size). This is mandatory — it enables surgical edits without regeneration.${extraLines}`;
}

// Edit-mode system prompt — returns only a CSS var patch, no HTML regeneration
const _HTML_LAYER_EDIT_SYSTEM = `You are making a targeted CSS edit to an existing HTML component.
The component uses CSS custom properties defined in :root {}.
Return ONLY a raw JSON object (no markdown, no explanation): {"type":"patch","vars":{"--property-name":"new-value",...}}
Rules:
- Include ONLY the CSS custom properties that need to change
- Use the exact same property names that exist in the component's :root block
- Values must be valid CSS (e.g. "16px", "#ff0000", "1.5")
- Do NOT return html, do NOT regenerate the component
- If the edit requires structural HTML changes (not just style), return {"type":"rebuild"} and nothing else`;

// ── Source mode: 'local' | 'api' ──
// Chosen and displayed entirely in Settings (js/settings-panel.js +
// index.html #settingsSourceToggle) — this module only reads the stored
// preference to route generation. Kept in sync via settings.onChange below,
// since there is no longer any source UI in this layer panel to react to.
let _htmlSource = settings.getSourceMode();

// ── Local proxy health check ──
const _PROXY_URL = API.localProxy.baseUrl;
let _proxyOnline = false;

// Shared secret for the local proxy. The proxy prints this token on startup;
// the user pastes it into Settings → AI generation. Sent as x-sgg-token on
// every proxy call so the proxy can reject a rogue local process (curl/Postman)
// that spoofs an allowed Origin.
export function getProxyToken() {
  return (localStorage.getItem(STORAGE_KEYS.proxyToken) || '').trim();
}
export function setProxyToken(value) {
  const v = (value || '').trim();
  if (v) localStorage.setItem(STORAGE_KEYS.proxyToken, v);
  else localStorage.removeItem(STORAGE_KEYS.proxyToken);
}

// Header bundle for authenticated proxy POSTs.
function _proxyHeaders() {
  const h = { 'content-type': 'application/json' };
  const token = getProxyToken();
  if (token) h['x-sgg-token'] = token;
  return h;
}

export async function checkLocalProxy() {
  const dot   = document.getElementById('htmlLocalDot');
  const label = document.getElementById('htmlLocalLabel');
  if (!dot || !label) return;
  dot.className = 'html-local-dot';
  dot.title = 'Checking the local proxy…';
  label.textContent = 'Checking…';
  try {
    // OPTIONS ping — proxy responds to any method. The preflight/OPTIONS path
    // does not require the token, so this only reports reachability. Whether
    // the token is correct is proven by the first real /generate call.
    const res = await fetch(_PROXY_URL, {
      method: 'OPTIONS',
      headers: { 'x-sgg-token': getProxyToken() },
      signal: AbortSignal.timeout(2000),
    });
    // Reachable but the proxy answered with an error status: something is
    // running on :3131 that isn't a healthy proxy. Don't claim "online".
    if (!res.ok) {
      _proxyOnline = false;
      dot.className = 'html-local-dot offline';
      dot.title = `Proxy responded with HTTP ${res.status} — not a healthy proxy on :3131`;
      console.warn('[proxy] health check: non-ok response', res.status);
      label.textContent = `Proxy error (HTTP ${res.status}) — restart node proxy.js`;
      return;
    }
    _proxyOnline = true;
    dot.className = 'html-local-dot online';
    if (getProxyToken()) {
      dot.title = 'Proxy reachable on :3131 and a token is set';
      label.textContent = 'Proxy running on :3131';
    } else {
      // Reachable but the app has no token — the first generate will 403 until
      // the user pastes the token the proxy printed on startup.
      dot.className = 'html-local-dot';
      dot.title = 'Proxy reachable, but no token set — paste the token the proxy printed';
      label.innerHTML = 'Proxy running — paste its token in <a href="#" onclick="openClaudeSettings();return false" style="color:inherit;text-decoration:underline">Settings</a>';
    }
  } catch (err) {
    _proxyOnline = false;
    dot.className = 'html-local-dot offline';
    // Distinguish the cause so offline / timeout / CORS aren't all identical.
    // TimeoutError|AbortError → the 2s ping elapsed (proxy hung or firewalled).
    // TypeError → network-level failure (connection refused = not running, or a
    //   CORS rejection). We can't read the exact network reason from JS for
    //   security reasons, so we name the two likely causes plainly.
    let cause, tip;
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      cause = 'Proxy not responding (timed out)';
      tip   = 'The proxy did not answer within 2s — it may be hung or blocked.';
    } else if (err && err.name === 'TypeError') {
      cause = 'Proxy offline';
      tip   = 'Could not connect to :3131 — the proxy is not running, or a CORS rule is blocking it.';
    } else {
      cause = 'Proxy offline';
      tip   = 'Could not reach the proxy on :3131.';
    }
    dot.title = tip;
    console.warn('[proxy] health check failed:', err?.name || err, '—', tip);
    label.innerHTML = `${cause} — run <code style="font-family:monospace;background:rgba(255,255,255,0.08);padding:1px 5px;border-radius:4px">node proxy.js</code>`;
  }
}

// ── API key ──
// Task 3: the layer panel no longer collects the key itself — it points to
// Settings. This panel just reflects whether a key is set.
function getClaudeKey() { return settings.getKey('claude'); }

// Opens the Settings panel scrolled to the Claude row. Kept as a named export
// so the inline "add it in Settings" button can reference it.
export function openClaudeSettings() { openSettings('claude'); }

// ── Prompt history ──
function pushHistory(prompt) { settings.pushPromptHistory(prompt); renderHistoryChips(); }

function renderHistoryChips() {
  const row = document.getElementById('htmlHistoryRow');
  if (!row) return;
  const h = settings.getPromptHistory();
  if (!h.length) { row.style.display = 'none'; return; }
  row.style.display = 'flex';
  row.innerHTML = h.map(p =>
    `<span class="html-history-chip" onclick="useHistoryPrompt(this)" title="${p.replace(/"/g,'&quot;')}">${p.length > 30 ? p.slice(0,28)+'…' : p}</span>`
  ).join('');
}

export function useHistoryPrompt(chip) {
  const ta = document.getElementById('htmlLayerPrompt');
  if (ta) { ta.value = chip.title; ta.focus(); }
}

// Tracks the in-flight generation request so a Cancel click can abort it.
let _genAbortController = null;

function _setGenerating(isGenerating) {
  const btn = document.getElementById('htmlGenBtn');
  const cancelBtn = document.getElementById('htmlCancelBtn');
  if (!btn) return;
  btn.disabled = isGenerating;
  btn.classList.toggle('loading', isGenerating);
  const spin = btn.querySelector('.spin');
  if (spin) spin.style.display = isGenerating ? 'block' : 'none';
  if (cancelBtn) cancelBtn.style.display = isGenerating ? '' : 'none';
}

// Visible cancel affordance for a hung/slow generation request.
export function cancelHTMLGeneration() {
  if (_genAbortController) _genAbortController.abort('user-cancel');
}

// ── Generate ──
export async function generateHTMLLayer() {
  const apiKey = getClaudeKey();
  const status = document.getElementById('htmlLayerStatus');

  if (_htmlSource === 'api' && !apiKey) {
    status.textContent = 'Add your Claude API key in Settings first';
    status.style.color = 'rgba(251,191,36,0.85)';
    openClaudeSettings();
    return;
  }
  if (_htmlSource === 'local' && !_proxyOnline) {
    status.textContent = 'Start the proxy first: node proxy.js';
    status.style.color = 'rgba(251,191,36,0.85)';
    checkLocalProxy();
    return;
  }

  const prompt = (document.getElementById('htmlLayerPrompt').value || '').trim();
  if (!prompt) {
    document.getElementById('htmlLayerPrompt').focus();
    return;
  }

  _setGenerating(true);
  status.textContent = 'Generating…';
  status.style.color = 'rgba(255,255,255,0.35)';

  // Determine mode: patch (edit existing) vs generate (create/rebuild).
  // "Build a new one instead" (startFreshHTMLPrompt) arms a one-shot flag that
  // forces a fresh full generation even when a component already exists.
  const isInitial = _forceFreshNextGen || _htmlLayerSrc === _seedHtml() || !_htmlLayerSrc;
  const isEditMode = !isInitial;
  _forceFreshNextGen = false;   // consume the one-shot fresh-build request

  // For edit mode, include the current CSS vars and :root block as context
  let editContext = '';
  if (isEditMode) {
    const rootMatch = _htmlLayerSrc.match(/:root\s*\{([^}]+)\}/);
    editContext = rootMatch
      ? `Current :root vars:\n:root {${rootMatch[1]}}\n\nEdit request: ${prompt}`
      : `Edit request: ${prompt}`;
  }

  // Built fresh each call so it reflects the active brand and the real target
  // dimensions. The proxy receives this same system string from the client, so
  // both local and API modes generate against the identical brand-filled prompt.
  const activeSystem = isEditMode ? _HTML_LAYER_EDIT_SYSTEM : _buildSystemPrompt();
  const activePrompt = isEditMode ? editContext : prompt;

  _genAbortController = new AbortController();
  const timeout = setTimeout(() => _genAbortController.abort(), API.anthropic.timeoutMs);

  try {
    let res;
    if (_htmlSource === 'local') {
      res = await fetch(`${_PROXY_URL}/generate`, {
        method: 'POST',
        headers: _proxyHeaders(),
        body: JSON.stringify({ system: activeSystem, prompt: activePrompt }),
        signal: _genAbortController.signal,
      });
    } else {
      res = await fetch(API.anthropic.messagesUrl, {
        method: 'POST',
        headers: {
          'x-api-key':                              apiKey,
          'anthropic-version':                      API.anthropic.version,
          'content-type':                           'application/json',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model:      API.anthropic.model,
          max_tokens: API.anthropic.maxTokens,   // patches are tiny
          system:     activeSystem,
          messages:   [{ role: 'user', content: activePrompt }],
        }),
        signal: _genAbortController.signal,
      });
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      // Local proxy 403 with a token complaint = missing/wrong shared secret.
      // Point the user straight at where to fix it rather than a bare HTTP 403.
      if (_htmlSource === 'local' && res.status === 403 && /token/i.test(err.error || '')) {
        throw new Error('Proxy rejected the token — paste the token it printed on startup into Settings');
      }
      throw new Error(err.error?.message || err.error || `HTTP ${res.status}`);
    }

    const data = await res.json();
    let text = (data.content?.[0]?.text || '').trim();
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');

    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw new Error('Response was not valid JSON — try again'); }

    // ── PATCH MODE: apply CSS var overrides directly to the iframe ──
    if (parsed.type === 'patch') {
      applyHTMLVarPatch(parsed.vars || {});
      // Persist vars into _htmlLayerSrc so future patches stack correctly
      _htmlLayerVars = { ..._htmlLayerVars, ...parsed.vars };
      _htmlTemplateId = null;   // an AI edit diverges from the source component
      _persistHtml();
      const count = Object.keys(parsed.vars || {}).length;
      status.textContent = `✓ Updated ${count} propert${count === 1 ? 'y' : 'ies'}`;
      status.style.color = 'rgba(34,197,94,0.75)';
      pushHistory(prompt);
      clearTimeout(timeout);
      _setGenerating(false);
      return;
    }

    // ── REBUILD requested or fresh generation ──
    if (parsed.type === 'rebuild') {
      // Ask for a full regeneration
      status.textContent = 'Structural change needed — regenerating…';
      _htmlLayerSrc = _seedHtml(); // reset so next call goes full-generate
      clearTimeout(timeout);
      _setGenerating(false);
      generateHTMLLayer();
      return;
    }

    // ── FULL HTML response ──
    const { html, fields } = parsed;
    if (!html) throw new Error('No HTML in response');

    _htmlLayerSrc    = html;
    _htmlLayerVars   = {};
    _htmlLayerFields = fields || [];
    _htmlTemplateId  = null;   // freshly generated content is not a saved template
    _persistHtml();

    _setIframeSrc(html);

    renderHTMLControls(_htmlLayerFields);
    _syncHtmlUiState();
    pushHistory(prompt);

    status.textContent = '✓ Generated';
    status.style.color = 'rgba(34,197,94,0.75)';

  } catch (err) {
    if (err.name === 'AbortError') {
      status.textContent = _genAbortController?.signal.reason === 'user-cancel'
        ? '✗ Cancelled'
        : '✗ Timed out after 120s — try again';
      status.style.color = 'rgba(239,68,68,0.8)';
    } else {
      console.error('[HTML layer]', err);
      status.textContent = '✗ ' + err.message;
      status.style.color = 'rgba(239,68,68,0.8)';
    }
  } finally {
    clearTimeout(timeout);
    _genAbortController = null;
    _setGenerating(false);
  }
}

// ── Dynamic controls ──
// Maps a field's CSS selector to the control wrapper it drives, so a reported
// selector-miss (from the iframe bridge) can show an inline warning on exactly
// the right control. Rebuilt every time controls are rendered.
let _fieldWrapBySelector = new Map();

// ── Field-control inference ──────────────────────────────────────────────────
// This is the heart of the redesign: given a field the AI declared, pick the
// RIGHT UI control from the field's nature — exactly the judgement the deal
// cards made by hand (token → dropdown, discount/price → input), generalised so
// ANY generated component gets branded, editable controls with no design
// instructions in the prompt.
//
// A "field" is: { id, label, type?, selector? | cssVar?, value?, options?,
//   optionsFrom?, min?, max?, step?, control? }. Inference precedence:
//   1. options / optionsFrom present → a set of choices:
//        many or control:"select" → dropdown; few + control:"radio" → radios.
//   2. numeric with BOTH min & max → slider (range) with a live readout;
//        numeric without a range → number input.
//   3. type:"color" → colour picker.
//   4. multiline / textarea / long default → textarea.
//   5. otherwise → text input.
// The resolved kind is used purely to choose the DOM control; every control
// reuses the card CSS (.field-wrap + the shared select / input styles), so
// the panel always looks native.
const _NUMERIC_TYPES = new Set(['number', 'range', 'slider', 'integer', 'int', 'float']);

function _inferControl(f) {
  const hasChoices = Array.isArray(f.options) && f.options.length || f.optionsFrom;
  if (hasChoices) {
    // A small, explicitly-radio set renders as radios; everything else a select.
    const optCount = f.optionsFrom ? Infinity : (f.options || []).length;
    if (f.control === 'radio' && optCount <= 5) return 'radio';
    return 'select';
  }
  const isNumeric = _NUMERIC_TYPES.has(f.type) || f.control === 'slider'
    || (f.min != null && f.max != null);
  if (isNumeric) {
    return (f.min != null && f.max != null) ? 'range' : 'number';
  }
  if (f.type === 'color') return 'color';
  const longDefault = typeof f.value === 'string' && f.value.length > 44;
  if (f.type === 'textarea' || f.control === 'textarea' || f.multiline || longDefault) return 'textarea';
  return 'text';
}

// Resolve the option list for a choice field. `optionsFrom` pulls a brand Extras
// group so the dropdown is brand-driven, not a hardcoded list:
//   "logos"  → the brand's token/logo ids (chosen value writes the logo PATH)
//   any other group name (backgrounds/overlays/headers/footers/components, or
//            a user-created Extras group id from the Brand Manager's Extras
//            tab — see js/brand.js getExtrasGroups/addExtrasGroup) →
//            that library group's entries (chosen value writes the asset PATH).
// This already covers Extras groups with no special-casing: an Extras group's
// items live under library.<groupId> exactly like every other library
// section, so getLibrarySection(f.optionsFrom) resolves them the same way.
// Returns [{ value, label }]. `value` is what the option element carries; the
// change handler maps it to the real path via _resolveOptionValue.
function _optionListFor(f) {
  if (f.optionsFrom === 'logos') {
    return getTokens().map(id => ({ value: id, label: id }));
  }
  if (f.optionsFrom) {
    const entries = getLibrarySection(f.optionsFrom) || [];
    return entries.map(e => ({ value: e.id, label: e.name || e.id }));
  }
  return (f.options || []).map(o => ({ value: String(o), label: String(o) }));
}

// Map a chosen option value to what actually gets written into the component.
// For brand-asset groups the option value is an id; we resolve it to the file
// path (logos via getLogoPath, other groups via the entry's resolved `file`).
function _resolveOptionValue(f, chosen) {
  if (f.optionsFrom === 'logos') return getLogoPath(chosen);
  if (f.optionsFrom) {
    const entry = (getLibrarySection(f.optionsFrom) || []).find(e => e.id === chosen);
    return entry ? resolvePath(entry.file || entry.src || '') : chosen;
  }
  return chosen;
}

// Push a field's current value into the component: a cssVar field patches a CSS
// custom property; a selector field posts a set-field message to the iframe.
function _commitFieldValue(f, rawValue, wrap) {
  if (f.cssVar) {
    applyHTMLVarPatch({ [f.cssVar]: rawValue });
    _htmlLayerVars = { ..._htmlLayerVars, [f.cssVar]: rawValue };
    _persistHtml();
  } else if (f.selector) {
    _clearFieldWarning(wrap);   // optimistic: clear until the iframe reports back
    _updateHTMLField(f.selector, rawValue);
  }
}

function renderHTMLControls(fields) {
  const container = document.getElementById('htmlLayerControls');
  if (!container) return;
  container.innerHTML = '';
  _fieldWrapBySelector = new Map();
  if (!fields || !fields.length) return;

  const lbl = document.createElement('div');
  lbl.className = 'section-label';
  lbl.style.cssText = 'border-top:none; padding-top:14px;';
  lbl.textContent = 'Fields';
  container.appendChild(lbl);

  // Range sliders and textareas want a full-width row; short controls pair up.
  // We lay fields out one-by-one, letting a "wide" control claim its own row.
  let row = null;
  let rowCount = 0;
  const startRow = (full) => {
    row = document.createElement('div');
    row.className = 'field-row' + (full ? ' full' : '');
    container.appendChild(row);
    rowCount = 0;
  };

  fields.forEach(f => {
    const kind = _inferControl(f);
    const wide = kind === 'range' || kind === 'textarea' || kind === 'radio';

    // Wide controls always begin a fresh full-width row; narrow controls fill
    // the current 2-up row or start a new one.
    if (wide) { startRow(true); }
    else if (!row || rowCount >= 2 || row.classList.contains('full')) { startRow(false); }

    const wrap = _buildFieldWrap(f, kind);
    row.appendChild(wrap);
    rowCount++;
    if (wide) row = null;   // force the next field onto a new row
  });
}

// Build one labelled control wrap for a field, using the inferred control kind.
// Every branch reuses the card control classes/styles so the panel stays
// visually native. Registers selector-driven fields for silent-miss surfacing.
function _buildFieldWrap(f, kind) {
  const wrap = document.createElement('div');
  wrap.className = 'field-wrap';

  const label = document.createElement('label');
  label.textContent = f.label || f.id || 'Field';
  wrap.appendChild(label);

  if (!f.cssVar && f.selector) _fieldWrapBySelector.set(f.selector, wrap);

  if (kind === 'select') {
    const sel = document.createElement('select');
    _optionListFor(f).forEach(({ value, label }) => {
      const o = document.createElement('option');
      o.value = value; o.textContent = label;
      if (value === String(f.value)) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('input', () => _commitFieldValue(f, _resolveOptionValue(f, sel.value), wrap));
    wrap.appendChild(sel);

  } else if (kind === 'radio') {
    const group = document.createElement('div');
    group.className = 'field-radios';
    const name = 'r_' + (f.id || Math.random().toString(36).slice(2));
    _optionListFor(f).forEach(({ value, label }) => {
      const pill = document.createElement('label');
      pill.className = 'field-radio';
      const input = document.createElement('input');
      input.type = 'radio'; input.name = name; input.value = value;
      if (value === String(f.value)) { input.checked = true; pill.classList.add('checked'); }
      input.addEventListener('input', () => {
        group.querySelectorAll('.field-radio').forEach(p => p.classList.remove('checked'));
        pill.classList.add('checked');
        _commitFieldValue(f, _resolveOptionValue(f, value), wrap);
      });
      const span = document.createElement('span'); span.textContent = label;
      pill.appendChild(input); pill.appendChild(span);
      group.appendChild(pill);
    });
    wrap.appendChild(group);

  } else if (kind === 'range') {
    const head = document.createElement('div');
    head.className = 'field-range-head';
    const out = document.createElement('span');
    out.className = 'field-range-val';
    const min = f.min != null ? Number(f.min) : 0;
    const max = f.max != null ? Number(f.max) : 100;
    const step = f.step != null ? Number(f.step) : 1;
    const start = f.value != null ? Number(f.value) : min;
    const unit = f.unit || '';
    out.textContent = start + unit;
    head.appendChild(out);
    wrap.appendChild(head);
    const range = document.createElement('input');
    range.type = 'range'; range.min = min; range.max = max; range.step = step;
    range.value = start;
    range.className = 'field-range';
    range.addEventListener('input', () => {
      out.textContent = range.value + unit;
      _commitFieldValue(f, range.value + unit, wrap);
    });
    wrap.appendChild(range);

  } else if (kind === 'number') {
    const input = document.createElement('input');
    input.type = 'number';
    if (f.min != null) input.min = f.min;
    if (f.max != null) input.max = f.max;
    if (f.step != null) input.step = f.step;
    input.value = f.value != null ? String(f.value) : '';
    input.addEventListener('input', () => _commitFieldValue(f, input.value, wrap));
    wrap.appendChild(input);

  } else if (kind === 'color') {
    const input = document.createElement('input');
    input.type = 'color';
    input.className = 'field-color';
    input.value = /^#[0-9a-f]{6}$/i.test(f.value || '') ? f.value : '#000000';
    input.addEventListener('input', () => _commitFieldValue(f, input.value, wrap));
    wrap.appendChild(input);

  } else if (kind === 'textarea') {
    const ta = document.createElement('textarea');
    ta.className = 'field-textarea';
    ta.rows = 3;
    ta.value = f.value != null ? String(f.value) : '';
    ta.addEventListener('input', () => _commitFieldValue(f, ta.value, wrap));
    wrap.appendChild(ta);

  } else {   // text
    const input = document.createElement('input');
    input.type = 'text';
    input.value = f.value != null ? String(f.value) : '';
    input.addEventListener('input', () => _commitFieldValue(f, input.value, wrap));
    wrap.appendChild(input);
  }

  return wrap;
}

// Write a value into the sandboxed iframe via postMessage (no same-origin DOM
// access). The bridge script inside the iframe performs the actual querySelector
// and assignment, then posts back {type:'set-field-result', selector, ok} so a
// miss can be surfaced on the control instead of failing silently.
function _updateHTMLField(selector, value) {
  _postToIframe({ type: 'set-field', selector, value });
}

// Show a plainly-worded inline warning under a field control whose selector no
// longer matches anything in the generated HTML (e.g. after an edit that
// removed the element). Previously this was a bare console.warn — the user just
// saw the card not change.
const _FIELD_WARN_TEXT = 'This control lost its link to the generated HTML — regenerate to fix.';
function _showFieldWarning(wrap) {
  if (!wrap) return;
  let warn = wrap.querySelector('.field-warning');
  if (!warn) {
    warn = document.createElement('div');
    warn.className = 'field-warning';
    warn.setAttribute('role', 'alert');
    warn.style.cssText = 'margin-top:5px;font-size:10.5px;line-height:1.35;color:rgba(251,191,36,0.95);';
    warn.textContent = _FIELD_WARN_TEXT;
    wrap.appendChild(warn);
  }
}
function _clearFieldWarning(wrap) {
  wrap?.querySelector('.field-warning')?.remove();
}

// Listen for the bridge's set-field result and flag the matching control on a
// miss. Registered once from initAiHtmlLayer.
function _onSetFieldResult(e) {
  const d = e?.data;
  if (!d || d.type !== 'set-field-result') return;
  const wrap = _fieldWrapBySelector.get(d.selector);
  if (!wrap) return;
  if (d.ok) _clearFieldWarning(wrap);
  else _showFieldWarning(wrap);
}

// ── Brand component library: reuse (insert) ──────────────────────────────────
// The old "save to brand library" + "view code" UI has been removed from this
// panel per the redesign (a bookmark control arrives in a later round). The
// INSERT path below is kept because it powers "+ Add layer → From your brand".

// Insert a saved component as a NEW html layer, with working field controls and
// no AI call. Reuses the app's own addLayer() (exposed on window by app.js).
async function insertLibraryComponent(entry) {
  const html = entry.html || getComponentHtml(entry.id) || await loadComponentHtml(entry.id);
  if (!html) return;

  // Create + select a fresh html layer; selection points the shared panel at it.
  if (typeof window.addLayer === 'function') window.addLayer('html');

  // Load the saved component into the now-active layer (no generation). The new
  // layer IS this component, so stamp its origin (the bookmark reads as saved).
  _htmlLayerSrc    = html;
  _htmlLayerVars   = {};
  _htmlLayerFields = (entry.fields || []).map(f => ({ ...f }));
  _htmlTemplateId  = entry.id;
  _persistHtml();
  _setIframeSrc(_htmlLayerSrc);

  // Honour the component's own size/placement on its layer element (layers have
  // no drag positioning yet, so the component carries where it sits).
  const el = _activeIframe();
  if (el && entry.width && entry.height) {
    el.style.inset  = 'auto';
    el.style.left   = (entry.position?.x || 0) + 'px';
    el.style.top    = (entry.position?.y || 0) + 'px';
    el.style.width  = entry.width  + 'px';
    el.style.height = entry.height + 'px';
  }

  renderHTMLControls(_htmlLayerFields);
  _syncHtmlUiState();
  const status = document.getElementById('htmlLayerStatus');
  if (status) { status.textContent = `✓ Inserted "${entry.name}"`; status.style.color = 'rgba(34,197,94,0.75)'; }
}

// ── "Choose from template" dropdown + bookmark adapter (js/template-picker.js)
// The dropdown lists the brand's HTML components; choosing one loads it into the
// CURRENT html layer (replace semantics, not "+ Add layer"). The header bookmark
// saves the current component into the brand's HTML tab (replacing the old
// "save to brand library" affordance) and unsaves it again.
function _htmlTemplateAdapter(id) {
  return {
    getCurrent() {
      const l = layerStore.get(id);
      return { templateId: l?.props?.templateId || null, hasContent: _hasComponent() };
    },
    // Load the chosen component into THIS layer (no AI call, no new layer).
    applyChosen(entry) { _applyComponentToLayer(id, entry); return true; },
    nameFor() {
      const comp = _htmlTemplateId && getComponent(_htmlTemplateId);
      return comp?.name || layerStore.get(id)?.name || 'Component';
    },
    // Save the current component into the brand HTML library, stamping origin.
    async saveEntry(name) {
      const el = _activeIframe();
      const rect = el?.getBoundingClientRect?.();
      const entry = await saveComponent({
        name,
        html:   _htmlLayerSrc,
        fields: _htmlLayerFields,
        width:  el ? parseInt(el.style.width, 10)  || rect?.width  : undefined,
        height: el ? parseInt(el.style.height, 10) || rect?.height : undefined,
        position: { x: parseInt(el?.style.left, 10) || 0, y: parseInt(el?.style.top, 10) || 0 },
      });
      _htmlTemplateId = entry.id;
      _persistHtml();
      return entry;
    },
    deleteEntry(entry) { return deleteTemplate('html', entry.id); },
    onDeleted(compId) {
      if (layerStore.get(id)?.props?.templateId === compId) {
        if (_htmlLayerId === id) _htmlTemplateId = null;
        layerStore.setProps(id, { templateId: null });
      }
    },
  };
}

// Mount (or re-render) the html dropdown into the shared editor panel's mount,
// bound to whichever html layer is currently active (its id, not 'html').
function _mountHtmlDropdown(id) {
  const mount = document.getElementById('tmplpicker-html');
  if (mount) mountTemplateDropdown(mount, 'html', _htmlTemplateAdapter(id), id);
}

// Load a saved brand component into the CURRENT html layer (replace its content
// with the template's). Mirrors insertLibraryComponent minus the addLayer step.
async function _applyComponentToLayer(id, entry) {
  const html = entry.html || getComponentHtml(entry.id) || await loadComponentHtml(entry.id);
  if (!html) { window.toast?.("That component couldn't be loaded.", 'error'); return; }
  _htmlLayerSrc    = html;
  _htmlLayerVars   = {};
  _htmlLayerFields = (entry.fields || []).map(f => ({ ...f }));
  _htmlTemplateId  = entry.id;
  _persistHtml();
  _setIframeSrc(_htmlLayerSrc);

  const el = _activeIframe();
  if (el && entry.width && entry.height) {
    el.style.inset  = 'auto';
    el.style.left   = (entry.position?.x || 0) + 'px';
    el.style.top    = (entry.position?.y || 0) + 'px';
    el.style.width  = entry.width  + 'px';
    el.style.height = entry.height + 'px';
  }
  renderHTMLControls(_htmlLayerFields);
  _syncHtmlUiState();
  _mountHtmlDropdown(id);
}

// Insert a brand-library component (from the "+ Add layer → From your brand"
// menu) as a new HTML layer, by its library id. Thin wrapper over
// insertLibraryComponent so the add-layer menu need not know this module's
// internals. Names the resulting layer after the component.
export async function insertBrandComponent(entryId) {
  const entry = getComponent(entryId);
  if (!entry) return;
  await insertLibraryComponent(entry);
  // Name the freshly-added layer after the component (addLayer named it "HTML N").
  const activeLi = document.querySelector('.layer-item.active');
  if (activeLi && entry.name) {
    const nameSpan = activeLi.querySelector('.layer-name');
    if (nameSpan) nameSpan.textContent = entry.name;
    layerStore.setName(activeLi.dataset.layer, entry.name);
  }
}

// ── Empty vs component-present UI state ──
// The panel has two faces sharing one prompt box:
//   EMPTY  (no component yet)      → intro + prompt + "Generate with AI"; no
//                                    field controls, no clear, no edit note.
//   FILLED (a component exists)    → prompt (now labelled to edit), field
//                                    controls, "Build a new one" + "Clear".
// The built-in seeded Cards 2 layer counts as FILLED (its seed component has
// declared fields to edit), so its editor keeps working untouched. A freshly
// added HTML layer has no content, so it opens EMPTY.
function _hasComponent() {
  return !!_htmlLayerSrc;
}

// Toggle every conditional bit of chrome to match the current state, and set
// the Generate button's label so it reads "Generate with AI" when empty and
// "Update component" once something exists.
function _syncHtmlUiState() {
  const filled = _hasComponent();

  const empty    = document.getElementById('htmlEmpty');
  const editNote = document.getElementById('htmlEditNote');
  const actions  = document.getElementById('htmlActions');
  const genLabel = document.getElementById('htmlGenLabel');
  const prompt   = document.getElementById('htmlLayerPrompt');

  if (empty)    empty.style.display    = filled ? 'none' : '';
  if (editNote) editNote.style.display = filled ? '' : 'none';
  if (actions)  actions.style.display  = filled ? '' : 'none';
  if (genLabel) genLabel.textContent   = filled ? 'Update component' : 'Generate with AI';
  if (prompt)   prompt.placeholder = filled
    ? "Describe a change… e.g. 'make the price bigger and the badge gold'"
    : "Describe what you want… e.g. 'A single deal card showing a plant icon, discount badge, and price with a subtle glow effect'";
}

// Clear/refresh: wipe the current component and return the panel to its initial
// empty prompt state. This is the "start over" affordance from the redesign —
// it does NOT call the AI; it just resets the working state and re-seeds the
// iframe to empty.
export function clearHTMLLayer() {
  _htmlLayerSrc    = '';
  _htmlLayerVars   = {};
  _htmlLayerFields = [];
  _htmlTemplateId  = null;
  _persistHtml();
  _setIframeSrc('');
  renderHTMLControls([]);
  _syncHtmlUiState();
  const prompt = document.getElementById('htmlLayerPrompt');
  if (prompt) { prompt.value = ''; prompt.focus(); }
  const status = document.getElementById('htmlLayerStatus');
  if (status) { status.textContent = ''; status.style.color = ''; }
}

// "Build a new one instead": the next prompt should BUILD FRESH rather than
// edit the existing component. It keeps the current component on the canvas
// (so nothing disappears mid-thought) but arms a one-shot flag so the next
// Generate ignores edit-mode and regenerates from scratch.
let _forceFreshNextGen = false;
export function startFreshHTMLPrompt() {
  _forceFreshNextGen = true;
  const genLabel = document.getElementById('htmlGenLabel');
  if (genLabel) genLabel.textContent = 'Generate with AI';
  const note = document.getElementById('htmlEditNoteText');
  if (note) note.textContent = 'Your next prompt will build a brand-new component.';
  const prompt = document.getElementById('htmlLayerPrompt');
  if (prompt) {
    prompt.value = '';
    prompt.placeholder = "Describe what you want… e.g. 'A quote card with the quote, author name and a size of small / medium / large'";
    prompt.focus();
  }
}

// ── Shared-panel activation ──
// The single AI editor UI lives inside #htmlLayerPanel (originally inside
// #opts-cards2). activateHtmlLayer moves that one panel into the selected HTML
// layer's opts container and rebinds the pipeline to that layer, so every HTML
// layer shares the exact same component.
export function activateHtmlLayer(id) {
  const panel = document.getElementById('htmlLayerPanel');
  const target = document.getElementById('opts-' + id);
  if (!panel || !target) return;
  if (panel.parentElement !== target) target.appendChild(panel);

  _htmlLayerId = id;
  const layer = layerStore.get(id);
  // Load this layer's stored state into the working vars. Only the built-in
  // seeded 'cards2' layer falls back to the brand seed component; a freshly
  // added HTML layer opens genuinely EMPTY (prompt + Generate only), which is
  // what the redesign asks for.
  const storedContent = layer?.props?.content;
  _htmlLayerSrc    = storedContent != null ? storedContent : (id === 'cards2' ? _seedHtml() : '');
  _htmlLayerFields = (layer?.props?.fields)  || (id === 'cards2' && !storedContent ? _seedFields() : []);
  _htmlLayerVars   = { ...(layer?.props?.vars || {}) };
  _htmlTemplateId  = layer?.props?.templateId || null;

  if (_activeIframe()) {
    _setIframeSrc(_htmlLayerSrc);
  }
  // Persist the (possibly seeded) content so a freshly-added HTML layer is
  // fully described in the store even before its first generate/apply.
  _persistHtml();
  renderHTMLControls(_htmlLayerFields);
  _syncHtmlUiState();
  _mountHtmlDropdown(id);
  const status = document.getElementById('htmlLayerStatus');
  if (status) { status.textContent = ''; status.style.color = ''; }
  _forceFreshNextGen = false;   // a fresh layer selection cancels any armed fresh-build
}

// ── Restore hook for autosave / undo-redo (task: Save) ──────────────────────
// persistence.js and history.js restore a layer's AI/HTML content by calling
// window.setHtmlLayerContent(id, content, fields, vars). This loads the given
// srcdoc + declared fields + accumulated CSS-var patches back into the target
// layer's sandboxed iframe, going through the same bridge/srcdoc path as
// generate/apply (allow-scripts only, never contentDocument).
//
// The target layer may NOT be the one currently open in the shared panel, so we
// (1) always persist the content into that layer's store entry, and (2) reload
// its own iframe element directly. If the target happens to be the active layer,
// we additionally refresh the shared working state + field controls so the open
// panel reflects the restored content.
export function setHtmlLayerContent(id, content, fields, vars) {
  if (!id) return;
  const safeFields = Array.isArray(fields) ? fields.map(f => ({ ...f })) : [];
  const safeVars   = (vars && typeof vars === 'object') ? { ...vars } : {};
  const html       = content || '';

  // 1. Persist into the store so the layer is fully described (and so a later
  //    activateHtmlLayer for this id loads the restored content, not the seed).
  if (layerStore.has(id)) {
    layerStore.setProps(id, { content: html, fields: safeFields, vars: { ...safeVars } });
  }

  // 2. If this layer is the one currently bound to the shared panel, refresh the
  //    live working state + controls too so the open editor matches.
  if (id === _htmlLayerId) {
    _htmlLayerSrc    = html;
    _htmlLayerFields = safeFields;
    _htmlLayerVars   = { ...safeVars };
    _setIframeSrc(html);              // active iframe, re-asserts allow-scripts
    renderHTMLControls(_htmlLayerFields);
    _syncHtmlUiState();
    if (Object.keys(safeVars).length) applyHTMLVarPatch(safeVars);
    return;
  }

  // 3. Otherwise reload the target layer's own iframe element directly. The
  //    bridge posts 'sgg-ready' on load; we listen for it once to re-apply this
  //    layer's CSS-var patches (foreign origin — no contentDocument access).
  const iframe = LAYER_ELS[id] || document.getElementById('layer' + id[0].toUpperCase() + id.slice(1));
  if (!iframe) return;
  if (Object.keys(safeVars).length) {
    const onReady = (e) => {
      if (e?.source === iframe.contentWindow && e?.data?.type === 'sgg-ready') {
        _postToIframeEl(iframe, { type: 'patch-vars', vars: safeVars });
        window.removeEventListener('message', onReady);
      }
    };
    window.addEventListener('message', onReady);
  }
  _setIframeSrcOn(iframe, html);
}

// Self-executing setup on load.
export function initAiHtmlLayer() {
  // Expose the restore hook globally so persistence.js / history.js (which own
  // their own files) can call it without importing this module.
  window.setHtmlLayerContent = setHtmlLayerContent;

  // Re-apply accumulated CSS-var patches whenever any sandboxed iframe finishes
  // (re)loading and announces itself. The iframe is a foreign origin now, so we
  // rely on its bootstrap posting 'sgg-ready' rather than a same-origin load
  // handler that reads contentDocument.
  window.addEventListener('message', e => {
    if (e?.data?.type === 'sgg-ready') _reapplyVars();
  });

  // Surface field selector-misses reported by the iframe bridge.
  window.addEventListener('message', _onSetFieldResult);

  // Seed initial iframe content + field controls from the active brand's seed
  // component (declared once in the manifest, not hardcoded here).
  const iframe = document.getElementById('layerCards2');
  if (iframe) {
    _htmlLayerSrc = _seedHtml();
    _setIframeSrc(_htmlLayerSrc);
    _htmlLayerFields = _seedFields();
    renderHTMLControls(_htmlLayerFields);
    _persistHtml();
    renderHistoryChips();
    _syncHtmlUiState();   // cards2 has a seed component → panel opens in FILLED state
  }

  // Keep the routing source in sync with Settings — the source picker lives
  // there only (js/settings-panel.js), so this is the sole way _htmlSource
  // stays current when it's changed while this layer isn't being (re)activated.
  settings.onChange(service => {
    if (service === 'sourceMode') {
      _htmlSource = settings.getSourceMode();
      if (_htmlSource === 'local') checkLocalProxy();
    }
  });

  // Allow Enter in prompt textarea to submit (Shift+Enter for newline)
  document.getElementById('htmlLayerPrompt')?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); generateHTMLLayer(); }
  });
}
