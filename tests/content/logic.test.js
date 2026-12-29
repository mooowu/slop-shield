'use strict';
const test = require('node:test');
const assert = require('node:assert');
require('../../src/core/keys.js');
require('../../src/core/hash.js');
require('../../src/core/index.js');
const SS = require('../../src/content/logic.js');
const { videoIdFromHref, isChannelPath, normalizeAll, decide, gridOrder, capLength, RefillTracker } = SS.logic;

const ID = 'UC' + 'a'.repeat(22);
const matcher = (keys, allow) => new SS.Matcher(SS.index.build(keys), allow);

test('videoIdFromHref', () => {
  assert.strictEqual(videoIdFromHref('/watch?v=ydEMNzksm2M&pp=x'), 'ydEMNzksm2M');
  assert.strictEqual(videoIdFromHref('/watch?list=RD&v=ydEMNzksm2M'), 'ydEMNzksm2M');
  assert.strictEqual(videoIdFromHref('https://www.youtube.com/shorts/EVnRAa7oVWk?x'), 'EVnRAa7oVWk');
  for (const href of ['/playlist?list=PL1', '/shorts/', '/watch?v=tooooooooolong', '', null]) {
    assert.strictEqual(videoIdFromHref(href), '');
  }
});

test('channel pages', () => {
  for (const p of ['/@a/videos', '/channel/' + ID, '/c/x', '/user/x']) assert.ok(isChannelPath(p));
  for (const p of ['/', '/watch', '/feed/subscriptions', '/shorts/x', '/clip/x']) assert.ok(!isChannelPath(p));
});

test('decide: blocks on any key, looks up only what is unknown', () => {
  const keys = normalizeAll([ID, '/@Handle/shorts', '/@handle', 'junk']);
  assert.deepStrictEqual(keys, ['id:' + ID, 'h:handle']);
  assert.strictEqual(decide(matcher(['h:handle']), keys, 'v', false), 'block');
  assert.strictEqual(decide(matcher(['id:' + ID]), keys, 'v', false), 'block');
  assert.strictEqual(decide(matcher(['h:handle'], ['id:' + ID]), keys, 'v', false), 'show');
  assert.strictEqual(decide(matcher(['h:other']), keys, 'v', false), 'show');
  assert.strictEqual(decide(matcher(['h:other']), [], 'v', false), 'lookup');
  assert.strictEqual(decide(matcher(['h:other']), ['h:handle'], 'v', false), 'lookup');
  assert.strictEqual(decide(matcher(['h:other']), ['h:handle'], 'v', true), 'show');
  assert.strictEqual(decide(matcher(['h:other']), [], '', false), 'show');
});

// Applies the rules like the browser would and returns the visual sequence of visible children.
function visual(kinds) {
  const rules = gridOrder(kinds);
  const orders = kinds.map((_, i) => {
    let order = 0;
    if (rules) {
      for (const r of rules.from) if (i >= r.index) order = r.order;
      for (const r of rules.at) if (i === r.index) order = r.order;
    }
    return order;
  });
  return kinds.map((kind, i) => [kind, i]).filter(([kind]) => kind !== 'h')
    .sort((a, b) => orders[a[1]] - orders[b[1]] || a[1] - b[1]).map(([kind]) => kind).join('');
}

test('gridOrder keeps rows in front of sections complete', () => {
  const run = (s) => visual([...s]);
  assert.strictEqual(gridOrder([...'iiisiiio']), null);
  assert.strictEqual(gridOrder([...'iiisihio']), null, 'nothing hidden before a section');
  assert.strictEqual(run('ihisiiiiiisiiiiio'), 'iiisiiiiiisiiiio');
  assert.strictEqual(run('ihhsihiiiisiiiiiiiiio'), 'iiisiiiiiisiiiiiio');
  assert.strictEqual(run('hhhsiiio'), 'iiiso');
  assert.strictEqual(run('hiisio'), 'iiiso', 'exactly enough items');
  assert.strictEqual(run('hhisio'), 'iiso', 'not enough items: the continuation stays last');
  assert.strictEqual(run('sihsiio'), 'siisio');
});

test('capLength keeps as many visible items as the shelf showed', () => {
  assert.strictEqual(capLength([true, false, false, true, false, false], 3), 5);
  assert.strictEqual(capLength([false, false, false], 2), 2);
  assert.strictEqual(capLength([true, false, true], 2), 3, 'not enough: keep everything');
});

test('RefillTracker pulls until the deficit is paid', () => {
  const t = new RefillTracker();
  assert.strictEqual(t.update({ key: 'a', total: 24, visible: 24, more: true }), 'idle');
  assert.strictEqual(t.update({ key: 'a', total: 24, visible: 20, more: true }), 'pull');
  t.started();
  assert.strictEqual(t.update({ key: 'a', total: 24, visible: 20, more: true }), 'idle', 'in flight');
  assert.strictEqual(t.update({ key: 'a', total: 26, visible: 22, more: true }), 'pull', 'still short');
  t.started();
  assert.strictEqual(t.update({ key: 'a', total: 50, visible: 44, more: true }), 'idle');
  assert.strictEqual(t.baseline, 24, 'pulled pages do not raise the target');
  assert.strictEqual(t.update({ key: 'a', total: 74, visible: 64, more: true }), 'idle');
  assert.strictEqual(t.baseline, 48, 'pages the user scrolled to do');
});

test('RefillTracker is bounded', () => {
  const t = new RefillTracker({ maxPulls: 3 });
  let total = 24;
  let pulls = 0;
  let visible = 1;
  let action = t.update({ key: 'a', total, visible, more: true });
  while (action === 'pull' && pulls < 50) {
    pulls++;
    t.started();
    action = t.update({ key: 'a', total: total += 24, visible: ++visible, more: true });
  }
  assert.strictEqual(pulls, 3);
  assert.strictEqual(action, 'idle');
});

test('RefillTracker holds when page after page is blocked, until the user scrolls', () => {
  const t = new RefillTracker();
  t.update({ key: 'a', total: 24, visible: 0, more: true });
  const actions = [48, 72, 96].map((total) => t.update({ key: 'a', total, visible: 0, more: true }));
  assert.strictEqual(actions[2], 'hold');
  t.release();
  assert.strictEqual(t.update({ key: 'a', total: 96, visible: 0, more: true }), 'pull');
});

test('RefillTracker: no continuation, failure, rebuilt list', () => {
  const t = new RefillTracker();
  assert.strictEqual(t.update({ key: 'a', total: 24, visible: 20, more: false }), 'idle');
  assert.strictEqual(t.update({ key: 'a', total: 24, visible: 20, more: true }), 'pull');
  t.started();
  t.failed();
  assert.strictEqual(t.update({ key: 'a', total: 24, visible: 20, more: true }), 'idle');
  assert.strictEqual(t.update({ key: 'b', total: 24, visible: 23, more: true }), 'pull', 'new feed');
});
