'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { extract, extractWatch } = require('../../src/content/bridge.js');

const ID_A = 'UC' + 'a'.repeat(22);
const ID_B = 'UC' + 'b'.repeat(22);
const browse = (id, url) => ({ browseEndpoint: { browseId: id, canonicalBaseUrl: url } });
const byline = (id, url) => ({ runs: [{ text: 'x', navigationEndpoint: browse(id, url) }] });
const tap = (command) => ({ innertubeCommand: command });

function lockup(contentId, channels, watchId = contentId) {
  return {
    contentImage: {},
    metadata: {
      lockupMetadataViewModel: {
        image: { decoratedAvatarViewModel: { rendererContext: { commandContext: {
          onTap: tap(browse(...channels[0])) } } } },
        metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: channels.map(
          (c) => ({ text: { commandRuns: [{ onTap: tap(browse(...c)) }] } })) }] } },
        menuButton: { onTap: tap(browse(ID_B, '/@menu')) },
      },
    },
    contentId,
    rendererContext: { commandContext: { onTap: tap({ watchEndpoint: { videoId: watchId } }) } },
  };
}

test('home grid item: lockup inside a rich item', () => {
  const data = { content: { lockupViewModel: lockup('ydEMNzksm2M', [[ID_A, '/@CodyHales']]) } };
  assert.deepStrictEqual(extract(data), { v: 'ydEMNzksm2M', c: [ID_A, '/@CodyHales'] });
});

test('lockup: every collaborator counts, menu entries do not', () => {
  const data = lockup('ydEMNzksm2M', [[ID_A, '/@a'], [ID_B, '/@b']]);
  assert.deepStrictEqual(extract(data).c, [ID_A, '/@a', ID_B, '/@b']);
  assert.ok(!extract(lockup('ydEMNzksm2M', [[ID_A, '/@a']])).c.includes('/@menu'));
});

test('a mix is judged by its seed video, a playlist by its owner only', () => {
  assert.strictEqual(extract(lockup('RDbHUvykXL8Og', [[ID_A, '/@a']], 'bHUvykXL8Og')).v, 'bHUvykXL8Og');
  assert.deepStrictEqual(extract(lockup('PL12345678901234', [[ID_A, '/@a']], 'bHUvykXL8Og')),
    { v: '', c: [ID_A, '/@a'] });
});

test('search result and playlist entry', () => {
  const data = { videoId: 'rFZHOHl-L8A', ownerText: byline(ID_A, '/channel/' + ID_A),
    shortBylineText: byline(ID_A, '/channel/' + ID_A),
    detailedMetadataSnippets: [{ snippetText: byline(ID_B, '/@other') }] };
  assert.deepStrictEqual(extract(data), { v: 'rFZHOHl-L8A', c: [ID_A, '/channel/' + ID_A] });
});

test('Shorts tile: video id without a channel', () => {
  const data = { entityId: 'shorts-shelf-item-x', onTap: tap({ reelWatchEndpoint: { videoId: 'EVnRAa7oVWk' } }) };
  assert.deepStrictEqual(extract(data), { v: 'EVnRAa7oVWk', c: [] });
  assert.deepStrictEqual(extract({ content: { shortsLockupViewModel: data } }), { v: 'EVnRAa7oVWk', c: [] });
});

test('Shorts player: channel bar only, not channels mentioned elsewhere', () => {
  const data = {
    command: { reelWatchEndpoint: { videoId: 'EVnRAa7oVWk' } },
    reelPlayerOverlayRenderer: { metapanel: { items: [
      { title: browse(ID_B, '/@mentioned') },
      { reelChannelBarViewModel: { name: browse(ID_A, '/@RankByEysi/shorts') } },
    ] } },
  };
  assert.deepStrictEqual(extract(data), { v: 'EVnRAa7oVWk', c: [ID_A, '/@RankByEysi/shorts'] });
});

test('ads and unknown shapes are not items', () => {
  assert.strictEqual(extract({ content: { adSlotRenderer: { videoId: 'EVnRAa7oVWk' } } }), null);
  assert.strictEqual(extract(null), null);
  assert.strictEqual(extract({ title: 'x' }), null);
});

test('watch page: end screen and autoplay entries', () => {
  const entry = (v) => ({ videoId: v, shortBylineText: byline(ID_A, '/@a') });
  const list = extractWatch({ playerOverlays: { playerOverlayRenderer: {
    endScreen: { watchNextEndScreenRenderer: { results: [{ endScreenVideoRenderer: entry('Iw9Ac9TatKY') }] } },
    autoplay: { playerOverlayAutoplayRenderer: { videoId: 'no7bsTQrmFY', byline: byline(ID_A, '/@a') } },
  } } });
  assert.deepStrictEqual(list.map((i) => i.v), ['Iw9Ac9TatKY']);
  assert.deepStrictEqual(extractWatch(null), []);
});
