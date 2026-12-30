//! Can this computer run a release? Asked before an install or an update
//! changes anything (SPEC-SERVER-INSTALL I21, I22): the release's own Node
//! runs `app/bundle-check.js`, which loads the two native modules. A
//! failure gives the system's own words and, where it is known, the fix.

use crate::launcher::node_command;
use anyhow::{bail, Context as _, Result};
use std::path::Path;
use std::process::Stdio;

/// The app entry that loads the native modules (scripts/release/app-entries.ts).
const ENTRY: &str = "bundle-check.js";

pub fn check(release: &Path) -> Result<()> {
    let app = release.join("app");
    let output = node_command(release)
        .arg(app.join(ENTRY))
        .current_dir(&app)
        .stdin(Stdio::null())
        .output()
        .context("this computer cannot start the Node that BMuster brings")?;
    if output.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&output.stderr);
    let said = said.trim();
    let advice = advice(said).map_or(String::new(), |text| format!("\n{text}"));
    bail!(
        "BMuster cannot run on this computer ({}):\n{said}{advice}",
        output.status
    )
}

/// What to do about a failure the dynamic loader explains.
fn advice(said: &str) -> Option<String> {
    if said.contains("version `GLIBC_") {
        return Some(
            "This Linux is older than the BMuster server supports. It needs glibc 2.33 or later: \
             Debian 12, Ubuntu 22.04, Raspberry Pi OS bookworm, or newer."
                .into(),
        );
    }
    let library = said
        .split_once("error while loading shared libraries: ")
        .and_then(|(_, rest)| rest.split_once(':'))
        .map(|(name, _)| name)?;
    let (debian, fedora, suse) = match library {
        "libatomic.so.1" => ("libatomic1", "libatomic", "libatomic1"),
        "libstdc++.so.6" => ("libstdc++6", "libstdc++", "libstdc++6"),
        "libgcc_s.so.1" => ("libgcc-s1", "libgcc", "libgcc_s1"),
        _ => {
            return Some(format!(
                "Install the package that provides {library}, then try again."
            ))
        }
    };
    Some(format!(
        "Install the missing library, then try again:\n  \
         Debian, Ubuntu, Raspberry Pi OS:  sudo apt-get install {debian}\n  \
         Fedora, Rocky Linux, RHEL:        sudo dnf install {fedora}\n  \
         openSUSE:                         sudo zypper install {suse}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_library_comes_with_its_install_commands() {
        let said = "/opt/x/node: error while loading shared libraries: libatomic.so.1: cannot \
                    open shared object file: No such file or directory";
        let text = advice(said).unwrap();
        for command in [
            "apt-get install libatomic1",
            "dnf install libatomic\n",
            "zypper install libatomic1",
        ] {
            assert!(text.contains(command), "{text}");
        }
        let other = advice(&said.replace("libatomic.so.1", "libother.so.2")).unwrap();
        assert!(other.contains("provides libother.so.2"), "{other}");
    }

    #[test]
    fn an_old_linux_is_told_what_is_supported() {
        let said = "Error: /lib/libc.so.6: version `GLIBC_2.33' not found (required by x.node)";
        assert!(advice(said).unwrap().contains("Debian 12"));
        assert_eq!(advice("SyntaxError: unexpected token"), None);
    }

    /// The whole check, with a script standing in for Node.
    #[cfg(unix)]
    #[test]
    fn the_programs_own_words_are_passed_on() {
        use std::os::unix::fs::PermissionsExt as _;
        let root = crate::layout::tests::scratch("preflight");
        let release = crate::layout::tests::fake_bundle(&root);
        let node = crate::layout::node_in(&release);
        let script = |text: &str| {
            std::fs::write(&node, text).unwrap();
            std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        script("#!/bin/sh\ncase \"$1\" in */app/bundle-check.js) exit 0 ;; esac\nexit 9\n");
        check(&release).unwrap();
        script("#!/bin/sh\necho 'something is wrong' >&2\nexit 127\n");
        let error = check(&release).unwrap_err().to_string();
        assert!(error.contains("something is wrong"), "{error}");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
