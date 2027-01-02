import { STORE_KIND } from './lib/store.js';
import { send } from './lib/http.js';

// TURN servers for strict NAT/CGNAT pairs. The client always has built-in fallbacks;
// these env-provided servers (your own TURN) take priority when configured:
//  - TURN_URLS="turn:turn.example.com:3478,turns:turn.example.com:443" (+ TURN_USERNAME / TURN_CREDENTIAL)
//  - Metered.ca: METERED_DOMAIN=your-subdomain METERED_API_KEY=... (ephemeral creds, cached 30 min)
//    or METERED_CREDENTIALS_URL=https://… full override URL.
let meteredCache = null, meteredAt = 0;
async function envIceServers() {
  const servers = [];
  if (process.env.TURN_URLS) {
    const urls = process.env.TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean);
    if (urls.length) servers.push({
      urls,
      ...(process.env.TURN_USERNAME ? { username: process.env.TURN_USERNAME } : {}),
      ...(process.env.TURN_CREDENTIAL ? { credential: process.env.TURN_CREDENTIAL } : {}),
    });
  }
  const credsUrl = process.env.METERED_CREDENTIALS_URL
    || (process.env.METERED_API_KEY && process.env.METERED_DOMAIN
      ? `https://${process.env.METERED_DOMAIN}.metered.live/api/v1/turn/credentials?apiKey=${process.env.METERED_API_KEY}`
      : null);
  if (credsUrl && (!meteredCache || Date.now() - meteredAt > 30 * 60 * 1000)) {
    try {
      const r = await fetch(credsUrl);
      if (r.ok) {
        const d = await r.json().catch(() => null);
        const arr = Array.isArray(d) ? d : d?.iceServers;
        if (Array.isArray(arr) && arr.length) { meteredCache = arr; meteredAt = Date.now(); }
      }
    } catch { /* fall through to built-in TURN */ }
  }
  if (meteredCache) servers.push(...meteredCache);
  return servers;
}

export default async function handler(req, res) {
  send(res, 200, {
    ok: true,
    app: 'dropbeam',
    store: STORE_KIND,
    turn: Boolean(process.env.TURN_URLS || process.env.METERED_API_KEY || process.env.METERED_CREDENTIALS_URL),
    iceServers: await envIceServers(),
    time: new Date().toISOString(),
  });
}
