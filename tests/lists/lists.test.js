'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validate, defaultFiles } = require('../../scripts/validate-list.js');
const { format } = require('../../scripts/format-list.js');
const SS = require('../../src/core/keys.js');

// Obviously synthetic IDs: UC + one repeated character.
const id = (char) => 'UC' + char.repeat(22);
const A = id('A');
const B = id('B');
const LOWER = id('a');

const check = (text) => validate(Buffer.from(text));
const tidy = (text) => format(Buffer.from(text));

/** Asserts exactly one problem, on this line, matching this message. */
function rejects(input, line, pattern) {
  const { problems } = validate(Buffer.from(input));
  assert.strictEqual(problems.length, 1, JSON.stringify(problems));
  assert.strictEqual(problems[0].line, line);
  assert.match(problems[0].message, pattern);
}

function run(script, args, env = {}) {
  const { GITHUB_ACTIONS, ...rest } = process.env;
  return spawnSync(process.execPath, [path.join(__dirname, '../../scripts', script), ...args], {
    encoding: 'utf8',
    env: { ...rest, ...env },
  });
}

function tempFile(t, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-lists-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'list.txt');
  fs.writeFileSync(file, content);
  return file;
}

test('the committed lists are valid and already formatted', () => {
  const files = defaultFiles();
  assert.ok(files.some((file) => path.basename(file) === 'ai-slop.txt'));
  for (const file of files) {
    const buffer = fs.readFileSync(file);
    assert.deepStrictEqual(validate(buffer).problems, [], file);
    assert.strictEqual(format(buffer).text, buffer.toString(), file);
  }
});

test('accepts sorted channel IDs with labels, comments and blank lines', () => {
  const text = `# header\n! also a comment\n\n${A} @a # note\n# about b\n${B} 채널 이름\n${LOWER} @c\n`;
  assert.deepStrictEqual(check(text), { entries: 3, problems: [] });
  assert.strictEqual(SS.keys.parseList(text).keys.length, 3);
});

test('rejects tokens that are not a channel', () => {
  rejects(`# h\nnonsense label\n`, 2, /인식할 수 없습니다: nonsense/);
  rejects(`${A.slice(0, -1)} @short\n`, 1, /인식할 수 없습니다/);
});

test('rejects every reference that is not a channel ID', () => {
  for (const token of ['@handle', 'h:handle', '/c/name', 'https://www.youtube.com/user/name']) {
    rejects(`${token} label\n`, 1, /채널 ID\(UC/);
  }
});

test('rejects a channel address around the ID', () => {
  rejects(`https://www.youtube.com/channel/${A} @a\n`, 1, /채널 ID만/);
});

test('rejects duplicates, adjacent or not, naming the first line', () => {
  rejects(`${A} @a\n${A} @again\n`, 2, /1번째 줄과 중복/);
  rejects(`${A} @a\n${B} @b\n${A} @again\n`, 3, /1번째 줄과 중복/);
});

test('rejects entries out of order', () => {
  rejects(`${B} @b\n${A} @a\n`, 2, /정렬 순서/);
  rejects(`${LOWER} @c\n${B} @b\n`, 2, /정렬 순서/); // upper case sorts first
});

test('rejects a missing label, also when only a note follows', () => {
  rejects(`${A}\n`, 1, /@핸들이나 채널 이름/);
  rejects(`${A} # note\n`, 1, /@핸들이나 채널 이름/);
});

test('rejects overlong lines, comments included', () => {
  rejects(`${A} ${'x'.repeat(200)}\n`, 1, /너무 깁니다/);
  rejects(`# ${'x'.repeat(200)}\n`, 1, /너무 깁니다/);
});

test('rejects wrong encodings', () => {
  rejects(Buffer.concat([Buffer.from(`${A} @a\n${B} `), Buffer.from([0xc7, 0xd1, 0x0a])]), 2, /UTF-8/);
  rejects(`\ufeff${A} @a\n`, 1, /BOM/);
});

test('rejects carriage returns and a missing final newline', () => {
  rejects(`${A} @a\r\n${B} @b\r\n`, 1, /CRLF/);
  rejects(`${A} @a\r${B} hidden\n`, 1, /CRLF/);
  rejects(`${A} @a\n${B} @b`, 2, /파일 끝/);
});

test('format fixes everything fixable, and the result validates', () => {
  const messy = `\ufeff# header\r\n#\r\n\r\n\r\n  ${LOWER} @c # note\r\n`
    + `# about b\r\nhttps://www.youtube.com/channel/${B},@b\r\n\r\n${A} 가 나\r\n${LOWER} @again`;
  const { text, removed } = tidy(messy);
  assert.strictEqual(text, `# header\n#\n\n${A} 가 나\n# about b\n${B} @b\n${LOWER} @c # note\n`);
  assert.deepStrictEqual(removed, [{ line: 10, text: `${LOWER} @again` }]);
  assert.deepStrictEqual(check(text), { entries: 3, problems: [] });
  assert.strictEqual(tidy(text).text, text);
});

test('format keeps the label of a duplicate when the first had none', () => {
  assert.strictEqual(tidy(`${A}\n${A} @a\n`).text, `${A} @a\n`);
});

test('format refuses a file with entries it cannot convert, leaving it alone', (t) => {
  const content = `${B} @b\n@handle label\n`;
  assert.strictEqual(tidy(content).text, null);
  const file = tempFile(t, content);
  const result = run('format-list.js', [file]);
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /list\.txt:2: /);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), content);
});

test('command line: a bad file fails until it is formatted', (t) => {
  const file = tempFile(t, `${B} @b\r\n${A} @a`);
  const bad = run('validate-list.js', [file]);
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /list\.txt:1: .*CRLF/);
  assert.match(bad.stderr, /list\.txt:2: .*정렬/);
  assert.doesNotMatch(bad.stdout, /::error/);

  assert.strictEqual(run('format-list.js', [file]).status, 0);
  const good = run('validate-list.js', [file]);
  assert.strictEqual(good.status, 0, good.stderr);
  assert.match(good.stdout, /^정상: 파일 1개, 채널 2개\n$/);
});

test('command line: emits escaped annotations on GitHub Actions', (t) => {
  const file = tempFile(t, 'bad%0Atoken label\n');
  const { status, stdout } = run('validate-list.js', [file], { GITHUB_ACTIONS: 'true' });
  assert.strictEqual(status, 1);
  assert.match(stdout, /^::error file=[^\n]*list\.txt,line=1::[^\n]*bad%250Atoken\n$/);
});

test('command line: a missing file is a failure', () => {
  const result = run('validate-list.js', ['lists/no-such-file.txt']);
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /no-such-file\.txt:1: /);
});
