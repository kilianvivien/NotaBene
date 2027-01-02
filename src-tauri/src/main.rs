// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = notabene_lib::run_as_helper() {
        std::process::exit(code);
    }
    notabene_lib::run()
}
