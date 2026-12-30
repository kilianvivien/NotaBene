//! The main window comes back where the student left it, at the same size.
//!
//! AppKit already does this for any window with a frame autosave name: it
//! writes the frame to the app's preferences whenever the window moves or is
//! resized, so a crash or a force quit loses nothing, and it brings a frame
//! back onto a visible screen when a display has gone. The first launch, with
//! nothing saved, keeps the size in `tauri.conf.json`.

/// The key AppKit files the frame under. Changing it forgets saved frames.
#[cfg(target_os = "macos")]
const AUTOSAVE_NAME: &str = "NotaBeneMainWindow";

/// Restore the saved frame, and keep saving it from here on. Call it on the
/// main thread. A window that cannot be restored still opens, so a failure is
/// reported rather than fatal.
#[cfg(target_os = "macos")]
pub fn remember(window: &tauri::WebviewWindow) {
    use objc2_app_kit::NSWindow;
    use objc2_foundation::NSString;

    let pointer = match window.ns_window() {
        Ok(pointer) => pointer.cast::<NSWindow>(),
        Err(error) => {
            eprintln!("window frame will not be remembered: {error}");
            return;
        }
    };
    // SAFETY: Tauri hands out its live `NSWindow`, which `window` keeps alive
    // for this call, and `setup` runs on the main thread.
    let Some(ns_window) = (unsafe { pointer.as_ref() }) else {
        return;
    };
    let name = NSString::from_str(AUTOSAVE_NAME);
    // False only means nothing is saved yet.
    ns_window.setFrameUsingName(&name);
    if !ns_window.setFrameAutosaveName(&name) {
        eprintln!("window frame will not be remembered: the autosave name is taken");
    }
}

#[cfg(not(target_os = "macos"))]
pub fn remember(_window: &tauri::WebviewWindow) {}
