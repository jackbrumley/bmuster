# SPEC-OLDER-WINDOWS: Installing the agent on older Windows (0.7.1)

**Status:** `IMPLEMENTED (v0.7.1)`, except OW5, which needs a real Server 2016 · approved 2026-12-30 (Jack: "go ahead on all decisions"). Reported by Jack: the Add machine command stopped with "Could not create SSL/TLS secure channel". **Security work:** it changes the enrolment command and the agent.

## Problem

1. **The command fails before BMuster's script arrives.** Windows PowerShell on older Windows offers only SSL 3 and TLS 1.0 by default, and a proper proxy refuses both. The script cannot fix this, because it is what fails to download.
2. **The agent would not start there anyway.** It names `CreatePseudoConsole` (the terminal) as needed at start-up. Windows has it from build 17763 (Windows 10 1809, Server 2019), so an older Windows refuses to start the whole program. Jack then ran the downloaded agent by hand on the same computer: it ended with no output at all, not even an error.
3. **The agent needs `VCRUNTIME140.dll`,** which is not part of Windows. A clean computer may not have it: the same kind of fault as `libatomic` on Linux.
4. In local network mode the command uses `curl.exe`, which Windows has only from build 17134 (1803).

## Design

1. **The command turns TLS 1.2 on first,** adding it to what the computer allows. Where Windows chooses the versions itself it changes nothing, so TLS 1.3 still works. Certificate checks are unchanged. The one-line server install on bmuster.com gets the same.
2. **The agent includes the Visual C++ runtime** (`+crt-static`, Windows only). So do the tray program and the Windows server launcher.
3. **The agent looks for the terminal functions when a terminal opens.** Without them everything else works, and the Terminal tab says: "Terminal needs Windows 10 version 1809 or Windows Server 2019, or later."
4. **The script checks the Windows version before it downloads anything.** Before Windows 10 version 1607 or Server 2016 it stops with: "BMuster needs 64-bit Windows 10 version 1607 or Windows Server 2016, or later. This computer has {version}. Nothing was installed." Rust, which the agent is built with, supports nothing older.
5. **Local network mode without `curl.exe`:** the page keeps offering "Install manually", and says that it is the way for Windows before 1803.
6. **The supported versions are written down** in the README, on the Add machine page and in the FAQ.

## Rejected

- **Allowing TLS 1.0 or 1.1 on the proxy.** It weakens every connection for one command.
- **Changing the registry so that .NET uses strong cryptography.** It works, but changes the whole computer for every program, so it is the administrator's choice.
- **Server 2012 R2 and older.** Rust does not support it.

## Acceptance criteria

| #   | Criterion                                                                                                                           | Test                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| OW1 | With only SSL 3 and TLS 1.0 on, the command downloads the script over TLS 1.2; with the system default it leaves the setting alone. | unit test; Windows release test       |
| OW2 | No released Windows program needs `VCRUNTIME140.dll`, or a function newer than Server 2016, to start.                               | release workflow check of the imports |
| OW3 | Without the terminal functions, opening a terminal gives the message in 3 and nothing else fails.                                   | agent test                            |
| OW4 | An unsupported Windows is told so before anything is downloaded or changed.                                                         | install script test                   |
| OW5 | Install, desktop, files and commands work on Server 2016.                                                                           | manual test on a real one             |

## As built

- **The command starts Windows PowerShell itself** (`powershell -NoProfile -Command "…"`), so it works pasted into Command Prompt or any PowerShell (Jack: "whatever is simple, clean and universal"). It holds no `$` or inner double quotes, which PowerShell would read first. Tried in Command Prompt, PowerShell 5.1 and PowerShell 7. The server's command on bmuster.com has the same form.
- **When it fails:** "If the command does not work: download the agent file", then one command for either window. The pin in it has no quotes, because Command Prompt would pass them on.
- **Terminal functions:** `exec/conpty.rs`. `SetProcessDpiAwarenessContext` was newer than Server 2016 as well; `desktop/src/winsession/dpi.rs` looks for it and falls back to `SetProcessDpiAwareness`.
- **OW2:** `scripts/windows-start-check.ts` reads what each program needs to start and refuses a named list of newer functions and the Visual C++ runtime. A newer function that is not on the list would pass, so add to it when one is found.
- **Join first, then replace.** `install` used to remove the earlier agent before it joined, so a wrong code left the machine with none. It now joins into `<data folder>.installing` and replaces the earlier agent only then.
- **Reasons.** `agent/src/advice.rs` adds "What to do:" for a refused code, a name that does not resolve, a closed port and a certificate that is not trusted. The script explains the two codes Windows gives a program it cannot start.

## Open questions

1. Support Server 2016? Recommended: yes, without the terminal. Microsoft's support for it ends on 12 January 2027.
