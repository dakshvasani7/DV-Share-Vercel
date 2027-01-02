// Room + signaling store shared by Vercel functions and the local Node server (server.mjs).
//
// Backends, in order:
//  1. Upstash Redis REST (or Vercel KV) — set UPSTASH_REDIS_REST_URL/TOKEN
//     (Vercel KV exposes KV_REST_API_URL/TOKEN) for reliable multi-instance rooms on Vercel.
//  2. In-memory Map — zero config. Perfect locally / on LAN, and works on Vercel while
//     instances stay warm (rooms live ~1h, short transfers are fine).
import { createHash, randomBytes } from 'node:crypto';

const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/$/, '');
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
export const STORE_KIND = REDIS_URL && REDIS_TOKEN ? 'upstash' : 'memory';
const ROOM_TTL_S = 3600;

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
export const hashToken = sha;
export const newToken = () => randomBytes(18).toString('hex');
const roomKey = (code) => `dropbeam:room:${code}`;
const msgsKey = (code) => `dropbeam:msgs:${code}`;

// ---------- memory backend ----------
const mem = (globalThis.__dropbeam || (globalThis.__dropbeam = { rooms: new Map(), msgs: new Map() }));
function memRoom(code) {
  const r = mem.rooms.get(code);
  if (r && Date.now() - r.createdAt > ROOM_TTL_S * 1000) { mem.rooms.delete(code); mem.msgs.delete(code); return null; }
  return r || null;
}

// ---------- redis backend ----------
async function redis(...args) {
  const res = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`Redis ${args[0]} failed: ${res.status}`);
  const data = await res.json();
  return data.result;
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

export async function createRoom(code, pinHash, hostName) {
  if (await getRoom(code)) { const e = new Error('That code is taken — pick another beam.'); e.status = 409; throw e; }
  const token = newToken();
  const room = {
    code, pinHash, createdAt: Date.now(), attempts: 0,
    host: { name: hostName || 'Sender', tokenHash: sha(token) },
    guest: null,
  };
  await saveRoom(room);
  return { token, room };
}

export async function joinRoom(code, pinHash, guestName) {
  const room = await getRoom(code);
  if (!room) { const e = new Error('Room not found. Check the 6-character code.'); e.status = 404; throw e; }
  if (room.pinHash !== pinHash) {
    room.attempts += 1;
    if (room.attempts >= 10) { const e = new Error('Too many wrong PINs. Ask the sender for a new beam.'); e.status = 429; throw e; }
    await saveRoom(room);
    const e = new Error('Wrong PIN.'); e.status = 401; throw e;
  }
  const token = newToken();
  room.guest = { name: guestName || 'Receiver', tokenHash: sha(token) };
  room.attempts = 0;
  await saveRoom(room);
  await pushMsg(code, 'guest', { type: 'peer-joined', payload: { name: room.guest.name } });
  return { token, hostName: room.host.name, room };
}

// Returns role ('host'|'guest') if token matches someone in the room, else null.
export async function roleFor(code, token) {
  if (!code || !token) return null;
  const room = await getRoom(code);
  if (!room) return null;
  const h = sha(token);
  if (h === room.host.tokenHash) return 'host';
  if (room.guest && h === room.guest.tokenHash) return 'guest';
  return null;
}

export async function pushMsg(code, from, msg) {
  const entry = { from, type: msg.type, payload: msg.payload ?? null, ts: Date.now() };
  if (useRedis()) {
    await redis('RPUSH', msgsKey(code), JSON.stringify(entry));
    await redis('EXPIRE', msgsKey(code), ROOM_TTL_S);
  } else {
    if (!mem.msgs.has(code)) mem.msgs.set(code, []);
    mem.msgs.get(code).push(entry);
  }
  return entry;
}

export async function getSignal(code, since = 0) {
  const room = await getRoom(code);
  if (!room) return null;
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
    peerName: room.guest?.name || null,
    hostName: room.host.name,
    hasGuest: Boolean(room.guest),
  };
}

export async function deleteRoom(code) {
  if (useRedis()) { await redis('DEL', roomKey(code)); await redis('DEL', msgsKey(code)); }
  else { mem.rooms.delete(code); mem.msgs.delete(code); }
}
