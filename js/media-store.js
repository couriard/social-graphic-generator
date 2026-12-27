// Blob-URL lifecycle owner — single place that tracks every object URL the app
// creates from an uploaded File, so the underlying bytes can be released the
// moment nothing on screen references them any more.
//
// WHY: URL.createObjectURL() pins the file's bytes in memory until the URL is
// revoked. Images and (especially) videos are large, so a session that swaps
// media repeatedly without revoking leaks fast. This module reference-counts
// each blob URL: register a URL when you attach it somewhere, release it when
// that somewhere goes away, and the bytes are freed only when the LAST holder
// releases — so duplicate layers that share a URL never lose their media early.
//
// SCOPE: only blob: URLs are tracked. Bundled static assets ("brands/…"),
// stock CDN URLs (Pexels/Pixabay) and data: URIs are pass-through no-ops, so
// callers can hand every URL to release()/replace() without special-casing.

const _refCounts = new Map(); // blobUrl -> integer reference count

function _isBlob(url) {
  return typeof url === 'string' && url.startsWith('blob:');
}

// Wrap URL.createObjectURL so every app-created blob URL starts life tracked
// with a reference count of 1. Callers should use this instead of the raw API.
export function createBlobURL(file) {
  const url = URL.createObjectURL(file);
  _refCounts.set(url, 1);
  return url;
}

// Register an additional holder of an existing blob URL (e.g. a duplicate layer
// that copies the reference). No-op for non-blob URLs.
export function retain(url) {
  if (!_isBlob(url)) return url;
  _refCounts.set(url, (_refCounts.get(url) || 0) + 1);
  return url;
}

// Drop one reference to a blob URL. When the count reaches zero the bytes are
// released via URL.revokeObjectURL. No-op (and safe) for non-blob URLs, unknown
// URLs, and empty strings — so it can be called unconditionally on any src.
export function release(url) {
  if (!_isBlob(url)) return;
  const n = (_refCounts.get(url) || 0) - 1;
  if (n <= 0) {
    _refCounts.delete(url);
    URL.revokeObjectURL(url);
  } else {
    _refCounts.set(url, n);
  }
}

// Convenience for the common "swap one src for another" case: release the old
// blob (if any) and register the new one (if it's a freshly created blob that
// isn't tracked yet). Returns newUrl for chaining. Pass justCreated=false when
// newUrl was produced elsewhere and is already tracked, to avoid double-count.
export function replace(oldUrl, newUrl) {
  if (oldUrl !== newUrl) release(oldUrl);
  return newUrl;
}

// True if this blob URL is still referenced (test/debug aid).
export function isTracked(url) {
  return _refCounts.has(url);
}

// ─────────────────────────────────────────────────────────────────────────────
//  PERSISTENT MEDIA (IndexedDB)
// ─────────────────────────────────────────────────────────────────────────────
//
// blob: URLs die with the page, so uploaded image/video bytes are ALSO stashed
// in IndexedDB keyed by a stable media id. The layer store references that id
// (props.mediaId), so on reload we can pull the Blob back out, mint a fresh
// object URL for it, and the composition genuinely survives a refresh.
//
// Stock (Pexels/Pixabay) videos are NOT stored here — their remote CDN URL is
// re-referenced directly. Only user-uploaded files go to IndexedDB.

const DB_NAME = 'sgg_media';
const DB_STORE = 'blobs';
let _dbPromise = null;

function _openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, 1); }
    catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
  return _dbPromise;
}

// Generate a stable, unique media id for a newly uploaded file.
let _mediaSeq = 0;
export function newMediaId() {
  return `m${Date.now().toString(36)}${(_mediaSeq++).toString(36)}`;
}

// Persist a File/Blob under a media id. Resolves on success, rejects on quota
// or other IndexedDB failure so callers can degrade gracefully with a warning.
export async function putMedia(id, blob) {
  const db = await _openDB();
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(DB_STORE, 'readwrite'); }
    catch (e) { reject(e); return; }
    tx.objectStore(DB_STORE).put(blob, id);
    tx.oncomplete = () => resolve(id);
    tx.onerror    = () => reject(tx.error);
    tx.onabort    = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

// Fetch a stored Blob by media id, or null if absent / on any error.
export async function getMedia(id) {
  try {
    const db = await _openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror   = () => reject(req.error);
    });
  } catch { return null; }
}

// Mint a tracked object URL from a stored Blob (used on restore). Returns the
// blob: URL or null if the media id isn't found.
export async function urlForMedia(id) {
  const blob = await getMedia(id);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  _refCounts.set(url, 1);
  return url;
}

// Remove every stored blob. Kept as a low-level primitive; "New project" no
// longer calls this directly (see deleteMediaExcept below),
// since it used to wipe media that saved library projects still needed.
export async function clearAllMedia() {
  try {
    const db = await _openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror    = () => reject(tx.error);
    });
  } catch { /* best-effort */ }
}

// Every media id currently stored, as a plain array of keys. Used by the
// orphan sweep (js/persistence.js) to work out which blobs nothing
// references any more.
export async function listMediaIds() {
  try {
    const db = await _openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror   = () => reject(req.error);
    });
  } catch { return []; }
}

// Delete every stored blob whose id is NOT in keepIds (a Set). The
// reference-aware replacement for clearAllMedia(): callers work out which
// media ids are still referenced by anything that matters (saved library
// projects, the live session) and pass that set here, so cleanup only ever
// removes bytes genuinely nothing needs any more.
export async function deleteMediaExcept(keepIds) {
  try {
    const ids = await listMediaIds();
    const toDelete = ids.filter(id => !keepIds.has(id));
    if (!toDelete.length) return;
    const db = await _openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      const store = tx.objectStore(DB_STORE);
      toDelete.forEach(id => store.delete(id));
      tx.oncomplete = () => resolve();
      tx.onerror    = () => reject(tx.error);
    });
  } catch { /* best-effort */ }
}
