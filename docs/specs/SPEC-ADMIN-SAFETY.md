# SPEC-ADMIN-SAFETY: Stopping an admin's mistake, and an attacker's try (0.8.0)

**Status:** `IMPLEMENTED (v0.8.0)` · approved 2026-12-30 (Jack: "go with your recommendations", with parts 10 to 14 added the same day) · asked for by Jack, 2026-12-30, from the list left over by SPEC-ADMIN-GUIDANCE. Parts 1, 2, 9, 12, 13 and 14 touch access, sign-in, the server's shell commands and security changes.

## Decisions

1. One approval covers up to 100 machines.
2. A pre-approved saved command runs at once on 10 machines at most. Above that it waits for a person, because nobody has seen that list of machines.
3. A provider whose address does not work is refused while its sign-in button is On, and saved while it is Off.
4. The server command does not restart BMuster. It prints the restart command, as Settings does.

## Design

1. **One approval for more than 10 machines.** `ASSISTANT_RUN_LIMITS.maxMachines` goes from 10 to 100, for `run_command` and saved commands. A clean-up is still one machine at a time. The card lists every machine. Above 10 the approver types the number of machines, as a person running a command already does (SPEC-COMMANDS C9), and the server checks it. The runner still starts 10 at a time. A saved command that needs no approval waits for one above 10 machines.
2. **Local network mode from the server.** `bmuster-server local-network-mode on|off`, beside `reset-password` and with the same rule on who may run it: root, Administrator or the service user. It makes the certificate when turning on, is audited with actor system, alerts the admins, and prints what to change on the proxy and the restart command. Agents learn of a new certificate over their live connection, which another process cannot reach, so the server looks for one every 2 seconds and tells them, and again when it is asked to stop.
3. **Sign-in providers.** Saving fetches the provider's own description (the same discovery that sign-in uses) and shows the reason when it fails, instead of a general message at the next sign-in. The client secret cannot be checked without a real sign-in, and the page says so. Turning the button off, or deleting the provider, first names the people whose only way in it is: linked to it, no password, no other enabled provider.
4. **Failed nightly copies.** Admins see a notice on every page when the last nightly database copy failed, with the reason, or when the newest copy is more than two days old. Settings shows the time of the newest copy. The age comes from the files themselves, so a full disk cannot hide it.
5. **Email is "ready" only when it has worked.** Settings → Email says "Not tested yet" until an email has been accepted since the settings last changed, and "Last email failed" with the reason after a failure. Until it has worked, adding a user also gives the invitation link to copy.
6. **Your own admin role.** Removing it asks first: "You lose access to Settings and Users as soon as you save. Only another admin can give it back." The last admin still cannot be removed.
7. **`bmuster-server status` shows the real address.** It reads http or https from `server.env`, which Settings does not change. It will ask the running server on this computer instead, and say so when the server does not answer.
8. **A new local certificate asks who you are,** like every other security change (SPEC-RECHECK A3), and confirms first, because browsers warn again after the restart.
9. **The address each machine uses.** The server keeps the host name each agent's live connection asked for. The machine's Manage tab shows it. Turning local network mode on or off, and changing the console address, name the machines that use another address and may lose contact. It is for guidance only: nothing trusts it.

10. **Groups when adding a user.** The Add a user form has the same group choice as Edit. The user, their groups and the audit entries are saved together or not at all, and the message about seeing no machines (SPEC-ADMIN-GUIDANCE AG6) follows the groups chosen.

11. **Filter the Machines page by group.** A menu beside the search picks one group, or "No group" (admins only: a member is not told about machines they cannot see). The status counts, Select and the CSV export follow it.
12. **Change how someone signs in, from Edit user.** An admin can make someone sign in with a provider only (their password stops working) or send them a link to set a password. Provider only is offered when they have a provider linked, asks first, asks who the admin is (SPEC-RECHECK A3), ends their other access as a password reset does, and is audited. Another admin's password is never removed, so the break-glass sign-in stays (SPEC-SIGN-IN).
13. **A BMuster code after a sign-in provider.** The setting "Also ask after a sign-in provider" (`providerTwoFactor`), off by default. On: whoever has two-factor on, or has to by `twoFactorSignIn`, types a code after Microsoft or another provider too, and sets it up at their next sign-in if they have not. Someone with no password is not asked for one to set it up.
14. **Security sweep.** Two reviews of the server, the agent, the installers and the release, fixed here:
    - **One bad connection cannot stop the server.** A socket that breaks during its upgrade, or a handler that throws, closes that connection only.
    - **A first look at every request** (`http/request-gate.ts`, before the app and its files) turns away addresses over 8,192 characters, methods BMuster does not use, `..` and control characters, and the paths scanners try on every site (`.env`, `.git`, `.php`, `wp-…`). Headers must arrive within 20 seconds. It saves work; it is not what keeps anyone out. After it, an address that no route matches ends in a bare 404 for anyone without a session cookie, before a session or the database is asked.
    - **Limits before anything is read.** 64 KB from strangers, 1 MB from everyone else, 16 MB for a piece of a file. How often one address may use what strangers can reach is limited too; an IPv6 connection counts by its /64.
    - **Data from machines and viewers is checked in full.** A time that is no date, a name that would leave a zip's folder, and a message a watching viewer may not send are refused by the server, not only by the agent.
    - **Sign-in.** A password reset or a disabled account also ends sign-ins waiting for their code. A password changed while it is being checked does not let the old one in. A pause is one line in Activity, not one for each try. A flood of password checks is refused, not queued for ever. "Forgot password" takes as long for an unknown address as for a known one.
    - **AI assistants** see the result of an old run only on machines still open to them.
    - **Reinstall codes and removing a machine** ask who you are, as other security changes do. The local page's code asks as opening a session does.
    - **The agent** no longer trusts a part file another user made, bounds what a viewer can queue, scroll or log, and refuses files that would hang it.
    - **The agent's own page** counts wrong codes across a restart, with longer pauses each time.
    - **Disconnect and End now stop input at once,** also what was already on its way.
    - **The installers and the service** never follow a link another user made in a data folder, and settings files cannot add code to the server's own process.
    - **The release key** is in two small jobs that compile nothing. Before, it was beside every build tool and dependency.

## Acceptance criteria

| #    | Criterion                                                                                                                                      | Test                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| AS1  | A request for 100 machines waits as one approval; 101 is refused. Above 10, approving without the right count is refused by the server.        | `assistant-approval.test.ts`                          |
| AS2  | A pre-approved saved command runs at once on 10 machines and waits on 11.                                                                      | `saved-command-assistant.test.ts`                     |
| AS3  | The approval card asks for the count above 10, and shows every machine on a 360 px phone.                                                      | approval card component test                          |
| AS4  | `local-network-mode on` makes a certificate, is audited and alerts; anyone but root, Administrator or the service user is refused.             | CLI test, launcher tests                              |
| AS5  | Agents are told the next certificate when the server is asked to stop.                                                                         | `local-tls.test.ts`                                   |
| AS6  | Saving an enabled provider whose address does not answer is refused with the reason; with the button off it saves.                             | `identity-providers.test.ts`                          |
| AS7  | Turning off or deleting a provider names exactly the people who lose their only way in.                                                        | `identity-providers.test.ts`, page test               |
| AS8  | A failed or missing nightly copy shows to admins only, on every page, and goes after a good copy.                                              | `snapshots.test.ts`, component test                   |
| AS9  | Email reads "Not tested yet" after a change, "ready" after an accepted email, and shows the reason after a failure.                            | `email-settings.test.ts`, page test                   |
| AS10 | Removing your own admin role sends nothing until it is confirmed.                                                                              | users page test                                       |
| AS11 | `status` shows https or http as served, whatever `server.env` says, and says when the server does not answer.                                  | launcher tests                                        |
| AS12 | Making a new certificate without the check is refused.                                                                                         | `recheck-routes.test.ts`                              |
| AS13 | A live connection records its host name; the local network mode dialog names the machines on another address.                                  | `presence.test.ts`, component test                    |
| AS14 | Adding a user with groups puts them in those groups in one request; an unknown group adds nobody.                                              | `users.test.ts`, users page test                      |
| AS15 | The group filter shows only that group's machines, with counts, Select and export to match; a member is not offered "No group".                | `machines-page.svelte.test.ts`                        |
| AS16 | The filter's groups are only those the person may see.                                                                                         | `machine-group-chips.test.ts`                         |
| AS17 | Provider only asks first and needs a linked provider; another admin's password is never removed; a member with no password can be sent a link. | `provider-only.test.ts`, users page test              |
| AS18 | With the setting on, a provider sign-in asks for a code, or for set-up when it is required; off, nothing changes.                              | `oidc-sign-in.test.ts`, account page test             |
| AS19 | A reset or a disabled account ends half-finished sign-ins; a password changed during the check is not accepted; a pause is audited once.       | `sign-in-hardening.test.ts`                           |
| AS20 | A client that breaks off during a socket's upgrade does not stop the server.                                                                   | `attach.test.ts`                                      |
| AS21 | A socket handler that throws closes that socket only.                                                                                          | `attach.test.ts`                                      |
| AS22 | A time that is no date is refused, or read as unknown on a file.                                                                               | `machine-data.test.ts`                                |
| AS23 | The limiter counts per address, IPv6 by /64, and its memory is bounded.                                                                        | `request-limits.test.ts`                              |
| AS24 | A body over its limit is refused, whether or not it says its length.                                                                           | `hooks/request-limits.test.ts`                        |
| AS25 | Everything a stranger can post to is limited; signed agent requests are not.                                                                   | `hooks/request-limits.test.ts`                        |
| AS26 | A provider's endpoints are asked for once in five minutes; a failure is not kept.                                                              | `provider-discovery.test.ts`                          |
| AS27 | A name that would leave the zip's folder is refused or made safe.                                                                              | `machine-data.test.ts`                                |
| AS28 | A viewer who watches cannot type, click, copy or paste, whatever it sends.                                                                     | `machine-data.test.ts`, `relay.test.ts`               |
| AS29 | Only the two signing jobs hold the release key, and they build nothing.                                                                        | `release-kind.test.ts`                                |
| AS30 | Disconnect, End now and a closed socket stop input at once, whatever waits; a full queue ends the session.                                     | `inbox.rs`, `session/tests.rs`, `sessions/desktop.rs` |
| AS31 | One scroll message moves 100 notches at most.                                                                                                  | `input/mod.rs`                                        |
| AS32 | A viewer cannot add lines to the agent's log or fill the disk with it.                                                                         | `logging.rs`, `log_file.rs`, `session/tests.rs`       |
| AS33 | An upload goes on only with a part file of the agent's own.                                                                                    | `files/part.rs`, `files/owner.rs`                     |
| AS34 | The X11 key file comes only from the session's own person, and is a small plain file.                                                          | `x11_session.rs`                                      |
| AS35 | The agent's sockets refuse messages over their limit.                                                                                          | `socket.rs`                                           |
| AS36 | A piece of a file over 8 MiB, or too many at once, is refused.                                                                                 | `sessions/files.rs`                                   |
| AS37 | A pipe is refused as a download at once.                                                                                                       | `files/transfer.rs`                                   |
| AS38 | Folders nested more than 256 deep are counted in the last one kept.                                                                            | `storage/{walk,store}.rs`                             |
| AS39 | A helper's long error line is cut.                                                                                                             | `diagnostics.rs`                                      |
| AS40 | Every route BMuster has passes the first look; long addresses, odd methods and well-known probes do not reach the app.                         | `request-gate.test.ts`                                |
| AS41 | An address with no route is a bare 404 for a stranger, before anything else runs.                                                              | `known-routes.test.ts`                                |

## Schema

`machines.connected_host` (text, null until the agent's next live connection). `sign_in_challenges.method` (how the first step was done; `password` for older rows). Added columns only; no existing data changes.

## Security

- Part 1 widens what one approval can do. The typed count, the full list, the 2 second delay, the sign-in check and the 10-at-a-time start all stay, and Cancel stops the machines still waiting. An assistant still reaches only what its person can (SPEC-MCP M58).
- Part 2 gives nothing new to someone who can already read the settings file and the database.
- Part 3 makes the server call an address an admin typed. It already does so at sign-in. Only https is accepted, only admins can do it, and the reply is never shown, only whether it was a valid description.

- Part 13 only adds a step. With it off, a provider's own two-factor decides, as before.
- Part 14 adds limits and refusals. Where a check cannot be made, the answer is no. One exception is on purpose: when an alert email about a change cannot be sent, the change still goes through and the log says so, or a broken mail server would lock admins out of their own settings.

## Not in this spec

- Checking the client secret on save. No standard way works with every provider.
- Stopping a stranger from keeping a known email address paused by typing wrong passwords. It needs a "known device" cookie.
- Blocking addresses, block lists, and sending the log to a syslog server: their own specs.
- A limit on the machine itself for what its server may ask of it.

## As built

- `hooks/body-limit.ts` runs before `clientAddress`, because it can replace the request; `hooks/rate-limit.ts` after it, because it needs the address. Both go by the route, never by the address as typed.
- Enrolment counts refused codes, so a roll-out of hundreds of machines from one office is not slowed. Agents get no `reason` with that refusal, because an agent acts on one.
- `schemas/desktop/viewer-messages.ts` is the one list of what a viewer may send; the relay passes on what it parsed, not what arrived.
- `sign-agents` and `sign-archives` in `release.yml` each wait for the maintainer (SPEC-PHONE-SESSIONS G7), so a release still asks twice.
