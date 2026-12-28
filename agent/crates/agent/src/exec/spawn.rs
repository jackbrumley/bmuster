//! Which program a session starts, with which arguments, environment and
//! working folder. Shared by the terminal and the exec runner.

use anyhow::{bail, Result};
use bmuster_protocol::session::Shell;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// A program to start and the arguments after its name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Program {
    pub path: PathBuf,
    /// Unix: the name the program sees as `argv[0]`; a leading `-` makes a
    /// login shell. Windows ignores it.
    pub arg0: OsString,
    pub args: Vec<OsString>,
    /// A command for the shell, on Unix: never an argument, because every
    /// user of the machine can read those (SPEC-SECURITY-HARDENING B1).
    /// Whatever starts the program passes it in [`COMMAND_VARIABLE`].
    pub command: Option<OsString>,
}

/// Holds the command's text in the shell's environment, which only the same
/// account and root can read.
pub const COMMAND_VARIABLE: &str = "BMUSTER_COMMAND";

/// What the shell is given with `-c`: takes the text out of the environment,
/// so nothing the command starts inherits it, and runs it as written. The
/// space keeps a text that starts with `-` from being an option of `eval`.
#[cfg(unix)]
const RUN_COMMAND: &str =
    "bmuster_command=$BMUSTER_COMMAND; unset BMUSTER_COMMAND; eval \" $bmuster_command\"";

/// Where and with what environment a session's processes run.
#[derive(Debug, Clone)]
pub struct Launch {
    pub program: Program,
    pub env: Vec<(OsString, OsString)>,
    pub cwd: PathBuf,
}

#[cfg(unix)]
fn first_existing(candidates: &[&str]) -> Option<PathBuf> {
    candidates
        .iter()
        .map(Path::new)
        .find(|path| path.is_file())
        .map(Path::to_path_buf)
}

#[cfg(unix)]
fn unix_shell(shell: Shell) -> Result<PathBuf> {
    let candidates: &[&str] = match shell {
        Shell::Bash => &[
            "/bin/bash",
            "/usr/bin/bash",
            "/usr/local/bin/bash",
            "/opt/homebrew/bin/bash",
        ],
        Shell::Sh => &["/bin/sh", "/usr/bin/sh"],
        Shell::Zsh => &["/bin/zsh", "/usr/bin/zsh", "/usr/local/bin/zsh"],
        Shell::Powershell | Shell::Cmd => {
            bail!("{} is a Windows shell", shell.as_str())
        }
    };
    match first_existing(candidates) {
        Some(path) => Ok(path),
        None => bail!("{} is not installed on this machine", shell.as_str()),
    }
}

#[cfg(windows)]
fn windows_shell(shell: Shell) -> Result<PathBuf> {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| OsString::from(r"C:\Windows"));
    let path = match shell {
        Shell::Powershell => {
            Path::new(&root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe")
        }
        Shell::Cmd => Path::new(&root).join(r"System32\cmd.exe"),
        Shell::Bash | Shell::Sh | Shell::Zsh => bail!("{} is not a Windows shell", shell.as_str()),
    };
    if !path.is_file() {
        bail!("{} is missing from this machine", path.display());
    }
    Ok(path)
}

/// An interactive shell for a terminal: a login shell on Unix.
pub fn interactive(shell: Shell) -> Result<Program> {
    #[cfg(unix)]
    {
        let path = unix_shell(shell)?;
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| shell.as_str().to_string());
        Ok(Program {
            path,
            arg0: OsString::from(format!("-{name}")),
            args: Vec::new(),
            command: None,
        })
    }
    #[cfg(windows)]
    {
        let path = windows_shell(shell)?;
        let args = match shell {
            Shell::Powershell => vec![OsString::from("-NoLogo")],
            _ => Vec::new(),
        };
        Ok(Program {
            arg0: path.clone().into_os_string(),
            path,
            args,
            command: None,
        })
    }
}

/// One command, run without a terminal and without input.
pub fn command_line(shell: Shell, command: &str) -> Result<Program> {
    #[cfg(unix)]
    {
        let path = unix_shell(shell)?;
        let flag = if shell == Shell::Sh { "-c" } else { "-lc" };
        Ok(Program {
            arg0: path.clone().into_os_string(),
            path,
            args: vec![OsString::from(flag), OsString::from(RUN_COMMAND)],
            command: Some(OsString::from(command)),
        })
    }
    #[cfg(windows)]
    {
        let path = windows_shell(shell)?;
        let args = match shell {
            Shell::Powershell => vec![
                OsString::from("-NoLogo"),
                OsString::from("-NoProfile"),
                OsString::from("-NonInteractive"),
                OsString::from("-Command"),
                OsString::from(command),
            ],
            _ => vec![
                OsString::from("/d"),
                OsString::from("/c"),
                OsString::from(command),
            ],
        };
        Ok(Program {
            arg0: path.clone().into_os_string(),
            path,
            args,
            command: None,
        })
    }
}

/// The account the agent runs as (root or SYSTEM in a service; the
/// developer in a development run): its name, home folder and shell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub name: String,
    pub home: PathBuf,
}

#[cfg(unix)]
pub fn agent_account() -> Account {
    use std::ffi::CStr;
    // SAFETY: geteuid has no arguments and cannot fail.
    let uid = unsafe { libc::geteuid() };
    // SAFETY: passwd is plain integers and pointers, for which all zeroes is a
    // value; nothing reads it before getpwuid_r fills it in.
    let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    let mut buffer = vec![0 as libc::c_char; 16 * 1024];
    // SAFETY: every pointer is valid for the call; `buffer` outlives the use
    // of the strings `entry` points into.
    let status = unsafe {
        libc::getpwuid_r(
            uid,
            &mut entry,
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut found,
        )
    };
    if status != 0 || found.is_null() {
        let name = if uid == 0 { "root" } else { "unknown" };
        return Account {
            name: name.into(),
            home: PathBuf::from("/"),
        };
    }
    // SAFETY: getpwuid_r succeeded, so both are NUL-terminated strings in `buffer`.
    let (name, home) = unsafe {
        (
            CStr::from_ptr(entry.pw_name).to_string_lossy().into_owned(),
            CStr::from_ptr(entry.pw_dir).to_string_lossy().into_owned(),
        )
    };
    Account {
        name,
        home: PathBuf::from(home),
    }
}

/// On Windows `home` is where sessions start: the system drive's root
/// (`C:\`), not SYSTEM's profile under `C:\WINDOWS\system32\config`.
#[cfg(windows)]
pub fn agent_account() -> Account {
    let name = std::env::var("USERNAME").unwrap_or_else(|_| "SYSTEM".into());
    let home = system_drive_root(std::env::var("SystemDrive").ok().as_deref());
    Account { name, home }
}

/// `C:\` from `%SystemDrive%` (`C:`); `C:\` when it is missing or odd.
#[cfg(any(windows, test))]
fn system_drive_root(system_drive: Option<&str>) -> PathBuf {
    match system_drive {
        Some(drive)
            if drive.len() == 2
                && drive.as_bytes()[0].is_ascii_alphabetic()
                && drive.ends_with(':') =>
        {
            PathBuf::from(format!("{drive}\\"))
        }
        _ => PathBuf::from(r"C:\"),
    }
}

/// The search path for session processes on Unix: the agent's own may be a
/// service manager's minimal one.
#[cfg(unix)]
pub const UNIX_PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/// The environment for a session, as the agent's account, for console user
/// `console_user`. On Unix it starts clean (a service's environment is not a
/// login's); on Windows it is the agent's own, which holds what Windows
/// programs need (`SystemRoot`, `ComSpec`, …).
pub fn environment(
    account: &Account,
    program: &Program,
    console_user: &str,
    terminal: bool,
) -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = Vec::new();
    #[cfg(unix)]
    {
        let lang = std::env::var_os("LANG")
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| OsString::from("C.UTF-8"));
        env.push(("HOME".into(), account.home.clone().into_os_string()));
        env.push(("USER".into(), account.name.clone().into()));
        env.push(("LOGNAME".into(), account.name.clone().into()));
        env.push(("SHELL".into(), program.path.clone().into_os_string()));
        env.push(("PATH".into(), UNIX_PATH.into()));
        env.push(("LANG".into(), lang));
        if terminal {
            env.push(("TERM".into(), "xterm-256color".into()));
            env.push(("COLORTERM".into(), "truecolor".into()));
        }
    }
    #[cfg(windows)]
    {
        let _ = (account, program, terminal);
        env.extend(
            std::env::vars_os().filter(|(name, _)| !name.eq_ignore_ascii_case("BMUSTER_USER")),
        );
    }
    env.push(("BMUSTER_USER".into(), console_user.into()));
    env
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn unix_shells_resolve_to_login_shells() {
        let sh = interactive(Shell::Sh).unwrap();
        assert!(sh.path.is_file());
        assert!(sh.arg0.to_string_lossy().starts_with('-'));
        assert!(interactive(Shell::Powershell).is_err());
        let one = command_line(Shell::Sh, "echo hi").unwrap();
        assert_eq!(
            one.args,
            [OsString::from("-c"), OsString::from(RUN_COMMAND)]
        );
        assert_eq!(one.command, Some(OsString::from("echo hi")));
    }

    #[test]
    fn the_environment_starts_clean_and_names_the_console_user() {
        let account = agent_account();
        assert!(!account.name.is_empty());
        let program = interactive(Shell::Sh).unwrap();
        let env = environment(&account, &program, "Jack", true);
        let get = |name: &str| {
            env.iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.to_string_lossy().into_owned())
        };
        assert_eq!(get("BMUSTER_USER").as_deref(), Some("Jack"));
        assert_eq!(get("TERM").as_deref(), Some("xterm-256color"));
        assert_eq!(get("PATH").as_deref(), Some(UNIX_PATH));
        assert_eq!(
            get("CARGO"),
            None,
            "nothing leaks from the agent's environment"
        );
    }
}

/// SPEC-SECURITY-HARDENING B1.
#[cfg(all(test, target_os = "linux"))]
mod private_command_tests {
    use super::*;
    use crate::exec::pipe::{run, Limits, Stream};
    use crate::exec::placement::Placement;
    use std::sync::atomic::AtomicBool;
    use std::time::Duration;

    /// The exit code, output and error output of `command` in `shell`.
    fn ran(shell: Shell, command: &str) -> (i32, String, String) {
        let program = command_line(shell, command).unwrap();
        let account = agent_account();
        let env = environment(&account, &program, "tester", false);
        let launch = Launch {
            program,
            env,
            cwd: std::env::temp_dir(),
        };
        let limits = Limits {
            timeout: Duration::from_secs(20),
            max_output_bytes: 1024 * 1024,
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let outcome = run(
            &launch,
            &Placement::InProcess,
            limits,
            &AtomicBool::new(false),
            |stream, bytes| match stream {
                Stream::Stdout => out.extend_from_slice(bytes),
                Stream::Stderr => err.extend_from_slice(bytes),
            },
        )
        .unwrap();
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
        (outcome.exit_code, text(out), text(err))
    }

    fn installed() -> Vec<Shell> {
        [Shell::Sh, Shell::Bash, Shell::Zsh]
            .into_iter()
            .filter(|shell| unix_shell(*shell).is_ok())
            .collect()
    }

    #[test]
    fn sh10_the_command_text_is_not_in_the_process_list() {
        for shell in installed() {
            let (code, out, err) = ran(
                shell,
                ": hunter2; tr '\\0' ' ' </proc/$$/cmdline; tr '\\0' ' ' </proc/self/cmdline; exit 6",
            );
            assert_eq!(code, 6, "{err}");
            assert!(out.contains(shell.as_str()), "{out}");
            assert!(!out.contains("hunter2"), "{shell:?}: {out}");
        }
    }

    #[test]
    fn sh10_commands_run_as_written() {
        for shell in installed() {
            for (command, code, output) in [
                ("printf '%s|' \"$0\" $#; exit 3", 3, None),
                ("cat; echo \"a  'b' \\$HOME\"", 0, Some("a  'b' $HOME\n")),
                ("cat <<END\nx $((1+1))\nEND\n", 0, Some("x 2\n")),
                ("# note\necho two", 0, Some("two\n")),
                ("set -e; false; echo no", 1, Some("")),
                ("trap 'echo bye' EXIT; exit 2", 2, Some("bye\n")),
                ("kill -9 $$", 137, Some("")),
                ("", 0, Some("")),
            ] {
                let (got, out, err) = ran(shell, command);
                assert_eq!(got, code, "{shell:?} {command:?}: {err}");
                match output {
                    Some(output) => assert_eq!(out, output, "{shell:?} {command:?}"),
                    None => assert!(out.ends_with("|0|"), "{shell:?} {command:?}: {out}"),
                }
            }
        }
    }

    /// What the command starts does not inherit its text.
    #[test]
    fn sh10_the_command_text_is_not_passed_on() {
        for shell in installed() {
            let (_, out, _) = ran(shell, ": hunter2; env");
            assert!(out.contains("BMUSTER_USER=tester"), "{out}");
            assert!(!out.contains("hunter2"), "{shell:?}: {out}");
        }
    }
}

#[cfg(test)]
mod start_folder_tests {
    use super::system_drive_root;
    use std::path::PathBuf;

    #[test]
    fn windows_sessions_start_at_the_system_drive_root() {
        assert_eq!(system_drive_root(Some("C:")), PathBuf::from("C:\\"));
        assert_eq!(system_drive_root(Some("D:")), PathBuf::from("D:\\"));
        assert_eq!(system_drive_root(None), PathBuf::from("C:\\"));
        assert_eq!(system_drive_root(Some("weird")), PathBuf::from("C:\\"));
    }
}
