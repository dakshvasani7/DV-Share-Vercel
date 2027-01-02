# ⚡ DropBeam — Beam files anywhere

A trendy, personal-use file transfer app for **PC ↔ phone, phone ↔ phone, and PC ↔ PC**.
Send files with a **QR code + 6-character code + 4-digit PIN**. Files stream
**directly device-to-device** over encrypted WebRTC — the server never sees your files or your PIN.

- 🌐 **Web app** → deploy to **Vercel** (below)
- 📱 **Android APK** → built by **GitHub Actions** (below) — plus it's a PWA you can install today
- 🔒 **PIN + permission** → receiver enters the 4-digit PIN, then the **sender must Accept** the join request (Reject sends them away). Wrong PINs are rejected and rate-limited; optional browser notifications ping the sender.
- 📷 **QR pairing** → sender shows a QR; receiver scans it with the camera or types the code
- ⚡ **Fast** → long-poll signaling (near-zero handshake latency), 64 KB chunks with backpressure, lazy-loaded QR libraries, stale-while-revalidate service worker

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

## Deploy to Vercel (the website)

1. Push this `dropbeam/` folder to a **new GitHub repo** (e.g. `dropbeam`).
2. Go to [vercel.com/new](https://vercel.com/new) → **Import** your repo → **Deploy**.
   No build settings needed — `vercel.json` already points Vercel at `public/` with the
   `/api` signaling functions. *(CLI alternative: `npm i -g vercel && vercel --prod`)*
3. Your site is live at `https://dropbeam-xxxx.vercel.app`. Bookmark it / **Get the app** to install the PWA.

**Signaling storage:** the app auto-picks its handshake transport (see *How a beam works*).
On a public deployment with default (in-memory) storage it uses the encrypted MQTT relay,
so it just works with zero config. For the private server-relay path, add a free Redis store once:
Vercel dashboard → your project → **Storage → Create → Redis (Upstash)** → it injects
`KV_REST_API_URL` / `KV_REST_API_TOKEN`, which the app picks up automatically
(`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` also work). Check `/api/health` → `"store": "upstash"`.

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

**Before building the APK**, point the app at your deployed website so signaling + invite
QR links work inside the APK — edit [`public/config.js`](public/config.js):

```js
window.DROPBEAM_CONFIG = {
  API_BASE: 'https://your-dropbeam.vercel.app',   // your Vercel URL
  SITE_URL: 'https://your-dropbeam.vercel.app',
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
   with a PBKDF2 key derived from the room code + PIN — wrong PIN = undecryptable garbage, silently dropped.
   (Non-secure LAN contexts use an authenticated XOR-stream fallback derived from the same secret.)
3. **Sender permission**: even with the right PIN, nothing connects until the sender taps Accept.

**Connection strategy (why it connects now):** transport auto-pick — Redis-backed API if configured;
local/LAN self-hosted API when served from localhost/private IPs (works offline on your Wi-Fi);
otherwise the encrypted MQTT relay (no shared server state, so Vercel's scaled instances can't split the room).
ICE gathers STUN + TURN candidates; if the direct route fails within ~20s, the sender automatically
re-offers relay-only via TURN. A screen Wake Lock keeps phones awake during transfers.
- Files are held in receiver RAM while assembling (fine for typical photos/videos/docs;
  very large multi-GB files are better on PC browsers).

## Good to know / limits

- **1-to-1 per beam:** one sender → one receiver (create a new beam per device). Perfect for personal use.
- **NAT:** with public STUN servers most home/mobile connections link directly. If a network
  (office/school/hotel) blocks it, use the **same Wi-Fi** or a **phone hotspot** — or add a TURN
  server in `ICE_SERVERS` in [`public/js/beam.js`](public/js/beam.js).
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
