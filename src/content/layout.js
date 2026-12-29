// Closes the gaps hidden items leave: row order in grids, spare items of shelves, next pages of
// feeds. Works through attributes on containers and one generated stylesheet; YouTube's items are
// never moved or modified, and every new item is created by YouTube itself.
(function (SS) {
  'use strict';

  const { gridOrder, capLength, RefillTracker } = SS.logic;

  const GRID = 'ytd-rich-grid-renderer, ytm-rich-grid-renderer';
  const SECTION = 'ytd-rich-section-renderer, ytm-rich-section-renderer';
  const SHELF = 'ytd-rich-shelf-renderer, grid-shelf-view-model, ytd-reel-shelf-renderer, ' +
    'ytd-shelf-renderer';
  const LIST = GRID + ', ytd-watch-next-secondary-results-renderer, ' +
    'ytd-playlist-video-list-renderer, ytd-section-list-renderer, ytm-section-list-renderer, ' +
    'ytm-single-column-watch-next-results-renderer';
  const CONTINUATION = 'ytd-continuation-item-renderer, ytm-continuation-item-renderer';
  const ROW = '.ytGridShelfViewModelGridShelfRow';
  const ROW_ITEM = 'ytGridShelfViewModelGridShelfItem';
  const GRID_SHELF_BUTTONS = '.ytGridShelfViewModelGridShelfBottomButtonContainer';
  const HIDDEN = 'data-ss-hidden';
  const PULL_TIMEOUT = 10000;
  // Long enough for YouTube's visibility observer to fire, shorter than a page takes to arrive:
  // YouTube may reuse the element for the page after, which must not be loaded as well.
  const PIN_TIME = 200;
  // YouTube moves the focus to the first added item 200 ms after expanding a shelf. The added
  // items stay undisplayed until that has passed, which makes the focus call a no-op.
  const EXPAND_SETTLE = 500;
  // YouTube adds the items of one page in small portions, up to ~150 ms apart. Counting starts
  // once a container has stopped growing for this long, so that a page counts as one page.
  const STABLE_TIME = 500;

  // unitsOf(root) -> the hideable elements inside root; videoOf(unit) -> id of what it shows.
  function createLayout({ document, unitsOf, videoOf, requestRun }) {
    const trackers = new WeakMap();
    const shelves = new WeakMap();
    const growth = new WeakMap(); // container -> { count, timer }
    let style = null;
    let nextId = 1;
    let checking = null; // continuation element -> its tracker, while its position is unknown
    let observer = null;

    function setStyle(css) {
      if (!style) {
        if (!css) return;
        style = document.createElement('style');
      }
      if (!style.isConnected) document.documentElement.append(style);
      if (style.textContent !== css) style.textContent = css;
    }

    function mark(el, name, value) {
      if (el.getAttribute(name) !== value) el.setAttribute(name, value);
    }

    // Applies `wanted` (element -> value) to attribute `name`, clearing it everywhere else.
    function sync(name, wanted) {
      for (const el of document.querySelectorAll('[' + name + ']')) {
        if (!wanted.has(el)) el.removeAttribute(name);
      }
      for (const [el, value] of wanted) mark(el, name, value);
    }

    function idOf(el, name) {
      return el.getAttribute(name) || String(nextId++);
    }

    // False while `el` is still being filled; another run follows once it is not.
    function isStable(el, count) {
      let state = growth.get(el);
      if (!state) growth.set(el, state = { count: -1, timer: 0 });
      if (state.count !== count) {
        state.count = count;
        clearTimeout(state.timer);
        state.timer = setTimeout(() => { state.timer = 0; requestRun(); }, STABLE_TIME);
      }
      return !state.timer;
    }

    // --- grids ---------------------------------------------------------------------------------

    function layoutGrid(contents, out) {
      const kinds = Array.from(contents.children, (el) => {
        if (el.matches(SECTION)) return 's';
        if (el.matches('ytd-rich-item-renderer, ytm-rich-item-renderer')) {
          return el.hasAttribute(HIDDEN) ? 'h' : 'i';
        }
        return 'o';
      });
      const order = gridOrder(kinds);
      if (!order) return;
      const id = idOf(contents, 'data-ss-grid');
      out.grids.set(contents, id);
      const scope = `[data-ss-grid="${id}"] > `;
      for (const r of order.from) {
        out.css.push(`${scope}:nth-child(n+${r.index + 1}){order:${r.order}}`);
      }
      for (const r of order.at) {
        out.css.push(`${scope}:nth-child(${r.index + 1}):nth-child(n){order:${r.order}}`);
      }
    }

    // --- shelves -------------------------------------------------------------------------------

    function expander(shelf) {
      if (shelf.localName === 'ytd-rich-shelf-renderer') {
        return {
          base: Number(shelf.getAttribute('elements-per-row')) || 0,
          button: shelf.querySelector('.button-container ytd-button-renderer'),
          offered: !shelf.querySelector('.button-container')?.hidden,
        };
      }
      if (shelf.localName === 'grid-shelf-view-model') {
        const more = shelf.querySelector(GRID_SHELF_BUTTONS + ' > div');
        const button = more && !more.hidden ? more.querySelector('button') : null;
        return { base: 0, button, offered: true };
      }
      return { base: 0, button: null, offered: false };
    }

    function layoutShelf(shelf, active, refill, out) {
      const units = unitsOf(shelf);
      if (!units.length) return;
      const key = videoOf(units[0]);
      let state = shelves.get(shelf);
      if (!state || state.key !== key) {
        state = { key, expanded: false, uncapped: false, settled: true, base: 0, offered: false };
        shelves.set(shelf, state);
      }
      const flags = units.map((unit) => unit.hasAttribute(HIDDEN));
      const anyHidden = flags.includes(true);
      const { base, button, offered } = expander(shelf);

      if (active && refill && anyHidden && !state.expanded && button &&
          isStable(shelf, units.length)) {
        const shown = base || units.length;
        // More items than one row means the user (or YouTube) has expanded it already.
        if (units.length <= shown) {
          state.expanded = true;
          state.settled = false;
          state.base = units.length;
          state.offered = offered;
          // Rules first: the added items must never be displayed before they are chosen.
          capShelf(shelf, state, units, flags, out);
          out.afterStyle.push(() => {
            button.click();
            setTimeout(() => { state.settled = true; requestRun(); }, EXPAND_SETTLE);
          });
          return;
        }
      }
      if (state.expanded && !state.uncapped) {
        if (base) state.base = base;
        capShelf(shelf, state, units, flags, out);
      }
      if (shelf.localName === 'grid-shelf-view-model' && (anyHidden || out.shelves.has(shelf))) {
        flattenRows(shelf, out);
      }
      if (anyHidden && !flags.includes(false) && state.settled) {
        out.empty.set(shelf.closest(SECTION) || shelf, '');
      }
    }

    function capShelf(shelf, state, units, flags, out) {
      const id = idOf(shelf, 'data-ss-shelf');
      const keep = state.settled ? capLength(flags, state.base) : state.base;
      out.shelves.set(shelf, id);
      const spare = !state.settled || keep < units.length;
      out.capped.set(shelf, spare && state.offered ? 'more' : 'all');
      if (!spare) return;
      const scope = `[data-ss-shelf="${id}"] `;
      if (shelf.localName === 'grid-shelf-view-model') {
        const rows = shelf.querySelectorAll(ROW);
        let left = keep;
        let row = 0;
        while (row < rows.length && left >= rows[row].children.length) {
          left -= rows[row++].children.length;
        }
        out.css.push(`${scope}${ROW}:nth-child(n+${row + 2}) > *{display:none!important}`);
        out.css.push(`${scope}${ROW}:nth-child(${row + 1}) > :nth-child(n+${left + 1})` +
          '{display:none!important}');
      } else {
        out.css.push(`${scope}#contents > :nth-child(n+${keep + 1}){display:none!important}`);
      }
    }

    function flattenRows(shelf, out) {
      const row = shelf.querySelector(ROW);
      if (!row) return;
      const first = row.firstElementChild;
      const margin = first && first.classList.contains(ROW_ITEM)
        ? parseFloat(first.style.marginInlineEnd) || 0 : 0;
      out.rows.set(row.parentElement, String(2 * margin));
    }

    // The user pressed one of the shelf's own buttons.
    function onShelfClick(event) {
      if (!event.isTrusted || !event.target.closest) return;
      const box = event.target.closest('.button-container, ' + GRID_SHELF_BUTTONS + ' > div');
      const shelf = box && box.closest('[data-ss-shelf], ' + SHELF);
      const state = shelf && shelves.get(shelf);
      if (!state || !state.expanded) return;
      if (state.uncapped) shelves.delete(shelf); // "show less": YouTube collapses, start over
      else state.uncapped = true;
      setTimeout(requestRun, EXPAND_SETTLE);
    }

    // --- pages ---------------------------------------------------------------------------------

    function continuationOf(list) {
      const all = list.querySelectorAll(CONTINUATION);
      for (let i = all.length - 1; i >= 0; i--) if (!all[i].closest(SHELF)) return all[i];
      return null;
    }

    function layoutList(list, refill, out) {
      if (!refill || list.closest('[hidden]')) return;
      const units = unitsOf(list).filter((unit) => !unit.closest(SHELF));
      if (!units.length) return;
      const continuation = continuationOf(list);
      if (!isStable(list, units.length)) {
        if (continuation && continuation.hasAttribute('data-ss-hold')) out.hold.set(continuation, '');
        return;
      }
      let tracker = trackers.get(list);
      if (!tracker) trackers.set(list, tracker = new RefillTracker());
      const action = tracker.update({
        key: videoOf(units[0]),
        total: units.length,
        visible: units.filter((unit) => !unit.hasAttribute(HIDDEN)).length,
        more: !!continuation,
      });
      if (action === 'hold') out.hold.set(continuation, '');
      if (action === 'pull' && !document.hidden) pullUnlessOnScreen(continuation, tracker);
    }

    // When the element is on screen YouTube is already loading, and unpinning it would make the
    // page jump. An IntersectionObserver answers that without forcing a layout.
    function pullUnlessOnScreen(continuation, tracker) {
      if (!observer) {
        checking = new Map();
        observer = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            const el = entry.target;
            const owner = checking.get(el);
            observer.unobserve(el);
            checking.delete(el);
            if (!owner || entry.isIntersecting || !el.isConnected || owner.pulling) continue;
            owner.started();
            el.setAttribute('data-ss-pull', '');
            setTimeout(() => el.removeAttribute('data-ss-pull'), PIN_TIME);
            const pull = owner.pulls;
            setTimeout(() => {
              if (owner.pulling && owner.pulls === pull) owner.failed();
            }, PULL_TIMEOUT);
          }
        });
      }
      if (checking.has(continuation)) return;
      checking.set(continuation, tracker);
      observer.observe(continuation);
    }

    function onScrollIntent() {
      const held = document.querySelectorAll('[data-ss-hold]');
      if (!held.length) return;
      for (const el of held) {
        const tracker = trackers.get(el.closest(LIST));
        if (tracker) tracker.release();
        el.removeAttribute('data-ss-hold');
      }
    }

    // --- entry points --------------------------------------------------------------------------

    function run({ active, refill }) {
      const out = {
        css: [], afterStyle: [], grids: new Map(), shelves: new Map(), capped: new Map(),
        rows: new Map(), empty: new Map(), hold: new Map(),
      };
      const contents = new Set();
      const shelfSet = new Set(document.querySelectorAll('[data-ss-shelf]'));
      const lists = new Set();
      if (active) {
        for (const unit of document.querySelectorAll('[' + HIDDEN + ']')) {
          const shelf = unit.closest(SHELF);
          if (shelf) {
            shelfSet.add(shelf);
            continue;
          }
          if (unit.parentElement && unit.parentElement.parentElement?.matches(GRID)) {
            contents.add(unit.parentElement);
          }
          const list = unit.closest(LIST);
          if (list) lists.add(list);
        }
      }
      for (const el of contents) layoutGrid(el, out);
      for (const el of shelfSet) layoutShelf(el, active, refill, out);
      for (const el of lists) layoutList(el, refill, out);
      sync('data-ss-grid', out.grids);
      sync('data-ss-shelf', out.shelves);
      sync('data-ss-capped', out.capped);
      sync('data-ss-rows', out.rows);
      sync('data-ss-empty', out.empty);
      sync('data-ss-hold', out.hold);
      setStyle(out.css.join('\n'));
      for (const action of out.afterStyle) action();
    }

    document.addEventListener('click', onShelfClick, true);
    // Background tabs render nothing, so YouTube would not notice a pull; catch up afterwards.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) requestRun(); });
    for (const type of ['wheel', 'touchmove', 'keydown']) {
      document.addEventListener(type, onScrollIntent, { capture: true, passive: true });
    }

    return { run };
  }

  SS.layout = { createLayout, SHELF, LIST };
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
