use std::env;
use std::path::PathBuf;

fn main() {
    link_crispasr_into_tests();
    build_speech_helper();
    build_document_helper();
    tauri_build::build()
}

/// `notabene-docparse`, the document parser's own process (security finding
/// 12). Tauri bundles it as an external binary, which must exist at
/// `binaries/notabene-docparse-{target triple}` before `tauri_build` runs --
/// and `tauri_build` runs inside this very build, so the helper cannot simply
/// be another target of it.
///
/// So it is a nested `cargo build` of the workspace member, and the one rule
/// that keeps that from deadlocking is a target directory of its own. The
/// outer build holds the lock on `target/<profile>/`; the nested one locks
/// `target/docparse-helper/` instead, and Cargo's package cache lock is shared
/// while the outer build compiles. `--locked` because the outer build has
/// already resolved and written `Cargo.lock` for the whole workspace.
///
/// Every platform, not only macOS: the crash tests and the app's document
/// import are the same code on Linux, and a Linux `cargo test` is the only
/// place this can be checked without a Mac.
fn build_document_helper() {
    const NAME: &str = "notabene-docparse";
    let manifest = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    println!(
        "cargo::rerun-if-changed={}",
        manifest.join("docparse").display()
    );
    println!(
        "cargo::rerun-if-changed={}",
        manifest.join("Cargo.lock").display()
    );

    let triple = env::var("TARGET").expect("TARGET");
    let release = env::var("PROFILE").as_deref() == Ok("release");
    // Beside the outer target directory, wherever that is (`CARGO_TARGET_DIR`
    // included): OUT_DIR is `<target>/[<triple>/]<profile>/build/<pkg>/out`.
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let target_root = out_dir
        .ancestors()
        .find(|dir| dir.join("CACHEDIR.TAG").is_file())
        .map(PathBuf::from)
        .unwrap_or_else(|| manifest.join("target"));
    let helper_target = target_root.join("docparse-helper");

    let cargo = env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
    let mut command = std::process::Command::new(cargo);
    command
        .arg("build")
        .arg("--manifest-path")
        .arg(manifest.join("Cargo.toml"))
        .args(["-p", NAME, "--bin", NAME, "--locked", "--target", &triple])
        .arg("--target-dir")
        .arg(&helper_target);
    if release {
        command.arg("--release");
    }
    // What Cargo sets for *this* build script and must not leak into the
    // nested build: the outer flags (the nested Cargo reads its own), the
    // outer target directory, and a clippy or check wrapper, which would
    // make the nested build produce no binary.
    for variable in [
        "CARGO_ENCODED_RUSTFLAGS",
        "CARGO_TARGET_DIR",
        "CARGO_BUILD_TARGET_DIR",
        "RUSTC_WORKSPACE_WRAPPER",
        "CARGO_PRIMARY_PACKAGE",
    ] {
        command.env_remove(variable);
    }
    let status = command.status().expect("run cargo for notabene-docparse");
    assert!(status.success(), "cargo failed to build notabene-docparse");

    let profile = if release { "release" } else { "debug" };
    let executable = format!("{NAME}{}", env::consts::EXE_SUFFIX);
    let built = helper_target.join(&triple).join(profile).join(&executable);

    let binaries = manifest.join("binaries");
    std::fs::create_dir_all(&binaries).expect("create binaries/");
    let bundled = binaries.join(format!("{NAME}-{triple}{}", env::consts::EXE_SUFFIX));
    // Copy only on change: `binaries/` is watched by `tauri dev`, and an
    // identical rewrite on every build would restart it for nothing.
    let fresh = std::fs::read(&built).expect("read the built notabene-docparse");
    if std::fs::read(&bundled).ok().as_deref() != Some(fresh.as_slice()) {
        std::fs::write(&bundled, &fresh).expect("copy notabene-docparse into binaries/");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bundled, std::fs::Permissions::from_mode(0o755))
                .expect("make notabene-docparse executable");
        }
    }
    // For the app's own tests, which run from `target/<profile>/deps/` where
    // Tauri's copy of the external binary is not.
    println!(
        "cargo::rustc-env=NOTABENE_DOCPARSE_BUILT={}",
        built.display()
    );
}

/// `notabene-speech`, the Swift helper behind the `apple-speech` transcription
/// engine (`speech/main.swift`, plan §10.3). Tauri bundles it as an external
/// binary, which it expects at `binaries/notabene-speech-{target triple}`
/// before `tauri_build` runs — so it is compiled here, from source, on every
/// build that changes it. No toolchain beyond the `swiftc` a macOS Tauri build
/// already needs, and no binary in the repository.
fn build_speech_helper() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let manifest = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let source = manifest.join("speech/main.swift");
    println!("cargo::rerun-if-changed={}", source.display());

    let triple = env::var("TARGET").expect("TARGET");
    let arch = if triple.starts_with("aarch64") {
        "arm64"
    } else {
        "x86_64"
    };
    let output_dir = manifest.join("binaries");
    std::fs::create_dir_all(&output_dir).expect("create binaries/");
    let output = output_dir.join(format!("notabene-speech-{triple}"));

    // macOS 13 like the app, so the helper always starts and can say it is
    // unsupported; the recogniser itself is behind `#available(macOS 26, *)`.
    let status = std::process::Command::new("xcrun")
        .args(["swiftc", "-O", "-target"])
        .arg(format!("{arch}-apple-macos13.0"))
        .arg(&source)
        .arg("-o")
        .arg(&output)
        .status()
        .expect("run swiftc for notabene-speech");
    assert!(status.success(), "swiftc failed to build notabene-speech");
    println!(
        "cargo::rustc-env=NOTABENE_SPEECH_BUILT={}",
        output.display()
    );
}

/// `crispasr-sys` emits its rpaths as `rustc-link-arg`, which only ever applies
/// to that package's own targets — nothing propagates them to ours. The app
/// binary still loads because Tauri gives it `@executable_path/../Frameworks`,
/// but the unit-test harness gets no rpath at all, so a plain `cargo test`
/// aborts at load with a missing `libcrispasr.1.dylib`.
///
/// The unit tests live in the lib target rather than in `tests/`, so there is no
/// test target for `rustc-link-arg-tests` to attach to; the unqualified form is
/// what reaches that harness. It reaches the app binary too, which is why this
/// is confined to the dev profile — a release bundle must not carry an rpath
/// pointing into whichever machine happened to build it.
fn link_crispasr_into_tests() {
    // In a build script `cfg!(target_os)` describes the host, not the target.
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    if env::var("PROFILE").as_deref() != Ok("debug") {
        return;
    }

    // `.cargo/config.toml` sets this with `relative = true`, so cargo hands it
    // to us already absolute. The dylibs sit one level down, in `src/`.
    let lib_dir = env::var_os("CRISPASR_SYS_LIB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"))
                .join("native/crispasr/arm64")
        });

    println!("cargo::rerun-if-env-changed=CRISPASR_SYS_LIB_DIR");
    println!(
        "cargo::rustc-link-arg=-Wl,-rpath,{}",
        lib_dir.join("src").display()
    );
}
