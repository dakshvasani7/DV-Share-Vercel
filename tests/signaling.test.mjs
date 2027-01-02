// Integration test: spawns server.mjs and exercises the Vercel handlers end-to-end,
// including the sender-permission join flow and long-polling.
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
const get = async (parts, params = {}) => {
  const q = new URLSearchParams(params).toString();
  const r = await fetch(`${base}${parts}${q ? '?' + q : ''}`);
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

try {
  await waitUp();
  const health = (await get('/api/health')).data;
  assert.equal(health.ok, true);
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

  const wrongPin = await post('/api/room', { action: 'join-request', code: 'ABC123', pinHash: 'b'.repeat(64), name: 'Phone' });
  assert.equal(wrongPin.status, 401);
  console.log('✓ wrong PIN rejected at request time (401)');

  // Receiver requests to join — NOT in yet.
  const req1 = await post('/api/room', { action: 'join-request', code: 'ABC123', pinHash, name: 'Phone' });
  assert.equal(req1.status, 200, JSON.stringify(req1.data));
  assert.equal(req1.data.pending, true);
  assert.equal(req1.data.hostName, 'Test PC');
  assert.ok(req1.data.joinToken && req1.data.requestId);
  const pendingToken = req1.data.joinToken;
  console.log('✓ join requested (pending, needs sender Accept)');

  // A second pending request is refused while one awaits review.
  const req2 = await post('/api/room', { action: 'join-request', code: 'ABC123', pinHash, name: 'Other' });
  assert.equal(req2.status, 409);
  console.log('✓ second concurrent request refused (409)');

  // Pending token can poll but sees no signaling yet, and cannot POST signals.
  const pendingPoll = await get('/api/signal', { code: 'ABC123', token: pendingToken, since: 0 });
  assert.equal(pendingPoll.status, 200);
  assert.equal(pendingPoll.data.role, 'pending');
  assert.equal(pendingPoll.data.messages.length, 0, 'pending sees nothing but accept/reject');
  const pendingPost = await post('/api/signal', { code: 'ABC123', token: pendingToken, msg: { type: 'ice', payload: {} } });
  assert.equal(pendingPost.status, 403);
  console.log('✓ pending token is read-only and blind (403 on POST)');

  // Host sees the join request + pending snapshot.
  const hostPoll = await get('/api/signal', { code: 'ABC123', token: hostToken, since: 0 });
  assert.equal(hostPoll.data.pending?.name, 'Phone');
  assert.equal(hostPoll.data.pending?.requestId, req1.data.requestId);
  const jr = hostPoll.data.messages.find((m) => m.type === 'join-request');
  assert.equal(jr?.payload?.name, 'Phone');
  let hostSince = hostPoll.data.next;
  console.log('✓ host sees join-request');

  // Only the host token can respond.
  const badRespond = await post('/api/room', { action: 'respond', code: 'ABC123', token: pendingToken, requestId: req1.data.requestId, accept: true });
  assert.equal(badRespond.status, 401);
  console.log('✓ non-host respond rejected (401)');

  // Long-poll: pending receiver waits from its current cursor; wakes when the reject lands.
  const t0 = Date.now();
  const lpPromise = get('/api/signal', { code: 'ABC123', token: pendingToken, since: pendingPoll.data.next, wait: 5 });
  await wait(300);
  const rejected = await post('/api/room', { action: 'respond', code: 'ABC123', token: hostToken, requestId: req1.data.requestId, accept: false });
  assert.equal(rejected.data.accepted, false);
  const lp = await lpPromise;
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2500, `long-poll woke promptly (${elapsed}ms)`);
  assert.ok(lp.data.messages.some((m) => m.type === 'join-rejected'));
  console.log(`✓ sender REJECT wakes pending receiver instantly (${elapsed}ms, long-poll)`);

  // Receiver asks again; sender accepts this time.
  const req3 = await post('/api/room', { action: 'join-request', code: 'ABC123', pinHash, name: 'Phone' });
  assert.equal(req3.status, 200);
  const accepted = await post('/api/room', { action: 'respond', code: 'ABC123', token: hostToken, requestId: req3.data.requestId, accept: true });
  assert.equal(accepted.data.accepted, true);

  const acceptedPoll = await get('/api/signal', { code: 'ABC123', token: req3.data.joinToken, since: 0 });
  const accMsg = acceptedPoll.data.messages.find((m) => m.type === 'join-accepted');
  assert.ok(accMsg?.payload?.token, 'accepted carries the guest token');
  const guestToken = accMsg.payload.token;
  console.log('✓ sender ACCEPT issues guest token to receiver');

  // Host poll sees join-accepted (its cue to send the WebRTC offer).
  const hostPoll2 = await get('/api/signal', { code: 'ABC123', token: hostToken, since: hostSince });
  assert.ok(hostPoll2.data.messages.some((m) => m.type === 'join-accepted'));
  assert.equal(hostPoll2.data.hasGuest, true);
  assert.equal(hostPoll2.data.pending, null);
  console.log('✓ host sees join-accepted + hasGuest');

  // Offer relay host → guest only.
  await post('/api/signal', { code: 'ABC123', token: hostToken, msg: { type: 'offer', payload: { type: 'offer', sdp: 'v=0-fake' } } });
  assert.ok(Number.isInteger(acceptedPoll.data.decisionIndex), 'pending poll reports decisionIndex for cursor rewind');
  const guestPoll = await get('/api/signal', { code: 'ABC123', token: guestToken, since: acceptedPoll.data.decisionIndex + 1 });
  assert.ok(guestPoll.data.messages.some((m) => m.type === 'offer' && m.payload.sdp === 'v=0-fake'));
  assert.ok(!guestPoll.data.messages.some((m) => m.type === 'join-request'), 'guest does not receive join-request noise');
  console.log('✓ offer relayed host → guest');

  // Stranger token rejected; close wipes the room.
  assert.equal((await get('/api/signal', { code: 'ABC123', token: 'nope', since: 0 })).status, 401);
  await post('/api/room', { action: 'close', code: 'ABC123', token: hostToken });
  assert.equal((await post('/api/room', { action: 'join-request', code: 'ABC123', pinHash, name: 'Late' })).status, 404);
  console.log('✓ stranger rejected; close removes room (later join 404)');

  console.log('\nALL SIGNALING + PERMISSION TESTS PASSED');
} finally {
  server.kill();
}
