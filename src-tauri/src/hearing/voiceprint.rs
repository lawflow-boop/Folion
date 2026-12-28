use super::{voiceprint_file, StoredVoiceprint};
use std::{ffi::CString, fs};

#[cfg(target_os = "macos")]
extern "C" {
    fn folion_voice_save(id: *const std::ffi::c_char, bytes: *const u8, len: usize) -> i32;
    fn folion_voice_read(id: *const std::ffi::c_char, bytes: *mut u8, len: usize) -> i32;
    fn folion_voice_delete(id: *const std::ffi::c_char) -> i32;
}

fn reference(data: &str) -> Option<CString> {
    let item = serde_json::from_str::<serde_json::Value>(data).ok()?;
    let id = uuid::Uuid::parse_str(item.get("keychain")?.as_str()?).ok()?;
    CString::new(id.to_string()).ok()
}

pub(super) fn load() -> Result<(Option<StoredVoiceprint>, bool), String> {
    let data = match fs::read_to_string(voiceprint_file()?) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((None, false)),
        Err(_) => return Err("无法读取本机声纹记录".into()),
    };
    if let Some(id) = reference(&data) {
        #[cfg(target_os = "macos")]
        {
            let mut bytes = vec![0u8; 65536];
            // SAFETY: CString is NUL-terminated. The helper copies at most capacity bytes.
            let len = unsafe { folion_voice_read(id.as_ptr(), bytes.as_mut_ptr(), bytes.len()) };
            if len <= 0 { return Err("无法读取本机钥匙串中的声纹，请检查访问权限或重新录入".into()); }
            return serde_json::from_slice(&bytes[..len as usize]).map(|v| (Some(v), false))
                .map_err(|_| "钥匙串中的声纹格式异常".into());
        }
        #[cfg(not(target_os = "macos"))]
        return Err("需要 macOS 钥匙串".into());
    }
    serde_json::from_str(&data).map(|v| (Some(v), true)).map_err(|_| "旧版声纹格式异常".into())
}

#[cfg(target_os = "macos")]
fn remove_key(id: &CString) -> Result<(), String> {
    // SAFETY: only a validated UUID is passed, in the current bundle's service.
    if unsafe { folion_voice_delete(id.as_ptr()) } != 0 {
        return Err("未能移除旧声纹，请检查钥匙串权限".into());
    }
    Ok(())
}

fn clear_enrollment_labels() {
    let mut sessions = super::clusters_map().lock().unwrap_or_else(|e| e.into_inner());
    for speakers in sessions.values_mut() {
        speakers.retain(|c| c.cluster_id != "ours-vp");
    }
}

pub(super) static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[cfg(target_os = "macos")]
pub(super) fn save(voice: &StoredVoiceprint) -> Result<(), String> {
    let _guard = WRITE.lock().map_err(|_| "声纹保存忙，请重试")?;
    let path = voiceprint_file()?;
    let old = fs::read_to_string(&path).ok().and_then(|s| reference(&s));
    let key = uuid::Uuid::new_v4().to_string();
    let id = CString::new(key.clone()).map_err(|_| "无法创建声纹标识")?;
    let bytes = serde_json::to_vec(voice).map_err(|e| e.to_string())?;
    // SAFETY: both buffers remain alive for the entire synchronous copy.
    if unsafe { folion_voice_save(id.as_ptr(), bytes.as_ptr(), bytes.len()) } != 0 {
        return Err("写入 macOS 钥匙串失败，未保存本次声纹".into());
    }
    let marker = serde_json::json!({"keychain":key}).to_string();
    if let Err(e) = crate::m2::atomic_write_text(&path, &marker) {
        let _ = remove_key(&id);
        return Err(format!("保存声纹引用失败：{e}"));
    }
    clear_enrollment_labels();
    if let Some(previous) = old {
        remove_key(&previous).map_err(|_| "新声纹已保存，旧条目未能从钥匙串移除".to_string())?;
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub(super) fn save(_: &StoredVoiceprint) -> Result<(), String> {
    Err("录入声纹需要 macOS 钥匙串".into())
}

pub(super) fn delete() -> Result<(), String> {
    let _guard = WRITE.lock().map_err(|_| "声纹保存忙，请重试")?;
    let path = voiceprint_file()?;
    clear_enrollment_labels();
    if path.exists() {
        let data = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        if let Some(id) = reference(&data) { remove_key(&id)?; }
        fs::remove_file(path).map_err(|e| format!("删除声纹失败: {e}"))?;
    }
    Ok(())
}

#[test]
fn keychain_marker_requires_valid_identifier() {
    let key = uuid::Uuid::new_v4().to_string();
    let marker = serde_json::json!({"keychain": key}).to_string();
    assert_eq!(reference(&marker).unwrap().to_str().unwrap(), key);
    assert!(reference(r#"{"embedding":[0.1,0.2]}"#).is_none());
    assert!(reference(r#"{"keychain":"invalid"}"#).is_none());
}
