// API endpoints and request constants — single source of truth.
// Consumed by: ai-html-layer.js (local proxy + Anthropic), video-layer.js
// (Pexels/Pixabay search).
export const API = {
  localProxy: {
    baseUrl: 'http://localhost:3131',
  },
  anthropic: {
    messagesUrl: 'https://api.anthropic.com/v1/messages',
    // Current cost-effective Sonnet — good fit for small HTML-layer generations.
    // One source of truth for model IDs, defined here only.
    model: 'claude-sonnet-5',
    version: '2023-06-01',
    maxTokens: 1024, // patches are tiny
    timeoutMs: 120000, // ~120s; see js/ai-html-layer.js generateHTMLLayer()
  },
  pexels: {
    videoSearchUrl: 'https://api.pexels.com/videos/search',
  },
  pixabay: {
    videoSearchUrl: 'https://pixabay.com/api/videos/',
  },
  // Free background-music library for the Audio layer's search tab. Verified against Freesound (general CC sound-effects library,
  // API key needs an application-review step) and Pixabay (its public API docs
  // cover Images/Videos only — no music endpoint): Jamendo wins because it is a
  // music-only catalogue, the client_id is self-serve free at
  // devportal.jamendo.com, and the endpoint sends
  // `access-control-allow-origin: *` (confirmed by a live request), so it can
  // be called directly from the browser exactly like Pexels/Pixabay — no proxy.
  jamendo: {
    trackSearchUrl: 'https://api.jamendo.com/v3.0/tracks/',
  },
  perPage: 12,
};
