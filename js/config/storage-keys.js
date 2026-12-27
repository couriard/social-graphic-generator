// localStorage key names — single source of truth, no magic strings at call sites.
// Consumed by: ai-html-layer.js, video-layer.js.
export const STORAGE_KEYS = {
  claudeApiKey:      'sgg_claude_api_key',
  pexelsKey:          'sgg_pexels_key',
  pixabayKey:         'sgg_pixabay_key',
  // Jamendo client_id — free background-music library search in the Audio
  // layer panel. Same storage pattern as the Pexels/Pixabay
  // keys above.
  jamendoClientId:    'sgg_jamendo_client_id',
  htmlPromptHistory:  'sgg_html_prompt_history',
  htmlSource:         'sgg_html_source',
  // Shared secret for the Local Claude proxy (task: proxy shared-secret). The
  // proxy prints this token on startup; the user pastes it into Settings once.
  // Sent as the x-sgg-token header on every proxy fetch so a rogue local
  // process (curl/Postman) can't drive the CLI even with a spoofed Origin.
  proxyToken:         'sgg_proxy_token',
  // Active brand id (SCHEMA.md §1). Tiny scalar; the brand overlay itself lives
  // in IndexedDB, not here. Read by js/brand.js.
  activeBrand:        'sgg_active_brand',
  // Autosave: the serialised composition JSON (schema version 1). Media blobs
  // live in IndexedDB (see js/media-store.js), referenced by mediaId from here.
  autosave:           'sgg_autosave',
  // Which saved-projects-library entry (js/persistence.js, IndexedDB db
  // "sgg_projects") the current session is linked to, so Save updates that
  // entry instead of forking a duplicate after a reload. Cleared whenever the
  // session stops being that project (New project, opening an external file).
  currentProjectId:  'sgg_current_project_id',
};
