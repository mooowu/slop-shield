(function (SS) {
  'use strict';

  const SETTINGS = 'ss.settings';
  const USER = 'ss.user';
  const ALLOW = 'ss.allow';
  const SUBS = 'ss.subs';
  const INDEX = 'ss.index';
  const STATS = 'ss.stats';
  const COUNTS = 'ss.counts'; // sizes of the three big values, for state:get
  const subKey = (id) => 'ss.sub.' + id;

  const DEFAULTS = {
    [SETTINGS]: { enabled: true, refill: true },
    [USER]: [],
    [ALLOW]: [],
    [SUBS]: [],
    [STATS]: { blockedTotal: 0 },
  };

  const BUILTIN_SUB = {
    id: 'default',
    url: 'https://raw.githubusercontent.com/mooowu/slop-shield/main/lists/ai-slop.txt',
    name: 'Slop Shield 커뮤니티 목록',
    enabled: true,
    lastUpdated: null,
    count: 0,
    error: null,
    builtin: true,
  };

  const ALARM = 'ss.refresh';
  const REFRESH_MINUTES = 24 * 60;

  /** The part of `ss.counts` that the given storage values determine. */
  function countsOf(values) {
    const counts = {};
    if (values[USER]) counts.user = values[USER].length;
    if (values[ALLOW]) counts.allow = values[ALLOW].length;
    if (values[INDEX]) counts.index = values[INDEX].count;
    return counts;
  }

  function requireArray(value, field) {
    if (!Array.isArray(value)) throw new Error(`"${field}" must be an array`);
    return value;
  }

  function parseEntries(entries) {
    const strings = requireArray(entries, 'entries').filter((e) => typeof e === 'string');
    const parsed = SS.keys.parseList(strings.join('\n'));
    parsed.invalid += entries.length - strings.length;
    return parsed;
  }

  /** Union of two sorted, unique arrays. */
  function mergeIndexes(a, b) {
    const out = new Float64Array(a.length + b.length);
    let i = 0;
    let j = 0;
    let n = 0;
    while (i < a.length && j < b.length) {
      const x = a[i];
      const y = b[j];
      if (x <= y) i++;
      if (y <= x) j++;
      out[n++] = x < y ? x : y;
    }
    while (i < a.length) out[n++] = a[i++];
    while (j < b.length) out[n++] = b[j++];
    return out.slice(0, n);
  }

  function sameKeys(a, b) {
    return a.length === b.length && a.every((key, i) => key === b[i]);
  }

  function parseListUrl(raw) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('Invalid list URL');
    }
    if (url.protocol !== 'https:') throw new Error('List URL must start with https://');
    url.hash = '';
    return url;
  }

  function findSub(subs, id) {
    const sub = subs.find((s) => s.id === id);
    if (!sub) throw new Error('Unknown subscription');
    return sub;
  }

  function createService({ chrome, fetch, fetchLimits, statsDelayMs = 1000 }) {
    const storage = chrome.storage.local;

    async function read(...keys) {
      const stored = await storage.get(keys);
      return keys.map((key) => stored[key] ?? structuredClone(DEFAULTS[key]));
    }

    // Every read-modify-write runs through this queue. Each mutation lands in a
    // single storage.set, so being killed never leaves the index out of step.
    let tail = Promise.resolve();
    function mutate(fn) {
      const result = tail.then(fn);
      tail = result.catch(() => {});
      return result;
    }

    /** Reads `ss.counts`, or counts the real data when it is missing. */
    async function loadCounts() {
      const [counts] = await read(COUNTS);
      if (counts) return counts;
      return { user: 0, allow: 0, index: 0, ...countsOf(await storage.get([USER, ALLOW, INDEX])) };
    }

    /** All mutations write through this: it keeps `ss.counts` in the same storage.set as the data. */
    async function commit(writes) {
      const changed = countsOf(writes);
      if (Object.keys(changed).length) {
        writes = { ...writes, [COUNTS]: { ...(await loadCounts()), ...changed } };
      }
      await storage.set(writes);
    }

    /** Queued, so a concurrent mutation cannot be overwritten with older counts. */
    const restoreCounts = () => mutate(async () => {
      const counts = await loadCounts();
      await storage.set({ [COUNTS]: counts });
      return counts;
    });

    function packIndex(previous, index) {
      return {
        version: (previous?.version ?? 0) + 1,
        count: index.length,
        data: SS.index.encode(index),
      };
    }

    /** Compiles from the lists; `freshKeys` holds subscription keys not stored yet. */
    async function rebuildIndex(user, subs, freshKeys = {}) {
      const lists = [user];
      const toLoad = [];
      for (const { id, enabled } of subs) {
        if (!enabled) continue;
        if (freshKeys[id]) lists.push(freshKeys[id]);
        else toLoad.push(subKey(id));
      }
      const stored = await storage.get([INDEX, ...toLoad]);
      for (const key of toLoad) lists.push(stored[key] ?? []);
      return packIndex(stored[INDEX], SS.index.build(lists.flat()));
    }

    /** Adding keys only needs a merge, not every subscription read back. */
    async function extendIndex(user, addedKeys) {
      // With no index yet, start from the stored lists, which lack `addedKeys`.
      const index = (await read(INDEX))[0] ?? await rebuildIndex(user, (await read(SUBS))[0]);
      return packIndex(
        index,
        mergeIndexes(SS.index.decode(index.data), SS.index.build(addedKeys))
      );
    }

    async function addKeys(storageKey, entries, extraWrites) {
      const { keys, invalid } = parseEntries(entries);
      const [current] = await read(storageKey);
      const known = new Set(current);
      const fresh = keys.filter((key) => !known.has(key));
      const next = current.concat(fresh);
      if (fresh.length) {
        await commit({ [storageKey]: next, ...(await extraWrites?.(next, fresh)) });
      }
      return { added: fresh.length, invalid, total: next.length };
    }

    async function removeKeys(storageKey, keys, extraWrites) {
      const doomed = new Set(requireArray(keys, 'keys').map((k) => SS.keys.normalize(k)));
      const [current] = await read(storageKey);
      const next = current.filter((key) => !doomed.has(key));
      const removed = current.length - next.length;
      if (removed) await commit({ [storageKey]: next, ...(await extraWrites?.(next)) });
      return { removed, total: next.length };
    }

    async function rebuildForUser(user) {
      return { [INDEX]: await rebuildIndex(user, (await read(SUBS))[0]) };
    }

    const download = (url) => SS.fetchList(url, { chrome, fetch, limits: fetchLimits });

    async function addSub(rawUrl, name) {
      const url = parseListUrl(rawUrl);
      const assertNew = (subs) => {
        if (subs.some((s) => s.url === url.href)) throw new Error('Already subscribed to this list');
      };
      assertNew((await read(SUBS))[0]);
      const keys = await download(url.href);
      return mutate(async () => {
        const [subs, user] = await read(SUBS, USER);
        assertNew(subs);
        const sub = {
          id: SS.hash.hash53(url.href).toString(36),
          url: url.href,
          name: (typeof name === 'string' && name.trim()) || url.hostname + url.pathname,
          enabled: true,
          lastUpdated: Date.now(),
          count: keys.length,
          error: null,
        };
        subs.push(sub);
        await commit({
          [SUBS]: subs,
          [subKey(sub.id)]: keys,
          [INDEX]: await extendIndex(user, keys),
        });
        return { sub };
      });
    }

    /** Downloads outside the queue, so a slow server never blocks other changes. */
    async function refreshSubs(shouldRefresh) {
      const targets = (await read(SUBS))[0].filter(shouldRefresh);
      const results = await Promise.all(targets.map(({ id, url }) => download(url).then(
        (keys) => ({ id, keys }),
        (error) => ({ id, error: error.message })
      )));
      return mutate(async () => {
        const [subs, user] = await read(SUBS, USER);
        const writes = { [SUBS]: subs };
        const freshKeys = {};
        let indexChanged = false;
        for (const { id, keys, error } of results) {
          const sub = subs.find((s) => s.id === id);
          if (!sub) continue; // removed while downloading
          sub.error = error ?? null;
          if (error !== undefined) continue;
          sub.lastUpdated = Date.now();
          sub.count = keys.length;
          const stored = (await storage.get(subKey(id)))[subKey(id)] ?? [];
          if (sameKeys(stored, keys)) continue;
          writes[subKey(id)] = freshKeys[id] = keys;
          if (sub.enabled) indexChanged = true;
        }
        if (indexChanged) writes[INDEX] = await rebuildIndex(user, subs, freshKeys);
        if (results.length) await commit(writes);
        return { subs };
      });
    }

    let pendingBlocked = 0;
    let statsTimer = null;

    function flushStats() {
      statsTimer = null;
      return mutate(async () => {
        const n = pendingBlocked;
        const [stats] = await read(STATS);
        await commit({ [STATS]: { blockedTotal: stats.blockedTotal + n } });
        pendingBlocked -= n;
      });
    }

    const handlers = {
      async 'state:get'() {
        const [settings, stored, subs, stats] = await read(SETTINGS, COUNTS, SUBS, STATS);
        const { user, allow, index } = stored ?? await restoreCounts();
        return {
          settings: { ...DEFAULTS[SETTINGS], ...settings },
          counts: { user, allow, index },
          subs,
          stats: { blockedTotal: stats.blockedTotal + pendingBlocked },
        };
      },

      'settings:set': ({ patch }) => mutate(async () => {
        const [stored] = await read(SETTINGS);
        const settings = { ...DEFAULTS[SETTINGS], ...stored };
        for (const name of Object.keys(DEFAULTS[SETTINGS])) {
          const value = patch?.[name];
          if (value === undefined) continue;
          if (typeof value !== 'boolean') throw new Error(`"${name}" must be a boolean`);
          settings[name] = value;
        }
        await commit({ [SETTINGS]: settings });
        return { settings };
      }),

      'user:add': ({ entries }) => mutate(() => addKeys(USER, entries,
        async (user, fresh) => ({ [INDEX]: await extendIndex(user, fresh) }))),

      'user:remove': ({ keys }) => mutate(() => removeKeys(USER, keys, rebuildForUser)),

      'user:clear': () => mutate(async () => {
        const [user] = await read(USER);
        if (user.length) await commit({ [USER]: [], ...(await rebuildForUser([])) });
        return { total: 0 };
      }),

      async 'user:list'({ offset = 0, limit = 100, query }) {
        let [keys] = await read(USER);
        const text = typeof query === 'string' ? query.trim() : '';
        if (text) {
          const exact = SS.keys.normalize(text);
          const needle = text.toLowerCase().replace(/^@/, 'h:');
          keys = keys.filter((key) => key === exact || key.toLowerCase().includes(needle));
        }
        const start = Math.max(0, offset);
        return { keys: keys.slice(start, start + Math.max(0, limit)), total: keys.length };
      },

      async 'user:export'() {
        return { text: (await read(USER))[0].join('\n') };
      },

      'allow:add': ({ entries }) => mutate(() => addKeys(ALLOW, entries)),
      'allow:remove': ({ keys }) => mutate(() => removeKeys(ALLOW, keys)),
      async 'allow:list'() {
        return { keys: (await read(ALLOW))[0] };
      },

      'subs:add': ({ url, name }) => addSub(url, name),

      'subs:remove': ({ id }) => mutate(async () => {
        const [stored, user] = await read(SUBS, USER);
        const { enabled, builtin } = findSub(stored, id);
        if (builtin) throw new Error('The built-in subscription cannot be removed');
        const subs = stored.filter((s) => s.id !== id);
        await commit({
          [SUBS]: subs,
          ...(enabled && { [INDEX]: await rebuildIndex(user, subs) }),
        });
        await storage.remove(subKey(id));
        return { subs };
      }),

      'subs:toggle': ({ id, enabled }) => mutate(async () => {
        if (typeof enabled !== 'boolean') throw new Error('"enabled" must be a boolean');
        const [subs, user] = await read(SUBS, USER);
        const sub = findSub(subs, id);
        if (sub.enabled !== enabled) {
          sub.enabled = enabled;
          await commit({ [SUBS]: subs, [INDEX]: await rebuildIndex(user, subs) });
        }
        return { subs };
      }),

      async 'subs:refresh'({ id }) {
        if (id === undefined) return refreshSubs((s) => s.enabled);
        findSub((await read(SUBS))[0], id);
        return refreshSubs((s) => s.id === id);
      },

      async 'stats:add'({ n }) {
        if (!Number.isSafeInteger(n) || n < 0) throw new Error('"n" must be a non-negative integer');
        pendingBlocked += n;
        if (n > 0) statsTimer ??= setTimeout(() => flushStats().catch(logError), statsDelayMs);
        return {};
      },
    };

    const logError = (error) => console.warn('[Slop Shield]', error);

    async function handle(message) {
      try {
        const type = message?.type;
        if (!Object.hasOwn(handlers, type)) throw new Error(`Unknown message type: ${type}`);
        return { ok: true, ...(await handlers[type](message)) };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    }

    const initialise = (reason) => mutate(async () => {
      const keys = [...Object.keys(DEFAULTS), INDEX, COUNTS];
      const stored = await storage.get(keys);
      const writes = {};
      for (const key of Object.keys(DEFAULTS)) {
        if (stored[key] === undefined) writes[key] = structuredClone(DEFAULTS[key]);
      }
      // An update may ship a different hash, which would orphan the old index.
      if (!stored[INDEX] || reason === 'update') {
        writes[INDEX] = await rebuildIndex(stored[USER] ?? [], stored[SUBS] ?? []);
      }
      if (!stored[COUNTS]) writes[COUNTS] = await loadCounts();
      if (Object.keys(writes).length) await commit(writes);
    });

    /** Adds the built-in list when it is missing, and downloads it if never tried. */
    async function ensureBuiltin() {
      await mutate(async () => {
        const [subs] = await read(SUBS);
        const existing = subs.find((s) => s.id === BUILTIN_SUB.id);
        if (existing?.url === BUILTIN_SUB.url) return;
        // An update that moves the list must not undo the user's on/off choice.
        if (existing) existing.url = BUILTIN_SUB.url;
        else subs.unshift({ ...BUILTIN_SUB });
        await commit({ [SUBS]: subs });
      });
      // Also true when the worker was killed during the first download. A recorded
      // error waits for the alarm instead of retrying on every worker start.
      const untried = (s) =>
        s.id === BUILTIN_SUB.id && s.enabled && s.lastUpdated === null && s.error === null;
      if ((await read(SUBS))[0].some(untried)) await refreshSubs(untried);
    }

    // Alarms may not survive a browser restart; recreating an existing one
    // would push its next run back, so look first.
    async function ensureAlarm() {
      if (await chrome.alarms.get(ALARM)) return;
      await chrome.alarms.create(ALARM, { periodInMinutes: REFRESH_MINUTES });
    }

    /** Must run synchronously at the top level of the service worker. */
    function register() {
      chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        handle(message).then(sendResponse);
        return true;
      });
      chrome.runtime.onInstalled.addListener(({ reason }) => initialise(reason).catch(logError));
      // Covers browsers that are never open for 24 h in a row.
      chrome.runtime.onStartup.addListener(() => {
        const staleBefore = Date.now() - REFRESH_MINUTES * 60_000;
        return refreshSubs((s) => s.enabled && s.lastUpdated < staleBefore).catch(logError);
      });
      chrome.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name === ALARM) return refreshSubs((s) => s.enabled).catch(logError);
      });
      ensureAlarm().catch(logError);
      ensureBuiltin().catch(logError);
    }

    return { handle, register };
  }

  SS.createService = createService;
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
