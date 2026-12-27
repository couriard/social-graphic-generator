// Clip editor modal — phone-style trim handles + split-at-point.
//
// Pure metadata editing: nothing is re-encoded. Trimming just records new in/out
// seconds on the clip (the player seeks to `in` and stops at `out`; the export
// pipeline renders exactly that range). Splitting turns one clip into two
// playlist entries that share the same source with adjacent in/out ranges.
//
// Built entirely in JS: the modal is
// created on open and removed on close. Styling lives in css/video-layer.css
// under the .clip-editor-* prefix.

let _active = null;   // the currently-open editor's teardown, so a second open closes the first

// clip: the clip descriptor { src, in, out, duration, name, ... }
// handlers: { onTrim({in,out}), onSplit(atSeconds) }
export function openClipEditor(clip, handlers = {}) {
  if (_active) _active();

  const overlay = document.createElement('div');
  overlay.className = 'clip-editor-overlay';
  overlay.innerHTML = `
    <div class="clip-editor" role="dialog" aria-modal="true" aria-label="Trim clip">
      <div class="clip-editor-head">
        <span class="ce-title">Trim &amp; split</span>
        <button class="ce-close" aria-label="Close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>
      <div class="ce-preview"><video class="ce-video" muted playsinline></video></div>
      <div class="ce-readout">
        <span class="ce-in-time">0:00.0</span>
        <span class="ce-sel-len">0.0s selected</span>
        <span class="ce-out-time">0:00.0</span>
      </div>
      <div class="ce-strip">
        <div class="ce-range"></div>
        <div class="ce-handle ce-handle-in" tabindex="0" aria-label="Trim start"></div>
        <div class="ce-handle ce-handle-out" tabindex="0" aria-label="Trim end"></div>
        <div class="ce-playhead"></div>
      </div>
      <div class="ce-actions">
        <button class="ce-btn ce-split">Split at playhead</button>
        <div class="ce-actions-right">
          <button class="ce-btn ce-cancel">Cancel</button>
          <button class="ce-btn ce-apply primary">Apply trim</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const video   = overlay.querySelector('.ce-video');
  const strip   = overlay.querySelector('.ce-strip');
  const rangeEl = overlay.querySelector('.ce-range');
  const hIn     = overlay.querySelector('.ce-handle-in');
  const hOut    = overlay.querySelector('.ce-handle-out');
  const playhead = overlay.querySelector('.ce-playhead');
  const inTimeEl = overlay.querySelector('.ce-in-time');
  const outTimeEl = overlay.querySelector('.ce-out-time');
  const selLenEl = overlay.querySelector('.ce-sel-len');

  let duration = clip.duration || 0;
  let inT = Math.max(0, clip.in || 0);
  let outT = clip.out != null ? clip.out : (duration || 0);
  let playT = inT;

  video.src = clip.src;
  video.muted = true;

  function fmt(s) {
    s = Math.max(0, s || 0);
    const m = Math.floor(s / 60);
    const sec = (s % 60).toFixed(1).padStart(4, '0');
    return `${m}:${sec}`;
  }

  function frac(t) { return duration > 0 ? Math.max(0, Math.min(1, t / duration)) : 0; }

  function paint() {
    const inF = frac(inT), outF = frac(outT), pF = frac(playT);
    hIn.style.left = (inF * 100) + '%';
    hOut.style.left = (outF * 100) + '%';
    rangeEl.style.left = (inF * 100) + '%';
    rangeEl.style.width = ((outF - inF) * 100) + '%';
    playhead.style.left = (pF * 100) + '%';
    inTimeEl.textContent = fmt(inT);
    outTimeEl.textContent = fmt(outT);
    selLenEl.textContent = (outT - inT).toFixed(1) + 's selected';
  }

  video.addEventListener('loadedmetadata', () => {
    if (!duration && Number.isFinite(video.duration)) duration = video.duration;
    if (clip.out == null) outT = duration;
    if (outT > duration) outT = duration;
    playT = inT;
    try { video.currentTime = inT; } catch {}
    paint();
  });

  // Seek the preview when scrubbing (debounced to the element's seek speed).
  function seekTo(t) {
    playT = Math.max(inT, Math.min(t, outT));
    try { video.currentTime = playT; } catch {}
    paint();
  }

  // Map a clientX to a time on the strip.
  function xToTime(clientX) {
    const r = strip.getBoundingClientRect();
    const f = r.width ? (clientX - r.left) / r.width : 0;
    return Math.max(0, Math.min(1, f)) * duration;
  }

  // Generic pointer drag for the two handles + the strip (scrub).
  function beginDrag(kind, startX) {
    const move = (ev) => {
      const t = xToTime(ev.clientX ?? startX);
      if (kind === 'in')  { inT = Math.min(t, outT - 0.1); if (inT < 0) inT = 0; if (playT < inT) seekTo(inT); }
      else if (kind === 'out') { outT = Math.max(t, inT + 0.1); if (outT > duration) outT = duration; if (playT > outT) seekTo(outT); }
      else { seekTo(t); }
      paint();
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }

  hIn.addEventListener('pointerdown', e => { e.preventDefault(); beginDrag('in', e.clientX); });
  hOut.addEventListener('pointerdown', e => { e.preventDefault(); beginDrag('out', e.clientX); });
  strip.addEventListener('pointerdown', e => {
    if (e.target === hIn || e.target === hOut) return;
    seekTo(xToTime(e.clientX));
    beginDrag('scrub', e.clientX);
  });

  // Keyboard nudge on focused handles (accessibility + fine control).
  function nudge(el, kind) {
    el.addEventListener('keydown', e => {
      const step = e.shiftKey ? 1 : 0.1;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const d = e.key === 'ArrowLeft' ? -step : step;
        if (kind === 'in')  inT = Math.max(0, Math.min(inT + d, outT - 0.1));
        else                outT = Math.max(inT + 0.1, Math.min(outT + d, duration));
        paint();
      }
    });
  }
  nudge(hIn, 'in'); nudge(hOut, 'out');

  function close() {
    document.removeEventListener('keydown', onKey);
    try { video.pause(); } catch {}
    overlay.remove();
    _active = null;
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);

  overlay.querySelector('.ce-close').addEventListener('click', close);
  overlay.querySelector('.ce-cancel').addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  overlay.querySelector('.ce-apply').addEventListener('click', () => {
    handlers.onTrim?.({ in: inT, out: outT });
    close();
  });

  overlay.querySelector('.ce-split').addEventListener('click', () => {
    // Split at the playhead if it sits inside the selection; otherwise at the
    // selection midpoint. Guard against slivers.
    let at = playT;
    if (at <= inT + 0.05 || at >= outT - 0.05) at = (inT + outT) / 2;
    handlers.onSplit?.(at);
    close();
  });

  _active = close;
  paint();
}
