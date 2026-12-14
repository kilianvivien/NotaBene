//! macOS display preferences that the webview cannot see for itself.
//!
//! WebKit does not implement `prefers-reduced-transparency` (WebKit bug
//! 175497), so the stylesheet's fallback for *Reduce transparency* never fired
//! inside the app. AppKit knows the answer: the webview asks for it once at
//! launch, and the observer below tells it whenever the setting changes, so a
//! frosted surface turns opaque without a relaunch. The page carries the result
//! as `data-reduce-transparency` on `<html>`.

/// The event the webview listens for; the payload is the new value.
pub const REDUCE_TRANSPARENCY_EVENT: &str = "reduce-transparency-changed";

/// Whether macOS's *Reduce transparency* is on. Synchronous on purpose: it is a
/// property read, and a synchronous command runs on the main thread, which is
/// where AppKit expects to be asked.
#[tauri::command]
pub fn reduce_transparency() -> bool {
    current()
}

#[cfg(target_os = "macos")]
fn current() -> bool {
    objc2_app_kit::NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceTransparency()
}

#[cfg(not(target_os = "macos"))]
fn current() -> bool {
    false
}

/// Report every change of the accessibility display options for the life of
/// the app. The notification covers contrast and colour options as well, so
/// the value is re-read rather than assumed to have flipped.
#[cfg(target_os = "macos")]
pub fn watch(handle: tauri::AppHandle) {
    use block2::RcBlock;
    use objc2_app_kit::{NSWorkspace, NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification};
    use objc2_foundation::NSNotification;
    use std::ptr::NonNull;
    use tauri::Emitter;

    let block = RcBlock::new(move |_: NonNull<NSNotification>| {
        if let Err(error) = handle.emit(REDUCE_TRANSPARENCY_EVENT, current()) {
            eprintln!("could not report the transparency preference: {error}");
        }
    });
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: the name is AppKit's own constant, no object filter is passed,
    // and with no queue the block runs on the posting thread; it only reads a
    // property and emits, both of which are thread-safe.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification),
            None,
            None,
            &block,
        )
    };
    // The observer lives as long as the app; dropping the token would not
    // remove it, but keeping it alive says so plainly.
    std::mem::forget(token);
}

#[cfg(not(target_os = "macos"))]
pub fn watch(_handle: tauri::AppHandle) {}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// The AppKit read agrees with the preference macOS stores, where that can
    /// be read: `defaults` prints 1 or 0, and nothing when it was never set.
    #[test]
    fn reads_the_system_preference() {
        let output = std::process::Command::new("defaults")
            .args(["read", "com.apple.universalaccess", "reduceTransparency"])
            .output();
        let stored = match output {
            Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim() == "1",
            _ => false,
        };
        assert_eq!(super::current(), stored);
    }
}
