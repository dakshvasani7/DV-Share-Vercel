# ⚡ DropBeam — Beam files anywhere

A trendy, personal-use file transfer app for **PC ↔ phone, phone ↔ phone, and PC ↔ PC**.
Send files with a **QR code + 6-character code + 4-digit PIN**. Files stream
**directly device-to-device** over encrypted WebRTC — the server never sees your files or your PIN.

- 🌐 **Web app** → deploy to **Vercel** (below)
- 📱 **Android APK** → built by **GitHub Actions** (below) — plus it's a PWA you can install today
- 🔒 **PIN + permission** → receiver enters the 4-digit PIN, then the **sender must Accept** the join request (Reject sends them away). Wrong PINs are rejected and rate-limited; optional browser notifications ping the sender.
- 📷 **QR pairing** → sender shows a QR; receiver scans it with the camera or types the code
- ⚡ **Fast & reliable** → encrypted MQTT relay by default (no shared server state, connects in seconds), **pre-warmed WebRTC connection** (offer + ICE gathered as soon as someone asks to join, so Accept connects instantly), QoS 0 signaling, adaptive **up to 256 KB** DataChannel chunks with an 8 MB send buffer and queue-full retry, buffered ICE candidates, lazy-loaded QR libraries, network-first service worker, Wake Lock while transferring
- 📋 **Clipboard + screenshot** → **Paste clipboard** adds a copied image or text, **Ctrl+V** pastes files/images straight in, **Screenshot** captures your screen (desktop) or picks a saved screenshot (phone), and you can beam a link/snippet without leaving the page
- ◼️ **Dark editorial theme** → flat ink panels, warm paper text, hairline rules, hard offset shadows, acid-lime accent (Manrope + Instrument Serif + JetBrains Mono)

---

## Run it right now (local / LAN mode)

```sh
cd dropbeam
npm install
npm start
```

It prints two URLs:

- **This PC:** `http://localhost:8080`
- **Phone:** `http://192.168.x.x:8080` ← open on your phone (same Wi-Fi), keep the PC window running

In LAN mode the QR encodes the LAN URL automatically, so scanning it with the phone camera
works (note: phone cameras need a secure context — on plain `http://192.168…` some browsers block
the camera; just type the 6-char code + PIN instead, everything else works).

Signaling uses the encrypted relay by default here too (both devices just need internet; the files
still go directly over your LAN). To use the local server for signaling instead — e.g. fully offline
on your Wi-Fi — open `http://localhost:8080/?transport=api` and share that link (`?transport=api` is
saved in localStorage and carried in the QR/invite link, so the other device matches automatically).

## Deploy to Vercel (the website)

1. Push this `dropbeam/` folder to a **new GitHub repo** (e.g. `dropbeam`).
2. Go to [vercel.com/new](https://vercel.com/new) → **Import** your repo → **Deploy**.
   No build settings needed — `vercel.json` already points Vercel at `public/` with the
   `/api` signaling functions. *(CLI alternative: `npm i -g vercel && vercel --prod`)*
3. Your site is live at `https://dropbeam-xxxx.vercel.app`. Bookmark it / **Get the app** to install the PWA.

**Signaling transport:** the app uses the **encrypted MQTT relay by default everywhere** — it needs
zero server state, so it just works on Vercel's default (in-memory) deployment, in the APK with no
config, and across networks. The invite link/QR always carries `transport=…` so both devices match.
If you add a free Upstash Redis store (Vercel dashboard → your project → **Storage → Create →
Redis (Upstash)** → injects `KV_REST_API_URL` / `KV_REST_API_TOKEN`; `UPSTASH_REDIS_REST_*` also work),
the app automatically prefers the private API transport instead (`/api/health` → `"store": "upstash"`).
You can always force a transport with `?transport=mqtt` or `?transport=api` in the URL.

**TURN (for strict NAT / mobile-data pairs):** built-in STUN + a best-effort public TURN are included,
and if the direct route fails the sender automatically retries via relay-only TURN.
For a reliable TURN of your own, set on Vercel (Settings → Environment Variables):
`TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:443` (+ `TURN_USERNAME`, `TURN_CREDENTIAL`),
or via Metered.ca: `METERED_DOMAIN=your-subdomain` + `METERED_API_KEY=…` (ephemeral credentials are fetched server-side).

## Get the APK (Android)

This repo includes a full **Capacitor Android project**, so the APK builds in the cloud:

1. Push to GitHub (step 1 above).
2. Open the repo's **Actions** tab → run **“Build DropBeam APK”** (it also auto-runs on pushes that change the app).
3. When it finishes (~3–5 min), download the **`dropbeam-debug-apk`** artifact → unzip → install
   `app-debug.apk` on your phone (allow “install from unknown sources” when prompted).

**No config is needed for the APK:** signaling defaults to the encrypted MQTT relay, so the
installed app connects with zero setup. Set your deployed URL only if you want QR invite links to
open the website (or if you force the API transport) — edit [`public/config.js`](public/config.js):

```js
window.DROPBEAM_CONFIG = {
  API_BASE: 'https://your-dropbeam.vercel.app',   // only needed for API transport
  SITE_URL: 'https://your-dropbeam.vercel.app',   // makes QR invite links open the website
};
```

Then run `npm run sync` (or just push — Actions runs `cap sync` itself).

Prefer building locally? Open `android/` in **Android Studio** → Run ▶. (A debug APK is
the right choice for personal sideloading; skip Play Store signing entirely.)

> **Instant alternative:** skip the APK and tap **“Get the app”** on the website — Chrome/Edge
> install DropBeam as a home-screen app with its own icon, offline shell, and share target.

## How a beam works

```
Sender (PC/phone)                Server (Vercel /api)              Receiver (phone/PC)
  pick files + PIN ─ create room ──► stores PIN hash only
  show QR + code + PIN ─────────── scan QR / type code ───────────► enter PIN
                                                     request join ──► verifies PIN hash, marks PENDING
  ◄──── "X wants to join your beam" ── sender clicks Accept / Reject ──┘
  ◄────────────── WebRTC offer/answer/ICE (long-poll relay) ─────►
  files stream ════════════════ DataChannel (encrypted) ════════►  download / copy text
```

- **PINs** are SHA-256 hashed client-side; the server stores only the hash.
- Each side gets an unguessable room token after PIN verification — only they can poll the room.
- Rooms auto-expire after 1 hour; join requests expire after 2 minutes. 10 wrong PINs locks the beam.
- Until the sender Accepts, a receiver is "pending": it can only poll for the decision — no signaling, no files.

**🔐 Security (defense in depth):**
1. **Files** travel over the WebRTC DataChannel — DTLS-encrypted, device-to-device. No server ever touches them.
2. **Signaling payloads** (offer/answer/ICE, and in MQTT mode also join requests/decisions) are **AES-GCM encrypted**
   with a PBKDF2 key derived from the room code + PIN — wrong PIN = undecryptable payloads, dropped
   instantly. The relay sender answers a mismatched PIN with a plaintext "wrong PIN" notice (it carries
   only the bit of PIN-hash verification already exposed by the server path), so the receiver gets
   immediate feedback instead of waiting. (Non-secure LAN contexts use an authenticated XOR-stream fallback.)
3. **Sender permission**: even with the right PIN, nothing connects until the sender taps Accept.

**Why it connects now (and no more "Room not found"):**
- **One transport everywhere:** the encrypted MQTT relay is the default on every host, so the
  sender's room and the receiver's join can never land on different servers/transports. The invite
  link/QR always includes `transport=…`, and opening it jumps straight to the PIN pad.
- **No silent transport switching:** if the relay is unreachable the app says so instead of falling
  back to an API server that can't know about the room.
- **Pre-warmed connection:** when a join request arrives (before you even tap Accept) the sender
  builds the peer connection, data channel, offer and gathers ICE candidates in the background;
  Accept ships the ready-made offer at once. Reject discards it.
- **Buffered ICE candidates:** candidates that arrive before the offer/answer is applied are queued
  and flushed (fast relays used to cause dropped candidates and stuck "connecting").
- **Relay fallback:** STUN + TURN candidates are gathered; if the direct route fails within ~20s the
  sender automatically re-offers relay-only via TURN. A screen Wake Lock keeps phones awake.
- **Fresh app on every device:** the service worker is network-first, so a PC and phone can't run
  mismatched old/new versions of the protocol.
- Files are held in receiver RAM while assembling (fine for typical photos/videos/docs;
  very large multi-GB files are better on PC browsers).

## Good to know / limits

- **1-to-1 per beam:** one sender → one receiver (create a new beam per device). Perfect for personal use.
- **NAT:** with public STUN/TURN servers most home/mobile connections link directly (and fall back to
  TURN automatically). If a strict network still blocks it, use the **same Wi-Fi** or a **phone
  hotspot**. For a dependable TURN of your own, set `TURN_URLS` (+ `TURN_USERNAME`/`TURN_CREDENTIAL`)
  or `METERED_DOMAIN` + `METERED_API_KEY` on Vercel — see *Deploy to Vercel*.
- **Relay privacy:** the public MQTT brokers only ever see encrypted signaling envelopes (AES-GCM with
  a key derived from code + PIN) — never files, never plaintext names or ICE credentials.
- **Camera:** QR scanning needs HTTPS (Vercel) or localhost. On LAN `http://`, type the code instead.

## Project layout

```text
dropbeam/
├── public/                 ← the web app (Vercel serves this; Capacitor wraps this)
│   ├── index.html  css/  js/ (app.js UI + beam.js WebRTC/signaling)
│   ├── vendor/             QR generate (qrcode-generator) + scan (jsQR), bundled
│   ├── config.js           API_BASE / SITE_URL for the APK
│   ├── manifest.webmanifest + sw.js   PWA (installable, offline shell)
│   └── icons/              generated by scripts/make-icons.mjs
├── api/                    Vercel functions: room.js · signal.js · health.js · lib/store.js
├── server.mjs              zero-dependency local/LAN server (npm start)
├── android/                Capacitor Android project (appId com.dropbeam.app)
├── .github/workflows/build-apk.yml   cloud APK build
└── tests/signaling.test.mjs          npm test  (node tests/signaling.test.mjs)
```

## Verify locally

```sh
npm start                              # then open the printed URL
node tests/signaling.test.mjs          # signaling API tests (create/join/PIN/offer/close)
```

Made for personal file beaming — no accounts, no uploads, no tracking. ⚡
