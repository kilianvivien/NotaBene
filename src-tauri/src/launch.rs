//! When this process started, for the launch measurement (plan §2.1 step 2).
//!
//! The webview's own clock starts at its navigation, so it cannot see the
//! time macOS spent on the program, nor the library being opened before the
//! window existed.

/// Milliseconds since the Unix epoch, or `null` where the system does not say.
#[tauri::command]
pub fn launch_started_at() -> Option<f64> {
    started_at()
}

#[cfg(target_os = "macos")]
fn started_at() -> Option<f64> {
    let size = i32::try_from(std::mem::size_of::<libc::proc_bsdinfo>()).ok()?;
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    // SAFETY: the kernel writes at most `size` bytes into a buffer of that
    // size, and the value is read only when it says it filled all of it.
    let info = unsafe {
        let written = libc::proc_pidinfo(
            libc::getpid(),
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        );
        if written != size {
            return None;
        }
        info.assume_init()
    };
    Some(info.pbi_start_tvsec as f64 * 1_000.0 + info.pbi_start_tvusec as f64 / 1_000.0)
}

#[cfg(not(target_os = "macos"))]
fn started_at() -> Option<f64> {
    None
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn a_process_started_a_moment_ago() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs_f64()
            * 1_000.0;
        let started = super::started_at().unwrap();
        assert!(started <= now && now - started < 3_600_000.0);
    }
}
