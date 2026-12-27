// Small WebGL harness for the vendored gl-transitions shaders (shaders.js).
//
// gl-transitions (https://github.com/gl-transitions/gl-transitions, MIT) defines
// each transition as a `vec4 transition(vec2 uv)` GLSL function that samples the
// outgoing/incoming clips via getFromColor / getToColor. This harness wraps one
// such function in a full fragment shader, uploads the two clip frames as
// textures, and draws the blended result onto an output canvas for a given
// progress (0..1).
//
// Textures are uploaded from ordinary 2D canvases that the caller has already
// sized and cover-cropped to the destination box, so the shader works in a plain
// 0..1 UV square and object-fit:cover is handled before we ever reach the GPU.
//
// When WebGL is unavailable (or a program fails to compile) the renderer degrades
// to a 2D-canvas crossfade — honest and dependency-free — so a transition always
// produces *something* rather than a black frame.

import { SHADERS } from './shaders.js';

const VERT = `
  attribute vec2 position;
  varying vec2 _uv;
  void main() {
    _uv = position * 0.5 + 0.5;
    gl_Position = vec4(position, 0.0, 1.0);
  }
`;

// Boilerplate wrapped around each transition's own GLSL. getFromColor/getToColor
// sample the pre-cropped frame textures; the textures are uploaded with
// UNPACK_FLIP_Y so (0,0) is bottom-left, matching gl-transitions' convention.
function fragmentSource(glsl) {
  return `
    precision highp float;
    varying vec2 _uv;
    uniform sampler2D from, to;
    uniform float progress, ratio;
    vec4 getFromColor(vec2 uv) { return texture2D(from, uv); }
    vec4 getToColor(vec2 uv)   { return texture2D(to, uv); }
    ${glsl}
    void main() { gl_FragColor = transition(_uv); }
  `;
}

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('shader compile failed: ' + log);
  }
  return sh;
}

export function createTransitionRenderer(canvas) {
  let gl = null;
  let webglOK = false;
  const programs = new Map();   // shaderId -> { program, locations }
  let texFrom = null, texTo = null, quad = null;
  const ctx2d = () => canvas.getContext('2d');

  function initGL() {
    if (gl !== null) return webglOK;
    try {
      gl = canvas.getContext('webgl', { premultipliedAlpha: false, alpha: true })
        || canvas.getContext('experimental-webgl');
    } catch { gl = null; }
    if (!gl) { webglOK = false; return false; }

    quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    texFrom = _makeTex(gl);
    texTo = _makeTex(gl);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    webglOK = true;
    return true;
  }

  function _makeTex(gl) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  }

  function getProgram(shaderId) {
    if (programs.has(shaderId)) return programs.get(shaderId);
    const def = SHADERS[shaderId];
    if (!def) return null;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragmentSource(def.glsl));
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      programs.set(shaderId, null);
      return null;
    }
    const locations = {
      position: gl.getAttribLocation(program, 'position'),
      from: gl.getUniformLocation(program, 'from'),
      to: gl.getUniformLocation(program, 'to'),
      progress: gl.getUniformLocation(program, 'progress'),
      ratio: gl.getUniformLocation(program, 'ratio'),
      custom: {},
    };
    for (const [name, spec] of Object.entries(def.uniforms || {})) {
      locations.custom[name] = { loc: gl.getUniformLocation(program, name), ...spec };
    }
    const entry = { program, locations };
    programs.set(shaderId, entry);
    return entry;
  }

  function _uploadTex(tex, source) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  // Draw the blend for `shaderId` at `progress` using the two pre-cropped frame
  // canvases. Falls back to a 2D crossfade on any WebGL problem.
  function render(shaderId, fromCanvas, toCanvas, progress) {
    // `crossfade` is our friendly name for the `fade` shader.
    const realId = shaderId === 'crossfade' ? 'fade' : shaderId;
    if (!initGL()) return _fallback2D(fromCanvas, toCanvas, progress);
    const entry = getProgram(realId) || getProgram('fade');
    if (!entry) return _fallback2D(fromCanvas, toCanvas, progress);

    const { program, locations } = entry;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);

    gl.activeTexture(gl.TEXTURE0); _uploadTex(texFrom, fromCanvas); gl.uniform1i(locations.from, 0);
    gl.activeTexture(gl.TEXTURE1); _uploadTex(texTo, toCanvas);     gl.uniform1i(locations.to, 1);

    gl.uniform1f(locations.progress, progress);
    if (locations.ratio) gl.uniform1f(locations.ratio, canvas.width / canvas.height);
    for (const spec of Object.values(locations.custom)) {
      if (!spec.loc) continue;
      if (spec.type === 'float') gl.uniform1f(spec.loc, spec.value);
      else if (spec.type === 'vec2') gl.uniform2fv(spec.loc, spec.value);
      else if (spec.type === 'vec3') gl.uniform3fv(spec.loc, spec.value);
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(locations.position);
    gl.vertexAttribPointer(locations.position, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // 2D crossfade: outgoing frame, then incoming frame at alpha = progress.
  function _fallback2D(fromCanvas, toCanvas, progress) {
    const ctx = ctx2d();
    if (!ctx) return;
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (fromCanvas) ctx.drawImage(fromCanvas, 0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = Math.max(0, Math.min(1, progress));
    if (toCanvas) ctx.drawImage(toCanvas, 0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 1;
  }

  function isWebGL() { return webglOK; }

  function dispose() {
    if (!gl) return;
    for (const e of programs.values()) { if (e) gl.deleteProgram(e.program); }
    programs.clear();
    if (texFrom) gl.deleteTexture(texFrom);
    if (texTo) gl.deleteTexture(texTo);
    if (quad) gl.deleteBuffer(quad);
    gl = null; webglOK = false;
  }

  return { render, isWebGL, dispose };
}
