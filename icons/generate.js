// Draws the toolbar icons: `node icons/generate.js`. A shield with a play triangle cut out of it.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const COLOR = [18, 134, 98];
const SAMPLES = 8;

// Unit square, y down.
function inShield(x, y) {
  const dx = Math.abs(x - 0.5);
  if (y < 0.05 || y > 0.97) return false;
  const top = 0.05 + 0.1 * Math.min(1, dx / 0.42);
  const half = y < 0.5 ? 0.42 : 0.42 * Math.sqrt(1 - ((y - 0.5) / 0.47) ** 2);
  return y >= top && dx <= half;
}

function inPlay(x, y) {
  const left = 0.36;
  const tip = 0.72;
  const half = 0.21 * (1 - (x - left) / (tip - left));
  return x >= left && x <= tip && Math.abs(y - 0.48) <= half;
}


function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
}

function png(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let hit = 0;
      for (let s = 0; s < SAMPLES * SAMPLES; s++) {
        const x = (px + ((s % SAMPLES) + 0.5) / SAMPLES) / size;
        const y = (py + (Math.floor(s / SAMPLES) + 0.5) / SAMPLES) / size;
        if (inShield(x, y) && !inPlay(x, y)) hit++;
      }
      const at = py * (size * 4 + 1) + 1 + px * 4;
      raw.set([...COLOR, Math.round((hit / (SAMPLES * SAMPLES)) * 255)], at);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(__dirname, `icon${size}.png`), png(size));
}
