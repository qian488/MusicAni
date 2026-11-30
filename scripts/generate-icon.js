'use strict';
// 生成一个 64x64 的发光圆环 PNG，用作窗口/托盘图标（零依赖）

const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    let c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

// 256×256：同时满足托盘图标与 electron-builder 打包要求（≥256×256）
const size = 256;
const stride = size * 4 + 1;
const raw = Buffer.alloc(stride * size);

for (let y = 0; y < size; y++) {
  raw[y * stride] = 0; // filter: none
  for (let x = 0; x < size; x++) {
    const dx = x - size / 2 + 0.5;
    const dy = y - size / 2 + 0.5;
    const d = Math.sqrt(dx * dx + dy * dy) / (size / 2);
    const ring = Math.exp(-Math.pow((d - 0.52) * 11, 2));
    const core = Math.exp(-d * d * 9) * 0.9;
    const alpha = Math.min(1, ring * 0.95 + core) * (d < 1 ? 1 : Math.max(0, 1 - (d - 1) * 8));
    const off = y * stride + 1 + x * 4;
    raw[off] = Math.round(90 + 165 * ring);
    raw[off + 1] = Math.round(190 + 65 * core);
    raw[off + 2] = 255;
    raw[off + 3] = Math.round(alpha * 255);
  }
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'icon.png');
fs.writeFileSync(outFile, png);
console.log('图标已生成:', outFile);
