'use strict';
const test = require('node:test');
const assert = require('node:assert');
const SS = require('../../src/core/keys.js');

const { normalize, parseList } = SS.keys;
const ID = 'UCabcdefghijklmnopqrst_-';

test('normalize accepts every channel reference form', () => {
  const cases = {
    [ID]: 'id:' + ID,
    [`  ${ID}\n`]: 'id:' + ID,
    [`id:${ID}`]: 'id:' + ID,
    [`https://www.youtube.com/channel/${ID}`]: 'id:' + ID,
    [`http://m.youtube.com/channel/${ID}/videos?view=0#x`]: 'id:' + ID,
    [`//www.youtube.com/channel/${ID}`]: 'id:' + ID,
    [`youtube.com/channel/${ID}?a=b`]: 'id:' + ID,
    [`/channel/${ID}`]: 'id:' + ID,
    '@Some.Handle-1_x': 'h:some.handle-1_x',
    '@handle/shorts': 'h:handle',
    '/@handle': 'h:handle',
    '/@Handle?si=abc': 'h:handle',
    'youtube.com/@handle/videos': 'h:handle',
    'HTTPS://WWW.YouTube.COM/@Handle#frag': 'h:handle',
    'https://www.youtube.com/%40Handle': 'h:handle',
    '/@%ED%95%9C%EA%B8%80': 'h:한글',
    ['@' + '한글'.normalize('NFD')]: 'h:한글',
    '@CAFE\u0301': 'h:caf\u00e9',
    'h:Handle': 'h:handle',
    '/c/SomeName': 'c:somename',
    'https://www.youtube.com/c/%ED%95%9C%EA%B8%80/about': 'c:한글',
    'c:Name': 'c:name',
    'm.youtube.com/user/OldUser': 'u:olduser',
    'u:OldUser': 'u:olduser',
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.strictEqual(normalize(input), expected, input);
  }
});

test('normalize is idempotent', () => {
  for (const raw of [ID, '@İstanbul', '@J\u030cx', '/c/Ünï', '/user/X']) {
    const key = normalize(raw);
    assert.ok(key, raw);
    assert.strictEqual(normalize(key), key);
  }
});

test('normalize rejects everything else', () => {
  const rejects = [
    '', '   ', 'handle', '@', '@a b', '/', 'h:', 'id:nope', 'x:y',
    ID.slice(0, -1), ID + 'x', ID.toLowerCase(),
    `/channel/${ID}x`, '/channel/', '/c/', '/user/', 'channel/' + ID,
    'https://www.youtube.com/', 'https://www.youtube.com', 'https://www.youtube.com/watch?v=abc',
    'https://www.youtube.com/shorts/abc', 'https://youtu.be/abc',
    'https://example.com/@handle', 'https://youtube.com.evil.com/@handle',
    'https://notyoutube.com/@handle', 'https://evil.com/youtube.com/@handle',
    '/@%E0%A4%A', '/@a%2Fb', '/@a%20b',
    null, undefined, 42, {},
  ];
  for (const input of rejects) assert.strictEqual(normalize(input), null, String(input));
});

test('parseList skips comments, drops labels, counts rejects and de-duplicates', () => {
  const text = [
    '\ufeff# title', '! adblock style comment', '', '   ',
    `${ID} Some label`, `https://www.youtube.com/channel/${ID}`,
    '@One,label, with commas', '  @two\tlabel  ', '@ONE', 'garbage', ',@three',
  ].join('\r\n');
  assert.deepStrictEqual(parseList(text), {
    keys: ['id:' + ID, 'h:one', 'h:two'],
    invalid: 2,
  });
  assert.deepStrictEqual(parseList(''), { keys: [], invalid: 0 });
});
