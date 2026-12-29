// Runs in the page's MAIN world. Strictly read-only: it answers "which video and which channels
// does this element show?" from the renderer data YouTube keeps on its own elements, and patches
// nothing. It must not leak globals into the page, hence no SS namespace here.
//
// Protocol (synchronous): the isolated world dispatches `ss-query` on an element; the reply is an
// `ss-reply` event on `window` whose detail is a JSON string (objects do not cross worlds).
(function () {
  'use strict';

  const MAX_DEPTH = 14;

  function collectChannels(node, out, depth) {
    if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return;
    const browse = node.browseEndpoint;
    if (browse && typeof browse === 'object') {
      const id = browse.browseId;
      if (typeof id === 'string' && id.startsWith('UC')) {
        if (!out.includes(id)) out.push(id);
        const url = browse.canonicalBaseUrl;
        if (typeof url === 'string' && url && !out.includes(url)) out.push(url);
      }
      return;
    }
    for (const key in node) collectChannels(node[key], out, depth + 1);
  }

  function findKey(node, name, depth) {
    if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return null;
    if (node[name]) return node[name];
    for (const key in node) {
      const hit = findKey(node[key], name, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  // { richItemRenderer: { content: { lockupViewModel: {...} } } } -> the innermost renderer.
  function unwrap(data) {
    let name = '';
    for (let i = 0; i < 6 && data; i++) {
      if (data.content && typeof data.content === 'object' && !data.metadata) {
        data = data.content;
        continue;
      }
      const keys = Object.keys(data);
      if (!keys.length || !/(Renderer|ViewModel)$/.test(keys[0]) || keys.length > 2) break;
      name = keys[0];
      data = data[name];
    }
    return { name, data };
  }

  function commandOf(tap) {
    return (tap && tap.innertubeCommand) || {};
  }

  // -> { v: videoId | '', c: raw channel references } or null when the data is not a video item.
  function extract(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const { name, data } = unwrap(raw);
    if (!data || /^ad[A-Z]|promo/i.test(name)) return null;
    const c = [];

    const overlay = data.reelPlayerOverlayRenderer;
    if (overlay) {
      // Only the channel bar: titles of Shorts may mention other channels.
      collectChannels(findKey(overlay, 'reelChannelBarViewModel', 0) ||
        findKey(overlay, 'reelPlayerHeaderRenderer', 0), c, 0);
      const endpoint = data.command && data.command.reelWatchEndpoint;
      return { v: (endpoint && endpoint.videoId) || '', c };
    }

    const meta = data.metadata && data.metadata.lockupMetadataViewModel;
    if (meta || data.contentId) {
      if (meta) {
        collectChannels(meta.image, c, 0);
        collectChannels(meta.metadata, c, 0);
      }
      const context = data.rendererContext && data.rendererContext.commandContext;
      const watch = commandOf(context && context.onTap).watchEndpoint;
      const id = data.contentId || '';
      // A playlist belongs to its owner, not to its first video; a mix (RD...) has no owner.
      const v = /^[\w-]{11}$/.test(id) ? id : /^RD/.test(id) && watch ? watch.videoId || '' : '';
      return { v, c };
    }

    const reel = commandOf(data.onTap).reelWatchEndpoint;
    if (reel) return { v: reel.videoId || '', c };

    for (const field of ['shortBylineText', 'longBylineText', 'ownerText', 'bylineText',
      'channelThumbnailSupportedRenderers', 'channelThumbnail']) {
      collectChannels(data[field], c, 0);
    }
    if (typeof data.videoId === 'string') return { v: data.videoId, c };
    return c.length ? { v: '', c } : null;
  }

  function dataOf(el) {
    if (el.data && typeof el.data === 'object') return el.data;
    const props = el.rawProps;
    if (props) {
      const data = typeof props.data === 'function' ? props.data() : props.data;
      if (data && typeof data === 'object') return data;
    }
    const controller = el.polymerController;
    return (controller && controller.data) || null;
  }

  // Videos the page knows about but does not render as list items.
  function extractWatch(data) {
    const overlay = data && data.playerOverlays && data.playerOverlays.playerOverlayRenderer;
    if (!overlay) return [];
    const list = [];
    const add = (renderer) => {
      const info = renderer && extract(renderer);
      if (info && info.v && info.c.length) list.push(info);
    };
    const end = overlay.endScreen && overlay.endScreen.watchNextEndScreenRenderer;
    for (const entry of (end && end.results) || []) {
      add(entry.endScreenVideoRenderer || entry.lockupViewModel || entry);
    }
    add(overlay.autoplay && overlay.autoplay.playerOverlayAutoplayRenderer);
    return list;
  }

  function answer(el) {
    if (el.nodeType === 9) {
      const cfg = window.ytcfg;
      return { clientVersion: (cfg && cfg.get && cfg.get('INNERTUBE_CLIENT_VERSION')) || '' };
    }
    if (el.localName === 'ytd-watch-flexy') return { list: extractWatch(dataOf(el)) };
    if (el.localName === 'ytd-shorts') {
      const controller = el.polymerController || el;
      const sequence = controller.shortsProcessedSequence;
      return { ids: Array.isArray(sequence) ? sequence.map((s) => (s && s.videoId) || '') : [] };
    }
    const own = extract(dataOf(el));
    if (own) return own;
    const inner = el.querySelector('ytm-shorts-lockup-view-model, yt-lockup-view-model');
    return inner ? extract(dataOf(inner)) : null;
  }

  if (typeof window === 'undefined') {
    module.exports = { extract, extractWatch };
    return;
  }

  window.addEventListener('ss-query', (event) => {
    event.stopImmediatePropagation();
    let reply = null;
    try {
      reply = answer(event.target);
    } catch { /* unknown data shape: the isolated world falls back to the DOM */ }
    window.dispatchEvent(new CustomEvent('ss-reply', { detail: JSON.stringify(reply) }));
  }, true);
})();
