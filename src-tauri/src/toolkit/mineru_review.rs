use super::MineruRefineResult;
use std::{fs, path::Path};

pub(super) fn read_original(path: &Path) -> Result<Option<String>, String> {
    if path.is_symlink() {
        return Err("底稿不可为链接".into());
    }
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("无法读取现有底稿：{e}")),
    }
}

// Bind the exact two inputs of the comparison, distinguishing an absent
// mirror from an existing empty one. No persistent state is needed.
pub(super) fn version(existing: Option<&str>, staged: &str) -> String {
    let prior = existing.map(|s| crate::sha256_hex(s.as_bytes())).unwrap_or_default();
    format!("{prior}:{}", crate::sha256_hex(staged.as_bytes()))
}

pub(super) fn stage(
    path: &Path,
    rel: &str,
    hash: &str,
    existing: Option<String>,
    text: &str,
) -> Result<MineruRefineResult, String> {
    let body = text.trim();
    if body.is_empty() || hash.is_empty() {
        return Err("未取得有效分稿正文或原件摘要，已保留原底稿".into());
    }
    let staged = format!("---\nsource: {rel}\ncontent_hash: {hash}\n---\n\n{body}");
    let review_version = version(existing.as_deref(), &staged);
    crate::m2::atomic_write_text(path, &staged)?;
    let char_count = body.chars().count();
    Ok(MineruRefineResult {
        ok: true,
        message: format!("本机 MinerU 分稿已生成（约 {char_count} 字），请并列核对后决定是否入卷"),
        char_count,
        engine: "mineru-local".to_string(),
        existing_text: existing.unwrap_or_default(),
        mineru_text: body.to_owned(),
        review_version,
    })
}

pub(super) fn checked_body(raw: &str, rel: &str, source: &Path, hash: &str) -> Result<String, String> {
    let (headers, body) = crate::m2::strip_markdown_frontmatter(raw)
        .ok_or("分稿元数据不完整或重复，请重新精修")?;
    let field = |key: &str| headers.get(key).map(String::as_str);
    if field("source") != Some(rel) {
        return Err("分稿来源与所选 PDF 不一致，请重新精修".into());
    }
    if hash.is_empty() || field("content_hash") != Some(hash) {
        return Err("原 PDF 内容已变更或分稿摘要不匹配，请重新精修".into());
    }
    for digest in ["sha256", "source_sha256"].into_iter().filter_map(field) {
        if !digest.eq_ignore_ascii_case(hash)
            && !digest.eq_ignore_ascii_case(&super::sha256_file(source)?) {
            return Err("分稿摘要冲突，请重新精修".into());
        }
    }
    let label = format!("<!-- Folion MinerU 复杂表格分稿（待律师确认入卷） | 来源: {rel} -->");
    let content = body.strip_prefix(&label).unwrap_or(&body).trim();
    if content.is_empty() {
        return Err("待采用分稿没有正文".into());
    }
    Ok(content.to_owned())
}
