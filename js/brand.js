// Brand loader + active-brand API.
//
// This is the single place the app learns "which brand am I, and what are its
// values?". Everything brand-specific (palette, fonts, logos, default cards,
// asset paths, the AI prompt's brand context, reusable components) is read from
// the active brand's manifest through the accessors below — never hardcoded in
// feature modules. See brands/SCHEMA.md for the manifest contract.
//
// WHY TOP-LEVEL AWAIT: the manifest is a JSON file fetched at runtime, but the
// rest of the app (js/app.js and the config modules it pulls in) initialises
// synchronously and expects brand values to already be present. A top-level
// await here makes every module that imports brand.js — and therefore app.js's
// whole init sequence — wait for the manifest to load before running. That
// keeps the downstream code synchronous and unchanged: no async plumbing had to
// be threaded through app.js. The app is served over http and loaded as an ES
// module, so this is well supported.
import { STORAGE_KEYS } from './config/storage-keys.js';

const SCHEMA_VERSION = 1;

// Component HTML cache (id → html string). Declared here (before startup) so the
// overlay merge can seed it with saved components' inline HTML.
const _componentHtmlCache = {};

// ── Low-level fetch helpers ────────────────────────────────────────────────
async function _fetchJSON(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`[brand] ${url} → HTTP ${res.status}`);
  return res.json();
}

async function _loadRegistry() {
  try {
    const reg = await _fetchJSON('brands/index.json');
    if (Array.isArray(reg?.brands) && reg.brands.length) return reg;
  } catch (e) {
    console.warn('[brand] brands/index.json missing or unreadable, falling back to fernway', e);
  }
  return { brands: ['fernway'] };
}

function _resolveActiveBrandId(registry) {
  let stored = null;
  try { stored = localStorage.getItem(STORAGE_KEYS.activeBrand); } catch { /* private mode */ }
  if (stored && registry.brands.includes(stored)) return stored;
  return registry.brands[0];
}

async function _loadManifest(id) {
  const m = await _fetchJSON(`brands/${id}/brand.json`);
  if (typeof m.version !== 'number') throw new Error(`[brand] "${id}" manifest has no numeric version`);
  if (m.version > SCHEMA_VERSION) {
    throw new Error(`[brand] "${id}" needs schema v${m.version} but this app supports v${SCHEMA_VERSION}`);
  }
  if (m.id !== id) console.warn(`[brand] folder "${id}" does not match manifest id "${m.id}"`);
  return m;
}

// ── Runtime overlay store (SCHEMA.md §2): IndexedDB `sgg-brands` ─────────────
// The browser cannot write into brands/ on disk, so anything created in-app
// (here: AI components saved to the library) lives in IndexedDB, keyed by brand
// id, as a partial manifest. At load it is merged over the file manifest.
const _OVERLAY_DB = 'sgg-brands';
// v2 adds the `assets` object store (SCHEMA.md §2.1) for uploaded image blobs,
// referenced from overlay entries via the idb://<key> pseudo-scheme.
const _OVERLAY_DB_VERSION = 2;
const _OVERLAY_STORE = 'overlays';
const _ASSET_STORE   = 'assets';

function _openOverlayDB() {
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(_OVERLAY_DB, _OVERLAY_DB_VERSION); }
    catch (e) { return reject(e); }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(_OVERLAY_STORE)) db.createObjectStore(_OVERLAY_STORE);
      // Binary blobs for uploaded assets (backgrounds/overlays/headers/footers),
      // keyed by a generated id; overlay entries reference them as idb://<key>.
      if (!db.objectStoreNames.contains(_ASSET_STORE)) db.createObjectStore(_ASSET_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function _readOverlay(brandId) {
  try {
    const db = await _openOverlayDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(_OVERLAY_STORE, 'readonly');
      const rq = tx.objectStore(_OVERLAY_STORE).get(brandId);
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror   = () => reject(rq.error);
    });
  } catch (e) {
    console.warn('[brand] overlay read failed (in-memory only this session)', e);
    return null;
  }
}

async function _writeOverlay(brandId, overlay) {
  const db = await _openOverlayDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(_OVERLAY_STORE, 'readwrite');
    tx.objectStore(_OVERLAY_STORE).put(overlay, brandId);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

// ── Asset blob store (idb://<key>) ──────────────────────────────────────────
let _assetSeq = 0;
function _newAssetKey() { return `a${Date.now().toString(36)}${(_assetSeq++).toString(36)}`; }

async function _putAsset(key, blob) {
  const db = await _openOverlayDB();
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(_ASSET_STORE, 'readwrite'); }
    catch (e) { return reject(e); }
    tx.objectStore(_ASSET_STORE).put(blob, key);
    tx.oncomplete = () => resolve(key);
    tx.onerror    = () => reject(tx.error);
    tx.onabort    = () => reject(tx.error || new Error('asset put aborted'));
  });
}

async function _getAsset(key) {
  try {
    const db = await _openOverlayDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(_ASSET_STORE, 'readonly');
      const rq = tx.objectStore(_ASSET_STORE).get(key);
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror   = () => reject(rq.error);
    });
  } catch { return null; }
}

async function _deleteAsset(key) {
  try {
    const db = await _openOverlayDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(_ASSET_STORE, 'readwrite');
      tx.objectStore(_ASSET_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror    = () => reject(tx.error);
    });
  } catch { /* best-effort */ }
}

// idb://<key> → object URL, resolved once at load and cached so resolvePath()
// can stay synchronous (the rest of the app resolves paths synchronously).
const _idbUrlCache = {};   // 'idb://key' → objectURL

// ── Load the active brand (blocks the module graph until ready) ────────────
const _registry = await _loadRegistry();
let _brandId    = _resolveActiveBrandId(_registry);
let _brand;
try {
  _brand = await _loadManifest(_brandId);
} catch (err) {
  console.error(err);
  // Last-resort fallback so the app still boots with a describable error state.
  if (_brandId !== _registry.brands[0]) {
    _brandId = _registry.brands[0];
    _brand = await _loadManifest(_brandId);
  } else {
    throw err;
  }
}

// Merge the runtime overlay over the file manifest (SCHEMA.md §2.2), entry by
// entry on `id` within each library group. Overlay entries replace file entries
// of the same id (rename / re-thumb / archive), new ids append, and tombstones
// ({id, deleted:true}) drop the file entry. Components additionally seed their
// inline HTML into the cache.
let _overlay = await _readOverlay(_brandId);

function _mergeGroup(group, overlayEntries) {
  _brand.library = _brand.library || {};
  const fileEntries = _brand.library[group] || [];
  const byId = new Map(fileEntries.map(e => [e.id, { ...e }]));
  const appended = [];
  (overlayEntries || []).forEach(o => {
    if (group === 'components' && o.html) _componentHtmlCache[o.id] = o.html;
    if (o.deleted) { byId.delete(o.id); return; }          // tombstone
    if (byId.has(o.id)) byId.set(o.id, { ...byId.get(o.id), ...o });  // overlay wins per-field
    else appended.push(o);                                  // new in-app entry
  });
  // Preserve file order, then appended overlay entries, minus tombstoned ones.
  const ordered = fileEntries.filter(e => byId.has(e.id)).map(e => byId.get(e.id));
  _brand.library[group] = ordered.concat(appended);
}

// Same entry-by-id merge as _mergeGroup, but for sections authored at the
// manifest TOP LEVEL rather than under `library` — textStyles (SCHEMA.md
// §4.6) and logos (SCHEMA.md §4.4) are the two. Kept as a separate function
// (rather than generalising _mergeGroup) so the `library` merge above stays
// unchanged and easy to diff against SCHEMA.md.
function _mergeTopLevel(key, overlayEntries) {
  const fileEntries = _brand[key] || [];
  const byId = new Map(fileEntries.map(e => [e.id, { ...e }]));
  const appended = [];
  (overlayEntries || []).forEach(o => {
    if (o.deleted) { byId.delete(o.id); return; }
    if (byId.has(o.id)) byId.set(o.id, { ...byId.get(o.id), ...o });
    else appended.push(o);
  });
  const ordered = fileEntries.filter(e => byId.has(e.id)).map(e => byId.get(e.id));
  _brand[key] = ordered.concat(appended);
}

if (_overlay?.library) {
  // Fold any legacy-group overlay entries (backgrounds/overlays/headers/footers
  // saved by a build before the image merge) into the unified `image` list,
  // stamping the role from the group so the derive step below places them right.
  ['backgrounds', 'overlays', 'headers', 'footers'].forEach(g => {
    const arr = _overlay.library[g];
    if (!Array.isArray(arr) || !arr.length) return;
    _overlay.library.image = _overlay.library.image || [];
    const role = { backgrounds: 'background', overlays: 'overlay', headers: 'header', footers: 'footer' }[g];
    arr.forEach(e => _overlay.library.image.push(e.role ? e : { ...e, role }));
    delete _overlay.library[g];
  });
  Object.keys(_overlay.library).forEach(group => _mergeGroup(group, _overlay.library[group]));
}
// Top-level sections (not under `library`) get the same overlay merge.
if (_overlay?.textStyles) _mergeTopLevel('textStyles', _overlay.textStyles);
if (_overlay?.logos) _mergeTopLevel('logos', _overlay.logos);
// extrasGroups (SCHEMA.md §4.9): user-created asset-group registry, merged the
// same way as logos/textStyles. Its ITEMS live under library.<groupId> and are
// merged generically above (they need no special-casing here).
if (_overlay?.extrasGroups) _mergeTopLevel('extrasGroups', _overlay.extrasGroups);
// extraFonts (SCHEMA.md §4.3.1): Google Fonts a user browsed and added to this
// brand via the Brand Manager's Fonts tab. File-authored
// brands may also ship a starting extraFonts list; overlay entries merge over
// it the same way as every other top-level array section above.
if (_overlay?.extraFonts) _mergeTopLevel('extraFonts', _overlay.extraFonts);

// ── Unified image list ⇆ legacy image sections (SCHEMA.md §4.5) ──────────────
// As of schema v1 the four image categories (backgrounds, overlays, headers,
// footers) are authored as ONE `library.image` list; each entry carries an
// optional `role` ("background"|"overlay"|"header"|"footer") so full-canvas
// images stay distinguishable where a layer needs them, without there being a
// separate type. Consumers that predate the merge still read the four group
// keys (getLibrarySection('headers') etc.) and templates still reference
// `section: "headers"`, so the loader DERIVES those groups from `image` after
// every merge/mutation. This keeps one source of truth (the `image` list) while
// the app's existing image-layer/pickers/brand-manager code keeps working
// unchanged. Colour/gradient backgrounds live in the same list, discriminated
// by `kind` exactly as before.
const IMAGE_ROLE_GROUPS = ['backgrounds', 'overlays', 'headers', 'footers'];
const _ROLE_OF_GROUP = { backgrounds: 'background', overlays: 'overlay', headers: 'header', footers: 'footer' };
const _GROUP_OF_ROLE = { background: 'backgrounds', overlay: 'overlays', header: 'headers', footer: 'footers' };

// Rebuild the four legacy group arrays as filtered views of library.image.
// backgrounds keeps colour/gradient presets (role default 'background');
// entries with no role fall through to backgrounds so nothing is ever dropped.
function _deriveImageGroups() {
  _brand.library = _brand.library || {};
  const all = _brand.library.image || [];
  IMAGE_ROLE_GROUPS.forEach(g => { _brand.library[g] = []; });
  all.forEach(e => {
    const group = _GROUP_OF_ROLE[e.role] || 'backgrounds';
    _brand.library[group].push(e);
  });
}
_deriveImageGroups();

// Pre-resolve every idb:// asset reference now in the merged library into an
// object URL, so resolvePath() (sync) can look it up. Runs inside the load
// await, so pickers seeded at app init already have real URLs.
async function _preResolveIdbAssets() {
  const lib = _brand.library || {};
  const refs = new Set();
  Object.values(lib).forEach(entries => {
    (entries || []).forEach(e => {
      [e.file, e.thumb].forEach(p => { if (typeof p === 'string' && p.startsWith('idb://')) refs.add(p); });
    });
  });
  for (const ref of refs) {
    const key = ref.slice('idb://'.length);
    const blob = await _getAsset(key);
    if (blob) _idbUrlCache[ref] = URL.createObjectURL(blob);
  }
}
await _preResolveIdbAssets();

// ── Path resolution (SCHEMA.md §3) ─────────────────────────────────────────
export function resolvePath(path) {
  if (!path) return path;
  if (/^(https?:|data:|blob:)/i.test(path)) return path;   // absolute / inline — pass through
  if (path.startsWith('idb://')) return _idbUrlCache[path] || '';  // overlay blob → object URL
  return `brands/${_brandId}/${path.replace(/^\/+/, '')}`;
}

// ── Identity ────────────────────────────────────────────────────────────────
export function activeBrandId()  { return _brandId; }
export function brandRegistry()  { return _registry.brands.slice(); }
export function getBrand()       { return _brand; }

// Persist a new active brand id. The whole app derives brand values at import
// time (top-level await above), so callers reload the page to apply the switch;
// this only records the choice. Returns true if the id is a known brand.
export function setActiveBrand(id) {
  if (!_registry.brands.includes(id)) return false;
  try { localStorage.setItem(STORAGE_KEYS.activeBrand, id); } catch { /* private mode */ }
  return true;
}

// The merged (file + overlay) manifest as a pretty JSON string, for the Brand
// Manager's "Export brand" download. idb://<key> references (uploaded assets)
// are rewritten to the conventional relative path they should live at once the
// user commits them (SCHEMA.md §2.4); the referenced blobs are offered
// separately via exportBrandAssets().
function _slug(s) {
  return String(s || 'asset').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'asset';
}
function _rewriteIdbRefs(brand) {
  const clone = JSON.parse(JSON.stringify(brand));
  const lib = clone.library || {};
  // The backgrounds/overlays/headers/footers arrays are derived views of the
  // unified `image` list (see _deriveImageGroups); they must not be persisted or
  // exported as separate authored sections. Drop them so the exported manifest
  // carries the single `image` list that is the source of truth.
  IMAGE_ROLE_GROUPS.forEach(g => { delete lib[g]; });
  Object.values(lib).forEach(entries => {
    (entries || []).forEach(e => {
      if (typeof e.file === 'string' && e.file.startsWith('idb://')) e.file = `assets/${_slug(e.name || e.id)}.png`;
      if (typeof e.thumb === 'string' && e.thumb.startsWith('idb://')) e.thumb = `thumbs/${_slug(e.name || e.id)}.png`;
    });
  });
  return clone;
}
export function exportManifestJSON() {
  return JSON.stringify(_rewriteIdbRefs(_brand), null, 2);
}

// The uploaded asset blobs to download alongside the exported brand.json, each
// with the relative path it should be saved to (matching _rewriteIdbRefs).
export async function exportBrandAssets() {
  const out = [];
  const lib = _brand.library || {};
  // Iterate canonical stores only; the derived image groups share entry object
  // references with `image`, so including them would double-count each blob.
  const canonicalKeys = Object.keys(lib).filter(k => !IMAGE_ROLE_GROUPS.includes(k));
  for (const key of canonicalKeys) {
    const entries = lib[key];
    for (const e of (entries || [])) {
      if (typeof e.file === 'string' && e.file.startsWith('idb://')) {
        const blob = await _getAsset(e.file.slice('idb://'.length));
        if (blob) out.push({ path: `assets/${_slug(e.name || e.id)}.png`, blob });
      }
    }
  }
  return out;
}
export function brandName()      { return _brand.name || _brandId; }
export function brandDisplayName(){ return _brand.displayName || _brand.name || _brandId; }
export function brandDescription(){ return _brand.description || ''; }

// ── AI generation context (SCHEMA.md §4.8) ──────────────────────────────────
// One-line brand identity for the prompt's `Brand:` line.
export function aiBrandLine() {
  const ai = _brand.ai || {};
  if (ai.brandLine) return ai.brandLine;
  const dn = brandDisplayName();
  const desc = brandDescription();
  return desc ? `${dn} — ${desc}` : dn;
}
// Brand-specific extra rule lines appended to the prompt (never the response
// contract — that stays brand-independent in code).
export function aiExtraRules() { return (_brand.ai && _brand.ai.extraRules) || []; }

// ── Palette / fonts ──────────────────────────────────────────────────────────
export function getPalette() { return _brand.palette || {}; }
export function getFonts()   { return _brand.fonts || {}; }
export function primaryFont() { return (_brand.fonts && _brand.fonts.primary) || null; }

// ── Logos (SCHEMA.md §4.4) ───────────────────────────────────────────────────
export function getLogos()      { return _brand.logos || []; }
export function getTokens()     { return (_brand.logos || []).map(l => l.id); }
export function getLogo(id)     { return (_brand.logos || []).find(l => l.id === id) || null; }
export function getLogoPath(id) { const l = getLogo(id); return l ? resolvePath(l.file) : ''; }

// ── Text styles (SCHEMA.md §4.6) ─────────────────────────────────────────────
export function getTextStyles()  { return _brand.textStyles || []; }

// ── Library sections ─────────────────────────────────────────────────────────
export function getLibrary()     { return _brand.library || {}; }
export function getLibrarySection(group) { return (_brand.library && _brand.library[group]) || []; }
export function getComponents()  { return (_brand.library && _brand.library.components) || []; }
export function getComponent(id) { return getComponents().find(c => c.id === id) || null; }

// ── Library asset mutations (SCHEMA.md §2.2 / §4.5) ─────────────────────────
// All mutations write to the runtime overlay (IndexedDB) AND reflect into the
// live in-memory manifest so the change is visible this session with no reload.
// Uploaded image bytes go to the asset store, referenced as idb://<key>.

async function _overlayFor() {
  const o = _overlay || (await _readOverlay(_brandId)) || { version: SCHEMA_VERSION, id: _brandId, library: {} };
  o.library = o.library || {};
  _overlay = o;
  return o;
}
// Normalise a caller-supplied group name. The four legacy image groups
// (backgrounds/overlays/headers/footers) are stored in the single `image` list
// with a `role`; other groups (components) store under their own key. Returns
// { store, role } where `store` is the real overlay/manifest array key and
// `role` is stamped onto image entries so _deriveImageGroups() can re-split.
function _normGroup(group) {
  if (group in _ROLE_OF_GROUP) return { store: 'image', role: _ROLE_OF_GROUP[group] };
  if (group === 'image') return { store: 'image', role: null };
  return { store: group, role: null };
}

function _liveGroup(group) {
  const { store } = _normGroup(group);
  _brand.library = _brand.library || {};
  _brand.library[store] = _brand.library[store] || [];
  return _brand.library[store];
}

// Upload one image File into a library group. Returns the new entry, or null on
// a persistence failure (caller warns; the entry is not added if bytes fail).
export async function addLibraryAsset(group, file, name, extra = {}) {
  const { store, role } = _normGroup(group);
  const key = _newAssetKey();
  try {
    await _putAsset(key, file);
  } catch (e) {
    console.warn('[brand] asset upload failed (not saved)', e);
    return null;
  }
  const ref = `idb://${key}`;
  _idbUrlCache[ref] = URL.createObjectURL(file);
  const entry = {
    id: 'u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    name: (name || file.name.replace(/\.[^.]+$/, '') || 'Untitled').trim(),
    file: ref,
    // Uploaded images into the merged list are always bitmap images (kind:image);
    // the role keeps them sorted into the right derived group for legacy pickers.
    ...(store === 'image' ? { kind: 'image', ...(role ? { role } : {}) } : {}),
    // Extra fields a caller wants stamped onto the entry (e.g. an image
    // template's saved `fit` — see js/templates.js saveTemplate('image', …)).
    ...extra,
  };
  const overlay = await _overlayFor();
  overlay.library[store] = overlay.library[store] || [];
  overlay.library[store].push(entry);
  await _writeOverlay(_brandId, overlay);
  _liveGroup(store).push(entry);
  if (store === 'image') _deriveImageGroups();
  return entry;
}

// Rename an entry (file-based or overlay-created). File entries get an overlay
// record carrying the new name; overlay entries are updated in place.
export async function renameLibraryEntry(group, id, name) {
  const trimmed = (name || '').trim();
  if (!trimmed) return false;
  await _patchEntry(group, id, { name: trimmed });
  return true;
}

// Archive / restore (SCHEMA.md §2.2: not deletion — hidden from pickers, shown
// in the Manager, restorable).
export async function setLibraryEntryArchived(group, id, archived) {
  await _patchEntry(group, id, { archived: !!archived });
  return true;
}

// Shared: apply a partial patch to an entry, persisting an overlay record.
async function _patchEntry(group, id, patch) {
  const { store, role } = _normGroup(group);
  const overlay = await _overlayFor();
  overlay.library[store] = overlay.library[store] || [];
  const oi = overlay.library[store].findIndex(e => e.id === id);
  if (oi >= 0) {
    overlay.library[store][oi] = { ...overlay.library[store][oi], ...patch };
  } else {
    // File-based entry: record a partial overlay entry carrying just id + patch.
    // Stamp the role for image entries so the overlay record derives correctly.
    overlay.library[store].push({ id, ...(store === 'image' && role ? { role } : {}), ...patch });
  }
  await _writeOverlay(_brandId, overlay);
  // Reflect into the live manifest.
  const live = _liveGroup(store);
  const li = live.findIndex(e => e.id === id);
  if (li >= 0) live[li] = { ...live[li], ...patch };
  if (store === 'image') _deriveImageGroups();
}

// Delete an entry. An overlay-created entry (u- id, idb:// file) is removed
// outright along with its blob; a file-based entry gets a tombstone so the
// loader drops it (the file on disk can't be removed at runtime).
export async function deleteLibraryEntry(group, id) {
  const { store } = _normGroup(group);
  const overlay = await _overlayFor();
  overlay.library[store] = overlay.library[store] || [];
  const oi = overlay.library[store].findIndex(e => e.id === id);
  const overlayEntry = oi >= 0 ? overlay.library[store][oi] : null;
  const isOverlayCreated = /^u-/.test(id);

  if (isOverlayCreated) {
    // Free its blob if it references one.
    const ref = overlayEntry?.file;
    if (typeof ref === 'string' && ref.startsWith('idb://')) {
      await _deleteAsset(ref.slice('idb://'.length));
      const url = _idbUrlCache[ref];
      if (url) { URL.revokeObjectURL(url); delete _idbUrlCache[ref]; }
    }
    if (oi >= 0) overlay.library[store].splice(oi, 1);
  } else {
    // File-based: tombstone it (replace any existing overlay record).
    if (oi >= 0) overlay.library[store][oi] = { id, deleted: true };
    else overlay.library[store].push({ id, deleted: true });
  }
  await _writeOverlay(_brandId, overlay);
  // Reflect into the live manifest.
  const live = _liveGroup(store);
  const li = live.findIndex(e => e.id === id);
  if (li >= 0) live.splice(li, 1);
  if (store === 'image') _deriveImageGroups();
}

// ── Top-level entry mutations (text styles, logos) ──────────────────────────
// textStyles and logos are authored at the manifest top level, not under
// `library` (SCHEMA.md §4.4/§4.6), so they need their own overlay-backed
// patch/delete pair rather than the `_liveGroup`-based helpers above, which
// only ever read/write `_brand.library[...]`. Same rules: overlay wins per
// field, `u-` ids are removed outright, file-authored ids get a tombstone.
async function _patchTopLevel(key, id, patch) {
  const overlay = await _overlayFor();
  overlay[key] = overlay[key] || [];
  const oi = overlay[key].findIndex(e => e.id === id);
  if (oi >= 0) overlay[key][oi] = { ...overlay[key][oi], ...patch };
  else overlay[key].push({ id, ...patch });
  await _writeOverlay(_brandId, overlay);
  _brand[key] = _brand[key] || [];
  const li = _brand[key].findIndex(e => e.id === id);
  if (li >= 0) _brand[key][li] = { ..._brand[key][li], ...patch };
}

async function _deleteTopLevel(key, id) {
  const overlay = await _overlayFor();
  overlay[key] = overlay[key] || [];
  const oi = overlay[key].findIndex(e => e.id === id);
  const isOverlayCreated = /^u-/.test(id);
  if (isOverlayCreated) {
    if (oi >= 0) overlay[key].splice(oi, 1);
  } else {
    if (oi >= 0) overlay[key][oi] = { id, deleted: true };
    else overlay[key].push({ id, deleted: true });
  }
  await _writeOverlay(_brandId, overlay);
  _brand[key] = _brand[key] || [];
  const li = _brand[key].findIndex(e => e.id === id);
  if (li >= 0) _brand[key].splice(li, 1);
}

// Rename / delete a text style (SCHEMA.md §4.6). Extends the rename/delete
// affordance that used to exist for images only to every brand asset type
// (hover rename and delete on every tile).
export async function renameTextStyle(id, name) {
  const trimmed = (name || '').trim();
  if (!trimmed) return false;
  await _patchTopLevel('textStyles', id, { name: trimmed });
  return true;
}
export async function deleteTextStyle(id) { await _deleteTopLevel('textStyles', id); }

// Rename / delete a logo (SCHEMA.md §4.4). Logos carry a `label`, not `name`.
export async function renameLogo(id, label) {
  const trimmed = (label || '').trim();
  if (!trimmed) return false;
  await _patchTopLevel('logos', id, { label: trimmed });
  return true;
}
export async function deleteLogo(id) { await _deleteTopLevel('logos', id); }

// ── Extra fonts (Google Fonts browsed + added via the Brand Manager) ─────────────────────────────────────────────────────────────
// A brand-authored `fonts.primary`/`fonts.mono` stays file-only (SCHEMA.md
// §4.3, unchanged); extraFonts is a SEPARATE, additive top-level array for
// fonts the user picks at runtime — same overlay-backed pattern as logos/
// extrasGroups above (_patchTopLevel/_deleteTopLevel are section-name-
// agnostic, so no new storage mechanism). Each entry: { id, family, weight,
// source }, `source` a Google Fonts CSS2 stylesheet URL exactly like
// fonts.primary.source, so it loads through the same injectBrandAssets() path.
export function getExtraFonts() { return _brand.extraFonts || []; }

function _googleFontsCssUrl(family) {
  const encoded = encodeURIComponent(family).replace(/%20/g, '+');
  return `https://fonts.googleapis.com/css2?family=${encoded}:wght@100;200;300;400;500;600;700;800;900&display=swap`;
}

// Add a browsed Google Font to the active brand. `source` is derived here
// (not passed in) so every caller gets the same weight range regardless of
// which single weight the picker's preview happened to show.
export async function addExtraFont({ family, weight } = {}) {
  const trimmed = (family || '').trim();
  if (!trimmed) throw new Error('[brand] a font needs a family name');
  const entry = {
    id: 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    family: trimmed,
    weight: Number(weight) || 400,
    source: _googleFontsCssUrl(trimmed),
  };
  const overlay = await _overlayFor();
  overlay.extraFonts = overlay.extraFonts || [];
  overlay.extraFonts.push(entry);
  await _writeOverlay(_brandId, overlay);
  _brand.extraFonts = _brand.extraFonts || [];
  _brand.extraFonts.push(entry);
  // Load it immediately so it renders without a reload (mirrors the file-authored
  // font injection injectBrandAssets() already does at boot/brand-switch).
  _injectLink('stylesheet', entry.source, 'font-extra-' + entry.id);
  return entry;
}

export async function deleteExtraFont(id) {
  const link = document.head.querySelector(`link[data-brand-asset="font-extra-${id}"]`);
  if (link) link.remove();
  await _deleteTopLevel('extraFonts', id);
}

// ── Extras groups (SCHEMA.md §4.9) ──────────────────────────────────────────
// User-created asset pools beyond the fixed sections (image/colourTemplates/
// videoTemplates/components), surfaced in the Brand Manager's Extras tab and
// consumable by an HTML component field via optionsFrom:"<groupId>" — this
// generalises the existing optionsFrom:"logos" special case (see
// js/ai-html-layer.js _optionListFor) to any group a user creates.
//
// A group's own metadata (id/label/description) lives at the manifest TOP
// LEVEL, merged like logos/textStyles (see _mergeTopLevel above). Its ITEMS
// are ordinary library entries stored under library.<groupId> — ImageEntry
// objects using the exact same addLibraryAsset/deleteLibraryEntry/
// renameLibraryEntry primitives as every other library section, so no new
// storage mechanism and no change needed to optionsFrom resolution (it already
// reads any library section generically via getLibrarySection).
const _RESERVED_GROUP_IDS = new Set([
  'image', 'colourTemplates', 'videoTemplates', 'components', 'textStyles',
  'logos', 'extrasGroups', 'backgrounds', 'overlays', 'headers', 'footers',
]);

// Derive a stable id from the label, avoiding collision with a reserved
// section key or an existing group id. Generated once at creation time (not
// re-derived on rename), same convention as every other id in this app.
function _slugifyGroupId(label) {
  const base = String(label || 'group').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'group';
  const taken = new Set([..._RESERVED_GROUP_IDS, ...((_brand.extrasGroups || []).map(g => g.id))]);
  let id = base, n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

export function getExtrasGroups() { return _brand.extrasGroups || []; }
export function getExtrasGroup(id) { return getExtrasGroups().find(g => g.id === id) || null; }

// Create a new group. `description` is free text recorded for future
// AI-assisted generation of the group's contents — nothing reads it yet (no
// image-generation pipeline exists in this app, only HTML generation), so it
// is display-only today; upload is the reliable way to populate a group.
// Returns the stored { id, label, description } entry.
export async function addExtrasGroup({ label, description } = {}) {
  const trimmed = (label || '').trim();
  if (!trimmed) throw new Error('[brand] a group needs a name');
  const id = _slugifyGroupId(trimmed);
  const entry = { id, label: trimmed, description: (description || '').trim() };
  const overlay = await _overlayFor();
  overlay.extrasGroups = overlay.extrasGroups || [];
  overlay.extrasGroups.push(entry);
  await _writeOverlay(_brandId, overlay);
  _brand.extrasGroups = _brand.extrasGroups || [];
  _brand.extrasGroups.push(entry);
  return entry;
}

export async function renameExtrasGroup(id, label) {
  const trimmed = (label || '').trim();
  if (!trimmed) return false;
  await _patchTopLevel('extrasGroups', id, { label: trimmed });
  return true;
}

// Delete a group AND every item inside it (frees any uploaded blobs via the
// existing per-item delete path) before removing/tombstoning the group's own
// registry entry. Without this the group's items would become orphaned —
// still stored, but unreachable from any UI once the registry entry is gone.
export async function deleteExtrasGroup(id) {
  const items = getLibrarySection(id);
  for (const item of items) await deleteLibraryEntry(id, item.id);
  await _deleteTopLevel('extrasGroups', id);
}

// Component HTML lives in a separate file (or inline `html` for overlay-created
// entries). Fetch-and-cache so a component can be inserted without re-fetching.
export async function loadComponentHtml(id) {
  if (id in _componentHtmlCache) return _componentHtmlCache[id];
  const c = getComponent(id);
  if (!c) return null;
  let html = c.html || null;
  if (!html && c.file) {
    try {
      const res = await fetch(resolvePath(c.file), { cache: 'no-cache' });
      html = res.ok ? await res.text() : null;
    } catch (e) {
      console.warn(`[brand] could not load component "${id}" from ${c.file}`, e);
    }
  }
  _componentHtmlCache[id] = html;
  return html;
}
// Synchronous read of an already-loaded component's HTML (null until loaded).
export function getComponentHtml(id) { return _componentHtmlCache[id] || null; }

// ── Save an AI-authored component into the brand library (SCHEMA.md §4.5) ────
// Stored in the runtime overlay (IndexedDB) as a component entry with a `u-`
// prefixed id and inline `html`, so it survives reload and can be re-inserted
// with working field controls and no AI call. Also merged into the live
// manifest immediately so it is reusable this session. Returns the entry.
export async function saveComponent({ name, html, fields, width, height, position, thumb }) {
  const id = 'u-' + Date.now();
  const entry = {
    id,
    name: (name || 'Untitled component').trim(),
    html: html || '',
    width:  Math.round(width  || 0) || undefined,
    height: Math.round(height || 0) || undefined,
    position: position || { x: 0, y: 0 },
    fields: Array.isArray(fields) ? fields.map(f => ({ ...f })) : [],
    thumb: thumb || null,
  };

  // Persist into the overlay.
  const overlay = (await _readOverlay(_brandId)) || { version: SCHEMA_VERSION, id: _brandId, library: {} };
  overlay.library = overlay.library || {};
  overlay.library.components = overlay.library.components || [];
  overlay.library.components.push(entry);
  await _writeOverlay(_brandId, overlay);

  // Reflect into the live manifest + cache so it is usable right now.
  _brand.library = _brand.library || {};
  _brand.library.components = _brand.library.components || [];
  _brand.library.components.push(entry);
  _componentHtmlCache[id] = entry.html;

  return entry;
}

// The in-app-saved components for the active brand (the overlay entries).
export async function savedComponents() {
  const overlay = await _readOverlay(_brandId);
  return overlay?.library?.components || [];
}

// ── Generic library-section entry store (per-brand overlay) ─────────────────
// The template service (js/templates.js) stores colour and video templates as
// plain entry lists under their own manifest section keys (colourTemplates,
// videoTemplates), using the SAME overlay/IndexedDB mechanism as every other
// library section — no new store. textStyles, `image` and components already
// have dedicated homes, so those types route through the accessors above; these
// two primitives cover the sections that had none. Kept generic so a future
// template type needs no new brand.js code.

// Read a section merged from file manifest + overlay (both already merged into
// the live _brand.library at load; overlay entries with a `u-` id were appended
// by _mergeGroup). Returns a shallow copy array.
export function getManifestSection(section) {
  return ((_brand.library && _brand.library[section]) || []).map(e => ({ ...e }));
}

// Append an entry to a section, persisting to the overlay and reflecting into
// the live manifest. Returns the stored entry (with a generated u- id if none).
export async function addManifestEntry(section, data) {
  const entry = { id: data.id || ('u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), ...data };
  const overlay = await _overlayFor();
  overlay.library[section] = overlay.library[section] || [];
  overlay.library[section].push(entry);
  await _writeOverlay(_brandId, overlay);
  _liveGroup(section).push(entry);
  return entry;
}

// Delete an entry from a section. Overlay-created (u- id) entries are removed
// outright; file-authored entries get a tombstone the loader drops on reload.
export async function deleteManifestEntry(section, id) {
  const overlay = await _overlayFor();
  overlay.library[section] = overlay.library[section] || [];
  const oi = overlay.library[section].findIndex(e => e.id === id);
  if (/^u-/.test(id)) {
    if (oi >= 0) overlay.library[section].splice(oi, 1);
  } else {
    if (oi >= 0) overlay.library[section][oi] = { id, deleted: true };
    else overlay.library[section].push({ id, deleted: true });
  }
  await _writeOverlay(_brandId, overlay);
  const live = _liveGroup(section);
  const li = live.findIndex(e => e.id === id);
  if (li >= 0) live.splice(li, 1);
}

// ── Templates + the seed deal-card data (SCHEMA.md §4.7) ─────────────────────
export function getTemplates()   { return _brand.templates || []; }
export function getTemplate(id)  {
  const t = getTemplates();
  return (id ? t.find(x => x.id === id) : t[0]) || null;
}

// The four seed cards live on the primary template's `cards` layer props.
// Returns a fresh copy so callers can mutate freely.
export function getDefaultCards() {
  const tmpl = getTemplate();
  if (!tmpl) return [];
  const cardsLayer = (tmpl.layers || []).find(l => l.id === 'cards' || l.component === 'deal-card-grid');
  const cards = cardsLayer?.props?.cards || [];
  return cards.map(c => ({ ...c }));
}

// The words shown on the deal cards and in their editors. A brand sets its own in
// `props.labels` on the template's cards layer; anything left out uses these.
export function getCardLabels() {
  const cardsLayer = (getTemplate()?.layers || []).find(l => l.id === 'cards' || l.component === 'deal-card-grid');
  return {
    item: 'Item', id: 'Item no.', discount: 'Discount', locked: 'In stock', price: 'Price', currency: '£',
    ...(cardsLayer?.props?.labels || {}),
  };
}

// The seed AI-strip component (the single-card editable component).
export function getSeedComponent() {
  return getComponent('deal-card-strip') || getComponents()[0] || null;
}

// ── Inject the active brand's stylesheet + font sources (SCHEMA.md §4.1/§4.3) ──
// The brand's content stylesheet (for example brand.css) and any font `source` URLs
// used to be hardcoded <link>s in index.html. They are now injected here from
// the active brand so switching brands swaps them. Runs inside the module-graph
// await, before app.js init and first paint. Idempotent per session.
function _injectLink(rel, href, dataKey) {
  if (!href) return;
  const sel = `link[data-brand-asset="${dataKey}"]`;
  let el = document.head.querySelector(sel);
  if (!el) {
    el = document.createElement('link');
    el.rel = rel;
    el.dataset.brandAsset = dataKey;
    document.head.appendChild(el);
  }
  el.href = href;
}

export function injectBrandAssets() {
  // Content stylesheet (design tokens, component rules for this brand).
  if (_brand.stylesheet) _injectLink('stylesheet', resolvePath(_brand.stylesheet), 'stylesheet');
  // Font stylesheet sources (Google Fonts etc.), one <link> per distinct source.
  const fonts = _brand.fonts || {};
  const seen = new Set();
  Object.entries(fonts).forEach(([role, f]) => {
    if (f && f.source && !seen.has(f.source)) {
      seen.add(f.source);
      _injectLink('stylesheet', f.source, 'font-' + role);
    }
  });
  // Extra fonts: every font the user has added to this brand,
  // whether authored in the file manifest or added at runtime and merged in
  // from the overlay above — covers the initial load AND a brand switch (a
  // freshly-added font is also injected immediately by addExtraFont() itself).
  (_brand.extraFonts || []).forEach(f => {
    if (f && f.source && !seen.has(f.source)) {
      seen.add(f.source);
      _injectLink('stylesheet', f.source, 'font-extra-' + f.id);
    }
  });
}
injectBrandAssets();

// Preload the seed component's HTML so the AI-HTML layer can seed its iframe
// synchronously at init (still inside the module-graph await, so app.js's
// startup already waits for it). No-op for brands with no components.
const _seed = getSeedComponent();
if (_seed) await loadComponentHtml(_seed.id);
