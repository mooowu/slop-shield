'use strict';
// Usage: node scripts/validate-list.js [files...]   (default: every lists/*.txt)
const fs = require('node:fs');
const path = require('node:path');
const SS = require('../src/core/keys.js');

const LISTS_DIR = path.join(__dirname, '../lists');
const MAX_LINE = 200;

function defaultFiles() {
  return fs.readdirSync(LISTS_DIR)
    .filter((name) => name.endsWith('.txt'))
    .sort()
    .map((name) => path.join(LISTS_DIR, name));
}

/** Splits a line the way SS.keys.parseList does; null for blank lines and comments. */
function parseEntry(rawLine) {
  const line = rawLine.trim();
  if (!line || line[0] === '#' || line[0] === '!') return null;
  const end = line.search(/[\s,]/);
  const token = end < 0 ? line : line.slice(0, end);
  const label = end < 0 ? '' : line.slice(end).replace(/^[\s,]+/, '');
  return { token, label, key: SS.keys.normalize(token) };
}

/** Why this entry cannot be listed, or null when it names a channel ID. */
function entryProblem({ token, key }) {
  if (!key) return `채널로 인식할 수 없습니다: ${token}`;
  if (!key.startsWith('id:')) return `핸들이나 이름 대신 채널 ID(UC로 시작하는 24자)를 쓰세요: ${token}`;
  return null;
}

/** 1-based number of the first line that is not UTF-8, or 0. */
function invalidUtf8Line(buffer) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let start = 0;
  for (let number = 1; start <= buffer.length; number++) {
    let end = buffer.indexOf(0x0a, start);
    if (end < 0) end = buffer.length;
    try {
      decoder.decode(buffer.subarray(start, end));
    } catch {
      return number;
    }
    start = end + 1;
  }
  return 0;
}

/** Checks one file's bytes; returns { entries, problems: [{ line, message }] }. */
function validate(buffer) {
  const badLine = invalidUtf8Line(buffer);
  if (badLine) {
    return { entries: 0, problems: [{ line: badLine, message: 'UTF-8이 아닌 글자가 있습니다' }] };
  }

  const problems = [];
  const report = (line, message) => problems.push({ line, message });
  let text = buffer.toString('utf8');
  if (text.startsWith('\ufeff')) {
    report(1, '파일 앞에 BOM이 있습니다. BOM 없는 UTF-8로 저장하세요');
    text = text.slice(1);
  }

  const lines = text.split('\n');
  const carriageReturn = lines.findIndex((line) => line.includes('\r'));
  if (carriageReturn >= 0) report(carriageReturn + 1, '줄바꿈이 CRLF입니다. LF로 저장하세요');
  if (lines.at(-1) !== '') report(lines.length, '파일 끝에 줄바꿈이 없습니다');

  const firstSeen = new Map();
  let previous = '';
  lines.forEach((line, i) => {
    const number = i + 1;
    if (line.length > MAX_LINE) report(number, `줄이 너무 깁니다 (${line.length}자, 최대 ${MAX_LINE}자)`);
    const entry = parseEntry(line);
    if (!entry) return;

    const problem = entryProblem(entry);
    if (problem) return report(number, problem);

    const id = entry.key.slice(3);
    if (entry.token !== id) report(number, `주소 없이 채널 ID만 쓰세요: ${id}`);
    if (!entry.label || entry.label[0] === '#') {
      report(number, `채널 ID 뒤에 @핸들이나 채널 이름을 쓰세요: ${id}`);
    }
    if (firstSeen.has(id)) {
      return report(number, `${firstSeen.get(id)}번째 줄과 중복입니다: ${id}`);
    }
    firstSeen.set(id, number);
    if (id < previous) {
      report(number, `정렬 순서가 아닙니다. npm run list:format을 실행하세요: ${id}`);
    }
    previous = id;
  });

  problems.sort((a, b) => a.line - b.line);
  return { entries: firstSeen.size, problems };
}

const displayPath = (file) => path.relative(process.cwd(), file).replaceAll('\\', '/');

// https://docs.github.com/actions/reference/workflow-commands-for-github-actions
const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function main(args) {
  const files = args.length ? args : defaultFiles();
  if (files.length === 0) {
    console.error('검사할 목록 파일이 없습니다');
    return 1;
  }
  let entries = 0;
  let failures = 0;
  for (const file of files) {
    const name = displayPath(file);
    let result;
    try {
      result = validate(fs.readFileSync(file));
    } catch (error) {
      result = { entries: 0, problems: [{ line: 1, message: `파일을 읽을 수 없습니다: ${error.message}` }] };
    }
    entries += result.entries;
    failures += result.problems.length;
    for (const { line, message } of result.problems) {
      console.error(`${name}:${line}: ${message}`);
      if (process.env.GITHUB_ACTIONS) {
        console.log(`::error file=${escapeProperty(name)},line=${line}::${escapeData(message)}`);
      }
    }
  }
  if (failures) return 1;
  console.log(`정상: 파일 ${files.length}개, 채널 ${entries}개`);
  return 0;
}

module.exports = { validate, parseEntry, entryProblem, invalidUtf8Line, defaultFiles, displayPath };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
