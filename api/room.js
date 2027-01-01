import { Redis } from "@upstash/redis";
import { randomBytes, randomInt, createHash, timingSafeEqual } from "node:crypto";

const redis = Redis.fromEnv(), ROOM_TTL = 60 * 60 * 8;
const roomKey = code => `lantern:v1:room:${code}`;
const memberKey = (code, token) => `lantern:v1:member:${code}:${token}`;
const deviceKey = (code, id) => `lantern:v1:device:${code}:${id}`;
const validCode = code => typeof code === "string" && /^[A-Z2-9]{6}$/.test(code);
const validToken = token => typeof token === "string" && /^[a-f0-9]{48}$/.test(token);
const validDeviceId = id => typeof id === "string" && /^[a-f0-9]{16}$/.test(id);
const makeToken = () => randomBytes(24).toString("hex");
const pinHash = (pin, salt) => createHash("sha256").update(`${salt}:${String(pin)}`).digest("hex");
function pinMatches(given, expected, salt) { if (!expected) return !given; const a=Buffer.from(pinHash(given||"",salt||"")), b=Buffer.from(expected); return a.length===b.length&&timingSafeEqual(a,b); }
function send(res,status,data){res.status(status).setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");return res.json(data)}
function readBody(req){return req.body&&typeof req.body==="object"?req.body:{}}
async function auth(code,token,allowPending=false){if(!validCode(code)||!validToken(token))return null;const [room,member]=await Promise.all([redis.hgetall(roomKey(code)),redis.hgetall(memberKey(code,token))]);if(!room?.host||!member?.status||(allowPending?!["approved","pending"].includes(member.status):member.status!=="approved"))return null;await Promise.all([redis.expire(roomKey(code),ROOM_TTL),redis.expire(memberKey(code,token),ROOM_TTL),redis.expire(`${roomKey(code)}:members`,ROOM_TTL)]);return {room,member}}
function publicSettings(room){return {approval:room.approval!=="false",allowFiles:room.allowFiles!=="false",allowClipboard:room.allowClipboard!=="false",pinRequired:Boolean(room.pinHash)}}

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function roomCode() { return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join(""); }
function cleanName(value) { return String(value || "Device").trim().slice(0, 48) || "Device"; }

export default async function handler(req, res) {
  try {
    if (req.method === "POST") {
      const body = readBody(req);
      if (body.action === "create") {
        let code, exists;
        do { code = roomCode(); exists = await redis.exists(roomKey(code)); } while (exists);
        const token = makeToken(), deviceId = randomBytes(8).toString("hex"), pinSalt = randomBytes(16).toString("hex");
        const values = {
          host: token, hostId: deviceId, hostName: cleanName(body.name), approval: "true",
          allowFiles: "true", allowClipboard: "true", pinSalt, pinHash: body.pin ? pinHash(String(body.pin).slice(0, 32), pinSalt) : "",
          createdAt: String(Date.now())
        };
        await Promise.all([
          redis.hset(roomKey(code), values), redis.expire(roomKey(code), ROOM_TTL),
          redis.hset(memberKey(code, token), { id: deviceId, name: values.hostName, status: "approved", host: "true", joinedAt: String(Date.now()) }),
          redis.expire(memberKey(code, token), ROOM_TTL), redis.set(deviceKey(code, deviceId), token, { ex: ROOM_TTL }), redis.sadd(`${roomKey(code)}:members`, token), redis.expire(`${roomKey(code)}:members`, ROOM_TTL)
        ]);
        return send(res, 200, { code, token, deviceId, host: true, status: "approved", settings: publicSettings(values), expiresIn: ROOM_TTL });
      }
      if (body.action === "join") {
        const code = String(body.code || "").toUpperCase(), token = makeToken();
        const forwarded = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
        const rateKey = `lantern:v1:join-rate:${createHash("sha256").update(forwarded).digest("hex")}`;
        const attempts = await redis.incr(rateKey);
        if (attempts === 1) await redis.expire(rateKey, 60);
        if (attempts > 30) return send(res, 429, { error: "Too many join attempts. Wait a minute and try again." });
        if (!validCode(code)) return send(res, 400, { error: "Enter a six-character room code." });
        const room = await redis.hgetall(roomKey(code));
        if (!room?.host) return send(res, 404, { error: "That room is closed or the code is incorrect." });
        if (!pinMatches(body.pin, room.pinHash, room.pinSalt)) return send(res, 403, { error: "That room PIN does not match." });
        const status = room.approval === "false" ? "approved" : "pending";
        const name = cleanName(body.name), deviceId = randomBytes(8).toString("hex");
        await Promise.all([
          redis.hset(memberKey(code, token), { id: deviceId, name, status, host: "false", joinedAt: String(Date.now()) }),
          redis.expire(memberKey(code, token), ROOM_TTL), redis.set(deviceKey(code, deviceId), token, { ex: ROOM_TTL }), redis.sadd(`${roomKey(code)}:members`, token), redis.expire(`${roomKey(code)}:members`, ROOM_TTL)
        ]);
        return send(res, 200, { code, token, deviceId, host: false, status, settings: publicSettings(room) });
      }
      if (body.action === "decision") {
        const code = String(body.code || "").toUpperCase(), token = String(body.token || ""), target = String(body.target || "");
        const current = await auth(code, token);
        if (!current?.member.host || !validDeviceId(target)) return send(res, 403, { error: "Host access required." });
        const targetToken = await redis.get(deviceKey(code, target));
        if (!targetToken) return send(res, 404, { error: "Join request not found." });
        const member = await redis.hgetall(memberKey(code, targetToken));
        if (!member?.status || member.host === "true") return send(res, 404, { error: "Join request not found." });
        const status = body.allow ? "approved" : "denied";
        if (!body.allow) await Promise.all([redis.srem(`${roomKey(code)}:members`, targetToken), redis.del(deviceKey(code, target))]);
        await redis.hset(memberKey(code, targetToken), { status });
        return send(res, 200, { ok: true, status });
      }
      if (body.action === "leave") {
        const code = String(body.code || "").toUpperCase(), token = String(body.token || ""), current = await auth(code, token, true);
        if (!current) return send(res, 401, { error: "Room session expired." });
        if (current.member.host === "true") {
          const ids = await redis.smembers(`${roomKey(code)}:members`);
          const keys = [roomKey(code), `${roomKey(code)}:members`];
          for (const id of ids) { const m = await redis.hgetall(memberKey(code, id)); if (m?.id) keys.push(deviceKey(code, m.id)); keys.push(memberKey(code, id), `lantern:v1:inbox:${code}:${id}`); }
          await redis.del(...keys);
        } else {
          await redis.srem(`${roomKey(code)}:members`, token);
          await redis.del(memberKey(code, token), deviceKey(code, current.member.id), `lantern:v1:inbox:${code}:${token}`);
        }
        return send(res, 200, { ok: true });
      }
      if (body.action === "settings") {
        const code = String(body.code || "").toUpperCase(), token = String(body.token || "");
        const current = await auth(code, token);
        if (!current?.member.host) return send(res, 403, { error: "Host access required." });
        const settings = {
          approval: body.approval === false ? "false" : "true",
          allowFiles: body.allowFiles === false ? "false" : "true",
          allowClipboard: body.allowClipboard === false ? "false" : "true"
        };
        if (typeof body.pin === "string") settings.pinHash = body.pin ? pinHash(body.pin.slice(0, 32)) : "";
        await redis.hset(roomKey(code), settings);
        return send(res, 200, { ok: true, settings: { approval: settings.approval !== "false", allowFiles: settings.allowFiles !== "false", allowClipboard: settings.allowClipboard !== "false", pinRequired: Boolean(settings.pinHash ?? current.room.pinHash) } });
      }
      return send(res, 400, { error: "Unknown room action." });
    }
    if (req.method === "GET") {
      const mode = String(req.query.mode || "state"), code = String(req.query.code || "").toUpperCase(), token = String(req.query.token || "");
      if (mode === "join-status") {
        if (!validCode(code) || !validToken(token)) return send(res, 400, { error: "Invalid room session." });
        const member = await redis.hgetall(memberKey(code, token));
        return send(res, 200, { status: member?.status || "closed" });
      }
      const current = await auth(code, token, mode === "state");
      if (!current) return send(res, 401, { error: "Room session expired. Join again." });
      if (mode === "state") {
        const { room, member } = current;
        const ids = await redis.smembers(`${roomKey(code)}:members`);
        const records = await Promise.all(ids.map(async id => ({ id, ...(await redis.hgetall(memberKey(code, id))) })));
        const devices = records.filter(x => x.status === "approved").map(x => ({ id: x.id, name: x.name, host: x.host === "true" }));
        const pending = member.host === "true" ? records.filter(x => x.status === "pending").map(x => ({ id: x.id, name: x.name })) : [];
        return send(res, 200, { code, host: member.host === "true", devices, pending, settings: publicSettings(room), expiresIn: ROOM_TTL });
      }
      return send(res, 400, { error: "Unknown room query." });
    }
    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "Method not allowed." });
  } catch (error) {
    console.error("room endpoint error", error);
    return send(res, 503, { error: "Room service unavailable. Check the Vercel Redis connection." });
  }
}
