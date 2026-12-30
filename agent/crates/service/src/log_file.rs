//! An append-only log file that is moved aside once it grows too big.

use std::fs::{File, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};

/// Above this size the log is moved to `<name>.log.old`: when it is opened,
/// and by a [`RotatingLog`] while it is written.
pub const MAX_LOG_BYTES: u64 = 10 * 1024 * 1024;

/// Opens `path` for appending, first moving it to `<name>.log.old` when it
/// is over [`MAX_LOG_BYTES`] (replacing an older `.old`).
pub fn open_rotated(path: &Path) -> Result<File, String> {
    open_over(path, MAX_LOG_BYTES)
}

fn open_over(path: &Path, max: u64) -> Result<File, String> {
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > max {
            std::fs::rename(path, path.with_extension("log.old"))
                .map_err(|e| format!("could not rotate {}: {e}", path.display()))?;
        }
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("could not open the log file {}: {e}", path.display()))
}

/// A log that is also moved aside while the program runs, so nothing that
/// makes it write a lot can fill the disk.
///
/// Another process may write the same file (the Windows service and its
/// worker do). Whichever sees it over the size moves it; the other then finds
/// its own handle on a file over the size, and opens the new one.
pub struct RotatingLog {
    path: PathBuf,
    file: File,
    max: u64,
}

impl RotatingLog {
    pub fn open(path: &Path) -> Result<Self, String> {
        Ok(Self {
            path: path.to_path_buf(),
            file: open_rotated(path)?,
            max: MAX_LOG_BYTES,
        })
    }

    /// Appends `line` and a line break. While a full log cannot be moved
    /// aside it may reach twice its size; then lines are left out.
    pub fn write_line(&mut self, line: &str) -> std::io::Result<()> {
        let length = self.file.metadata()?.len();
        if length > self.max {
            match open_over(&self.path, self.max) {
                Ok(file) => self.file = file,
                Err(_) if length <= self.max.saturating_mul(2) => {}
                Err(reason) => return Err(std::io::Error::other(reason)),
            }
        }
        self.file.write_all(format!("{line}\n").as_bytes())
    }

    pub fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn as32_a_log_is_moved_aside_while_it_is_written() {
        let dir = std::env::temp_dir().join(format!("bmuster-log-turn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent.log");
        let open = || RotatingLog {
            max: 1000,
            ..RotatingLog::open(&path).unwrap()
        };
        let (mut worker, mut service) = (open(), open());
        for n in 0..200 {
            worker
                .write_line(&format!("line {n} {}", "x".repeat(40)))
                .unwrap();
        }
        // The other writer still holds the first file: it moves on too.
        service.write_line("from the service").unwrap();
        let now = std::fs::read_to_string(&path).unwrap();
        assert!(now.len() < 1200, "{}", now.len());
        assert!(now.ends_with("from the service\n"), "{now}");
        assert!(now.contains("line 199 "));
        let old = std::fs::metadata(path.with_extension("log.old")).unwrap();
        assert!(old.len() < 1200, "{}", old.len());
        drop((worker, service));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_big_log_is_moved_aside_and_a_small_one_appended_to() {
        let dir = std::env::temp_dir().join(format!("bmuster-log-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("server.log");

        open_rotated(&path).unwrap().write_all(b"first\n").unwrap();
        open_rotated(&path).unwrap().write_all(b"second\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "first\nsecond\n");

        std::fs::write(&path, vec![b'x'; (MAX_LOG_BYTES + 1) as usize]).unwrap();
        open_rotated(&path).unwrap().write_all(b"fresh\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "fresh\n");
        assert_eq!(
            std::fs::metadata(dir.join("server.log.old")).unwrap().len(),
            MAX_LOG_BYTES + 1
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
