(function (SS) {
  'use strict';

  const ui = SS.ui;
  const $ = (id) => document.getElementById(id);
  const num = ui.formatNumber;
  const PAGE_SIZE = 20;
  // Above this a paste is held as an attachment: laying out 100k+ lines in a textarea stalls the page.
  const PASTE_LIMIT = 100 * 1024;

  const button = (text, onClick) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = text;
    element.addEventListener('click', () => ui.run(element, onClick));
    return element;
  };

  /** Re-renders a container without dropping keyboard focus from the same logical control. */
  function renderKeepingFocus(container, render) {
    const active = document.activeElement;
    const id = container.contains(active) ? active.dataset.focus : null;
    render();
    if (!id) return;
    for (const element of container.querySelectorAll('[data-focus]')) {
      if (element.dataset.focus === id) return element.focus();
    }
  }

  // ---- Paged key lists (registered channels, allow list) ----

  /**
   * `load({ offset, limit, query })` resolves to `{ ok, keys, total }`.
   * `extraAction` is another button for the selection: `{ text, run(keys) }`.
   */
  function createKeyList(root, { load, removeType, status, emptyText, onTotal, extraAction }) {
    root.append($('list-template').content.cloneNode(true));
    const list = root.querySelector('ul');
    const empty = root.querySelector('.empty');
    const pagerRow = root.querySelector('.pager');
    const range = root.querySelector('.range');
    const removeButton = root.querySelector('[data-act="remove"]');
    const goButtons = [...root.querySelectorAll('[data-go]')];
    const pager = ui.createPager(PAGE_SIZE);
    const selected = new Set();
    const selectionButtons = [removeButton];
    if (extraAction) {
      const extra = button(extraAction.text, () => extraAction.run([...selected]));
      removeButton.after(extra);
      selectionButtons.push(extra);
    }

    function renderSelection() {
      removeButton.textContent = selected.size ? `선택 삭제 (${num(selected.size)})` : '선택 삭제';
      for (const element of selectionButtons) ui.setDisabled(element, selected.size === 0);
    }

    function renderRow(key) {
      const { label, href } = ui.describeKey(key);
      const item = document.createElement('li');
      const wrap = document.createElement('label');
      const box = document.createElement('input');
      const text = document.createElement('span');
      wrap.className = 'key';
      box.type = 'checkbox';
      box.checked = selected.has(key);
      box.dataset.focus = key;
      box.addEventListener('change', () => {
        if (box.checked) selected.add(key);
        else selected.delete(key);
        renderSelection();
      });
      text.textContent = label;
      wrap.append(box, text);
      item.append(wrap);
      if (href) {
        const link = document.createElement('a');
        link.href = href;
        link.target = '_blank';
        link.rel = 'noreferrer';
        link.textContent = '채널 보기';
        link.setAttribute('aria-label', label + ' 채널 보기');
        link.dataset.focus = 'link ' + key;
        item.append(link);
      }
      return item;
    }

    function render(keys) {
      renderKeepingFocus(list, () => list.replaceChildren(...keys.map(renderRow)));
      empty.hidden = pager.total > 0;
      empty.textContent = pager.query ? '검색 결과가 없습니다.' : emptyText;
      pagerRow.hidden = pager.total === 0;
      range.textContent = `${num(pager.from)}–${num(pager.to)} / ${num(pager.total)}`;
      for (const element of goButtons) {
        const back = element.dataset.go === 'first' || element.dataset.go === 'prev';
        ui.setDisabled(element, back ? !pager.hasPrev : !pager.hasNext);
        element.hidden = pager.pageCount === 1;
      }
      renderSelection();
    }

    async function reload() {
      const request = pager.request();
      const response = await load(request);
      if (!pager.isCurrent(request)) return;
      if (!response.ok) return ui.showStatus(status, response.error, true);
      if (pager.setTotal(response.total)) return reload();
      if (onTotal && !pager.query) onTotal(response.total);
      render(response.keys);
    }

    for (const element of goButtons) {
      element.addEventListener('click', () => ui.run(element, () => {
        pager.go(element.dataset.go);
        return reload();
      }));
    }

    removeButton.addEventListener('click', () => ui.run(removeButton, async () => {
      const response = await ui.send(removeType, { keys: [...selected] });
      if (!response.ok) return ui.showStatus(status, response.error, true);
      selected.clear();
      ui.showStatus(status, `${num(response.removed)}개를 삭제했습니다.`);
      await reload();
    }));

    return {
      reload,
      search(query) {
        if (!pager.setQuery(query)) return;
        selected.clear();
        reload();
      },
      clearSelection() {
        selected.clear();
        renderSelection();
      },
    };
  }

  async function copyForReport(keys) {
    const report = ui.toReportLines(keys);
    if (report.copied) {
      try {
        await navigator.clipboard.writeText(report.text);
      } catch (error) {
        return ui.showStatus($('user-status'), `복사하지 못했습니다. (${error.message})`, true);
      }
    }
    ui.showStatus($('user-status'), ui.summarizeReport(report), !report.copied);
  }

  const userList = createKeyList($('user-list'), {
    load: ({ offset, limit, query }) => ui.send('user:list', query ? { offset, limit, query } : { offset, limit }),
    removeType: 'user:remove',
    status: $('user-status'),
    emptyText: '아직 등록한 채널이 없습니다. 위에서 목록을 붙여 넣어 등록하세요.',
    onTotal: (total) => { $('user-count').textContent = num(total); },
    extraAction: { text: 'GitHub 제보용으로 복사', run: copyForReport },
  });

  const allowList = createKeyList($('allow-list'), {
    async load({ offset, limit }) {
      const response = await ui.send('allow:list');
      if (!response.ok) return response;
      return { ok: true, keys: response.keys.slice(offset, offset + limit), total: response.keys.length };
    },
    removeType: 'allow:remove',
    status: $('allow-status'),
    emptyText: '허용한 채널이 없습니다.',
  });

  // ---- Bulk registration ----

  const bulkText = $('bulk-text');
  const preview = $('bulk-preview');
  const bulkStatus = $('bulk-status');
  // Attachments: { name, parsed: { keys, invalid } | null, progress, done: Promise }.
  let sources = [];
  let typed = { keys: [], invalid: 0 };
  let typedTicket = 0;
  let typedTimer = 0;
  let submitting = false;

  function renderPreview() {
    const parsed = [typed, ...sources.map((source) => source.parsed)];
    const pending = sources.filter((source) => !source.parsed);
    if (pending.length) {
      const progress = pending.reduce((sum, source) => sum + source.progress, 0) / pending.length;
      preview.textContent = `목록 확인 중 ${Math.round(progress * 100)}%`;
    } else {
      const valid = parsed.reduce((sum, item) => sum + item.keys.length, 0);
      const invalid = parsed.reduce((sum, item) => sum + item.invalid, 0);
      preview.textContent = valid || invalid
        ? `등록 가능 ${num(valid)}개` + (invalid ? `, 인식할 수 없는 줄 ${num(invalid)}개` : '')
        : '';
    }
    ui.setDisabled($('bulk-submit'), submitting || (!sources.length && !bulkText.value));
  }

  function renderSources() {
    $('sources').replaceChildren(...sources.map((source) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = source.name;
      const remove = button('빼기', () => {
        sources = sources.filter((other) => other !== source);
        renderSources();
        renderPreview();
        bulkText.focus();
      });
      remove.setAttribute('aria-label', source.name + ' 빼기');
      item.append(name, remove);
      return item;
    }));
  }

  function addSource(name, readText, csv) {
    const source = { name, parsed: null, progress: 0, done: null };
    const isStale = () => !sources.includes(source);
    source.done = (async () => {
      try {
        const parsed = await ui.parseInSlices(await readText(), {
          csv,
          isStale,
          onProgress(progress) {
            source.progress = progress;
            renderPreview();
          },
        });
        if (parsed) source.parsed = parsed;
      } catch (error) {
        sources = sources.filter((other) => other !== source);
        renderSources();
        ui.showStatus(bulkStatus, `${name} 파일을 읽지 못했습니다. (${error.message})`, true);
      }
      renderPreview();
    })();
    sources.push(source);
    ui.showStatus(bulkStatus, '');
    renderSources();
    renderPreview();
  }

  function addFiles(files) {
    for (const file of files) {
      if (!/\.(txt|csv)$/i.test(file.name)) {
        ui.showStatus(bulkStatus, `${file.name}: .txt 또는 .csv 파일만 넣을 수 있습니다.`, true);
        continue;
      }
      addSource(`${file.name} (${ui.formatBytes(file.size)})`, () => file.text(), /\.csv$/i.test(file.name));
    }
  }

  async function parseTyped() {
    clearTimeout(typedTimer);
    const ticket = ++typedTicket;
    const parsed = await ui.parseInSlices(bulkText.value, { isStale: () => ticket !== typedTicket });
    if (!parsed || ticket !== typedTicket) return;
    typed = parsed;
    renderPreview();
  }

  bulkText.addEventListener('input', () => {
    typedTicket++;
    clearTimeout(typedTimer);
    typedTimer = setTimeout(parseTyped, 300);
  });

  bulkText.addEventListener('paste', (event) => {
    const text = event.clipboardData.getData('text/plain');
    if (text.length + bulkText.textLength <= PASTE_LIMIT) return;
    event.preventDefault();
    addSource(`붙여 넣은 목록 (${ui.formatBytes(text.length)})`, async () => text, false);
  });

  $('pick-file').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', () => {
    addFiles($('file').files);
    $('file').value = '';
  });

  // A file dropped beside the zone would otherwise replace this page.
  const hasFiles = (event) => event.dataTransfer && event.dataTransfer.types.includes('Files');
  document.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    const inside = $('drop').contains(event.target);
    event.dataTransfer.dropEffect = inside ? 'copy' : 'none';
    $('drop').classList.toggle('over', inside);
  });
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) $('drop').classList.remove('over');
  });
  document.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    $('drop').classList.remove('over');
    if ($('drop').contains(event.target)) addFiles(event.dataTransfer.files);
  });

  async function submitBulk() {
    await Promise.all([parseTyped(), ...sources.map((source) => source.done)]);
    const sent = sources.slice();
    const sentText = bulkText.value;
    const all = new Set(typed.keys);
    let invalid = typed.invalid;
    for (const source of sent) {
      for (const key of source.parsed.keys) all.add(key);
      invalid += source.parsed.invalid;
    }
    if (!all.size) {
      return ui.showStatus(bulkStatus, '등록할 수 있는 채널이 없습니다. 채널 ID, @핸들, 채널 주소인지 확인하세요.', true);
    }

    ui.showStatus(bulkStatus, `${num(all.size)}개 등록 중…`);
    let added = 0;
    let total = 0;
    for (const entries of ui.batchEntries([...all])) {
      const response = await ui.send('user:add', { entries });
      if (!response.ok) {
        const partial = added ? ` ${num(added)}개는 이미 등록되었습니다.` : '';
        return ui.showStatus(bulkStatus, `등록하지 못했습니다. ${response.error}${partial}`, true);
      }
      added += response.added;
      invalid += response.invalid;
      total = response.total;
    }

    const parts = [`${num(added)}개를 등록했습니다.`];
    if (all.size > added) parts.push(`이미 있던 채널 ${num(all.size - added)}개는 건너뛰었습니다.`);
    if (invalid) parts.push(`인식할 수 없는 줄 ${num(invalid)}개는 제외했습니다.`);
    parts.push(`현재 총 ${num(total)}개입니다.`);
    ui.showStatus(bulkStatus, parts.join(' '));
    sources = sources.filter((source) => !sent.includes(source));
    if (bulkText.value === sentText) bulkText.value = '';
    renderSources();
    await parseTyped();
    refresh('user', 'state');
  }

  $('bulk-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting || ui.isDisabled($('bulk-submit'))) return;
    submitting = true;
    renderPreview();
    try {
      await submitBulk();
    } finally {
      submitting = false;
      renderPreview();
    }
  });

  // ---- Registered channels ----

  let searchTimer = 0;
  $('user-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => userList.search(ui.toQuery($('user-search').value)), 250);
  });

  $('user-export').addEventListener('click', () => ui.run($('user-export'), async () => {
    const response = await ui.send('user:export');
    if (!response.ok) return ui.showStatus($('user-status'), response.error, true);
    if (!response.text) return ui.showStatus($('user-status'), '내보낼 채널이 없습니다.');
    const url = URL.createObjectURL(new Blob([response.text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'slop-shield-channels.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    ui.showStatus($('user-status'), 'slop-shield-channels.txt 파일로 내보냈습니다.');
  }));

  $('user-clear').addEventListener('click', () => {
    $('clear-count').textContent = $('user-count').textContent;
    $('clear-dialog').returnValue = '';
    $('clear-dialog').showModal();
  });
  $('clear-dialog').addEventListener('close', () => {
    if ($('clear-dialog').returnValue !== 'clear') return;
    ui.run($('user-clear'), async () => {
      const response = await ui.send('user:clear');
      if (!response.ok) return ui.showStatus($('user-status'), response.error, true);
      userList.clearSelection();
      ui.showStatus($('user-status'), '등록한 채널을 모두 삭제했습니다.');
      refresh('user', 'state');
    });
  });

  // ---- Subscriptions ----

  const subsStatus = $('subs-status');
  let subs = [];

  function renderSub(sub) {
    const item = document.createElement('li');
    const info = document.createElement('div');
    const title = document.createElement('h3');
    const address = document.createElement('p');
    const meta = document.createElement('p');
    const actions = document.createElement('div');
    const toggle = document.createElement('input');
    const name = sub.name || sub.url;

    title.textContent = name;
    if (sub.builtin) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '기본 목록';
      title.append(' ', badge);
    }
    address.className = 'meta muted';
    address.textContent = sub.url;
    meta.className = 'meta muted num';
    meta.textContent = ui.describeSub(sub);
    info.append(title, ...(name === sub.url ? [] : [address]), meta);
    if (sub.error) {
      const error = document.createElement('p');
      error.className = 'meta error';
      error.textContent = '업데이트 실패: ' + ui.translateError(sub.error);
      info.append(error);
    }

    toggle.type = 'checkbox';
    toggle.className = 'switch';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', name + ' 사용');
    toggle.checked = sub.enabled;
    toggle.dataset.focus = 'toggle ' + sub.id;
    toggle.addEventListener('change', async () => {
      const response = await ui.send('subs:toggle', { id: sub.id, enabled: toggle.checked });
      applySubs(response, '');
    });

    const refreshOne = button('새로고침', async () => {
      // No prompt when access is already granted; asks again if the user revoked it.
      await requestAccess(new URL(sub.url).origin).catch(() => false);
      ui.showStatus(subsStatus, `${name} 새로고침 중…`);
      const response = await ui.send('subs:refresh', { id: sub.id });
      const updated = response.ok && response.subs.find((other) => other.id === sub.id);
      applySubs(response, updated && !updated.error ? `${name}: ${ui.describeSub(updated)}` : '');
    });
    refreshOne.dataset.focus = 'refresh ' + sub.id;
    refreshOne.setAttribute('aria-label', name + ' 새로고침');

    const remove = button('삭제', async () => {
      const response = await ui.send('subs:remove', { id: sub.id });
      applySubs(response, `${name} 구독을 삭제했습니다.`);
      if (response.ok) await releaseAccess(new URL(sub.url).origin);
    });
    remove.className = 'danger';
    remove.dataset.focus = 'remove ' + sub.id;
    remove.setAttribute('aria-label', name + ' 삭제');

    actions.className = 'actions';
    actions.append(toggle, refreshOne, ...(sub.builtin ? [] : [remove]));
    item.append(info, actions);
    return item;
  }

  function renderSubs() {
    renderKeepingFocus($('subs-list'), () => $('subs-list').replaceChildren(...ui.orderSubs(subs).map(renderSub)));
    $('subs-empty').hidden = subs.length > 0;
    $('subs-all').hidden = subs.length < 2;
  }

  function applySubs(response, message) {
    if (response.ok) subs = response.subs;
    // Also on failure: puts a refused toggle back.
    renderSubs();
    ui.showStatus(subsStatus, response.ok ? message : response.error, !response.ok);
    refresh('state');
  }

  const requestAccess = (origin) => chrome.permissions.request({ origins: [origin + '/*'] });

  /** Gives back host access once no subscription needs it. */
  async function releaseAccess(origin) {
    if (subs.some((sub) => new URL(sub.url).origin === origin)) return;
    await chrome.permissions.remove({ origins: [origin + '/*'] }).catch(() => {});
  }

  $('subs-form').addEventListener('submit', (event) => {
    event.preventDefault();
    ui.run($('subs-submit'), async () => {
      const parsed = ui.parseListUrl($('subs-url').value);
      if (parsed.error) {
        ui.showStatus(subsStatus, parsed.error, true);
        return $('subs-url').focus();
      }
      let granted;
      try {
        // Must be the first await: the user gesture does not survive earlier ones.
        granted = await requestAccess(parsed.origin);
      } catch (error) {
        return ui.showStatus(subsStatus, `권한을 요청하지 못했습니다. (${error.message})`, true);
      }
      if (!granted) {
        return ui.showStatus(subsStatus, `${parsed.origin} 접근을 허용해야 목록을 받을 수 있습니다.`, true);
      }
      ui.showStatus(subsStatus, '목록을 받는 중…');
      const name = $('subs-name').value.trim();
      const response = await ui.send('subs:add', name ? { url: parsed.url, name } : { url: parsed.url });
      if (!response.ok) return ui.showStatus(subsStatus, response.error, true);
      $('subs-form').reset();
      ui.showStatus(subsStatus, response.sub.error ? '' : `구독을 추가했습니다. 채널 ${num(response.sub.count)}개를 받았습니다.`);
      refresh('state');
    });
  });

  $('subs-refresh').addEventListener('click', () => ui.run($('subs-refresh'), async () => {
    ui.showStatus(subsStatus, '사용 중인 목록을 새로고침하는 중…');
    const response = await ui.send('subs:refresh');
    const failed = response.ok ? response.subs.filter((sub) => sub.enabled && sub.error).length : 0;
    applySubs(response, failed ? `${num(failed)}개 목록을 업데이트하지 못했습니다.` : '사용 중인 목록을 모두 새로고침했습니다.');
  }));

  // ---- Allow list ----

  $('allow-form').addEventListener('submit', (event) => {
    event.preventDefault();
    ui.run($('allow-submit'), async () => {
      const input = $('allow-input');
      const status = $('allow-status');
      if (!SS.keys.normalize(input.value.trim())) {
        ui.showStatus(status, '채널 ID, @핸들, 채널 주소 중 하나를 입력하세요.', true);
        return input.focus();
      }
      const response = await ui.send('allow:add', { entries: [input.value.trim()] });
      if (!response.ok) return ui.showStatus(status, response.error, true);
      input.value = '';
      ui.showStatus(status, response.added ? '허용 목록에 추가했습니다.' : '이미 허용한 채널입니다.');
      refresh('allow');
    });
  });

  // ---- Settings, stats, live updates ----

  function renderSettings(settings) {
    $('enabled').checked = settings.enabled;
    $('refill').checked = settings.refill;
  }

  for (const name of ['enabled', 'refill']) {
    ui.bindSetting($(name), name, (response) => {
      ui.showStatus($('settings-status'), response.ok ? '' : response.error, !response.ok);
    });
  }

  async function loadState() {
    const state = await ui.send('state:get');
    $('load-error').hidden = state.ok;
    if (!state.ok) {
      $('load-error').firstElementChild.textContent = '설정을 불러오지 못했습니다. ' + state.error;
      return;
    }
    renderSettings(state.settings);
    $('user-count').textContent = num(state.counts.user);
    $('stat-index').textContent = num(state.counts.index);
    $('stat-blocked').textContent = num(state.stats.blockedTotal);
    subs = state.subs;
    renderSubs();
  }

  const loaders = { state: loadState, user: () => userList.reload(), allow: () => allowList.reload() };
  const queued = new Set();
  let refreshTimer = 0;

  /** One user action writes several storage keys; load each part once. */
  function refresh(...parts) {
    for (const part of parts) queued.add(part);
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      const names = [...queued];
      queued.clear();
      for (const name of names) loaders[name]();
    }, 100);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes['ss.settings'] || changes['ss.subs'] || changes['ss.index'] || changes['ss.stats']) refresh('state');
    if (changes['ss.user']) refresh('user', 'state');
    if (changes['ss.allow']) refresh('allow');
  });

  $('retry').addEventListener('click', () => refresh('state', 'user', 'allow'));
  ui.linkRepo(document);
  if (bulkText.value) parseTyped();
  loadState();
  userList.reload();
  allowList.reload();
})(globalThis.SS);
