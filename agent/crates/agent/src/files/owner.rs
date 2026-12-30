//! Whose file an open file is.
//!
//! The agent runs as root or SYSTEM and works in folders where ordinary
//! users can put files too. Before it goes on with a file it left there
//! itself (an upload's part file), it asks who owns the one it opened: the
//! owner of a file can change it, whatever the agent writes into it.

use std::fs::File;
use std::io;

/// Whether only this program or the machine's administrators can have made
/// `file`: it is owned by this process's own account, root, SYSTEM or
/// Administrators, and has this one name (a second name would be a hard
/// link to a file somewhere else).
pub fn is_ours(file: &File) -> io::Result<bool> {
    platform::is_ours(file)
}

/// Which file on which drive: the same for every handle to one file.
pub type Identity = (u64, u64);

pub fn identity(file: &File) -> io::Result<Identity> {
    platform::identity(file)
}

#[cfg(unix)]
mod platform {
    use super::{io, File, Identity};
    use std::os::unix::fs::MetadataExt as _;

    pub fn is_ours(file: &File) -> io::Result<bool> {
        let metadata = file.metadata()?;
        // SAFETY: geteuid has no arguments and cannot fail.
        let me = unsafe { libc::geteuid() };
        Ok(metadata.nlink() == 1 && (metadata.uid() == me || metadata.uid() == 0))
    }

    pub fn identity(file: &File) -> io::Result<Identity> {
        file.metadata()
            .map(|metadata| (metadata.dev(), metadata.ino()))
    }
}

#[cfg(windows)]
mod platform {
    use super::{io, File, Identity};
    use std::os::windows::io::AsRawHandle as _;
    use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
    use windows::Win32::Security::{
        EqualSid, GetTokenInformation, IsWellKnownSid, TokenUser, WinBuiltinAdministratorsSid,
        WinLocalSystemSid, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, TOKEN_QUERY,
        TOKEN_USER,
    };
    use windows::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    pub fn is_ours(file: &File) -> io::Result<bool> {
        Ok(information(file)?.nNumberOfLinks == 1
            && check_owner(HANDLE(file.as_raw_handle()), is_trusted)?)
    }

    pub fn identity(file: &File) -> io::Result<Identity> {
        let information = information(file)?;
        let index =
            u64::from(information.nFileIndexHigh) << 32 | u64::from(information.nFileIndexLow);
        Ok((u64::from(information.dwVolumeSerialNumber), index))
    }

    fn information(file: &File) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
        let mut information = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: an open file handle and an out-parameter.
        unsafe {
            GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut information)?;
        }
        Ok(information)
    }

    /// Asks `check` about the owner in `handle`'s security descriptor. The
    /// handle needs `READ_CONTROL`, which read and write access include.
    pub fn check_owner(
        handle: HANDLE,
        check: impl FnOnce(PSID) -> io::Result<bool>,
    ) -> io::Result<bool> {
        let mut owner = PSID::default();
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        // SAFETY: out-parameters; the descriptor is freed once below, and
        // `owner` points into it.
        unsafe {
            GetSecurityInfo(
                handle,
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                Some(&mut owner),
                None,
                None,
                None,
                Some(&mut descriptor),
            )
            .ok()?;
            let answer = if owner.is_invalid() {
                Ok(false)
            } else {
                check(owner)
            };
            let _ = LocalFree(Some(HLOCAL(descriptor.0)));
            answer
        }
    }

    /// SYSTEM, Administrators or this process's own account.
    pub fn is_trusted(sid: PSID) -> io::Result<bool> {
        // SAFETY: `check_owner` passes a valid SID.
        let administrators = unsafe {
            IsWellKnownSid(sid, WinLocalSystemSid).as_bool()
                || IsWellKnownSid(sid, WinBuiltinAdministratorsSid).as_bool()
        };
        Ok(administrators || is_me(sid)?)
    }

    /// This process's token user.
    pub fn is_me(sid: PSID) -> io::Result<bool> {
        struct Token(HANDLE);
        impl Drop for Token {
            fn drop(&mut self) {
                // SAFETY: our handle, closed once.
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
        let mut token = Token(HANDLE::default());
        // SAFETY: our own process token, closed by `Token`. The first
        // GetTokenInformation reports the size; the second writes a
        // TOKEN_USER into an aligned buffer of that size, which outlives
        // the SID pointing into it.
        unsafe {
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token.0)?;
            let mut length = 0u32;
            let _ = GetTokenInformation(token.0, TokenUser, None, 0, &mut length);
            let mut buffer = vec![0u64; (length as usize).div_ceil(8)];
            GetTokenInformation(
                token.0,
                TokenUser,
                Some(buffer.as_mut_ptr().cast()),
                length,
                &mut length,
            )?;
            let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
            Ok(EqualSid(user.User.Sid, sid).is_ok())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows::Win32::Security::{
            CreateWellKnownSid, WinAuthenticatedUserSid, WinBuiltinUsersSid, WinWorldSid,
            WELL_KNOWN_SID_TYPE,
        };

        fn trusted(kind: WELL_KNOWN_SID_TYPE) -> bool {
            let mut buffer = [0u64; 16];
            let mut size = std::mem::size_of_val(&buffer) as u32;
            let sid = PSID(buffer.as_mut_ptr().cast());
            // SAFETY: the buffer is larger than any SID (68 bytes).
            unsafe { CreateWellKnownSid(kind, None, Some(sid), &mut size) }.unwrap();
            is_trusted(sid).unwrap()
        }

        #[test]
        fn as33_only_system_administrators_and_this_account_are_trusted() {
            assert!(trusted(WinLocalSystemSid));
            assert!(trusted(WinBuiltinAdministratorsSid));
            for other in [WinWorldSid, WinBuiltinUsersSid, WinAuthenticatedUserSid] {
                assert!(!trusted(other), "{other:?}");
            }
        }
    }
}

#[cfg(windows)]
pub use platform::{check_owner, is_me};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn as33_a_file_with_a_second_name_is_not_ours() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mine");
        let file = File::create(&path).unwrap();
        assert!(is_ours(&file).unwrap());
        std::fs::hard_link(&path, dir.path().join("again")).unwrap();
        assert!(!is_ours(&file).unwrap());
    }
}
