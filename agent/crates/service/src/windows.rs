//! The Windows service manager: creating, stopping, deleting and reporting
//! on one service, the folder rules for its data, and the status values a
//! running service reports.

use ::windows::core::{BOOL, PCWSTR, PWSTR};
use ::windows::Win32::Foundation::{LocalFree, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, HLOCAL};
use ::windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
    GetNamedSecurityInfoW, ProgressInvokeNever, TreeResetNamedSecurityInfoW, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use ::windows::Win32::Security::{
    GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, ACL, DACL_SECURITY_INFORMATION,
    OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    SECURITY_ATTRIBUTES,
};
use ::windows::Win32::Storage::FileSystem::{CreateDirectoryW, FILE_ATTRIBUTE_REPARSE_POINT};
use anyhow::{bail, Context as _, Result};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows_service::service::{
    Service, ServiceAccess, ServiceAction, ServiceActionType, ServiceControlAccept,
    ServiceErrorControl, ServiceExitCode, ServiceFailureActions, ServiceFailureResetPeriod,
    ServiceInfo, ServiceStartType, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};

/// SID of LocalSystem (`NT AUTHORITY\SYSTEM`).
pub const SYSTEM_SID: &str = "S-1-5-18";
/// SID of `NT AUTHORITY\LocalService`.
pub const LOCAL_SERVICE_SID: &str = "S-1-5-19";
/// SID of the local Administrators group.
pub const ADMINISTRATORS_SID: &str = "S-1-5-32-544";

/// SID of the local Users group: everyone who can sign in to the computer.
pub const USERS_SID: &str = "S-1-5-32-545";

/// A Windows known folder from its environment variable; never guessed.
pub fn known_folder(variable: &str) -> Result<PathBuf> {
    match std::env::var_os(variable) {
        Some(value) if !value.is_empty() => Ok(PathBuf::from(value)),
        _ => bail!("the {variable} environment variable is not set"),
    }
}

pub fn manager(access: ServiceManagerAccess) -> Result<ServiceManager> {
    ServiceManager::local_computer(None::<&str>, access).context(
        "could not open the Windows service manager; run this from an Administrator prompt",
    )
}

/// Succeeds only for an Administrator (who may create services).
pub fn require_admin() -> Result<()> {
    manager(ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE).map(|_| ())
}

/// The account a service runs as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Account {
    /// Full control of the machine (the agent, which manages it).
    LocalSystem,
    /// Few rights and no network identity (the server, which needs neither).
    LocalService,
}

/// What `create_and_start` registers.
pub struct ServiceSpec {
    /// Key name, no spaces, so `sc.exe` commands stay simple.
    pub name: &'static str,
    pub display_name: &'static str,
    pub description: &'static str,
    pub executable: PathBuf,
    pub arguments: Vec<OsString>,
    pub account: Account,
}

/// The service manager's view of `spec`: starts with Windows, own process.
pub fn service_info(spec: &ServiceSpec) -> ServiceInfo {
    ServiceInfo {
        name: OsString::from(spec.name),
        display_name: OsString::from(spec.display_name),
        service_type: ServiceType::OWN_PROCESS,
        start_type: ServiceStartType::AutoStart,
        error_control: ServiceErrorControl::Normal,
        executable_path: spec.executable.clone(),
        launch_arguments: spec.arguments.clone(),
        dependencies: vec![],
        account_name: match spec.account {
            Account::LocalSystem => None,
            Account::LocalService => Some(OsString::from(r"NT AUTHORITY\LocalService")),
        },
        account_password: None,
    }
}

/// Restart 10 s after each failure (forgotten after a day). A clean stop,
/// even with an exit code, is not a failure.
pub fn failure_actions() -> ServiceFailureActions {
    ServiceFailureActions {
        reset_period: ServiceFailureResetPeriod::After(Duration::from_secs(86_400)),
        reboot_msg: None,
        command: None,
        actions: Some(vec![
            ServiceAction {
                action_type: ServiceActionType::Restart,
                delay: Duration::from_secs(10),
            };
            3
        ]),
    }
}

/// Registers the service with its description and restart rules, and starts it.
pub fn create_and_start(spec: &ServiceSpec) -> Result<()> {
    let manager = manager(ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE)?;
    let service = manager
        .create_service(
            &service_info(spec),
            ServiceAccess::CHANGE_CONFIG | ServiceAccess::START | ServiceAccess::QUERY_STATUS,
        )
        .context("could not create the service")?;
    service
        .set_description(spec.description)
        .context("could not describe the service")?;
    service
        .update_failure_actions(failure_actions())
        .context("could not set the service's restart rules")?;
    service
        .start::<&OsStr>(&[])
        .context("could not start the service")
}

/// What setting the rescue rules needs: changing the configuration, and
/// starting the service, because the rules include restarts.
pub const RESCUE_ACCESS: ServiceAccess = ServiceAccess::CHANGE_CONFIG.union(ServiceAccess::START);

/// After two restarts in five minutes, runs `command` (the agent's rescue
/// copy). Only crashes count: a clean stop with an exit code (a removed
/// machine) is not a failure.
pub fn set_rescue_actions(name: &str, command: &OsStr) -> Result<()> {
    let manager = manager(ServiceManagerAccess::CONNECT)?;
    // Windows refuses restart actions ("Access is denied") unless the handle
    // may also start the service (ChangeServiceConfig2, SC_ACTION_RESTART).
    let service = manager
        .open_service(name, RESCUE_ACCESS)
        .context("could not open the service")?;
    let restart = ServiceAction {
        action_type: ServiceActionType::Restart,
        delay: Duration::from_secs(10),
    };
    service
        .update_failure_actions(ServiceFailureActions {
            reset_period: ServiceFailureResetPeriod::After(Duration::from_secs(300)),
            reboot_msg: None,
            command: Some(command.to_os_string()),
            actions: Some(vec![
                restart.clone(),
                restart,
                ServiceAction {
                    action_type: ServiceActionType::RunCommand,
                    delay: Duration::from_secs(1),
                },
            ]),
        })
        .context("could not set the service's rescue rules")
}

pub fn exists(name: &str) -> bool {
    manager(ServiceManagerAccess::CONNECT)
        .and_then(|manager| {
            manager
                .open_service(name, ServiceAccess::QUERY_STATUS)
                .map_err(anyhow::Error::from)
        })
        .is_ok()
}

fn wait_for(service: &Service, state: ServiceState) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(30);
    while service.query_status()?.current_state != state {
        if Instant::now() > deadline {
            bail!("the service did not reach {state:?} within 30 s");
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Ok(())
}

fn stop_and_wait(service: &Service) -> Result<bool> {
    if service.query_status()?.current_state == ServiceState::Stopped {
        return Ok(false);
    }
    service.stop().context("could not stop the service")?;
    wait_for(service, ServiceState::Stopped)?;
    Ok(true)
}

/// Stops the service if it runs; returns whether it was running.
pub fn stop(name: &str) -> Result<bool> {
    let manager = manager(ServiceManagerAccess::CONNECT)?;
    let Ok(service) = manager.open_service(name, ServiceAccess::QUERY_STATUS | ServiceAccess::STOP)
    else {
        return Ok(false);
    };
    stop_and_wait(&service)
}

pub fn start(name: &str) -> Result<()> {
    let manager = manager(ServiceManagerAccess::CONNECT)?;
    let service = manager
        .open_service(name, ServiceAccess::QUERY_STATUS | ServiceAccess::START)
        .context("could not open the service")?;
    service
        .start::<&OsStr>(&[])
        .context("could not start the service")
}

/// Stops and deletes the service; false when there was none.
pub fn stop_and_delete(name: &str) -> Result<bool> {
    let manager = manager(ServiceManagerAccess::CONNECT)?;
    let Ok(service) = manager.open_service(
        name,
        ServiceAccess::QUERY_STATUS | ServiceAccess::STOP | ServiceAccess::DELETE,
    ) else {
        return Ok(false);
    };
    stop_and_wait(&service)?;
    service.delete().context("could not delete the service")?;
    Ok(true)
}

/// One word for `status`: running, stopped, … or "not installed".
pub fn state(name: &str) -> String {
    let Ok(manager) = manager(ServiceManagerAccess::CONNECT) else {
        return "unknown (could not open the service manager)".into();
    };
    match manager.open_service(name, ServiceAccess::QUERY_STATUS) {
        Err(_) => "not installed".into(),
        Ok(service) => match service.query_status() {
            Ok(status) => format!("{:?}", status.current_state).to_lowercase(),
            Err(e) => format!("unknown ({e})"),
        },
    }
}

/// What an extra rule on a restricted folder allows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rights {
    /// Read, write and delete, but never change the rules or the owner
    /// (icacls `M`).
    Modify,
    /// Read and list only (icacls `RX`).
    ReadExecute,
}

/// One extra allow rule on a restricted folder, for a SID such as
/// [`LOCAL_SERVICE_SID`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Grant {
    pub sid: &'static str,
    pub rights: Rights,
}

/// The owner and rules of a restricted folder in SDDL: Administrators own it
/// (an owner may always change the rules), and a protected DACL (`P`, so no
/// rule is inherited from the folder above) giving SYSTEM and Administrators
/// full control, plus `extra`, every rule inherited by files (`OI`) and
/// folders (`CI`) inside.
pub fn restricted_dir_sddl(extra: &[Grant]) -> String {
    let mut sddl = format!(
        "O:{ADMINISTRATORS_SID}D:P(A;OICI;FA;;;{SYSTEM_SID})(A;OICI;FA;;;{ADMINISTRATORS_SID})"
    );
    for grant in extra {
        let rights = match grant.rights {
            Rights::Modify => "0x1301bf",
            Rights::ReadExecute => "0x1200a9",
        };
        sddl.push_str(&format!("(A;OICI;{rights};;;{})", grant.sid));
    }
    sddl
}

/// A path or text for Windows: UTF-16 with a NUL at the end.
fn wide(text: &OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt as _;
    text.encode_wide().chain(Some(0)).collect()
}

/// A security descriptor Windows allocated, freed when dropped.
struct Descriptor(PSECURITY_DESCRIPTOR);

impl Descriptor {
    fn from_sddl(sddl: &str) -> Result<Descriptor> {
        let sddl = wide(OsStr::new(sddl));
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        // SAFETY: `sddl` is NUL-terminated and `descriptor` a valid
        // out-pointer; both outlive the call.
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(sddl.as_ptr()),
                SDDL_REVISION_1,
                &mut descriptor,
                None,
            )
        }
        .context("could not build the folder's rules")?;
        Ok(Descriptor(descriptor))
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: Windows allocated it with LocalAlloc for us, and only this
        // drop frees it.
        unsafe {
            let _ = LocalFree(Some(HLOCAL(self.0 .0)));
        }
    }
}

/// The owner of `dir`, as a SID.
fn owner_of(dir: &Path) -> Result<String> {
    let path = wide(dir.as_os_str());
    let mut owner = PSID::default();
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    // SAFETY: `path` is NUL-terminated, and the out-pointers are valid.
    unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(path.as_ptr()),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            None,
            None,
            &mut descriptor,
        )
    }
    .ok()
    .with_context(|| format!("could not read the owner of {}", dir.display()))?;
    let _descriptor = Descriptor(descriptor);
    let mut text = PWSTR::null();
    // SAFETY: `owner` points into the descriptor, which is still allocated;
    // Windows allocates `text`, which is read before it is freed, once.
    unsafe {
        ConvertSidToStringSidW(owner, &mut text).context("could not read the folder's owner")?;
        let sid = text.to_string();
        let _ = LocalFree(Some(HLOCAL(text.0.cast())));
        sid.context("could not read the folder's owner")
    }
}

/// Fails when something is at `dir` that SYSTEM or an Administrator did not
/// make. Anyone may make folders in `C:\ProgramData`, and whoever made one
/// can have files, open handles or a link to somewhere else waiting in it.
pub fn refuse_foreign_dir(dir: &Path) -> Result<()> {
    use std::os::windows::fs::MetadataExt as _;
    let metadata = match std::fs::symlink_metadata(dir) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e).with_context(|| format!("could not check {}", dir.display())),
    };
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
        bail!(
            "{} is a link or a file, not a folder; remove it and install again",
            dir.display()
        );
    }
    let owner = owner_of(dir)?;
    if owner != SYSTEM_SID && owner != ADMINISTRATORS_SID {
        bail!(
            "{path} was made by another account ({owner}), not by an Administrator. Check what \
             is in it, then remove it, or keep it with: icacls \"{path}\" /setowner \
             *{ADMINISTRATORS_SID}",
            path = dir.display()
        );
    }
    Ok(())
}

/// Makes `dir` with [`restricted_dir_sddl`] from its first moment, so nobody
/// can put anything in it first. One that SYSTEM or an Administrator made
/// earlier is kept and restricted again; anyone else's is refused.
pub fn create_restricted_dir(dir: &Path, extra: &[Grant]) -> Result<()> {
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("could not create {}", parent.display()))?;
    }
    let descriptor = Descriptor::from_sddl(&restricted_dir_sddl(extra))?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0 .0,
        bInheritHandle: false.into(),
    };
    let path = wide(dir.as_os_str());
    // SAFETY: `path` is NUL-terminated; it, `attributes` and the descriptor
    // they point to outlive the call.
    match unsafe { CreateDirectoryW(PCWSTR(path.as_ptr()), Some(&attributes)) } {
        Ok(()) => Ok(()),
        Err(e) if e.code() == ERROR_ALREADY_EXISTS.to_hresult() => {
            refuse_foreign_dir(dir)?;
            restrict_dir(dir, extra)
        }
        Err(e) => Err(e).with_context(|| format!("could not create {}", dir.display())),
    }
}

/// Sets `dir` to [`restricted_dir_sddl`] and resets everything already
/// inside it to the same owner and to inherit those rules alone: any rule set
/// on a file or folder inside (and any protection from inheritance there) is
/// removed, so an existing settings file or database ends up exactly as
/// private as a new one. Needs an Administrator or SYSTEM (WRITE_DAC and
/// WRITE_OWNER on every object).
pub fn restrict_dir(dir: &Path, extra: &[Grant]) -> Result<()> {
    let descriptor = Descriptor::from_sddl(&restricted_dir_sddl(extra))?;
    let path = wide(dir.as_os_str());
    let mut present = BOOL::default();
    let mut defaulted = BOOL::default();
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut owner = PSID::default();
    // SAFETY: `path` is NUL-terminated and the out-pointers are valid. The
    // DACL and the owner point into `descriptor`, which is freed only after
    // TreeResetNamedSecurityInfoW has copied them.
    let error = unsafe {
        GetSecurityDescriptorDacl(descriptor.0, &mut present, &mut dacl, &mut defaulted)
            .context("could not read the folder's rules")?;
        GetSecurityDescriptorOwner(descriptor.0, &mut owner, &mut defaulted)
            .context("could not read the folder's owner")?;
        TreeResetNamedSecurityInfoW(
            PCWSTR(path.as_ptr()),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION
                | DACL_SECURITY_INFORMATION
                | PROTECTED_DACL_SECURITY_INFORMATION,
            Some(owner),
            None,
            Some(dacl.cast_const()),
            None,
            false,
            None,
            ProgressInvokeNever,
            None,
        )
    };
    if error != ERROR_SUCCESS {
        bail!(
            "could not restrict {}: {}",
            dir.display(),
            std::io::Error::from_raw_os_error(error.0 as i32)
        );
    }
    Ok(())
}

/// What a running service reports: stop and shutdown are accepted while it
/// runs; a non-zero exit code is service-specific.
pub fn status(state: ServiceState, exit_code: u32) -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: if state == ServiceState::Running {
            ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN
        } else {
            ServiceControlAccept::empty()
        },
        exit_code: if exit_code == 0 {
            ServiceExitCode::Win32(0)
        } else {
            ServiceExitCode::ServiceSpecific(exit_code)
        },
        checkpoint: 0,
        wait_hint: Duration::from_secs(10),
        process_id: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A restart action needs SERVICE_START on the handle; without it Windows
    /// 10 refused the installer with "Access is denied" (os error 5).
    #[test]
    fn rescue_rules_open_the_service_with_start_access() {
        assert!(RESCUE_ACCESS.contains(ServiceAccess::CHANGE_CONFIG));
        assert!(RESCUE_ACCESS.contains(ServiceAccess::START));
    }

    fn spec(account: Account) -> ServiceSpec {
        ServiceSpec {
            name: "BMusterTest",
            display_name: "BMuster Test",
            description: "A test.",
            executable: PathBuf::from(r"C:\Program Files\BMuster Test\test.exe"),
            arguments: vec!["run".into(), "--service".into()],
            account,
        }
    }

    #[test]
    fn services_start_with_windows_under_the_chosen_account() {
        let system = service_info(&spec(Account::LocalSystem));
        assert_eq!(system.start_type, ServiceStartType::AutoStart);
        assert_eq!(system.account_name, None);
        assert_eq!(
            system.launch_arguments,
            vec![OsString::from("run"), OsString::from("--service")]
        );
        let local = service_info(&spec(Account::LocalService));
        assert_eq!(
            local.account_name,
            Some(OsString::from(r"NT AUTHORITY\LocalService"))
        );
        assert_eq!(local.account_password, None);
    }

    #[test]
    fn failures_restart_after_ten_seconds() {
        let actions = failure_actions().actions.unwrap();
        assert_eq!(actions.len(), 3);
        assert!(actions.iter().all(|action| {
            action.action_type == ServiceActionType::Restart
                && action.delay == Duration::from_secs(10)
        }));
    }

    #[test]
    fn restricted_folders_keep_only_system_administrators_and_the_extras() {
        assert_eq!(
            restricted_dir_sddl(&[]),
            "O:S-1-5-32-544D:P(A;OICI;FA;;;S-1-5-18)(A;OICI;FA;;;S-1-5-32-544)"
        );
        assert_eq!(
            restricted_dir_sddl(&[
                Grant {
                    sid: LOCAL_SERVICE_SID,
                    rights: Rights::Modify
                },
                Grant {
                    sid: "S-1-5-32-545",
                    rights: Rights::ReadExecute
                }
            ]),
            "O:S-1-5-32-544D:P(A;OICI;FA;;;S-1-5-18)(A;OICI;FA;;;S-1-5-32-544)\
             (A;OICI;0x1301bf;;;S-1-5-19)(A;OICI;0x1200a9;;;S-1-5-32-545)"
        );
    }

    /// A folder path nothing uses yet, in this account's temporary folder.
    fn unused_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bmuster-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn set_owner(dir: &Path, sid: &str) {
        let done = std::process::Command::new("icacls")
            .arg(dir)
            .args(["/setowner", &format!("*{sid}")])
            .status()
            .unwrap();
        assert!(done.success());
    }

    /// SH12, from an Administrator prompt: a new folder belongs to
    /// Administrators, and installing over it again works, files included.
    #[test]
    fn sh12_the_data_folder_belongs_to_administrators() {
        let dir = unused_dir("owner");
        create_restricted_dir(&dir, &[]).unwrap();
        assert_eq!(owner_of(&dir).unwrap(), ADMINISTRATORS_SID);
        let file = dir.join("agent.json");
        std::fs::write(&file, "{}").unwrap();
        set_owner(&file, LOCAL_SERVICE_SID);
        create_restricted_dir(&dir, &[]).unwrap();
        assert_eq!(owner_of(&file).unwrap(), ADMINISTRATORS_SID);
        set_owner(&dir, SYSTEM_SID);
        create_restricted_dir(&dir, &[]).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// SH12, from an Administrator prompt.
    #[test]
    fn sh12_a_folder_someone_else_made_is_refused() {
        let dir = unused_dir("foreign");
        std::fs::create_dir(&dir).unwrap();
        set_owner(&dir, LOCAL_SERVICE_SID);
        let error = create_restricted_dir(&dir, &[]).unwrap_err().to_string();
        assert!(error.contains(LOCAL_SERVICE_SID), "{error}");
        assert_eq!(owner_of(&dir).unwrap(), LOCAL_SERVICE_SID, "left as it was");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
