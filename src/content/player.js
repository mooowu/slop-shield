// Skips blocked videos where YouTube picks what plays next: the Shorts feed, autoplay, the
// player's "next" button and playlists. A video the user opened on purpose always plays.
(function (SS) {
  'use strict';

  const { videoIdFromHref, isChannelPath } = SS.logic;
  const SHORTS = /^\/shorts\/([\w-]{11})/;
  const AHEAD = 3;
  const MAX_SKIPS = 20;
  const COUNTDOWN = 5000;

  // isBlocked(videoId, callback): callback(true|false) once known; query(el): bridge reply.
  function createPlayer({ window, document, isBlocked, query, prefetch, learn, count }) {
    const { location } = window;
    let lastPath = '';
    let lastShort = '';
    let lastSlot = -1;
    let skips = 0;
    // Opening /shorts/<id> directly, or from a channel page, is a deliberate choice.
    let chosen = (SHORTS.exec(location.pathname) || [])[1] || '';
    let autoplayTimer = 0;
    let advancedAt = 0; // when YouTube (not the user) last moved on to another video

    // --- Shorts feed ---------------------------------------------------------------------------

    function press(selector) {
      const button = document.querySelector(selector + ' button');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }

    function checkShort() {
      const match = SHORTS.exec(location.pathname);
      if (!match) {
        lastPath = location.pathname;
        lastShort = '';
        return;
      }
      const id = match[1];
      const reel = document.querySelector('ytd-shorts ytd-reel-video-renderer');
      const slotEl = reel && reel.closest('.reel-video-in-sequence-new');
      const slot = slotEl ? Number(slotEl.id) : -1;
      if (id === lastShort) return;
      if (!lastShort) {
        lastSlot = -1;
        skips = 0;
        if (lastPath && isChannelPath(lastPath)) chosen = id;
      }
      const up = lastSlot > 0 && slot >= 0 && slot < lastSlot;
      lastShort = id;
      lastSlot = slot;

      const shorts = document.querySelector('ytd-shorts');
      const ids = (shorts && (query(shorts) || {}).ids) || [];
      const at = ids.indexOf(id);
      if (at >= 0) for (const next of ids.slice(at + 1, at + 1 + AHEAD)) if (next) prefetch(next);

      if (id === chosen) return;
      isBlocked(id, (blocked) => {
        const now = SHORTS.exec(location.pathname);
        if (!now || now[1] !== id) return;
        if (!blocked) {
          skips = 0;
          return;
        }
        if (++skips > MAX_SKIPS) return;
        count(id);
        const back = up && slot > 0;
        if (!press(back ? '#navigation-button-up' : '#navigation-button-down')) {
          // The feed is still starting up; it is ready once its next change arrives.
          lastShort = '';
          lastSlot = back ? slot + 1 : slot;
          skips--;
        }
      });
    }

    // --- autoplay ------------------------------------------------------------------------------

    function replacement() {
      const lists = 'ytd-watch-flexy ytd-playlist-panel-video-renderer[selected] ~ ' +
        'ytd-playlist-panel-video-renderer:not([data-ss-hidden]) a[href*="/watch"]';
      const related = 'ytd-watch-next-secondary-results-renderer ' +
        'yt-lockup-view-model:not([data-ss-hidden]) a[href*="/watch?v="]:not([href*="list="])';
      return (/[?&]list=/.test(location.search) && document.querySelector(lists)) ||
        document.querySelector(related);
    }

    function cancelAutoplay() {
      window.clearTimeout(autoplayTimer);
      autoplayTimer = 0;
    }

    function onEnded(event) {
      if (location.pathname !== '/watch' || !event.target.closest?.('#movie_player')) return;
      advancedAt = Date.now();
      // The countdown overlay is filled in by YouTube's own handler of this event.
      window.setTimeout(() => {
        const overlay = document.querySelector('.ytp-autonav-endscreen-countdown-overlay');
        if (!overlay || overlay.style.display === 'none') return;
        const link = overlay.querySelector('a.ytp-autonav-endscreen-link-container');
        const next = videoIdFromHref(link && link.href);
        if (!next) return;
        isBlocked(next, (blocked) => {
          const cancel = overlay.querySelector('.ytp-autonav-endscreen-upnext-cancel-button');
          if (!blocked || !cancel || overlay.style.display === 'none') return;
          cancel.click();
          count(next);
          const from = location.href;
          cancelAutoplay();
          autoplayTimer = window.setTimeout(() => {
            const link = replacement();
            if (link && location.href === from) link.click();
          }, COUNTDOWN);
        });
      }, 300);
    }

    function onClick(event) {
      if (!event.isTrusted) return;
      cancelAutoplay();
      const next = event.target.closest?.('.ytp-next-button');
      if (!next) {
        advancedAt = 0;
        return;
      }
      advancedAt = Date.now();
      const id = videoIdFromHref(next.href);
      let known = false;
      if (id) isBlocked(id, (blocked) => { known = known || blocked; }, true);
      const link = known && replacement();
      if (!link) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      count(id);
      link.click();
    }

    // Playlists advance without a countdown, so a blocked entry is left as soon as it opens.
    function checkWatch() {
      cancelAutoplay();
      if (location.pathname !== '/watch') return;
      const flexy = document.querySelector('ytd-watch-flexy');
      for (const info of (flexy && (query(flexy) || {}).list) || []) learn(info);
      if (Date.now() - advancedAt > 6000) return;
      const id = videoIdFromHref(location.href);
      isBlocked(id, (blocked) => {
        if (!blocked || videoIdFromHref(location.href) !== id) return;
        if (++skips > MAX_SKIPS) return;
        const link = replacement();
        if (!link) return;
        count(id);
        advancedAt = Date.now();
        link.click();
      });
    }

    let running = false;
    const listeners = [
      ['ended', onEnded],
      ['click', onClick],
      ['keydown', (event) => { if (event.isTrusted) cancelAutoplay(); }],
    ];

    return {
      start() {
        if (running) return;
        running = true;
        for (const [type, fn] of listeners) window.addEventListener(type, fn, true);
      },
      stop() {
        running = false;
        cancelAutoplay();
        for (const [type, fn] of listeners) window.removeEventListener(type, fn, true);
      },
      checkShort,
      navigated() {
        checkShort();
        checkWatch();
      },
    };
  }

  SS.player = { createPlayer };
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
