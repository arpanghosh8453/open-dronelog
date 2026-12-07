//! Shared per-profile password failure policy for web sessions and native commands.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_FAILURES: u32 = 5;
const LOCKOUT_DURATION: Duration = Duration::from_secs(60);
const LOCKOUT_MESSAGE: &str = "Too many failed attempts — please wait 60 seconds";

#[derive(Debug, PartialEq, Eq)]
pub enum PasswordAttemptError {
    LockedOut,
    Verification(String),
}

impl std::fmt::Display for PasswordAttemptError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::LockedOut => f.write_str(LOCKOUT_MESSAGE),
            Self::Verification(message) => f.write_str(message),
        }
    }
}

struct FailureRecord {
    count: u32,
    last_attempt: Instant,
}

#[derive(Default)]
pub struct ProfileLockout {
    // Keep records stable so queued attempts always use the same profile mutex.
    failures: Mutex<HashMap<String, Arc<Mutex<FailureRecord>>>>,
}

impl ProfileLockout {
    #[cfg(any(feature = "web", test))]
    pub fn clear(&self, profile: &str) {
        let record = self.failures.lock().unwrap().get(profile).cloned();
        if let Some(record) = record {
            record.lock().unwrap().count = 0;
        }
    }

    #[cfg(any(feature = "web", test))]
    pub fn record_failure(&self, profile: &str) -> bool {
        let record = self.record(profile);
        let mut failure = record.lock().unwrap();
        record_failure(&mut failure)
    }

    #[cfg(any(feature = "web", test))]
    pub fn is_locked_out(&self, profile: &str) -> bool {
        let record = self.failures.lock().unwrap().get(profile).cloned();
        record.is_some_and(|record| is_locked_out(&record.lock().unwrap()))
    }

    /// Native commands report the same lockout as a readable IPC error.
    #[cfg(feature = "tauri-app")]
    pub fn attempt<T>(
        &self,
        profile: &str,
        verify: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        self.verify(profile, verify)
            .map_err(|error| error.to_string())
    }

    /// Keep admission, verification and accounting atomic for each profile.
    /// Independent profiles can authenticate concurrently.
    pub fn verify<T>(
        &self,
        profile: &str,
        verify: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, PasswordAttemptError> {
        let record = self.record(profile);
        let mut failure = record.lock().unwrap();
        if is_locked_out(&failure) {
            return Err(PasswordAttemptError::LockedOut);
        }
        match verify() {
            Ok(value) => {
                failure.count = 0;
                Ok(value)
            }
            Err(error) => {
                record_failure(&mut failure);
                Err(PasswordAttemptError::Verification(error))
            }
        }
    }

    fn record(&self, profile: &str) -> Arc<Mutex<FailureRecord>> {
        self.failures
            .lock()
            .unwrap()
            .entry(profile.to_string())
            .or_insert_with(|| {
                Arc::new(Mutex::new(FailureRecord {
                    count: 0,
                    last_attempt: Instant::now(),
                }))
            })
            .clone()
    }
}

fn record_failure(rec: &mut FailureRecord) -> bool {
    if rec.last_attempt.elapsed() > LOCKOUT_DURATION {
        rec.count = 0;
    }
    rec.count += 1;
    rec.last_attempt = Instant::now();
    rec.count >= MAX_FAILURES
}

fn is_locked_out(rec: &FailureRecord) -> bool {
    rec.count >= MAX_FAILURES && rec.last_attempt.elapsed() < LOCKOUT_DURATION
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failures_are_shared_per_profile_and_expire() {
        let lockout = ProfileLockout::default();
        for _ in 0..MAX_FAILURES - 1 {
            assert!(!lockout.record_failure("pilot"));
        }
        assert!(lockout.record_failure("pilot"));
        assert!(lockout.is_locked_out("pilot"));
        assert!(!lockout.is_locked_out("other"));

        lockout.record("pilot").lock().unwrap().last_attempt =
            Instant::now() - LOCKOUT_DURATION - Duration::from_secs(1);
        assert!(!lockout.is_locked_out("pilot"));
        assert!(!lockout.record_failure("pilot"));
        lockout.clear("pilot");
        assert!(!lockout.is_locked_out("pilot"));
    }

    #[test]
    fn independent_profiles_can_verify_concurrently() {
        let lockout = ProfileLockout::default();
        let (entered, ready) = std::sync::mpsc::channel();
        let (release, proceed) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let shared = &lockout;
            let worker = scope.spawn(move || {
                shared.verify("pilot", || {
                    entered.send(()).unwrap();
                    proceed
                        .recv_timeout(Duration::from_secs(2))
                        .map_err(|e| e.to_string())
                })
            });
            ready.recv_timeout(Duration::from_secs(2)).unwrap();
            lockout.verify("other", || Ok(())).unwrap();
            release.send(()).unwrap();
            worker.join().unwrap().unwrap();
        });
    }

    #[cfg(feature = "tauri-app")]
    #[test]
    fn native_success_resets_failures_and_lockout_skips_verification() {
        let lockout = ProfileLockout::default();
        for _ in 0..MAX_FAILURES - 1 {
            assert!(lockout
                .attempt::<()>("pilot", || Err("wrong".into()))
                .is_err());
        }
        lockout.attempt("pilot", || Ok(())).unwrap();
        for _ in 0..MAX_FAILURES {
            assert!(lockout
                .attempt::<()>("pilot", || Err("wrong".into()))
                .is_err());
        }
        assert_eq!(
            lockout.attempt::<()>("pilot", || panic!("must not verify while locked")),
            Err(LOCKOUT_MESSAGE.into())
        );
        lockout.attempt("other", || Ok(())).unwrap();
        lockout.record("pilot").lock().unwrap().last_attempt =
            Instant::now() - LOCKOUT_DURATION - Duration::from_secs(1);
        lockout.attempt("pilot", || Ok(())).unwrap();
    }

    #[cfg(feature = "tauri-app")]
    #[test]
    fn concurrent_native_guesses_cannot_exceed_the_failure_budget() {
        use std::sync::atomic::{AtomicU32, Ordering};
        let lockout = ProfileLockout::default();
        let verified = AtomicU32::new(0);
        let start = std::sync::Barrier::new(12);
        std::thread::scope(|scope| {
            for _ in 0..12 {
                scope.spawn(|| {
                    start.wait();
                    let _ = lockout.attempt::<()>("pilot", || {
                        // Model password hashing long enough for competing
                        // requests to reach the admission check.
                        std::thread::sleep(Duration::from_millis(10));
                        verified.fetch_add(1, Ordering::SeqCst);
                        Err("wrong".into())
                    });
                });
            }
        });
        assert_eq!(verified.load(Ordering::SeqCst), MAX_FAILURES);
    }

    #[cfg(feature = "tauri-app")]
    #[test]
    fn password_verification_change_and_removal_share_the_native_budget() {
        use crate::profile_auth;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        profile_auth::set_password(root, "pilot", "correct", None).unwrap();
        let lockout = ProfileLockout::default();
        // Unlock, switch and deletion all use the same password verification.
        for _ in 0..3 {
            assert!(lockout
                .attempt("pilot", || {
                    profile_auth::verify_profile_password(root, "pilot", "wrong")
                })
                .is_err());
        }
        assert!(lockout
            .attempt("pilot", || {
                profile_auth::set_password(root, "pilot", "replacement", Some("wrong"))
            })
            .is_err());
        assert!(lockout
            .attempt("pilot", || {
                profile_auth::remove_password(root, "pilot", "wrong")
            })
            .is_err());
        assert_eq!(
            lockout.attempt("pilot", || {
                profile_auth::set_password(root, "pilot", "replacement", Some("correct"))
            }),
            Err(LOCKOUT_MESSAGE.into())
        );
        assert_eq!(
            lockout.attempt("pilot", || {
                profile_auth::remove_password(root, "pilot", "correct")
            }),
            Err(LOCKOUT_MESSAGE.into())
        );
        assert_eq!(
            lockout.attempt("pilot", || {
                profile_auth::verify_profile_password(root, "pilot", "correct")
            }),
            Err(LOCKOUT_MESSAGE.into())
        );
        // Blocked password changes/removals have not modified the stored password.
        profile_auth::verify_profile_password(root, "pilot", "correct").unwrap();
        lockout.clear("pilot");
        lockout
            .attempt("pilot", || {
                profile_auth::set_password(root, "pilot", "replacement", Some("correct"))
            })
            .unwrap();
        lockout
            .attempt("pilot", || {
                profile_auth::remove_password(root, "pilot", "replacement")
            })
            .unwrap();
        assert!(!profile_auth::has_password(root, "pilot"));
    }
}
