'use strict';

importScripts(
  '../core/keys.js',
  '../core/hash.js',
  '../core/index.js',
  'fetch-list.js',
  'service.js'
);

SS.createService({ chrome, fetch: (url, init) => fetch(url, init) }).register();
