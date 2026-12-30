# SPEC-ADMIN-GUIDANCE: Warn before a change breaks something (0.7.1)

**Status:** `IMPLEMENTED (v0.7.1)` · approved 2026-12-30 (Jack: "go ahead on all decisions"), after Jack turned local network mode off and the proxy, still forwarding with https, answered 502 Bad Gateway. No sign-in, access or agent check changes.

## Problem

Some settings need a matching change elsewhere, and BMuster does not say so. It often knows enough to: it can tell that a request came through a proxy, the proxy's address and the port it listens on.

## Design

1. **Turning local network mode off or on** says what to change, from the request itself, and needs a tick: "I know what to change on the proxy".
   - Off, through a proxy: "You are connected through a proxy at {address}, which reaches BMuster over https. After the restart, change it to forward to http://{server}:{port}. In Nginx Proxy Manager, set Scheme to http. Until you do, this site shows 502 Bad Gateway and nobody can sign in."
   - Off, direct: "You opened BMuster directly at {host}. After the restart nobody can sign in at that address. Have a reverse proxy with a trusted certificate ready first."
   - Off, always: "Machines added with this server's own address may lose contact, and must then be installed again with the new address."
   - On, through a proxy: "Your proxy at {address} reaches BMuster over http. After the restart, change it to https, or this site stops working."
2. **While a restart is waiting,** admins see a notice on every page with what will change and the restart command for this deployment. The Update now confirmation says that it applies the change too. The Local network mode banner follows what is being served, not the setting.
3. **At start-up the log says how BMuster is served:** "serving plain HTTP on port {port}. A reverse proxy must forward to it with http, not https."
4. **Add machine** shows the address machines will connect to, and warns when it cannot work: opened through a proxy while local network mode is on, a restart still waiting, or opened at `localhost`.
5. **The update screen** stops waiting silently after five minutes: it shows the status and log commands, and still reloads if BMuster returns.
6. **A new member with no access** is announced as such: "{name} can now sign in, but sees no machines until you add them to a group."
7. **Every modal** keeps its title, close button and footer buttons in view, and only what is between them scrolls. Toasts show over an open modal. (Jack, 2026-12-30: "sticky header and sticky footer with only the content inside that scrolling. standard for all modals".)
8. **A changed sign-in provider** closes its modal and says it is saved. A new one stays open, because only then is there a redirect URI to register. Delete is red, and asks first.

## Acceptance criteria

| #   | Criterion                                                                                                                                    | Test                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| AG1 | Each case in 1 shows its own words, with the real address and port, and saves only when ticked.                                              | component and service tests   |
| AG2 | The waiting notice shows to admins only, on every page, until the restart.                                                                   | component test                |
| AG3 | The start-up log names the scheme and port.                                                                                                  | server entry test             |
| AG4 | Each case in 4 shows its warning; none shows when the address works.                                                                         | component tests               |
| AG5 | After five minutes the update screen shows the commands, and still reloads.                                                                  | component test                |
| AG6 | The new member message depends on whether any rule reaches them.                                                                             | component test                |
| AG7 | In a small window the title, the close button and the footer stay in view while the body scrolls, in a modal and in the confirmation dialog. | `modal.svelte.test.ts`        |
| AG8 | A toast shows over an open modal.                                                                                                            | `modal.svelte.test.ts`        |
| AG9 | Saving a changed provider closes the modal with a toast; a new one shows its redirect URI. Delete is red and asks first.                     | `sign-in-page.svelte.test.ts` |

## As built

- `domain/settings/hosting.ts` holds every sentence and rule; `hooks/client-address.ts` `arrival()` says whether a proxy passed the request on. Anyone can send that header, so only guidance reads it.
- **AG1** says "the same address and port" instead of naming the server's port, because a container's or a forwarded port is not the one BMuster sees. With no proxy the tick is "I have a reverse proxy ready" (off) or "I understand" (on). The tick is checked in the browser; the server records the change as before.
- **AG2** `lib/shell/restart-notice.svelte`, from the console layout; members get no data for it. The commands come from `services/settings/host-commands.ts`.
- **AG3** The line follows the usual "listening on" line. On Linux and Windows it is in the service's log.
- **AG6** The reply to `POST /api/users` says `seesMachines`: an admin, or any rule that gives `view`, even for a group that is still empty.
- Tests: `hosting.test.ts`, `host-commands.test.ts`, `restart-notice.svelte.test.ts`, `local-network-mode.svelte.test.ts`, `add-machine.svelte.test.ts`, `update-wait.test.ts`, `updates-page.svelte.test.ts`, `access.test.ts`, `old-proxy-variables.test.ts` (AG3).

## Left for later, each needing its own spec

- A command on the server to change local network mode when nobody can sign in.
- Recording the address each machine uses, to name the ones that would lose contact.
- Checking a sign-in provider's address when it is saved.
- Showing when a nightly database copy failed.

## Open questions

1. Approve for 0.7.1? Recommended.
