'use strict';
const test = require('node:test');
const assert = require('node:assert');
require('../../src/core/keys.js');
require('../../src/content/logic.js');
const SS = require('../../src/content/resolver.js');

const ID = 'UC' + 'a'.repeat(22);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const player = { videoDetails: { channelId: ID }, microformat: { playerMicroformatRenderer: {
  externalChannelId: ID, ownerProfileUrl: 'http://www.youtube.com/@Some' } } };
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

function setup(respond) {
  const calls = [];
  const store = new Map();
  let time = 0;
  const resolver = SS.resolver.createResolver({
    fetch: async (url, init) => { calls.push([url, init]); return respond(url, init); },
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    clientVersion: () => '2.0',
    now: () => time,
  });
  return { resolver, calls, store, advance: (ms) => { time += ms; } };
}

test('answers with ID and handle, once per video, without credentials', async () => {
  const { resolver, calls, store } = setup(() => json(player));
  const got = [];
  resolver.lookup('v1', (keys) => got.push(keys));
  resolver.lookup('v1', (keys) => got.push(keys));
  await tick();
  resolver.lookup('v1', (keys) => got.push(keys));
  assert.deepStrictEqual(got, Array(3).fill(['id:' + ID, 'h:some']));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0][1].credentials, 'omit');
  resolver.save();
  assert.match(store.get('ss.channels'), /h:some/);
});

test('falls back to oembed; an unavailable video is remembered as unknown', async () => {
  const { resolver, calls } = setup((url) => (url.startsWith('/oembed')
    ? url.includes('gone') ? json({}, 404) : json({ author_url: 'https://www.youtube.com/@Some' })
    : json({})));
  const got = {};
  resolver.lookup('v1', (keys) => { got.v1 = keys; });
  resolver.lookup('gone', (keys) => { got.gone = keys; });
  await tick();
  assert.deepStrictEqual(got, { v1: ['h:some'], gone: [] });
  assert.strictEqual(calls.length, 4);
  assert.deepStrictEqual(resolver.get('gone'), []);
});

test('at most four requests at a time; pauses after repeated failures, then recovers', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let fail = true;
  const { resolver, calls, advance } = setup(async () => {
    await gate;
    if (fail) throw new TypeError('offline');
    return json(player);
  });
  for (let i = 0; i < 20; i++) resolver.lookup('v' + i, () => assert.fail('must not answer'));
  assert.strictEqual(calls.length, 4);
  release();
  await tick();
  await tick();
  const made = calls.length;
  assert.ok(made < 12, 'stopped early: ' + made);
  resolver.lookup('w', () => assert.fail('paused'));
  assert.strictEqual(calls.length, made);
  fail = false;
  advance(60001);
  let answered = false;
  resolver.lookup('w', () => { answered = true; });
  await tick();
  assert.ok(answered);
});
