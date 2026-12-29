'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
require('../../src/core/hash.js');
const SS = require('../../src/core/index.js');

const { build, has, encode, decode } = SS.index;
const keysOf = (n, prefix = 'h:k') => Array.from({ length: n }, (_, i) => prefix + i);

test('every core file loads on its own in Node', () => {
  for (const file of ['keys', 'hash', 'index']) {
    const full = path.join(__dirname, '../../src/core', file + '.js');
    execFileSync(process.execPath, ['-e', 'require(process.argv[1])', full]);
  }
});

test('hash53 matches the published cyrb53 vectors and stays in range', () => {
  assert.strictEqual(SS.hash.hash53('a'), 7929297801672961);
  assert.strictEqual(SS.hash.hash53('b'), 8684336938537663);
  assert.strictEqual(SS.hash.hash53('revenge'), 4051478007546757);
  for (const key of keysOf(1000)) assert.ok(Number.isSafeInteger(SS.hash.hash53(key)));
});

test('build sorts and de-duplicates any iterable', () => {
  const index = build(new Set(keysOf(500)));
  assert.ok(index instanceof Float64Array);
  assert.strictEqual(index.length, 500);
  for (let i = 1; i < index.length; i++) assert.ok(index[i - 1] < index[i]);
  assert.deepStrictEqual(build([...keysOf(500), ...keysOf(500)]), index);
  assert.strictEqual(build([]).length, 0);
});

test('has finds all members and nothing else', () => {
  for (const n of [0, 1, 2, 3, 1000]) {
    const index = build(keysOf(n));
    for (const key of keysOf(n)) assert.ok(has(index, key));
    for (const key of keysOf(1000, 'c:miss')) assert.ok(!has(index, key));
  }
});

test('encode/decode round-trips across chunk boundaries', () => {
  // 3072 entries fill exactly one encoding chunk.
  for (const n of [0, 1, 2, 3, 3071, 3072, 3073, 200000]) {
    const index = build(keysOf(n));
    const text = encode(index);
    assert.strictEqual(text, Buffer.from(index.buffer).toString('base64'));
    assert.deepStrictEqual(decode(text), index);
  }
  const index = build(keysOf(10));
  assert.deepStrictEqual(decode(encode(index.subarray(3, 7))), index.slice(3, 7));
});

test('Matcher blocks on any key unless any key is allowed', () => {
  const matcher = new SS.Matcher(build(['h:slop', 'id:x']), ['h:friend', 'id:x']);
  assert.strictEqual(matcher.has('h:slop'), true);
  assert.strictEqual(matcher.has('id:x'), false);
  assert.strictEqual(matcher.has('h:other'), false);
  assert.strictEqual(matcher.hasAny(['h:other', 'h:slop']), true);
  assert.strictEqual(matcher.hasAny(['h:slop', 'h:friend']), false);
  assert.strictEqual(matcher.hasAny(['h:other']), false);
  assert.strictEqual(matcher.hasAny([]), false);
  assert.strictEqual(new SS.Matcher(build(['h:slop'])).hasAny(['h:slop']), true);
  assert.strictEqual(new SS.Matcher(build([])).hasAny(['h:slop']), false);
});
