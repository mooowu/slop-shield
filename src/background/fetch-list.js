(function (SS) {
  'use strict';

  // Chrome kills a service worker whose fetch() has not answered within 30 s,
  // so give up on the headers before that; the body gets longer.
  const DEFAULTS = { headersMs: 25_000, bodyMs: 120_000, maxBytes: 64 * 1024 * 1024 };

  async function readText(response, maxBytes) {
    const tooLarge = () => new Error(`List is larger than ${Math.floor(maxBytes / 1048576)} MB`);
    if (Number(response.headers.get('content-length')) > maxBytes) throw tooLarge();
    if (!response.body) return '';
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) throw tooLarge();
      text += decoder.decode(value, { stream: true });
    }
  }

  /** Downloads and parses one list; rejects with a message fit for the UI. */
  async function fetchList(url, { chrome, fetch, limits }) {
    const { headersMs, bodyMs, maxBytes } = { ...DEFAULTS, ...limits };
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => {
      timedOut = true;
      controller.abort();
    };
    let timer = setTimeout(abort, headersMs);
    try {
      let response;
      try {
        response = await fetch(url, {
          signal: controller.signal,
          credentials: 'omit',
          cache: 'no-cache',
        });
      } catch (error) {
        if (timedOut) throw error;
        // A blocked cross-origin request and a dead network look identical here.
        const { origin } = new URL(url);
        const permitted = await chrome.permissions.contains({ origins: [origin + '/*'] });
        throw new Error(permitted
          ? `Could not download the list: ${error.message}`
          : `No permission to access ${origin}`);
      }
      clearTimeout(timer);
      timer = setTimeout(abort, bodyMs);
      if (!response.ok) throw new Error(`Server answered HTTP ${response.status}`);
      const { keys, invalid } = SS.keys.parseList(await readText(response, maxBytes));
      // Only junk is typically a login or error page served with status 200;
      // a list of nothing but comments is a valid, empty one.
      if (keys.length === 0 && invalid > 0) throw new Error('No channels found in the list');
      return keys;
    } catch (error) {
      if (timedOut) throw new Error('Timed out downloading the list');
      throw error;
    } finally {
      clearTimeout(timer);
      controller.abort(); // stops a body we rejected part-way
    }
  }

  SS.fetchList = fetchList;
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
