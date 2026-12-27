# Brand package schema

This document defines what a "brand" is in the Social Graphic Generator: the
folder layout under `brands/<id>/`, the `brand.json` manifest format, how asset
paths resolve, how in-app changes are stored when the browser cannot write
files.

If a change to the code needs a change here, update this file first, then the
code.

Schema version described here: **1**.

---

## 1. Folder structure

```
brands/
  SCHEMA.md                 this document
  index.json                brand registry: { "brands": ["fernway", "demo"] }
  fernway/
    brand.json              the manifest (everything below hangs off this)
    brand.css               optional content stylesheet (design tokens, component rules)
    logos/                  named logo/icon assets
      fern.svg …
    assets/                 image assets: backgrounds, overlays, headers, footers
      header.png …
    components/             reusable HTML components, one file each
      deal-card.html …
    thumbs/                 optional pre-made thumbnails (see 4.4)
  demo/
    brand.json
```

Rules:

- The folder name **is** the brand id and must match `brand.json`'s `id`
  field. Allowed characters: letters, digits, `-`, `_` (it appears in URLs).
- `brands/index.json` exists because a static file server cannot list
  directories; the app has no other way to discover brands. Adding a brand on
  disk means adding its folder **and** its id to `index.json`.
- The subfolder names above are conventions, not magic: every path the app
  loads comes from the manifest, so a brand may organise its files differently.
  Follow the convention anyway; the export flow (see 3.4) assumes it.
- The active brand id is stored in `localStorage` under `sgg_active_brand`
  (add to `js/config/storage-keys.js`). Missing or unknown id falls back to
  the first entry in `index.json`.

## 2. Loading model: file manifest + runtime overlay

The browser cannot write to the `brands/` folder. The app therefore reads
brand data from two places and merges them:

1. **File manifest**, `brands/<id>/brand.json`. Authored by hand or by agents,
   versioned in git, read-only at runtime.
2. **Runtime overlay**, stored in IndexedDB. Everything created or changed
   in-app (uploaded assets, renames, archives, saved AI components, new text
   styles) lives here, keyed by brand id.

IndexedDB, not localStorage, holds the overlay because uploaded images and
component thumbnails are binary blobs well past localStorage's ~5 MB budget.
localStorage keeps only tiny scalars (the active brand id).

### 2.1 Overlay storage shape

One IndexedDB database `sgg-brands`, two object stores:

- `overlays`: one record per brand id. The record is a partial manifest (same
  schema as `brand.json`, same version field) containing **only** the entries
  the user added or changed, plus tombstones (see 2.2).
- `assets`: binary blobs (uploaded images, rendered thumbnails), keyed by a
  generated id. Overlay entries reference them with the pseudo scheme
  `idb://<key>` in any field that normally holds a file path.

### 2.2 Merge rules (overlay over file, always)

Applied at brand load, producing the single merged manifest the rest of the
app consumes. Nothing downstream of the loader knows the split exists.

- **Identity, palette, fonts, ai** (top-level scalars and objects): v1 treats
  these as file-only; the overlay must not carry them (the Brand Manager v1
  displays them read-only). When in-app editing arrives, the rule is shallow
  merge per top-level key, overlay wins.
- **Library sections, textStyles, templates** (arrays of entries with `id`):
  merge entry-by-entry on `id` within each section.
  - Overlay entry with an id that exists in the file manifest: overlay fields
    replace the file entry's fields (rename, re-thumb, archive state).
  - Overlay entry with a new id: appended to the section. In-app-created ids
    are prefixed `u-` (e.g. `u-1719848000000`) so they can never collide with
    authored ids.
  - Deletion of a file-based entry: the overlay keeps a tombstone
    `{ "id": "<id>", "deleted": true }`; the loader drops the entry. (The file
    entry cannot be removed from disk, so deletion must be an overlay fact.)
  - Deletion of an overlay-created entry: the overlay record is removed
    outright, along with its `idb://` blobs.
- `archived: true` is not deletion: archived entries load normally but are
  hidden from pickers and the Add-layer menu; the Brand Manager can restore
  them. This mirrors the existing variant archive pattern.

### 2.3 Precedence summary

overlay entry > file entry > schema default. There is no third layer.

### 2.4 Export (getting the overlay back into files)

The Brand Manager's "Export brand" action serialises the **merged** manifest
back to a downloadable `brand.json`, rewriting each `idb://` reference to the
conventional relative path it should live at (`assets/<name>.png`,
`components/<name>.html`, `thumbs/<name>.png`) and offering the referenced
blobs as file downloads with a note telling the user where to place them.
After the user commits those files and clears the overlay, file and runtime
state are identical. Tombstones export as the entry simply being absent.

## 3. Path resolution

- Every path in a manifest is **relative to the brand folder**. Resolution is
  one rule: `resolvedUrl = "brands/" + brandId + "/" + path`. No `..`, no
  leading `/`.
- Absolute `http(s)://` URLs are allowed (e.g. a Google Fonts stylesheet) and
  pass through untouched.
- `idb://<key>` (overlay entries only) resolves through the asset store to an
  object URL at runtime.
- Nothing outside `brands/<id>/` may be referenced.

## 4. Manifest schema reference

Types below use TypeScript notation for precision; the file itself is plain
JSON. Fields marked opt. are optional; every optional section defaults to an
empty array or is simply absent. A brand with only `version`, `id` and `name`
is valid (and boots the app with empty libraries; UIs must show empty states,
not errors).

### 4.1 Top level

| Field        | Type     | Req. | Meaning                                                        |
|--------------|----------|------|----------------------------------------------------------------|
| `version`    | number   | yes  | Schema version, currently `1`. Loader rejects unknown versions with a clear error; future migrations key off this. |
| `id`         | string   | yes  | Machine id, must equal the folder name.                        |
| `name`       | string   | yes  | Short display name ("Fernway").                                    |
| `displayName`| string   | opt. | Longer human name for headers and the AI prompt ("Fernway Plants"). Defaults to `name`. |
| `description`| string   | opt. | One-liner shown in the Brand Manager and fed to the AI prompt ("A made-up plant shop"). |
| `stylesheet` | string   | opt. | Path to a content CSS file loaded when this brand is active (Fernway: `brand.css`). Holds the full token scale, radii, shadows and component class rules; the manifest palette (4.2) only duplicates the named roles the app and the AI need programmatic access to. |
| `palette`    | object   | opt. | Named colour roles, see 4.2.                                   |
| `fonts`      | object   | opt. | Named font roles, see 4.3.                                     |
| `logos`      | Logo[]   | opt. | Named logo assets, see 4.4.                                    |
| `library`    | object   | opt. | Layer asset library, see 4.5.                                  |
| `textStyles` | TextStyle[] | opt. | Named text presets for the Text layer, see 4.6.             |
| `templates`  | Template[]  | opt. | Starting compositions, see 4.7.                              |
| `ai`         | object   | opt. | Extra AI generation context, see 4.8.                          |
| `extrasGroups` | ExtrasGroup[] | opt. | User-defined asset-group registry (Brand Manager → Extras tab), see 4.9. |

### 4.2 `palette`

A flat object mapping camelCase **role names** to CSS colour strings:

```json
"palette": {
  "pageBackground": "#FBF6EA",
  "surface":        "#FFFFFF",
  "border":         "#DCE5D6",
  "textPrimary":    "#1F4D3A",
  "textSecondary":  "#4C6B5B",
  "textMuted":      "#6F8578",
  "accent":         "#D9703B",
  "accentAlt":      "#2F6B4F"
}
```

- Five roles are **required whenever `palette` is present**, because the AI
  prompt template and the Text layer defaults read them by name:
  `pageBackground`, `surface`, `textPrimary`, `textMuted`, `accent`.
- Any number of extra roles is allowed; consumers that iterate (swatch grids,
  the AI prompt palette line) list every entry, deriving a label from the key
  (`pageBackground` renders as "Page background").
- Roles map by name onto the AI prompt so the model uses colours meaningfully
  ("background #FBF6EA, card #FFFFFF, …" becomes a generated line per role).
- Why a flat map and not an array of swatch objects: lookup by role is the
  dominant read (`palette.accent`), JSON object order is preserved for
  display, and there is nothing else to store per colour.

### 4.3 `fonts`

An object mapping font roles to font descriptors. `primary` is required when
`fonts` is present; `mono` and further roles are optional.

```json
"fonts": {
  "primary": {
    "family":   "Inter",
    "fallback": "-apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
    "source":   "https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900&display=swap"
  }
}
```

| Field      | Type   | Req. | Meaning                                                     |
|------------|--------|------|-------------------------------------------------------------|
| `family`   | string | yes  | CSS font-family name.                                       |
| `fallback` | string | opt. | CSS fallback stack appended after `family`. Default `system-ui, sans-serif`. |
| `source`   | string | opt. | Stylesheet URL to load (Google Fonts etc.). Absent means a system font. The app injects a `<link>` for each distinct source of the active brand and awaits `document.fonts.ready` before PNG export. |

### 4.3.1 `extraFonts` (top level)

A separate, additive array of Google Fonts a user has browsed and added to
this brand via the Brand Manager's Fonts tab (the vendored **jsfontpicker**
browser) — distinct from `fonts.primary`/`fonts.mono` above, which stay a
fixed, file-authored role map. `extraFonts` entries have no role; they are
simply offered as extra choices in every text layer's font dropdown, in
addition to the brand's role fonts.

```json
"extraFonts": [
  { "id": "u-1721300000000-ab12", "family": "Roboto Slab", "weight": 700,
    "source": "https://fonts.googleapis.com/css2?family=Roboto+Slab:wght@100;200;300;400;500;600;700;800;900&display=swap" }
]
```

| Field    | Type   | Req. | Meaning                                                        |
|----------|--------|------|------------------------------------------------------------------|
| `id`     | string | yes  | Stable id. In-app-added entries are prefixed `u-`, same convention as every other overlay-created id (§2.2). |
| `family` | string | yes  | CSS font-family name, exactly as Google Fonts publishes it.       |
| `weight` | number | opt. | The weight the picker's preview showed when it was added. Informational only — `source` always requests the family's full weight range (100–900), so a text layer's own Weight control picks from whatever the family actually supports. |
| `source` | string | yes  | Google Fonts CSS2 stylesheet URL, same shape and same runtime-injection path as `fonts.primary.source` above. |

A brand may ship a starting `extraFonts` list authored in the file manifest;
in-app additions merge over it entry-by-entry on `id`, tombstone on delete,
exactly like `logos`/`textStyles`/`extrasGroups` (§2.2). Removing an entry
also removes its injected `<link>`; any text layer whose `props.fontFamily`
named the removed family falls back to the brand's primary font role.

### 4.4 `logos`

```json
"logos": [
  { "id": "fern", "label": "Fern", "file": "logos/fern.svg" }
]
```

| Field   | Type   | Req. | Meaning                                          |
|---------|--------|------|--------------------------------------------------|
| `id`    | string | yes  | Stable id, unique within `logos`. For Fernway these are the plants, which is why the card dropdown lists exactly these ids. |
| `label` | string | opt. | Display name. Defaults to `id`.                  |
| `file`  | string | yes  | Path per section 3.                              |

Code looks a logo up by id and uses its `file`. The AI prompt lists each
logo as `id → resolved path` instead of a pattern, so brands are free to mix
file types and folders.

### 4.5 `library`

Grouped by the **layer type** the entry feeds, so the template service and the
Add-layer menu can offer per-type lists. All groups optional.

```json
"library": {
  "image":            [ ImageEntry, … ],   // full-canvas images + colour/gradient presets
  "components":       [ ComponentEntry, … ],// reusable HTML components (html templates)
  "colourTemplates":  [ ColourEntry, … ],  // saved colour-layer fills/gradients
  "videoTemplates":   [ VideoEntry, … ],   // saved video source references
  "audioTemplates":   [ AudioEntry, … ],   // saved audio-layer track references
  "effectTemplates":  [ EffectEntry, … ]   // saved particle-overlay configurations
}
```

`textStyles` (the text templates) stays at the manifest top level (§4.6), not
under `library`, for backwards compatibility.

#### The unified `image` list (was backgrounds / overlays / headers / footers)

Up to schema v1's initial cut the four image categories were separate library
groups (`backgrounds`, `overlays`, `headers`, `footers`). They are now ONE
`image` list: every entry is a full-canvas image (some with transparency), so
there is no header/overlay/footer *type* distinction — each entry just keeps its
own `name`. An optional `role` (`"background"` | `"overlay"` | `"header"` |
`"footer"`) is retained so a template layer or a legacy picker can still ask for
"the header image"; entries without a `role` are treated as backgrounds.

To keep existing image-layer pickers, the Brand Manager and template
`layers[].section` references working unchanged, **the loader derives the four
legacy group arrays** (`library.backgrounds` / `overlays` / `headers` /
`footers`) as filtered views of `library.image` by `role` after every load and
mutation. Those derived arrays are read-only views: the `image` list is the
single source of truth, and only it is exported/persisted (the derived groups
are stripped on export). Colour and gradient background presets live in the same
`image` list, discriminated by `kind` exactly as before (see BackgroundEntry).

**Common fields on every entry** (all groups):

| Field      | Type    | Req. | Meaning                                                     |
|------------|---------|------|-------------------------------------------------------------|
| `id`       | string  | yes  | Unique within its group. Layer instances and templates reference entries by this id, so renaming a label never breaks references. |
| `name`     | string  | yes  | Display name (picker labels, Add-layer menu, auto layer name). |
| `thumb`    | string  | opt. | Thumbnail path per section 3. Falls back to `file` itself for image entries, and to a rendered swatch for colour/gradient entries. Components should always carry one (rendering an iframe to thumbnail on every menu open is too slow). |
| `archived` | boolean | opt. | Default `false`. See 2.2 for semantics.                     |

**ImageEntry** (any entry in the merged `image` list) adds:

| Field  | Type   | Req. | Meaning            |
|--------|--------|------|--------------------|
| `file` | string | yes* | Path per section 3. Required for bitmap images; absent for colour/gradient presets (see BackgroundEntry). |
| `role` | string | opt. | `"background"` \| `"overlay"` \| `"header"` \| `"footer"`. Sorts the entry into a derived legacy group for pickers/templates that ask for one specifically. Absent → treated as `"background"`. No other behaviour attaches to `role`; every image is otherwise full-canvas. |

Image entries populate the per-layer variant pickers (today fed by
`STATIC_DEFAULTS` plus session uploads) and the Add-layer menu. An image
layer created from an entry gets `props.src = resolved(file)` and its picker
lists the whole pool (optionally filtered by `role`).

**BackgroundEntry** is an ImageEntry **or** a colour/gradient preset (all still
part of the one `image` list), discriminated by `kind`:

```json
{ "id": "bg-image-01", "name": "Hills",      "kind": "image",  "file": "assets/background-01.png" },
{ "id": "bg-cream",    "name": "Cream",      "kind": "colour", "value": "#FBF6EA" },
{ "id": "bg-fade",     "name": "Green fade", "kind": "gradient",
  "gradient": { "style": "linear", "angle": 135, "from": "#FBF6EA", "to": "#DCE5D6" } }
```

| `kind`     | Extra fields                                                        |
|------------|---------------------------------------------------------------------|
| `image`    | `file` (required)                                                   |
| `colour`   | `value`: CSS colour (required)                                      |
| `gradient` | `gradient`: `{ style: "linear"\|"radial", angle: number, from: colour, to: colour }` |

Colour and gradient presets map one-to-one onto the existing colour layer
props (`fill`, `solid`, `gradStyle`, `angle`, `gradFrom`, `gradTo`), so
applying a preset is a `layerStore.setProps` call.

**ComponentEntry** (reusable HTML components) adds:

| Field      | Type    | Req. | Meaning                                                   |
|------------|---------|------|-----------------------------------------------------------|
| `file`     | string  | yes* | Path to a complete HTML document per section 3. *Overlay-created entries may instead use `html` (inline string) because the browser cannot write a file; the exporter converts `html` to a `file`. Exactly one of the two must be present. |
| `html`     | string  | yes* | Inline HTML document string. See `file`.                  |
| `width`    | number  | yes  | Component width in px.                                    |
| `height`   | number  | yes  | Component height in px.                                   |
| `position` | object  | opt. | Default placement when inserted: `{ "x": number, "y": number }`, px from the canvas top-left. Defaults to `{0,0}`. Exists because layers have no drag positioning yet; the component must know where it sits. |
| `fields`   | Field[] | opt. | Declared editable fields, see below. Default `[]` (a component with no fields is valid but not editable without AI). |

`width`/`height` are **per component** deliberately: 1160 × 210
is a property of the Fernway deal-card strip, not of the app, and the canvas
itself is already resizable via the platform picker so there is no constant
to inherit from. The AI prompt's dimension line and the html/body sizing rule
are generated from the target component entry (or, for a fresh generation,
from the requested size), never from a hardcoded number.

**Field** (the declared-editable-fields contract, identical to what the AI
already returns, plus `cssVar`):

```json
{ "id": "discount", "label": "Discount %", "type": "text",
  "selector": "#discount", "value": "30" }
```

| Field      | Type   | Req. | Meaning                                                    |
|------------|--------|------|------------------------------------------------------------|
| `id`       | string | yes  | Unique within the component.                               |
| `label`    | string | yes  | Control label.                                             |
| `type`     | string | yes  | `"text"`, `"number"` or `"select"`. Matches the existing AI response contract; new types require a schema version discussion. |
| `selector` | string | yes* | CSS selector of the element whose content the control drives (img → `src`, form element → `value`, otherwise `textContent`; exactly the current `_updateHTMLField` behaviour). |
| `cssVar`   | string | yes* | Alternative to `selector`: a CSS custom property (e.g. `"--card-bg"`) the control sets on the component's `:root`. Exactly one of `selector`/`cssVar` per field. Exists because the AI already externalises every stylistic value as a CSS var; declaring them makes style knobs first-class controls. |
| `value`    | string \| number | yes | Default/current value.                            |
| `options`  | string[] | opt. | For `type:"select"`: the option list.                    |
| `optionsFrom` | string | opt. | For `type:"select"` instead of `options`: either `"logos"` (options are the active brand's logo ids; choosing one writes the logo's resolved `file`) or the id of any `library` section — including an `extrasGroups`-backed group (§4.9) — whose entries become the options, keyed by entry id, writing the chosen entry's resolved `file` into the target. This keeps dropdowns out of the code. |

**ColourEntry** (`library.colourTemplates`) — a saved colour-layer configuration,
one-to-one with the colour-layer props so applying it is a `setProps` call:

| Field       | Type   | Req. | Meaning                                             |
|-------------|--------|------|-----------------------------------------------------|
| `id`,`name` | string | yes  | As common fields above.                             |
| `fill`      | string | yes  | `"solid"` or `"gradient"`.                          |
| `solid`     | colour | opt. | Fill colour when `fill:"solid"`.                    |
| `gradStyle` | string | opt. | `"linear"` \| `"radial"` when `fill:"gradient"`.    |
| `angle`     | number | opt. | Gradient angle in degrees.                          |
| `gradFrom`  | colour | opt. | Gradient start colour.                              |
| `gradTo`    | colour | opt. | Gradient end colour.                                |

**VideoEntry** (`library.videoTemplates`) — a saved video *source reference*.
Never a `blob:` URL (those die with the page): an uploaded clip is stored by its
`mediaId` (bytes already in the `sgg_media` IndexedDB store, see
`js/media-store.js`); a stock clip keeps its remote CDN `src` + `provider`.

| Field        | Type   | Req. | Meaning                                            |
|--------------|--------|------|----------------------------------------------------|
| `id`,`name`  | string | yes  | As common fields above.                            |
| `mediaId`    | string | opt.*| Key into `sgg_media` for an uploaded clip.         |
| `src`        | string | opt.*| Remote/stock CDN URL. *One of `mediaId`/`src`.     |
| `provider`   | string | opt. | `"pexels"` \| `"pixabay"` for a stock clip.        |
| `sourceName` | string | opt. | Original clip name for display.                    |

**AudioEntry** (`library.audioTemplates`) — a saved audio-layer *track
reference* , the same shape as VideoEntry above and for the
same reason: never a `blob:` URL, an uploaded track is stored by its
`mediaId` (`js/media-store.js`), a free-library pick keeps its remote stream
URL + provider. Unlike VideoEntry it also carries `author` (attribution for
the library pick, e.g. the Jamendo artist name).

| Field        | Type   | Req. | Meaning                                            |
|--------------|--------|------|-----------------------------------------------------|
| `id`,`name`  | string | yes  | As common fields above.                            |
| `mediaId`    | string | opt.*| Key into `sgg_media` for an uploaded track.        |
| `src`        | string | opt.*| Remote CDN stream URL. *One of `mediaId`/`src`.    |
| `provider`   | string | opt. | `"jamendo"` for a free-library pick.               |
| `sourceName` | string | opt. | Original track title, for display.                 |
| `author`     | string | opt. | Artist/uploader name, for attribution.              |

The Audio layer's `library.audioTemplates` reads/writes go through
`js/templates.js`'s shared per-type service, via a
`TYPE_CONFIG.audio` entry with the exact same shape as `TYPE_CONFIG.video` —
`listTemplates('audio')` / `saveTemplate('audio', …)` / `deleteTemplate('audio',
…)`, same as Colour/Video/Image.

**EffectEntry** (`library.effectTemplates`) — a saved
particle-overlay configuration: the Effect layer's whole panel state
(js/effect-layer.js's `props`), so applying one is a single `layerStore.
setProps` call, same principle as ColourEntry above.

| Field       | Type     | Req. | Meaning                                              |
|-------------|----------|------|-------------------------------------------------------|
| `id`,`name` | string   | yes  | As common fields above.                                |
| `preset`    | string   | yes  | One of the five built-in shapes (`"dots"`, `"snow"`, `"network"`, `"embers"`, `"bokeh"`) the saved config started from. |
| `density`   | number   | opt. | Particle count.                                        |
| `speed`     | number   | opt. | Motion speed multiplier.                                |
| `size`      | number   | opt. | Particle size in px.                                    |
| `colours`   | string[] | opt. | Particle colours; defaults to the active brand's palette values if absent. |

Reads/writes go through `js/templates.js`'s shared per-type service via a
`TYPE_CONFIG.effect` entry — `listTemplates('effect')` / `saveTemplate('effect',
…)` / `deleteTemplate('effect', …)` — exactly like Colour/Video/Audio. The
Effect layer's panel offers the standard "Choose from template" dropdown +
header bookmark (`js/template-picker.js`) alongside its five built-in preset
tiles, and the Brand Manager surfaces saved entries in their own **Effects**
tab (not folded into Colour — an effect preset isn't a fill any other layer
type could use, so a dedicated tab keeps it equally discoverable without
misdescribing what it's for).

### 4.6 `textStyles`

Named presets for the future Text layer. Each preset sets all typography
controls at once.

```json
{ "id": "headline", "name": "Headline",
  "fontRole": "primary", "size": 58, "weight": 800,
  "colourRole": "textPrimary", "letterSpacing": "-2px", "lineHeight": 1.0,
  "transform": "none", "align": "left" }
```

| Field           | Type   | Req. | Meaning                                                |
|-----------------|--------|------|--------------------------------------------------------|
| `id`, `name`    | string | yes  | As in 4.5.                                             |
| `fontRole`      | string | opt.*| Key into `fonts` (usually `"primary"`).                |
| `fontFamily`    | string | opt.*| Literal CSS font-family; wins over `fontRole` if both. *At least one of the two. |
| `size`          | number | yes  | Font size in px.                                       |
| `weight`        | number | yes  | Font weight.                                           |
| `colourRole`    | string | opt.*| Key into `palette`.                                    |
| `colour`        | string | opt.*| Literal CSS colour; wins over `colourRole`. *At least one of the two. |
| `letterSpacing` | string | opt. | CSS value. Default `"normal"`.                         |
| `lineHeight`    | number | opt. | Unitless. Default `1.2`.                               |
| `transform`     | string | opt. | `"none"`, `"uppercase"`, `"lowercase"`, `"capitalize"`. Default `"none"`. |
| `align`         | string | opt. | `"left"`, `"center"`, `"right"`. Default `"left"`.     |

Role references exist so a palette change re-skins every preset; literals
exist so a preset can deviate without inventing a role. Role plus literal is
allowed and the literal wins, which keeps resolution a one-liner.

### 4.7 `templates`

Optional starting compositions. A template is a serialised layer stack plus
canvas and export metadata; loading one replaces the current composition
(with the usual confirm).

```json
{
  "id": "spring-sale-4",
  "name": "Spring sale x4",
  "title": "Fernway: Spring sale",
  "exportPrefix": "fernway-spring-sale",
  "canvas": { "platformId": "youtube", "typeName": "Thumbnail", "width": 1280, "height": 720 },
  "layers": [ TemplateLayer, … ]
}
```

| Field          | Type   | Req. | Meaning                                             |
|----------------|--------|------|-----------------------------------------------------|
| `id`, `name`   | string | yes  | As in 4.5.                                          |
| `title`        | string | opt. | Document title shown in the top bar. Defaults to `name`. |
| `exportPrefix` | string | opt. | PNG filename prefix; export names files `<exportPrefix>-<date>.png`. Defaults to a slug of `name`. |
| `canvas`       | object | opt. | Passed to `setCanvasSize`. Defaults to the app default. |
| `layers`       | TemplateLayer[] | yes | Ordered **top to bottom**, matching `LAYER_STORE` order semantics (index 0 is the top of the layer list). |

**TemplateLayer** mirrors the runtime layer object (`js/state.js`) minus
runtime-only fields:

| Field       | Type    | Req. | Meaning                                              |
|-------------|---------|------|------------------------------------------------------|
| `id`        | string  | yes  | Layer id, unique within the template.                |
| `type`      | string  | yes  | `"colour"`, `"static"`, `"video"`, `"html"`, `"text"`, `"audio"` . |
| `name`      | string  | yes  | Layer list display name.                             |
| `visible`   | boolean | opt. | Default `true`.                                      |
| `opacity`   | number  | opt. | 0 to 100, default `100`.                             |
| `section`   | string  | opt. | For `static`/`colour` layers referencing the library: the group name (`"headers"`, `"overlays"`, `"footers"`, `"backgrounds"`). Explicit because a static layer could plausibly draw from any image group. |
| `asset`     | string  | opt. | Library entry id within `section`. The loader resolves it into `props.src`/colour props and seeds the layer's variant picker with the whole group. |
| `component` | string  | opt. | For `html` layers: a `library.components` entry id. The loader inserts that component's HTML, fields and dimensions. |
| `props`     | object  | opt. | Type-specific overrides merged over whatever `asset`/`component` resolution produced; same shape as the runtime `props` documented in `js/state.js`. This is where per-template instance data lives, e.g. the four seed deal cards as `props.cards`, and the words shown on them as `props.labels` (`item`, `id`, `discount`, `locked`, `price`, `currency`). |

Instance data lives on the template layer, structure lives on the component:
the deal-card grid component defines the markup and editable fields once,
while `spring-sale-4` supplies the four cards' values. A second template could
reuse the same component with different data.

### 4.8 `ai`

Extra context for the AI generation system prompt. Almost everything the
prompt needs is derived from sections above (name, palette, fonts, logos,
component dimensions), so this section only carries what has no other home:

```json
"ai": {
  "brandLine": "Fernway Plants, a friendly made-up plant shop",
  "extraRules": []
}
```

| Field        | Type     | Req. | Meaning                                             |
|--------------|----------|------|-----------------------------------------------------|
| `brandLine`  | string   | opt. | One-line brand identity for the prompt's `Brand:` line. Defaults to `displayName` plus `description`. |
| `extraRules` | string[] | opt. | Brand-specific rule lines appended to the prompt's rule list. Default `[]`. Keep the response-format contract out of here; that stays brand-independent in code. |

### 4.9 `extrasGroups`

User-defined asset pools beyond the fixed sections (`image`, `colourTemplates`,
`videoTemplates`, `components`): a group the user names and fills from the
Brand Manager's **Extras** tab, consumable by an HTML component field via
`optionsFrom:"<groupId>"` (§4.5's Field table) exactly like the built-in
`optionsFrom:"logos"` case — this section generalises that mechanism to any
group a user creates, rather than adding a second one.

```json
"extrasGroups": [
  { "id": "icons", "label": "Icons", "description": "Rounded payment method icons" }
]
```

| Field         | Type   | Req. | Meaning                                                        |
|---------------|--------|------|------------------------------------------------------------------|
| `id`          | string | yes  | Stable id, unique within `extrasGroups` and never one of the reserved section keys (`image`, `colourTemplates`, `videoTemplates`, `components`, `textStyles`, `logos`, `extrasGroups`, `backgrounds`, `overlays`, `headers`, `footers`) — the Brand Manager generates it as a slug of `label` at creation time and never re-derives it, so a later rename does not change the id (and therefore never breaks an `optionsFrom` reference to it). |
| `label`       | string | yes  | Display name: the group's section title in the Extras tab.        |
| `description` | string | opt. | Free text captured at creation, describing what the group is for. Recorded for **future** AI-assisted generation of the group's contents — as of this schema version nothing generates from it (this app has no image-generation pipeline, only HTML generation), so it is display-only; the Brand Manager shows it as a hint under the group's upload toolbar. |

**Where a group's items actually live:** a group of id `<gid>` stores its
items in `library.<gid>` — ordinary `ImageEntry` objects (§4.5's common
fields plus `file`), using the exact same overlay/upload mechanism as every
other library section (`addLibraryAsset` / `deleteLibraryEntry` /
`renameLibraryEntry` in `js/brand.js`). There is no separate item schema: an
Extras-group item **is** an `ImageEntry`. This is also why `optionsFrom`
needed no new resolution code (`js/ai-html-layer.js` `_optionListFor`/
`_resolveOptionValue`) — it already reads any `library` section generically.

**Logos is not an `extrasGroups` entry.** The built-in Logos group (§4.4)
predates this section, keeps its own top-level `logos` array, and has its own
dedicated rename/delete functions (`renameLogo`/`deleteLogo`); the Brand
Manager's Extras tab simply displays Logos and every `extrasGroups` group
side by side, in that order.

Deleting a group (`deleteExtrasGroup` in `js/brand.js`) deletes every item
under `library.<gid>` first (freeing their blobs), then removes/tombstones
the group's own registry entry — an orphaned `library.<gid>` array with no
registry entry pointing at it is never a valid state.

### 4.10 Template service (`js/templates.js`)

The per-layer-**type** template service is the one API the "+ Add layer" menu
and Brand Manager call to work with the sections above. It stores nothing of its
own: every read/write delegates to `js/brand.js`, which owns the file-manifest +
IndexedDB overlay described in §2. Templates are therefore per-brand and switch
with the active brand (a page reload). Types: `image` | `colour` | `video` |
`text` | `html`.

| Function | Meaning |
|----------|---------|
| `listTemplates(type)` | Non-archived templates of a type (copies). `image` → the merged `library.image` pool; `colour`/`video` → `library.colourTemplates` / `videoTemplates`; `text` → `textStyles`; `html` → `library.components`. |
| `saveTemplate(type, data, name)` | Persist a new template, returns the stored entry. `image` accepts a `{ file: File }` upload (→ `idb://` blob) or a resolved entry object; `colour` takes the colour-layer props; `video` takes a source ref (`mediaId` or remote `src` — a bare `blob:` src is rejected). `text` and `html` throw (text presets are authored in the manifest; html components are saved via the AI flow's `saveComponent`). |
| `deleteTemplate(type, id)` | Remove by id. Overlay-created (`u-`) entries go outright (image blobs freed); file-authored entries get a tombstone (§2.2). |
| `thumbnailFor(type, entry)` | A render-ready descriptor: `{kind:'image',src}`, `{kind:'colour',value}`, `{kind:'gradient',css}`, `{kind:'text',colour,sample}`, or `{kind:'placeholder'}` (e.g. a video ref with no still). |

`brand.js` exposes the generic overlay primitives the service builds on:
`getManifestSection(section)`, `addManifestEntry(section, data)` and
`deleteManifestEntry(section, id)` (used for `colourTemplates` / `videoTemplates`),
alongside the existing image-library mutations (`addLibraryAsset`,
`deleteLibraryEntry`) and `getTextStyles` / `getComponents`.

## 5. Full example: `brands/fernway/`

Fernway is a made-up plant shop and the default brand. It uses every main part
of the format: palette, web font, logos, library images, two components, text
styles, a template with seeded cards, and an AI brand line. Read it alongside
section 4.

## 6. Minimal example: `brands/demo/brand.json`

The smallest useful brand: no components, no templates, its own palette and a
system font. The app must still start cleanly with sensible empty states.

```json
{
  "version": 1,
  "id": "demo",
  "name": "Demo",
  "description": "Minimal second brand for testing brand switching",
  "palette": {
    "pageBackground": "#FFF8F0",
    "surface":        "#FFFFFF",
    "textPrimary":    "#1A1A2E",
    "textMuted":      "#8A8A9E",
    "accent":         "#E85D04"
  },
  "fonts": {
    "primary": { "family": "Georgia", "fallback": "serif" }
  },
  "library": {
    "image": [
      { "id": "bg-cream",  "name": "Cream",  "role": "background", "kind": "colour", "value": "#FFF8F0" },
      { "id": "bg-sunset", "name": "Sunset", "role": "background", "kind": "gradient",
        "gradient": { "style": "linear", "angle": 160, "from": "#E85D04", "to": "#FFBA08" } }
    ]
  },
  "textStyles": [
    { "id": "headline", "name": "Headline", "fontRole": "primary", "size": 64,
      "weight": 700, "colourRole": "textPrimary" }
  ]
}
```

Settings that belong to the app, not to a brand:
canvas dimensions and platform presets (`js/config/canvas.js`,
`js/config/platforms.js`), API endpoints and model ids (`js/config/api.js`),
storage keys (`js/config/storage-keys.js`), and both AI response-format
contracts (generation and edit-patch), which are brand-independent by design.

## 7. Versioning

- `version` is a plain integer, starting at 1.
- Additive, backwards-compatible changes (new optional fields, new library
  groups) do not bump the version; loaders must ignore unknown fields.
- Breaking changes (renamed fields, changed semantics) bump the version and
  ship a migration in the loader (read old, write-through to the overlay in
  new shape). The overlay record carries the same version and migrates the
  same way.
- The loader rejects a manifest with `version` greater than it understands,
  with an error naming the brand and both versions.
