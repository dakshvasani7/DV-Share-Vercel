// POST /api/signal {code, token, msg:{type,payload}}   — push one signaling message
// GET  /api/signal?code=XXXXXX&token=...&since=N       — poll new messages (sender filter client-side)
import { roleFor, pushMsg, getSignal } from './lib/store.js';
import { send, readBody, fail } from './lib/http.js';

const TYPES = new Set(['offer', 'answer', 'ice', 'peer-joined', 'bye']);

export default async function handler(req, res) {
  try {
    if (req.method === 'POST') {
      const b = await readBody(req);
      const code = String(b.code || '').trim().toUpperCase();
      const role = await roleFor(code, b.token);
      if (!role) return send(res, 401, { error: 'Not part of this beam.' });
      const msg = b.msg || {};
      if (!TYPES.has(msg.type)) return send(res, 400, { error: 'Bad message type.' });
      await pushMsg(code, role, { type: msg.type, payload: msg.payload, });
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      const u = new URL(req.url, 'http://localhost');
      const code = (u.searchParams.get('code') || '').toUpperCase();
      const role = await roleFor(code, u.searchParams.get('token'));
      if (!role) return send(res, 401, { error: 'Not part of this beam.' });
      const since = Math.max(0, parseInt(u.searchParams.get('since') || '0', 10) || 0);
      const snap = await getSignal(code, since);
      if (!snap) return send(res, 404, { error: 'Beam ended or expired.' });
      // Each side only needs the other's messages; keep 'peer-joined' for the host.
      snap.messages = snap.messages.filter((m) => m.from !== role);
      return send(res, 200, { ok: true, role, ...snap });
    }
    return send(res, 405, { error: 'GET or POST only.' });
  } catch (err) { return fail(res, err); }
}
