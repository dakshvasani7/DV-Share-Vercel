// Generates PWA / APK icons (no deps): gradient rounded square + white bolt, stdlib PNG encoder.
import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, pixel) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x / size, y / size);
      const o = y * (size * 4 + 1) + x * 4 + 1;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const lerp = (a, b, t) => a + (b - a) * t;
function grad(u, v) { // violet → pink → cyan diagonal
  const t = (u + v) / 2;
  const c1 = [139, 92, 246], c2 = [236, 72, 153], c3 = [6, 182, 212];
  const mix = t < 0.5 ? c1.map((c, i) => lerp(c, c2[i], t * 2)) : c2.map((c, i) => lerp(c, c3[i], (t - 0.5) * 2));
  return mix.map(Math.round);
}
function inBolt(u, v) { // polygon point-in-polygon, bolt in unit space
  const pts = [[0.58, 0.12], [0.26, 0.6], [0.42, 0.6], [0.34, 0.88], [0.74, 0.4], [0.56, 0.4]];
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function makePixel(pad) {
  return (u, v) => {
    const x = pad + u * (1 - 2 * pad), y = pad + v * (1 - 2 * pad);
    const r = 0.22, cx = Math.min(x, 1 - x), cy = Math.min(y, 1 - y);
    const rounded = cx >= r || cy >= r || (cx - r) ** 2 + (cy - r) ** 2 <= r * r;
    if (!rounded) return [0, 0, 0, 0];
    if (inBolt(u, v)) return [255, 255, 255, 255];
    const [r2, g, b] = grad(u, v);
    return [r2, g, b, 255];
  };
}

const out = join(import.meta.dirname, '..', 'public', 'icons');
await mkdir(out, { recursive: true });
const jobs = [
  ['icon-512.png', 512, makePixel(0)],
  ['icon-maskable-512.png', 512, makePixel(0.12)],
  ['icon-192.png', 192, makePixel(0)],
  ['apple-touch-icon.png', 180, makePixel(0)],
];
for (const [name, size, px] of jobs) await writeFile(join(out, name), png(size, px));
console.log('icons written to public/icons');

// Android launcher icons (mipmap densities), if the android/ project exists.
try {
  const resDir = join(import.meta.dirname, '..', 'android', 'app', 'src', 'main', 'res');
  const densities = [['mipmap-mdpi', 48], ['mipmap-hdpi', 72], ['mipmap-xhdpi', 96], ['mipmap-xxhdpi', 144], ['mipmap-xxxhdpi', 192]];
  for (const [dir, size] of densities) {
    const d = join(resDir, dir);
    await mkdir(d, { recursive: true });
    const img = png(size, makePixel(0));
    await writeFile(join(d, 'ic_launcher.png'), img);
    await writeFile(join(d, 'ic_launcher_round.png'), img);
  }
  console.log('android launcher icons written');
} catch { console.log('android/ not found — skipped launcher icons'); }
