'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { setTimeout: sleep } = require('node:timers/promises');
const { createBrowser, startWorker } = require('./harness.js');
require('../../src/core/keys.js');
require('../../src/core/hash.js');
const SS = require('../../src/core/index.js');

const LIST = 'https://lists.example/slop.txt';
const LIST2 = 'https://lists.example/more.txt';

const BUILTIN = 'https://raw.githubusercontent.com/mooowu/slop-shield/main/lists/ai-slop.txt';

const builtin = (browser) => browser.data['ss.subs']?.find((s) => s.id === 'default');
/** The subscriptions the user added. */
const own = (subs) => subs.filter((s) => !s.builtin);

async function until(condition) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await sleep(2);
  }
  assert.fail('condition not met in time');
}

/** Installs and waits for the first built-in download, an empty list by default. */
async function installed(browser = createBrowser()) {
  browser.lists[BUILTIN] ??= '# nothing yet';
  const worker = startWorker(browser);
  await worker.events.installed({ reason: 'install' });
  await until(() => builtin(browser)?.lastUpdated || builtin(browser)?.error);
  return { browser, worker };
}

function assertIndexed(browser, keys) {
  const { data, count } = browser.data['ss.index'];
  const index = SS.index.decode(data);
  assert.deepStrictEqual(index, SS.index.build(keys));
  assert.strictEqual(count, index.length);
}
const version = (browser) => browser.data['ss.index'].version;

test('install writes defaults and never overwrites existing data', async () => {
  const { browser, worker } = await installed();
  const { lastUpdated } = builtin(browser);
  assert.ok(Math.abs(lastUpdated - Date.now()) < 5000);
  assert.deepStrictEqual({ ...browser.data }, {
    'ss.settings': { enabled: true, refill: true },
    'ss.user': [],
    'ss.allow': [],
    'ss.subs': [{
      id: 'default', url: BUILTIN, name: 'Slop Shield 커뮤니티 목록', enabled: true,
      lastUpdated, count: 0, error: null, builtin: true,
    }],
    'ss.stats': { blockedTotal: 0 },
    'ss.index': { version: 1, count: 0, data: '' },
    'ss.counts': { user: 0, allow: 0, index: 0 },
  });
  await worker.send({ type: 'user:add', entries: ['@a'] });
  await worker.events.installed({ reason: 'update' });
  assert.deepStrictEqual(browser.data['ss.user'], ['h:a']);
  assertIndexed(browser, ['h:a']);
  assert.strictEqual(version(browser), 3);
});

test('handlers work with empty storage, before onInstalled has run', async () => {
  const worker = startWorker(createBrowser());
  const state = await worker.send({ type: 'state:get' });
  assert.deepStrictEqual({ ...state, subs: own(state.subs) }, {
    ok: true,
    settings: { enabled: true, refill: true },
    counts: { user: 0, allow: 0, index: 0 },
    subs: [],
    stats: { blockedTotal: 0 },
  });
  assert.strictEqual((await worker.send({ type: 'user:add', entries: ['@a'] })).total, 1);
});

test('adding keys while the index is missing still indexes everything', async () => {
  const browser = createBrowser();
  const worker = startWorker(browser);
  browser.lists[LIST] = '@slop';
  await worker.send({ type: 'subs:add', url: LIST });
  assertIndexed(browser, ['h:slop']);
  delete browser.data['ss.index'];
  await worker.send({ type: 'user:add', entries: ['@mine'] });
  assertIndexed(browser, ['h:slop', 'h:mine']);
});

test('ss.counts follows every mutation', async () => {
  const { browser, worker } = await installed();
  browser.lists[LIST] = '@slop\n@shared';
  const step = async (message, user, allow, index) => {
    const response = await worker.send(message);
    assert.ok(response.ok, response.error);
    const expected = { user, allow, index };
    assert.deepStrictEqual(browser.data['ss.counts'], expected, message.type);
    assert.deepStrictEqual((await worker.send({ type: 'state:get' })).counts, expected);
    assert.strictEqual(browser.data['ss.user'].length, user);
    assert.strictEqual(browser.data['ss.allow'].length, allow);
    assert.strictEqual(browser.data['ss.index'].count, index);
    return response;
  };
  await step({ type: 'user:add', entries: ['@a', '@shared'] }, 2, 0, 2);
  await step({ type: 'allow:add', entries: ['@x', '@y'] }, 2, 2, 2);
  await step({ type: 'allow:remove', keys: ['h:x'] }, 2, 1, 2);
  const { sub } = await step({ type: 'subs:add', url: LIST }, 2, 1, 3);
  await step({ type: 'subs:toggle', id: sub.id, enabled: false }, 2, 1, 2);
  await step({ type: 'subs:toggle', id: sub.id, enabled: true }, 2, 1, 3);
  browser.lists[LIST] = '@slop\n@b\n@c';
  await step({ type: 'subs:refresh' }, 2, 1, 5);
  await step({ type: 'user:remove', keys: ['h:a'] }, 1, 1, 4);
  await step({ type: 'subs:remove', id: sub.id }, 1, 1, 1);
  await step({ type: 'user:clear' }, 0, 1, 0);
});

test('missing ss.counts is rebuilt from the real data', async () => {
  const { browser, worker } = await installed();
  await worker.send({ type: 'user:add', entries: ['@a', '@b'] });
  await worker.send({ type: 'allow:add', entries: ['@x'] });
  const drop = () => { delete browser.data['ss.counts']; };

  drop();
  await worker.events.installed({ reason: 'update' });
  assert.deepStrictEqual(browser.data['ss.counts'], { user: 2, allow: 1, index: 2 });
  drop();
  await worker.events.installed({ reason: 'chrome_update' });
  assert.deepStrictEqual(browser.data['ss.counts'], { user: 2, allow: 1, index: 2 });

  drop();
  const cold = startWorker(browser);
  assert.deepStrictEqual((await cold.send({ type: 'state:get' })).counts, { user: 2, allow: 1, index: 2 });
  assert.deepStrictEqual(browser.data['ss.counts'], { user: 2, allow: 1, index: 2 });

  drop();
  await cold.send({ type: 'allow:add', entries: ['@y'] });
  assert.deepStrictEqual(browser.data['ss.counts'], { user: 2, allow: 2, index: 2 });

  drop();
  const [, state] = await Promise.all([
    cold.send({ type: 'user:add', entries: ['@c'] }),
    cold.send({ type: 'state:get' }),
  ]);
  assert.deepStrictEqual(state.counts, { user: 3, allow: 2, index: 3 });
  assert.deepStrictEqual(browser.data['ss.counts'], { user: 3, allow: 2, index: 3 });
});

test('state:get does not load the big values', async () => {
  const { browser, worker } = await installed();
  await worker.send({ type: 'user:add', entries: ['@a'] });
  const requested = [];
  const { get } = worker.chrome.storage.local;
  worker.chrome.storage.local.get = (keys) => {
    requested.push(...[].concat(keys));
    return get(keys);
  };
  await worker.send({ type: 'state:get' });
  assert.deepStrictEqual(requested.sort(), ['ss.counts', 'ss.settings', 'ss.stats', 'ss.subs']);
});

test('unknown and malformed messages get an error response', async () => {
  const { worker } = await installed();
  for (const message of [
    { type: 'nope' }, { type: 'toString' }, {}, null,
    { type: 'user:add' }, { type: 'user:remove', keys: 'x' },
    { type: 'subs:remove', id: 'x' }, { type: 'subs:refresh', id: 'x' },
    { type: 'subs:toggle', id: 'x', enabled: true },
    { type: 'settings:set', patch: { enabled: 'yes' } },
    { type: 'stats:add', n: -1 }, { type: 'stats:add', n: 'x' },
  ]) {
    const response = await worker.send(message);
    assert.strictEqual(response.ok, false, JSON.stringify(message));
    assert.ok(response.error);
  }
});

test('settings:set merges known fields', async () => {
  const { browser, worker } = await installed();
  const response = await worker.send({ type: 'settings:set', patch: { refill: false, junk: 1 } });
  assert.deepStrictEqual(response, { ok: true, settings: { enabled: true, refill: false } });
  assert.deepStrictEqual(browser.data['ss.settings'], { enabled: true, refill: false });
});

test('user list: add, list, query, export, remove, clear', async () => {
  const { browser, worker } = await installed();
  assert.deepStrictEqual(
    await worker.send({ type: 'user:add', entries: ['@One label', '/c/two', '@one', 'bad', '# note', 7] }),
    { ok: true, added: 2, invalid: 2, total: 2 }
  );
  assertIndexed(browser, ['h:one', 'c:two']);
  const before = version(browser);

  assert.strictEqual((await worker.send({ type: 'user:add', entries: ['@one'] })).added, 0);
  assert.strictEqual(version(browser), before, 'no change, no rebuild');

  await worker.send({ type: 'user:add', entries: ['@three\n@four'] });
  assert.ok(version(browser) > before);
  assertIndexed(browser, ['h:one', 'c:two', 'h:three', 'h:four']);

  assert.deepStrictEqual(await worker.send({ type: 'user:list', offset: 1, limit: 2 }),
    { ok: true, keys: ['c:two', 'h:three'], total: 4 });
  assert.deepStrictEqual(await worker.send({ type: 'user:list', offset: 0, limit: 1, query: 'T' }),
    { ok: true, keys: ['c:two'], total: 2 });
  for (const query of ['@Three', 'https://www.youtube.com/@three/videos']) {
    assert.deepStrictEqual((await worker.send({ type: 'user:list', query })).keys, ['h:three']);
  }
  assert.strictEqual((await worker.send({ type: 'user:export' })).text, 'h:one\nc:two\nh:three\nh:four');

  assert.deepStrictEqual(await worker.send({ type: 'user:remove', keys: ['h:one', 'h:absent'] }),
    { ok: true, removed: 1, total: 3 });
  assertIndexed(browser, ['c:two', 'h:three', 'h:four']);

  assert.deepStrictEqual(await worker.send({ type: 'user:clear' }), { ok: true, total: 0 });
  assertIndexed(browser, []);
});

test('allow list does not touch the index', async () => {
  const { browser, worker } = await installed();
  assert.deepStrictEqual(await worker.send({ type: 'allow:add', entries: ['@a', '@b', 'x'] }),
    { ok: true, added: 2, invalid: 1, total: 2 });
  assert.deepStrictEqual(await worker.send({ type: 'allow:remove', keys: ['h:a'] }),
    { ok: true, removed: 1, total: 1 });
  assert.deepStrictEqual(await worker.send({ type: 'allow:list' }), { ok: true, keys: ['h:b'] });
  assert.strictEqual(version(browser), 1);
});

test('concurrent mutations lose nothing and bump the version once each', async () => {
  const { browser, worker } = await installed();
  await Promise.all(Array.from({ length: 30 }, (_, i) =>
    worker.send({ type: 'user:add', entries: ['@user' + i] })));
  assert.strictEqual(browser.data['ss.user'].length, 30);
  assertIndexed(browser, browser.data['ss.user']);
  assert.strictEqual(version(browser), 31);
});

test('a failed write is reported and does not jam the queue', async () => {
  const { browser, worker } = await installed();
  browser.failSet = true;
  assert.deepStrictEqual(await worker.send({ type: 'user:add', entries: ['@a'] }),
    { ok: false, error: 'disk full' });
  browser.failSet = false;
  assert.strictEqual((await worker.send({ type: 'user:add', entries: ['@a'] })).added, 1);
});

test('state survives a cold start', async () => {
  const { browser, worker } = await installed();
  await worker.send({ type: 'user:add', entries: ['@a'] });
  const restarted = startWorker(browser);
  await restarted.send({ type: 'user:add', entries: ['@b'] });
  assertIndexed(browser, ['h:a', 'h:b']);
  assert.strictEqual(version(browser), 3);
});

test('one user:add call takes 150k entries', async (t) => {
  const { browser, worker } = await installed();
  const entries = Array.from({ length: 150_000 }, (_, i) => `https://www.youtube.com/@bulk${i}`);
  const start = performance.now();
  const response = await worker.send({ type: 'user:add', entries });
  const ms = performance.now() - start;
  t.diagnostic(`150k entries in ${ms.toFixed(0)} ms`);
  assert.deepStrictEqual(response, { ok: true, added: 150_000, invalid: 0, total: 150_000 });
  assert.strictEqual(browser.data['ss.index'].count, 150_000);
  assert.ok(ms < 10_000);
});

test('subscription life cycle keeps the index in step', async () => {
  const { browser, worker } = await installed();
  browser.lists[LIST] = '# list\n@slop\n@shared label\n';
  await worker.send({ type: 'user:add', entries: ['@mine', '@shared'] });

  const { ok, sub } = await worker.send({ type: 'subs:add', url: LIST + '#frag', name: ' My list ' });
  assert.ok(ok);
  assert.ok(Math.abs(sub.lastUpdated - Date.now()) < 5000);
  assert.deepStrictEqual({ ...sub, lastUpdated: 0 },
    { id: sub.id, url: LIST, name: 'My list', enabled: true, lastUpdated: 0, count: 2, error: null });
  assert.deepStrictEqual(browser.data['ss.sub.' + sub.id], ['h:slop', 'h:shared']);
  assertIndexed(browser, ['h:mine', 'h:shared', 'h:slop']);

  assert.match((await worker.send({ type: 'subs:add', url: LIST })).error, /Already/);

  // A key also present in an enabled subscription stays blocked.
  await worker.send({ type: 'user:remove', keys: ['h:shared'] });
  assertIndexed(browser, ['h:mine', 'h:shared', 'h:slop']);

  let before = version(browser);
  const toggled = await worker.send({ type: 'subs:toggle', id: sub.id, enabled: false });
  assert.strictEqual(own(toggled.subs)[0].enabled, false);
  assertIndexed(browser, ['h:mine']);
  assert.ok(version(browser) > before);
  await worker.send({ type: 'subs:toggle', id: sub.id, enabled: true });
  assertIndexed(browser, ['h:mine', 'h:shared', 'h:slop']);

  before = version(browser);
  await worker.send({ type: 'subs:refresh' });
  assert.strictEqual(version(browser), before, 'unchanged list, no rebuild');

  browser.lists[LIST] = '@new';
  const refreshed = await worker.send({ type: 'subs:refresh', id: sub.id });
  assert.strictEqual(own(refreshed.subs)[0].count, 1);
  assertIndexed(browser, ['h:mine', 'h:new']);

  const removed = await worker.send({ type: 'subs:remove', id: sub.id });
  assert.ok(removed.ok);
  assert.deepStrictEqual(own(removed.subs), []);
  assert.ok(!('ss.sub.' + sub.id in browser.data));
  assertIndexed(browser, ['h:mine']);
});

test('subs:add reports failures and stores nothing', async () => {
  const { browser, worker } = await installed();
  const fail = async (url) => {
    const response = await worker.send({ type: 'subs:add', url });
    assert.strictEqual(response.ok, false);
    return response.error;
  };
  assert.match(await fail('not a url'), /Invalid/);
  assert.match(await fail('http://lists.example/a'), /https/);
  assert.match(await fail(LIST), /404/);
  browser.lists[LIST] = '<html>\n<body>Sign in</body>';
  assert.match(await fail(LIST), /No channels/);
  browser.lists[LIST] = new TypeError('Failed to fetch');
  assert.match(await fail(LIST), /Failed to fetch/);
  browser.permitted = false;
  assert.match(await fail(LIST), /No permission to access https:\/\/lists\.example/);
  assert.deepStrictEqual(own(browser.data['ss.subs']), []);
  assert.strictEqual(version(browser), 1);
});

test('a failed refresh keeps keys and lastUpdated, records the error, spares other lists', async () => {
  const { browser, worker } = await installed();
  browser.lists[LIST] = '@slop';
  browser.lists[LIST2] = '@more';
  const { sub } = await worker.send({ type: 'subs:add', url: LIST });
  await worker.send({ type: 'subs:add', url: LIST2 });
  delete browser.lists[LIST];
  browser.lists[LIST2] = '@more\n@evenmore';

  const subs = own((await worker.send({ type: 'subs:refresh' })).subs);
  assert.match(subs[0].error, /404/);
  assert.strictEqual(subs[0].lastUpdated, sub.lastUpdated);
  assert.strictEqual(subs[0].count, 1);
  assert.strictEqual(subs[1].error, null);
  assertIndexed(browser, ['h:slop', 'h:more', 'h:evenmore']);

  browser.lists[LIST] = '@slop';
  assert.strictEqual(own((await worker.send({ type: 'subs:refresh', id: sub.id })).subs)[0].error, null);
});

test('a slow download neither blocks the queue nor resurrects a removed list', async () => {
  const { browser, worker } = await installed();
  browser.lists[LIST] = '@slop';
  const { sub } = await worker.send({ type: 'subs:add', url: LIST });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  browser.lists[LIST] = async () => {
    await gate;
    return new Response('@late');
  };
  const refresh = worker.send({ type: 'subs:refresh' });
  await worker.send({ type: 'user:add', entries: ['@mine'] });
  await worker.send({ type: 'subs:remove', id: sub.id });
  release();
  assert.deepStrictEqual(own((await refresh).subs), []);
  assertIndexed(browser, ['h:mine']);
  assert.ok(!('ss.sub.' + sub.id in browser.data));
});

test('downloads are bounded in time and size', async () => {
  const { browser, worker } = await installed();
  const service = worker.context.SS.createService({
    chrome: worker.chrome,
    fetch: worker.fetch,
    fetchLimits: { headersMs: 30, bodyMs: 30, maxBytes: 1000 },
  });
  const add = async (entry) => {
    browser.lists[LIST] = entry;
    return (await service.handle({ type: 'subs:add', url: LIST })).error;
  };
  const hang = (signal, reject) =>
    signal.addEventListener('abort', () => reject(new Error('aborted')));

  assert.match(await add(({ signal }) => new Promise((_, reject) => hang(signal, reject))), /Timed out/);
  assert.match(await add(({ signal }) => new Response(new ReadableStream({
    start(controller) { hang(signal, (error) => controller.error(error)); },
  }))), /Timed out/);
  assert.match(await add('@a\n'.repeat(1000)), /larger than/);
  assert.match(await add(() => new Response('@a', { headers: { 'content-length': '5000' } })), /larger than/);
});

test('alarm is created once and refreshes enabled lists only', async () => {
  const { browser, worker } = await installed();
  assert.strictEqual(browser.alarms.get('ss.refresh').periodInMinutes, 1440);
  startWorker(browser);
  await sleep(0);
  assert.strictEqual(browser.alarmCreates, 1);

  browser.lists[LIST] = '@slop';
  browser.lists[LIST2] = '@off';
  await worker.send({ type: 'subs:add', url: LIST });
  const { sub: off } = await worker.send({ type: 'subs:add', url: LIST2 });
  await worker.send({ type: 'subs:toggle', id: off.id, enabled: false });
  browser.lists[LIST] = '@fresh';
  browser.lists[LIST2] = '@offfresh';
  await worker.events.alarm({ name: 'other' });
  assertIndexed(browser, ['h:slop']);
  await worker.events.alarm({ name: 'ss.refresh' });
  assertIndexed(browser, ['h:fresh']);
  assert.deepStrictEqual(browser.data['ss.sub.' + off.id], ['h:off']);
});

test('browser start refreshes only stale lists', async () => {
  const { browser, worker } = await installed();
  browser.lists[LIST] = '@slop';
  await worker.send({ type: 'subs:add', url: LIST });
  browser.lists[LIST] = '@fresh';
  await worker.events.startup();
  assertIndexed(browser, ['h:slop']);
  own(browser.data['ss.subs'])[0].lastUpdated -= 25 * 3600_000;
  await worker.events.startup();
  assertIndexed(browser, ['h:fresh']);
});

test('install downloads the built-in list and indexes it', async () => {
  const browser = createBrowser();
  browser.lists[BUILTIN] = '# title\n@slop\n@other';
  await installed(browser);
  assert.strictEqual(builtin(browser).count, 2);
  assert.deepStrictEqual(browser.data['ss.sub.default'], ['h:slop', 'h:other']);
  assertIndexed(browser, ['h:slop', 'h:other']);
});

test('update and plain cold start add a missing built-in list and keep user lists', async () => {
  for (const reason of ['update', null]) {
    const { browser, worker } = await installed();
    browser.lists[LIST] = '@mine';
    await worker.send({ type: 'subs:add', url: LIST });
    browser.data['ss.subs'] = own(browser.data['ss.subs']);
    browser.lists[BUILTIN] = '@slop';

    const restarted = startWorker(browser);
    if (reason) await restarted.events.installed({ reason });
    await until(() => builtin(browser)?.lastUpdated);
    assert.strictEqual(own(browser.data['ss.subs']).length, 1);
    assert.strictEqual(browser.data['ss.subs'].length, 2);
    assertIndexed(browser, ['h:mine', 'h:slop']);
  }
});

test('the built-in list can be toggled and refreshed but not removed or added twice', async () => {
  const browser = createBrowser();
  browser.lists[BUILTIN] = '@slop';
  const { worker } = await installed(browser);
  assert.deepStrictEqual(await worker.send({ type: 'subs:remove', id: 'default' }),
    { ok: false, error: 'The built-in subscription cannot be removed' });
  assert.match((await worker.send({ type: 'subs:add', url: BUILTIN })).error, /Already/);
  assertIndexed(browser, ['h:slop']);

  await worker.send({ type: 'subs:toggle', id: 'default', enabled: false });
  assertIndexed(browser, []);
  await worker.send({ type: 'subs:toggle', id: 'default', enabled: true });
  browser.lists[BUILTIN] = '@fresh';
  assert.ok((await worker.send({ type: 'subs:refresh', id: 'default' })).ok);
  assertIndexed(browser, ['h:fresh']);
});

test('a disabled built-in list stays disabled and is not downloaded', async () => {
  const browser = createBrowser();
  browser.lists[BUILTIN] = '@slop';
  const { worker } = await installed(browser);
  await worker.send({ type: 'subs:toggle', id: 'default', enabled: false });
  // A never-downloaded entry is the one a cold start would fetch.
  builtin(browser).lastUpdated = null;
  let downloads = 0;
  browser.lists[BUILTIN] = () => {
    downloads++;
    return new Response('@slop');
  };
  const restarted = startWorker(browser);
  await restarted.events.installed({ reason: 'update' });
  await restarted.events.startup();
  await restarted.events.alarm({ name: 'ss.refresh' });
  await sleep(30);
  assert.strictEqual(builtin(browser).enabled, false);
  assert.strictEqual(downloads, 0);
  assertIndexed(browser, []);
});

test('an update that moves the built-in list keeps the on/off choice', async () => {
  const { browser, worker } = await installed();
  await worker.send({ type: 'subs:toggle', id: 'default', enabled: false });
  builtin(browser).url = 'https://old.example/list.txt';
  startWorker(browser);
  await until(() => builtin(browser).url === BUILTIN);
  assert.strictEqual(builtin(browser).enabled, false);
  assert.strictEqual(browser.data['ss.subs'].length, 1);
});

test('a failed first built-in download leaves a usable extension and retries on the alarm', async () => {
  const browser = createBrowser();
  browser.lists[BUILTIN] = new TypeError('Failed to fetch');
  const { worker } = await installed(browser);
  assert.match(builtin(browser).error, /Failed to fetch/);
  assert.strictEqual(builtin(browser).lastUpdated, null);
  assert.strictEqual((await worker.send({ type: 'user:add', entries: ['@mine'] })).added, 1);
  assertIndexed(browser, ['h:mine']);

  browser.lists[BUILTIN] = '@slop';
  const restarted = startWorker(browser);
  await sleep(30);
  assertIndexed(browser, ['h:mine']);
  await restarted.events.alarm({ name: 'ss.refresh' });
  assert.strictEqual(builtin(browser).error, null);
  assertIndexed(browser, ['h:mine', 'h:slop']);
});

test('install does not wait for a hanging built-in download', async () => {
  const browser = createBrowser();
  let release;
  browser.lists[BUILTIN] = () => new Promise((resolve) => { release = resolve; });
  const worker = startWorker(browser);
  await worker.events.installed({ reason: 'install' });
  assert.strictEqual((await worker.send({ type: 'user:add', entries: ['@mine'] })).added, 1);
  await until(() => release);

  // The worker is killed mid-download; the next start tries again.
  browser.lists[BUILTIN] = '@slop';
  startWorker(browser);
  await until(() => builtin(browser).lastUpdated);
  assertIndexed(browser, ['h:mine', 'h:slop']);
  release(new Response('@slop')); // or its timeout keeps the test process alive
});

test('an emptied list clears its keys, a junk page keeps them', async () => {
  const browser = createBrowser();
  browser.lists[BUILTIN] = '@slop';
  const { worker } = await installed(browser);

  browser.lists[BUILTIN] = '<!DOCTYPE html>\n<html></html>';
  await worker.send({ type: 'subs:refresh' });
  assert.strictEqual(builtin(browser).error, 'No channels found in the list');
  assert.strictEqual(builtin(browser).count, 1);
  assertIndexed(browser, ['h:slop']);

  browser.lists[BUILTIN] = '# only\n\n! comments\n';
  await worker.send({ type: 'subs:refresh' });
  assert.strictEqual(builtin(browser).error, null);
  assert.strictEqual(builtin(browser).count, 0);
  assert.deepStrictEqual(browser.data['ss.sub.default'], []);
  assertIndexed(browser, []);

  browser.lists[LIST] = '# empty user list';
  assert.strictEqual((await worker.send({ type: 'subs:add', url: LIST })).sub.count, 0);
});

test('the manifest grants access to the built-in list', () => {
  const { host_permissions: hosts } = require('../../manifest.json');
  assert.ok(hosts.includes(new URL(BUILTIN).origin + '/*'));
});

test('stats:add accumulates with a debounced write', async () => {
  const { browser, worker } = await installed();
  const writes = browser.setCalls;
  for (let i = 0; i < 20; i++) {
    assert.deepStrictEqual(await worker.send({ type: 'stats:add', n: 3 }), { ok: true });
  }
  assert.strictEqual(browser.setCalls, writes);
  assert.strictEqual((await worker.send({ type: 'state:get' })).stats.blockedTotal, 60);
  await sleep(1200);
  assert.strictEqual(browser.setCalls, writes + 1);
  assert.strictEqual(browser.data['ss.stats'].blockedTotal, 60);
  await worker.send({ type: 'stats:add', n: 1 });
  await sleep(1200);
  assert.strictEqual(browser.data['ss.stats'].blockedTotal, 61);
});
