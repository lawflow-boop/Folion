// File operations use the actual filesystem permissions. Never infer them
// from a folder name, case status, or a legacy import inventory.
use crate::{expand_tilde, file_revision};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

pub(super) fn source(case: &str, file: &str) -> Result<(PathBuf, PathBuf), String> {
    let base = expand_tilde(case).canonicalize().map_err(|e| e.to_string())?;
    let raw = expand_tilde(file);
    if raw.is_symlink() {
        return Err("文件已变为链接，请刷新目录后重试".into());
    }
    let src = raw.canonicalize().map_err(|e| e.to_string())?;
    if src == base || !src.starts_with(&base) {
        return Err("目标必须是当前案件目录内的文件或子目录".into());
    }
    Ok((base, src))
}

// RENAME_EXCL prevents a file created after the initial check from being
// silently replaced. A collision requires a separate, version-bound choice.
#[cfg(target_os = "macos")]
pub(super) fn exclusive(src: &Path, dest: &Path) -> std::io::Result<()> {
    use std::ffi::{c_char, CString};
    use std::os::unix::ffi::OsStrExt;
    unsafe extern "C" {
        fn renamex_np(from: *const c_char, to: *const c_char, flags: u32) -> i32;
    }
    let from = CString::new(src.as_os_str().as_bytes())?;
    let to = CString::new(dest.as_os_str().as_bytes())?;
    const RENAME_EXCL: u32 = 4;
    // SAFETY: both null-terminated path buffers live through the call.
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_EXCL) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn exclusive(src: &Path, dest: &Path) -> std::io::Result<()> {
    if dest.try_exists()? || dest.is_symlink() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(src, dest)
}

pub(super) fn relocate(src: &Path, dest: &Path, expected: Option<&str>) -> Result<String, String> {
    if dest.starts_with(src) && dest != src {
        return Err("文件夹不能移入自身或下级目录".into());
    }
    let result = || Ok(dest.to_string_lossy().into_owned());
    let changed = "文件已变化，请刷新目录后重新操作";
    match fs::symlink_metadata(dest) {
        Ok(meta) => {
            if meta.is_symlink() { return Err("目标位置已有同名链接".into()); }
            if dest.canonicalize().map_err(|e| e.to_string())? == src {
                if expected.is_some() { return Err(changed.into()); }
                // macOS may resolve a case-only rename to the same entry.
                if src != dest { fs::rename(src, dest).map_err(|e| e.to_string())?; }
                return result();
            }
            let current = fs::symlink_metadata(src).map_err(|e| e.to_string())?;
            if !meta.is_file() || !current.is_file() {
                return Err("已有同名项目，请为文件夹选择其他名称".into());
            }
            if current.dev() == meta.dev() && current.ino() == meta.ino() {
                return Err("源和目标指向同一文件，请选择其他名称".into());
            }
            let versions = format!("{}:{}", file_revision(&current), file_revision(&meta));
            match expected {
                None => return Err(format!("FOLION_CONFLICT:{versions}")),
                Some(token) if token != versions => return Err(changed.into()),
                Some(_) => fs::rename(src, dest).map_err(|e| format!("替换失败：{e}"))?,
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if expected.is_some() { return Err(changed.into()); }
            exclusive(src, dest).map_err(|e| format!("无法改名或移动：{e}"))?;
        }
        Err(e) => return Err(e.to_string()),
    }
    result()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn u002_replacement_requires_both_current_versions() {
        let case = crate::app_support_dir().unwrap().join("模拟同名");
        fs::create_dir_all(&case).unwrap();
        let src = case.join("甲.txt");
        let dest = case.join("乙.txt");
        fs::write(&src, "new").unwrap();
        fs::write(&dest, "old").unwrap();
        let prompt = || relocate(&src, &dest, None).unwrap_err()
            .strip_prefix("FOLION_CONFLICT:").unwrap().to_owned();
        let token = prompt();
        assert_eq!(fs::read(&dest).unwrap(), b"old");
        fs::write(&dest, "changed").unwrap();
        assert!(relocate(&src, &dest, Some(&token)).is_err());
        let token = prompt();
        fs::write(&src, "latest").unwrap();
        assert!(relocate(&src, &dest, Some(&token)).is_err());
        assert_eq!(fs::read(&dest).unwrap(), b"changed");
        relocate(&src, &dest, Some(&prompt())).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"latest");
    }
}
