// Integration test: spawns server.mjs and exercises the Vercel handlers end-to-end.
// Run: node tests/signaling.test.mjs
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 8137;
const base = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore',
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await wait(100);
  }
  throw new Error('server did not start');
}
const post = async (path, body) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const get = async (path) => {
  const r = await fetch(base + path);
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

try {
  await waitUp();
  const health = (await get('/api/health')).data;
  assert.equal(health.ok, true);
  assert.equal(health.store, 'memory');
  console.log('✓ health:', health.store);

  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, /DropBeam/);
  console.log('✓ homepage serves');

  const pinHash = 'a'.repeat(64);
  const created = await post('/api/room', { action: 'create', code: 'ABC123', pinHash, name: 'Test PC' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const hostToken = created.data.token;
  console.log('✓ room created');

  const dup = await post('/api/room', { action: 'create', code: 'ABC123', pinHash, name: 'Again' });
  assert.equal(dup.status, 409);
  console.log('✓ duplicate code rejected');

  const wrongPin = await post('/api/room', { action: 'join', code: 'ABC123', pinHash: 'b'.repeat(64), name: 'Phone' });
  assert.equal(wrongPin.status, 401);
  console.log('✓ wrong PIN rejected with 401');

  const joined = await post('/api/room', { action: 'join', code: 'ABC123', pinHash, name: 'Phone' });
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  assert.equal(joined.data.hostName, 'Test PC');
  const guestToken = joined.data.token;
  console.log('✓ correct PIN joins, sees host name');

  // Host polls and should see peer-joined addressed to it.
  const hostPoll = await get(`/api/signal?code=ABC123&token=${hostToken}&since=0`);
  assert.equal(hostPoll.status, 200);
  assert.ok(hostPoll.data.messages.some((m) => m.type === 'peer-joined'), 'host sees peer-joined');
  assert.equal(hostPoll.data.hasGuest, true);
  console.log('✓ host sees peer-joined');

  // Guest cannot read host-only traffic before host sends; host sends an offer, guest reads it.
  const offer = await post('/api/signal', { code: 'ABC123', token: hostToken, msg: { type: 'offer', payload: { type: 'offer', sdp: 'v=0-fake' } } });
  assert.equal(offer.status, 200);
  const guestPoll = await get(`/api/signal?code=ABC123&token=${guestToken}&since=0`);
  const got = guestPoll.data.messages.find((m) => m.type === 'offer');
  assert.equal(got?.payload?.sdp, 'v=0-fake');
  assert.ok(!guestPoll.data.messages.some((m) => m.type === 'peer-joined'), 'guest does not get own join event');
  console.log('✓ offer relayed host → guest only');

  // Stranger token cannot poll.
  const stranger = await get(`/api/signal?code=ABC123&token=nope&since=0`);
  assert.equal(stranger.status, 401);
  console.log('✓ unknown token rejected');

  // Close wipes the room.
  const closed = await post('/api/room', { action: 'close', code: 'ABC123', token: guestToken });
  assert.equal(closed.status, 200);
  const after = await post('/api/room', { action: 'join', code: 'ABC123', pinHash, name: 'Late' });
  assert.equal(after.status, 404);
  console.log('✓ close removes room (later join gets 404)');

  console.log('\nALL SIGNALING TESTS PASSED');
} finally {
  server.kill();
}
