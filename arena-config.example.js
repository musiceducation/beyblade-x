/**
 * Copy to arena-config.local.js and fill in public values.
 * Copy arena-secrets.example.json → arena-secrets.local.json for the Cloudflare Arena API key.
 */
window.ARENA_CONFIG = {
  /** Unique id for this event (same value in cloud-player VITE_EVENT_SLUG) */
  eventSlug: 'mie-mie-2026',

  /** BEYBATTLE Cloudflare Workers URL — web portal, rooms API, replays, live */
  playerPortalUrl: 'https://beybattle-api.YOUR_SUBDOMAIN.workers.dev',
  roomsApiBase: 'https://beybattle-api.YOUR_SUBDOMAIN.workers.dev',
  cloudflareApiUrl: 'https://beybattle-api.YOUR_SUBDOMAIN.workers.dev',

  /** MatchMaster Cloudflare Workers API URL (default) */
  matchMasterApiBase: 'https://matchmaster-api.matchmaster-mm.workers.dev',
};
