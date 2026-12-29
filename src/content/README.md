# Content script: how it works and what was verified

Browser checks: Chrome for Testing 151 (headless), unpacked extension, signed-out profile with a
little watch history, live YouTube on 2026-12-29, list seeded through the real service worker.

| File | Role |
| --- | --- |
| `bridge.js` | MAIN world, read-only. Answers "which video / channels does this element show?" from the renderer data on YouTube's elements. Patches nothing, leaks no global. |
| `logic.js` | Pure decisions: verdict per item, grid order, shelf cap, refill accounting. |
| `resolver.js` | Cached videoId -> channel keys lookup for items that name no channel. |
| `layout.js` | Closes gaps and refills. |
| `player.js` | Skips blocked videos in the Shorts feed, autoplay, playlists, next button. |
| `content.js` | Observer, work queue, settings, statistics. |

## Detection

1. Renderer data through the bridge: channel ID and handle, including collaborators.
2. DOM links when the bridge has no answer.
3. Lookup: `POST /youtubei/v1/player` without credentials (~9 KB, ~200 ms, gives ID and handle),
   then `/oembed` (handle only; 404 on m.youtube.com). Four at a time, one per video, cached per tab
   in `sessionStorage` (`ss.channels`), paused for 60 s after 5 failures. No lookups while the
   extension is off or the list is empty. The item stays visible until the answer arrives.

## Surfaces

"Yes" means observed in the browser run; everything else is marked.

| Surface | Detection | Hide | Refill |
| --- | --- | --- | --- |
| Home grid | bridge | yes | yes: 24 shown before, 45 after (one extra page), rows before shelves full, also at 1100 and 2300 px |
| Home Shorts shelf | lookup | yes | yes: 5 before, 5 after, from the shelf's own 9 |
| Search results | bridge | yes | yes: 19 before, 26 after |
| Search Shorts shelves | lookup | yes | yes when it has "Show more" (10 -> 10); a shelf of only 5 has no spares and gets shorter |
| Watch page, related | bridge | yes | yes: 19 before, 34 after |
| Shorts player | bridge + lookup, next 3 looked up ahead | skipped, both directions | YouTube's own sequence |
| End screen tiles | watch-page data + lookup | yes (2 of 24) | tiles close up; no further source |
| Autoplay | watch-page data + lookup | skipped | plays the first allowed related video after the same 5 s |
| Mix / playlist panel | bridge | yes | next allowed entry plays; the panel itself is finite |
| Player "next" button | cached keys | NOT verified in the browser | - |
| m. home, search | bridge / lookup | yes | yes: 4 -> 7 and 19 -> 23 visible |
| m. Shorts shelf | lookup | yes | no spares in the shelf (4 -> 3) |
| m. watch page | bridge | NOT verified (items recognised, none blocked in the run) | NOT verified |
| Subscriptions, history | same code as home / search | NOT verified, needs an account | NOT verified |
| Playlist page | same code | NOT verified | NOT verified |
| Blocked channel's own page | exempt | nothing hidden, as intended | - |

## Refill

- Grid: YouTube's grid is one wrapping flex container with full-width shelves between items. Items
  reflow by themselves; shelves are moved behind as many visible items as they originally followed,
  using CSS `order` from a generated `:nth-child` stylesheet.
- Next page: the continuation element is pinned invisibly to the viewport for 200 ms, so YouTube's
  own visibility observer loads the page. A list is counted only after it stopped growing for 500 ms.
  At most 5 automatic loads in a row; not while the element is on screen or the tab is hidden.
- Everything blocked: after 3 pages without a visible item the continuation is hidden until the user
  scrolls. Verified to stop on search (76 items, then nothing); the release by scrolling is only
  unit-tested.
- Shelves: YouTube's own expander is clicked and the shelf is capped to its original count. "Show
  more" lifts the cap (verified on search). An entirely blocked shelf is hidden with its header.

## Known gaps

- Shorts tiles are visible for a moment (about 0.2 s or more) until the lookup answers.
- A blocked Short is on screen for about 0.5 s before the feed moves on (YouTube's own pace).
- Sponsored items are left alone, even from a blocked channel.
- Playlists without an owner link are not filtered. Channel results in search stay visible.
- Between two pages the last row of the grid can be short until the next page arrives.
- On narrow watch pages where YouTube shows a button instead of loading on scroll, no page is pulled.
- Skipping in the Shorts player is desktop only.
- The first load of a tab with many Shorts causes a burst of lookups; YouTube could rate-limit them.

## Performance

1M entries: storage read 63 ms (asynchronous), decode 41 ms in 21 idle slices of at most 2.3 ms,
10,000 `hasAny` calls 5.2 ms. Home-page long tasks over 4 interleaved loads were the same for lists
of 0, 5 and 1M entries (about 0.8-1.1 s in total, apart from the first cold load).
