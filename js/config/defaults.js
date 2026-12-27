// Deal-card seed data + token list, now DERIVED FROM THE ACTIVE BRAND.
//
// These used to be hardcoded values. They are now read from the active
// brand's manifest via js/brand.js (the token list is the brand's logo ids; the
// four seed cards are the primary template's `cards` layer data). The exported
// names and shapes are unchanged so every consumer (render-defaults.js,
// ai-html-layer.js) keeps working, but the values now swap with the brand.
//
// See brands/SCHEMA.md and brands/<id>/brand.json for where these live.
import { getTokens, getDefaultCards } from '../brand.js';

// ── Token list (every TOKEN <select>): the active brand's logo ids ──
export const TOKENS = getTokens();

// ── Default deal-card data: the primary template's seed cards ──
export const DEFAULT_CARDS = getDefaultCards();
