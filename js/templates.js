// Per-type template service (SCHEMA.md §4.5–§4.7).
//
// One clean API the "+ Add layer" menu and Brand Manager call to list, save and
// delete the active brand's saved starting points, organised by LAYER TYPE:
//
//   image  → a full-canvas image (or colour/gradient background preset). The
//            single merged `library.image` list — backgrounds, overlays,
//            headers and footers are one pool now, each entry keeping its own
//            name and an optional `role`. No header/overlay type distinction.
//   colour → a saved solid-fill or gradient config (the colour-layer props).
//   video  → a saved video source reference (stock CDN url+provider, or an
//            uploaded clip's mediaId — the bytes already live in sgg_media via
//            media-store.js; a template never stores a throwaway blob: URL).
//   text   → a typography preset (the existing textStyles shape).
//   html   → a reusable AI-built component (the existing library.components).
//
// TEMPLATES ARE PER-BRAND. They live in the active brand's file manifest plus
// its IndexedDB overlay — the exact same mechanism the asset library already
// uses (see js/brand.js §2.2). This module adds NO new storage: it delegates
// every read/write to brand.js, which owns the overlay. Switching brand (a page
// reload, per brand.js) therefore switches the template sets automatically.
//
// HOW TO USE: call listTemplates(type) to populate a picker, saveTemplate(type,
// data, name) when the user saves the current layer as a reusable template,
// deleteTemplate(type, id) to remove one, and thumbnailFor(type, entry) to get
// a resolved <img> src / CSS background for a tile. No UI lives here.

import {
  resolvePath,
  getLibrarySection,
  getTextStyles,
  getComponents,
  getManifestSection,
  addManifestEntry,
  deleteManifestEntry,
  addLibraryAsset,
  deleteLibraryEntry,
  renameLibraryEntry,
  renameTextStyle,
  deleteTextStyle,
  getPalette,
} from './brand.js';
import chroma from '../vendor/chroma-js@3.1.2/chroma.esm.js';

// Layer type → where its templates live in the manifest/overlay.
//   section:  the manifest.library key (or 'textStyles' at manifest top level).
//   readonly: html/text have no generic save path in this task (html is AI-only,
//             text presets are authored in the brand); save throws a clear error.
const TYPE_CONFIG = {
  image:  { section: 'image',           topLevel: false },
  colour: { section: 'colourTemplates', topLevel: false },
  video:  { section: 'videoTemplates',  topLevel: false },
  // Audio: same shape and same overlay mechanism as videoTemplates, just its own
  // manifest section (SCHEMA.md §4.5 AudioEntry).
  audio:  { section: 'audioTemplates',  topLevel: false },
  // Effect: a saved particle-overlay configuration (preset +
  // density/speed/size/colours — js/effect-layer.js's own props shape) —
  // same overlay mechanism, its own manifest section (SCHEMA.md §4.5
  // EffectEntry). Sits alongside the 5 built-in presets.
  effect: { section: 'effectTemplates', topLevel: false },
  text:   { section: 'textStyles',      topLevel: true, readonlySave: true },
  html:   { section: 'components',       topLevel: false, readonlySave: true },
};

export const TEMPLATE_TYPES = Object.keys(TYPE_CONFIG);

function _cfg(type) {
  const c = TYPE_CONFIG[type];
  if (!c) throw new Error(`[templates] unknown template type "${type}"`);
  return c;
}

// ── list ────────────────────────────────────────────────────────────────────
// Every saved template of a type. Archive is not a concept in this app:
// any entry still carrying a stale `archived: true`
// from before that call renders like any other rather than being hidden; the
// flag itself is left dormant in stored data rather than stripped out.
// Returns copies; callers may mutate.
//
// 'colour' additionally PREPENDS the brand's named palette roles, each shaped
// as a real colour-layer template entry (fill:'solid', solid:<hex>) — not a
// decorative preview. This is the one list both the colour layer's own
// variant picker (js/template-picker.js → js/colour-layer.js's
// _colourTemplateAdapter, which calls listTemplates('colour') and applies an
// entry via setProps reading exactly these fields) and the Brand Manager's
// Colour tab read, so a palette swatch and a user-saved colour template are
// interchangeable to any consumer — one list, one apply path.
export function listTemplates(type) {
  const c = _cfg(type);
  let entries;
  if (type === 'text') entries = getTextStyles();
  else if (type === 'html') entries = getComponents();
  else if (type === 'image') entries = getLibrarySection('image');   // merged pool
  else entries = getManifestSection(c.section);                       // colour / video
  const list = (entries || []).map(e => ({ ...e }));
  if (type === 'colour') return listPaletteAsColourTemplates().concat(list);
  return list;
}

// ── palette as colour templates ─────────────────────────────────────────────
// Exposes the active brand's named palette roles in the exact entry shape a
// colour layer consumes via setProps (fill:'solid', solid:<hex>). Ids are
// namespaced `palette-<role>` so they can never collide with a user-saved
// colourTemplates id (those are `u-...` or authored ids), and `fromPalette:
// true` marks the entry as palette-derived so a UI can skip offering
// rename/delete on it (the palette itself is edited elsewhere, not
// here) while still applying it identically to a saved template.
export function listPaletteAsColourTemplates() {
  const palette = getPalette();
  const out = [];
  Object.entries(palette).forEach(([role, value]) => {
    out.push({
      id: `palette-${role}`,
      name: _humaniseRole(role),
      fill: 'solid',
      solid: value,
      role,                 // original palette role key, for callers that care
      fromPalette: true,    // marks this as palette-derived, not a saved template
    });
    // Tint/shade scale (colour-intelligence remainder): four
    // extra steps per role (2 lighter, 2 darker), same entry shape so they
    // apply through the exact same solid-fill path as the base colour. Kept OUT
    // of the base entry's own id/name so a role's base colour is never
    // ambiguous with a derived step.
    paletteTintShadeSteps(value).forEach((step, i) => {
      out.push({
        id: `palette-${role}-scale-${i}`,
        name: `${_humaniseRole(role)} ${step.label}`,
        fill: 'solid',
        solid: step.hex,
        role,
        fromPalette: true,
        fromScale: true,      // derived step, not the role's own colour
        scaleOf: role,         // groups this step with its parent role
      });
    });
  });
  return out;
}

// Four tint/shade steps for one colour, generated via the vendored chroma-js
// : two lighter (mixed toward white in LAB space, perceptually
// even) and two darker (mixed toward black). Returned light→dark, matching how
// a designer reads a scale left-to-right. Exported so the Brand Manager's
// Colour tab can render the same steps visually (js/brand-manager.js).
export function paletteTintShadeSteps(hex) {
  let base;
  try { base = chroma(hex); } catch { return []; }
  return [
    { label: 'Light 2', hex: chroma.mix(base, 'white', 0.6, 'lab').hex() },
    { label: 'Light 1', hex: chroma.mix(base, 'white', 0.3, 'lab').hex() },
    { label: 'Dark 1',  hex: chroma.mix(base, 'black', 0.3, 'lab').hex() },
    { label: 'Dark 2',  hex: chroma.mix(base, 'black', 0.6, 'lab').hex() },
  ];
}

function _humaniseRole(key) {
  return String(key)
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, c => c.toUpperCase())
    .trim();
}

// ── save ──────────────────────────────────────────────────────────────────
// Persist `data` as a new template of `type` under the active brand, returning
// the stored entry (with a generated id). `name` is the display label.
//
//   image  → data may be { file: File } to upload bytes, or an entry object
//            ({ file: "assets/…"| "idb://…", kind, role, value, gradient }).
//   colour → data is the colour-layer props: { fill:'solid'|'gradient', solid,
//            gradStyle, angle, gradFrom, gradTo }.
//   video  → data is a source ref: { src?, provider?, mediaId?, name? }. A
//            bare blob: src with no mediaId is rejected (it would not survive a
//            reload); persist the file via media-store first and pass mediaId.
//
// text and html have no generic save in this task (text presets are authored in
// the brand manifest; html components are saved via brand.js saveComponent from
// the AI flow) — calling save for them throws so the caller fails loudly.
export async function saveTemplate(type, data = {}, name) {
  const c = _cfg(type);
  if (c.readonlySave) {
    throw new Error(`[templates] "${type}" templates are not saved through this service ` +
      (type === 'html' ? '(use the AI component save flow)' : '(text presets are authored in the brand)'));
  }
  const label = (name || data.name || 'Untitled').toString().trim() || 'Untitled';

  if (type === 'image') {
    // An uploaded File → route through the library asset store (idb:// blob).
    // `fit` (Cover/Contain/Stretch) and `filters` (presets +
    // sliders + brand duotone) ride along as extra fields so the template is a
    // full snapshot of the panel, not just the picture (a template
    // is just what's in the options panel).
    if (data.file instanceof Blob) {
      const extra = {
        ...(data.fit ? { fit: data.fit } : {}),
        ...(data.filters ? { filters: data.filters } : {}),
      };
      const entry = await addLibraryAsset('image', data.file, label, extra);
      if (!entry) throw new Error('[templates] image upload failed (storage may be full)');
      return entry;
    }
    // An already-resolved image/colour/gradient entry object.
    const { id, ...rest } = data;
    return addManifestEntry('image', { name: label, ...rest });
  }

  if (type === 'colour') {
    // Keep only the recognised colour-layer props so the entry is portable.
    // gradPos (radial/conic centre) is carried too so a saved conic/radial
    // template restores its centre position, not just its angle. meshPoints
    // and motion are the same idea — a
    // template is a full snapshot of the panel, not just the two headline
    // colours.
    const { fill, solid, gradStyle, angle, gradPos, gradFrom, gradTo, meshPoints, motion } = data;
    return addManifestEntry('colourTemplates', {
      name: label, fill: fill || (gradFrom ? 'gradient' : 'solid'),
      ...(solid != null ? { solid } : {}),
      ...(gradStyle != null ? { gradStyle } : {}),
      ...(angle != null ? { angle } : {}),
      ...(gradPos != null ? { gradPos } : {}),
      ...(gradFrom != null ? { gradFrom } : {}),
      ...(gradTo != null ? { gradTo } : {}),
      ...(Array.isArray(meshPoints) && meshPoints.length ? { meshPoints } : {}),
      ...(motion != null ? { motion } : {}),
    });
  }

  if (type === 'video') {
    const { src, provider, mediaId, name: srcName } = data;
    // A blob: URL dies with the page; require a mediaId (uploaded, bytes in
    // sgg_media) or a remote/stock src instead so the template can restore.
    const isBlob = typeof src === 'string' && src.startsWith('blob:');
    if (isBlob && !mediaId) {
      throw new Error('[templates] a video template needs a mediaId (uploaded) or a remote src, not a blob: URL');
    }
    return addManifestEntry('videoTemplates', {
      name: label,
      ...(mediaId ? { mediaId } : {}),
      ...(src && !isBlob ? { src } : {}),
      ...(provider ? { provider } : {}),
      ...(srcName ? { sourceName: srcName } : {}),
    });
  }

  if (type === 'audio') {
    // Same source-reference shape and same "never a bare blob:" rule as
    // video above, plus `author` (attribution for a free-library pick —
    // SCHEMA.md §4.5 AudioEntry).
    const { src, provider, mediaId, name: srcName, author } = data;
    const isBlob = typeof src === 'string' && src.startsWith('blob:');
    if (isBlob && !mediaId) {
      throw new Error('[templates] an audio template needs a mediaId (uploaded) or a remote src, not a blob: URL');
    }
    return addManifestEntry('audioTemplates', {
      name: label,
      ...(mediaId ? { mediaId } : {}),
      ...(src && !isBlob ? { src } : {}),
      ...(provider ? { provider } : {}),
      ...(srcName ? { sourceName: srcName } : {}),
      ...(author ? { author } : {}),
    });
  }

  if (type === 'effect') {
    // The full particle-overlay panel state — preset + every fine-tune
    // control — same "a template is a full snapshot of the panel" rule as
    // colour/image above.
    const { preset, density, speed, size, colours } = data;
    return addManifestEntry('effectTemplates', {
      name: label,
      preset: preset || 'dots',
      ...(density != null ? { density } : {}),
      ...(speed != null ? { speed } : {}),
      ...(size != null ? { size } : {}),
      ...(Array.isArray(colours) && colours.length ? { colours: [...colours] } : {}),
    });
  }

  throw new Error(`[templates] no save handler for "${type}"`);
}

// ── delete ──────────────────────────────────────────────────────────────────
// Remove a saved template by id. Overlay-created entries (u- id) go outright;
// file-authored entries get a tombstone so the loader drops them next load.
export async function deleteTemplate(type, id) {
  const c = _cfg(type);
  if (type === 'image') return deleteLibraryEntry('image', id);   // frees blob if idb://
  // text presets live at the manifest TOP LEVEL (_brand.textStyles), not
  // under `library` like every other section — deleteManifestEntry only ever
  // touches `library`, so text needs brand.js's dedicated top-level delete.
  if (type === 'text') return deleteTextStyle(id);
  return deleteManifestEntry(c.section, id);                        // colour / video / html
}

// ── rename ──────────────────────────────────────────────────────────────────
// Rename a saved template by id, extending the rename affordance (previously
// image-only) to every template type. Palette-derived colour entries
// (fromPalette: true, see listPaletteAsColourTemplates) are not template rows
// at all — callers should not offer rename on those.
export async function renameTemplate(type, id, name) {
  const c = _cfg(type);
  if (type === 'image') return renameLibraryEntry('image', id, name);
  if (type === 'text') return renameTextStyle(id, name);
  return renameLibraryEntry(c.section, id, name);                   // colour / video / html
}

// ── thumbnails ───────────────────────────────────────────────────────────────
// Resolve a display thumbnail for a template entry. Returns an object the UI can
// render without knowing the type:
//   { kind: 'image',    src }               → <img src> / background-image
//   { kind: 'colour',   value }             → a CSS colour string
//   { kind: 'gradient', css }               → a CSS gradient string
//   { kind: 'text',     colour, sample }    → a swatch colour + preview text
//   { kind: 'placeholder' }                 → nothing renderable (e.g. video ref)
export function thumbnailFor(type, entry) {
  if (!entry) return { kind: 'placeholder' };

  // An explicit thumb path always wins (components carry one; uploads may).
  if (entry.thumb) return { kind: 'image', src: resolvePath(entry.thumb) };

  if (type === 'image') {
    if (entry.kind === 'colour' && entry.value) return { kind: 'colour', value: entry.value };
    if (entry.kind === 'gradient' && entry.gradient) {
      return { kind: 'gradient', css: _gradientCss(entry.gradient) };
    }
    if (entry.file) return { kind: 'image', src: resolvePath(entry.file) };
    return { kind: 'placeholder' };
  }

  if (type === 'colour') {
    // Mesh has no single gradFrom/gradTo pair — its own
    // point list drives the preview instead, same layered-radial-gradients
    // CSS js/colour-layer.js paints onto the live layer.
    if (entry.gradStyle === 'mesh' && Array.isArray(entry.meshPoints) && entry.meshPoints.length) {
      return { kind: 'gradient', css: _meshThumbCss(entry.meshPoints) };
    }
    if (entry.fill === 'gradient' || entry.gradFrom) {
      return {
        kind: 'gradient',
        css: _gradientCss({
          style: entry.gradStyle || 'linear', angle: entry.angle ?? 135,
          from: entry.gradFrom, to: entry.gradTo,
        }),
      };
    }
    return { kind: 'colour', value: entry.solid || '#000000' };
  }

  if (type === 'text') {
    const palette = getPalette();
    const colour = entry.colour || palette[entry.colourRole] || palette.textPrimary || '#111111';
    return { kind: 'text', colour, sample: entry.name || 'Ag' };
  }

  if (type === 'html') {
    return entry.thumb
      ? { kind: 'image', src: resolvePath(entry.thumb) }
      : { kind: 'placeholder' };
  }

  if (type === 'effect') {
    // A small particle-swatch tile: the effect's own colour set as a strip,
    // so a saved preset is recognisable at a glance without animating a live
    // tsParticles instance in every grid tile (expensive, and pointless for
    // a static thumbnail).
    const colours = Array.isArray(entry.colours) && entry.colours.length ? entry.colours : ['#3730a3'];
    if (colours.length === 1) return { kind: 'colour', value: colours[0] };
    return { kind: 'gradient', css: `linear-gradient(90deg, ${colours.join(', ')})` };
  }

  // video: no still is stored; the picker shows a generic tile.
  return { kind: 'placeholder' };
}

function _gradientCss(g) {
  if (!g) return '';
  const from = g.from || '#000000';
  const to = g.to || '#ffffff';
  if (g.style === 'radial') return `radial-gradient(circle, ${from}, ${to})`;
  return `linear-gradient(${g.angle ?? 135}deg, ${from}, ${to})`;
}

// Same layered-radial-gradients approach js/colour-layer.js paints onto the
// live layer, for the template-picker tile preview.
function _meshThumbCss(points) {
  const base = points[points.length - 1]?.c || '#000000';
  const radials = points
    .map(p => `radial-gradient(circle at ${p.x}% ${p.y}%, ${p.c}, transparent 65%)`)
    .join(', ');
  return `${radials}, ${base}`;
}
