use super::{sha256_file, DuplicateFileItem, DuplicateGroup};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

fn case_root(raw: &str) -> Result<PathBuf, String> {
    let root = crate::expand_tilde(raw);
    if !root.is_dir() {
        return Err("案件目录不存在或无法读取，请核对案件路径".into());
    }
    Ok(root)
}

fn collect(root: &Path, dir: &Path, by_size: &mut HashMap<u64, Vec<PathBuf>>) -> Result<(), String> {
    let failed = |err: std::io::Error| format!("案件目录未完整读取，查重已停止：{err}");
    for entry in fs::read_dir(dir).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let name = entry.file_name();
        let name = name.to_str().ok_or("文件名无法识别，未完成查重")?;
        if name.starts_with('.') || name.starts_with("~$") {
            continue;
        }
        let meta = entry.metadata().map_err(failed)?;
        let path = entry.path();
        if meta.is_dir() {
            collect(root, &path, by_size)?;
        } else if meta.is_file() {
            let rel = path.strip_prefix(root).map_err(|_| "查重路径不在本案内")?;
            by_size.entry(meta.len()).or_default().push(rel.to_owned());
        }
    }
    Ok(())
}

// Keep the original path spelling for the reader and open tabs, including
// cases opened through a directory alias. Do not follow links inside a case.
fn checked_file(root: &Path, rel: &Path) -> Result<PathBuf, String> {
    let mut path = root.to_owned();
    for component in rel.components() {
        let Component::Normal(name) = component else { return Err("文件路径异常".into()) };
        path.push(name);
        if path.is_symlink() {
            return Err("文件路径已变为链接，请重新查重".into());
        }
    }
    if !path.is_file() {
        return Err("文件已移动或无法读取，请重新查重".into());
    }
    Ok(path)
}

fn fingerprint(path: &Path, expected_size: u64) -> Result<String, String> {
    let metadata = || fs::symlink_metadata(path).map_err(|e| format!("读取文件状态失败：{e}"));
    let before = metadata()?;
    if !before.is_file() || before.len() != expected_size {
        return Err("文件已变动，请重新查重".into());
    }
    let hash = sha256_file(path).map_err(|e| format!("无法读取文件，查重未完成：{e}"))?;
    let after = metadata()?;
    if !after.is_file() || after.len() != expected_size || before.modified().ok() != after.modified().ok() {
        return Err("计算指纹时文件已变化，请重新查重".into());
    }
    Ok(hash)
}

pub(super) fn scan_case_duplicates_inner(case_path: String) -> Result<Vec<DuplicateGroup>, String> {
    let root = case_root(&case_path)?;
    let mut by_size = HashMap::new();
    collect(&root, &root, &mut by_size)?;
    let mut groups = Vec::new();
    for (size_bytes, paths) in by_size {
        if paths.len() < 2 { continue; }
        let mut matches: HashMap<String, Vec<DuplicateFileItem>> = HashMap::new();
        for rel in paths {
            let path = checked_file(&root, &rel)?;
            let hash = fingerprint(&path, size_bytes)?;
            let rel_path = rel.to_string_lossy().into_owned();
            matches.entry(hash).or_default().push(DuplicateFileItem {
                name: rel.file_name().unwrap_or_default().to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
                readonly: false,
                rel_path,
            });
        }
        for (hash, mut files) in matches {
            if files.len() < 2 { continue; }
            files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
            groups.push(DuplicateGroup { hash, size_bytes, files });
        }
    }
    let weight = |g: &DuplicateGroup| (g.size_bytes as u128) * (g.files.len() - 1) as u128;
    groups.sort_by(|a, b| weight(b).cmp(&weight(a)).then_with(|| a.files[0].rel_path.cmp(&b.files[0].rel_path)));
    Ok(groups)
}

pub(super) fn verify_pair(root: &Path, selected: &str, retained: &str, hash: &str, size: u64)
    -> Result<PathBuf, String>
{
    let target = checked_file(root, Path::new(selected))?;
    let keep = checked_file(root, Path::new(retained))?;
    let resolve = |p: &Path| p.canonicalize().map_err(|e| e.to_string());
    let base = resolve(root)?;
    let original = resolve(&target)?;
    let peer = resolve(&keep)?;
    if original == peer || !original.starts_with(&base) || !peer.starts_with(&base) {
        return Err("未找到本案内另一份独立的保留文件".into());
    }
    if fingerprint(&keep, size)? != hash || fingerprint(&target, size)? != hash ||
        resolve(&keep)? != peer || resolve(&target)? != original {
        return Err("查重后文件已变化，未移除文件，请重新查重".into());
    }
    Ok(original)
}

// Serialise the final check and Trash operation across native windows.
pub(super) fn trash_duplicate_inner(case_path: String, selected: String, retained: String,
                                    hash: String, size_bytes: u64) -> Result<(), String> {
    static MUTATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = MUTATION.lock().map_err(|_| "查重操作异常，请重新打开应用")?;
    let root = case_root(&case_path)?;
    let path = verify_pair(&root, &selected, &retained, &hash, size_bytes)?;
    crate::trash_case_item(case_path, path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    const COPY: &str = "工作稿/模拟乙.txt";
    const ORIGINAL: &str = "3.我方证据/0.原始材料/模拟甲.txt";

    fn pair() -> (PathBuf, String) {
        let root = crate::app_support_dir().unwrap().join(uuid::Uuid::new_v4().to_string());
        for rel in [COPY, ORIGINAL] {
            let path = root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"sample").unwrap();
        }
        let group = scan_case_duplicates_inner(root.display().to_string()).unwrap().pop().unwrap();
        assert_eq!(group.files.len(), 2);
        (root, group.hash)
    }

    // Only exercise the read-only preflight. No tests invoke Finder or the Trash.
    #[test]
    fn r16_requires_two_current_matches_and_a_writable_target() {
        let (root, hash) = pair();
        assert_eq!(verify_pair(&root, COPY, ORIGINAL, &hash, 6).unwrap(), root.join(COPY).canonicalize().unwrap());
        assert!(verify_pair(&root, ORIGINAL, COPY, &hash, 6).is_ok());
        assert!(verify_pair(&root, COPY, COPY, &hash, 6).is_err());
        assert!(verify_pair(&root, COPY, "已移动.txt", &hash, 6).is_err());
        assert!(verify_pair(&root, COPY, ORIGINAL, &hash, 7).is_err());
        assert!(verify_pair(&root, COPY, ORIGINAL, "old", 6).is_err());
        assert_eq!(fs::read(root.join(ORIGINAL)).unwrap(), b"sample");
        assert_eq!(fs::read(root.join(COPY)).unwrap(), b"sample");
    }

    #[test]
    fn r16_equal_size_changes_to_either_copy_invalidate_the_scan() {
        for rel in [ORIGINAL, COPY] {
            let (root, hash) = pair();
            fs::write(root.join(rel), b"edited").unwrap();
            assert!(verify_pair(&root, COPY, ORIGINAL, &hash, 6).is_err());
            assert_eq!(fs::read(root.join(rel)).unwrap(), b"edited");
        }
    }

    #[cfg(unix)]
    #[test]
    fn r16_respects_case_boundaries_and_deliberate_exclusions() {
        let (root, hash) = pair();
        for name in [".隐藏", "~$临时"] {
            fs::write(root.join(name), b"sample").unwrap();
        }
        std::os::unix::fs::symlink(root.join(COPY), root.join("别名")).unwrap();
        std::os::unix::fs::symlink(root.join("工作稿"), root.join("目录别名")).unwrap();
        let groups = scan_case_duplicates_inner(root.display().to_string()).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].files.len(), 2);
        for alias in ["别名","目录别名/模拟乙.txt","../其他案/甲","/"] {
            assert!(verify_pair(&root, alias, ORIGINAL, &hash, 6).is_err());
            assert!(verify_pair(&root, COPY, alias, &hash, 6).is_err());
        }
    }
}
