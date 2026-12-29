'use strict';
// Runs the real sw.js in a fresh global, the way Chrome does, against fakes.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SW = path.join(__dirname, '../../src/background/sw.js');

function createBrowser() {
  return { data: {}, alarms: new Map(), alarmCreates: 0, setCalls: 0, permitted: true, lists: {} };
}

/** Each call is a cold start; only `browser` survives between them. */
function startWorker(browser) {
  const events = {};
  const event = (name) => ({ addListener: (fn) => { events[name] = fn; } });
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          const out = {};
          for (const key of [].concat(keys)) {
            if (key in browser.data) out[key] = structuredClone(browser.data[key]);
          }
          return out;
        },
        async set(items) {
          browser.setCalls++;
          await new Promise(setImmediate);
          if (browser.failSet) throw new Error('disk full');
          Object.assign(browser.data, structuredClone(items));
        },
        async remove(key) {
          delete browser.data[key];
        },
      },
    },
    runtime: {
      onMessage: event('message'),
      onInstalled: event('installed'),
      onStartup: event('startup'),
    },
    alarms: {
      async get(name) { return browser.alarms.get(name); },
      async create(name, info) {
        browser.alarmCreates++;
        browser.alarms.set(name, info);
      },
      onAlarm: event('alarm'),
    },
    permissions: { async contains() { return browser.permitted; } },
  };

  // `lists` maps a URL to text, a Response factory, or an Error.
  async function fetch(url, init) {
    const entry = browser.lists[url];
    if (entry instanceof Error) throw entry;
    if (typeof entry === 'function') return entry(init);
    return entry === undefined ? new Response('nope', { status: 404 }) : new Response(entry);
  }

  const context = vm.createContext({
    chrome, fetch, console, URL, TextDecoder, AbortController,
    setTimeout, clearTimeout, atob, btoa, structuredClone,
  });
  const run = (file) => vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  context.importScripts = (...files) => {
    for (const file of files) run(path.resolve(path.dirname(SW), file));
  };
  run(SW);

  return {
    events,
    context,
    chrome,
    fetch,
    send(message) {
      return new Promise((resolve, reject) => {
        // JSON like chrome.runtime; also gives plain main-realm objects.
        const reply = (r) => resolve(JSON.parse(JSON.stringify(r)));
        const async = events.message(JSON.parse(JSON.stringify(message)), {}, reply);
        if (async !== true) reject(new Error('listener must return true'));
      });
    },
  };
}

module.exports = { createBrowser, startWorker };
