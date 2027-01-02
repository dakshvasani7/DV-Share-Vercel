// Room + signaling store shared by Vercel functions and the local Node server (server.mjs).
//
// Backends, in order:
//  1. Upstash Redis REST (or Vercel KV) — set UPSTASH_REDIS_REST_URL/TOKEN
//     (Vercel KV exposes KV_REST_API_URL/TOKEN) for reliable multi-instance rooms on Vercel.
//  2. In-memory Map — zero config, with instant wakeups for long-polling.
//
// Join flow (sender permission): PIN is verified at request time, but a receiver only
// becomes a guest AFTER the sender accepts their join request. Until then the receiver
// holds a provisional "pending" token that can only poll for accept/reject.
import { createHash, randomBytes } from 'node:crypto';

const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/$/, '');
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
export const STORE_KIND = REDIS_URL && REDIS_TOKEN ? 'upstash' : 'memory';
const ROOM_TTL_S = 3600;
export const PENDING_TTL_MS = 120000;

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
export const newToken = () => randomBytes(18).toString('hex');
const newId = () => randomBytes(6).toString('hex');
const roomKey = (code) => `dropbeam:room:${code}`;
const msgsKey = (code) => `dropbeam:msgs:${code}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- memory backend ----------
const mem = (globalThis.__dropbeam || (globalThis.__dropbeam = { rooms: new Map(), msgs: new Map(), waiters: new Map() }));
function memRoom(code) {
  const r = mem.rooms.get(code);
  if (r && Date.now() - r.createdAt > ROOM_TTL_S * 1000) { mem.rooms.delete(code); mem.msgs.delete(code); return null; }
  return r || null;
}
function notifyWaiters(code) {
  const set = mem.waiters.get(code);
  if (set) { for (const resolve of set) resolve(); set.clear(); }
}

// ---------- redis backend ----------
async function redis(...args) {
  const res = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Redis ${args[0]} failed: ${res.status}`);
  return (await res.json()).result;
}
const useRedis = () => STORE_KIND === 'upstash';

async function saveRoom(room) {
  if (useRedis()) await redis('SET', roomKey(room.code), JSON.stringify(room), 'EX', ROOM_TTL_S);
  else mem.rooms.set(room.code, room);
}
async function getRoom(code) {
  if (useRedis()) {
    const raw = await redis('GET', roomKey(code));
    return raw ? JSON.parse(raw) : null;
  }
  return memRoom(code);
}
// Lazily expire a stale join request so the slot frees up.
async function clearExpiredPending(room) {
  if (room?.pending?.status === 'pending' && Date.now() - room.pending.requestedAt > PENDING_TTL_MS) {
    const name = room.pending.name;
    room.pending = null;
    await saveRoom(room);
    await pushMsg(room.code, 'system', { type: 'join-cancelled', payload: { peerName: name } });
    return true;
  }
  return false;
}

export async function createRoom(code, pinHash, hostName) {
  if (await getRoom(code)) { const e = new Error('That code is taken — pick another beam.'); e.status = 409; throw e; }
  const token = newToken();
  const room = {
    code, pinHash, createdAt: Date.now(), attempts: 0,
    host: { name: hostName || 'Sender', tokenHash: sha(token) },
    guest: null, pending: null,
  };
  await saveRoom(room);
  return { token, room };
}

// Receiver asks to join. PIN must be right, but the sender still has to Accept.
export async function requestJoin(code, pinHash, guestName) {
  const room = await getRoom(code);
  if (!room) { const e = new Error('Room not found. Check the 6-character code.'); e.status = 404; throw e; }
  await clearExpiredPending(room);
  if (room.pinHash !== pinHash) {
    room.attempts += 1;
    if (room.attempts >= 10) { const e = new Error('Too many wrong PINs. Ask the sender for a new beam.'); e.status = 429; throw e; }
    await saveRoom(room);
    const e = new Error('Wrong PIN.'); e.status = 401; throw e;
  }
  if (room.guest) { const e = new Error('This beam already has a receiver connected.'); e.status = 409; throw e; }
  if (room.pending?.status === 'pending') { const e = new Error('The sender already has a join request to review. Wait a moment and try again.'); e.status = 409; throw e; }
  room.pending = null; // decided/expired request — slot is free
  const joinToken = newToken();
  const requestId = newId();
  room.pending = { name: guestName || 'Receiver', tokenHash: sha(joinToken), requestId, requestedAt: Date.now(), status: 'pending' };
  room.attempts = 0;
  await saveRoom(room);
  await pushMsg(code, 'system', { type: 'join-request', payload: { name: room.pending.name, requestId } });
  return { joinToken, requestId, hostName: room.host.name };
}

export async function respondJoin(code, hostToken, requestId, accept) {
  const room = await getRoom(code);
  if (!room) { const e = new Error('Room not found.'); e.status = 404; throw e; }
  if (sha(hostToken || '') !== room.host.tokenHash) { const e = new Error('Only the sender can accept join requests.'); e.status = 401; throw e; }
  await clearExpiredPending(room);
  if (!room.pending || room.pending.status !== 'pending' || room.pending.requestId !== requestId) { const e = new Error('That join request is no longer pending.'); e.status = 410; throw e; }
  const peerName = room.pending.name;
  // Keep the pending record (status accepted/rejected) for ~60s so the receiver can
  // still poll with its provisional token and read the decision + guest token.
  if (accept) {
    const guestToken = newToken();
    room.guest = { name: peerName, tokenHash: sha(guestToken) };
    room.pending = { ...room.pending, status: 'accepted', decidedAt: Date.now() };
    await saveRoom(room);
    await pushMsg(code, 'system', { type: 'join-accepted', payload: { token: guestToken, hostName: room.host.name, peerName, requestId } });
    return { accepted: true };
  }
  room.pending = { ...room.pending, status: 'rejected', decidedAt: Date.now() };
  await saveRoom(room);
  await pushMsg(code, 'system', { type: 'join-rejected', payload: { peerName, requestId } });
  return { accepted: false };
}

export async function cancelRequest(code, joinToken) {
  const room = await getRoom(code);
  if (!room?.pending || room.pending.status !== 'pending' || !joinToken || sha(joinToken) !== room.pending.tokenHash) {
    const e = new Error('No pending request for this token.'); e.status = 401; throw e;
  }
  const peerName = room.pending.name;
  room.pending = null;
  await saveRoom(room);
  await pushMsg(code, 'system', { type: 'join-cancelled', payload: { peerName } });
  return { ok: true };
}

// 'host' | 'guest' | 'pending' | null
export async function roleForAny(code, token) {
  if (!code || !token) return null;
  const room = await getRoom(code);
  if (!room) return null;
  const h = sha(token);
  if (h === room.host.tokenHash) return 'host';
  if (room.guest && h === room.guest.tokenHash) {
    if (room.pending?.status === 'accepted') { room.pending = null; await saveRoom(room); }
    return 'guest';
  }
  if (room.pending && h === room.pending.tokenHash) {
    const p = room.pending;
    if (p.status === 'pending' && Date.now() - p.requestedAt <= PENDING_TTL_MS) return 'pending';
    if (p.status !== 'pending' && Date.now() - (p.decidedAt || 0) <= 60000) return 'pending'; // grace to read the decision
    return null;
  }
  return null;
}
export const roleFor = roleForAny;

export async function pushMsg(code, from, msg) {
  const entry = { from, type: msg.type, payload: msg.payload ?? null, ts: Date.now() };
  if (useRedis()) {
    await redis('RPUSH', msgsKey(code), JSON.stringify(entry));
    await redis('EXPIRE', msgsKey(code), ROOM_TTL_S);
  } else {
    if (!mem.msgs.has(code)) mem.msgs.set(code, []);
    mem.msgs.get(code).push(entry);
  }
  notifyWaiters(code);
  return entry;
}

async function msgCount(code) {
  if (useRedis()) return Number((await redis('LLEN', msgsKey(code))) || 0);
  return (mem.msgs.get(code) || []).length;
}

// Long-poll support: resolves as soon as a message past `since` exists (or timeout).
export async function waitForMessages(code, since, timeoutMs) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    if ((await msgCount(code)) > since) return true;
    const remaining = deadline - Date.now();
    if (useRedis()) {
      await sleep(Math.min(250, remaining));
    } else {
      await new Promise((resolve) => {
        if (!mem.waiters.has(code)) mem.waiters.set(code, new Set());
        const set = mem.waiters.get(code);
        const wrapped = () => { clearTimeout(timer); set.delete(wrapped); resolve(); };
        const timer = setTimeout(wrapped, remaining);
        set.add(wrapped);
      });
    }
  }
  return (await msgCount(code)) > since;
}

export async function getSignal(code, since = 0) {
  const room = await getRoom(code);
  if (!room) return null;
  await clearExpiredPending(room);
  const fresh = await getRoom(code);
  let all = [];
  if (useRedis()) {
    const raw = await redis('LRANGE', msgsKey(code), 0, -1);
    all = (raw || []).map((s) => JSON.parse(s));
  } else {
    all = mem.msgs.get(code) || [];
  }
  return {
    messages: all.slice(since),
    next: all.length,
    peerName: fresh.guest?.name || null,
    hostName: fresh.host.name,
    hasGuest: Boolean(fresh.guest),
    pending: fresh.pending?.status === 'pending' ? { name: fresh.pending.name, requestId: fresh.pending.requestId, requestedAt: fresh.pending.requestedAt } : null,
    pendingRequestId: fresh.pending?.requestId || null,
  };
}

export async function deleteRoom(code) {
  if (useRedis()) { await redis('DEL', roomKey(code)); await redis('DEL', msgsKey(code)); }
  else { mem.rooms.delete(code); mem.msgs.delete(code); }
  notifyWaiters(code);
}
