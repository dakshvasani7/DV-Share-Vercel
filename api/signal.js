// POST /api/signal {code, token, msg:{type,payload}}            — push one signaling message (host/guest only)
// GET  /api/signal?code=XXXXXX&token=...&since=N&wait=8         — long-poll: held open until new messages
//        Pending receivers only ever receive join-accepted / join-rejected.
import { roleForAny, pushMsg, getSignal, waitForMessages } from './lib/store.js';
import { send, readBody, fail } from './lib/http.js';

const TYPES = new Set(['offer', 'answer', 'ice', 'bye']);

export default async function handler(req, res) {
  try {
    if (req.method === 'POST') {
      const b = await readBody(req);
      const code = String(b.code || '').trim().toUpperCase();
      const role = await roleForAny(code, b.token);
      if (!role) return send(res, 401, { error: 'Not part of this beam.' });
      if (role === 'pending') return send(res, 403, { error: 'Wait for the sender to accept your request first.' });
      const msg = b.msg || {};
      if (!TYPES.has(msg.type)) return send(res, 400, { error: 'Bad message type.' });
      await pushMsg(code, role, { type: msg.type, payload: msg.payload });
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      const u = new URL(req.url, 'http://localhost');
      const code = (u.searchParams.get('code') || '').toUpperCase();
      const role = await roleForAny(code, u.searchParams.get('token'));
      if (!role) return send(res, 401, { error: 'Not part of this beam.' });
      const since = Math.max(0, parseInt(u.searchParams.get('since') || '0', 10) || 0);
      const waitS = Math.min(20, Math.max(0, parseInt(u.searchParams.get('wait') || '0', 10) || 0));
      if (waitS > 0) await waitForMessages(code, since, waitS * 1000);
      const snap = await getSignal(code, since);
      if (!snap) return send(res, 404, { error: 'Beam ended or expired.' });
      if (role === 'pending') {
        // Only THIS request's decision — never replay a stale accept/reject from an earlier request.
        // decisionIndex lets the client rewind its cursor to just after the decision, so
        // offer/ICE messages that arrived in the same batch are redelivered once it's a guest.
        const di = snap.messages.findIndex((m) =>
          (m.type === 'join-accepted' || m.type === 'join-rejected') && m.payload?.requestId === snap.pendingRequestId);
        snap.decisionIndex = di >= 0 ? since + di : null;
        snap.messages = snap.messages.filter((m) =>
          (m.type === 'join-accepted' || m.type === 'join-rejected') && m.payload?.requestId === snap.pendingRequestId);
      } else {
        snap.messages = snap.messages.filter((m) => m.from !== role);
      }
      delete snap.pendingRequestId;
      return send(res, 200, { ok: true, role, ...snap });
    }
    return send(res, 405, { error: 'GET or POST only.' });
  } catch (err) { return fail(res, err); }
}
