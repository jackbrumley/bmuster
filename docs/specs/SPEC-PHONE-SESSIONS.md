# SPEC-PHONE-SESSIONS: Remote sessions that suit a phone (0.6.1)

**Status:** `IMPLEMENTED (v0.6.1)` · 2026-12-28 (Jack: "let's go ahead and build all of it") · **security work:** parts B and C change sign-in, sessions and access.

## Problem

Most remote sessions are a big-screen desktop controlled from a phone, in Firefox on Android, in fixed cursor mode. Today:

- Looking at another app for a minute ends the session, a failed first reconnect after a reload forgets it, and a new session always opens on the primary display.
- Sign-in ends after 12 hours without a request, so the phone signs in every day.
- The controls sheet blocks the screen behind it, covers the fixed cursor, has no Return key and leaves a gap at the phone's edges.
- The cursor can vanish while controlling by touch.
- The notice bar at the machine covers window close buttons, and on several monitors it sits at the centre of all of them together.
- Disabling a person, or taking their access away, leaves their open remote sessions running.

## Part A: reconnecting

1. **Hold.** A console user's desktop session that has had a browser is held for 15 minutes without one. A session no browser ever joined, terminals and share-link guests keep 60 seconds. The 60-minute idle limit is unchanged.
2. **No pile-up.** Opening a desktop on a machine ends the same person's other desktop sessions there that have no browser, so held sessions never use up the machine's four.
3. **Coming back.** When the page becomes visible, is shown from the back/forward cache or goes online, a waiting retry runs at once. If the socket looks open, the page sends `{type: 'ping'}`; the relay itself answers `{type: 'pong'}`, and with no frame of any kind within 3 seconds the page reattaches. The first retry after a drop is immediate, later ones every 2 seconds.
4. **Reload.** The reconnect window starts when the page starts to resume or take back a session, so one failed request no longer forgets it. The page gives up a little before the server does (14 minutes held, 55 seconds otherwise).
5. **Screen.** The display last chosen on a machine is kept in this browser and picked again when a **new** session opens, if the machine still has it (or still offers All screens). A reattach keeps what the session shows. Share-link guests have nothing remembered.

## Part B: keep me signed in (security)

1. The sign-in page has a **Keep me signed in on this device** box, off by default, for a password and for "Continue with".
2. Ticked: the session ends after 14 days without a request or 90 days after it started. Not ticked: 12 hours and 30 days, as before.
3. The choice is stored with the session and with the half-signed-in challenge, and travels inside the sealed OpenID Connect flow cookie, so the server decides the length and a later step cannot change it. First-run setup and invitations are never remembered.
4. Everything else about a session is unchanged: two-factor, the password re-check for commands, "Sign out everywhere else", and ending on disable or password reset.

**Schema (additive):** `console_sessions.remembered` and `sign_in_challenges.remember`, boolean, not null, default false.

## Part C: access taken away ends live sessions (security)

1. A running session of a console user must still be allowed: the person exists and is enabled, the machine is not removed, the person holds the permission the session uses (`terminal`; `desktop-control` or `desktop-view` by mode; `files`; `run-commands`), and the session would not now be refused for asking first.
2. Every session except a command run and a file session (part G, 6) also needs its person to have a console session left. Signing out everywhere, a password reset (including the command-line one) and disabling therefore end it.
3. Checked **at once** after a change to a person, group, access rule or machine and after sign-out, and **every 10 seconds** as the backstop, whatever made the change.
4. **Fails closed:** a check that throws ends that session and is logged.
5. The session ends with the existing reason `permission-removed` and is audited like any other. A browser ticket is refused to a person who fails the same check.
6. Share-link sessions keep their own sweep.

## Part D: the phone's controls

1. **The screen stays live** with the sheet open: drag, pan, pinch, scroll and tap reach the machine as they do with it closed, and none of them closes the sheet. The backdrop goes. Replaces SPEC-DESKTOP-FLOATING 7 and F4.
2. **The round button** shows an X while the sheet is open and closes it. It stays in reach and is never covered by the sheet. Escape closes it too.
3. **Edge to edge.** The bottom sheet touches the left, right and bottom edges of the screen with square bottom corners, and pads its content by the safe-area insets. The side panel touches its three edges the same way.
4. **Shorter.** The bottom sheet is at most 45% of the height.
5. **Fixed cursor.** The cursor sits at the centre of the part of the screen the sheet leaves showing. Opening, closing or resizing the sheet moves the picture, never the remote pointer.
6. **Keys.** The key bar gains Return and Backspace, which take latched Ctrl and Alt.
7. **Cursor.** In a control session driven by touch a cursor is always drawn where the pointer was last sent: also while the machine reports it hidden or on another display, and with a plain arrow when no shape has arrived or one would not decode. A mouse and a watch-only session keep today's rules.

## Part E: the notice at the machine

1. The notice bar and its pill sit at the bottom right of the **primary** display, 12 px from the edges of the area above the taskbar.
2. Windows uses the primary display's work area. X11 uses the struts panels declare (`_NET_WM_STRUT_PARTIAL`, else `_NET_WM_STRUT`) that fall on the primary monitor. With no panel found, the bar sits 100 px up.
3. The bar follows a change of monitors, primary display or panel. It grows left and up when it opens, so it never leaves the display.
4. It is never hidden, moved off screen or made optional by this change.

## Part F: the console

1. Machines has an **Add machine** button in its header for admins, with or without machines.
2. The phone's tab bar calls it **Add**; the sidebar still says Add machine. Tab labels are centred.
3. The browser tab says **BMuster** on every page. The popped-out desktop keeps the machine's name, because it is a window of its own.

## Part G: passwords, providers and signing (security)

Approved by the developer on 2026-12-28, from the security review of v0.5.6.

1. **Changing your own password** needs the current one, checked as a sign-in is (wrong answers count towards the pauses). An account with no password can set one only within 10 minutes of signing in. Every other console session of that person ends; the one that made the change stays.
2. **An admin resetting a member's password** works as before.
3. **A provider links to an existing account by email only when that account has never been used:** no password, no linked provider and no sign-in. That is the person invited to sign in with a provider. Anyone else is told to sign in as usual and link the provider from Account.
4. **The email must be verified.** `email_verified` must be `true`. Microsoft Entra does not send it, so for that kind a missing value is accepted, `false` never.
5. **Account has a Link button** for each enabled provider not linked yet. It needs a sign-in checked within the last 10 minutes, like commands. The flow is bound to the person who started it, and the callback refuses if someone else, or nobody, is signed in. A subject already linked to another account is refused. Linking is audited.
6. **File sessions (`files`) do not need an open console session** (part C): every request on one is already checked, and an AI assistant's storage scan may belong to someone with no browser signed in. Every other check in part C still applies to them.
7. **Signing a release waits for the maintainer.** The jobs that use the release key run in the GitHub environment `release-signing`, which needs an approval. Since 0.8.0 those jobs only sign (SPEC-ADMIN-SAFETY part 14).

## Acceptance criteria

| #    | Criterion                                                                                                                          | Named test                                                                      |
| :--- | :--------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------ |
| PS1  | A person's desktop is held 15 minutes; a guest's, a terminal and a session never joined end after 60 seconds.                      | `relay.test.ts` "PS1"                                                           |
| PS2  | A new desktop ends the person's browserless ones on that machine, not one in use, another person's or another machine's.           | `sessions.test.ts` "PS2"                                                        |
| PS3  | Visible, page shown and online retry at once; a silent open socket is replaced after 3 seconds; one that answers is kept.          | `session-link.svelte.test.ts` "PS3", `relay.test.ts` "PS3"                      |
| PS4  | A failed first request after a reload keeps the session and tries again.                                                           | `session-link.svelte.test.ts` "PS4"                                             |
| PS5  | A new session picks the remembered display; a missing one is ignored; a reattach and a guest pick nothing.                         | `display-memory.test.ts` "PS5", `desktop-session.svelte.test.ts` "PS5"          |
| PS6  | Remembered and ordinary sessions each end at their own idle and longest limits.                                                    | `sessions.test.ts` (auth) "PS6"                                                 |
| PS7  | The choice survives the code step, the set-up step and a provider; setup and invitations are never remembered.                     | `password-sign-in.test.ts`, `oidc-sign-in.test.ts` "PS7"                        |
| PS8  | Disabling, a role change, a rule or group change, machine removal and losing the last console session each end the right sessions. | `session-access.test.ts` "PS8"                                                  |
| PS9  | A check that throws ends the session; a browser ticket is refused to a person without access.                                      | `session-access.test.ts` "PS9"                                                  |
| PS10 | With the sheet open, a tap, drag and pinch on the screen act on the machine and the sheet stays open.                              | `floating-controls.svelte.test.ts`, `desktop-full-screen.svelte.test.ts` "PS10" |
| PS11 | The button shows an X and closes the sheet; the sheet never covers it.                                                             | `floating-controls.svelte.test.ts` "PS11"                                       |
| PS12 | The sheet touches the edges, pads the safe areas and is at most 45% high.                                                          | `floating-controls.svelte.test.ts` "PS12"                                       |
| PS13 | The fixed cursor centres in the space left, and opening the sheet sends no pointer message.                                        | `fixed-cursor.test.ts`, `desktop-full-screen.svelte.test.ts` "PS13"             |
| PS14 | Return and Backspace go with latched modifiers.                                                                                    | `key-bar.svelte.test.ts` "PS14"                                                 |
| PS15 | Touch control always draws a cursor; a mouse and watch-only follow the machine.                                                    | `cursor-plan.test.ts`, `local-cursor.svelte.test.ts` "PS15"                     |
| PS16 | The notice is placed at the bottom right of the primary display, above its panel, or 100 px up without one.                        | `notice/position.rs` `ps16_*`                                                   |
| PS17 | Admins see Add machine in the header, members do not; the tab bar says Add.                                                        | `machines-page.svelte.test.ts`, `shell-frame.svelte.test.ts` "PS17"             |
| PS18 | No page but the popped-out desktop sets a title of its own.                                                                        | `page-title.test.ts` "PS18"                                                     |
| PS19 | Changing your own password needs the current one (or a fresh sign-in with none set), and ends the other console sessions.          | `users.test.ts`, users route test "PS19"                                        |
| PS20 | A provider links by a verified email only to a never-used account; an account in use is refused, whatever its role.                | `oidc-sign-in.test.ts` "PS20"                                                   |
| PS21 | Linking from Account works for the person who started it, after a recent sign-in, and for nobody else.                             | `oidc-sign-in.test.ts`, `account-page.svelte.test.ts` "PS21"                    |
| PS22 | A file session outlives the last console session, and still ends when access is taken away.                                        | `session-access.test.ts` "PS22"                                                 |

## Security notes

- A held session keeps a machine's control channel open for longer. It still needs a fresh single-use ticket from a signed-in person to rejoin, passes the part C check, ends on 60 minutes without input, and shows the notice at the machine throughout.
- A remembered session is a longer-lived cookie on a phone. It is opt-in, and part C makes ending it end the remote sessions with it.
- `ping` is answered by the relay and never reaches an agent. It does not count as input, so it cannot keep an idle session alive.

## Open questions

None for this release. The wider findings of the 2026-12-28 security review are separate decisions.

## As built

### Part E

- `notice/position.rs` holds the placement rule; `notice/x11_place.rs` reads the monitors and panels, every 2 seconds.
- Cinnamon and GNOME draw their panel inside the compositor, so no window declares a strut. There the bar uses `_GTK_WORKAREAS_D<desktop>`, one work area per monitor. `_NET_WORKAREA` covers all monitors together, so it counts only with a single monitor.
- The 100 px rule applies when no panel is found on any side of the primary display, which includes a Windows taskbar that hides itself.
- If the monitors cannot be read, the bar still shows, placed by the whole screen until a later read works.
- The Windows bar was compiled and linted but not run before release: check it on a real machine.

### Parts A to C

- `relay-session.ts` holds one session's state and how long it lasts without a browser; `session-access.ts` is the check in part C.
- A 401 when asking for a browser ticket ends the page's session at once, because the server ends it too.
- Desktops about to be replaced do not count towards the ten-session limit, and a refused open ends none of them.

### Part D

- A likely cause of the vanishing cursor: the page dropped every cursor shape on a display change, but the agent sends each shape once per greeting. Shapes now survive a display change.
- Until a machine shows that its cursor is separate from its picture (a shape, or a position that is visible or not all zeros), touch draws none, so a Wayland machine that draws its own cursor never shows two.
- While the sheet is open, the centre for the fixed cursor also leaves out the phone's keyboard.
- Tested in headless Chromium, not on a phone: Firefox on Android is in the release's test steps.

### Part G

- `own-password.ts` changes your own password; `users.ts` `setPassword` resets a member's and refuses your own. Changing your own also cancels unused reset links.
- Linking goes by the provider's subject, so the email there may differ. It is started by a POST that returns the provider's address, because the content security policy blocks a form sent on to another site.
- Deleting a provider removes its links, and email does not link people who have signed in before. After adding it again, members need a password from an admin; an admin with no password needs the command-line reset.
- Signing asks for approval twice in a release: once for the agents, once for the server archives.
- **Rollback.** 0.6.1 has `rollbackFrom: []`: the migration is additive, but an older server's Activity page refuses the two new audit kinds (`provider-linked`, `provider-link-refused`), as with 0.4.3 (SPEC-DIAGNOSTICS). Widening it is Jack's call.
