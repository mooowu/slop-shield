'use strict';
// Usage: node scripts/format-list.js [files...]   (default: every lists/*.txt)
const fs = require('node:fs');
const {
  parseEntry, entryProblem, invalidUtf8Line, defaultFiles, displayPath,
} = require('./validate-list.js');

/**
 * Returns { text, removed, problems }. `text` is null when a line cannot be
 * turned into a channel ID: dropping it silently would lose someone's entry.
 */
function format(buffer) {
  const badLine = invalidUtf8Line(buffer);
  if (badLine) {
    return { text: null, removed: [], problems: [{ line: badLine, message: 'UTF-8이 아닌 글자가 있습니다' }] };
  }

  const header = [];
  const entries = new Map();
  const problems = [];
  const removed = [];
  // Comments below the header belong to the entry they precede.
  let comments = [];
  const lines = buffer.toString('utf8').replace(/^\ufeff/, '').split(/\r\n?|\n/);
  lines.forEach((rawLine, i) => {
    const line = rawLine.trim();
    const entry = parseEntry(line);
    if (!entry) {
      if (entries.size === 0) header.push(line);
      else if (line) comments.push(line);
      return;
    }
    const message = entryProblem(entry);
    if (message) return problems.push({ line: i + 1, message });

    const id = entry.key.slice(3);
    const existing = entries.get(id);
    if (existing) {
      existing.comments.push(...comments);
      // The first label wins, unless there was none.
      if (existing.label) removed.push({ line: i + 1, text: line });
      else existing.label = entry.label;
    } else {
      entries.set(id, { comments, label: entry.label });
    }
    comments = [];
  });
  if (problems.length) return { text: null, removed: [], problems };

  while (header.length && !header.at(-1)) header.pop();
  const output = [...header];
  if (header.length && entries.size) output.push('');
  for (const id of [...entries.keys()].sort()) {
    const entry = entries.get(id);
    output.push(...entry.comments, `${id} ${entry.label}`.trimEnd());
  }
  output.push(...comments);
  return { text: output.join('\n') + '\n', removed, problems };
}

function main(args) {
  let failed = false;
  for (const file of args.length ? args : defaultFiles()) {
    const name = displayPath(file);
    try {
      const before = fs.readFileSync(file);
      const { text, removed, problems } = format(before);
      for (const { line, message } of problems) console.error(`${name}:${line}: ${message}`);
      if (text === null) {
        console.error(`${name}: 위 줄을 먼저 고치세요. 파일은 바꾸지 않았습니다`);
        failed = true;
        continue;
      }
      for (const { line, text: dropped } of removed) console.log(`${name}:${line}: 중복 삭제: ${dropped}`);
      const changed = !before.equals(Buffer.from(text));
      if (changed) fs.writeFileSync(file, text);
      console.log(`${name}: ${changed ? '정리했습니다' : '바꿀 내용이 없습니다'}`);
    } catch (error) {
      console.error(`${name}: ${error.message}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

module.exports = { format };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
