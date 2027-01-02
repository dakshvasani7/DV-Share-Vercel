// DropBeam core: PIN-gated signaling + WebRTC DataChannel file transfer.
//
// Transports (auto-picked by the app, see pickTransportKind in app.js):
//  - "api"  : signaling via /api long-polling (Vercel functions or local server.mjs).
//             Reliable when the store is Redis-backed or self-hosted locally/LAN.
//  - "mqtt" : signaling via a public MQTT-over-WebSocket broker — zero server state,
//             so it works on Vercel's default deployment (no shared memory needed),
//             in the APK with no config, and across any networks. Every payload is
//             AES-GCM encrypted with a key derived from the room code + PIN, so the
//             broker only ever sees ciphertext.
// In BOTH transports the offer/answer/ICE payloads are PIN-encrypted, and the files
// themselves travel over the DTLS-encrypted WebRTC DataChannel, device-to-device.

const cfg = () => window.DROPBEAM_CONFIG || {};
export const apiBase = () => (cfg().API_BASE || '').replace(/\/$/, '');

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomCode() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return [...a].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
export function randomPin() {
  const a = new Uint8Array(4);
  crypto.getRandomValues(a);
  return [...a].map((b) => String(b % 10)).join('');
}
const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sha256Hex(text) {
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
export const hashPin = (code, pin) => sha256Hex(`dropbeam:${code}:${pin}`);

async function api(path, options = {}) {
  const res = await fetch(apiBase() + path, { headers: { 'Content-Type': 'application/json' }, ...options });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error(data.error || `Server error (${res.status})`);
  return data;
}
export async function health() {
  try { return await api('/api/health'); } catch { return { ok: false }; }
}

// ---------- PIN-key payload encryption (signaling confidentiality) ----------
const b64enc = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const b64dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0) * 4294967296 + (h1 >>> 0);
}
function fallbackStream(seedText) {
  let a = (cyrb53(seedText, 11) % 4294967296) >>> 0 || 1;
  return () => { // mulberry32
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------- ICE servers: STUN + free TURN fallback + optional env-provided TURN ----------
const FALLBACK_ICE = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.nextcloud.com:3478' },
  // Public demo TURN (helps CGNAT/symmetric-NAT pairs; best-effort — add your own via env for reliability)
  { urls: 'turn:turn.openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turns:turn.openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
];
let icePromise = null;
function getIceServers() {
  icePromise ||= (async () => {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch(apiBase() + '/api/health', { signal: ctrl.signal }).catch(() => null);
      clearTimeout(t);
      const extra = res?.ok ? (await res.json().catch(() => ({}))).iceServers : null;
      if (Array.isArray(extra) && extra.length) {
        const seen = new Set(FALLBACK_ICE.map((s) => `${s.urls}|${s.username || ''}`));
        const merged = [...extra];
        for (const s of FALLBACK_ICE) if (!seen.has(`${s.urls}|${s.username || ''}`)) merged.push(s);
        return merged;
      }
    } catch { /* offline / no API — fallback list */ }
    return FALLBACK_ICE;
  })();
  return icePromise;
}

function loadScriptOnce(src, ready) {
  if (ready()) return Promise.resolve();
  loadScriptOnce._cache ||= {};
  loadScriptOnce._cache[src] ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
  return loadScriptOnce._cache[src];
}

const MAX_CHUNK = 256 * 1024;      // upper bound for DataChannel messages (browsers negotiate max-message-size)
const MIN_CHUNK = 16 * 1024;
const DEFAULT_CHUNK = 64 * 1024;
// Keep our queue budget well below Chromium's hard 16 MB DataChannel cap — otherwise a fast
// sender can outrun it and dc.send() throws "send queue is full". 8 MB is still plenty to keep
// any real link saturated (≈80 ms of buffer at 100 MB/s).
const HIGH_WATER = 8 * 1024 * 1024; // send buffer budget - keeps the pipe full on fast links
const ENCRYPTED_API = new Set(['offer', 'answer', 'ice']);
const ENCRYPTED_ALL = new Set(['offer', 'answer', 'ice', 'join-request', 'join-accepted', 'join-rejected', 'join-cancelled', 'bye']);

// ---------- transports ----------
class ApiTransport {
  kind = 'api';
  decryptTypes = ENCRYPTED_API;
  constructor(session) { this.s = session; }
  async send({ type, payload }) {
    await api('/api/signal', { method: 'POST', body: JSON.stringify({ code: this.s.code, token: this.s.token, msg: { type, payload } }) });
  }
  // (extra fields like join-request verifier are only used on the MQTT transport)
  async createRoom(pinHash) {
    const res = await api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'create', code: this.s.code, pinHash, name: this.s.name }) });
    this.s.token = res.token;
    return res;
  }
  async requestJoin(pinHash) {
    return api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'join-request', code: this.s.code, pinHash, name: this.s.name }) });
  }
  async respond(requestId, accept) {
    await api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'respond', code: this.s.code, token: this.s.token, requestId, accept }) });
  }
  async cancelRequest() {
    await api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'cancel-request', code: this.s.code, token: this.s.token }) });
  }
  async closeRoom() {
    if (this.s.token) await api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'close', code: this.s.code, token: this.s.token }) }).catch(() => {});
  }
  disconnect() {}
  async startPolling() {
    const s = this.s;
    s.polling = true;
    while (!s.stopped) {
      const t0 = Date.now();
      try {
        const snap = await api(`/api/signal?code=${encodeURIComponent(s.code)}&token=${encodeURIComponent(s.token)}&since=${s.since}&wait=8`);
        s.since = snap.next;
        for (const m of snap.messages) await s._deliver(m, snap);
        if (snap.peerName) s.peerName = snap.peerName;
        if (!snap.messages.length && Date.now() - t0 < 200) await new Promise((r) => setTimeout(r, 250));
      } catch (err) {
        if (s.finished && /Beam ended|Room not found/.test(err.message)) { s.stop(); break; }
        if (s.pending && /Not part of this beam/.test(err.message)) {
          s.emit('onError', new Error('Your join request expired (the sender took too long). Tap Continue to ask again.'));
          s.stop(); break;
        }
        if (/Beam ended|Room not found/.test(err.message)) { s.emit('onError', new Error('This beam has ended or expired.')); s.stop(); break; }
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    s.polling = false;
  }
}

class MqttTransport {
  kind = 'mqtt';
  decryptTypes = ENCRYPTED_ALL;
  constructor(session, roleKey) {
    this.s = session; this.roleKey = roleKey;
    this.topic = `dropbeam3/${session.code}`;
    this.client = null;
  }
  async connect() {
    await loadScriptOnce('/vendor/mqtt.min.js', () => !!(window.mqtt?.connect || window.mqtt?.default?.connect));
    const M = window.mqtt?.connect ? window.mqtt : window.mqtt.default;
    const brokers = ['wss://broker.emqx.io:8084/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
    let lastErr = null;
    for (const url of brokers) {
      let client = null;
      try {
        client = M.connect(url, {
          clientId: `db-${randomHex(6)}`, clean: true, reconnectPeriod: 1500,
          connectTimeout: 5000, keepalive: 30,
        });
        client.on('error', () => {}); // reconnectPeriod handles drops; connect() below times out on its own
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('broker timeout')), 6000);
          client.once('connect', () => { clearTimeout(timer); resolve(); });
          client.once('error', (e) => { clearTimeout(timer); reject(e); });
        });
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('subscribe timeout')), 5000);
          client.subscribe(this.topic, { qos: 0 }, (err) => { clearTimeout(timer); err ? reject(err) : resolve(); });
        });
        this.client = client;
        this._chain = Promise.resolve();
        client.on('message', (_t, buf) => {
          let env; try { env = JSON.parse(buf.toString()); } catch { return; }
          if (!env || env.from === this.roleKey || !env.type) return;
          // Process signals strictly in arrival order (join-accepted → offer → ICE → answer).
          this._chain = this._chain.then(() => this.s._deliver(env, null)).catch(() => {});
        });
        return;
      } catch (e) { lastErr = e; try { client?.end(true); } catch {} }
    }
    throw lastErr || new Error('No signaling relay reachable');
  }
  async send({ type, payload, ...extra }) {
    if (!this.client?.connected) throw new Error('Signaling relay not connected');
    const msg = JSON.stringify({ from: this.roleKey, type, payload, ...extra, ts: Date.now() });
    // QoS 0 on purpose: the WebSocket/TCP layer already guarantees ordered delivery,
    // so skipping the PUBACK round-trip makes offer/answer/ICE arrive noticeably faster.
    await new Promise((resolve, reject) => {
      this.client.publish(this.topic, msg, { qos: 0 }, (err) => (err ? reject(err) : resolve()));
    });
  }
  disconnect() { try { this.client?.end(true); } catch {} this.client = null; }
}

// ---------- session base ----------
class Session {
  constructor({ code, pin, name, cb = {}, transportKind = 'api', roleKey }) {
    this.code = code; this.pin = pin; this.name = name; this.cb = cb;
    this.transportKind = transportKind;
    this.transport = transportKind === 'mqtt' ? new MqttTransport(this, roleKey) : new ApiTransport(this);
    this.token = null; this.pc = null; this.dc = null;
    this.since = 0; this.polling = false; this.stopped = false;
    this.peerName = null; this.connectTimer = null; this.pending = false;
    this.finished = false; this._wake = null; this._keyPromise = null;
    this._pinHashPromise = null;
    this._pendingIce = [];
    this._gathering = false; // true while pre-warming: ICE candidates are collected, not sent yet
    this._preIce = [];
    this.offerSent = false;
  }
  emit(method, ...args) { try { this.cb[method]?.(...args); } catch { /* UI gone */ } }
  _pinHash() { return this._pinHashPromise ||= hashPin(this.code, this.pin); }

  // -- payload encryption --
  async _key() {
    this._keyPromise ||= (async () => {
      if (!crypto?.subtle) return null;
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(`dropbeam3:${this.code}:${this.pin}`), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: new TextEncoder().encode(`dropbeam3:${this.code}`), iterations: 100000, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    })();
    return this._keyPromise;
  }
  async encryptPayload(obj) {
    const text = JSON.stringify(obj ?? null);
    const key = await this._key();
    if (key) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
      return { iv: b64enc(iv), ct: b64enc(new Uint8Array(ct)) };
    }
    const seed = `${this.code}:${this.pin}`;
    const rand = fallbackStream(seed);
    const bytes = new TextEncoder().encode(text);
    const ct = bytes.map((b) => b ^ (rand() & 0xff));
    return { fb: 1, tag: cyrb53(text + seed, 7).toString(16), ct: b64enc(ct) };
  }
  async decryptPayload(enc) {
    if (!enc || typeof enc !== 'object' || typeof enc.ct !== 'string') throw new Error('bad payload');
    const key = await this._key();
    if (enc.fb) {
      const seed = `${this.code}:${this.pin}`;
      const rand = fallbackStream(seed);
      const bytes = b64dec(enc.ct).map((b) => b ^ (rand() & 0xff));
      const text = new TextDecoder().decode(bytes);
      if (cyrb53(text + seed, 7).toString(16) !== enc.tag) throw new Error('decrypt failed');
      return JSON.parse(text);
    }
    if (!key) throw new Error('decrypt failed');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64dec(enc.iv) }, key, b64dec(enc.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }

  async sendSignal(type, payload, extra) {
    const enc = await this.encryptPayload(payload);
    await this.transport.send({ type, payload: enc, ...extra });
  }
  async _deliver(env, snap) {
    let payload = env.payload;
    if (this.transport.decryptTypes.has(env.type)) {
      try { payload = await this.decryptPayload(payload); }
      catch {
        // A join-request that fails to decrypt with the room key was almost certainly
        // sent with a wrong PIN. The sender answers with a plaintext "wrong PIN" notice
        // (contains no secrets) so the receiver gets instant feedback instead of waiting.
        if (env.type === 'join-request' && this.transportKind === 'mqtt' && env.verifier) {
          const mine = await this._pinHash();
          if (env.verifier !== mine) {
            await this.transport.send({ type: 'join-denied', payload: { requestId: env.requestId, reason: 'wrong-pin' } }).catch(() => {});
          }
        }
        return; // wrong PIN / garbage / stale — drop silently
      }
    }
    await this.onSignal({ type: env.type, payload }, snap);
  }

  // Remote ICE candidates can arrive before setRemoteDescription() has run (especially over
  // the fast MQTT relay). Those used to be dropped silently, leaving WebRTC stuck in
  // "connecting" — buffer them and flush right after the remote description is applied.
  async addRemoteIce(candidate) {
    if (!candidate) return;
    const pc = this.pc;
    // No PC yet (offer/answer still being set up) or no remote description yet → queue it.
    if (pc && pc.remoteDescription?.type) await pc.addIceCandidate(candidate).catch(() => {});
    else this._pendingIce.push(candidate);
  }
  async flushIce() {
    const pc = this.pc;
    if (!pc || !this._pendingIce.length) return;
    const queued = this._pendingIce.splice(0);
    for (const c of queued) await pc.addIceCandidate(c).catch(() => {});
  }

  async setupPC(relay = false) {
    try { this.dc?.close(); } catch {}
    try { this.pc?.close(); } catch {}
    this.dc = null;
    // NOTE: _pendingIce is intentionally NOT cleared here — ICE candidates that raced in
    // while this new peer connection was being built must survive and be flushed later.
    const servers = await getIceServers();
    const turnOnly = servers.filter((s) => String(s.urls).startsWith('turn'));
    this.pc = new RTCPeerConnection({
      iceServers: relay && turnOnly.length ? turnOnly : servers,
      iceCandidatePoolSize: 4,
      ...(relay ? { iceTransportPolicy: 'relay' } : {}),
    });
    this.pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      const cand = e.candidate.toJSON();
      if (this._gathering) this._preIce.push(cand); // pre-warm: hold until the offer is sent
      else this.sendSignal('ice', cand).catch(() => {});
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc?.connectionState === 'failed') this._onPcFailed();
    };
  }
  _onPcFailed() {
    if (this.dc?.readyState === 'open' || this.stopped) return;
    this.emit('onError', new Error('Direct connection failed (strict NAT/network). Try again on the same Wi-Fi or a phone hotspot.'));
  }

  armConnectTimeout(ms = 45000, onTimeout) {
    clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (this.stopped || this.dc?.readyState === 'open') return;
      if (onTimeout) onTimeout();
      else this.emit('onError', new Error('Timed out waiting for the other device. Check the code/PIN, and keep both screens awake.'));
    }, ms);
  }

  async _acquireWake() {
    try { this._wake = await navigator.wakeLock?.request('screen'); } catch {}
  }
  _releaseWake() { try { this._wake?.release(); } catch {} this._wake = null; }

  wireChannel(dc) {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';           // skip Blob wrapping on receive — faster chunks
    dc.bufferedAmountLowThreshold = HIGH_WATER / 2;
    clearTimeout(this.connectTimer);
    dc.onopen = () => { this._acquireWake(); this._onChannelOpen(); };
    dc.onclose = () => {
      if (this.dc !== dc) return; // stale channel from a previous attempt — ignore
      this._releaseWake();
      if (!this.stopped && !this.finished) this.emit('onError', new Error('Connection closed.'));
    };
  }
  _onChannelOpen() { this.emit('onConnected', this.peerName); }

  async waitDrain(force = false) {
    const dc = this.dc;
    if (!dc) return;
    if (!force && dc.bufferedAmount < HIGH_WATER) return;
    if (force && dc.bufferedAmount <= dc.bufferedAmountLowThreshold) return;
    await new Promise((resolve) => {
      const done = () => { cleanup(); resolve(); };
      const cleanup = () => {
        clearTimeout(t);
        dc.removeEventListener('bufferedamountlow', done);
        dc.removeEventListener('close', done);
      };
      const t = setTimeout(done, 10000);
      dc.addEventListener('bufferedamountlow', done);
      dc.addEventListener('close', done);
    });
  }
  // Send one chunk; if the browser's internal queue is momentarily full (smaller cap than
  // our budget, or a burst right after opening), drain and retry instead of failing the beam.
  async sendChunk(view) {
    const dc = this.dc;
    for (let tries = 0; ; tries++) {
      try { dc.send(view); return; } catch (e) {
        if (dc.readyState !== 'open' || tries >= 30) throw e;
        await this.waitDrain(true);
      }
    }
  }

  stop() { this.stopped = true; clearTimeout(this.connectTimer); this._releaseWake(); }
  close() {
    this.stop();
    if (this.transportKind === 'mqtt') {
      this.sendSignal('bye', null).catch(() => {}).finally(() => this.transport.disconnect());
    } else {
      this.transport.closeRoom?.();
    }
    try { this.dc?.close(); } catch {}
    try { this.pc?.close(); } catch {}
  }
}

// ---------- sender ----------
export class Sender extends Session {
  constructor({ code, pin, name, files, cb, transportKind }) {
    super({ code, pin, name, cb, transportKind, roleKey: 'h' });
    this.files = files;
    this.pendingRequestId = null;
    this.acceptedRequestId = null;
    this.attempt = 0;
    this._startingOffer = false;
    this._retrying = false;
    this._prime = null;   // pre-warmed connection: offer + ICE ready before Accept
    this._primeAt = 0;
  }
  // Called as soon as a join request arrives: builds the peer connection, data channel and
  // local offer, and gathers ICE candidates while the user decides. Tapping Accept then
  // ships the already-prepared offer instead of starting from zero.
  _prewarm() {
    if (this._prime || this.offerSent || this.stopped) return this._prime;
    this._prime = (async () => {
      try {
        this._gathering = true;
        this._preIce = [];
        await this.setupPC(false);
        this.wireChannel(this.pc.createDataChannel('dropbeam'));
        const offer = await this.pc.createOffer();
        await this.pc.setLocalDescription(offer);
        this._primeAt = Date.now();
        return { pc: this.pc, sdp: this.pc.localDescription.toJSON() };
      } catch {
        this._cancelPrewarm();
        return null;
      }
    })();
    return this._prime;
  }
  _cancelPrewarm() {
    this._gathering = false;
    this._preIce = [];
    this._prime = null;
    this._primeAt = 0;
    const dc = this.dc; this.dc = null; // detach first so onclose doesn't report an error
    try { dc?.close(); } catch {}
    try { this.pc?.close(); } catch {}
    this.pc = null;
  }
  async start() {
    getIceServers(); // prime ICE config in parallel
    if (this.transportKind === 'mqtt') {
      try { await this.transport.connect(); }
      catch (e) {
        // Never silently switch transports here: if the sender is on one transport and the
        // receiver lands on another, the receiver would be told "Room not found".
        throw new Error('Could not reach the encrypted relay. Check both devices’ internet connection and try again.');
      }
    }
    if (this.transportKind === 'mqtt') {
      this.emit('onRoom', this.code);
      this.armConnectTimeout(180000, () => this._onConnectTimeout());
      return;
    }
    const pinHash = await hashPin(this.code, this.pin);
    await this.transport.createRoom(pinHash);
    this.emit('onRoom', this.code);
    this.transport.startPolling();
    this.armConnectTimeout(20000, () => this._onConnectTimeout());
  }
  _onConnectTimeout() {
    if (this.stopped || this.dc?.readyState === 'open') return;
    if (!this.offerSent) { this.armConnectTimeout(60000, () => this._onConnectTimeout()); return; } // still waiting for a receiver — patiently re-arm
    if (this.attempt === 0) return this.retryRelay();
    this.emit('onError', new Error('Could not connect — directly or via relay. Both devices need internet/Wi-Fi with screens awake; on office/hotel networks try the same Wi-Fi or a phone hotspot.'));
  }
  _onPcFailed() {
    if (this.dc?.readyState === 'open' || this.stopped) return;
    if (this.attempt === 0 && this.offerSent) this.retryRelay();
    else super._onPcFailed();
  }
  async retryRelay() {
    if (this._retrying || this.stopped || this.attempt > 0) return;
    this._retrying = true;
    this.attempt = 1;
    this.emit('onRetry', 'Direct route failed — retrying via TURN relay…');
    try {
      await this.startOffer(this.peerName, true);
    } catch (e) { this.emit('onError', e); }
    finally { this._retrying = false; }
  }
  async respond(requestId, accept) {
    if (this.transportKind === 'mqtt') {
      this.pendingRequestId = null;
      if (accept) this.acceptedRequestId = requestId;
      else { this.rejectedRequestId = requestId; this._cancelPrewarm(); }
      await this.sendSignal(accept ? 'join-accepted' : 'join-rejected', { requestId, peerName: this.name, hostName: this.name });
      // Our own accept message is filtered out by the MQTT transport (from === us),
      // so kick off the offer right here instead of waiting to receive it back.
      if (accept && !this.offerSent) await this.startOffer(this._joinerName);
    } else {
      if (!accept) this._cancelPrewarm();
      await this.transport.respond(requestId, accept);
    }
  }
  async startOffer(peerName, relay = false) {
    if (this._startingOffer || this.stopped) return;
    this._startingOffer = true;
    try {
      this.peerName = peerName || this.peerName;
      this.emit('onPeerJoined', this.peerName);
      this.offerSent = true;

      // Reuse the pre-warmed connection when it's fresh, otherwise build from scratch.
      let primed = null;
      if (!relay && this._prime) {
        const p = await this._prime;
        const fresh = Date.now() - this._primeAt < 60000;
        if (p && p.pc === this.pc && fresh && p.pc.signalingState === 'have-local-offer'
            && !['failed', 'closed', 'disconnected'].includes(p.pc.connectionState)) {
          primed = p;
        } else {
          this._cancelPrewarm();
        }
      }

      if (primed) {
        this._prime = null;
        this._gathering = false; // anything gathered from here on trickles normally
        await this.sendSignal('offer', primed.sdp);
        for (const cand of this._preIce.splice(0)) await this.sendSignal('ice', cand).catch(() => {});
        this.armConnectTimeout(20000, () => this._onConnectTimeout());
      } else {
        this._prime = null;
        this._gathering = false;
        await this.setupPC(relay);
        this.wireChannel(this.pc.createDataChannel('dropbeam'));
        const offer = await this.pc.createOffer();
        await this.pc.setLocalDescription(offer);
        await this.sendSignal('offer', this.pc.localDescription.toJSON());
        this.armConnectTimeout(relay ? 35000 : 20000, () => this._onConnectTimeout());
      }
    } catch (e) { this.emit('onError', e); }
    finally { this._startingOffer = false; }
  }
  async onSignal(m) {
    if (m.type === 'join-request') {
      const requestId = m.payload?.requestId;
      if (this.transportKind === 'mqtt') {
        if (requestId && requestId === this.acceptedRequestId) { // receiver missed our accept — resend
          await this.sendSignal('join-accepted', { requestId, peerName: this.name, hostName: this.name }).catch(() => {});
          return;
        }
        if (requestId && requestId === this.rejectedRequestId) { // receiver missed our reject — resend
          await this.sendSignal('join-rejected', { requestId, peerName: this.name, hostName: this.name }).catch(() => {});
          return;
        }
        if (requestId && requestId === this.pendingRequestId) return; // retransmit duplicate
      }
      this.pendingRequestId = requestId;
      this._joinerName = m.payload?.name || 'Receiver';
      this.emit('onJoinRequest', { name: this._joinerName, requestId });
      this._prewarm(); // prepare the connection while the sender decides
      
    } else if (m.type === 'join-cancelled') {
      if (m.payload?.requestId && this.pendingRequestId && m.payload.requestId !== this.pendingRequestId) return;
      this.pendingRequestId = null;
      this.emit('onJoinGone');
    } else if (m.type === 'join-accepted') {
      if (this.transportKind === 'mqtt' && m.payload?.requestId) this.acceptedRequestId = m.payload.requestId;
      this.pendingRequestId = null;
      if (!this.offerSent) await this.startOffer(m.payload?.peerName);
    } else if (m.type === 'answer' && this.pc) {
      await this.pc.setRemoteDescription(m.payload).catch(() => {});
      await this.flushIce();
    } else if (m.type === 'ice') {
      await this.addRemoteIce(m.payload);
    }
  }
  _onChannelOpen() {
    this.emit('onConnected', this.peerName);
    this.sendFiles()
      .then(() => { this.finished = true; this.emit('onDone'); this._releaseWake(); })
      .catch((e) => { if (!this.stopped) this.emit('onError', e); });
  }
  async sendFiles() {
    const dc = this.dc;
    // Use the largest message size both browsers negotiated (often 256 KB — fewer
    // messages, less overhead). Falls back to 64 KB when the browser doesn't report it.
    const negotiated = Number(this.pc?.sctp?.maxMessageSize) || DEFAULT_CHUNK;
    const chunk = Math.min(MAX_CHUNK, Math.max(MIN_CHUNK, negotiated));
    const readBlock = chunk * 8; // read up to 2 MB per file slice, then stream it in chunks
    let totalSent = 0;
    const totalSize = this.files.reduce((n, f) => n + f.size, 0) || 1;
    let lastEmit = 0;
    const tick = (file, sent, force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 80) return;
      lastEmit = now;
      this.emit('onProgress', { id: file.id, name: file.name, fileSent: sent, fileSize: file.size, totalSent, totalSize, now });
    };
    for (const file of this.files) {
      if (this.stopped) throw new Error('Cancelled.');
      dc.send(JSON.stringify({ t: 'meta', id: file.id, name: file.name, size: file.size, type: file.type || 'application/octet-stream', text: Boolean(file.text) }));
      let sent = 0;
      for (let off = 0; off < file.size; ) {
        const blockEnd = Math.min(file.size, off + readBlock);
        const block = await file.blob.slice(off, blockEnd).arrayBuffer();
        for (let p = 0; p < block.byteLength; p += chunk) {
          if (this.stopped) throw new Error('Cancelled.');
          if (dc.bufferedAmount >= HIGH_WATER) await this.waitDrain();
          const view = new Uint8Array(block, p, Math.min(chunk, block.byteLength - p));
          await this.sendChunk(view);
          sent += view.byteLength; totalSent += view.byteLength;
          tick(file, sent);
        }
        off = blockEnd;
      }
      tick(file, sent, true);
      dc.send(JSON.stringify({ t: 'file-end', id: file.id }));
    }
    dc.send(JSON.stringify({ t: 'done' }));
  }
}

// ---------- receiver ----------
export class Receiver extends Session {
  constructor({ code, pin, name, cb, transportKind }) {
    super({ code, pin, name, cb, transportKind, roleKey: 'g' });
    this.incoming = new Map();
    this.totalReceived = 0;
    this.knownTotal = 0;
    this.requestId = null;
    this.offerCount = 0;
    this._retransmit = null;
    this._pendingTimer = null;
  }
  _clearRetransmit() { if (this._retransmit) { clearInterval(this._retransmit); this._retransmit = null; } }
  stop() { super.stop(); this._clearRetransmit(); if (this._pendingTimer) { clearTimeout(this._pendingTimer); this._pendingTimer = null; } }
  // The sender owns relay retries: when its direct route fails it re-offers relay-only.
  // On the receiver a failed direct attempt is therefore non-fatal — show progress and wait.
  _onPcFailed() {
    if (this.dc?.readyState === 'open' || this.stopped || this.finished) return;
    this.emit('onStatus', 'Direct route blocked — switching to the relay route…');
  }

  async start() {
    getIceServers();
    if (this.transportKind === 'mqtt') {
      try { await this.transport.connect(); }
      catch (e) {
        throw new Error('Could not reach the encrypted relay. Check your internet connection and try again.');
      }
    }
    if (this.transportKind === 'mqtt') {
      this.pending = true;
      this.requestId = randomHex(6);
      this.emit('onRequested', null);
      await this._sendJoinRequest().catch(() => {});
      // 2.5s retransmit: if the sender's screen was still opening, they catch the request fast.
      this._retransmit = setInterval(() => { if (this.pending && !this.stopped) this._sendJoinRequest().catch(() => {}); }, 2500);
      this._pendingTimer = setTimeout(() => {
        if (this.pending && !this.stopped) {
          this.emit('onError', new Error('No answer from the sender. Double-check the code and PIN, and keep the sender’s beam screen open.'));
          this.stop();
        }
      }, 120000);
      return;
    }
    const pinHash = await hashPin(this.code, this.pin);
    const res = await this.transport.requestJoin(pinHash);
    this.token = res.joinToken;
    this.pending = true;
    this.requestId = res.requestId;
    this.peerName = res.hostName;
    this.emit('onRequested', res.hostName);
    this.transport.startPolling();
    return res;
  }
  async _sendJoinRequest() {
    // `verifier` travels in the clear next to the encrypted payload so a sender whose
    // PIN differs can answer "wrong PIN" immediately (the verifier is just the same
    // salted PIN hash the server path already uses — it contains no PIN or file data).
    await this.sendSignal(
      'join-request',
      { name: this.name, requestId: this.requestId },
      this.transportKind === 'mqtt' ? { requestId: this.requestId, verifier: await this._pinHash() } : undefined,
    );
  }
  async cancelRequest() {
    this._clearRetransmit();
    if (this.transportKind === 'mqtt') {
      const wasPending = this.pending;
      this.pending = false;
      this.leftRoom = true;
      this.stop();
      if (wasPending) await this.sendSignal('join-cancelled', { requestId: this.requestId }).catch(() => {});
      this.transport.disconnect();
      try { this.pc?.close(); } catch {}
      return;
    }
    this.stop();
    try { await this.transport.cancelRequest(); } catch {}
    this.pending = false;
    this.leftRoom = true;
  }
  close() {
    if (this.pending) { this.cancelRequest(); return; }
    if (this.rejectedOut || this.leftRoom) {
      this.stop();
      if (this.transportKind === 'mqtt') this.transport.disconnect();
      try { this.dc?.close(); } catch {}
      try { this.pc?.close(); } catch {}
      return;
    }
    super.close();
  }
  async onSignal(m, snap) {
    // Ignore stale decisions from earlier requests in this room's backlog.
    if (this.pending && (m.type === 'join-accepted' || m.type === 'join-rejected')
        && m.payload?.requestId && this.requestId && m.payload.requestId !== this.requestId) return;
    if (this.pending && m.type === 'join-denied') {
      if (m.payload?.requestId && this.requestId && m.payload.requestId !== this.requestId) return;
      this._clearRetransmit();
      if (this._pendingTimer) { clearTimeout(this._pendingTimer); this._pendingTimer = null; }
      this.pending = false;
      this.rejectedOut = true;
      this.stop();
      this.emit('onError', new Error('Wrong PIN. Check the PIN shown on the sender’s screen, then tap Continue to try again.'));
      return;
    }
    if (this.pending && m.type === 'join-accepted') {
      this._clearRetransmit();
      if (this._pendingTimer) { clearTimeout(this._pendingTimer); this._pendingTimer = null; }
      this.pending = false;
      if (this.transportKind === 'api') {
        this.token = m.payload.token;
        // Rewind past only the decision: offer/ICE in the same batch arrive on the next guest poll.
        if (snap?.decisionIndex != null) this.since = snap.decisionIndex + 1;
      }
      this.peerName = m.payload.hostName || this.peerName;
      this.emit('onAccepted', this.peerName);
      this.armConnectTimeout(40000);
      return;
    }
    if (this.pending && m.type === 'join-rejected') {
      this._clearRetransmit();
      this.pending = false;
      this.rejectedOut = true;
      this.emit('onRejected', new Error('The sender rejected your join request.'));
      this.stop();
      return;
    }
    if (m.type === 'offer') {
      clearTimeout(this.connectTimer);
      this.offerCount += 1;
      await this.setupPC(this.offerCount > 1); // second offer ⇒ sender is relaying; mirror with relay-only
      this.pc.ondatachannel = (e) => this.wireChannel(e.channel);
      await this.pc.setRemoteDescription(m.payload);
      await this.flushIce();
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      await this.sendSignal('answer', this.pc.localDescription.toJSON());
      this.armConnectTimeout(40000);
    } else if (m.type === 'ice') {
      await this.addRemoteIce(m.payload);
    }
  }
  _onChannelOpen() { this.emit('onConnected', this.peerName); }
  wireChannel(dc) {
    super.wireChannel(dc);
    let lastEmit = 0;
    const tick = (id, f, force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 80) return;
      lastEmit = now;
      this.emit('onProgress', { id, name: f.name, fileSent: f.received, fileSize: f.size, totalSent: this.totalReceived, totalSize: this.knownTotal, now });
    };
    dc.onmessage = async (e) => {
      if (typeof e.data === 'string') {
        let msg; try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.t === 'meta') {
          const f = { name: msg.name, size: msg.size, type: msg.type, text: msg.text, parts: [], received: 0 };
          this.incoming.set(msg.id, f);
          this.knownTotal += msg.size;
          lastEmit = Date.now();
          this.emit('onProgress', { id: msg.id, name: msg.name, fileSent: 0, fileSize: msg.size, totalSent: this.totalReceived, totalSize: this.knownTotal, now: lastEmit });
        } else if (msg.t === 'file-end') {
          const f = this.incoming.get(msg.id);
          if (!f) return;
          this.incoming.delete(msg.id);
          const blob = new Blob(f.parts, { type: f.type });
          const file = { id: msg.id, name: f.name, size: f.size, type: f.type, text: f.text, blob, url: URL.createObjectURL(blob) };
          this.emit('onFile', file);
        } else if (msg.t === 'done') {
          this.finished = true;
          this._releaseWake();
          this.emit('onDone');
        }
        return;
      }
      const first = this.incoming.entries().next().value;
      if (!first) return;
      const [id, f] = first;
      f.parts.push(e.data); f.received += e.data.byteLength; this.totalReceived += e.data.byteLength;
      tick(id, f);
    };
  }
}
