# SPEC-RECHECK: Prove who you are again before it matters (0.6.1)

**Status:** `IMPLEMENTED (v0.6.1)` · approved 2026-12-28 (Jack: "go with your recommendations", then "just deploy everything under 0.6.1") · **security work:** changes sign-in, sessions and access.

## Problem

The security review of v0.5.6 found that one stolen console session is enough to open any machine and to make itself permanent: only commands and approvals ask who is there. "Keep me signed in" makes a session last longer, so this matters more now. It also found that a rule that asks first holds back only the desktop, while terminals, files and commands go ahead unasked.

## Part A: asking again

1. Uses the existing check (`recent-sign-in.ts`): the password, or with two-factor on an authenticator code. Wrong answers count towards the sign-in pauses. A right one makes that console session recent.
2. **Opening** a terminal, a desktop or a files session, and creating a share link, needs a check within the last **12 hours**. Coming back to a running session (a browser ticket) does not, and nor does each request on an open files session.
3. **Security changes** ask **every time**, whatever the last check (since 0.7.1, unless an answer was typed in that browser session in the last 10 minutes: RC11): adding a user, changing their name, email or role, disabling or enabling them, resetting a password or two-factor; access rules and group members; sign-in providers; the email server and security settings; AI access and diagnostics tokens. Changing your own password already asks for the current one (SPEC-PHONE-SESSIONS G1) and does not ask twice.
4. **Someone with no password** (a provider only) has nothing to type. Opening needs a sign-in within 12 hours and a security change one within 10 minutes; otherwise they are told to sign out and in again.
5. The server decides. A refusal carries a typed reason, so the page can show the prompt and send the same request again with the answer. Nothing trusts the page to have asked.
6. The prompt is one shared dialog, the one commands use, in every view: the tab, full screen, the pop-out and phones.
7. Commands and approvals keep their own 10 minutes. AI assistants and share-link guests are not asked: they have no console session, and their own approvals stand.

## Part B: a rule that asks first

1. Under a rule that asks first, terminals, files and command runs are refused with the same plain message as the desktop, until BMuster can ask the person at the screen. This covers saved commands, AI assistants and storage scans.
2. The running-session check (SPEC-PHONE-SESSIONS part C) ends such sessions as well, for the permission the session uses.
3. A person who also holds the permission from an unattended rule or as an admin is not held back: the union of rules works as it does today.
4. The access rules page says that asking first holds these back for now.

## Acceptance criteria

| #   | Criterion                                                                                                                   | Test                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| RC1 | Opening a terminal, desktop, files session or share link more than 12 hours after the last check is refused, with a reason. | service and route tests "RC1"                                                                            |
| RC2 | The right password or code opens it and makes the session recent; a wrong one counts towards the pauses.                    | route tests "RC2"                                                                                        |
| RC3 | Every security change in A3 is refused without an answer, even just after signing in.                                       | one table-driven route test "RC3"; Allow on the AI consent page in `oauth-consent-recheck.test.ts` "RC3" |
| RC4 | Reattaching to a running session never asks.                                                                                | browser ticket test "RC4"                                                                                |
| RC5 | Someone with no password is told to sign in again.                                                                          | service test "RC5"                                                                                       |
| RC6 | Each desktop view, the terminal, files and the admin pages show the prompt and carry on after it.                           | component tests, parity test "RC6"                                                                       |
| RC7 | Terminals, files, commands, saved commands and AI reads are refused under a rule that asks first, and running ones end.     | service tests, `session-access.test.ts` "RC7"                                                            |

## Security notes

- An authenticator code works once. Since 0.7.1 one typed answer covers security changes for 10 minutes (RC11), so two in a row no longer need the next code.
- RC3's table lists every route it covers. A new security route is added there.

## Open questions

None. The developer approved the windows and the scope.

## As built

- **One way to ask.** `services/auth/recheck.ts` holds the windows and the words, `guards/rechecked.ts` wraps a route that makes a security change, and a refusal carries `recheck: { ask, answer }`. In the browser only `api-client.ts` reads it: it opens the shared dialog and sends the request again. Commands, approvals and linking a provider use the same path.
- **Two ways to answer.** A security change carries the answer in its own request. Opening proves it first through `POST /api/account/recheck`, then sends the request again, because a download is not a JSON call.
- **Files.** Only opening a new files channel asks. Each browser session has its own files session, so one browser's check never opens another's; a person's AI assistants share a separate one. The session's own file panel is part of the desktop session and does not ask.
- **Guests and AI** are told apart by the type of the caller, not by a missing token.
- **Also asked:** revoking a diagnostics token, and creating or renaming a group. **Not asked,** each with its reason in `recheck-routes.test.ts`: Stop all AI access, disconnecting an assistant, signing out other browsers (all only take access away), the test email, and the two-factor routes, which take a password or code already. A new changing route in the security folders fails that test until it is listed.
- **Asks first.** `access.ts` has one helper for opening and for the running-session check, by the permission each kind uses, so they cannot disagree. The machine's tabs say why instead of offering to connect.
- **Allowing an AI assistant** asks every time as well. The consent page is outside the console and is a plain form post, so the password or code box is on the page and works without JavaScript. The form's address carries the assistant's request and its body only the answer, so a refused attempt shows the same page again, with the same redirect in its content security policy. Someone with no password has 10 minutes, then is told to sign in again. Cancel never asks. `recheck-routes.test.ts` also lists every page that takes a form post, so a new one cannot be missed.
- **Left:** a share link made under a rule that asks first still connects its guest (SPEC-SHARE-LINKS D1).

---

# Addition: the prompt is never hidden by full screen (0.7.1)

**Status:** `IMPLEMENTED (v0.7.1)` · approved 2026-12-30 (Jack: "yes go ahead on those fixes"). Reported by Jack from a phone.

## Problem

On a phone, Connect starts the session and goes full screen in the same tap. When the server asks who is there, its answer can arrive before full screen has finished opening. The browser then draws the full screen over the prompt. The prompt still holds all input, so the screen looks stuck. If the prompt opens after full screen it shows normally, which is why this happens only sometimes. Reproduced in Chrome on 2026-12-30.

iPhones have no such full screen for page elements: there the stage fills the window and the prompt shows above it.

## Design

1. While a shared dialog (the confirmation or a `Modal`) is open and full screen changes, it is shown again, which puts it back on top. What was typed and which box has focus are kept. Several open dialogs keep their order.
2. One helper does this for both components, so every page gets it.
3. Full screen stays on. Going full screen only after the answer was considered: it is a larger change to Connect, and would not cover someone tapping Full screen while a prompt is open.

## Acceptance criteria

| #    | Criterion                                                                                                                                                     | Test                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| RC8  | A prompt opened just before full screen begins is visible in full screen (checked from the drawn picture, because a hit test passes even when it is covered). | browser test "RC8"  |
| RC9  | Typed text and focus survive, and the prompt is not answered by being shown again.                                                                            | browser test "RC9"  |
| RC10 | Two open dialogs keep their order.                                                                                                                            | browser test "RC10" |

## Security notes

What is asked, when, and how the server checks it do not change.

As built: `src/lib/ui/dialog-on-top.ts`, used by `confirm-dialog.svelte` and `modal.svelte`.

## Open questions

None.

---

# Addition: one code covers several changes (0.7.1)

**Status:** `IMPLEMENTED (v0.7.1)` · approved 2026-12-30 (Jack: "go ahead on all decisions"). Reported by Jack. **Security work:** it changes A3, "every time, whatever the last check".

## Problem

An authenticator code works once. A second security change within 30 seconds asks for a code when the phone still shows the used one, so the person must wait. The message says "That code is not right", which is wrong, and the attempt counts towards the pauses.

## Design

1. **A typed answer covers security changes for 10 minutes,** in that browser session only: the window commands already use. Signing in alone does not count, so the first change still asks.
2. **A used code says so:** "You have already used that code. Wait for your app to show the next one." It is still refused. It does not count towards the pauses, because only someone who had the right code can see it.
3. Allowing an AI assistant (the consent page) still asks every time: another program opens that page.
4. Opening keeps its 12 hours. Changing your own password still asks for the current one.

## Acceptance criteria

| #    | Criterion                                                                                                  | Test                    |
| ---- | ---------------------------------------------------------------------------------------------------------- | ----------------------- |
| RC11 | After a typed answer, another security change within 10 minutes does not ask; after 10 minutes it does.    | service and route tests |
| RC12 | Signing in, or an answer in another browser session, does not cover a change.                              | service test            |
| RC13 | A used code is refused with its own words and does not count towards the pauses; a wrong one still counts. | service test            |
| RC14 | The consent page asks every time.                                                                          | consent page test       |

## Security notes

Someone who takes over a session within 10 minutes of a typed answer could make a security change without a code. Today they could not. Commands on machines already accept that risk with the same window.

As built: `services/auth/recheck.ts`, `recent-sign-in.ts` and `guards/rechecked.ts`; the consent page asks for itself (`routes/oauth/authorize/+page.server.ts`).

## Open questions

1. Approve this loosening of A3? Recommended.
