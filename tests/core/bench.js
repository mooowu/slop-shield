'use strict';
// Run with: node tests/core/bench.js [entries]
require('../../src/core/keys.js');
require('../../src/core/hash.js');
const SS = require('../../src/core/index.js');

const N = Number(process.argv[2]) || 1_000_000;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

let seed = 1;
function random() { // mulberry32, so runs are comparable
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function randomKeys(n) {
  return Array.from({ length: n }, () => {
    const chars = ['id:UC'];
    for (let i = 0; i < 22; i++) chars.push(ALPHABET[(random() * 64) | 0]);
    return chars.join('');
  });
}
function time(label, fn) {
  const start = performance.now();
  const result = fn();
  const ms = performance.now() - start;
  console.log(`${label.padEnd(24)} ${ms.toFixed(1)} ms`);
  return { result, ms };
}
function lookups(label, keys, expected) {
  let found = 0;
  const { ms } = time(label, () => {
    for (let i = 0; i < keys.length; i++) if (SS.index.has(index, keys[i])) found++;
  });
  if (found !== expected) throw new Error(`${label}: found ${found}, expected ${expected}`);
  console.log(`${''.padEnd(24)} ${((ms * 1e6) / keys.length).toFixed(0)} ns per lookup`);
}

const keys = randomKeys(N);
const text = keys.map((key) => key.slice(3)).join('\n');
console.log(`node ${process.version}, ${N} keys`);

time('parseList', () => SS.keys.parseList(text));
const index = time('build', () => SS.index.build(keys)).result;
const encoded = time('encode', () => SS.index.encode(index)).result;
const decoded = time('decode (cold)', () => SS.index.decode(encoded)).result;
time('decode (warm)', () => SS.index.decode(encoded));
console.log(`${'encoded size'.padEnd(24)} ${(encoded.length / 1e6).toFixed(2)} MB`);
if (Buffer.compare(Buffer.from(index.buffer), Buffer.from(decoded.buffer))) {
  throw new Error('round trip differs');
}

// Shuffled, so the lookups do not walk the keys in creation order.
const hits = keys.slice();
for (let i = hits.length - 1; i > 0; i--) {
  const j = (random() * (i + 1)) | 0;
  [hits[i], hits[j]] = [hits[j], hits[i]];
}
lookups(`has, ${N} hits`, hits, N);
lookups(`has, ${N} misses`, randomKeys(N), 0);
