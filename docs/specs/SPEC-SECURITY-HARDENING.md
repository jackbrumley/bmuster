# SPEC-SECURITY-HARDENING: The smaller findings of the v0.5.6 review (0.6.1)

**Status:** `IMPLEMENTED (v0.6.1)` · approved 2026-12-28 (Jack: "include everything that's not a massive feature update") · **security work.**

The larger findings are in SPEC-PHONE-SESSIONS (parts C and G) and SPEC-RECHECK.

## Part A: the server

1. **Saved secrets stay with their server.** Changing the email server's host, port, security or username clears the saved password unless it is typed again; changing a sign-in provider's issuer or client id does the same for its client secret. The save is refused with a field error, and a test email uses only what was typed or what belongs to the unchanged server.
2. **Password attempts are counted before the hash is checked,** so attempts sent together cannot pass the limit; a right password clears them as today. At most four password hashes run at once, and the rest wait. The same goes for the re-check, your own password change and two-factor set-up.
3. **Signed-in re-checks have their own counter.** An outsider guessing at the sign-in page can no longer pause the re-checks and approvals of someone already signed in.
4. **A password reset ends everything else the person has open:** AI assistant access, diagnostics tokens and share links, besides their console and remote sessions. This covers a reset by an admin, by email and by the command line, and changing your own password. "Sign out everywhere else" keeps AI access, as SPEC-SIGN-IN S21 says.
5. **Links that sign someone in are masked in the server log:** invitation and password reset tokens, as share links are.
6. **A new two-factor key each time** set-up starts; an unfinished one is never shown again.
7. **Unsigned agent builds are refused** outside development, first installs included.
8. **Saved commands need approval by default** when an AI assistant runs them. A server where an admin has saved the setting keeps it.
9. **Security alerts.** All admins get a notification, and an email when email is set up, when: an admin is added, disabled or enabled again, or someone becomes one, a role changes, a two-factor is reset or turned off, a password is reset by an admin, a sign-in provider is added or changed, or a security or email setting changes. A changed email address is told at the old address too. The alert names who did it and from where, and holds no secret. A failure to send never undoes or blocks the change; it is logged.

## Part B: the agent

1. **Command text is not in the process list** on Linux: it reaches the shell another way that other local users cannot read.
2. **Linux reinstall stages its files in a private folder with a random name,** readable by root only.
3. **Windows install sets the owner of the data folder** as well as its permissions, and refuses a folder someone else made.
4. **Every `unsafe` block says why it is sound** (`clippy::undocumented_unsafe_blocks`).

## Part C: hygiene

Rules for what AGENTS.md already says and the code already keeps: no destructive SQL in migrations, no import cycles, `settings` and `audit` never import a feature area, route server files stay under 200 lines, Tabler is the only icon package, exact versions in `package.json`, and no re-exports outside `database/schema.ts`.

## Acceptance criteria

| #    | Criterion                                                                                           | Test                                    |
| ---- | --------------------------------------------------------------------------------------------------- | --------------------------------------- |
| SH1  | A changed email server or provider never receives the saved secret.                                 | settings and provider service tests     |
| SH2  | Twenty wrong passwords sent together check no more than the limit allows.                           | `password-sign-in.test.ts`              |
| SH3  | Failures at the sign-in page do not pause a signed-in person's re-check, and the other way round.   | `recent-sign-in.test.ts`                |
| SH4  | Each kind of reset ends AI access, diagnostics tokens and share links; signing out others does not. | reset and own-password tests            |
| SH5  | Invitation and reset tokens never reach the log.                                                    | `handle-error` test                     |
| SH6  | Starting two-factor set-up twice gives two keys, and only the last works.                           | `two-factor.test.ts`                    |
| SH7  | An unsigned build is not offered outside development.                                               | `releases` test                         |
| SH8  | With nothing saved, an AI assistant's saved command waits for approval; a saved choice is kept.     | MCP settings test                       |
| SH9  | Every event in A9 alerts every admin once, and a failed email changes nothing else.                 | notification service test, table-driven |
| SH10 | The command text is not in the shell's `/proc/<pid>/cmdline`.                                       | `spawn.rs` test                         |
| SH11 | The staging folder is private and its name is not predictable.                                      | `service_linux.rs` test                 |
| SH12 | Windows sets the owner and refuses a folder made by someone else.                                   | `windows.rs` test, on Windows           |
| SH13 | Each new hygiene rule fails its bad fixture and passes its good one.                                | hygiene fixtures                        |

## Left out

- The proxy settings of the container: SPEC-PROXY replaced `XFF_DEPTH` with a list of trusted proxies an admin confirms.
- Moving the release key offline, and copying the audit log to another host.

## As built

### Part A: the server

- **Saved secrets (A1).** The browser and the server use the same rule (`emailServerMoved`, `providerMoved`). Clearing the email password is accepted as well as typing it.
- **Counting first (A2, A3).** `countAttempt` looks and counts in one step before hashing, and a right answer forgets it. `sign_in_failures.counter` keeps `sign-in` and `signed-in` apart; an admin or command-line reset clears both. A right password with the code step still to come forgets only its own attempt.
- **Resets (A4).** `endOtherAccess` runs in the transaction that sets the password. The command line has no relay, so the share-link sweep, every few seconds, ends a guest's running session.
- **Logs (A5).** Tokens are masked in the path and in the error's own text.
- **Two-factor keys (A6).** A wrong code leaves the key on the page; reloading makes a new one. Without JavaScript the page reloads, so a wrong code there means scanning again.
- **Unsigned builds (A7).** The routes pass `any` only on the Vite dev server. A built server refuses them by name as well, so a build made without the signing key installs nowhere.
- **Saved commands (A8).** Choosing Off is stored even though it is the default.
- **Alerts (A9).** BMuster had no notices inside the console, so the new `security_alerts` table (migration 0031) holds one per admin for 90 days, shown above every page until dismissed. They are not notification rules and cannot be turned off; the email uses the Notification kind. Deleting a provider, trusted proxies, the AI assistant settings and command-line resets alert as well. Alert emails use the settings in force after the change, so when someone turns email off, the console notice is what tells the others. Disabling an admin and enabling one again alert too; doing either to a member does not. An emailed reset of one's own password does not alert.
- **Closing a desktop** ends its file-transfer session (SPEC-SESSION-FILES) with the desktop's own reason, before the agent's late "failed" can arrive. When the agent ends the desktop itself, its files socket may still report "failed" first.
- **Tests.** SH4 is `end-access.test.ts`; SH8 is in `saved-command-assistant.test.ts`; the hash limit is `passwords-in-turn.test.ts`.

### Part B: the agent

- **Command text.** The shell gets a fixed `-c` line; the text is in `BMUSTER_COMMAND`, readable only by the same account and root, and unset before the command runs. In a systemd unit it travels over the private socket (`stdio-host --command-from-agent`), so `systemctl` and the journal never show it. Exit codes, stdin and login profiles stay as they were; some shell error text now says `eval:`, and a command starting with `-` ends with 127 instead of 2.
- **Reinstall staging.** A new `0700` folder with a random 128-bit name, removed on every way out. The file is copied from there, never run.
- **Windows data folders.** Made with owner and rules in one step; a link, or a folder not owned by SYSTEM or Administrators, is refused before anything is removed. The release's `windows-tests` job proves it as an Administrator on each release.
- **`unsafe`.** `clippy::undocumented_unsafe_blocks` is denied. Writing the reasons down found two unsound blocks, both fixed: unaligned rectangles in `capture/dxgi.rs`, and a variable-length SID in `tray/windows.rs`.
