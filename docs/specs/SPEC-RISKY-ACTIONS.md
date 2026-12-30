# SPEC-RISKY-ACTIONS: Noticing an intruder, holding what they run, and pausing the account

**Status:** `IMPLEMENTED (v0.9.0)` · approved 2026-12-30 (Jack: "build the suspicious command detection into it too, go with your security conscious recommendations for sensible defaults"). It is released with SPEC-SECURITY-TAB.

> **Security work.** This adds a check in front of commands, file actions and terminal input, and a state that stops an account. It gives nobody new access. The access rules, the sign-in checks, the approval of AI commands and the agent's own checks all stay as they are.

## Problem

Someone who gets into an account has everything that account may do, at once, on every machine it reaches. The audit log shows it afterwards. Nothing notices it while it happens.

An intruder who believes they are in tends to act openly: they look for passwords, turn off protection, add an account for later, and move to the next machine. Those first steps look different from ordinary support work, so they can be noticed.

## What this is not

A pattern can always be written another way: encoded, split up, or put in a script. This catches mistakes, careless AI requests and an intruder who is not hiding. It is never a reason to give wider access. The screens and the docs must not promise more than that.

## Two parts

1. **Risky actions.** An action that matches a rule is recorded, or held until an admin approves it.
2. **Account pause.** An account that sets off enough rules, or acts far outside its usual pattern, is stopped until another admin has looked.

## Part 1: risky actions

### The rules

Each rule has a name, a reason in plain words, the systems it applies to and a level: **watch** (record it and tell admins) or **hold** (stop it until it is approved).

| Rule                              | Examples                                                                                                       | Level once on |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------- |
| Reads secrets                     | `.env`, private keys, `/etc/shadow`, the Windows SAM and SECURITY hives, browser password stores, LSASS memory | hold          |
| Turns off protection              | Defender, the firewall, SELinux, an endpoint agent                                                             | hold          |
| Hides tracks                      | clearing event logs, shell history or the audit service                                                        | hold          |
| Destroys data or copies           | wiping a disk, deleting shadow copies or backups, encrypting many files                                        | hold          |
| Makes a way back in               | a new administrator, an added SSH key, a new service or task that runs a download                              | hold          |
| Runs a download or hidden content | `curl … \| sh`, an encoded PowerShell command, `iex`                                                           | hold          |
| Opens a way out                   | tunnelling programs, a reverse shell                                                                           | hold          |
| Looks around                      | several of `whoami /all`, `net group`, `nltest`, `arp -a` close together                                       | watch         |
| Touches BMuster                   | stopping or removing the agent, reading the server's data folder                                               | hold          |

- The rules are data in `domain/risk/rules.ts`: one list, used everywhere. `commandWarnings`, which writes the hints on the approval card today, moves onto it, so there are not two lists.
- An admin can add rules, change a rule's level, and allow one exact saved command. Changing a rule asks who you are and alerts all admins, because an intruder would start there.
- Every pattern runs in time that grows with the length of the text only. A command is at most 8,000 characters.

### Where it looks

| Way in                      | What BMuster sees                               | What it can do                                    |
| --------------------------- | ----------------------------------------------- | ------------------------------------------------- |
| Commands and saved commands | The whole command                               | Hold it before any machine gets it                |
| AI assistants               | The whole command, already approved by a person | Name the rule on the card; ask for a second admin |
| Files                       | Each path and action                            | Hold a download, change or deletion               |
| Terminal                    | Keystrokes and output                           | Best effort: see below                            |
| Desktop                     | Pictures and keystrokes                         | Nothing about content; part 2 only                |

### The terminal

An intruder most likely opens a terminal, so leaving it out would miss the main case.

- The server puts together the line being typed, and reads the line on the screen when Enter is pressed. The second one also covers history and Tab completion.
- When the line matches a **hold** rule, the Enter is kept back. The person sees why, and the session waits for approval or drops the line.
- Full-screen programs, scripts and pasted blocks can get past it. That is accepted.
- **Nothing typed is stored.** SPEC-SESSIONS T7 stays true: the record holds the rule, the machine, the person and the time, never the line. A password typed at a prompt is not a line at a shell, but it can look like one, so the text is dropped from memory as soon as it has been checked.

### Holding

- A held action waits on the existing **Approvals** page, marked with the rule and its reason.
- **A different admin approves it.** Approving your own held action would let an intruder through. With one admin only, that admin types their two-factor code again; a remembered code does not count.
- It expires as AI requests do. Denied and expired actions never run.
- **It fails closed.** If the check throws, the action is held with the reason "BMuster could not check this".

## Part 2: account pause

### What sets it off

| Sign                                                                           | First value                                                         |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Held actions by one account                                                    | 3 in 10 minutes                                                     |
| Different machines opened by one account                                       | 10 in 10 minutes, or 3 times its usual busiest, whichever is higher |
| A held action soon after a sign-in from an address and browser not seen before | 1 within 30 minutes                                                 |
| A rule in this spec turned off, then a held action                             | 1 within 30 minutes                                                 |

The values are settings. One held action alone never pauses anybody, except in the last two rows.

### What a pause does

- Ends the person's sessions on machines, and stops waiting input at once.
- Cancels their commands that have not started. A command already running on a machine cannot be called back; the alert lists those.
- Stops their AI assistants, share links and API access.
- Refuses every new action. They can sign in, but see only that the account is paused and whom to ask.
- Tells every admin on every page and by email: who, which rule, which machines, from which address.

A pause is not the same as Disable. It keeps groups, links and settings, and says why it happened.

### Lifting it

- Another admin lifts it on the person's page, after a sign-in check, with a note that is audited.
- The page offers **Sign out everywhere and reset the password** first, because a pause that is lifted while the intruder still has the password changes nothing.
- `bmuster-server resume-account --email <address>` does it on the server, under the same rule as `reset-password`.
- **Nobody is locked out for good.** The last admin who can still act is never paused automatically. Their sessions end instead, and they must sign in again with two-factor.

An intruder could set off a pause on purpose to stop an admin from working. The rule on the last admin and the server command cover that.

## Watch first

The setting **Risky actions** has three positions: **Off**, **Watch only** and **On**. A server that updates starts on **Watch only**: it records what it would have held or paused, and changes nothing. A page lists those by rule, so false alarms can be allowed before it is turned on.

## Schema

- `risk_events`: id, user, machine (null for none), way in, rule, level, outcome (`watched`, `held`, `approved`, `denied`, `expired`), address, time. Never the command or the path; a held command is already on its run.
- `users.paused_at`, `users.paused_reason`; both null for an active account.
- `command_runs`: the rule that held it, null for none.
- `risk_rules`: rules an admin added or changed.

New tables and nullable columns only, so the release before it still runs on the same database.

## Acceptance criteria

| #    | Criterion                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------- |
| RA1  | Each built-in rule has examples it matches and ordinary support commands it does not.                                     |
| RA2  | With **On**, a command that matches a hold rule reaches no machine before a different admin approves it.                  |
| RA3  | The person who asked cannot approve their own held action while another active admin exists.                              |
| RA4  | A check that throws holds the action.                                                                                     |
| RA5  | A held file action does nothing on the machine before it is approved.                                                     |
| RA6  | In a terminal, a matching line typed, recalled from history or completed with Tab is recorded and alerts, and still runs. |
| RA7  | No typed text, command or path is in `risk_events`, the audit log or the server's log.                                    |
| RA8  | The first values above pause an account, and ordinary use just under them does not.                                       |
| RA9  | A pause ends sessions, cancels waiting commands, and refuses AI, share links and every changing route.                    |
| RA10 | The last active admin is never paused automatically.                                                                      |
| RA11 | Lifting a pause needs another admin with a recent sign-in, or the server command.                                         |
| RA12 | **Watch only** records and changes nothing.                                                                               |
| RA13 | Changing a rule or the setting asks who you are, is audited and alerts all admins.                                        |
| RA14 | The longest allowed command is checked against all rules in under 50 ms.                                                  |

Tests: `domain/risk/rules.test.ts` (RA1, RA14), `services/risk/*.test.ts` (RA2 to RA4, RA7 to RA13), the files and relay tests (RA5, RA6).

## Order of work

1. Rules, `risk_events`, watch only, for commands, AI and files.
2. Holding and the second admin.
3. Account pause.
4. The terminal.

Steps 1 to 3 are server-side only and need no agent update. Step 4 is planned the same way.

## Decisions

1. Any other admin approves a held action.
2. The terminal is **watched only** in this version, whatever the setting says: a match is recorded, alerts admins and counts towards a pause, but the line runs. Holding the Enter key follows once the watching has shown how many false alarms there are.
3. A pause happens without a person once the setting is **On**.
4. Bait files come later, as a part of their own.
5. The person is told why their action was held.
6. **Defaults.** A server that updates starts on **Watch only**, so an update never stops anybody's work. A new server starts **On**, and so does its address blocking.

## Out of scope

- Recording sessions, and reading the screen of a desktop session.
- Blocking addresses, known devices and sending security logs by syslog. They are in SPEC-SECURITY-TAB, in the same release; a pause uses its known-device check.

## As built

- Rules: `domain/risk/` (what each one looks for, with its examples in `rule-examples.ts`). Holding and pausing: `services/risk/` and `services/users/account-pause.ts`.
- **An added rule is a plain phrase**, never a pattern, so nobody can write one that stalls the server.
- **Known false alarms**, held although they are often ordinary work: `curl … | sh` installers, the usual Chocolatey one-line install, `cat .env`, adding a Defender exclusion, and `rm -rf` of a folder called backup. Allow the exact version of a saved command for work you do often.
- **Known gaps:** a forwarded port over SSH, turning on Remote Desktop, reading LAPS or BitLocker keys, and anything hidden in variables or a script. `cp` or `mv` of an application's secret file (such as `.env`) is not held; in Files, a rename that hides one is. Files copied through a desktop session meet no rule, and neither does what is typed there. The rules are not a promise.
- A request that a pause ends is shown as **Cancelled**, not as something nobody approved.
- Older versions do not know a pause: a server put back to 0.8.0 lets a paused account act again. Disable the account first.
- An approved upload is for that file, size and place, and for replacing or not replacing. BMuster does not look at what is in it, and the request says so.
- A pause also refuses to set up two-factor, so whoever caused it cannot add a way back in. When the only admin would be paused, their sessions, assistants, tokens and share links end instead.
- Activity of 0.8.0 cannot show entries it does not know. After a rollback its Activity page can fail until you update again. From 0.9.0 on, such an entry shows as something only a newer version knows.
