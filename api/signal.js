import { Redis } from "@upstash/redis";
import { randomUUID } from "node:crypto";

const redis=Redis.fromEnv();
const roomKey=code=>`lantern:v1:room:${code}`,memberKey=(code,token)=>`lantern:v1:member:${code}:${token}`,deviceKey=(code,id)=>`lantern:v1:device:${code}:${id}`,inboxKey=(code,token)=>`lantern:v1:inbox:${code}:${token}`;
const validCode=code=>typeof code==="string"&&/^[A-Z2-9]{6}$/.test(code),validToken=token=>typeof token==="string"&&/^[a-f0-9]{48}$/.test(token),validDeviceId=id=>typeof id==="string"&&/^[a-f0-9]{16}$/.test(id);
function send(res,status,data){res.status(status).setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");return res.json(data)}
function readBody(req){return req.body&&typeof req.body==="object"?req.body:{}}
async function auth(code,token){if(!validCode(code)||!validToken(token))return null;const [room,member]=await Promise.all([redis.hgetall(roomKey(code)),redis.hgetall(memberKey(code,token))]);if(!room?.host||member?.status!=="approved")return null;await Promise.all([redis.expire(roomKey(code),28800),redis.expire(memberKey(code,token),28800),redis.expire(`${roomKey(code)}:members`,28800)]);return {room,member}}

export default async function handler(req, res) {
  try {
    if (req.method === "POST") {
      const body = readBody(req), code = String(body.code || "").toUpperCase(), token = String(body.token || ""), target = String(body.target || "");
      const current = await auth(code, token);
      if (!current || !validDeviceId(target)) return send(res, 401, { error: "Room session expired." });
      if (!body.message || typeof body.message !== "object" || JSON.stringify(body.message).length > 100_000) return send(res, 413, { error: "Signal message is invalid or too large." });
      if (current.room.allowFiles === "false" && ["file-start", "file-end", "file-cancel"].includes(body.message?.type)) return send(res, 403, { error: "Host disabled file sharing." });
      if (current.room.allowClipboard === "false" && body.message?.type === "clipboard") return send(res, 403, { error: "Host disabled clipboard sharing." });
      const targetToken = await redis.get(deviceKey(code, target));
      if (!targetToken) return send(res, 404, { error: "That device is not connected." });
      const targetMember = await redis.hgetall(memberKey(code, targetToken));
      if (targetMember?.status !== "approved") return send(res, 404, { error: "That device is not connected." });
      const message = { id: randomUUID(), from: current.member.id, at: Date.now(), data: body.message };
      const key = inboxKey(code, targetToken);
      await redis.rpush(key, JSON.stringify(message));
      await Promise.all([redis.ltrim(key, -80, -1), redis.expire(key, 3600)]);
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET") {
      const code = String(req.query.code || "").toUpperCase(), token = String(req.query.token || "");
      const current = await auth(code, token);
      if (!current) return send(res, 401, { error: "Room session expired." });
      const key = inboxKey(code, token);
      const messages = await redis.eval("local values = redis.call('LRANGE', KEYS[1], 0, -1); redis.call('DEL', KEYS[1]); return values", [key], []);
      return send(res, 200, { messages: messages.map(m => typeof m === "string" ? JSON.parse(m) : m) });
    }
    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "Method not allowed." });
  } catch (error) {
    console.error("signal endpoint error", error);
    return send(res, 503, { error: "Room signaling is unavailable." });
  }
}
