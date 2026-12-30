//! An upload's part file: `<name>.bmuster-part`, beside where the upload
//! ends up. It is never opened through a link, and only one the agent made
//! is carried on with.

use super::paths::{child, display, NameUse, HOST};
use super::{owner, FileError};
use bmuster_protocol::files::{ErrorCode, PART_SUFFIX};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Part files being written right now: one chunk at a time per file.
static WRITING: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

/// Holds a part file for one chunk; let go when dropped.
pub struct Writing(PathBuf);

impl Writing {
    pub fn claim(part: &Path) -> Result<Self, FileError> {
        let mut writing = lock(&WRITING);
        let held = writing.get_or_insert_with(HashSet::new);
        if !held.insert(part.to_path_buf()) {
            return Err(FileError::new(
                ErrorCode::Busy,
                format!("{} is being written already.", display(part)),
            ));
        }
        Ok(Self(part.to_path_buf()))
    }
}

impl Drop for Writing {
    fn drop(&mut self) {
        if let Some(held) = lock(&WRITING).as_mut() {
            held.remove(&self.0);
        }
    }
}

/// The finished file's path and its part file's.
pub fn upload_paths(dir: &str, name: &str) -> Result<(PathBuf, PathBuf), FileError> {
    let target = child(HOST, dir, name, NameUse::New)?;
    let part = child(HOST, dir, &format!("{name}{PART_SUFFIX}"), NameUse::New)?;
    Ok((target, part))
}

/// Opens what is at `path` itself, never what a link there points to, and
/// without waiting for the other end of a pipe.
fn open_itself(options: &mut OpenOptions, path: &Path) -> std::io::Result<File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path)
}

/// The part file an earlier request left, to carry on with; `None` when
/// there is none.
///
/// Anyone who may create files in the folder can put something under that
/// name first. Whoever owns a file can change it later, so only a file of
/// the agent's own is carried on with ([`super::owner`]). Anything else, and
/// anything that cannot be checked, is removed, and the upload starts again
/// with a new file.
pub fn open_part(part: &Path) -> Result<Option<File>, FileError> {
    let failed = |e: std::io::Error| FileError::io(&e, &display(part));
    match fs::symlink_metadata(part) {
        Ok(metadata) if metadata.is_file() => {
            let file =
                open_itself(OpenOptions::new().read(true).write(true), part).map_err(failed)?;
            let same = file.metadata().map_err(failed)?.is_file();
            if same && (is_ours(&file) || is_remembered(part, &file)) {
                return Ok(Some(file));
            }
            log::warn!(
                "Starting an upload again: {} was put there by someone else",
                display(part)
            );
        }
        Ok(metadata) if metadata.file_type().is_symlink() => {}
        Ok(_) => {
            return Err(FileError::new(
                ErrorCode::Exists,
                format!("{} is in the way of the upload.", display(part)),
            ))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(failed(e)),
    }
    fs::remove_file(part).map_err(failed)?;
    Ok(None)
}

/// A new, empty part file. Fails when anything has the name already.
pub fn create_part(part: &Path) -> Result<File, FileError> {
    let file = open_itself(
        OpenOptions::new().read(true).write(true).create_new(true),
        part,
    )
    .map_err(|e| FileError::io(&e, &display(part)))?;
    if !is_ours(&file) {
        remember(part, &file);
    }
    Ok(file)
}

/// Whether the owner says so; no, when it cannot be read.
fn is_ours(file: &File) -> bool {
    owner::is_ours(file).unwrap_or(false)
}

/// Part files this process made on drives that do not keep owners (FAT and
/// exFAT sticks, some network shares), where even a new file does not look
/// like the agent's own. They are carried on with while they are the same
/// file; after a restart of the agent such an upload starts again.
static MADE: Mutex<Option<HashMap<PathBuf, owner::Identity>>> = Mutex::new(None);

fn remember(part: &Path, file: &File) {
    if let Ok(identity) = owner::identity(file) {
        lock(&MADE)
            .get_or_insert_with(HashMap::new)
            .insert(part.to_path_buf(), identity);
    }
}

fn is_remembered(part: &Path, file: &File) -> bool {
    let made = lock(&MADE);
    let known = made.as_ref().and_then(|made| made.get(part));
    known.is_some() && known == owner::identity(file).ok().as_ref()
}

/// The part file is gone: finished or given up.
pub fn forget(part: &Path) {
    if let Some(made) = lock(&MADE).as_mut() {
        made.remove(part);
    }
}

pub fn length_of(file: &File, part: &Path) -> Result<u64, FileError> {
    file.metadata()
        .map(|metadata| metadata.len())
        .map_err(|e| FileError::io(&e, &display(part)))
}

/// What someone else left under the part file's name (SPEC-ADMIN-SAFETY).
#[cfg(test)]
mod planted {
    use super::super::transfer::{begin, chunk, end};
    use super::*;
    use bmuster_protocol::files::FilesResult;
    use sha2::{Digest as _, Sha256};

    fn sha(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }

    #[test]
    fn as33_a_part_file_that_is_not_ours_is_never_written_or_finished() {
        let dir = tempfile::tempdir().unwrap();
        let base = display(dir.path());
        let part = dir.path().join("a.bin.bmuster-part");
        let theirs = dir.path().join("theirs");
        // A second name of someone's file stands in for a file they own:
        // changing an owner needs rights a test does not have.
        let plant = |bytes: &[u8]| {
            let _ = fs::remove_file(&part);
            fs::write(&theirs, bytes).unwrap();
            fs::hard_link(&theirs, &part).unwrap();
        };

        plant(b"ab");
        assert_eq!(
            begin(&base, "a.bin", 4, false).unwrap(),
            FilesResult::Part { part_size: 0 },
            "it starts again instead of resuming at 2"
        );
        chunk(&base, "a.bin", 0, b"abcd").unwrap();
        assert_eq!(fs::read(&theirs).unwrap(), b"ab");

        plant(b"ab");
        let refused = chunk(&base, "a.bin", 2, b"cd").unwrap_err();
        assert_eq!(refused.code, ErrorCode::Offset);
        assert_eq!(fs::read(&theirs).unwrap(), b"ab");

        plant(b"abcd");
        let refused = end(&base, "a.bin", 4, &sha(b"abcd")).unwrap_err();
        assert_eq!(refused.code, ErrorCode::Mismatch);
        assert!(!dir.path().join("a.bin").exists());
        plant(b"");
        assert!(end(&base, "a.bin", 0, &sha(b"")).is_err());

        begin(&base, "a.bin", 4, false).unwrap();
        chunk(&base, "a.bin", 0, b"ab").unwrap();
        assert_eq!(
            begin(&base, "a.bin", 4, false).unwrap(),
            FilesResult::Part { part_size: 2 },
            "its own part file still resumes"
        );
        chunk(&base, "a.bin", 2, b"cd").unwrap();
        end(&base, "a.bin", 4, &sha(b"abcd")).unwrap();
        assert_eq!(fs::read(dir.path().join("a.bin")).unwrap(), b"abcd");
    }

    #[test]
    fn as33_on_a_drive_without_owners_only_the_file_made_here_goes_on() {
        let dir = tempfile::tempdir().unwrap();
        let part = dir.path().join("a.bin.bmuster-part");
        // Two names make a file "not ours", as every file is on such a drive.
        let make = |bytes: &[u8]| {
            let _ = fs::remove_file(&part);
            fs::write(&part, bytes).unwrap();
            let _ = fs::remove_file(dir.path().join("again"));
            fs::hard_link(&part, dir.path().join("again")).unwrap();
            File::open(&part).unwrap()
        };
        let first = make(b"ab");
        remember(&part, &first);
        assert!(open_part(&part).unwrap().is_some());
        // `first` is still open, so its place on the drive is not used again.
        fs::rename(&part, dir.path().join("moved")).unwrap();
        make(b"cd");
        assert!(open_part(&part).unwrap().is_none(), "someone else's");
        assert!(!part.exists());

        remember(&part, &make(b"ef"));
        forget(&part);
        assert!(open_part(&part).unwrap().is_none());
    }

    /// The real thing, where the tests run as root.
    #[cfg(unix)]
    #[test]
    fn as33_a_part_file_of_another_user_starts_again_as_root() {
        use std::os::unix::fs::MetadataExt as _;
        // SAFETY: geteuid has no arguments and cannot fail.
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let part = dir.path().join("a.bin.bmuster-part");
        fs::write(&part, b"ab").unwrap();
        std::os::unix::fs::chown(&part, Some(12_345), None).unwrap();
        assert_eq!(
            begin(&display(dir.path()), "a.bin", 4, false).unwrap(),
            FilesResult::Part { part_size: 0 }
        );
        assert_eq!(fs::metadata(&part).unwrap().uid(), 0);
    }
}
