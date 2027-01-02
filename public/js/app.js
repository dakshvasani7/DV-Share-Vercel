import { Sender, Receiver, randomCode, randomPin, health } from './beam.js';

const $ = (id) => document.getElementById(id);
const els = {
  senderName: $('senderName'), receiverName: $('receiverName'), dropzone: $('dropzone'), fileInput: $('fileInput'),
  sendList: $('sendList'), sendTotal: $('sendTotal'), sendCount: $('sendCount'), sendSize: $('sendSize'),
  textInput: $('textInput'), createBtn: $('createBtn'), sendError: $('sendError'), sendRoom: $('sendRoom'),
  qrBox: $('qrBox'), roomCode: $('roomCode'), roomPin: $('roomPin'), sendStatus: $('sendStatus'),
  sendProgress: $('sendProgress'), sendBarFill: $('sendBarFill'), sendPct: $('sendPct'), sendSpeed: $('sendSpeed'),
  sendProgressList: $('sendProgressList'), sendAnotherBtn: $('sendAnotherBtn'),
  joinRequestCard: $('joinRequestCard'), joinReqName: $('joinReqName'), joinReqAvatar: $('joinReqAvatar'),
  acceptJoinBtn: $('acceptJoinBtn'), rejectJoinBtn: $('rejectJoinBtn'), notifyBtn: $('notifyBtn'),
  joinCode: $('joinCode'), recvError: $('recvError'), receiveArea: $('receiveArea'), recvStatus: $('recvStatus'),
  recvProgress: $('recvProgress'), recvBarFill: $('recvBarFill'), recvPct: $('recvPct'), recvSpeed: $('recvSpeed'),
  recvList: $('recvList'), doneWrap: $('doneWrap'), doneList: $('doneList'),
  pinModal: $('pinModal'), pinDots: [...$('pinDots').children], pinError: $('pinError'), pinModalCode: $('pinModalCode'),
  scanModal: $('scanModal'), scanVideo: $('scanVideo'), scanHint: $('scanHint'),
  historyCard: $('historyCard'), historyList: $('historyList'), serverDot: $('serverDot'), serverText: $('serverText'),
  shotInput: $('shotInput'),
};

const isPhone = matchMedia('(pointer: coarse)').matches && innerWidth < 820;
const defaultName = isPhone ? 'My phone' : 'My PC';
for (const el of [els.senderName, els.receiverName]) {
  el.value = localStorage.getItem('dropbeam:name') || defaultName;
  el.addEventListener('change', () => { localStorage.setItem('dropbeam:name', el.value.trim()); els.senderName.value = els.receiverName.value = el.value; });
}
const siteBase = () => (window.DROPBEAM_CONFIG?.SITE_URL || '').replace(/\/$/, '')
  || (/^https?:$/.test(location.protocol) ? location.origin : '');
let senderTransportKind = 'mqtt';
let linkTransport = null;
// The invite link/QR always carries the transport the sender actually used, so the
// receiver can never end up on a different signaling path ("Room not found").
const inviteLink = (code) => `${siteBase()}/#join=${code}&transport=${senderTransportKind}`;

// Transport auto-pick: forced (?transport= / localStorage) wins, then the invite link.
// Otherwise the encrypted MQTT relay is the default EVERYWHERE — it needs no shared
// server state, so it works on Vercel's default in-memory deployment, in the APK with
// zero config, and across networks. Redis-backed deployments can opt into the API
// transport automatically (?transport=api works on any self-hosted/LAN server too).
const healthPromise = health();
async function pickTransportKind() {
  const forced = new URLSearchParams(location.search).get('transport') || localStorage.getItem('dropbeam:transport');
  if (forced === 'mqtt' || forced === 'api') return forced;
  if (linkTransport) return linkTransport;
  const h = await healthPromise;
  if (h?.ok && h.store === 'upstash') return 'api';
  return 'mqtt';
}

function toast(msg, kind = '') {
  const wrap = $('toasts');
  const t = document.createElement('div');
  t.className = `toast ${kind}`; t.textContent = msg;
  wrap.appendChild(t);
  while (wrap.children.length > 3) wrap.firstElementChild.remove();
  setTimeout(() => t.remove(), 3200);
}
const fmtBytes = (n) => {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
};
const fmtSpeed = (bps) => (bps > 0 ? `${fmtBytes(bps)}/s` : '');
const extOf = (name) => (name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4);
let uid = 0;
const newId = () => `f${Date.now().toString(36)}-${uid++}`;

// ---------- tabs ----------
function showTab(send) {
  $('viewSend').hidden = !send; $('viewReceive').hidden = send;
  $('tabSend').classList.toggle('active', send); $('tabReceive').classList.toggle('active', !send);
}
$('tabSend').onclick = () => { linkTransport = null; showTab(true); };
$('tabReceive').onclick = () => showTab(false);

// ---------- send queue ----------
const queue = []; // {id, name, size, type, blob, text}
function addFiles(fileList) {
  for (const f of fileList) queue.push({ id: newId(), name: f.name, size: f.size, type: f.type || 'application/octet-stream', blob: f });
  renderQueue();
}
function renderQueue() {
  els.sendList.innerHTML = '';
  for (const f of queue) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="extbadge"></span><span class="fname"></span><span class="fsize"></span><button class="remove" title="Remove">×</button>`;
    li.querySelector('.extbadge').textContent = extOf(f.name);
    li.querySelector('.fname').textContent = f.name;
    li.querySelector('.fname').title = f.name;
    li.querySelector('.fsize').textContent = fmtBytes(f.size);
    li.querySelector('.remove').onclick = () => { queue.splice(queue.indexOf(f), 1); renderQueue(); };
    els.sendList.appendChild(li);
  }
  const total = queue.reduce((n, f) => n + f.size, 0);
  els.sendTotal.hidden = !queue.length;
  els.sendCount.textContent = `${queue.length} file${queue.length === 1 ? '' : 's'}`;
  els.sendSize.textContent = fmtBytes(total);
}
els.dropzone.addEventListener('click', () => els.fileInput.click());
els.dropzone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') els.fileInput.click(); });
els.fileInput.addEventListener('change', () => { addFiles(els.fileInput.files); els.fileInput.value = ''; });
for (const ev of ['dragenter', 'dragover']) els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.add('drag'); });
for (const ev of ['dragleave', 'drop']) els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.remove('drag'); });
els.dropzone.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

// ---------- quick capture: add any Blob / text snippet to the queue ----------
const pad2 = (n) => String(n).padStart(2, '0');
function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}
const shortTime = () => `${pad2(new Date().getHours())}${pad2(new Date().getMinutes())}`;
function addItem(name, type, blob, extra = {}) {
  queue.push({ id: newId(), name, size: blob.size, type: type || 'application/octet-stream', blob, ...extra });
  renderQueue();
}
function addTextSnippet(text, prefix = 'message') {
  const body = String(text ?? '').trim();
  if (!body) return false;
  const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
  addItem(`${prefix}-${shortTime()}.txt`, 'text/plain;charset=utf-8', blob, { text: true, textBody: body });
  return true;
}

// Ctrl+V while on the Send tab: files AND clipboard images become queue items.
document.addEventListener('paste', (e) => {
  if ($('viewSend').hidden) return;
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length && e.clipboardData?.items) {
    for (const it of e.clipboardData.items) {
      if (it.kind !== 'file') continue;
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  if (!files.length) return;
  e.preventDefault();
  // Pasted screenshots usually arrive as an unnamed blob or a generic "image.png" —
  // give them a dated name so several pastes don't overwrite each other.
  const genericName = (name) => !name || !/\.[a-z0-9]{2,5}$/i.test(name) || /^image\.[a-z0-9]{2,5}$/i.test(name);
  const renamed = files.map((f, i) => (f.type?.startsWith('image/') && genericName(f.name)
    ? new File([f], `clipboard-${stamp()}${files.length > 1 ? `-${i + 1}` : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').split('+')[0]}`, { type: f.type })
    : f));
  addFiles(renamed);
  toast(`Added ${renamed.length} item${renamed.length === 1 ? '' : 's'} from clipboard`);
});

// Clipboard button: images first, then text (needs HTTPS/localhost + permission).
async function pasteClipboard() {
  if (navigator.clipboard?.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          const ext = (imgType.split('/')[1] || 'png').replace('jpeg', 'jpg').split('+')[0];
          addItem(`clipboard-${stamp()}.${ext}`, imgType, blob);
          toast('Clipboard image added');
          return;
        }
      }
      for (const item of items) {
        if (!item.types.includes('text/plain')) continue;
        const text = (await (await item.getType('text/plain')).text()).trim();
        if (addTextSnippet(text, 'clipboard')) { toast('Clipboard text added'); return; }
      }
      toast('Clipboard is empty');
      return;
    } catch { /* permission denied / read() unsupported — fall back to plain text */ }
  }
  try {
    const text = (await navigator.clipboard.readText() || '').trim();
    if (addTextSnippet(text, 'clipboard')) toast('Clipboard text added');
    else toast('Clipboard is empty — or paste with Ctrl+V');
  } catch {
    toast('Clipboard blocked by the browser — press Ctrl+V instead', 'bad');
    els.textInput.focus();
  }
}
$('clipboardBtn').onclick = pasteClipboard;

// Screenshot button: captures the screen via getDisplayMedia (desktop) and falls back to
// an image picker (phones / unsupported browsers) so a saved screenshot can be attached.
async function captureScreenshot() {
  if (navigator.mediaDevices?.getDisplayMedia) {
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const video = document.createElement('video');
      video.muted = true; video.playsInline = true; video.srcObject = stream;
      await video.play().catch(() => {});
      for (let i = 0; i < 40 && !video.videoWidth; i++) await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 160)); // let the first full frame paint
      const w = video.videoWidth, h = video.videoHeight;
      if (!w || !h) throw new Error('No frame');
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(video, 0, 0, w, h);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      if (!blob) throw new Error('Capture failed');
      addItem(`screenshot-${stamp()}.png`, 'image/png', blob, { shot: true });
      toast('Screenshot added');
      return;
    } catch (e) {
      // User closed the screen picker → do nothing. Anything else → image picker fallback.
      if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return;
    } finally {
      try { stream?.getTracks().forEach((t) => t.stop()); } catch {}
    }
  }
  els.shotInput.click();
}
$('shotBtn').onclick = captureScreenshot;
els.shotInput.addEventListener('change', () => { addFiles(els.shotInput.files); els.shotInput.value = ''; });

$('addTextBtn').onclick = () => {
  if (addTextSnippet(els.textInput.value)) els.textInput.value = '';
};

// ---------- sender PIN boxes ----------
const pinInputs = [...document.querySelectorAll('#pinBoxes input')];
function setPin(pin) { pinInputs.forEach((el, i) => { el.value = pin[i] || ''; }); }
function readPin() { return pinInputs.map((el) => el.value).join(''); }
pinInputs.forEach((el, i) => {
  el.addEventListener('input', () => {
    el.value = el.value.replace(/\D/g, '').slice(-1);
    if (el.value && pinInputs[i + 1]) pinInputs[i + 1].focus();
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && !el.value && pinInputs[i - 1]) pinInputs[i - 1].focus(); });
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    setPin((e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 4));
    pinInputs[3].focus();
  });
});
$('genPinBtn').onclick = () => { setPin(randomPin()); toast('Random PIN filled in.'); };
setPin(randomPin());

// ---------- progress rendering ----------
function makeProgressTracker(listEl, fillEl, pctEl, speedEl) {
  const rows = new Map(); let last = { bytes: 0, t: Date.now(), speed: 0 };
  return {
    reset() { rows.clear(); listEl.innerHTML = ''; last = { bytes: 0, t: Date.now(), speed: 0 }; fillEl.style.width = '0%'; pctEl.textContent = '0%'; speedEl.textContent = ''; },
    update(p) {
      let row = rows.get(p.id);
      if (!row) {
        const li = document.createElement('li');
        li.innerHTML = `<div class="prow"><span class="fname"></span><span class="fsize"></span></div><div class="mini-bar"><i></i></div>`;
        li.querySelector('.fname').textContent = p.name;
        rows.set(p.id, { li, bar: li.querySelector('.mini-bar i'), size: li.querySelector('.fsize') });
        listEl.appendChild(li); row = rows.get(p.id);
      }
      const pct = p.fileSize ? Math.min(100, (p.fileSent / p.fileSize) * 100) : 100;
      row.bar.style.width = `${pct}%`;
      row.size.textContent = `${fmtBytes(p.fileSent)} / ${fmtBytes(p.fileSize)}`;
      const totalPct = p.totalSize ? Math.min(100, (p.totalSent / p.totalSize) * 100) : 0;
      fillEl.style.width = `${totalPct}%`;
      pctEl.textContent = `${totalPct.toFixed(0)}% · ${fmtBytes(p.totalSent)} of ${fmtBytes(p.totalSize)}`;
      const now = p.now || Date.now(); const dt = (now - last.t) / 1000;
      if (dt >= 0.4) {
        const inst = Math.max(0, (p.totalSent - last.bytes) / dt);
        last.speed = last.speed ? last.speed * 0.6 + inst * 0.4 : inst;
        last = { bytes: p.totalSent, t: now, speed: last.speed };
      }
      const eta = last.speed > 0 && p.totalSize > p.totalSent ? ` · ~${Math.ceil((p.totalSize - p.totalSent) / last.speed)}s left` : '';
      speedEl.textContent = last.speed ? `${fmtSpeed(last.speed)}${eta}` : '';
    },
  };
}
const sendTracker = makeProgressTracker(els.sendProgressList, els.sendBarFill, els.sendPct, els.sendSpeed);
const recvTracker = makeProgressTracker(els.recvList, els.recvBarFill, els.recvPct, els.recvSpeed);

// ---------- history ----------
function loadHistory() { try { return JSON.parse(localStorage.getItem('dropbeam:history') || '[]'); } catch { return []; } }
function pushHistory(entry) {
  const h = loadHistory();
  h.unshift({ ...entry, when: Date.now() });
  localStorage.setItem('dropbeam:history', JSON.stringify(h.slice(0, 20)));
  renderHistory();
}
function renderHistory() {
  const h = loadHistory();
  els.historyCard.hidden = !h.length;
  els.historyList.innerHTML = '';
  for (const e of h) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="extbadge"></span><span class="fname"></span><span class="fsize"></span>`;
    li.querySelector('.extbadge').textContent = e.dir === 'Sent' ? '↑' : '↓';
    li.querySelector('.fname').textContent = e.label;
    li.querySelector('.fsize').textContent = `${fmtBytes(e.size)} · ${new Date(e.when).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
    els.historyList.appendChild(li);
  }
}
$('clearHistoryBtn').onclick = () => { localStorage.removeItem('dropbeam:history'); renderHistory(); };
renderHistory();

// ---------- SEND flow ----------
let sender = null;
// QR libraries (~280 KB combined) load only when actually needed — fast first paint.
const vendorCache = {};
function loadVendor(src, globalName) {
  if (window[globalName]) return Promise.resolve();
  vendorCache[src] ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
  return vendorCache[src];
}
async function drawQr(text) {
  els.qrBox.innerHTML = '';
  try {
    await loadVendor('/vendor/qrcode.js', 'qrcode');
    const qr = window.qrcode(0, 'M');
    qr.addData(text); qr.make();
    els.qrBox.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
  } catch {
    const d = document.createElement('div');
    d.className = 'qr-fallback'; d.textContent = text;
    els.qrBox.appendChild(d);
  }
}
function setSendStatus(text, ok = false) { els.sendStatus.textContent = text; els.sendStatus.classList.toggle('ok', ok); }

els.createBtn.onclick = async () => {
  els.sendError.hidden = true;
  if (!queue.length) return showSendError('Add at least one file (or a text snippet) first.');
  const pin = readPin();
  if (!/^\d{4}$/.test(pin)) return showSendError('Set a 4-digit PIN — tap 🎲 for a random one.');
  sender?.close?.();
  const code = randomCode();
  els.createBtn.disabled = true;
  try {
    senderTransportKind = await pickTransportKind();
    sender = new Sender({
      code, pin, name: els.senderName.value.trim() || defaultName, transportKind: senderTransportKind,
      files: queue.map((f) => ({ id: f.id, name: f.name, size: f.size, type: f.type, text: f.text, blob: f.blob })),
      cb: {
        onRoom(c) {
          senderTransportKind = sender?.transportKind || senderTransportKind; // reflect any fallback
          els.sendRoom.hidden = false;
          els.joinRequestCard.hidden = true;
          els.sendProgress.hidden = true;
          els.roomCode.textContent = c; els.roomPin.textContent = pin;
          drawQr(inviteLink(c));
          sendTracker.reset();
          setSendStatus('Waiting for the other device to scan & enter the PIN…');
          els.sendRoom.scrollIntoView({ behavior: 'smooth', block: 'center' });
        },
        onJoinRequest({ name, requestId }) {
          pendingRequestId = requestId;
          els.joinReqName.textContent = name;
          els.joinReqAvatar.textContent = (name.trim()[0] || '?').toUpperCase();
          els.joinRequestCard.hidden = false;
          els.acceptJoinBtn.disabled = els.rejectJoinBtn.disabled = false;
          setSendStatus(`${name} wants to join — accept to start beaming`);
          toast(`${name} wants to join your beam`);
          if (Notification.permission === 'granted') {
            try { new Notification('DropBeam — join request', { body: `${name} wants to join your beam. Tap Accept in DropBeam.` }); } catch {}
          }
        },
        onJoinGone() {
          els.joinRequestCard.hidden = true;
          pendingRequestId = null;
          if (els.sendProgress.hidden) setSendStatus('Waiting for the other device to scan & enter the PIN…');
        },
        onRetry(text) { setSendStatus(text); },
        onStatus(text) { setSendStatus(text); },
        onPeerJoined(name) { setSendStatus(`${name || 'Receiver'} accepted — connecting…`); },
        onConnected(name) { setSendStatus(`Connected to ${name || 'receiver'} — beaming now…`, true); els.sendProgress.hidden = false; },
        onProgress(p) { sendTracker.update(p); },
        onDone() {
          setSendStatus('Beam complete. You can close this tab.', true);
          els.sendAnotherBtn.hidden = false;
          const total = queue.reduce((n, f) => n + f.size, 0);
          pushHistory({ dir: 'Sent', label: queue.length === 1 ? queue[0].name : `${queue.length} files`, size: total });
          toast('Beam complete', 'good');
        },
        onError(e) { showSendError(e.message); setSendStatus(e.message, false); els.createBtn.disabled = false; },
      },
    });
    await sender.start();
  } catch (e) {
    showSendError(e.message);
    els.createBtn.disabled = false;
    els.sendRoom.hidden = true;
  }
};
function showSendError(m) { els.sendError.textContent = m; els.sendError.hidden = false; }

let pendingRequestId = null;
els.acceptJoinBtn.onclick = async () => {
  if (!sender || !pendingRequestId) return;
  els.acceptJoinBtn.disabled = els.rejectJoinBtn.disabled = true;
  try {
    await sender.respond(pendingRequestId, true);
    els.joinRequestCard.hidden = true;
    toast('Accepted — connecting…', 'good');
  } catch (e) { toast(e.message, 'bad'); els.acceptJoinBtn.disabled = els.rejectJoinBtn.disabled = false; }
  pendingRequestId = null;
};
els.rejectJoinBtn.onclick = async () => {
  if (!sender || !pendingRequestId) return;
  els.acceptJoinBtn.disabled = els.rejectJoinBtn.disabled = true;
  try { await sender.respond(pendingRequestId, false); } catch {}
  els.joinRequestCard.hidden = true;
  pendingRequestId = null;
  setSendStatus('Waiting for the other device to scan & enter the PIN…');
  toast('Join request rejected');
};
if ('Notification' in window && Notification.permission === 'default') {
  els.notifyBtn.hidden = false;
  els.notifyBtn.onclick = async () => {
    const p = await Notification.requestPermission();
    els.notifyBtn.hidden = p !== 'default';
    toast(p === 'granted' ? 'You’ll get notified of join requests' : 'Notifications not granted — keep this tab visible');
  };
}
$('copyCodeBtn').onclick = () => navigator.clipboard?.writeText(els.roomCode.textContent).then(() => toast('Code copied'));
$('copyLinkBtn').onclick = () => navigator.clipboard?.writeText(inviteLink(els.roomCode.textContent)).then(() => toast('Invite link copied'));
$('closeBeamBtn').onclick = () => { sender?.close(); sender = null; els.sendRoom.hidden = true; els.createBtn.disabled = false; els.sendAnotherBtn.hidden = true; setSendStatus(''); };
$('sendAnotherBtn').onclick = () => { $('closeBeamBtn').click(); queue.length = 0; renderQueue(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
addEventListener('beforeunload', () => sender?.close());

// ---------- PIN pad (receiver) ----------
let pinEntered = '';
let pinResolver = null;
function openPinPad(code) {
  pinEntered = ''; pinErrorClear(); renderDots();
  els.pinModalCode.textContent = code;
  els.pinModal.hidden = false;
}
function closePinPad(result = null) { els.pinModal.hidden = true; pinResolver?.(result); pinResolver = null; }
function renderDots() { els.pinDots.forEach((d, i) => d.classList.toggle('on', i < pinEntered.length)); }
function pinErrorClear() { els.pinError.hidden = true; }
function pinErrorShow(m) { els.pinError.textContent = m; els.pinError.hidden = false; }
const keypad = $('keypad');
for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫']) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = k; if (!k) { b.disabled = true; b.style.visibility = 'hidden'; }
  b.onclick = () => pinKey(k);
  keypad.appendChild(b);
}
function pinKey(k) {
  if (k === '⌫') pinEntered = pinEntered.slice(0, -1);
  else if (/^\d$/.test(k) && pinEntered.length < 4) pinEntered += k;
  pinErrorClear(); renderDots();
  if (pinEntered.length === 4) setTimeout(() => closePinPad(pinEntered), 180);
}
document.addEventListener('keydown', (e) => {
  if (els.pinModal.hidden) return;
  if (/^\d$/.test(e.key)) pinKey(e.key);
  else if (e.key === 'Backspace') pinKey('⌫');
  else if (e.key === 'Escape') closePinPad(null);
});
$('pinCancelBtn').onclick = () => closePinPad(null);

// ---------- RECEIVE flow ----------
let receiver = null;
const receivedFiles = [];
function setRecvStatus(t, ok = false) { els.recvStatus.textContent = t; els.recvStatus.classList.toggle('ok', ok); }
function showRecvError(m) { els.recvError.textContent = m; els.recvError.hidden = false; }

async function joinBeam(code) {
  code = (code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) return showRecvError('Enter the 6-character beam code from the sender.');
  els.recvError.hidden = true;
  const pin = await new Promise((res) => { pinResolver = res; openPinPad(code); });
  if (!pin) return;
  els.receiveArea.hidden = false;
  els.doneWrap.hidden = true; els.doneList.innerHTML = ''; receivedFiles.length = 0;
  els.recvProgress.hidden = true; // shown once the sender accepts
  recvTracker.reset();
  setRecvStatus('Connecting to sender…');
  receiver?.close();
  const transportKind = await pickTransportKind();
  linkTransport = null;
  receiver = new Receiver({
    code, pin, name: els.receiverName.value.trim() || defaultName, transportKind,
    cb: {
      onStatus(text) { setRecvStatus(text); },
      onRequested(host) {
        els.recvProgress.hidden = true;
        setRecvStatus(`Request sent — waiting for ${host || 'the sender'} to accept…`);
      },
      onAccepted(host) {
        els.recvProgress.hidden = false;
        setRecvStatus(`${host || 'Sender'} accepted your request — connecting…`, true);
        toast(`${host || 'Sender'} accepted`, 'good');
      },
      onRejected() {
        els.recvProgress.hidden = true;
        setRecvStatus('The sender rejected your request');
        showRecvError('The sender rejected your join request. Ask them to accept it, then tap Continue to try again.');
      },
      onConnected(host) { els.recvProgress.hidden = false; setRecvStatus(`Connected to ${host || 'sender'} — receiving…`, true); },
      onProgress(p) { recvTracker.update(p); },
      async onFile(f) {
        receivedFiles.push(f);
        els.doneWrap.hidden = false;
        const li = document.createElement('li');
        li.innerHTML = `<span class="extbadge"></span><span class="fname"></span><span class="fsize"></span>`;
        li.querySelector('.extbadge').textContent = extOf(f.name);
        li.querySelector('.fname').textContent = f.name; li.querySelector('.fname').title = f.name;
        li.querySelector('.fsize').textContent = fmtBytes(f.size);
        const dl = document.createElement('a');
        dl.className = 'btn secondary sm dlbtn'; dl.href = f.url; dl.download = f.name; dl.textContent = 'Download';
        li.appendChild(dl);
        if (f.text && f.type.startsWith('text/plain')) {
          const cp = document.createElement('button');
          cp.className = 'btn secondary sm dlbtn'; cp.textContent = 'Copy text';
          cp.onclick = async () => { const t = await f.blob.text(); navigator.clipboard?.writeText(t); toast('Text copied'); };
          li.appendChild(cp);
        }
        els.doneList.appendChild(li);
        try { dl.click(); } catch { /* popup blockers: user can tap Download */ }
      },
      onDone() {
        setRecvStatus('Transfer complete. Files are saved above.', true);
        const total = receivedFiles.reduce((n, f) => n + f.size, 0);
        if (receivedFiles.length) pushHistory({ dir: 'Received', label: receivedFiles.length === 1 ? receivedFiles[0].name : `${receivedFiles.length} files`, size: total });
        toast('Transfer complete', 'good');
      },
      onError(e) { setRecvStatus(e.message); showRecvError(e.message); },
    },
  });
  try { await receiver.start(); }
  catch (e) {
    // Wrong PIN lands here — offer another try instead of a dead end.
    if (/Wrong PIN|Too many/.test(e.message)) {
      setRecvStatus('Could not connect.');
      showRecvError(`${e.message} Tap Continue to try again.`);
      pinErrorShow(e.message);
    } else { setRecvStatus(e.message); showRecvError(e.message); }
  }
}
$('joinBtn').onclick = () => joinBeam(els.joinCode.value);
els.joinCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinBeam(els.joinCode.value); });
$('cancelRecvBtn').onclick = () => { receiver?.close(); receiver = null; els.receiveArea.hidden = true; };
$('downloadAllBtn').onclick = async () => {
  for (const f of receivedFiles) {
    const a = document.createElement('a'); a.href = f.url; a.download = f.name; a.click();
    await new Promise((r) => setTimeout(r, 400));
  }
};

// ---------- QR scanning ----------
let scanStream = null, scanRaf = 0;
function codeFromQrText(text) {
  const t = (text || '').trim();
  const m = t.match(/[#/?]join=([A-Z0-9]{6})/i) || t.match(/join[\/:]([A-Z0-9]{6})/i) || t.match(/^([A-Z0-9]{6})$/i);
  return m ? m[1].toUpperCase() : null;
}
async function stopScan() {
  cancelAnimationFrame(scanRaf);
  scanStream?.getTracks().forEach((t) => t.stop()); scanStream = null;
  els.scanModal.hidden = true;
}
$('scanBtn').onclick = async () => {
  if (!window.isSecureContext) { showRecvError('QR scanning needs a secure page (https or localhost). Enter the code manually below.'); return; }
  try { await loadVendor('/vendor/jsQR.js', 'jsQR'); }
  catch { showRecvError('QR scanner library unavailable — enter the code manually.'); return; }
  els.scanModal.hidden = false;
  els.scanHint.textContent = 'Starting camera…';
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch { els.scanHint.textContent = 'Camera unavailable/blocked. Close this and type the code instead.'; return; }
  els.scanVideo.srcObject = scanStream;
  await els.scanVideo.play().catch(() => {});
  els.scanHint.textContent = 'Point the camera at the sender’s QR code.';
  const canvas = document.createElement('canvas');
  const tick = () => {
    if (!scanStream) return;
    const v = els.scanVideo;
    if (v.readyState >= 2 && v.videoWidth) {
      canvas.width = v.videoWidth; canvas.height = v.videoHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(v, 0, 0);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = window.jsQR(img.data, img.width, img.height);
      if (hit?.data) {
        const code = codeFromQrText(hit.data);
        stopScan();
        if (code) { els.joinCode.value = code; toast(`Beam ${code} found — enter the PIN`); joinBeam(code); }
        else toast('That QR is not a DropBeam code', 'bad');
        return;
      }
    }
    scanRaf = requestAnimationFrame(tick);
  };
  tick();
};
$('scanCancelBtn').onclick = stopScan;

// ---------- invite link / share target ----------
function checkJoinLink() {
  const tm = (location.hash + location.search).match(/transport=(mqtt|api)/i);
  if (tm) linkTransport = tm[1].toLowerCase();
  const m = location.hash.match(/join=([A-Z0-9]{6})/i) || location.search.match(/join=([A-Z0-9]{6})/i);
  const shareUrl = new URLSearchParams(location.search).get('url');
  if (m) {
    const code = m[1].toUpperCase();
    showTab(false);
    els.joinCode.value = code;
    history.replaceState(null, '', location.pathname);
    toast('Beam found — enter the PIN to connect');
    joinBeam(code); // jump straight to the PIN pad — one less tap
  } else if (shareUrl) {
    showTab(true);
    els.textInput.value = shareUrl;
    toast('Link ready — hit “+ Add text”, then Create beam');
  }
}
checkJoinLink();

// ---------- server health + install + SW ----------
healthPromise.then(async () => {
  els.serverDot.classList.add('on');
  try {
    const kind = await pickTransportKind();
    els.serverText.textContent = kind === 'mqtt' ? 'Encrypted relay ready' : 'Server signaling ready';
  } catch { els.serverText.textContent = 'Offline'; }
});
let installPrompt = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); installPrompt = e; $('installBtn').hidden = false;
});
$('installBtn').onclick = async () => {
  if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $('installBtn').hidden = true; }
  else toast('Use your browser menu → “Install app” / “Add to Home Screen”.');
};
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
// Debug/support hook: inspect live sessions from devtools, e.g. DropBeamDebug.sender.pc.iceConnectionState
window.DropBeamDebug = {
  get sender() { return sender; },
  get receiver() { return receiver; },
};
