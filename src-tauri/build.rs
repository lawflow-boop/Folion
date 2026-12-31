fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // Keep native ASR libraries outside the hardened GUI process.
        println!("cargo:rerun-if-changed=resources/asr/libsherpa-onnx-c-api.dylib");
        println!("cargo:rerun-if-changed=src/live_sherpa.h");
        println!("cargo:rerun-if-changed=src/sense_abi.h");
        println!("cargo:rerun-if-changed=src/separate_abi.h");
        println!("cargo:rerun-if-changed=resources/asr/libonnxruntime.dylib");
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        println!("cargo:rerun-if-changed=src/whisper_abi.h");
        println!("cargo:rerun-if-changed=resources/asr/libwhisper.1.dylib");
        println!("cargo:rerun-if-changed=resources/asr/libggml.1.dylib");
        println!("cargo:rerun-if-changed=resources/asr/libomp.dylib");
        for (source, name, library) in [
            ("src/speaker.c", "folion-speaker", "resources/asr/libsherpa-onnx-c-api.dylib"),
            ("src/separate_worker.c", "folion-separate", "resources/asr/libonnxruntime.dylib"),
            ("src/live_worker.c", "folion-live", "resources/asr/libsherpa-onnx-c-api.dylib"),
            ("src/sense_worker.c", "folion-sense", "resources/asr/libsherpa-onnx-c-api.dylib"),
            ("src/whisper_worker.c", "folion-whisper", "resources/asr/libwhisper.1.dylib"),
        ] {
            println!("cargo:rerun-if-changed={source}");
            let staged = out.join(name);
            // Cargo tests and bundling share this staging location. Never
            // stage a debug helper with the local checkout path in its symbols.
            // Match tauri.conf.json even when Cargo builds outside the bundler.
            let mut compiler = cc::Build::new().debug(false).get_compiler().to_command();
            compiler.args(["-O2", "-std=c11", "-mmacosx-version-min=13.0", source, library]);
            if name == "folion-whisper" {
                compiler.args(["resources/asr/libggml.1.dylib", "-Wl,-headerpad_max_install_names"]);
            }
            let status = compiler.arg("-o")
                .arg(&staged).status().expect("compile ASR worker");
            assert!(status.success(), "{name} build failed");
            if name == "folion-whisper" {
                // Rewrite only the new helper's LC_LOAD_DYLIB. Do not edit the signed library.
                assert!(std::process::Command::new("/usr/bin/install_name_tool")
                    .args(["-change", "/opt/homebrew/opt/whisper.cpp/lib/libwhisper.1.dylib",
                           "@loader_path/libwhisper.1.dylib",
                           "-change", "/opt/homebrew/opt/ggml/lib/libggml.1.dylib",
                           "@loader_path/libggml.1.dylib"])
                    .arg(&staged).status().expect("fix bundled Whisper install name").success());
            }
            assert!(std::process::Command::new("/usr/bin/codesign")
                .args(["--force", "--sign", "-", "--timestamp=none"])
                .arg(&staged).status().expect("sign bundled ASR worker").success());
            let target = std::path::Path::new("resources/asr").join(name);
            if std::fs::read(&target).ok() != std::fs::read(&staged).ok() {
                std::fs::copy(staged, target).expect("package ASR worker");
            }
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
