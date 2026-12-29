// Shared by the options page and the popup: pure helpers (tested in Node) and the message wrapper.
(function (SS) {
  'use strict';

  const numberFormat = new Intl.NumberFormat('ko-KR');
  const PARSE_CHUNK = 128 * 1024;
  const REPO_URL = 'https://github.com/mooowu/slop-shield';

  function formatNumber(n) {
    return numberFormat.format(Number(n) || 0);
  }

  function formatBytes(n) {
    if (n < 1024) return n + 'B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + 'KB';
    return (n / 1024 / 1024).toFixed(1) + 'MB';
  }

  function formatTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
  }

  /** Canonical key -> what a person would recognise, plus the channel's page. */
  function describeKey(key) {
    const at = key.indexOf(':');
    const kind = key.slice(0, at);
    const name = key.slice(at + 1);
    const base = 'https://www.youtube.com/';
    switch (kind) {
      case 'id': return { label: name, href: base + 'channel/' + encodeURIComponent(name) };
      case 'h': return { label: '@' + name, href: base + '@' + encodeURIComponent(name) };
      case 'c': return { label: '/c/' + name, href: base + 'c/' + encodeURIComponent(name) };
      case 'u': return { label: '/user/' + name, href: base + 'user/' + encodeURIComponent(name) };
      default: return { label: key, href: null };
    }
  }

  /** The community list always leads; the rest keep their order. */
  function orderSubs(subs) {
    return [...subs.filter((sub) => sub.builtin), ...subs.filter((sub) => !sub.builtin)];
  }

  function describeSub(sub) {
    const updated = formatTime(sub.lastUpdated);
    if (!updated) return '아직 받지 않음';
    return (sub.count ? `채널 ${formatNumber(sub.count)}개` : '아직 등록된 채널 없음') + `, ${updated} 업데이트`;
  }

  /** The community list takes channel IDs only; other keys are returned as `skipped` labels. */
  function toReportLines(keys) {
    const ids = [];
    const skipped = [];
    for (const key of keys) {
      if (key.startsWith('id:')) ids.push(key.slice(3));
      else skipped.push(describeKey(key).label);
    }
    return { text: ids.map((id) => id + '\n').join(''), copied: ids.length, skipped };
  }

  function summarizeReport({ copied, skipped }) {
    const parts = [];
    if (copied) parts.push(`채널 ID ${formatNumber(copied)}개를 복사했습니다. 목록 파일에 붙여 넣고 각 ID 뒤에 @핸들이나 채널 이름을 적어 주세요.`);
    if (skipped.length) {
      const shown = skipped.slice(0, 5).join(', ');
      const rest = skipped.length > 5 ? ` 외 ${formatNumber(skipped.length - 5)}개` : '';
      parts.push(`채널 ID(UC…)가 필요해서 제외한 항목: ${shown}${rest}`);
    }
    return parts.join(' ');
  }

  /** Points `<a data-repo="path">` links at files in the project repository. */
  function linkRepo(root) {
    for (const link of root.querySelectorAll('a[data-repo]')) {
      link.href = `${REPO_URL}/blob/main/${link.dataset.repo}`;
    }
  }

  /** Search text -> `user:list` query. The list holds canonical keys, so "@foo" must become "h:foo". */
  function toQuery(raw) {
    const text = raw.trim();
    if (!text) return '';
    const key = SS.keys.normalize(text);
    if (key && !text.startsWith('@')) return key;
    if (text.startsWith('@')) return 'h:' + text.slice(1).normalize('NFC').toLowerCase();
    return text;
  }

  /** Paging state for one list. Every change of query or page invalidates older requests. */
  function createPager(limit) {
    let page = 0;
    let total = 0;
    let query = '';
    let ticket = 0;
    const lastPage = () => Math.max(0, Math.ceil(total / limit) - 1);
    return {
      get query() { return query; },
      get total() { return total; },
      get page() { return page; },
      get pageCount() { return lastPage() + 1; },
      get hasPrev() { return page > 0; },
      get hasNext() { return page < lastPage(); },
      get from() { return total ? page * limit + 1 : 0; },
      get to() { return Math.min(total, (page + 1) * limit); },
      setQuery(next) {
        if (next === query) return false;
        query = next;
        page = 0;
        return true;
      },
      go(where) {
        const target = { first: 0, prev: page - 1, next: page + 1, last: lastPage() }[where];
        page = Math.min(lastPage(), Math.max(0, target));
      },
      request() {
        return { ticket: ++ticket, offset: page * limit, limit, query };
      },
      isCurrent(request) { return request.ticket === ticket; },
      /** Returns true when the current page no longer exists and must be loaded again. */
      setTotal(next) {
        total = next;
        if (page <= lastPage()) return false;
        page = lastPage();
        return true;
      },
    };
  }

  /** Cuts text after a line break near `size`, so no entry is split across two pieces. */
  function* chunkLines(text, size) {
    let start = 0;
    while (start < text.length) {
      let end = start + size;
      if (end >= text.length) {
        end = text.length;
      } else {
        const newline = text.indexOf('\n', end);
        end = newline === -1 ? text.length : newline + 1;
      }
      yield { text: text.slice(start, end), end };
      start = end;
    }
  }

  /** Spreadsheet exports quote cells; parseList expects a bare first token. */
  function unquoteCsv(text) {
    return text.replace(/^[ \t]*"([^"\r\n]*)"/gm, '$1');
  }

  const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

  /**
   * Parses a list in slices, giving the page a turn between them.
   * Resolves to null when `options.isStale()` turns true part-way.
   */
  async function parseInSlices(text, options = {}) {
    const { csv = false, onProgress, isStale, chunk = PARSE_CHUNK, pause = nextTask } = options;
    const keys = new Set();
    let invalid = 0;
    for (const piece of chunkLines(text, chunk)) {
      if (isStale && isStale()) return null;
      const parsed = SS.keys.parseList(csv ? unquoteCsv(piece.text) : piece.text);
      for (const key of parsed.keys) keys.add(key);
      invalid += parsed.invalid;
      if (piece.end < text.length) {
        if (onProgress) onProgress(piece.end / text.length);
        await pause();
      }
    }
    return { keys: [...keys], invalid };
  }

  /** Runtime messages are capped at 64 MiB; split very large lists well below that. */
  function* batchEntries(entries, maxChars = 16 * 1024 * 1024) {
    let start = 0;
    let size = 0;
    for (let i = 0; i < entries.length; i++) {
      const length = entries[i].length + 3;
      if (size + length > maxChars && i > start) {
        yield entries.slice(start, i);
        start = i;
        size = 0;
      }
      size += length;
    }
    if (start < entries.length) yield entries.slice(start);
  }

  /** List URL typed by the user -> `{ url, origin }` or `{ error }`. */
  function parseListUrl(raw) {
    const text = raw.trim();
    if (!text) return { error: '목록 주소를 입력하세요.' };
    let url;
    try {
      url = new URL(text);
    } catch {
      return { error: '올바른 주소가 아닙니다. https://로 시작하는 전체 주소를 입력하세요.' };
    }
    if (url.protocol !== 'https:') return { error: 'https:// 주소만 구독할 수 있습니다.' };
    return { url: url.href, origin: url.origin };
  }

  /** What the active tab's address says about its channel. */
  function channelFromTab(rawUrl) {
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return { kind: 'other', key: null };
    }
    if (!/^(www\.|m\.)?youtube\.com$/.test(url.hostname)) return { kind: 'other', key: null };
    if (/^\/(watch|shorts|live)(\/|$)/.test(url.pathname)) return { kind: 'video', key: null };
    const key = SS.keys.normalize(url.origin + url.pathname);
    return key ? { kind: 'channel', key } : { kind: 'youtube', key: null };
  }

  // The service worker reports in English; anything not listed is shown as it is.
  const ERRORS = [
    [/^List is larger than (\d+) MB$/, '목록이 너무 큽니다. (최대 $1MB)'],
    [/^No permission to access (.+)$/, '$1 접근 권한이 없습니다.'],
    [/^Could not download the list: (.+)$/, '목록을 내려받지 못했습니다. ($1)'],
    [/^Server answered HTTP (\d+)$/, '서버가 오류로 응답했습니다. (HTTP $1)'],
    [/^No channels found in the list$/, '주소의 내용에서 채널을 찾지 못했습니다.'],
    [/^Timed out downloading the list$/, '목록을 받는 시간이 초과되었습니다.'],
    [/^Invalid list URL$/, '올바른 목록 주소가 아닙니다.'],
    [/^List URL must start with https:\/\/$/, 'https:// 주소만 구독할 수 있습니다.'],
    [/^Already subscribed to this list$/, '이미 구독 중인 목록입니다.'],
    [/^.*(built-?in|default (list|subscription)).*$/i, '기본 목록은 삭제할 수 없습니다. 쓰지 않으려면 꺼 두세요.'],
    [/^Unknown subscription$/, '이미 삭제된 구독입니다.'],
  ];

  function translateError(message) {
    const text = String(message || '알 수 없는 오류가 발생했습니다.');
    const match = ERRORS.find(([pattern]) => pattern.test(text));
    return match ? text.replace(match[0], match[1]) : text;
  }

  /** Always resolves to a contract response, including when the service worker cannot be reached. */
  async function send(type, fields) {
    try {
      const response = await chrome.runtime.sendMessage({ type, ...fields });
      if (!response) return { ok: false, error: '백그라운드에서 응답이 없습니다.' };
      if (!response.ok) return { ok: false, error: translateError(response.error) };
      return response;
    } catch (error) {
      return { ok: false, error: '백그라운드에 연결하지 못했습니다. (' + error.message + ')' };
    }
  }

  // aria-disabled instead of disabled: a disabled button drops keyboard focus.
  function setDisabled(button, disabled) {
    if (disabled) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }

  const isDisabled = (button) => button.getAttribute('aria-disabled') === 'true';

  /** Runs one action at a time per button. */
  async function run(button, action) {
    if (isDisabled(button) || button.dataset.busy) return;
    button.dataset.busy = 'true';
    try {
      await action();
    } finally {
      delete button.dataset.busy;
    }
  }

  function showStatus(element, text, isError) {
    element.textContent = text;
    element.classList.toggle('error', Boolean(isError));
  }

  /** Wires a settings checkbox; puts it back when the change is refused. */
  function bindSetting(input, name, onResult) {
    input.addEventListener('change', async () => {
      const wanted = input.checked;
      const response = await send('settings:set', { patch: { [name]: wanted } });
      input.checked = response.ok ? response.settings[name] : !wanted;
      onResult(response);
    });
  }

  SS.ui = {
    formatNumber, formatBytes, describeKey, orderSubs, describeSub, toReportLines,
    summarizeReport, linkRepo, toQuery, createPager, chunkLines,
    parseInSlices, batchEntries, parseListUrl, channelFromTab, translateError, send, setDisabled, isDisabled,
    run, showStatus, bindSetting,
  };
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
