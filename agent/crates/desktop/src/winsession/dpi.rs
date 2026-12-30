//! DPI awareness, so sizes and positions are real pixels.
//!
//! Windows has `SetProcessDpiAwarenessContext` from Windows 10 1703. Windows
//! Server 2016 is older, and a program that names a missing function as an
//! ordinary import does not start at all (SPEC-OLDER-WINDOWS), so it is
//! looked up, with `SetProcessDpiAwareness` (Windows 8.1) in its place.

use ::windows::core::{s, w, HRESULT};
use ::windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use ::windows::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    DPI_AWARENESS_CONTEXT_SYSTEM_AWARE,
};

type SetContext = unsafe extern "system" fn(DPI_AWARENESS_CONTEXT) -> i32;
type SetAwareness = unsafe extern "system" fn(i32) -> HRESULT;
type Found = unsafe extern "system" fn() -> isize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Awareness {
    /// One scale for the whole session (the tray icon).
    System,
    /// Each screen's own scale (the desktop helper).
    PerMonitor,
}

impl Awareness {
    fn context(self) -> DPI_AWARENESS_CONTEXT {
        match self {
            Self::System => DPI_AWARENESS_CONTEXT_SYSTEM_AWARE,
            Self::PerMonitor => DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        }
    }

    /// `PROCESS_DPI_AWARENESS`: 1 is system aware, 2 per monitor.
    fn older(self) -> i32 {
        match self {
            Self::System => 1,
            Self::PerMonitor => 2,
        }
    }
}

/// A process-wide setting: call it before any window or capture.
pub fn set_process_awareness(awareness: Awareness) -> Result<(), String> {
    // SAFETY: system libraries, which stay loaded; the types are the
    // functions' documented signatures; constant arguments.
    unsafe {
        let user32 = LoadLibraryW(w!("user32.dll")).map_err(|e| e.to_string())?;
        if let Some(address) = GetProcAddress(user32, s!("SetProcessDpiAwarenessContext")) {
            let set = std::mem::transmute::<Found, SetContext>(address);
            if set(awareness.context()) == 0 {
                return Err(::windows::core::Error::from_thread().to_string());
            }
            return Ok(());
        }
        let shcore = LoadLibraryW(w!("shcore.dll")).map_err(|e| e.to_string())?;
        let address = GetProcAddress(shcore, s!("SetProcessDpiAwareness"))
            .ok_or("this Windows cannot set DPI awareness")?;
        let set = std::mem::transmute::<Found, SetAwareness>(address);
        set(awareness.older()).ok().map_err(|e| e.to_string())
    }
}
