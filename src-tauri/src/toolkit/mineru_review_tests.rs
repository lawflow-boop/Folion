use super::*;

fn prepare(name: &str, rel: &str) -> (String, PathBuf, String, String) {
    let root = crate::app_support_dir().unwrap().join(name);
    fs::create_dir_all(&root).unwrap();
    let pdf = root.join(rel);
    fs::write(&pdf, b"fictional").unwrap();
    let id = crate::parse_case_agents(&root).unwrap().id;
    let case = root.display().to_string();
    let summary = crate::m2::sync_case_markdown_index_inner(id.clone(), case.clone(), None).unwrap();
    let staged = PathBuf::from(summary.md_dir)
        .join(crate::m2::canonical_md_filename(rel)).with_extension("mineru.md");
    (case, staged, crate::m2::file_content_hash(&pdf), id)
}

#[test]
fn r20_filename_separator_is_not_the_end_of_the_header() {
    let rel = "对账---摘要.pdf";
    let (case, staged, hash, id) = prepare("r20-name", rel);
    fs::write(&staged, format!("---\nsource: {rel}\ncontent_hash: {hash}\n---\n\n核对正文\n\n---\n\n次段")).unwrap();
    confirm(case, rel, &staged).unwrap();
    let doc = crate::m2::load_indexed_docs(&id).unwrap().remove(0);
    assert_eq!(doc.paragraphs, ["核对正文", "---", "次段"]);
}

#[test]
fn r20_mineru_cannot_adopt_a_comment_as_body() {
    let (case, staged, hash, _) = prepare("r20-empty", "表.pdf");
    fs::write(&staged, format!("---\nsource: 表.pdf\ncontent_hash: {hash}\n---\n\n<!-- Folion MinerU 复杂表格分稿（待律师确认入卷） | 来源: 表.pdf -->\n\n ")).unwrap();
    assert!(confirm(case, "表.pdf", &staged).is_err());
}

#[test]
fn r20_mineru_requires_intact_matching_headers() {
    let (case, staged, hash, id) = prepare("r20-meta", "表.pdf");
    for text in [
        format!("---\nsource: 表.pdf\ncontent_hash: {hash}\n未完结"),
        format!("---\nsource: 表.pdf\ncontent_hash: {hash}\nsha256: {}\n---\n冲突", "0".repeat(64)),
        format!("---\nsource: 旧表.pdf\nsource: 表.pdf\ncontent_hash: {hash}\n---\n冲突"),
        format!("---\nsource: 表.pdf\n---\ncontent_hash: {hash}\n正文中的字段"),
    ] {
        fs::write(&staged, text).unwrap();
        assert!(confirm(case.clone(), "表.pdf", &staged).is_err());
        assert!(crate::m2::load_indexed_docs(&id).unwrap()[0].paragraphs.is_empty());
    }
}

pub(super) fn confirm(case: String, rel: &str, staged: &Path) -> Result<String, String> {
    let target = staged.parent().unwrap().join(crate::m2::canonical_md_filename(rel));
    let original = mineru_review::read_original(&target)?;
    let token = mineru_review::version(original.as_deref(), &fs::read_to_string(staged).unwrap());
    adopt_mineru_draft_inner(case, rel.into(), &token)
}

#[test]
fn r20_confirmation_binds_both_full_texts_and_protects_the_existing_draft() {
    let rel = "表.pdf";
    let (case, staged, hash, id) = prepare("r20-version", rel);
    let target = staged.parent().unwrap().join(crate::m2::canonical_md_filename(rel));
    let old = format!("{}旧版末尾", "甲".repeat(12500));
    fs::write(&target, &old).unwrap();
    let text = format!("{}新版末尾", "乙".repeat(12500));
    let preview = mineru_review::stage(&staged, rel, &hash, Some(old.clone()), &text).unwrap();
    assert_eq!(preview.mineru_text, text);
    assert_eq!(preview.existing_text, old);
    let saved = fs::read_to_string(&staged).unwrap();
    assert!(mineru_review::stage(&staged, rel, &hash, None, "  \n").is_err());
    assert_eq!(fs::read_to_string(&staged).unwrap(), saved);
    let adopt = || adopt_mineru_draft_inner(case.clone(), rel.into(), &preview.review_version);
    fs::write(&staged, saved.replace("新版末尾", "另版末尾")).unwrap();
    assert!(adopt().is_err());
    assert_eq!(fs::read_to_string(&target).unwrap(), old);
    fs::write(&staged, saved).unwrap();
    fs::write(&target, "另一个窗口的修正").unwrap();
    assert!(adopt().is_err());
    assert_eq!(fs::read_to_string(&target).unwrap(), "另一个窗口的修正");
    fs::write(&target, old).unwrap();
    adopt().unwrap();
    assert_eq!(crate::m2::load_indexed_docs(&id).unwrap()[0].paragraphs, [text]);
    assert!(adopt().is_err());
}
