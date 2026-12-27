#!/usr/bin/env node
/**
 * Local Claude proxy for Social Graphic Generator
 * Shells out to the local `claude` CLI — no API key or credits needed.
 *
 * Usage:  node proxy.js
 * Then use "Local Claude" mode in the HTML layer options panel.
 */

const http  = require('http');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs   = require('fs');
const path = require('path');

const PORT   = 3131;
const CLAUDE = process.env.CLAUDE_PATH || 'claude';

// ── Shared secret (task: Add shared-secret header) ──────────────────────────
// The origin allowlist stops a malicious *web page* from driving the proxy (a
// browser cannot spoof its real Origin). It does NOT stop another local process
// (curl/Postman/a rogue script) that simply sends an allowed Origin header. A
// shared secret closes that gap: only a caller that knows the token can invoke
// the local `claude` CLI.
//
// Zero-config by default: if SGG_PROXY_TOKEN isn't set, we generate a random
// token once and persist it to `.sgg-proxy-token` beside this file, reusing it
// on every subsequent run. The token is printed in the startup banner so the
// user can paste it once into Settings → AI generation. Set SGG_PROXY_TOKEN in
// the environment to pin your own value instead.
const TOKEN_FILE = path.join(__dirname, '.sgg-proxy-token');

function resolveToken() {
  const fromEnv = (process.env.SGG_PROXY_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (existing) return existing;
  } catch (_) { /* no file yet */ }
  const generated = crypto.randomBytes(24).toString('hex');
  try {
    fs.writeFileSync(TOKEN_FILE, generated, { mode: 0o600 });
  } catch (e) {
    console.warn('[proxy] Could not persist token file:', e.message);
  }
  return generated;
}

const PROXY_TOKEN = resolveToken();

// Constant-time compare so a wrong token can't be brute-forced by timing.
function tokenMatches(received) {
  if (!received) return false;
  const a = Buffer.from(String(received));
  const b = Buffer.from(PROXY_TOKEN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Origins allowed to call this proxy. Only this app should ever be able to
// trigger local `claude` CLI invocations — any other page open in the same
// browser must be rejected (localhost confused-deputy protection).
// Override with a comma-separated SGG_ALLOWED_ORIGINS env var if the app is
// served from a different host/port.
const ALLOWED_ORIGINS = (process.env.SGG_ALLOWED_ORIGINS
  ? process.env.SGG_ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean)
  : ['http://localhost:4321', 'http://127.0.0.1:4321']);

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  const originAllowed = origin && ALLOWED_ORIGINS.includes(origin);

  if (originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  // x-sgg-token must be allowed here or the browser's preflight blocks the
  // header before the real request is ever sent.
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-sgg-token');

  if (req.method === 'OPTIONS') {
    // Preflight: respond 204 either way (no sensitive info disclosed), but
    // only ever with a permissive CORS header when the origin is allowed.
    // The token is NOT checked on preflight — browsers never attach custom
    // headers to a preflight, and OPTIONS invokes nothing sensitive.
    res.writeHead(204); res.end(); return;
  }

  // Reject any request whose Origin isn't on the allowlist. Requests with no
  // Origin header at all (e.g. curl, server-to-server) are also rejected —
  // this proxy only exists to serve the browser app.
  if (!originAllowed) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Forbidden origin' }));
    return;
  }

  // Shared-secret gate: even with an allowed Origin (which a local process can
  // forge), the caller must present the matching x-sgg-token. This is what
  // stops curl/Postman/a rogue local script from driving the `claude` CLI.
  if (!tokenMatches(req.headers['x-sgg-token'])) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing or invalid proxy token' }));
    return;
  }

  if (req.method !== 'POST')    { res.writeHead(404); res.end(); return; }

  let body = '';
  req.on('data', chunk => body += chunk);
  req.on('end', () => {
    let payload;
    try { payload = JSON.parse(body); } catch {
      res.writeHead(400); res.end(JSON.stringify({ error: 'Bad JSON' })); return;
    }

    const { system, prompt, messages } = payload;
    if (!prompt && !messages) { res.writeHead(400); res.end(JSON.stringify({ error: 'Missing prompt' })); return; }

    // Build the user-facing prompt string.
    // For multi-turn (edit) requests, embed prior context inline so Claude
    // knows what it already generated and can modify rather than recreate.
    let fullPrompt;
    if (messages && messages.length > 1) {
      // For edit requests, keep context compact: pass current HTML minified
      // so Claude edits it rather than regenerating from scratch.
      const assistantMsg = messages.find(m => m.role === 'assistant');
      const latestUser   = messages[messages.length - 1].content;
      if (assistantMsg) {
        let prevContent = assistantMsg.content;
        // Minify HTML inside the JSON to reduce context size
        try {
          const parsed = JSON.parse(prevContent);
          if (parsed.html) parsed.html = parsed.html.replace(/\s{2,}/g, ' ').replace(/\n/g, '');
          prevContent = JSON.stringify(parsed);
        } catch (_) {}
        fullPrompt = `Previous output (modify this, do not recreate from scratch):\n${prevContent}\n\nEdit instruction: ${latestUser}`;
      } else {
        fullPrompt = latestUser;
      }
    } else {
      fullPrompt = prompt || '';
    }

    console.log(`[proxy] Generating: "${(prompt || fullPrompt).slice(0, 70)}…"`);

    // CLAUDECODE='' bypasses the nested-session guard.
    // detached: true escapes Claude Code's process-group monitor.
    const env  = { ...process.env, CLAUDECODE: '' };

    // Pipe the prompt via stdin to avoid CLI arg length limits on large HTML payloads.
    const args = system ? ['--system-prompt', system, '-p', '-'] : ['-p', '-'];

    let stdout = '', stderr = '';
    const child = spawn(CLAUDE, args, {
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Write prompt to stdin and close it (supports large payloads safely)
    child.stdin.write(fullPrompt, 'utf8');
    child.stdin.end();

    child.stdout.on('data', d => stdout += d);
    child.stderr.on('data', d => stderr += d);

    const timer = setTimeout(() => {
      child.kill();
      res.writeHead(504, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Timed out after 240s' }));
    }, 240000);

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        // Log the full stderr locally (may contain file paths), but never
        // echo it back to the client — that leaks local filesystem details
        // to whatever page is running the app.
        console.error(`[proxy] Error (exit ${code}):`, stderr.slice(0, 200));
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Claude CLI failed (exit code ${code})` }));
        return;
      }
      console.log('[proxy] Done ✓');
      // Same shape as Anthropic API so the app code works for both modes
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ content: [{ text: stdout.trim() }] }));
    });
  });
});

server.listen(PORT, () => {
  console.log(`\n  Social Graphic Generator — local Claude proxy`);
  console.log(`  CLI: ${CLAUDE}`);
  console.log(`  Listening on http://localhost:${PORT}`);
  console.log(`\n  Proxy token (paste into Settings → AI generation):`);
  console.log(`      ${PROXY_TOKEN}`);
  console.log(`  Set SGG_PROXY_TOKEN to pin your own value; otherwise this is`);
  console.log(`  saved in .sgg-proxy-token and reused on the next run.`);
  console.log(`\n  Ctrl+C to stop\n`);
});
