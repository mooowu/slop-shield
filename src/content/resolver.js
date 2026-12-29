// videoId -> channel keys, for items whose data names no channel (every Shorts tile).
(function (SS) {
  'use strict';

  const CACHE_KEY = 'ss.channels';
  const MAX_ENTRIES = 3000;
  const PARALLEL = 4;
  const TIMEOUT = 8000;
  const MAX_FAILURES = 5;
  const COOLDOWN = 60000;

  function keysFromPlayer(json) {
    const raws = [];
    const details = json && json.videoDetails;
    const micro = json && json.microformat && json.microformat.playerMicroformatRenderer;
    if (details && details.channelId) raws.push(details.channelId);
    if (micro) {
      if (micro.externalChannelId) raws.push(micro.externalChannelId);
      if (micro.ownerProfileUrl) raws.push(micro.ownerProfileUrl);
    }
    return SS.logic.normalizeAll(raws);
  }

  // storage: a Storage-like object (sessionStorage) or null.
  function createResolver({ fetch, storage, clientVersion, now = Date.now }) {
    const cache = new Map();
    const waiting = new Map(); // videoId -> callbacks
    const queue = [];
    let active = 0;
    let failures = 0;
    let pausedUntil = 0;
    let unsaved = false;

    try {
      for (const [id, keys] of JSON.parse((storage && storage.getItem(CACHE_KEY)) || '[]')) {
        cache.set(id, keys);
      }
    } catch { /* unreadable cache: start empty */ }

    function learn(videoId, keys) {
      if (!videoId || !keys.length) return;
      cache.delete(videoId);
      cache.set(videoId, keys);
      if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
      unsaved = true;
    }

    async function request(videoId) {
      const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        credentials: 'omit',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          context: { client: { clientName: 'WEB', clientVersion: clientVersion() } },
          videoId,
        }),
        signal: AbortSignal.timeout(TIMEOUT),
      });
      if (response.ok) {
        const keys = keysFromPlayer(await response.json());
        if (keys.length) return keys;
      }
      const target = encodeURIComponent('https://www.youtube.com/watch?v=' + videoId);
      const embed = await fetch('/oembed?format=json&url=' + target, {
        credentials: 'omit',
        signal: AbortSignal.timeout(TIMEOUT),
      });
      if (embed.ok) return SS.logic.normalizeAll([(await embed.json()).author_url || '']);
      // 4xx on the video itself is an answer (private, removed); anything else is a failure.
      if ([400, 401, 403, 404].includes(embed.status) && response.ok) return [];
      throw new Error('lookup failed: ' + response.status + '/' + embed.status);
    }

    function pump() {
      while (active < PARALLEL && queue.length && now() >= pausedUntil) {
        const videoId = queue.shift();
        active++;
        request(videoId).then((keys) => {
          failures = 0;
          if (keys.length) learn(videoId, keys);
          else cache.set(videoId, keys);
          return keys;
        }, () => {
          if (++failures >= MAX_FAILURES) {
            failures = 0;
            pausedUntil = now() + COOLDOWN;
            for (const id of queue.splice(0)) waiting.delete(id);
          }
          return null;
        }).then((keys) => {
          active--;
          const callbacks = waiting.get(videoId) || [];
          waiting.delete(videoId);
          if (keys) for (const callback of callbacks) callback(keys);
          pump();
        });
      }
    }

    return {
      learn,
      get: (videoId) => cache.get(videoId),
      // Calls back once the answer is known; never when the lookup fails.
      lookup(videoId, callback) {
        const known = cache.get(videoId);
        if (known) return callback(known);
        if (now() < pausedUntil) return;
        const callbacks = waiting.get(videoId);
        if (callbacks) {
          callbacks.push(callback);
          return;
        }
        waiting.set(videoId, [callback]);
        queue.push(videoId);
        pump();
      },
      save() {
        if (!unsaved || !storage) return;
        unsaved = false;
        try {
          storage.setItem(CACHE_KEY, JSON.stringify([...cache].filter(([, keys]) => keys.length)));
        } catch { /* quota or blocked storage: the cache is only an optimisation */ }
      },
    };
  }

  SS.resolver = { createResolver, keysFromPlayer };
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
