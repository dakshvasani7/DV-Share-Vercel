// DropBeam core: PIN-checked signaling (polling) + WebRTC DataChannel file transfer.
// Files never touch the server — they stream encrypted, device-to-device.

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

async function sha256Hex(text) {
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback for non-secure LAN contexts (http on LAN): cyrb53-based, only ever compared
  // against the same algorithm's hash for the same room.
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
export const hashPin = (code, pin) => sha256Hex(`dropbeam:${code}:${pin}`);

async function api(path, options = {}) {
  const res = await fetch(apiBase() + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error(data.error || `Server error (${res.status})`);
  return data;
}

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];
const CHUNK = 32 * 1024;
const HIGH_WATER = 4 * 1024 * 1024;

class Session {
  constructor({ code, name, cb = {} }) {
    this.code = code; this.name = name; this.cb = cb;
    this.token = null; this.pc = null; this.dc = null;
    this.since = 0; this.polling = false; this.stopped = false;
    this.peerName = null; this.connectTimer = null;
  }
  emit(method, ...args) { try { this.cb[method]?.(...args); } catch { /* UI gone */ } }

  async signal(msg) {
    await api('/api/signal', { method: 'POST', body: JSON.stringify({ code: this.code, token: this.token, msg }) });
  }

  async pollLoop(isHost) {
    this.polling = true;
    while (!this.stopped) {
      try {
        const snap = await api(`/api/signal?code=${encodeURIComponent(this.code)}&token=${encodeURIComponent(this.token)}&since=${this.since}`);
        this.since = snap.next;
        for (const m of snap.messages) await this.onSignal(m, isHost);
        if (snap.peerName) this.peerName = snap.peerName;
      } catch (err) {
        if (/Beam ended|Room not found/.test(err.message)) { this.emit('onError', new Error('This beam has ended or expired.')); this.stop(); break; }
        // transient network hiccup — keep polling
      }
      await new Promise((r) => setTimeout(r, 700));
    }
    this.polling = false;
  }

  setupPC() {
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc.onicecandidate = (e) => {
      if (e.candidate) this.signal({ type: 'ice', payload: e.candidate.toJSON() }).catch(() => {});
    };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (s === 'failed' || s === 'disconnected') {
        this.emit('onError', new Error('Direct connection failed (strict NAT/network). Try again on the same Wi-Fi or a phone hotspot.'));
      }
    };
  }

  armConnectTimeout() {
    clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (!this.stopped && (!this.dc || this.dc.readyState !== 'open')) {
        this.emit('onError', new Error('Timed out waiting for the other device. Check the code/PIN, and keep both screens awake.'));
      }
    }, 45000);
  }

  wireChannel(dc) {
    this.dc = dc;
    dc.bufferedAmountLowThreshold = 1024 * 1024;
    clearTimeout(this.connectTimer);
    dc.onopen = () => this.emit('onConnected', this.peerName);
    dc.onclose = () => { if (!this.stopped) this.emit('onError', new Error('Connection closed.')); };
  }

  async waitDrain() {
    if (!this.dc || this.dc.bufferedAmount < HIGH_WATER) return;
    await new Promise((resolve) => {
      const done = () => { cleanup(); resolve(); };
      const cleanup = () => { clearTimeout(t); this.dc.removeEventListener('bufferedamountlow', done); };
      const t = setTimeout(done, 5000);
      this.dc.addEventListener('bufferedamountlow', done);
    });
  }

  stop() { this.stopped = true; clearTimeout(this.connectTimer); }
  close() {
    this.stop();
    try { this.dc?.close(); } catch {}
    try { this.pc?.close(); } catch {}
    if (this.token) api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'close', code: this.code, token: this.token }) }).catch(() => {});
  }
}

export class Sender extends Session {
  constructor({ code, pin, name, files, cb }) {
    super({ code, name, cb });
    this.pin = pin; this.files = files;
    this.offerSent = false;
  }
  async start() {
    const pinHash = await hashPin(this.code, this.pin);
    const res = await api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'create', code: this.code, pinHash, name: this.name }) });
    this.token = res.token;
    this.emit('onRoom', this.code);
    this.pollLoop(true);
    this.armConnectTimeout();
    return res;
  }
  async onSignal(m) {
    if (m.type === 'peer-joined' && !this.offerSent) {
      this.peerName = m.payload?.name || this.peerName;
      this.emit('onPeerJoined', this.peerName);
      this.offerSent = true;
      this.setupPC();
      this.wireChannel(this.pc.createDataChannel('dropbeam'));
      try {
        const offer = await this.pc.createOffer();
        await this.pc.setLocalDescription(offer);
        await this.signal({ type: 'offer', payload: this.pc.localDescription.toJSON() });
      } catch (e) { this.emit('onError', e); }
    } else if (m.type === 'answer' && this.pc) {
      await this.pc.setRemoteDescription(m.payload).catch(() => {});
    } else if (m.type === 'ice' && this.pc) {
      await this.pc.addIceCandidate(m.payload).catch(() => {});
    }
  }
  wireChannel(dc) {
    super.wireChannel(dc);
    dc.onopen = async () => {
      this.emit('onConnected', this.peerName);
      try { await this.sendFiles(); this.emit('onDone'); }
      catch (e) { if (!this.stopped) this.emit('onError', e); }
    };
  }
  async sendFiles() {
    const dc = this.dc;
    let totalSent = 0;
    const totalSize = this.files.reduce((n, f) => n + f.size, 0) || 1;
    for (const file of this.files) {
      if (this.stopped) throw new Error('Cancelled.');
      dc.send(JSON.stringify({ t: 'meta', id: file.id, name: file.name, size: file.size, type: file.type || 'application/octet-stream', text: Boolean(file.text) }));
      let sent = 0;
      for (let off = 0; off < file.size; off += CHUNK) {
        if (this.stopped) throw new Error('Cancelled.');
        await this.waitDrain();
        const buf = await file.blob.slice(off, off + CHUNK).arrayBuffer();
        dc.send(buf);
        sent += buf.byteLength; totalSent += buf.byteLength;
        this.emit('onProgress', { id: file.id, name: file.name, fileSent: sent, fileSize: file.size, totalSent, totalSize, now: Date.now() });
      }
      dc.send(JSON.stringify({ t: 'file-end', id: file.id }));
    }
    dc.send(JSON.stringify({ t: 'done' }));
  }
}

export class Receiver extends Session {
  constructor({ code, pin, name, cb }) {
    super({ code, name, cb });
    this.pin = pin;
    this.incoming = new Map(); // id -> {name,size,type,text,parts,received}
    this.totalReceived = 0;
    this.knownTotal = 0;
  }
  async start() {
    const pinHash = await hashPin(this.code, this.pin);
    const res = await api('/api/room', { method: 'POST', body: JSON.stringify({ action: 'join', code: this.code, pinHash, name: this.name }) });
    this.token = res.token;
    this.peerName = res.hostName;
    this.emit('onJoined', res.hostName);
    this.pollLoop(false);
    this.armConnectTimeout();
    return res;
  }
  async onSignal(m) {
    if (m.type === 'offer') {
      this.setupPC();
      this.pc.ondatachannel = (e) => this.wireChannel(e.channel);
      await this.pc.setRemoteDescription(m.payload);
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      await this.signal({ type: 'answer', payload: this.pc.localDescription.toJSON() });
    } else if (m.type === 'ice' && this.pc) {
      await this.pc.addIceCandidate(m.payload).catch(() => {});
    }
  }
  wireChannel(dc) {
    super.wireChannel(dc);
    dc.onopen = () => this.emit('onConnected', this.peerName);
    dc.onmessage = async (e) => {
      if (typeof e.data === 'string') {
        let msg; try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.t === 'meta') {
          this.incoming.set(msg.id, { name: msg.name, size: msg.size, type: msg.type, text: msg.text, parts: [], received: 0 });
          this.knownTotal += msg.size;
          this.emit('onProgress', { id: msg.id, name: msg.name, fileSent: 0, fileSize: msg.size, totalSent: this.totalReceived, totalSize: this.knownTotal, now: Date.now() });
        } else if (msg.t === 'file-end') {
          const f = this.incoming.get(msg.id);
          if (!f) return;
          this.incoming.delete(msg.id);
          const blob = new Blob(f.parts, { type: f.type });
          const file = { id: msg.id, name: f.name, size: f.size, type: f.type, text: f.text, blob, url: URL.createObjectURL(blob) };
          this.emit('onFile', file);
        } else if (msg.t === 'done') {
          this.emit('onDone');
        }
        return;
      }
      // Binary chunk: route to the earliest unfinished file (sender sends strictly sequentially).
      const first = this.incoming.entries().next().value;
      if (!first) return;
      const [, f] = first;
      f.parts.push(e.data); f.received += e.data.byteLength; this.totalReceived += e.data.byteLength;
      this.emit('onProgress', { id: first[0], name: f.name, fileSent: f.received, fileSize: f.size, totalSent: this.totalReceived, totalSize: this.knownTotal, now: Date.now() });
    };
  }
}

export async function health() {
  try { return await api('/api/health'); } catch { return { ok: false }; }
}
