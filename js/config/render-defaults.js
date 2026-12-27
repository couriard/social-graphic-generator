// Renders DEFAULT_CARDS + TOKENS from js/config/defaults.js into the three
// places that used to hardcode this data separately: the canvas seed cards
// (#layerCards), the Options-panel card editors (#opts-cards), and the
// AI-HTML-layer token <select>s share the same TOKENS list via ai-html-layer.js.
//
// Changing js/config/defaults.js is now the only edit needed to update the
// canvas, the options panel, and every token dropdown.
import { TOKENS, DEFAULT_CARDS } from './defaults.js';
import { getLogoPath, getCardLabels } from '../brand.js';
import { layerStore } from '../state.js';

// Field names on the cards come from the active brand (see getCardLabels).
const L = getCardLabels();

function tokenOptionsHTML(selectedToken) {
  return TOKENS.map(t =>
    `<option value="${t}"${t === selectedToken ? ' selected' : ''}>${t}</option>`
  ).join('\n');
}

// ── Canvas seed cards (inside #layerCards) ──
function renderCanvasCards() {
  const container = document.getElementById('layerCards');
  if (!container) return;
  container.innerHTML = DEFAULT_CARDS.map((c, i) => {
    const n = i + 1;
    return `
        <div class="card">
          <div class="token-wrap">
            <div class="token-icon"><img id="c${n}-logo" src="${getLogoPath(c.token)}" alt=""></div>
            <span class="deal-id" id="c${n}-id">#${c.id}</span>
          </div>
          <div class="card-divider"></div>
          <div class="card-data">
            <div class="data-col"><span class="data-label">${L.discount}</span><div class="data-value"><span id="c${n}-discount">${c.discount}</span><span class="unit">%</span></div></div>
            <div class="data-col"><span class="data-label">${L.locked}</span><div class="data-value" id="c${n}-locked">${c.locked}</div></div>
            <div class="data-col"><span class="data-label">${L.price}</span><div class="data-value"><span class="unit">${L.currency}</span><span id="c${n}-price">${c.price}</span></div></div>
          </div>
        </div>`;
  }).join('\n');
}

// ── Options-panel card editors (inside #opts-cards) ──
function renderOptionsCards() {
  const container = document.getElementById('opts-cards');
  if (!container) return;
  // Opacity row (matches every other layer panel; wired to the shared
  // setLayerOpacity for the 'cards' layer). Prepended before the card editors.
  const opacityRow = `
      <div class="opacity-row" id="opacity-row-cards">
        <div class="field-row">
          <label for="opacity-input-cards">Opacity</label>
          <span class="opacity-val" id="opacity-val-cards">100%</span>
        </div>
        <input type="range" id="opacity-input-cards" min="0" max="100" value="100"
               oninput="setLayerOpacity('cards', this.value)"
               style="width:100%; accent-color: rgba(14,165,233,0.9); margin: 4px 0 12px;">
      </div>`;
  container.innerHTML = opacityRow + DEFAULT_CARDS.map((c, i) => {
    const n = i + 1;
    return `
      <div class="section-label">Card ${n}</div>
      <div class="card-block">
        <div class="field-row full"><div class="field-wrap">
          <label>${L.item}</label>
          <select onchange="setToken(${n},this.value)">
            ${tokenOptionsHTML(c.token)}
          </select>
        </div></div>
        <div class="field-row">
          <div class="field-wrap"><label>${L.id}</label><input type="text" value="${c.id}" oninput="setField(${n},'id',this.value)"></div>
          <div class="field-wrap"><label>${L.discount} %</label><input type="text" value="${c.discount}" oninput="setField(${n},'discount',this.value)"></div>
        </div>
        <div class="field-row">
          <div class="field-wrap"><label>${L.locked}</label><input type="text" value="${c.locked}" oninput="setField(${n},'locked',this.value)"></div>
          <div class="field-wrap"><label>${L.price} ${L.currency}</label><input type="text" value="${c.price}" oninput="setField(${n},'price',this.value)"></div>
        </div>
      </div>`;
  }).join('\n');
}

// Seed the 'cards' HTML-layer store props with the default card data so the
// composition is fully serialisable from the start. Called after the store is
// hydrated (see app.js ordering).
function seedCardStore() {
  if (layerStore.has('cards')) {
    layerStore.setProps('cards', { cards: DEFAULT_CARDS.map(c => ({ ...c })) });
  }
}

export function renderDefaultCardData() {
  renderCanvasCards();
  renderOptionsCards();
  seedCardStore();
}
