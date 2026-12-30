# SPEC-SECURITY-TAB: See attacks, be told, and block them (0.9.0)

**Status:** `IMPLEMENTED (v0.9.0)` · approved 2026-12-30 (Jack: "yes please, then build it as 0.9") · follows SPEC-ADMIN-SAFETY part 14 and SPEC-SECURITY-HARDENING.

> **Security work.** This adds a refusal in front of the console, a cookie that recognises a browser, and a connection to a log server an admin chooses. It gives nobody new access. A block is never the lock on the door: sign-in, two-factor, access rules and the agent's signatures stay as they are.

## Problem

0.8.0 refuses scanners, floods and password guessing, but nobody can see it. No page shows it, no alert says it, and nothing but a new request limit follows. The security settings are in the middle of Settings → General.

## Design

1. **Settings → Security**, a tab of its own. Two-factor, the provider code, local network mode and trusted proxies move there from General. At the top, **Status** says what needs attention: two-factor not required, email not working, alerts off, no trusted proxy while requests come through one, no recent database copy. **Always on** lists the fixed protections, with no switch: a switch could only weaken them.
   **The Sign-in page goes too.** Setting up sign-in providers is not everyday work, so its item leaves the menu on the left and the page moves into this tab, beside the two-factor settings (Jack, 2026-12-30). Every link and every text that names the old page changes with it. The addresses that a provider sends people back to stay the same, so nothing has to change at Microsoft.
2. **Blocked attempts.** What the server refuses is counted by address, kind and hour: scanner paths, malformed requests, too large, too many, no such address, a paused sign-in, and requests from a blocked address. The page shows the last 7 days. Counting is in memory and written every 5 seconds, at most 500 lines at a time; beyond that they are counted together as "other addresses". So an attack cannot fill the disk or slow the database. Kept 30 days. The address tried is cut to 120 characters, without its query, which can hold a secret. Of an invitation, a password reset or a share link only the first part is kept, because the rest is the secret. At most 2,000 lines an hour and 100,000 in all.
3. **Address blocking**, with three positions: **Off**, **Watch only** and **On**. Watch only is the default: it shows whom it would block.
   - Refusals earn points; 10 points in 10 minutes is a block. A scanner path or malformed request is 4, too large 2, no such address or too many 1, and a sign-in pause for the whole address 10.
   - Blocks last 1 minute, 5 minutes, 30 minutes, 4 hours, 24 hours, then 7 days, by how many the address had in the last 30 days.
   - An IPv6 address counts by its /64.
   - **Never blocked by itself:** this computer, trusted proxies, and the **Always allow** list. Agents' own addresses under `/agent/` are never refused, because an agent proves itself with its signature and may share an office's address with a scanner.
   - **People who are signed in go on working** when their address is blocked. Only **Always block** refuses them too.
   - A request that another website made a browser send (`Sec-Fetch-Site: cross-site`) earns no points, so a web page cannot get its visitor blocked.
   - An admin can unblock, always allow and always block. Always block refuses the address the admin is on, and a range that holds it.
   - **A proxy nobody trusts yet** passes everyone on from one address. A private address that sends a forwarding header therefore earns no points: one scanner would block the whole office.
   - **AI assistants** share their provider's addresses, so asking too often earns no points on their routes.
   - **Always allow beats every block**, so the server command can always let someone back in. **Always block** works in Watch only too, because a person chose it. **Off** turns off both.
   - A wrong password for one account many times is 1 point: people do mistype.
   - The answer is a bare 403 that does not say how long.
4. **From the server:** `bmuster-server blocking status`, `off`, `unblock <address>` and `allow <address>`, under the same rule as `reset-password`. The running server follows within 5 seconds.
5. **Alerts**, each with its own switch, on by default, to every admin in the console and by email:
   - an account paused after wrong passwords;
   - an address blocked (or, in Watch only, one that would be);
   - a sign-in from a new device;
   - a burst: 500 refused requests in 10 minutes.

   One alert of a kind an hour. The next one says how many there were, so an attack cannot fill a mailbox.

6. **New devices.** A finished sign-in leaves a cookie that recognises the browser: random, stored only as a hash, never accepted as proof of anything. A sign-in without a known one, by someone who has one already, is recorded in Activity, and the person and the admins are told. The first device after the update is only remembered.
7. **Log forwarding.** Every Activity entry can also go to a log server as syslog, RFC 5424, over TLS (RFC 5425), TCP or UDP. TLS is the default and its certificate is always checked; a private authority's certificate can be pasted. The message is JSON. The server keeps its place in Activity, so nothing is skipped while the log server is away. Syslog has no receipts, so entries in flight when a connection breaks can be lost, and UDP can lose any; the page says so. **Send a test message** shows the reason when it fails.

## Security

- **It fails closed where it decides access:** an error while reading an always-block rule at start-up stops the start-up; later the last known list stays in force. A failure to count or alert is logged and never lets a refused request through.
- The address is the one SPEC-PROXY works out. Without a trusted proxy everyone shares the proxy's address, and a block would hit everyone, so **On** is refused while requests arrive through a proxy that is not trusted.
- Changing any of this asks who you are (SPEC-RECHECK A3), is audited, and alerts every admin.
- Forwarded entries hold names, addresses and machine names. TCP and UDP send them readable by anyone on the way; choosing them says so.

## Schema

New tables only, so 0.8.0 still runs on the same database: `blocked_attempts`, `address_blocks`, `address_rules`, `known_devices`, `log_forwarding` (one row: settings and place).

## Acceptance criteria

| #    | Criterion                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ |
| ST1  | The moved settings are on the Security tab and no longer on General; links to them still work.                                 |
| ST2  | Status names each thing that needs attention, and says so when nothing does.                                                   |
| ST3  | Each refusal of the gate, the hooks and the sign-in limits is counted once, under the visitor's own address.                   |
| ST4  | 100,000 refusals from 10,000 addresses write at most 500 lines each time, and no query text.                                   |
| ST5  | Points, steps and the 30 days work as above; Watch only refuses nobody.                                                        |
| ST6  | This computer, trusted proxies, Always allow and `/agent/` are never blocked by points.                                        |
| ST7  | A signed-in person goes on working from a blocked address; Always block refuses them.                                          |
| ST8  | Cross-site requests earn no points.                                                                                            |
| ST9  | An admin cannot always-block their own address; On is refused behind a proxy that is not trusted.                              |
| ST10 | The server command unblocks, allows and turns off, and the running server follows.                                             |
| ST11 | One alert of each kind an hour, with the count; a switched-off kind sends none.                                                |
| ST12 | A new device alerts the person and the admins; a known one and the first one do not.                                           |
| ST13 | A syslog message is valid RFC 5424 with the right framing for each transport; control characters cannot make a second message. |
| ST14 | With the log server away nothing is skipped; a bad certificate sends nothing.                                                  |
| ST15 | Every change here asks who you are, is audited and alerts.                                                                     |
| ST16 | Sign-in providers are set up on the Security tab; the menu has no Sign-in item; a provider's return address is unchanged.      |

## Not in this version

Public block lists, countries, allowing the console only from chosen addresses, passkeys.

## As built

- Counting and blocking: `services/security/address-guard.ts` in front of every request (`hooks/blocked-address.ts`), its rules and changes in `address-rules.ts`, the figures in `domain/security/address-blocking.ts`.
- Alerts: `services/security/attack-alerts.ts`; one of each kind an hour, with the count.
- Log forwarding: `services/security/log-forwarding.ts` and `domain/security/syslog.ts`, RFC 5424 over UDP, TCP or TLS.
- The section for alerts and log forwarding is called **Alerts and logs**.
- The server commands are in `scripts/account-recovery/cli.ts`, run by the installed program and the container's `bmuster-server`.
- **A new server behind a public proxy nobody has trusted yet** sees every request from the proxy's one address. Once somebody signed in comes through it, that address earns no points until the server restarts, so an attacker cannot get everybody blocked. **Always block** still works on it. Trust the proxy, and each visitor counts by their own address.
- A request that another website made a browser send earns no points. Over HTTPS the browser says so; over plain HTTP its `Origin` or `Referer` does. A scanner can send the same header to avoid a block; the request limits still slow it down, and guessing passwords always counts.
- Alerts go to admins who can act: a paused or disabled admin gets none.
- **Not tested** against a real log server: only against test receivers over UDP, TCP and TLS.
