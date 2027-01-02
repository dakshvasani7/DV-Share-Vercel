// Shared helpers for the Node-style handlers (used by both Vercel and server.mjs).
export function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body; // Vercel pre-parsed
  if (req.body && typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch { return {}; }
}

export const fail = (res, err) => send(res, err.status || 500, { error: err.message || 'Something went wrong.' });
