// Pure decisions of the content script; no DOM access, so all of it is unit-tested.
(function (SS) {
  'use strict';

  const CHANNEL_PATH = /^\/(@|channel\/|c\/|user\/)/;

  function videoIdFromHref(href) {
    if (!href) return '';
    const m = /(?:[?&]v=|\/shorts\/|youtu\.be\/)([\w-]{11})(?![\w-])/.exec(href);
    return m ? m[1] : '';
  }

  function isChannelPath(path) {
    return CHANNEL_PATH.test(path);
  }

  function normalizeAll(raws) {
    const keys = [];
    for (const raw of raws) {
      const key = SS.keys.normalize(raw);
      if (key && !keys.includes(key)) keys.push(key);
    }
    return keys;
  }

  // 'block' | 'show' | 'lookup' (the channel is unknown, or known by handle only while the list
  // may hold its ID; the item stays visible until the lookup answers).
  function decide(matcher, keys, videoId, looked) {
    if (keys.length && matcher.hasAny(keys)) return 'block';
    if (looked || !videoId) return 'show';
    return keys.some((k) => k.startsWith('id:')) ? 'show' : 'lookup';
  }

  // YouTube's grid is one wrapping flex container with full-width sections (shelves) between the
  // items. Hiding an item before a section leaves a short row there, so sections are moved, with
  // CSS `order` only, behind as many visible items as they had items in front of them originally.
  // `kinds`: 'i' visible item, 'h' hidden item, 's' section, 'o' anything else, in DOM order.
  // -> { from: [{ index, order }], at: [{ index, order }] }: `from` applies to every child from
  // `index` on, `at` overrides single children. Null when nothing has to move.
  function gridOrder(kinds) {
    const thresholds = [];
    let items = 0;
    let hiddenBeforeSection = false;
    let hidden = 0;
    let lastItem = -1;
    kinds.forEach((kind, index) => {
      if (kind === 'i' || kind === 'h') { items++; lastItem = index; }
      if (kind === 'h') hidden++;
      if (kind === 's') {
        thresholds.push(items);
        if (hidden) hiddenBeforeSection = true;
      }
    });
    if (!hiddenBeforeSection) return null;

    const from = [];
    const at = [];
    let visible = 0;
    let passed = 0;
    let section = 0;
    let current = 0;
    kinds.forEach((kind, index) => {
      if (kind === 's') {
        at.push({ index, order: 2 * section++ + 1 });
      } else if (kind === 'i') {
        while (passed < thresholds.length && thresholds[passed] <= visible) passed++;
        if (2 * passed !== current) {
          current = 2 * passed;
          from.push({ index, order: current });
        }
        visible++;
      } else if (kind === 'o' && index > lastItem) {
        at.push({ index, order: 2 * thresholds.length + 2 });
      }
    });
    return { from, at };
  }

  // How many leading children to keep so that `limit` of them are visible.
  function capLength(hiddenFlags, limit) {
    let visible = 0;
    for (let i = 0; i < hiddenFlags.length; i++) {
      if (!hiddenFlags[i] && ++visible === limit) return i + 1;
    }
    return hiddenFlags.length;
  }

  // Decides when one list must load its next page. `baseline` is what the list would show without
  // blocking: every item that arrived without our help. Pages we pulled in only pay the deficit.
  class RefillTracker {
    constructor({ maxPulls = 5, maxBarren = 3 } = {}) {
      this.maxPulls = maxPulls;
      this.maxBarren = maxBarren;
      this.reset();
    }

    reset() {
      this.key = undefined;
      this.total = 0;
      this.visible = 0;
      this.baseline = 0;
      this.pulls = 0;
      this.barren = 0;
      this.pulling = false;
    }

    // -> 'pull' (load a page), 'hold' (stop YouTube itself from loading more: page after page is
    // blocked entirely) or 'idle'.
    update({ key, total, visible, more }) {
      if (key !== this.key || total < this.total) {
        this.reset();
        this.key = key;
        this.baseline = total;
      } else if (total > this.total) {
        if (this.pulling) {
          this.pulling = false;
        } else {
          this.baseline += total - this.total;
          if (visible > this.visible) this.pulls = 0;
        }
        this.barren = visible > this.visible ? 0 : this.barren + 1;
      }
      this.total = total;
      this.visible = visible;
      if (!more) {
        this.pulling = false;
        return 'idle';
      }
      if (this.barren >= this.maxBarren) return 'hold';
      if (this.pulling || visible >= this.baseline || this.pulls >= this.maxPulls) return 'idle';
      return 'pull';
    }

    started() {
      this.pulling = true;
      this.pulls++;
    }

    // The page never came.
    failed() {
      this.pulling = false;
      this.pulls = this.maxPulls;
    }

    // The user asked for more by scrolling.
    release() {
      this.barren = 0;
      this.pulls = 0;
    }
  }

  SS.logic = {
    videoIdFromHref, isChannelPath, normalizeAll, decide, gridOrder, capLength, RefillTracker,
  };
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
