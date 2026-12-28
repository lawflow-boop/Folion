fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // A standalone local encoder links only the two packaged ASR libraries.
        // Keep the application's own hardened runtime and entitlements intact.
        println!("cargo:rerun-if-changed=src/speaker.c");
        println!("cargo:rerun-if-changed=resources/asr/libsherpa-onnx-c-api.dylib");
        let staged = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("folion-speaker");
        let status = cc::Build::new().get_compiler().to_command()
            .args(["-O2", "-std=c11", "src/speaker.c", "-Lresources/asr", "-lsherpa-onnx-c-api", "-o"])
            .arg(&staged).status().expect("compile speaker encoder");
        assert!(status.success(), "speaker encoder build failed");
        let target = std::path::Path::new("resources/asr/folion-speaker");
        if std::fs::read(target).ok() != std::fs::read(&staged).ok() {
            std::fs::copy(staged, target).expect("package speaker encoder");
        }
        println!("cargo:rerun-if-changed=src/microphone.m");
        println!("cargo:rerun-if-changed=Entitlements.plist");
        println!("cargo:rerun-if-changed=src/voiceprint.m");
        println!("cargo:rustc-link-lib=framework=Security");
        cc::Build::new()
            .file("src/microphone.m")
            .file("src/voiceprint.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("folion_microphone");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    tauri_build::build()
}
