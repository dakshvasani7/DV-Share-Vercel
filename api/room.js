// POST /api/room  {action:'create'|'join'|'close', code, pinHash, token?, name?}
import { createRoom, joinRoom, roleFor, deleteRoom } from './lib/store.js';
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
    if (b.action === 'join') {
      if (!b.pinHash) return send(res, 400, { error: 'PIN required.' });
      const { token, hostName } = await joinRoom(code, String(b.pinHash), String(b.name || 'Receiver').slice(0, 40));
      return send(res, 200, { ok: true, token, code, hostName });
    }
    if (b.action === 'close') {
      const role = await roleFor(code, b.token);
      if (!role) return send(res, 401, { error: 'Not part of this beam.' });
      await deleteRoom(code);
      return send(res, 200, { ok: true });
    }
    return send(res, 400, { error: 'Unknown action.' });
  } catch (err) { return fail(res, err); }
}
