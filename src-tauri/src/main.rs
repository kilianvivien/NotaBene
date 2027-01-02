// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = notabene_lib::pass_messages_on() {
        std::process::exit(code);
    }
    notabene_lib::run()
}
