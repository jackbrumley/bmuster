# SPEC-PROXY: Knowing who is asking behind a proxy (0.6.1)

**Status:** `IMPLEMENTED (v0.6.1)` · 2026-12-28 (Jack: "yes, add the proxy setting to 0.6.1") · **security work:** the address decides the sign-in limits and is what the audit log records.

## Problem

An installed server behind a reverse proxy records the proxy's address for everyone, and everyone shares one sign-in limit. Nothing says so. The fix today is two environment variables (`ADDRESS_HEADER`, `XFF_DEPTH`) that the install guide does not mention, that trust the header whoever sends it, and that break direct access. The container assumes exactly two proxies.

## Rules

1. **Trusted proxies** are a list of addresses or ranges kept in the settings, empty at first. IPv4 and IPv6; an IPv4 address written as IPv6 (`::ffff:`) counts as IPv4. A range wider than `/16` (IPv4) or `/48` (IPv6) is refused.
2. **Whose address it is.** Start at the address that opened the connection. While it is a trusted proxy, take the next entry of `X-Forwarded-For` from the right. The first one that is not trusted is the client. With no header, no entries left, or an entry that is not an address, it is the last address reached. The header never counts when the connection is not from a trusted proxy.
3. **One place** works this out, before any other hook, for every page and route. Nothing else reads the header.
4. **BMuster notices.** When an admin's own request comes with `X-Forwarded-For` from an address that is not trusted, the console shows them a notice: the proxy's address, and the address BMuster would record for them if it were trusted. It links to the setting. It can be dismissed for that proxy address, and never shows to members.
5. **An admin decides.** Nothing is ever trusted by itself: anyone can send the header.
6. **The setting** is a panel on Settings → Security: the address recorded for you now, the list with Remove, a suggestion with **Trust this proxy**, and a field to add an address or range. After one is trusted, the panel shows the new address, and offers the next one the same way when a second proxy is in the chain ("Not your address? It may be another proxy").
7. **Saving** is a security change: it asks who you are (SPEC-RECHECK A3), is audited with the old and new lists, and alerts admins (SPEC-SECURITY-HARDENING A9). It takes effect at once, without a restart.
8. **The old variables go.** `ADDRESS_HEADER` and `XFF_DEPTH` are no longer read, and leave the container image. A server that still has them ignores them and says so once in its log at start-up. `PROTOCOL_HEADER` and `HOST_HEADER` stay: they do not decide who is asking.

## Acceptance criteria

| #   | Criterion                                                                                                | Test                            |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------- |
| PX1 | With nothing trusted, the header changes nothing, whatever it says.                                      | client address unit test        |
| PX2 | One and two trusted proxies give the client; entries a client adds itself on the left are ignored.       | client address unit test        |
| PX3 | IPv6, mapped IPv4, ranges, ports, spaces, junk and an empty header follow rule 2 and never throw.        | client address unit test        |
| PX4 | Sign-in limits and audit entries use the worked-out address; a direct connection cannot choose its own.  | hook and sign-in route tests    |
| PX5 | An admin behind an unknown proxy sees the notice; a member, a direct visitor and a trusted chain do not. | layout load and component tests |
| PX6 | Trusting, adding and removing need the re-check, are audited, alert admins and work at once.             | settings route test             |
| PX7 | Too wide a range, a duplicate and text that is not an address are refused under the field.               | schema and component tests      |
| PX8 | The old variables are ignored with one log line, and the server starts and signs in with them set.       | start-up test                   |

## Upgrading

A server that used the old variables records the proxy's address again until an admin confirms the proxy, once. The notice shows at the next sign-in. Nobody is locked out.

## Left out

Reading other headers (`Forwarded`, `CF-Connecting-IP`), and trusting by header or name.

## As built

- **The address.** `src/lib/domain/settings/client-address.ts` has the parser and the walk of rule 2. It has its own small IP parser, because the browser checks what an admin types with the same code. Addresses are recorded in their short standard form, and `::ffff:10.0.0.2` as `10.0.0.2`. A connection that closed before its address was read is recorded as `unknown`.
- **One place.** The hook `src/lib/server/hooks/client-address.ts` runs first and replaces `event.getClientAddress`, so every existing caller gets the worked-out address. It keeps what it found per request in a `WeakMap`, which the notice and the panel read; a page that asks without the hook having run throws.
- **The list** is one row in the settings table (`proxies.trusted`), so there is no migration. It is kept in memory and replaced when a change is saved. At most 50 entries. An address already covered by a range in the list is refused as a duplicate; a range wider than an entry in the list may be added.
- **The route** is `/api/settings/trusted-proxies`: `POST` adds one and `DELETE` removes one, both behind the re-check. The change, its audit entry and the alert are one transaction.
- **The notice** shows only when the header holds an address BMuster could record. A dismissal is kept in that browser, for that proxy address. It is not shown on the Settings page itself, where the panel says the same.
- **"Not your address?"** also shows when a client behind trusted proxies sent a header of its own, because the two cannot be told apart. The panel says to trust it only if it is your own proxy.
- **The old variables** are taken out of the environment by `server.ts` before adapter-node's handler, which reads them as it loads. The log line is `BMuster: ADDRESS_HEADER and XFF_DEPTH are no longer used and can be removed. Behind a proxy, an admin trusts it in Settings → Security → Trusted proxies.`
- **Tests:** `client-address.test.ts` beside the domain file (PX1–PX3, PX7) and beside the hook (PX4), `proxy-layout.test.ts` and `proxy-notice.svelte.test.ts` (PX5), `trusted-proxies-route.test.ts` (PX6, PX7), `trusted-proxies.test.ts` and `trusted-proxies.svelte.test.ts` (PX6, PX7), and `tests/unit/old-proxy-variables.test.ts` (PX8), which starts the real `server.ts` with adapter-node's real handler around a stand-in app.
- **Checked by hand** on a built server with a throwaway database, behind two small test proxies with addresses of their own and with the old variables set: set-up and sign-in worked, the notice named the first proxy, trusting one and then the other gave the client's address at once, and a made-up header was ignored through the proxies and directly. Not yet tried behind the real Nginx Proxy Manager, Traefik or Caddy.
