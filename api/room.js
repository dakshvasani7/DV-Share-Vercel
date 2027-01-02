// POST /api/room
//  {action:'create', code, pinHash, name}                       → sender creates a beam
//  {action:'join-request', code, pinHash, name}                 → receiver asks (PIN-checked, needs sender Accept)
//  {action:'respond', code, token, requestId, accept}           → sender accepts/rejects a join request
//  {action:'cancel-request', code, token}                       → receiver withdraws a pending request
//  {action:'close', code, token}                                → either side ends the beam
import { createRoom, requestJoin, respondJoin, cancelRequest, roleForAny, deleteRoom } from './lib/store.js';
import { send, readBody, fail } from './lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only.' });
  try {
    const b = await readBody(req);
    const code = String(b.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) return send(res, 400, { error: 'Code must be 6 characters.' });

    if (b.action === 'create') {
      if (!b.pinHash) return send(res, 400, { error: 'PIN required.' });
      const { token } = await createRoom(code, String(b.pinHash), String(b.name || 'Sender').slice(0, 40));
      return send(res, 201, { ok: true, token, code });
    }
    if (b.action === 'join-request' || b.action === 'join') {
      if (!b.pinHash) return send(res, 400, { error: 'PIN required.' });
      const { joinToken, requestId, hostName } = await requestJoin(code, String(b.pinHash), String(b.name || 'Receiver').slice(0, 40));
      return send(res, 200, { ok: true, pending: true, joinToken, requestId, hostName, code });
    }
    if (b.action === 'respond') {
      const data = await respondJoin(code, b.token, String(b.requestId || ''), b.accept === true);
      return send(res, 200, { ok: true, ...data });
    }
    if (b.action === 'cancel-request') {
      await cancelRequest(code, b.token);
      return send(res, 200, { ok: true });
    }
    if (b.action === 'close') {
      const role = await roleForAny(code, b.token);
      if (!role || role === 'pending') return send(res, 401, { error: 'Not part of this beam.' });
      await deleteRoom(code);
      return send(res, 200, { ok: true });
    }
    return send(res, 400, { error: 'Unknown action.' });
  } catch (err) { return fail(res, err); }
}
