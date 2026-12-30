//! The pseudo console functions, looked up when a terminal opens
//! (SPEC-OLDER-WINDOWS). Windows has them from build 17763 (Windows 10 1809,
//! Server 2019). Naming them as ordinary imports would stop the whole agent
//! from starting on an older Windows, where everything else works.

use anyhow::{bail, Result};
use windows_sys::core::{HRESULT, PCSTR};
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Console::{COORD, HPCON};
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};

/// Shown in the Terminal tab on a Windows without pseudo consoles.
pub const TOO_OLD: &str =
    "Terminal needs Windows 10 version 1809 or Windows Server 2019, or later.";

type Create = unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut HPCON) -> HRESULT;
type Resize = unsafe extern "system" fn(HPCON, COORD) -> HRESULT;
type Close = unsafe extern "system" fn(HPCON);
type Found = unsafe extern "system" fn() -> isize;

#[derive(Clone, Copy)]
pub struct ConPty {
    pub create: Create,
    pub resize: Resize,
    pub close: Close,
}

impl ConPty {
    pub fn load() -> Result<Self> {
        Self::from_module(c"kernel32.dll".as_ptr().cast())
    }

    /// `module` is a NUL-terminated name of a library that is already loaded.
    fn from_module(module: PCSTR) -> Result<Self> {
        // SAFETY: the names are NUL-terminated; kernel32 is never unloaded.
        let (create, resize, close) = unsafe {
            let library = GetModuleHandleA(module);
            if library.is_null() {
                bail!("{TOO_OLD}");
            }
            (
                GetProcAddress(library, c"CreatePseudoConsole".as_ptr().cast()),
                GetProcAddress(library, c"ResizePseudoConsole".as_ptr().cast()),
                GetProcAddress(library, c"ClosePseudoConsole".as_ptr().cast()),
            )
        };
        let (Some(create), Some(resize), Some(close)) = (create, resize, close) else {
            bail!("{TOO_OLD}");
        };
        // SAFETY: the types are the documented signatures of these functions.
        unsafe {
            Ok(Self {
                create: std::mem::transmute::<Found, Create>(create),
                resize: std::mem::transmute::<Found, Resize>(resize),
                close: std::mem::transmute::<Found, Close>(close),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windows_without_pseudo_consoles_is_told_so() {
        // ntdll is always loaded and has none of the three, like kernel32
        // on Windows Server 2016 (SPEC-OLDER-WINDOWS OW3).
        let error = ConPty::from_module(c"ntdll.dll".as_ptr().cast())
            .err()
            .map(|e| e.to_string());
        assert_eq!(error.as_deref(), Some(TOO_OLD));
    }

    #[test]
    fn this_windows_has_them() {
        assert!(ConPty::load().is_ok());
    }
}
