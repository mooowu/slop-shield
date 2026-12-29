// Finds the video items on the page, asks the matcher about their channels and hides the blocked
// ones. Nothing runs while the extension is off or the block list is empty.
(function (SS) {
  'use strict';

  const { videoIdFromHref, isChannelPath, normalizeAll, decide } = SS.logic;

  const ITEM = [
    'ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-compact-video-renderer',
    'ytd-grid-video-renderer', 'ytd-playlist-video-renderer',
    'ytd-playlist-panel-video-renderer', 'ytd-reel-item-renderer', 'ytd-playlist-renderer',
    'ytd-radio-renderer', 'ytd-compact-radio-renderer', 'ytd-compact-playlist-renderer',
    'ytd-grid-playlist-renderer', 'yt-lockup-view-model', 'ytm-shorts-lockup-view-model',
    'ytm-rich-item-renderer', 'ytm-video-with-context-renderer', 'ytm-compact-video-renderer',
    'ytm-compact-radio-renderer', 'ytm-compact-playlist-renderer', 'ytm-playlist-video-renderer',
    'ytm-playlist-panel-video-renderer',
    'a.ytp-videowall-still', 'a.ytp-modern-videowall-still', '.ytp-ce-element',
  ].join(',');
  const AD = 'ytd-ad-slot-renderer, ytm-promoted-video-renderer, ad-slot-renderer';
  // Outermost first: the slot of a grid shelf has a fixed width of its own.
  const WRAPPERS = ['.ytGridShelfViewModelGridShelfItem', 'ytm-shorts-lockup-view-model-v2'];
  const HIDDEN = 'data-ss-hidden';
  const FLUSH_TIMEOUT = 150;
  const SLICE_MS = 8;
  const STATS_DELAY = 2000;
  // Base64 characters decoded per idle slice; a multiple of 32 keeps slices on whole numbers.
  const DECODE_CHUNK = 32 * 16384;
  const KEYS = ['ss.settings', 'ss.allow', 'ss.index'];

  const idle = (fn, timeout) => (window.requestIdleCallback
    ? window.requestIdleCallback(fn, { timeout })
    : setTimeout(() => fn({ didTimeout: true, timeRemaining: () => 0 }), 16));

  // --- bridge to the page's own renderer data ----------------------------------------------------

  let reply = null;
  window.addEventListener('ss-reply', (event) => { reply = event.detail; });

  function query(target) {
    reply = null;
    target.dispatchEvent(new CustomEvent('ss-query'));
    if (typeof reply !== 'string') return null;
    try {
      return JSON.parse(reply);
    } catch {
      return null;
    }
  }

  let clientVersion = '';
  let storage = null;
  try { storage = window.sessionStorage; } catch { /* storage blocked by the user */ }
  const resolver = SS.resolver.createResolver({
    fetch: (url, init) => fetch(location.origin + url, init),
    storage,
    clientVersion: () => (clientVersion ||= (query(document) || {}).clientVersion ||
      '2.20261201.00.00'),
  });

  // --- items ---------------------------------------------------------------------------------------

  const shown = new WeakMap(); // hideable element -> video id it shows

  function topItem(node) {
    let item = node.closest(ITEM);
    while (item) {
      const outer = item.parentElement && item.parentElement.closest(ITEM);
      if (!outer) return item;
      item = outer;
    }
    return null;
  }

  function unitOf(item) {
    if (item.localName !== 'ytm-shorts-lockup-view-model') return item;
    return item.closest(WRAPPERS[0]) || item.closest(WRAPPERS[1]) || item;
  }

  function unitsOf(root) {
    const units = new Set();
    for (const el of root.querySelectorAll(ITEM)) {
      const item = topItem(el);
      if (item) units.add(unitOf(item));
    }
    return [...units];
  }

  // A blocked channel's own page stays usable. The path covers m.youtube.com; on desktop pages of
  // earlier navigations stay in the DOM, so the page element decides.
  function isExempt(item) {
    const page = item.closest('ytd-browse');
    if (page) return page.getAttribute('page-subtype') === 'channels';
    return isChannelPath(location.pathname);
  }

  function read(item) {
    const data = query(item);
    if (data) return { v: data.v, keys: normalizeAll(data.c) };
    const link = item.matches('a[href]') ? item
      : item.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    const raws = Array.from(
      item.querySelectorAll('a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]'),
      (a) => a.getAttribute('href'));
    return { v: videoIdFromHref(link && link.getAttribute('href')), keys: normalizeAll(raws) };
  }

  function setHidden(unit, hidden) {
    if (hidden === unit.hasAttribute(HIDDEN)) return;
    if (hidden) unit.setAttribute(HIDDEN, '');
    else unit.removeAttribute(HIDDEN);
    layoutNeeded = true;
  }

  function examine(item) {
    if (!item.isConnected) return;
    const unit = unitOf(item);
    if (isExempt(item) || item.closest(AD) || item.querySelector(AD)) {
      setHidden(unit, false);
      return;
    }
    const { v, keys } = read(item);
    shown.set(unit, v);
    learn(v, keys);
    const cached = v ? resolver.get(v) : undefined;
    const known = cached ? keys.concat(cached.filter((key) => !keys.includes(key))) : keys;
    const verdict = decide(matcher, known, v, !!cached);
    setHidden(unit, verdict === 'block');
    if (verdict === 'block') count(v);
    if (verdict === 'lookup') ask(v, item);
  }

  function ask(v, item) {
    resolver.lookup(v, (keys) => { if (keys.length) enqueue(item); });
  }

  // Remembers complete knowledge only: a handle alone must not suppress the lookup of the ID.
  function learn(v, keys) {
    if (keys.some((key) => key.startsWith('id:'))) resolver.learn(v, keys);
  }

  // --- work queue ----------------------------------------------------------------------------------

  let matcher = null; // null while off, loading, or with an empty list
  let settings = { enabled: true, refill: true };
  const dirty = new Set();
  let scheduled = false;
  let layoutNeeded = false;

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    idle(flush, FLUSH_TIMEOUT);
  }

  function enqueue(item) {
    dirty.add(item);
    schedule();
  }

  function enqueueAll(root) {
    for (const el of root.querySelectorAll(ITEM)) {
      const item = topItem(el);
      if (item) dirty.add(item);
    }
    if (dirty.size) schedule();
  }

  function flush(deadline) {
    scheduled = false;
    if (matcher) {
      const start = performance.now();
      for (const item of dirty) {
        dirty.delete(item);
        examine(item);
        const spent = performance.now() - start;
        if (spent > SLICE_MS || (!deadline.didTimeout && deadline.timeRemaining() < 1)) break;
      }
    } else {
      dirty.clear();
    }
    if (dirty.size) {
      schedule();
      return;
    }
    if (layoutNeeded) {
      layoutNeeded = false;
      layout.run({ active: !!matcher, refill: settings.refill });
    }
  }

  const layout = SS.layout.createLayout({
    document,
    unitsOf,
    videoOf: (unit) => shown.get(unit) || '',
    requestRun() {
      layoutNeeded = true;
      schedule();
    },
  });

  const observer = new MutationObserver((records) => {
    let reelChanged = false;
    for (const record of records) {
      const target = record.target;
      if (record.type === 'attributes') {
        const item = topItem(target);
        if (item) dirty.add(item);
        continue;
      }
      let relevant = record.removedNodes.length > 0 && target.id === 'contents';
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.localName === 'ytd-reel-video-renderer') reelChanged = true;
        const item = topItem(node);
        if (item) {
          dirty.add(item);
          relevant = true;
        } else if (node.firstElementChild) {
          for (const el of node.querySelectorAll(ITEM)) {
            const inner = topItem(el);
            if (inner) dirty.add(inner);
            relevant = true;
          }
        }
        if (!relevant && target.id === 'contents') relevant = true;
      }
      if (relevant) layoutNeeded = true;
    }
    if (dirty.size || layoutNeeded) schedule();
    if (location.href !== lastHref) {
      // Earlier than yt-navigate-finish, which only fires once the new video already plays.
      lastHref = location.href;
      player.navigated();
    } else if (reelChanged) {
      player.checkShort();
    }
  });
  let lastHref = location.href;

  // --- playback --------------------------------------------------------------------------------------

  const player = SS.player.createPlayer({
    window,
    document,
    query,
    count,
    learn: (info) => learn(info.v, normalizeAll(info.c)),
    prefetch: (v) => resolver.lookup(v, () => {}),
    isBlocked(v, callback, now) {
      const known = resolver.get(v);
      if (known || now) callback(!!known && !!matcher && matcher.hasAny(known));
      else resolver.lookup(v, (keys) => callback(!!matcher && matcher.hasAny(keys)));
    },
  });

  // --- statistics -----------------------------------------------------------------------------------

  const counted = new Set();
  let uncounted = 0;
  let statsTimer = 0;

  function count(v) {
    if (!v || counted.has(v)) return;
    counted.add(v);
    uncounted++;
    statsTimer ||= setTimeout(sendStats, STATS_DELAY);
  }

  function sendStats() {
    statsTimer = 0;
    const n = uncounted;
    uncounted = 0;
    if (!n) return;
    // Throws or rejects once the extension was reloaded; this page then keeps filtering with the
    // list it has.
    try {
      chrome.runtime.sendMessage({ type: 'stats:add', n }).catch(() => {});
    } catch { /* extension context invalidated */ }
  }

  // --- settings and list ---------------------------------------------------------------------------

  let allow = [];
  let index = null;
  let indexLoad = 0;

  async function decode(data) {
    const chunks = [];
    let length = 0;
    for (let i = 0; i < data.length; i += DECODE_CHUNK) {
      if (i) await new Promise((resolve) => { idle(resolve, 200); });
      const chunk = SS.index.decode(data.slice(i, i + DECODE_CHUNK));
      chunks.push(chunk);
      length += chunk.length;
    }
    const out = new Float64Array(length);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  async function setIndex(stored) {
    const load = ++indexLoad;
    const decoded = stored && stored.data ? await decode(stored.data) : null;
    if (load !== indexLoad) return;
    index = decoded;
    apply();
  }

  function apply() {
    const wasActive = !!matcher;
    matcher = settings.enabled && index && index.length ? new SS.Matcher(index, allow) : null;
    if (matcher) {
      if (!wasActive) {
        observer.observe(document, {
          childList: true, subtree: true, attributes: true, attributeFilter: ['href'],
        });
        player.start();
      }
      enqueueAll(document);
      layoutNeeded = true;
      schedule();
      player.navigated();
    } else if (wasActive) {
      observer.disconnect();
      player.stop();
      dirty.clear();
      for (const el of document.querySelectorAll('[' + HIDDEN + ']')) el.removeAttribute(HIDDEN);
      layoutNeeded = false;
      layout.run({ active: false, refill: false });
    }
  }

  function readSettings(value) {
    settings = { enabled: true, refill: true, ...value };
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes['ss.settings']) readSettings(changes['ss.settings'].newValue);
    if (changes['ss.allow']) allow = changes['ss.allow'].newValue || [];
    if (changes['ss.index']) setIndex(changes['ss.index'].newValue);
    else if (changes['ss.settings'] || changes['ss.allow']) apply();
  });

  const loadAtStart = indexLoad;
  chrome.storage.local.get(KEYS).then((stored) => {
    readSettings(stored['ss.settings']);
    allow = stored['ss.allow'] || [];
    // A change event that arrived meanwhile carries a newer index.
    if (indexLoad === loadAtStart) return setIndex(stored['ss.index']);
  }).catch(() => { /* extension context invalidated while loading */ });

  document.addEventListener('yt-navigate-finish', () => {
    if (!matcher) return;
    // The same elements can now belong to a channel page, or no longer do.
    enqueueAll(document);
    player.navigated();
  });
  window.addEventListener('pagehide', () => {
    sendStats();
    resolver.save();
  });
})((globalThis.SS = globalThis.SS || {}));
