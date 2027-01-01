import QRCode from "qrcode";
function send(res,status,data){res.status(status).setHeader("Cache-Control","no-store");return res.json(data)}

export default async function handler(req, res) {
  if (req.method !== "GET" || !/^[A-Z2-9]{6}$/.test(String(req.query.room || ""))) return send(res, 400, { error: "Invalid room code." });
  try {
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const proto = req.headers["x-forwarded-proto"] || "https";
    const url = `${proto}://${host}/?room=${encodeURIComponent(req.query.room)}`;
    const svg = await QRCode.toString(url, { type: "svg", margin: 2, width: 220, errorCorrectionLevel: "M" });
    res.status(200).setHeader("Content-Type", "image/svg+xml").setHeader("Cache-Control", "private, max-age=60").send(svg);
  } catch {
    return send(res, 500, { error: "Could not make the room QR code." });
  }
}
