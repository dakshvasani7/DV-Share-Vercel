// Local / LAN server: serves the web app (public/) + the same /api used on Vercel.
// Run: npm start   → open the printed localhost URL, or the LAN URL from your phone
// (same Wi-Fi). Files still travel WebRTC device-to-device; this server only does
// PIN-checked signaling, exactly like the Vercel deployment.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import roomHandler from './api/room.js';
import signalHandler from './api/signal.js';
import healthHandler from './api/health.js';

const root = join(fileURLToPath(import.meta.url), '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const apiRoutes = { '/api/room': roomHandler, '/api/signal': signalHandler, '/api/health': healthHandler };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const handler = apiRoutes[url.pathname];
    if (handler) return await handler(req, res);

    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end('Forbidden'); }
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] || 'application/octet-stream',
      'Cache-Control': url.pathname === '/sw.js' ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
});

const PORT = process.env.PORT || 8080;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  ⚡ DropBeam running`);
  console.log(`     This PC : http://localhost:${PORT}`);
  for (const ifs of Object.values(networkInterfaces()))
    for (const i of ifs || [])
      if (i.family === 'IPv4' && !i.internal)
        console.log(`     Phone   : http://${i.address}:${PORT}   (same Wi-Fi, keep this window open)`);
  console.log('');
});
