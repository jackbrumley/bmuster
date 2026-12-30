# SPEC-LIVE: Every page shows what is true now (0.9.0)

**Status:** `IMPLEMENTED (v0.9.0)` · approved 2026-12-30 (Jack: "make sure all of our states are uniform and kept up to date by a single source of truth", and "consistent across users") · extends SPEC-PRESENCE.

## Problem

A machine's header said **Online, last seen now** while its Terminal tab said it was offline. Two causes, both of the same kind:

- "Online" was worked out in two ways. The badge accepted a recent check-in; a session needs the live connection.
- Pages kept what they had when they were loaded. A change made by a colleague, another tab or the server showed only after the next navigation.

A sweep of the other states found 18 more places like it: approvals, held file actions, share links, sessions, disk figures, update notices, and times worked out with the browser's own clock.

## Design

**One source for each state, asked for again whenever anything changes.** A page never keeps a copy up to date by itself.

1. The database reports its own changes, through temporary triggers on every table. No code that writes can forget to, and a new table is covered from the start. Only listed tables, columns and kinds of entry are left out, each with a reason: log lines, one-time codes, the times and figures of a check-in, and Activity entries about reading.
2. What is only in memory (connections, running sessions, the server's update check) calls `announceChange()`. What is only in files (the nightly copies, the updater's progress) is looked at every 30 seconds.
3. Changes within 150 ms go out as one event, `changed`, to every open console, and it is the first thing each new stream says, so nothing between a page's load and its stream is missed. It says nothing else, so it cannot tell anyone of what they may not see.
4. Each page then loads its data again, as the person looking at it, through the same access checks as always: at once, and then at most every 3 seconds. One shared refresher (`runes/page-refresh.ts`) does this for every reason there is. It never starts a load on top of another or during a navigation, because SvelteKit would drop one of them, and it asks first whether the server answers, because a failed load would replace the page and what is typed on it.
5. Every time on a page is worked out from the server's clock.

## Acceptance criteria

| #   | Criterion                                                                                                                                                                                                                                         |
| :-- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LV1 | Every write to a table is a change, also one by `bmuster-server` in another process (within 2 seconds). A check-in that only moves its time and figures is not. Nothing is left out without being listed.                                         |
| LV2 | Every open console page loads again after a change, for every person, at once and then at most every 3 seconds. The event itself carries no data.                                                                                                 |
| LV3 | A hidden page has no stream. Shown again, or back on the network, it opens one and loads once. Without a stream it loads every 15 seconds and tries the stream again. A server that does not answer never costs a person the page they have open. |
| LV4 | Each state has one function that decides it, used by every page, export, API and AI tool that shows it. The page's frame loads again on every navigation.                                                                                         |
| LV5 | Whether something has expired, and how long ago it was, comes from the server's clock, never the browser's.                                                                                                                                       |
| LV6 | An open page nobody uses does not keep its session going: only a key, a click, a page opened or a change made counts as use.                                                                                                                      |

Tests: `database/change-triggers.test.ts`, `live/changes.test.ts`, `runes/page-refresh.svelte.test.ts`, and the tests of each state.

## Decisions

1. **Load again, not patch.** Sending the new values would need an access check and a merge for each kind of state, and each could be wrong in its own way. A page load has both already.
2. **Triggers, not a call after each write.** There are more than a hundred writes. A forgotten call is exactly the fault this fixes.
3. **Machine status keeps its own feed** (SPEC-PRESENCE), because it changes often and must show within a moment. It says what the page load says, from the same function.
4. **No page load may write a watched table**, or pages would keep each other loading. Reading some pages is written in Activity; those entries alone are not announced.
5. **What moves all the time is announced in steps.** A drive's figures count as changed when it is a whole percent fuller or emptier, and refused requests at most once a minute (a new block at once). Until then two pages can differ by that much.

## As built

- Triggers: `database/change-triggers.ts`. Events: `services/live/`. In the browser: `runes/refresher.ts`, `page-refresh.ts`, `live-events.ts` and `use-of-page.ts`.
- The notice of a request that waits is part of the page's data, no longer an event of its own. It can take up to 3 seconds to show.
- Panels that fetch their own data (share links, machine checks, sessions, a clean-up, command results) read again with the page.
- **Limit:** two admins who change the members of one group within the same seconds are merged from what each page last loaded, not locked.
