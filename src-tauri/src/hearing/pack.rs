//! Optional on-device models. Only the explicit settings action uses the network.
use super::{AppHandle, AsrDownloadProgress, AsrModelInfo, Emitter};
use std::{fs, path::Path, process::Command};

pub const ID: &str = "live-zh-v1";
pub const CHECK_ID: &str = "sensevoice-zh-v1";
pub const SPLIT_ID: &str = "overlap-2-v1";
pub const SPLIT_FILE: &str = "convtasnet_16k.onnx";
const SPLIT_BYTES: u64 = 20_154_131;
const SPLIT_SHA: &str = "22185d8e13bf5251c0eeab09e52099ac76c063cd9a5e5df1f5c242f535f6f151";
const SPLIT_URL: &str = "https://huggingface.co/welcomyou/convtasnet-libri2mix-16k-onnx/resolve/da50e0fa7789356790994bc898290134fef5d42d/convtasnet_16k.onnx";

pub fn split_info(root: &Path) -> AsrModelInfo {
    let dir = root.join(SPLIT_ID);
    let ready = !dir.is_symlink() && fs::symlink_metadata(dir.join(SPLIT_FILE))
        .is_ok_and(|m| m.is_file() && m.len() == SPLIT_BYTES);
    AsrModelInfo {
        id: SPLIT_ID.into(), filename: SPLIT_ID.into(), label: "双人重叠语音分离 · Conv-TasNet".into(),
        description: "可在本机录音的待核片段中分开回听两路声音。相似音色可能分离不准，需人工确认。".into(),
        size_mb: 20, downloaded: ready, file_size_mb: if ready { SPLIT_BYTES as f64/1048576. } else { 0. },
    }
}

pub fn verify_split(dir: &Path) -> Result<(), String> {
    if dir.is_symlink() || !fs::symlink_metadata(dir.join(SPLIT_FILE))
        .is_ok_and(|m| m.is_file() && m.len()==SPLIT_BYTES) {
        return Err("请先在庭审与语音设置中安装双人重叠语音分离模型。".into());
    }
    check(&dir.join(SPLIT_FILE), SPLIT_SHA)
}

const SENSE: &str = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17";
const CHECK_FILES: &[(&str, u64, &str)] = &[
    ("model.int8.onnx", 239233841, "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"),
    ("tokens.txt", 315894, "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"),
];
const ZIP: &str = "sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30";
const SEG: &str = "sherpa-onnx-pyannote-segmentation-3-0";
const FILES: &[(&str, u64, &str)] = &[
    ("encoder.int8.onnx", 161141793, "5ac51e27981bb4dab01bb9be4958453ba50c3b61c063ddda0eab23fd3671aa4f"),
    ("decoder.onnx", 5165083, "06522ad63cec0fdf6809f4e1db9bb4f7d710c34582e3b35db62ac60eccafac7e"),
    ("joiner.int8.onnx", 1033416, "b34584dc6f561089e1d747fedebb3765f2caa72c927ef54d7ca55e5ae40a814b"),
    ("tokens.txt", 20628, "6193c7ea1c96d0d9a1e9652789b40d13a8a913b434a5451e93158f5a09fd6652"),
    ("seg.onnx", 5992913, "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079"),
    ("vad.onnx", 643854, "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"),
];

pub fn info(root: &Path) -> AsrModelInfo {
    let dir = root.join(ID);
    let bytes: u64 = FILES.iter().map(|x| x.1).sum();
    let ready = !dir.is_symlink() && FILES.iter().all(|(name, size, _)| {
        fs::symlink_metadata(dir.join(name)).is_ok_and(|m| m.is_file() && m.len() == *size)
    });
    AsrModelInfo {
        id: ID.into(), filename: ID.into(), label: "实时字幕与多人分段".into(),
        description: "Silero 人声检测、Zipformer 普通话字幕和 pyannote 分段。需配合 Whisper，区分说话人还需下载 CAM++。".into(),
        size_mb: 134, downloaded: ready,
        file_size_mb: if ready { bytes as f64 / 1048576. } else { 0. },
    }
}

pub fn check_info(root: &Path) -> AsrModelInfo {
    let dir = root.join(CHECK_ID);
    let ready = !dir.is_symlink() && CHECK_FILES.iter().all(|(name, size, _)| {
        fs::symlink_metadata(dir.join(name)).is_ok_and(|m| m.is_file() && m.len() == *size)
    });
    AsrModelInfo {
        id: CHECK_ID.into(), filename: CHECK_ID.into(), label: "普通话复核 · SenseVoice".into(),
        description: "本机复核短答和识别分歧。请先下载 Whisper。加装实时字幕模型后可对照三种结果。".into(),
        size_mb: 156, downloaded: ready, file_size_mb: if ready { 228.45 } else { 0. },
    }
}

pub fn verify_check(dir: &Path) -> Result<(), String> {
    if dir.is_symlink() { return Err("语音模型目录不能是符号链接".into()); }
    for (name, _, hash) in CHECK_FILES { check(&dir.join(name), hash)?; }
    Ok(())
}

fn check(path: &Path, expected: &str) -> Result<(), String> {
    if path.is_symlink() || !path.is_file() {
        return Err("缺少有效的本机语音模型文件".into());
    }
    let result = Command::new("/usr/bin/openssl").args(["dgst", "-sha256", "-binary"])
        .arg(path).output().map_err(|_| "无法校验语音模型")?;
    let digest: String = result.stdout.iter().map(|b| format!("{b:02x}")).collect();
    if !result.status.success() || digest != expected {
        return Err("语音模型校验失败，请移除后重新下载".into());
    }
    Ok(())
}

pub fn verify(dir: &Path) -> Result<(), String> {
    if dir.is_symlink() { return Err("语音模型目录不能是符号链接".into()); }
    for (name, _, hash) in FILES { check(&dir.join(name), hash)?; }
    Ok(())
}

pub fn speaker_ready(model: &Path) -> bool {
    check(model, "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25").is_ok()
}

fn unpack(dir: &Path, out: &Path) -> Result<(), String> {
    for (archive, hash, folder, names) in [
        ("zip.tar.bz2", "5a2832047ea1f97dd0dc595b816c230c4bafad65cfc0341fa57517cadc50afd0",
            ZIP, &["encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx", "tokens.txt"][..]),
        ("seg.tar.bz2", "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
            SEG, &["model.onnx"][..]),
    ] {
        let file = dir.join(archive);
        check(&file, hash)?;
        let ok = Command::new("/usr/bin/tar").arg("-xjf").arg(file).arg("-C").arg(out)
            .args(["--strip-components", "1"]).args(names.iter().map(|name| format!("{folder}/{name}")))
            .status().is_ok_and(|s| s.success());
        if !ok { return Err("语音模型解压失败".into()); }
    }
    fs::rename(out.join("model.onnx"), out.join("seg.onnx")).map_err(|e| e.to_string())?;
    fs::copy(dir.join("vad.onnx"), out.join("vad.onnx")).map_err(|e| e.to_string())?;
    verify(out)
}

fn unpack_check(dir: &Path, out: &Path) -> Result<(), String> {
    let archive = dir.join("sense.tar.bz2");
    check(&archive, "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e")?;
    let ok = Command::new("/usr/bin/tar").arg("-xjf").arg(archive).arg("-C").arg(out)
        .args(["--strip-components", "1"])
        .args(CHECK_FILES.iter().map(|(name, _, _)| format!("{SENSE}/{name}")))
        .status().is_ok_and(|s| s.success());
    if !ok { return Err("普通话复核模型解压失败".into()); }
    verify_check(out)
}

fn verify_by_id(dir: &Path, id: &str) -> Result<(), String> {
    if id == ID {
        verify(dir)
    } else if id == SPLIT_ID {
        verify_split(dir)
    } else {
        verify_check(dir)
    }
}

fn commit_staged_pack(root: &Path, id: &str, out: &Path) -> Result<String, String> {
    let _exclusive = super::model_lease(root, true)?;
    let target = root.join(id);
    match fs::symlink_metadata(&target) {
        Ok(m) if m.file_type().is_symlink() => return Err("语音模型目录不能是符号链接".into()),
        Ok(_) if verify_by_id(&target, id).is_ok() => return Ok(target.display().to_string()),
        Ok(_) => {
            crate::move_to_user_trash_or_remove(&target)?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    crate::case_files::exclusive(out, &target).map_err(|e| e.to_string())?;
    Ok(target.display().to_string())
}

pub fn install(app: &AppHandle, root: &Path, id: &str) -> Result<String, String> {
    let (total, files) = match id {
        ID => (140236895, vec![
            ("asr-models/silero_vad.onnx".to_string(), "vad.onnx"),
            (format!("speaker-segmentation-models/{SEG}.tar.bz2"), "seg.tar.bz2"),
            (format!("asr-models/{ZIP}.tar.bz2"), "zip.tar.bz2"),
        ]),
        SPLIT_ID => (SPLIT_BYTES, vec![(SPLIT_URL.to_string(), SPLIT_FILE)]),
        CHECK_ID => (163002883, vec![(format!("asr-models/{SENSE}.tar.bz2"), "sense.tar.bz2")]),
        _ => return Err("不支持的语音模型包".into()),
    };
    let target = root.join(id);
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err("语音模型目录不能是符号链接".into());
        }
        if verify_by_id(&target, id).is_ok() {
            return Ok(target.display().to_string());
        }
    }
    let stage = root.join(format!(".live-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let out = stage.join(id);
    let progress = |bytes: u64, done, error| {
        let _ = app.emit("clearfolio://asr-download-progress", AsrDownloadProgress {
            model_id: id.into(), downloaded_bytes: bytes, total_bytes: total,
            percent: (bytes * 100 / total).min(if done {100} else {99}) as u8, done, error,
        });
    };
    let result: Result<String, String> = (|| {
        fs::create_dir(&out).map_err(|e| e.to_string())?;
        let mut bytes = 0;
        for (remote, filename) in files {
            let path = if id == SPLIT_ID { out.join(filename) } else { stage.join(filename) };
            let url = if id == SPLIT_ID { remote } else {
                format!("https://github.com/k2-fsa/sherpa-onnx/releases/download/{remote}")
            };
            let mut child = Command::new("/usr/bin/curl")
                .args(["-q", "-fsSL", "--proto", "=https", "--retry", "3", "--retry-all-errors",
                    "--connect-timeout", "12", "--max-time", "600", "-o"])
                .arg(&path).arg(url)
                .spawn().map_err(|e| e.to_string())?;
            loop {
                if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                    if !status.success() { return Err("无法下载实时语音模型，请检查网络后重试".into()); }
                    break;
                }
                progress(bytes + fs::metadata(&path).map(|m| m.len()).unwrap_or(0), false, None);
                std::thread::sleep(std::time::Duration::from_millis(350));
            }
            bytes += fs::metadata(&path).map_err(|e| e.to_string())?.len();
        }
        if id == ID { unpack(&stage, &out)?; } else if id == SPLIT_ID { verify_split(&out)?; } else { unpack_check(&stage, &out)?; }
        commit_staged_pack(root, id, &out)
    })();
    // Only the private, per-download staging area is disposable.
    let _ = fs::remove_dir_all(&stage);
    progress(if result.is_ok() { total } else { 0 }, true, result.as_ref().err().cloned());
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repair_replaces_damaged_pack_without_following_symlinks() {
        let root = crate::app_support_dir().unwrap().join(format!("pack-repair-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let target = root.join(SPLIT_ID);
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join(SPLIT_FILE), b"corrupted").unwrap();
        assert!(!split_info(&root).downloaded);

        let stage = root.join(".stage-1");
        let staged = stage.join(SPLIT_ID);
        fs::create_dir_all(&staged).unwrap();
        fs::write(staged.join(SPLIT_FILE), b"fresh-verified-stage").unwrap();
        commit_staged_pack(&root, SPLIT_ID, &staged).unwrap();
        assert_eq!(fs::read(target.join(SPLIT_FILE)).unwrap(), b"fresh-verified-stage");

        // Symlink target must be rejected without touching the linked folder.
        fs::remove_dir_all(&target).unwrap();
        let neighbor = root.join("neighbor");
        fs::create_dir_all(&neighbor).unwrap();
        fs::write(neighbor.join("keep.txt"), b"safe").unwrap();
        std::os::unix::fs::symlink(&neighbor, &target).unwrap();
        let staged2 = stage.join("second");
        fs::create_dir_all(&staged2).unwrap();
        assert!(commit_staged_pack(&root, SPLIT_ID, &staged2).is_err());
        assert_eq!(fs::read(neighbor.join("keep.txt")).unwrap(), b"safe");
        let _ = fs::remove_dir_all(&root);
    }
}
