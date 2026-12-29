'use strict';
// Runs the real content scripts, bridge included, on a small imitation of YouTube's DOM.
const { describe, test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '../..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const files = manifest.content_scripts.flatMap((entry) => entry.js);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const id = (n) => 'UC' + String(n).padStart(22, '0');

function start({ keys = [], path: urlPath = '/', settings, lookups = {} } = {}) {
  const dom = new JSDOM('<!doctype html><body><ytd-browse page-subtype="home">' +
    '<ytd-rich-grid-renderer><div id="contents"></div></ytd-rich-grid-renderer></ytd-browse>',
  { url: 'https://www.youtube.com' + urlPath, runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const listeners = [];
  const env = { window, document: window.document, sent: [], fetched: [], errors: [], invalid: false };
  window.addEventListener('error', (event) => env.errors.push(event.error));
  const index = (list) => {
    const data = window.SS.index.encode(window.SS.index.build(list));
    return { version: 1, count: list.length, data };
  };
  window.chrome = {
    storage: {
      local: { get: async () => ({ 'ss.settings': settings, 'ss.index': index(keys) }) },
      onChanged: { addListener: (fn) => listeners.push(fn) },
    },
    runtime: { sendMessage: (message) => {
      if (env.invalid) throw new Error('Extension context invalidated.');
      env.sent.push(message);
      return Promise.resolve({ ok: true });
    } },
  };
  window.AbortSignal = AbortSignal;
  window.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(target) { setTimeout(() => this.callback([{ target, isIntersecting: false }]), 0); }
    unobserve() {}
  };
  window.fetch = async (url, init) => {
    const { videoId } = JSON.parse(init.body);
    env.fetched.push(videoId);
    return { ok: true, status: 200, json: async () => ({ videoDetails: { channelId: lookups[videoId] } }) };
  };
  for (const file of files) window.eval(fs.readFileSync(path.join(root, file), 'utf8'));
  env.contents = window.document.querySelector('#contents');
  env.change = (changes) => {
    const event = {};
    for (const key in changes) {
      event[key] = { newValue: key === 'ss.index' ? index(changes[key]) : changes[key] };
    }
    for (const fn of listeners) fn(event, 'local');
  };
  return env;
}

// Binds an element to a video the way YouTube does: data on the element, link in the DOM.
function bind(el, videoId, channel) {
  const byline = { runs: [{ navigationEndpoint: { browseEndpoint: { browseId: channel } } }] };
  el.data = channel ? { videoId, shortBylineText: byline }
    : { onTap: { innertubeCommand: { reelWatchEndpoint: { videoId } } } };
  let link = el.querySelector('a');
  if (!link) el.append(link = el.ownerDocument.createElement('a'));
  link.setAttribute('href', (channel ? '/watch?v=' : '/shorts/') + videoId);
}

function add(env, videoId, channel) {
  const el = env.document.createElement('ytd-rich-item-renderer');
  bind(el, videoId, channel);
  const next = env.contents.querySelector('ytd-continuation-item-renderer');
  env.contents.insertBefore(el, next);
  return el;
}

const video = (n) => 'video' + String(n).padStart(6, '0');
const hidden = (el) => el.hasAttribute('data-ss-hidden');

describe('content script on a page', { concurrency: true }, () => {
  test('hides blocked items only, reports them, and follows recycled elements', async () => {
    const env = start({ keys: ['id:' + id(1)] });
    await sleep(50);
    const a = add(env, video(1), id(1));
    const b = add(env, video(2), id(2));
    await sleep(80);
    assert.deepStrictEqual([hidden(a), hidden(b)], [true, false]);
    assert.deepStrictEqual(b.getAttributeNames(), []);
    bind(a, video(3), id(2));
    bind(b, video(4), id(1));
    await sleep(80);
    assert.deepStrictEqual([hidden(a), hidden(b)], [false, true]);
    await sleep(2100);
    assert.deepStrictEqual(env.sent.map((m) => ({ ...m })), [{ type: 'stats:add', n: 2 }]);
    assert.deepStrictEqual(env.errors, []);
  });

  test('an item without a channel stays visible until the lookup answers', async () => {
    const env = start({ keys: ['id:' + id(1)], lookups: { [video(1)]: id(1), [video(2)]: id(2) } });
    await sleep(50);
    const a = add(env, video(1));
    const b = add(env, video(2));
    assert.ok(!hidden(a));
    await sleep(120);
    assert.deepStrictEqual([hidden(a), hidden(b)], [true, false]);
    assert.deepStrictEqual(env.fetched, [video(1), video(2)]);
  });

  test('reacts to list, allow list and settings without a reload', async () => {
    const env = start({ keys: [] });
    await sleep(50);
    const a = add(env, video(1), id(1));
    await sleep(50);
    assert.ok(!hidden(a));
    assert.strictEqual(env.fetched.length, 0);
    env.change({ 'ss.index': ['id:' + id(1)] });
    await sleep(80);
    assert.ok(hidden(a));
    env.change({ 'ss.allow': ['id:' + id(1)] });
    await sleep(80);
    assert.ok(!hidden(a));
    env.change({ 'ss.allow': [] });
    await sleep(80);
    assert.ok(hidden(a));
    env.change({ 'ss.settings': { enabled: false, refill: true } });
    await sleep(80);
    assert.strictEqual(env.document.querySelectorAll('[data-ss-hidden], [data-ss-grid]').length, 0);
  });

  test('a channel page shows its own videos', async () => {
    const env = start({ keys: ['id:' + id(1)] });
    env.document.querySelector('ytd-browse').setAttribute('page-subtype', 'channels');
    await sleep(50);
    const a = add(env, video(1), id(1));
    await sleep(80);
    assert.ok(!hidden(a));
  });

  test('refill: one pull per missing page; none when refill is off', async () => {
    for (const refill of [true, false]) {
      const env = start({ keys: ['id:' + id(1)], settings: { enabled: true, refill } });
      let background = true;
      Object.defineProperty(env.document, 'hidden', { get: () => background });
      env.contents.append(env.document.createElement('ytd-continuation-item-renderer'));
      let pulls = 0;
      const next = env.contents.lastElementChild;
      new env.window.MutationObserver(() => {
        if (!next.hasAttribute('data-ss-pull')) return;
        pulls++;
        // YouTube stamps the page in portions.
        for (let i = 0; i < 6; i++) setTimeout(() => add(env, video(100 + i), id(2)), 250 + 60 * i);
      }).observe(next, { attributes: true });
      for (let i = 0; i < 6; i++) add(env, video(i), id(i < 2 ? 1 : 2));
      await sleep(900);
      assert.strictEqual(pulls, 0, 'not in a background tab');
      background = false;
      env.document.dispatchEvent(new env.window.Event('visibilitychange'));
      await sleep(2600);
      assert.strictEqual(pulls, refill ? 1 : 0);
      assert.ok(!next.hasAttribute('data-ss-pull'));
    }
  });

  test('survives an invalidated extension context', async () => {
    const env = start({ keys: ['id:' + id(1)] });
    await sleep(50);
    env.invalid = true;
    const a = add(env, video(1), id(1));
    await sleep(2200);
    assert.ok(hidden(a));
    assert.deepStrictEqual(env.errors, []);
  });
});
