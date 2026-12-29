'use strict';
const test = require('node:test');
const assert = require('node:assert');
require('../../src/core/keys.js');
const { ui } = require('../../src/options/shared.js');

const ID = 'UC' + 'a'.repeat(22);
const pause = () => Promise.resolve();

test('pager: moves within bounds and reports its range', () => {
  const pager = ui.createPager(50);
  assert.deepStrictEqual([pager.from, pager.to, pager.hasNext], [0, 0, false]);
  pager.setTotal(120);
  pager.go('prev');
  assert.strictEqual(pager.page, 0);
  pager.go('last');
  assert.deepStrictEqual([pager.from, pager.to, pager.hasNext, pager.hasPrev], [101, 120, false, true]);
  pager.go('next');
  assert.strictEqual(pager.page, 2);
  assert.strictEqual(pager.request().offset, 100);
});

test('pager: an exact multiple has no empty last page', () => {
  const pager = ui.createPager(50);
  pager.setTotal(100);
  assert.strictEqual(pager.pageCount, 2);
});

test('pager: asks for a reload when the current page disappears', () => {
  const pager = ui.createPager(50);
  pager.setTotal(101);
  pager.go('last');
  assert.strictEqual(pager.setTotal(100), true);
  assert.strictEqual(pager.page, 1);
  assert.strictEqual(pager.setTotal(0), true);
  assert.strictEqual(pager.setTotal(0), false);
});

test('pager: a new query restarts paging and outdates earlier requests', () => {
  const pager = ui.createPager(50);
  pager.setTotal(500);
  pager.go('last');
  const old = pager.request();
  assert.strictEqual(pager.setQuery('h:a'), true);
  assert.strictEqual(pager.setQuery('h:a'), false);
  const current = pager.request();
  assert.strictEqual(current.offset, 0);
  assert.strictEqual(pager.isCurrent(old), false);
  assert.strictEqual(pager.isCurrent(current), true);
});

test('toQuery: maps what people type to the canonical form', () => {
  assert.strictEqual(ui.toQuery('  '), '');
  assert.strictEqual(ui.toQuery('@FooB'), 'h:foob');
  assert.strictEqual(ui.toQuery('@'), 'h:');
  assert.strictEqual(ui.toQuery('foo'), 'foo');
  assert.strictEqual(ui.toQuery(ID), 'id:' + ID);
  assert.strictEqual(ui.toQuery('https://www.youtube.com/@Foo/videos'), 'h:foo');
});

test('chunkLines: loses nothing and only cuts after line breaks', () => {
  for (const text of ['', 'a', 'a\nb\n', 'aaaa\r\nbbbb\r\n\r\ncc', 'x'.repeat(50) + '\ny']) {
    for (const size of [1, 3, 7, 100]) {
      const pieces = [...ui.chunkLines(text, size)].map((piece) => piece.text);
      assert.strictEqual(pieces.join(''), text);
      for (const piece of pieces.slice(0, -1)) assert.ok(piece.endsWith('\n'));
    }
  }
});

test('parseInSlices: equals parsing in one go, de-duplicating across slices', async () => {
  const lines = ['# comment', ''];
  for (let i = 0; i < 3000; i++) lines.push('@channel' + (i % 2000), i % 10 ? '' : 'not a channel');
  const text = lines.join('\r\n');
  const whole = globalThis.SS.keys.parseList(text);
  const progress = [];
  const sliced = await ui.parseInSlices(text, { chunk: 500, pause, onProgress: (p) => progress.push(p) });
  assert.deepStrictEqual(sliced, whole);
  assert.ok(progress.length > 10 && progress.every((p) => p > 0 && p < 1));
});

test('parseInSlices: stops when outdated', async () => {
  let calls = 0;
  const result = await ui.parseInSlices('@a\n'.repeat(1000), { chunk: 10, pause, isStale: () => ++calls > 3 });
  assert.strictEqual(result, null);
  assert.strictEqual(calls, 4);
});

test('parseInSlices: reads quoted CSV cells only in CSV mode', async () => {
  const text = `"${ID}","Some, name"\n"@foo","x"\n`;
  assert.deepStrictEqual(await ui.parseInSlices(text, { csv: true }), { keys: ['id:' + ID, 'h:foo'], invalid: 0 });
  assert.strictEqual((await ui.parseInSlices(text)).invalid, 2);
});

test('batchEntries: keeps order and size limit', () => {
  const entries = Array.from({ length: 10 }, (_, i) => 'key' + i);
  assert.deepStrictEqual([...ui.batchEntries(entries)], [entries]);
  const batches = [...ui.batchEntries(entries, 21)];
  assert.deepStrictEqual(batches.map((b) => b.length), [3, 3, 3, 1]);
  assert.deepStrictEqual(batches.flat(), entries);
  assert.deepStrictEqual([...ui.batchEntries(['long-entry'], 1)], [['long-entry']]);
  assert.deepStrictEqual([...ui.batchEntries([])], []);
});

test('parseListUrl: https only, exposes the origin', () => {
  assert.deepStrictEqual(ui.parseListUrl(' https://example.com/a.txt '), {
    url: 'https://example.com/a.txt', origin: 'https://example.com',
  });
  for (const bad of ['', 'example.com/a', 'http://example.com/a', 'javascript:1']) {
    assert.ok(ui.parseListUrl(bad).error, bad);
  }
});

test('channelFromTab: only channel pages reveal a channel', () => {
  const kind = (url) => ui.channelFromTab(url);
  assert.deepStrictEqual(kind('https://www.youtube.com/@Foo/videos?x=1'), { kind: 'channel', key: 'h:foo' });
  assert.deepStrictEqual(kind(`https://m.youtube.com/channel/${ID}`), { kind: 'channel', key: 'id:' + ID });
  assert.strictEqual(kind('https://www.youtube.com/watch?v=abc&ab_channel=Foo').kind, 'video');
  assert.strictEqual(kind('https://www.youtube.com/shorts/abc').kind, 'video');
  assert.strictEqual(kind('https://www.youtube.com/').kind, 'youtube');
  assert.strictEqual(kind('https://example.com/@foo').kind, 'other');
  assert.strictEqual(kind('https://notyoutube.com/@foo').kind, 'other');
  assert.strictEqual(kind('').kind, 'other');
});

test('describeKey: readable label and channel address', () => {
  assert.deepStrictEqual(ui.describeKey('h:한글'), {
    label: '@한글', href: 'https://www.youtube.com/@' + encodeURIComponent('한글'),
  });
  assert.strictEqual(ui.describeKey('id:' + ID).href, 'https://www.youtube.com/channel/' + ID);
  assert.strictEqual(ui.describeKey('c:foo').label, '/c/foo');
});

test('translateError: known messages in Korean, others untouched', () => {
  assert.strictEqual(ui.translateError('Server answered HTTP 404'), '서버가 오류로 응답했습니다. (HTTP 404)');
  assert.strictEqual(ui.translateError('something else'), 'something else');
  assert.ok(ui.translateError(undefined));
});

test('send: turns every failure into { ok: false, error }', async (t) => {
  t.after(() => { delete globalThis.chrome; });
  const reply = (fn) => { globalThis.chrome = { runtime: { sendMessage: fn } }; };
  reply(async (message) => ({ ok: true, message }));
  assert.deepStrictEqual((await ui.send('a', { b: 1 })).message, { type: 'a', b: 1 });
  reply(async () => undefined);
  assert.strictEqual((await ui.send('a')).ok, false);
  reply(() => { throw new Error('gone'); });
  assert.match((await ui.send('a')).error, /gone/);
  reply(async () => ({ ok: false, error: 'Unknown subscription' }));
  assert.strictEqual((await ui.send('a')).error, '이미 삭제된 구독입니다.');
});

test('orderSubs: built-in list first, the rest in their own order', () => {
  const subs = [{ id: 'a' }, { id: 'b', builtin: false }, { id: 'default', builtin: true }, { id: 'c' }];
  assert.deepStrictEqual(ui.orderSubs(subs).map((sub) => sub.id), ['default', 'a', 'b', 'c']);
  assert.strictEqual(subs[0].id, 'a');
  assert.deepStrictEqual(ui.orderSubs([]), []);
});

test('describeSub: an empty list differs from one that was never downloaded', () => {
  const now = Date.now();
  assert.match(ui.describeSub({ count: 1234, lastUpdated: now }), /^채널 1,234개, .+ 업데이트$/);
  assert.match(ui.describeSub({ count: 0, lastUpdated: now }), /^아직 등록된 채널 없음, .+ 업데이트$/);
  assert.strictEqual(ui.describeSub({ count: 0, lastUpdated: 0 }), '아직 받지 않음');
  assert.strictEqual(ui.describeSub({ count: 0, lastUpdated: null }), '아직 받지 않음');
});

test('toReportLines: copies channel IDs, lists everything else as skipped', () => {
  const other = 'UC' + 'B-_'.repeat(7) + 'z';
  const report = ui.toReportLines(['id:' + ID, 'h:foo', 'id:' + other, 'c:bar', 'u:baz']);
  assert.deepStrictEqual(report, { text: `${ID}\n${other}\n`, copied: 2, skipped: ['@foo', '/c/bar', '/user/baz'] });
  assert.deepStrictEqual(globalThis.SS.keys.parseList(report.text), { keys: ['id:' + ID, 'id:' + other], invalid: 0 });
  assert.deepStrictEqual(ui.toReportLines(['h:foo']), { text: '', copied: 0, skipped: ['@foo'] });
});

test('summarizeReport: names skipped entries, shortening long lists', () => {
  assert.doesNotMatch(ui.summarizeReport({ copied: 2, skipped: [] }), /제외/);
  assert.doesNotMatch(ui.summarizeReport({ copied: 0, skipped: ['@a'] }), /복사했습니다/);
  const long = ui.summarizeReport({ copied: 1, skipped: ['@a', '@b', '@c', '@d', '@e', '@f', '@g'] });
  assert.match(long, /@a, @b, @c, @d, @e 외 2개$/);
});

test('translateError: refused removal of the built-in list, however it is worded', () => {
  for (const text of ['The built-in list cannot be removed', 'Cannot remove builtin subscription', 'The default subscription cannot be removed']) {
    assert.match(ui.translateError(text), /^기본 목록은 삭제할 수 없습니다/);
  }
});
