# Lantern Share

Lantern Share is a personal-use, browser-based device sharing app. The Vercel edition uses a short room code, optional PIN, and host approval. Files and messages travel directly between connected browsers over encrypted WebRTC data channels. Vercel does not receive the file bytes.

## Deploy on Vercel

1. Put this project in a GitHub repository and import it into Vercel, or deploy this folder with the Vercel CLI.
2. In the Vercel project, install a Redis integration from the Marketplace (Upstash Redis is supported). Connect it to the project and redeploy. Vercel injects `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for the API functions.
3. Open the deployed HTTPS URL. Create a room on the first device. Scan its QR code or open the same URL and enter the room code on another device. The host can approve the join and set a PIN.

App users do not create accounts. The project owner needs the Vercel deployment and Redis integration. Redis holds temporary room membership and WebRTC setup messages; the app expires room data after eight hours. A connection needs internet access for the hosted page and room signaling. File bytes stay on the peer-to-peer data channel and are not uploaded to Redis or Vercel. This app does not use a TURN relay, so a network that blocks direct WebRTC peer connections can prevent a transfer.

## Use the offline local edition

The local edition is retained separately. Install Python 3.10+ and run:

```sh
python -m pip install -r requirements.txt
python lantern.py
```

On Windows, `py -m pip install -r requirements.txt` and `py lantern.py` also work. Keep the terminal open. Open `http://localhost:8765` on the host computer, then use the Wi-Fi address printed in the terminal on other devices. Files are saved in `received/`. This edition works without internet but is not hosted by Vercel.

## Limits

- Clipboard sharing is an explicit browser action. Browsers do not allow this web app to silently watch the OS clipboard; some browsers restrict clipboard access on non-secure LAN pages.
- Received files appear in the page with a Save button. The browser controls where downloads are saved. On browsers without the Origin Private File System API, large received files use browser memory until saved.
- Folder transfers preserve relative paths in the received item list. Browsers save individual files; they cannot silently write a whole folder to the destination device.
- Host approval and room PIN gate regular app access. Keep the room code private. WebRTC data channels encrypt peer traffic; Redis stores setup traffic such as SDP and ICE candidates, which can contain network address metadata.
