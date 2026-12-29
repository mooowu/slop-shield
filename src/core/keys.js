(function (SS) {
  'use strict';

  const ID = /^UC[\w-]{22}$/;
  const CANONICAL = /^(id|h|c|u):(.+)$/;
  const HOST = /^(?:(?:https?:)?\/\/)?(?:[\w-]+\.)?youtube\.com(?=\/)/i;
  const PATH = /^\/(?:(channel|c|user)\/)?([^\/?#]+)/i;
  // Letters and digits of any script plus the punctuation YouTube allows.
  const NAME = /^[\p{L}\p{M}\p{N}_.\-·・\u200c\u200d]+$/u;

  function idKey(value) {
    return ID.test(value) ? 'id:' + value : null;
  }

  function nameKey(kind, value) {
    let name = value.toLowerCase();
    // NFC goes last: lower-casing can itself produce a decomposed sequence.
    if (kind === 'h') name = name.normalize('NFC');
    return NAME.test(name) ? kind + ':' + name : null;
  }

  function normalize(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (ID.test(s)) return 'id:' + s;

    const canonical = CANONICAL.exec(s);
    if (canonical) {
      return canonical[1] === 'id' ? idKey(canonical[2]) : nameKey(canonical[1], canonical[2]);
    }

    const m = PATH.exec(s[0] === '@' ? '/' + s : s.replace(HOST, ''));
    if (!m) return null;
    let segment = m[2];
    if (segment.includes('%')) {
      try {
        segment = decodeURIComponent(segment);
      } catch {
        return null;
      }
    }
    switch (m[1] && m[1].toLowerCase()) {
      case 'channel': return idKey(segment);
      case 'c': return nameKey('c', segment);
      case 'user': return nameKey('u', segment);
      default: return segment[0] === '@' ? nameKey('h', segment.slice(1)) : null;
    }
  }

  function parseList(text) {
    const keys = new Set();
    let invalid = 0;
    for (const rawLine of text.split(/\r\n?|\n/)) {
      const line = rawLine.trim();
      if (!line || line[0] === '#' || line[0] === '!') continue;
      const end = line.search(/[\s,]/);
      const key = normalize(end < 0 ? line : line.slice(0, end));
      if (key) keys.add(key);
      else invalid++;
    }
    return { keys: Array.from(keys), invalid };
  }

  SS.keys = { normalize, parseList };
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
