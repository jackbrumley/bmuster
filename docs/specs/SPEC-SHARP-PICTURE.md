# SPEC-SHARP-PICTURE: A sharp zoomed picture on mobile data (0.7.0)

**Status:** `IMPLEMENTED (v0.7.0)` · 2026-12-28 (Jack: "go ahead", with the three recommendations) · replaces "Sharper zoomed views" in SPEC-DESKTOP-VIEWPORT · **touches the agent channel** (Security, below).

## Problem

Zoomed in on a phone over mobile data, the picture stays blurry for several seconds after each pan. On the LAN it sharpens quickly, so the cost is the amount of data. From the code (0.6.1):

1. A pan past the 15% margin drops the sharp area and switches back to the whole screen, which is sent again in full.
2. The new sharp area is then sent from scratch, including the parts just on view.
3. It goes at the full quality level straight away, as one frame that shows only when all of it has arrived.
4. The margin counts as much as what is on view.
5. Every 64 × 64 tile is a JPEG of its own, with about 690 bytes of fixed overhead.

### Measured

A made-up 3840 × 2160 desktop of code, text and a gradient, on a phone 1080 pixels wide, at 3× zoom. Python's JPEG encoder at the agent's quality numbers, so the sizes are a guide. The times are the size divided by 2 Mbit/s, with no latency.

| What is sent                                       | High    | Medium | High at 2 Mbit/s | Medium at 2 Mbit/s |
| -------------------------------------------------- | ------- | ------ | ---------------- | ------------------ |
| Whole screen, resent on a pan                      | 258 KB  | 161 KB | 1.1 s            | 0.7 s              |
| Sharp area with its margin                         | 1022 KB | 502 KB | 4.2 s            | 2.1 s              |
| **One pan today (both)**                           | 1280 KB | 663 KB | **5.2 s**        | **2.7 s**          |
| Only what is on view, 64-pixel tiles               | 684 KB  | 331 KB | 2.8 s            | 1.4 s              |
| **Only what is on view, 128-pixel tiles**          | 598 KB  | 243 KB | 2.4 s            | **1.0 s**          |
| **A pan of half a screen, keeping the other half** | 299 KB  | 122 KB | 1.2 s            | **0.5 s**          |

So the target for a half-screen pan at 2 Mbit/s is about half a second to a readable picture, from 2.7 to 5.2 seconds today.

## Rules

1. **Sharp tiles are kept.** The sharp picture is a grid of 128 × 128 tiles over the whole display at one scale. The browser keeps the tiles it has, and the agent remembers which ones and at what quality. A pan sends only the missing tiles.
2. **The whole screen stays underneath.** Zooming and panning never send it again. While zoomed, only its changed tiles are sent, at most once a second and after everything on view. Going back to Fit shows it at once and brings it up to date.
3. **What you look at comes first.** Each send picks, in this order: changed tiles on view; missing tiles on view, from the centre out; changed tiles of the whole screen; sharpening (rule 4); the 15% margin.
4. **Readable first, then full quality.** Missing tiles go at Medium, or lower when the quality level is lower. Once the view has been still for 500 ms and nothing on view is missing, they are sent again at the quality level. When the measured link can carry the whole view at the quality level within 250 ms, as on a LAN, the first pass is skipped.
5. **Tiles show as they arrive.** Detail is sent in small parts, each drawn and acknowledged on arrival. A part holds what the link carries in about 250 ms, from 16 KB to 256 KB, using the rate measured from acknowledged bytes.
6. **A new view overtakes the old one.** Tiles not yet sent for a view the person has left are dropped from the queue.
7. **Nothing out of date is shown as sharp.** When a kept tile changes off view, the agent tells the browser to forget it, and the whole-screen picture shows there until it is sent again.
8. **Zoom.** The tile scale stays while the wanted scale is within 15% of it. Past that a new grid starts, and the old tiles stay on view, stretched, until new ones cover them.
9. **Limits.** At most 1024 tiles are kept (about 64 MB in the browser). The agent forgets those furthest from the view first and tells the browser.
10. **Every view.** The tab, full screen, pop-out window, phone and share-link guest all get this through the shared desktop view.

## Messages

The frame header stays as it is (SPEC-DESKTOP 4.1).

| Direction        | Message                                                 | Meaning                                                                                                          |
| ---------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Browser to agent | `hello` with `detailTiles: true`                        | Replaces `viewportCrop: true`                                                                                    |
| Browser to agent | `detail-view`: `generation`, `region` or `null`, `zoom` | What is on view, without the margin, which the agent adds. Replaces `viewport-crop`                              |
| Agent to browser | `detail-grid`: `generation`, `grid`, `width`, `height`  | A new grid and its size in pixels                                                                                |
| Agent to browser | Binary type `5`: `grid: u32`, then a tile batch         | Sharp tiles; each part has its own `seq` and acknowledgement. A new tile format `4`, with no bytes, means forget |

The old crop code is removed on both sides. An agent and a browser that do not share `detailTiles` use the whole-screen picture, as they do now without crop support.

## Schema and routes

No database changes, migrations or routes. The server goes on relaying bytes without reading the picture.

## Security

- `detail-view` is a picture setting. It is allowed in Watch and never moves the pointer, selects a display or grants input. Consent, session ownership and access checks do not change.
- The agent checks the region, zoom and generation before allocating anything. It keeps today's limits on source and sampled pixels, and takes at most ten views a second, using the latest.
- Tiles come only from the display the session is showing. A display, layout, user or lock-screen change starts a new generation and clears every tile on both sides, so nothing from an earlier screen stays on view.
- The browser refuses tiles outside the grid, an unknown grid, or more than the limit, and asks for a fresh start.
- Kept tiles live in memory only and go when the session or page closes.

## Seeing whether it worked

Diagnostics gets two figures per session: the time from a settled view to everything on view being readable, and to it being at full quality. **Before anything else changes, the readable-time figure is added for the current crop**, so before and after are compared on the same phone and connection.

## Acceptance criteria

| ID  | Behaviour                                                                                                                                               | Test                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| S1  | After a half-screen pan, only tiles not already sent go out, and the whole screen is not resent.                                                        | Rust `s1_pan_sends_only_missing_tiles`                                          |
| S2  | Order follows rule 3, and tiles on view go from the centre out.                                                                                         | Rust `s2_visible_tiles_first_from_the_centre`                                   |
| S3  | Missing tiles go at Medium, then at the quality level after 500 ms still. Low and Medium are never sent twice. A fast link skips the first pass.        | Rust `s3_readable_then_full_quality`                                            |
| S4  | Parts stay within the link's 250 ms, between 16 KB and 256 KB. A new view drops the old view's unsent tiles.                                            | Rust `s4_parts_fit_the_link_and_new_views_overtake`                             |
| S5  | A kept tile that changes off view is forgotten and sent again when it is back on view.                                                                  | Rust `s5_changed_tiles_off_view_are_forgotten`; `detail-tiles.test.ts` "S5"     |
| S6  | Each part shows on arrival, in the right place at every zoom, in every view including a guest's.                                                        | `desktop-parity.svelte.test.ts` "S6 sharp tiles"                                |
| S7  | A small zoom change keeps the grid. A larger one keeps the old tiles until new ones cover them.                                                         | Rust `s7_scale_holds_within_15_percent`; `detail-tiles.test.ts` "S7"            |
| S8  | Both sides hold at most 1024 tiles, dropping the furthest first.                                                                                        | Rust `s8_tile_limit`; `detail-tiles.test.ts` "S8"                               |
| S9  | A display, layout or user change, a lock, a reconnect and a take-over clear every tile. Late tiles of an old grid are not drawn.                        | Rust `s9_new_generation_clears_tiles`; `desktop-parity.svelte.test.ts` "S9"     |
| S10 | Malformed, oversized, stale and too-frequent views allocate nothing and send no input, in Watch and Control.                                            | Rust `s10_detail_view_is_bounded_and_never_input`                               |
| S11 | Without `detailTiles` on both sides, the whole-screen picture works.                                                                                    | Rust `s11_whole_picture_without_detail`; `desktop-session.svelte.test.ts` "S11" |
| S12 | On a simulated 2 Mbit/s link with 60 ms latency and the measured desktop, a half-screen pan at 3× is readable within 0.8 s and a new view within 1.5 s. | Rust `s12_readable_time_on_a_slow_link`                                         |
| S13 | Diagnostics shows both times.                                                                                                                           | Rust `s13_figures_time_the_view`; the diagnostics service test "S13"            |

**On real machines:** the phone on mobile data at 3× zoom, panning across a page of text, before and after; the same on Wi-Fi; typing and scrolling while zoomed; two monitors and All screens; one Linux and one Windows machine.

## Order of work

1. The readable-time figure on the current code, and a baseline on the test link.
2. The agent: tile record, order and part sizes, with S1 to S5 and S7 to S13.
3. The browser: tile store and drawing, with S5 to S9 and S11.
4. Remove the old crop, compare with the baseline, then verify, changelog and release 0.7.0.

## Open questions

1. **Sharpen to full quality on mobile data too?** It costs about 600 KB more for each view you stop on at High. **Recommended: yes**, since it waits until you stop panning. Setting Picture → Quality to Medium avoids it.
2. **Remove the old crop code outright?** A machine still on an older agent then shows a blurry zoom in Fit until it is updated. **Recommended: yes**: one way of doing it, and updating the agents fixes it.
3. **WebP instead of JPEG?** About a quarter smaller again at Medium in the same measurement, but it needs a C library in the agent and more processor time. **Recommended: not now.** Look again if S12 or the phone falls short.

## As built

- **The baseline is a simulated link, not the phone.** The plan was to add the readable-time figure to the crop first and compare on the same phone. That needed a release of its own, so 0.6.1 was measured in a test instead, on the same made-up page and link (2 Mbit/s, 60 ms) at High. The agent's times, readable then sharp:

  |                        | 0.6.1 | 0.7.0        |
  | ---------------------- | ----- | ------------ |
  | A new view             | 3.7 s | 1.4 s, 4.0 s |
  | A pan of half a screen | 4.1 s | 0.2 s, 1.2 s |

  The 0.6.1 figures include the browser's 140 ms wait; the 0.7.0 ones do not. Part of the pan was already there from the margin.

- **Checked end to end** with the real server, the Linux agent and Chromium at phone size over a link slowed the same way: the first sharp tiles 0.25 s after a zoom, and a one-finger pan sharp 0.2 s after the finger lifted. Not yet tried on Firefox for Android, on mobile data or with a Windows agent.
- **A fault in 0.6.1 found on the way.** After 10 s without an acknowledgement the agent paused, and the next acknowledgement made it send the whole picture again, which on a slow link caused the next pause, without end. Now the 10 s count from the last acknowledgement, and one that arrives late carries on without a keyframe (SPEC-DESKTOP 4.3).
- **The link's rate** rises quickly and falls slowly, except that a transfer of 250 ms or more is believed at once, so a signal that drops gets small parts straight away.
- **Rule 4's skip** assumes 8 KB for each missing tile.
- **Rule 8 while zooming out.** Leaving the zoom drops every tile on both sides, so zooming in again starts afresh.
- **The browser** tells the agent about a pan every 100 ms and about a zoom 140 ms after it stops. It draws the kept tiles on one canvas the size of the stage, with edges on whole pixels so no seams show.
- **S13** shows on the Manage tab's session figures and in the diagnostics API: the number of views and the average time to readable and to sharp. Agents before 0.7.0 leave them out.

## Not in this version

Virtual displays (0.8.0) and H.264 video (needs a trial on Firefox for Android first, where WebCodecs is listed as unsupported).
