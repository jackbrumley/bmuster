//! Wrong codes and the pauses they cause (SPEC-AGENT-LOCAL, SPEC-ADMIN-SAFETY
//! part 14): five wrong codes pause sign-in, for 5 minutes at first and twice
//! as long each time after, up to a day. A fixed 5-minute pause would let
//! someone at the computer guess a 6-digit code within weeks. Only a right
//! code starts it again, so the count is kept in `local-page-attempts.json`
//! (owner-only) and a restart does not clear it.

use crate::identity::{check_private, write_private};
use crate::paths::LOCAL_PAGE_ATTEMPTS_FILE;
use anyhow::{Context as _, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_FAILURES: u32 = 5;
/// The first pause; each one after it is twice as long.
pub const PAUSE_MS: u64 = 5 * 60_000;
const LONGEST_PAUSE_MS: u64 = 24 * 60 * 60_000;
/// Pauses after which the next is the longest (5 minutes, nine times doubled).
const MOST_PAUSES: u32 = 9;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Saved {
    /// Wrong codes since the last pause or right code.
    failures: u32,
    /// Pauses since the last right code.
    pauses: u32,
    paused_until_ms: u64,
}

/// What a wrong code led to.
#[derive(Debug, PartialEq, Eq)]
pub enum Counted {
    /// This many more before the next pause.
    Left(u32),
    Paused {
        seconds: u64,
    },
}

pub struct Attempts {
    path: PathBuf,
    saved: Saved,
}

impl Attempts {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join(LOCAL_PAGE_ATTEMPTS_FILE);
        let saved = match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Saved::default(),
            _ => read(&path).unwrap_or_else(|e| {
                // Never fewer than there may have been.
                log::warn!("Local page: {e:#}; the next pause is the longest.");
                Saved {
                    failures: 0,
                    pauses: MOST_PAUSES,
                    paused_until_ms: 0,
                }
            }),
        };
        Self { path, saved }
    }

    /// How long sign-in still waits, if it does. Never longer than the
    /// longest pause, so a clock that was set back cannot lock people out.
    pub fn paused_seconds(&mut self, now_ms: u64) -> Option<u64> {
        let latest = now_ms.saturating_add(LONGEST_PAUSE_MS);
        if self.saved.paused_until_ms > latest {
            self.saved.paused_until_ms = latest;
            self.save();
        }
        let left = self.saved.paused_until_ms.saturating_sub(now_ms);
        (left > 0).then(|| left.div_ceil(1000))
    }

    pub fn wrong_code(&mut self, now_ms: u64) -> Counted {
        self.saved.failures = self.saved.failures.saturating_add(1);
        let counted = if self.saved.failures >= MAX_FAILURES {
            let pause = pause_after(self.saved.pauses);
            self.saved = Saved {
                failures: 0,
                pauses: self.saved.pauses.saturating_add(1),
                paused_until_ms: now_ms.saturating_add(pause),
            };
            log::warn!(
                "Local page: {MAX_FAILURES} wrong codes; sign-in is paused for {} minutes.",
                pause / 60_000
            );
            Counted::Paused {
                seconds: pause / 1000,
            }
        } else {
            Counted::Left(MAX_FAILURES - self.saved.failures)
        };
        self.save();
        counted
    }

    pub fn right_code(&mut self) {
        if self.saved != Saved::default() {
            self.saved = Saved::default();
            self.save();
        }
    }

    /// The count in memory holds even when it cannot be saved.
    fn save(&self) {
        let saved = serde_json::to_vec(&self.saved)
            .map_err(anyhow::Error::from)
            .and_then(|bytes| write_private(&self.path, &bytes));
        if let Err(e) = saved {
            log::error!("Local page: could not save the wrong codes: {e:#}");
        }
    }
}

fn pause_after(pauses: u32) -> u64 {
    (PAUSE_MS << pauses.min(MOST_PAUSES)).min(LONGEST_PAUSE_MS)
}

fn read(path: &Path) -> Result<Saved> {
    check_private(path)?;
    let text = fs::read(path).with_context(|| format!("could not read {}", path.display()))?;
    serde_json::from_slice(&text).with_context(|| format!("{} is damaged", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW_MS: u64 = 2_000_000_010_000;

    #[test]
    fn as19_a_damaged_count_means_the_longest_pause_next() {
        let dir = tempfile::tempdir().unwrap();
        write_private(&dir.path().join(LOCAL_PAGE_ATTEMPTS_FILE), b"[").unwrap();
        let mut attempts = Attempts::load(dir.path());
        assert_eq!(attempts.paused_seconds(NOW_MS), None);
        for left in (1..MAX_FAILURES).rev() {
            assert_eq!(attempts.wrong_code(NOW_MS), Counted::Left(left));
        }
        assert_eq!(
            attempts.wrong_code(NOW_MS),
            Counted::Paused { seconds: 86_400 }
        );
    }

    #[test]
    fn as19_a_clock_set_back_never_pauses_for_more_than_a_day() {
        let dir = tempfile::tempdir().unwrap();
        let mut attempts = Attempts::load(dir.path());
        for _ in 0..MAX_FAILURES {
            attempts.wrong_code(NOW_MS);
        }
        let year_ago = NOW_MS - 365 * LONGEST_PAUSE_MS;
        assert_eq!(attempts.paused_seconds(year_ago), Some(86_400));
        assert_eq!(attempts.paused_seconds(year_ago + LONGEST_PAUSE_MS), None);
    }
}
