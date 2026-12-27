// Vendored GLSL transition shaders from the gl-transitions project.
//
// Source:  https://github.com/gl-transitions/gl-transitions
// Licence: MIT (see https://github.com/gl-transitions/gl-transitions/blob/master/LICENSE)
//
// Each shader follows the gl-transitions authoring contract: it defines a
//   vec4 transition(vec2 uv)
// function and may read the uniforms `progress` (0..1), `ratio` (w/h) and any
// shader-specific uniforms declared below. The pixels of the outgoing and
// incoming clips are read with getFromColor(uv) / getToColor(uv), which our
// harness (renderer.js) provides. Only shaders with NO extra image samplers are
// vendored, so each is a pure two-texture blend that our WebGL harness can drive.
//
// `uniforms` lists each shader-specific uniform with the default value the
// original transition ships with, so the harness can set them without the app
// needing to know shader internals.

// ── fade (crossfade) — author: gre — MIT ────────────────────────────────────
// The simplest transition: linearly mix outgoing into incoming.
export const fade = {
  id: 'fade',
  name: 'Crossfade',
  author: 'gre',
  uniforms: {},
  glsl: `
    // Author: gre
    // License: MIT
    vec4 transition (vec2 uv) {
      return mix(getFromColor(uv), getToColor(uv), progress);
    }
  `,
};

// ── directional wipe — after "Directional" by Gaëtan Renaudeau — MIT ────────
// A soft-edged wipe that slides the incoming clip in from a direction. Default
// direction is left-to-right. `smoothness` softens the moving edge.
export const wipe = {
  id: 'wipe',
  name: 'Wipe',
  author: 'Gaëtan Renaudeau',
  uniforms: {
    direction: { type: 'vec2', value: [1, 0] },
    smoothness: { type: 'float', value: 0.5 },
  },
  glsl: `
    // Author: Gaëtan Renaudeau (adapted)
    // License: MIT
    uniform vec2 direction;   // = vec2(1.0, 0.0)
    uniform float smoothness; // = 0.5
    const vec2 center = vec2(0.5, 0.5);
    vec4 transition (vec2 uv) {
      vec2 v = normalize(direction);
      v /= abs(v.x) + abs(v.y);
      float d = v.x * center.x + v.y * center.y;
      float m = 1.0 - smoothstep(-smoothness, 0.0,
                  v.x * uv.x + v.y * uv.y - (d - 0.5 + progress * (1.0 + smoothness)));
      return mix(getFromColor(uv), getToColor(uv), m);
    }
  `,
};

// ── radial (angular clock wipe) — author: gre — MIT ─────────────────────────
// Sweeps the incoming clip in around the centre like a clock hand.
export const radial = {
  id: 'radial',
  name: 'Radial',
  author: 'gre',
  uniforms: {
    smoothness: { type: 'float', value: 1.0 },
  },
  glsl: `
    // Author: gre
    // License: MIT
    uniform float smoothness; // = 1.0
    const float PI = 3.141592653589793;
    vec4 transition(vec2 p) {
      vec2 rp = p * 2.0 - 1.0;
      return mix(
        getToColor(p),
        getFromColor(p),
        smoothstep(0.0, smoothness, atan(rp.y, rp.x) - (progress - 0.5) * PI * 2.5)
      );
    }
  `,
};

// Registry keyed by transition id. `crossfade` is an alias of `fade` used as the
// app's default / fallback name.
export const SHADERS = { fade, wipe, radial };

// The transition types the UI offers, in menu order. `none` and `crossfade`
// are handled specially (crossfade maps to the `fade` shader, or the 2D
// canvas fallback when WebGL is unavailable).
export const TRANSITION_TYPES = [
  { id: 'none',      label: 'None' },
  { id: 'crossfade', label: 'Crossfade' },
  { id: 'wipe',      label: 'Wipe' },
  { id: 'radial',    label: 'Radial' },
];
