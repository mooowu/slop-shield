(function (SS) {
  'use strict';

  const ui = SS.ui;
  const $ = (id) => document.getElementById(id);
  const status = $('status');
  let tab = { kind: 'other', key: null };

  async function loadState() {
    const state = await ui.send('state:get');
    if (!state.ok) return ui.showStatus(status, state.error, true);
    $('enabled').checked = state.settings.enabled;
    $('refill').checked = state.settings.refill;
    $('blocked').textContent = ui.formatNumber(state.stats.blockedTotal);
    $('channels').textContent = ui.formatNumber(state.counts.user);
  }

  /** `tab.url` is readable without the "tabs" permission because youtube.com is a host permission. */
  async function loadTab() {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = ui.channelFromTab((active && active.url) || '');
    if (tab.kind === 'video') {
      $('tab-note').textContent = '영상 주소에는 채널 정보가 없습니다. 채널 페이지로 이동해서 차단하세요.';
    }
    if (!tab.key) return;
    const { label } = ui.describeKey(tab.key);
    const response = await ui.send('user:list', { offset: 0, limit: 20, query: tab.key });
    const registered = response.ok && response.keys.includes(tab.key);
    $('tab-note').textContent = registered ? `${label} 채널은 이미 등록되어 있습니다.` : label;
    ui.setDisabled($('block-tab'), registered);
  }

  async function add(entry) {
    const response = await ui.send('user:add', { entries: [entry] });
    if (!response.ok) {
      ui.showStatus(status, response.error, true);
      return false;
    }
    $('channels').textContent = ui.formatNumber(response.total);
    ui.showStatus(status, response.added ? '차단 목록에 등록했습니다.' : '이미 등록한 채널입니다.');
    return true;
  }

  for (const name of ['enabled', 'refill']) {
    ui.bindSetting($(name), name, (response) => {
      ui.showStatus(status, response.ok ? '' : response.error, !response.ok);
    });
  }

  $('block-tab').addEventListener('click', () => ui.run($('block-tab'), async () => {
    if (await add(tab.key)) await loadTab();
  }));

  $('add-form').addEventListener('submit', (event) => {
    event.preventDefault();
    ui.run($('add-submit'), async () => {
      const input = $('add-input');
      const key = SS.keys.normalize(input.value.trim());
      if (!key) {
        ui.showStatus(status, '채널 ID, @핸들, 채널 주소 중 하나를 입력하세요.', true);
        return input.focus();
      }
      if (await add(key)) {
        input.value = '';
        if (key === tab.key) await loadTab();
      }
    });
  });

  $('open-options').addEventListener('click', (event) => {
    event.preventDefault();
    chrome.runtime.openOptionsPage();
    window.close();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes['ss.settings'] || changes['ss.user'] || changes['ss.stats']) loadState();
  });

  ui.linkRepo(document);
  loadState();
  loadTab();
})(globalThis.SS);
