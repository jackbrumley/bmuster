//! Windows notification area and read-only, ACL-checked status.
use super::status;
use super::windows_sessions::{
    icon_call, replaced, FileId, IconCall, IconEvent, ICON_RETRY, MUTEX_NAME, RUN_KEY, RUN_VALUE,
};
use anyhow::{bail, Context as _, Result};
use std::cell::Cell;
use std::fs::{File, OpenOptions};
use std::os::windows::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::os::windows::io::AsRawHandle as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::OnceLock;
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_ALREADY_EXISTS, HANDLE, HLOCAL, HWND, LPARAM,
    LRESULT, POINT, WPARAM,
};
use windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, GetSecurityInfo, SE_FILE_OBJECT,
};
use windows::Win32::Security::{
    GetAce, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, DACL_SECURITY_INFORMATION,
    OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
};
use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
use windows::Win32::Storage::FileSystem::{
    MoveFileExW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_EXECUTE,
    FILE_GENERIC_READ, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_SYSTEM_AWARE,
};
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const CALLBACK: u32 = WM_APP + 1;
const OPEN: usize = 1;
const COPY: usize = 2;
/// The once-a-second timer that keeps the icon current.
const TICK_TIMER: usize = 1;
/// The timer that tries to add the icon again while it is not shown.
const RETRY_TIMER: usize = 2;

fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt as _;
    value.encode_wide().chain(Some(0)).collect()
}

/// `sid` as a string (`S-1-5-18`).
///
/// # Safety
/// `sid` must point to a valid SID.
pub(super) unsafe fn sid_text(sid: PSID) -> Result<String> {
    let mut text = PWSTR::null();
    // SAFETY: the caller gives a valid SID; `text` is a valid out-pointer.
    unsafe {
        ConvertSidToStringSidW(sid, &mut text)?;
    }
    // SAFETY: the call succeeded, so `text` is a NUL-terminated string.
    let value = unsafe { text.to_string() };
    // SAFETY: ConvertSidToStringSidW allocated `text` with LocalAlloc; it is
    // freed once and not used after.
    unsafe {
        LocalFree(Some(HLOCAL(text.0.cast())));
    }
    Ok(value?)
}

fn verify_acl(file: &File) -> Result<()> {
    let mut owner = PSID::default();
    let mut acl: *mut ACL = std::ptr::null_mut();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    // SAFETY: `file` is open; the out-pointers are valid, and `owner` and `acl`
    // point into `descriptor`, which is freed only at the end.
    unsafe {
        GetSecurityInfo(
            HANDLE(file.as_raw_handle()),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            Some(&mut acl),
            None,
            Some(&mut descriptor),
        )
        .ok()?;
    }
    let checked = (|| -> Result<()> {
        // SAFETY: `owner` points into `descriptor`, still allocated; a missing
        // owner is null, which the conversion refuses.
        let owner = unsafe { sid_text(owner)? };
        if !matches!(owner.as_str(), "S-1-5-18" | "S-1-5-32-544") || acl.is_null() {
            bail!("Untrusted status owner or missing DACL");
        }
        // SAFETY: not null (checked above), so a valid ACL in `descriptor`.
        let count = unsafe { (*acl).AceCount };
        for index in 0..count {
            let mut ace = std::ptr::null_mut();
            // SAFETY: `acl` is a valid ACL and `index` is below its count.
            unsafe {
                GetAce(acl, u32::from(index), &mut ace)?;
            }
            // SAFETY: GetAce succeeded, so `ace` points to an ACE in
            // `descriptor`; every kind starts with this header.
            let header = unsafe { &*ace.cast::<ACE_HEADER>() };
            if header.AceType == 1 {
                continue;
            }
            if header.AceType != 0 {
                bail!("Unsupported status ACL entry");
            }
            let allowed = ace.cast::<ACCESS_ALLOWED_ACE>();
            // SAFETY: type 0 is an access-allowed ACE. The SID runs on past
            // `SidStart`, so its address comes from the ACE's own pointer,
            // not from a reference to that one field.
            let (mask, sid) = unsafe {
                (
                    (*allowed).Mask,
                    PSID(std::ptr::addr_of_mut!((*allowed).SidStart).cast()),
                )
            };
            // SAFETY: an access-allowed ACE holds a valid SID from `SidStart`
            // on.
            let name = unsafe { sid_text(sid)? };
            if !matches!(name.as_str(), "S-1-5-18" | "S-1-5-32-544")
                && mask & !(FILE_GENERIC_READ.0 | FILE_GENERIC_EXECUTE.0) != 0
            {
                bail!("A non-administrator can alter tray status");
            }
        }
        Ok(())
    })();
    // SAFETY: GetSecurityInfo allocated `descriptor` with LocalAlloc; nothing
    // uses it, or what points into it, after this.
    unsafe {
        LocalFree(Some(HLOCAL(descriptor.0)));
    }
    checked
}

/// Opens `file` in the status folder, refusing anything an ordinary user
/// could have written.
pub fn open_public(dir: &Path, file: &str) -> Result<File> {
    let directory = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(dir)?;
    if directory.metadata()?.file_attributes() & 0x400 != 0 {
        bail!("Status directory is a reparse point");
    }
    verify_acl(&directory)?;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(dir.join(file))?;
    if !file.metadata()?.is_file() || file.metadata()?.file_attributes() & 0x400 != 0 {
        bail!("Status file is not a regular file");
    }
    verify_acl(&file)?;
    Ok(file)
}

/// The status folder must give ordinary users read access only.
pub fn check_publish_directory(dir: &Path) -> Result<()> {
    let directory = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(dir)?;
    verify_acl(&directory)
}

/// Writes `file` in `dir` whole: a new file, then a move over the old.
pub fn write_public(dir: &Path, file: &str, bytes: &[u8]) -> Result<()> {
    let stem = file.strip_suffix(".json").unwrap_or(file);
    let next = dir.join(format!("{stem}-{}.new", std::process::id()));
    std::fs::write(&next, bytes)?;
    let source = wide(next.as_os_str());
    let destination = wide(dir.join(file).as_os_str());
    // SAFETY: both paths are NUL-terminated and outlive the call.
    unsafe {
        MoveFileExW(
            PCWSTR(source.as_ptr()),
            PCWSTR(destination.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )?;
    }
    Ok(())
}

/// The tray's two icons, made once at start on the tray's thread.
#[derive(Clone, Copy)]
struct Icons {
    plain: HICON,
    connected: HICON,
}

thread_local! {
    static ICONS: Cell<Icons> = const {
        Cell::new(Icons {
            plain: HICON(std::ptr::null_mut()),
            connected: HICON(std::ptr::null_mut()),
        })
    };
    /// Whether the notification area shows the icon now.
    static SHOWN: Cell<bool> = const { Cell::new(false) };
    /// What clicking the last files balloon opens: the folder and the first file in it.
    static BALLOON: std::cell::RefCell<Option<(PathBuf, Option<PathBuf>)>> =
        const { std::cell::RefCell::new(None) };
}

/// The program this helper started from, and which file it was then.
static PROGRAM: OnceLock<(PathBuf, Option<FileId>)> = OnceLock::new();
/// Timer ticks (one a second); the program is checked every fifth.
static TICKS: AtomicU32 = AtomicU32::new(0);

/// The BMuster mark at the notification area's size (SPEC-BRAND-ICON),
/// plain and with the red dot.
fn load_icons() -> Result<Icons> {
    // SAFETY: no pointers; any index is allowed.
    let edge = unsafe { GetSystemMetrics(SM_CXSMICON) }.max(16);
    let make = |connected: bool| -> Result<HICON> {
        let bits =
            super::icon::tray_icon(edge.unsigned_abs(), connected).map_err(anyhow::Error::msg)?;
        // SAFETY: `bits` is a whole icon image that outlives the call, which
        // copies it.
        let icon = unsafe {
            CreateIconFromResourceEx(&bits, true, 0x0003_0000, edge, edge, LR_DEFAULTCOLOR)
        }
        .context("Could not make the tray icon")?;
        Ok(icon)
    };
    Ok(Icons {
        plain: make(false)?,
        connected: make(true)?,
    })
}

/// The file at `path` as NTFS knows it, when it can be opened.
fn file_id(path: &Path) -> Option<FileId> {
    // Attributes only, sharing everything: never in the way of an update.
    let file = OpenOptions::new().access_mode(0).open(path).ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: `file` is open and `info` is a valid out-pointer.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.ok()?;
    Some(FileId {
        volume: info.dwVolumeSerialNumber,
        index: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    })
}

/// Every fifth tick: whether another file now stands where this helper's
/// program was (the agent's install or rescue-copy refresh puts the new
/// version there and moves the running one aside).
fn program_replaced() -> bool {
    if TICKS.fetch_add(1, Ordering::Relaxed) % 5 != 4 {
        return false;
    }
    PROGRAM
        .get()
        .is_some_and(|(path, started)| replaced(*started, file_id(path)))
}

/// Holds the session's single-instance mutex until dropped.
pub struct Instance(HANDLE);

impl Drop for Instance {
    fn drop(&mut self) {
        // SAFETY: CreateMutexW made the handle, and only this drop closes it.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Takes `Local\BMusterTray`, one per session; `None` when another helper
/// already holds it (someone ran `tray` by hand beside the starter's).
pub fn single_instance() -> Result<Option<Instance>> {
    let name = wide(std::ffi::OsStr::new(MUTEX_NAME));
    // SAFETY: `name` is NUL-terminated and outlives the call.
    let handle = unsafe { CreateMutexW(None, false, PCWSTR(name.as_ptr())) }
        .context("Could not create the tray's single-instance mutex")?;
    // SAFETY: no arguments; reads this thread's last error.
    let already = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let instance = Instance(handle);
    Ok((!already).then_some(instance))
}

fn icon_data(window: HWND) -> NOTIFYICONDATAW {
    let mut data = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: window,
        uID: 1,
        uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
        uCallbackMessage: CALLBACK,
        ..Default::default()
    };
    // Someone connected to the screen: the mark with the red dot and their
    // names (SPEC-DESKTOP 8.2); the notice bar has the Disconnect button.
    let names = status::read_viewers();
    let icons = ICONS.get();
    data.hIcon = if names.is_empty() {
        icons.plain
    } else {
        icons.connected
    };
    let state = match status::read() {
        Ok(s) => s.state.label(),
        Err(_) => "Agent not running",
    };
    let label = super::connected::title(state, &names);
    for (to, from) in data.szTip.iter_mut().take(127).zip(label.encode_utf16()) {
        *to = from;
    }
    data
}

/// Shows, refreshes or retries the icon for `event` (SPEC-TRAY-SESSIONS
/// TS15): at sign-in the taskbar may not be ready, so a failed add keeps
/// the window and tries again every [`ICON_RETRY`] and on `TaskbarCreated`.
fn icon(window: HWND, event: IconEvent) {
    match icon_call(SHOWN.get(), event) {
        IconCall::Nothing => {}
        // SAFETY: the structure states its own size and outlives the call.
        IconCall::Modify => unsafe {
            let _ = Shell_NotifyIconW(NIM_MODIFY, &icon_data(window));
        },
        IconCall::Add => {
            let data = icon_data(window);
            // An add fails when the icon is already there (Windows also
            // sends TaskbarCreated on a DPI change); a modify that works
            // shows it is.
            // SAFETY: as above.
            let shown = unsafe {
                Shell_NotifyIconW(NIM_ADD, &data).as_bool()
                    || Shell_NotifyIconW(NIM_MODIFY, &data).as_bool()
            };
            let was_shown = SHOWN.replace(shown);
            if shown {
                // SAFETY: a timer of this thread's own window; failing (no
                // timer) is fine.
                unsafe {
                    let _ = KillTimer(Some(window), RETRY_TIMER);
                }
                if event == IconEvent::Retry {
                    log::info!("The taskbar is ready; the tray icon shows now.");
                }
            } else {
                if was_shown || event != IconEvent::Retry {
                    log::info!(
                        "The taskbar is not ready; the tray icon tries again every {} s.",
                        ICON_RETRY.as_secs()
                    );
                }
                let every = u32::try_from(ICON_RETRY.as_millis()).unwrap_or(u32::MAX);
                // SAFETY: this thread's own window, and no callback.
                if unsafe { SetTimer(Some(window), RETRY_TIMER, every, None) } == 0 {
                    log::warn!("Could not start the tray icon's retry timer.");
                }
            }
        }
    }
}

/// `NIN_BALLOONUSERCLICK`: the person clicked the balloon.
const BALLOON_CLICK: u32 = WM_USER + 5;

/// Files sent through a desktop session arrived (SPEC-SESSION-FILES 4.7):
/// a notification-area balloon, which Windows 10 and 11 show as a normal
/// notification.
fn files_balloons(window: HWND) {
    for (summary, folder, files) in super::files_notice::arrived() {
        let mut data = NOTIFYICONDATAW {
            cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: window,
            uID: 1,
            uFlags: NIF_INFO,
            dwInfoFlags: NIIF_INFO,
            ..Default::default()
        };
        for (to, from) in data.szInfo.iter_mut().take(255).zip(summary.encode_utf16()) {
            *to = from;
        }
        for (to, from) in data
            .szInfoTitle
            .iter_mut()
            .take(63)
            .zip("BMuster".encode_utf16())
        {
            *to = from;
        }
        // SAFETY: a filled-in structure for our own icon.
        let shown = unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) }.as_bool();
        if shown {
            BALLOON.replace(Some((folder, files.into_iter().next())));
        }
    }
}

/// Opens Explorer on the folder of the last balloon, the first file selected.
fn open_balloon() {
    let Some((folder, first)) = BALLOON.take() else {
        return;
    };
    use std::os::windows::process::CommandExt as _;
    let mut explorer = std::process::Command::new("explorer.exe");
    match first {
        // Windows paths cannot hold a quote, so quoting is enough here.
        Some(file) => explorer.raw_arg(format!("/select,\"{}\"", file.display())),
        None => explorer.arg(&folder),
    };
    if let Err(error) = explorer.spawn() {
        log::warn!("Could not open the BMuster folder: {error}");
    }
}

unsafe extern "system" fn procedure(window: HWND, message: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match message {
        // SAFETY: the name is a constant NUL-terminated string.
        _ if message == unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) } => {
            icon(window, IconEvent::TaskbarCreated);
            LRESULT(0)
        }
        WM_TIMER if wp.0 == RETRY_TIMER => {
            icon(window, IconEvent::Retry);
            LRESULT(0)
        }
        WM_TIMER => {
            if program_replaced() {
                // Another program is in place: this helper bows out and the
                // agent's tray starter runs the current one within seconds
                // (SPEC-TRAY-SESSIONS, Windows).
                log::info!("A new agent version is in place; the tray helper restarts on it.");
                // SAFETY: this thread's own window; nothing uses it after.
                unsafe {
                    let _ = DestroyWindow(window);
                }
                return LRESULT(0);
            }
            icon(window, IconEvent::Tick);
            if SHOWN.get() {
                files_balloons(window);
            }
            LRESULT(0)
        }
        CALLBACK => {
            let event = lp.0 as u32;
            if event == BALLOON_CLICK {
                open_balloon();
            } else if event == WM_LBUTTONUP {
                if let Err(error) = super::open_management() {
                    log::warn!("Open management: {error:#}");
                }
            } else if event == WM_RBUTTONUP {
                // SAFETY: called on the window's thread with its own window.
                let result = unsafe { menu(window) };
                if let Err(error) = result {
                    log::warn!("Tray menu: {error:#}");
                }
            }
            LRESULT(0)
        }
        WM_DESTROY => {
            // SAFETY: the window is still valid during WM_DESTROY; the icon data
            // outlives its call.
            unsafe {
                if SHOWN.replace(false) {
                    let _ = Shell_NotifyIconW(NIM_DELETE, &icon_data(window));
                }
                PostQuitMessage(0);
            }
            LRESULT(0)
        }
        // SAFETY: the arguments Windows gave this procedure, unchanged.
        _ => unsafe { DefWindowProcW(window, message, wp, lp) },
    }
}

unsafe fn menu(window: HWND) -> Result<()> {
    // SAFETY: no arguments; the menu is destroyed below.
    let menu = unsafe { CreatePopupMenu()? };
    let snapshot = status::read();
    let label = snapshot
        .as_ref()
        .map(|s| s.state.label())
        .unwrap_or("Agent not running");
    let label = wide(std::ffi::OsStr::new(label));
    let names = status::read_viewers();
    let viewers = if names.is_empty() {
        Vec::new()
    } else {
        wide(std::ffi::OsStr::new(&bmuster_desktop::notice::bar_text(
            &names,
        )))
    };
    let flags = if snapshot.is_ok() {
        MF_STRING
    } else {
        MF_STRING | MF_GRAYED
    };
    let result = (|| -> Result<()> {
        // SAFETY: our own menu and window; the texts are NUL-terminated and
        // outlive the calls, and AppendMenuW copies them.
        unsafe {
            AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, PCWSTR(label.as_ptr()))?;
            if !viewers.is_empty() {
                AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, PCWSTR(viewers.as_ptr()))?;
            }
            AppendMenuW(menu, flags, OPEN, w!("Open local management"))?;
            AppendMenuW(menu, flags, COPY, w!("Copy local URL"))?;
            let mut point = POINT::default();
            GetCursorPos(&mut point)?;
            let _ = SetForegroundWindow(window);
            let choice = TrackPopupMenu(
                menu,
                TPM_RETURNCMD | TPM_NONOTIFY,
                point.x,
                point.y,
                None,
                window,
                None,
            )
            .0 as usize;
            if choice == OPEN {
                super::open_management()?;
            } else if choice == COPY {
                super::copy_url(&mut None)?;
            }
        }
        Ok(())
    })();
    // SAFETY: our own menu, destroyed once and not used after.
    unsafe {
        DestroyMenu(menu)?;
    }
    result
}

pub fn run() -> Result<()> {
    // The agent is a console program. The starter gives the tray no console
    // window; one started any other way lets its console go at once, so
    // only the icon remains. From a terminal it just stops printing there.
    // SAFETY: no arguments; failing (no console) is fine.
    unsafe {
        windows_sys::Win32::System::Console::FreeConsole();
    }
    // Real pixels, so the icon is made at the notification area's own size.
    // SAFETY: a process-wide setting with a constant argument, made before any
    // window.
    if let Err(error) = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_SYSTEM_AWARE) }
    {
        log::debug!("Tray DPI awareness: {error}");
    }
    let program = std::env::current_exe().context("could not find this program's path")?;
    let started = file_id(&program);
    let _ = PROGRAM.set((program, started));
    let icons = load_icons()?;
    ICONS.set(icons);
    let result = message_loop();
    // SAFETY: the icons were made by `load_icons`; the message loop, their only
    // user, has ended.
    unsafe {
        let _ = DestroyIcon(icons.plain);
        let _ = DestroyIcon(icons.connected);
    }
    result
}

fn message_loop() -> Result<()> {
    // SAFETY: plain Win32 calls on this thread; the class and its name are
    // constants, `procedure` has the signature Windows expects, and every
    // structure outlives its call.
    unsafe {
        let instance = windows::Win32::System::LibraryLoader::GetModuleHandleW(None)?;
        let class = w!("BMusterAgentTray");
        let info = WNDCLASSW {
            lpfnWndProc: Some(procedure),
            hInstance: instance.into(),
            lpszClassName: class,
            ..Default::default()
        };
        if RegisterClassW(&info) == 0 {
            bail!("Could not register the tray window");
        }
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class,
            w!("BMuster"),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance.into()),
            None,
        )?;
        // Every second, so a new viewer shows in the icon at once.
        if SetTimer(Some(window), TICK_TIMER, 1000, None) == 0 {
            let _ = DestroyWindow(window);
            bail!("Could not start the tray timer");
        }
        icon(window, IconEvent::Start);
        let mut message = MSG::default();
        loop {
            let result = GetMessageW(&mut message, None, 0, 0).0;
            if result == -1 {
                bail!("Tray message loop failed");
            }
            if result == 0 {
                break;
            }
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    Ok(())
}

pub fn install(binary: &Path) -> Result<()> {
    let dir = status::directory()?;
    // Users may read the status; only SYSTEM and Administrators may change it.
    bmuster_service::windows::create_restricted_dir(
        &dir,
        &[bmuster_service::windows::Grant {
            sid: "S-1-5-32-545",
            rights: bmuster_service::windows::Rights::ReadExecute,
        }],
    )
    .context("Could not protect the public status folder")?;
    if !std::process::Command::new("icacls")
        .args([dir.as_os_str(), "/setowner".as_ref(), "*S-1-5-18".as_ref()])
        .status()?
        .success()
    {
        bail!("Could not protect the public status folder");
    }
    // The service's starter is the one way the tray starts.
    remove_sign_in_entry()?;
    // The shortcut opens management directly, even without a tray host. A
    // fresh install has no local page setting yet, so the default port; the
    // worker rewrites it at every start if the port differs.
    refresh_start_menu_shortcut(binary, crate::local_page::DEFAULT_PORT)
}

fn start_menu_folder() -> Result<PathBuf> {
    Ok(bmuster_service::windows::known_folder("ProgramData")?
        .join(r"Microsoft\Windows\Start Menu\Programs"))
}

/// Writes the Start menu shortcut to the local page on `port`, with the
/// icon of the rescue copy `binary`, when it is missing or differs, and
/// removes the console-program shortcut 0.4.21 and earlier wrote
/// (SPEC-TRAY-SESSIONS, Windows version 3).
pub fn refresh_start_menu_shortcut(binary: &Path, port: u16) -> Result<()> {
    let text = super::windows_sessions::shortcut_text(
        &status::management_url(port),
        &binary.to_string_lossy(),
    );
    if super::windows_sessions::refresh_shortcut(&start_menu_folder()?, &text)
        .context("Could not write BMuster's Start menu shortcut")?
    {
        log::info!("Wrote the Start menu shortcut to the local page on port {port}.");
    }
    Ok(())
}

/// Removes the sign-in `Run` entry 0.4.19 and earlier wrote, when it is
/// there: it started the rescue copy, with a console window, beside the
/// service's starter (SPEC-TRAY-SESSIONS, Windows version 2).
pub fn remove_sign_in_entry() -> Result<()> {
    let key = windows_registry::LOCAL_MACHINE
        .options()
        .read()
        .write()
        .open(RUN_KEY)
        .with_context(|| format!(r"could not open HKLM\{RUN_KEY}"))?;
    if key.get_type(RUN_VALUE).is_err() {
        return Ok(());
    }
    key.remove_value(RUN_VALUE)
        .with_context(|| format!("could not remove the {RUN_VALUE} sign-in entry"))?;
    log::info!("Removed the old {RUN_VALUE} sign-in entry; the agent starts the tray itself.");
    Ok(())
}

pub fn uninstall() -> Result<()> {
    remove_sign_in_entry()?;
    super::windows_sessions::remove_shortcuts(&start_menu_folder()?)
        .context("Could not remove the BMuster shortcut")?;
    Ok(())
}
