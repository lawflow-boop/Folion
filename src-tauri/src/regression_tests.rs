use super::*;
use std::time::Duration;

fn fixture(id: &str) -> PathBuf {
    let folder = app_support_dir().unwrap().join("fictional").join(id);
    fs::create_dir_all(&folder).unwrap();
    folder
}

fn bind_legacy(id: &str, folder: &Path) {
    let base = app_support_dir().unwrap();
    let _guard = identity_audit::lock_registry(&base).unwrap();
    let mut reg = identity_audit::load_registry(&base).unwrap();
    reg.insert(
        folder
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        id.to_string(),
    );
    identity_audit::save_map(&base, "case_registry.json", &reg).unwrap();
}

#[test]
fn older_tabular_history_blocks_legacy_path_reuse() {
    let id = "legacy-tab";
    let folder = fixture(id);
    save_case_tabular(
        id.into(),
        r#"{"version":2,"sheets":[{"name":"OldTestSheet"}]}"#.into(),
    )
    .unwrap();
    let file = app_support_dir().unwrap().join("tabular/legacy-tab.json");
    fs::File::open(file)
        .unwrap()
        .set_modified(dir_birth_time(&folder).unwrap() - Duration::from_secs(60))
        .unwrap();
    bind_legacy(id, &folder);
    let assigned = parse_case_agents(&folder).unwrap().id;
    let old = load_case_tabular(assigned.clone()).unwrap();
    assert_ne!(assigned, id);
    assert!(old.is_none());
}

#[test]
fn single_candidate_cannot_take_an_older_explicit_id() {
    let id = "legacy-index";
    let folder = fixture(id);
    fs::write(folder.join("AGENTS.md"), format!("- case_id: {id}\n")).unwrap();
    let idx = app_support_dir().unwrap().join("index").join(id);
    fs::create_dir_all(&idx).unwrap();
    fs::File::create(idx.join("index.json"))
        .unwrap()
        .set_modified(dir_birth_time(&folder).unwrap() - Duration::from_secs(60))
        .unwrap();
    bind_legacy(id, &folder);
    let assigned = parse_case_agents(&folder).unwrap().id;
    assert_ne!(assigned, id);
}

fn draft(folder: &Path, marker: &str) {
    let hash = m2::file_content_hash(&folder.join("scan.png"));
    fs::create_dir_all(folder.join(".clearfolio-md")).unwrap();
    let text = format!("---\nsource: scan.png\ncontent_hash: {hash}\nstatus: ocr_indexed\nsynced_at: 2026-12-26\n---\n\nReviewed text for test {marker}");
    fs::write(folder.join(".clearfolio-md/scan.png.md"), text).unwrap();
}

fn sync(id: &str, folder: &Path) -> m2::KnowledgeSummary {
    m2::sync_case_markdown_index_inner(id.into(), folder.to_string_lossy().into_owned(), None)
        .unwrap()
}

fn hits(id: &str, text: &str) -> usize {
    m2::search_case_knowledge(id.into(), text.into())
        .unwrap()
        .len()
}

#[test]
fn new_draft_replaces_pending_ocr_on_resync() {
    let id = "new-draft";
    let folder = fixture(id);
    fs::write(folder.join("scan.png"), b"fake-png").unwrap();
    assert_eq!(sync(id, &folder).pending_ocr_count, 1);
    draft(&folder, "NEW123");
    assert_eq!(sync(id, &folder).pending_ocr_count, 0);
    assert_eq!(hits(id, "NEW123"), 1);
}

#[test]
fn revised_draft_replaces_old_text_exactly_once() {
    let id = "changed-draft";
    let folder = fixture(id);
    fs::write(folder.join("scan.png"), b"fake-png").unwrap();
    draft(&folder, "OLD123");
    sync(id, &folder);
    assert_eq!(hits(id, "OLD123"), 1);
    draft(&folder, "NEW456");
    assert_eq!(sync(id, &folder).updated_count, 1);
    assert_eq!(sync(id, &folder).updated_count, 0);
    assert_eq!((hits(id, "OLD123"), hits(id, "NEW456")), (0, 1));
}

#[test]
fn flattened_draft_requires_matching_source() {
    let id = "alias";
    let folder = fixture(id);
    fs::create_dir_all(folder.join("a")).unwrap();
    fs::create_dir_all(folder.join(".clearfolio-md")).unwrap();
    fs::write(folder.join("a/b.png"), b"png-one").unwrap();
    fs::write(folder.join("a__b.png"), b"png-two").unwrap();
    fs::write(
        folder.join(".clearfolio-md/a__b.png.md"),
        "---\nsource: a/b.png\nstatus: ocr_indexed\n---\n\nReviewed text for ALIAS222",
    )
    .unwrap();
    sync(id, &folder);
    let hits = m2::search_case_knowledge(id.into(), "ALIAS222".into()).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].rel_path, "a/b.png");
}

fn pause() {
    std::thread::sleep(Duration::from_millis(35));
}

#[test]
fn registering_another_folder_cannot_mask_tabular_history() {
    let id = "old-tabular";
    let base = app_support_dir().unwrap();
    let old = base.join("roots/reused");
    fs::create_dir_all(&old).unwrap();
    bind_legacy(id, &old);
    save_case_tabular(
        id.into(),
        r#"{"version":2,"caseId":"old-tabular","activeSheetId":"s","sheets":[{"id":"s","name":"old-sheet","selectedRelPaths":[],"rows":[],"columns":[]}]}"#.into(),
    ).unwrap();
    pause();
    fs::rename(&old, base.join("roots/moved")).unwrap();
    fs::create_dir_all(&old).unwrap();
    pause();
    fs::create_dir_all(base.join("roots/unrelated")).unwrap();
    build_case_summary(&base.join("roots/unrelated")).unwrap();
    let new = build_case_summary(&old).unwrap();
    let table = load_case_tabular(new.id.clone()).unwrap();
    assert!(table.is_none());
}

#[test]
fn linked_copy_scanned_before_renamed_original_is_isolated() {
    let id = "linked-copy";
    let base = app_support_dir().unwrap();
    let orig = base.join("root1/orig");
    let other = base.join("root2/other");
    fs::create_dir_all(&orig).unwrap();
    let meta = format!("- case_id: {id}\n");
    fs::write(orig.join("AGENTS.md"), &meta).unwrap();
    fs::write(orig.join("records.txt"), "TEST-DATA-ONLY-IN-ORIGINAL").unwrap();
    bind_legacy(id, &orig);
    m2::sync_case_markdown_index_inner(id.into(), orig.to_string_lossy().into_owned(), None)
        .unwrap();
    pause();
    let moved = base.join("root1/moved");
    fs::rename(&orig, &moved).unwrap();
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("AGENTS.md"), &meta).unwrap();
    let copy_id = build_case_summary(&other).unwrap().id;
    let orig_id = build_case_summary(&moved).unwrap().id;
    let copy_hits = m2::search_case_knowledge(copy_id.clone(), "TEST-DATA-ONLY-IN-ORIGINAL".into())
        .unwrap()
        .len();
    assert_eq!(copy_hits, 0);
    assert_eq!(orig_id, id);
}

#[test]
fn case_only_alias_is_isolated_and_rebind_is_blocked() {
    let base = app_support_dir().unwrap();
    let mut ids = Vec::new();
    for name in ["FoLTest01", "foltest01"] {
        let path = base.join("root3").join(format!("item{}", ids.len()));
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("AGENTS.md"), format!("- case_id: {name}\n")).unwrap();
        ids.push(build_case_summary(&path).unwrap().id);
    }
    assert_ne!(ids[0], ids[1]);
    save_case_deliverables(ids[0].clone(), r#"{"items":{"test":"FIRST-ONLY"}}"#.into()).unwrap();
    let second = load_case_deliverables(ids[1].clone()).unwrap();
    assert!(second.is_none());
    assert_eq!(ids[0], "FoLTest01");
    assert_ne!(ids[1], "foltest01");
    assert!(identity_audit::rebind_case_identity_in(
        &base,
        "foltest01",
        &base.join("root3/item1").to_string_lossy(),
        true
    )
    .is_err());
}

#[test]
fn preexisting_aliases_are_reported_without_blocking_other_cases() {
    let base = app_support_dir().unwrap();
    let root = fixture("mixed-ids");
    fs::create_dir_all(root.join("independent")).unwrap();
    {
        let _guard = identity_audit::lock_registry(&base).unwrap();
        let mut inodes = identity_audit::load_inodes(&base).unwrap();
        let mut reg = identity_audit::load_registry(&base).unwrap();
        reg.insert(
            root.join("second-before-rename")
                .to_string_lossy()
                .into_owned(),
            "legacymix".into(),
        );
        for (name, id) in [("first", "LegacyMix"), ("second", "legacymix")] {
            let dir = root.join(name);
            fs::create_dir_all(&dir).unwrap();
            let inode = dir_inode_key(&dir).unwrap();
            inodes.inode_to_id.insert(inode.clone(), id.into());
            inodes.id_to_inode.insert(id.into(), inode);
            reg.insert(
                dir.canonicalize().unwrap().to_string_lossy().into_owned(),
                id.into(),
            );
        }
        identity_audit::save_map(&base, "case_registry.json", &reg).unwrap();
        identity_audit::save_map(&base, "case_inodes.json", &inodes).unwrap();
    }
    let cases = list_cases_inner(&root.to_string_lossy()).unwrap();
    assert_eq!(cases.len(), 1);
    assert_eq!(cases[0].name, "independent");
    let report =
        identity_audit::inspect_case_identity_audit_in(&base, &root.to_string_lossy(), &[])
            .unwrap();
    assert_eq!(
        report
            .issues
            .iter()
            .filter(|i| i.kind == "storage_alias")
            .count(),
        2
    );
    let second = root.join("second").to_string_lossy().into_owned();
    let preview = identity_audit::isolate_case_folder_identity_in(&base, &second, true).unwrap();
    assert!(!preview.applied);
    assert_eq!(list_cases_inner(&root.to_string_lossy()).unwrap().len(), 1);
    let applied = identity_audit::isolate_case_folder_identity_in(&base, &second, false).unwrap();
    assert!(applied.applied);
    let backup = fs::read_to_string(applied.backup_path.unwrap()).unwrap();
    assert!(backup.contains("second-before-rename"));
    let cases = list_cases_inner(&root.to_string_lossy()).unwrap();
    assert_eq!(cases.len(), 3);
    assert!(cases
        .iter()
        .any(|c| c.name == "first" && c.id == "LegacyMix"));
    assert!(cases
        .iter()
        .any(|c| c.name == "second" && c.id == applied.target_case_id));
    assert!(identity_audit::rebind_case_identity_in(
        &base,
        "LegacyMix",
        &root.join("first").to_string_lossy(),
        true
    )
    .is_ok());
}

#[test]
fn foreign_index_cannot_be_queried_or_rewritten() {
    let id = "wrong-index";
    let dir = fixture(id);
    fs::write(dir.join("test.txt"), "original-only-text").unwrap();
    sync(id, &dir);
    let file = app_support_dir()
        .unwrap()
        .join("index/wrong-index/index.json");
    let mut index: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    index["summary"]["caseId"] = "foreign".into();
    let bytes = serde_json::to_vec(&index).unwrap();
    fs::write(&file, &bytes).unwrap();
    assert!(m2::load_indexed_docs(id).is_err());
    assert!(m2::search_case_knowledge(id.into(), "original".into()).is_err());
    assert!(m2::sync_case_markdown_index_inner(
        id.into(),
        dir.to_string_lossy().into_owned(),
        None
    )
    .is_err());
    assert_eq!(fs::read(&file).unwrap(), bytes);
}

#[test]
fn matching_short_draft_is_reindexed_but_a_changed_source_is_not_reused() {
    let id = "short-draft";
    let root = fixture(id);
    let file = root.join("scan.png");
    fs::write(&file, "fictional scan").unwrap();
    draft(&root, "FIRST");
    sync(id, &root);
    let md = root.join(".clearfolio-md/scan.png.md");
    let hash = m2::file_content_hash(&file);
    fs::write(
        &md,
        format!("---\nsource: scan.png\ncontent_hash: {hash}\nstatus: ocr_indexed\n---\n短文123"),
    )
    .unwrap();
    sync(id, &root);
    assert_eq!(hits(id, "短文123"), 1);
    fs::write(&file, "different scan").unwrap();
    assert_eq!(sync(id, &root).pending_ocr_count, 1);
    assert_eq!(hits(id, "短文123"), 0);
}

#[test]
fn unlabelled_ambiguous_draft_is_never_adopted() {
    let root = fixture("ambiguous");
    fs::create_dir_all(root.join("a")).unwrap();
    fs::create_dir_all(root.join(".clearfolio-md")).unwrap();
    fs::write(root.join("a/b.png"), b"fake1").unwrap();
    fs::write(root.join("a__b.png"), b"fake2").unwrap();
    fs::write(
        root.join(".clearfolio-md/a__b.png.md"),
        "text without provenance",
    )
    .unwrap();
    assert_eq!(sync("ambiguous", &root).pending_ocr_count, 2);
}

#[test]
fn native_save_failures_propagate_and_leave_previous_data_intact() {
    let base = app_support_dir().unwrap();
    for kind in ["tabular", "deliverables"] {
        let target = base.join(kind).join("native-failure.json");
        fs::create_dir_all(&target).unwrap();
        let sentinel = target.join("original");
        fs::write(&sentinel, "intact").unwrap();
        let result = if kind == "tabular" {
            save_case_tabular("native-failure".into(), "{}".into())
        } else {
            save_case_deliverables("native-failure".into(), "{}".into())
        };
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(sentinel).unwrap(), "intact");
    }
}

#[test]
fn reviewed_mirror_survives_sync_and_source_replacement() {
    let id = "reviewed-mirror";
    let folder = fixture(id);
    let original = folder.join("record.txt");
    fs::write(&original, "original RAW111").unwrap();
    let mirror =
        PathBuf::from(sync(id, &folder).md_dir).join(m2::canonical_md_filename("record.txt"));
    let edited = fs::read_to_string(&mirror)
        .unwrap()
        .replace("status: indexed", "status: reviewed")
        .replace("RAW111", "REVIEW222");
    fs::write(&mirror, &edited).unwrap();
    assert_eq!(sync(id, &folder).updated_count, 1);
    assert_eq!(sync(id, &folder).updated_count, 0);
    assert_eq!((hits(id, "REVIEW222"), hits(id, "RAW111")), (1, 0));
    assert_eq!(fs::read_to_string(&mirror).unwrap(), edited);
    fs::write(&original, "changed NEW333").unwrap();
    sync(id, &folder);
    assert_eq!(sync(id, &folder).updated_count, 0);
    assert_eq!((hits(id, "REVIEW222"), hits(id, "NEW333")), (0, 1));
    assert_eq!(fs::read_to_string(&mirror).unwrap(), edited);
}

#[test]
fn weak_legacy_sidecar_cannot_displace_matching_ocr() {
    let id = "ocr-priority";
    let folder = fixture(id);
    let original = folder.join("scan.png");
    fs::write(&original, "fictional image").unwrap();
    let mirror =
        PathBuf::from(sync(id, &folder).md_dir).join(m2::canonical_md_filename("scan.png"));
    let hash = m2::file_content_hash(&original);
    let verified = format!("---\nsource: scan.png\ncontent_hash: {hash}\nstatus: ocr_indexed\n---\n\nVerified OCR FRESH999");
    fs::write(&mirror, &verified).unwrap();
    sync(id, &folder);
    let side = folder.join("材料文本/scan.png.md");
    fs::create_dir_all(side.parent().unwrap()).unwrap();
    fs::write(
        &side,
        "---\nsource: scan.png\nstatus: ocr_indexed\n---\n\nUnverified legacy content STALE111",
    )
    .unwrap();
    fs::File::open(&side)
        .unwrap()
        .set_modified(original.metadata().unwrap().modified().unwrap() - Duration::from_secs(1))
        .unwrap();
    assert_eq!(sync(id, &folder).updated_count, 0);
    assert_eq!((hits(id, "FRESH999"), hits(id, "STALE111")), (1, 0));
    assert_eq!(fs::read_to_string(mirror).unwrap(), verified);
}

#[test]
fn truncated_index_is_backed_up_and_rebuilt_only_by_sync() {
    let id = "recover-index";
    let folder = fixture(id);
    fs::write(folder.join("record.txt"), "fictional text UNIQUE123").unwrap();
    sync(id, &folder);
    let dir = app_support_dir().unwrap().join("index").join(id);
    let file = dir.join("index.json");
    let bad = br#"{"summary":"#;
    fs::write(&file, bad).unwrap();
    assert!(m2::load_indexed_docs(id).is_err());
    assert_eq!(fs::read(&file).unwrap(), bad);
    sync(id, &folder);
    assert_eq!(hits(id, "UNIQUE123"), 1);
    assert_eq!(sync(id, &folder).updated_count, 0);
    let backups: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "bak"))
        .collect();
    assert_eq!(backups.len(), 1);
    assert_eq!(fs::read(&backups[0]).unwrap(), bad);
    let foreign = br#"{"summary":{"caseId":"other","docs":"#;
    fs::write(&file, foreign).unwrap();
    assert!(m2::sync_case_markdown_index_inner(
        id.into(),
        folder.to_string_lossy().into_owned(),
        None
    )
    .is_err());
    assert_eq!(fs::read(&file).unwrap(), foreign);
}

#[test]
fn folder_creation_rechecks_physical_parent() {
    use std::os::unix::fs::symlink;
    let root = fixture("folder-boundary");
    let protected = root.join("3.我方证据/0.原始材料");
    fs::create_dir_all(&protected).unwrap();
    let external = fixture("separate-folder");
    for (name, dir) in [("external", external)] {
        symlink(&dir, root.join(name)).unwrap();
        assert!(create_case_folder(root.display().to_string(), Some(name.into()), "new".into()).is_err());
        assert!(!dir.join("new").exists());
    }
    assert!(create_case_folder(root.display().to_string(), Some("3.我方证据/0.原始材料".into()), "new".into()).is_ok());
    assert!(create_case_folder(root.display().to_string(), None, "工作稿".into()).is_ok());
}

#[test]
fn single_summary_failure_does_not_hide_independent_cases() {
    let root = fixture("list-case-errors");
    for name in ["unavailable", "independent-case"] {
        fs::create_dir_all(root.join(name)).unwrap();
    }
    let list = enumerate_with(&root.to_string_lossy(), |dir| {
        if dir.ends_with("unavailable") {
            return Err("模拟读取失败".into());
        }
        build_case_summary(dir)
    }).unwrap();
    assert!(list.skipped >= 1);
    assert!(list.cases.iter().any(|case| case.name == "independent-case"));
    assert!(!list.cases.iter().any(|case| case.name == "unavailable"));
}

#[test]
fn metadata_and_reimport_use_primary_case() {
    // Linked cases are global to a process. Don't change other tests' case listings.
    if std::env::var_os("FOLION_VISIBILITY_CHILD").is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .env("FOLION_VISIBILITY_CHILD", "1")
            .args(["--exact", "regression_tests::metadata_and_reimport_use_primary_case"])
            .status().unwrap();
        assert!(status.success());
        return;
    }
    let mut initial = get_workspace_config().unwrap();
    assert!(!initial.initialized && initial.root_dir.is_empty());
    initial.initialized = true;
    save_workspace_config(initial).unwrap();
    assert!(get_workspace_config().unwrap().root_dir.is_empty());
    assert!(list_cases_inner("").unwrap().is_empty());
    let single = fixture("仅关联的本地案件");
    // This test runs in its own process. A damaged list must not become
    // an empty list on startup or be overwritten by the next user action.
    let links = linked_cases_path().unwrap();
    let hidden = hidden_cases_path().unwrap();
    for path in [&links, &hidden] {
        fs::write(path, b"[").unwrap();
        assert!(list_cases_inner("").is_err());
        assert!(tauri::async_runtime::block_on(m2::link_case_folder(
            String::new(), single.display().to_string(), Vec::new()
        )).is_err());
        assert_eq!(fs::read(path).unwrap(), b"[");
        fs::write(path, b"[]").unwrap();
        assert_eq!(fs::read(&links).unwrap(), b"[]");
    }
    let unavailable = fixture("挂载盘").join("离线目录");
    save_linked_cases(&[unavailable.display().to_string()]).unwrap();
    assert_eq!(enumerate_cases("").unwrap().skipped, 1);
    save_linked_cases(&[]).unwrap();
    let chosen = single.display().to_string();
    let doc = single.join("原文.txt");
    fs::write(&doc, "虚构内容").unwrap();
    assert!(preview_path(&doc.display().to_string()).is_err());
    let linked = tauri::async_runtime::block_on(m2::link_case_folder(
        String::new(), chosen.clone(), Vec::new()
    )).unwrap();
    assert_eq!(list_cases_inner("").unwrap()[0].id, linked.id);
    assert_eq!(preview_path(&doc.display().to_string()).unwrap(), doc.canonicalize().unwrap());
    assert!(m2::list_temp_files(String::new()).unwrap().is_empty());
    let staged = m2::ingest_file_to_temp(String::new(), doc.display().to_string()).unwrap();
    assert!(Path::new(&staged.path).starts_with(app_support_dir().unwrap().canonicalize().unwrap()));
    assert_eq!(m2::list_temp_files(String::new()).unwrap().len(), 1);
    assert_eq!(list_cases_inner("").unwrap().len(), 1);
    trash_case(String::new(), chosen, false).unwrap();
    assert!(list_cases_inner("").unwrap().is_empty());
    assert!(preview_path(&doc.display().to_string()).is_err());
    assert_eq!(fs::read_to_string(doc).unwrap(), "虚构内容");
    let root = fixture("visibility-roundtrip");
    // A picked folder is the whole case, even when it is empty or outside the root.
    let base = root.display().to_string();
    let picked = fixture("外部任意案件");
    let open_folder = |dir: &Path, sources: Vec<String>| tauri::async_runtime::block_on(
        m2::link_case_folder(base.clone(), dir.display().to_string(), sources)
    );
    assert!(open_folder(&root, vec![]).is_err());
    let empty = open_folder(&picked, vec![]).unwrap();
    assert_eq!(empty.file_count, 0);
    assert_eq!(picked.read_dir().unwrap().count(), 0);
    let note = picked.join("原有材料.txt");
    fs::write(&note, "原始记录").unwrap();
    assert!(open_folder(&note, vec![]).is_err());
    let existing = open_folder(&picked, vec![note.display().to_string()]).unwrap();
    assert_eq!(existing.id, empty.id);
    assert_eq!(list_cases_inner(&base).unwrap().iter().filter(|c| c.id == existing.id).count(), 1);
    assert_eq!(picked.read_dir().unwrap().count(), 1);
    let src = root.join("原有材料.txt");
    fs::write(&src, "追加材料").unwrap();
    let updated = open_folder(&picked, vec![src.display().to_string()]).unwrap();
    assert_eq!(updated.file_count, 2);
    assert_eq!(fs::read_to_string(&note).unwrap(), "原始记录");
    assert_eq!(fs::read_to_string(picked.join("原有材料-1.txt")).unwrap(), "追加材料");
    assert!(!picked.join("AGENTS.md").exists());
    let folder = root.join("demo");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("AGENTS.md"), "## 案件基础信息\n- 案号: 主案\n- 审理机构: 甲\n## 历史程序\n- 案号: 旧案\n- 审理机构: 乙").unwrap();
    let raw = folder.display().to_string();
    trash_case(base.clone(), raw.clone(), false).unwrap();
    let case = m2::import_as_new_case(base.clone(), vec![raw.clone()], "demo".into()).unwrap();
    assert!(list_cases_inner(&base).unwrap().iter().any(|c| c.id == case.id));
    assert_eq!((case.case_number.as_str(), case.court.as_str()), ("主案", "甲"));
    let alias = root.join("_alias");
    std::os::unix::fs::symlink(&folder, &alias).unwrap();
    let input = alias.join("AGENTS.md").display().to_string();
    let view = tauri::async_runtime::block_on(read_file_text(input.clone())).unwrap();
    assert_eq!(view.path, input);
    fs::write(folder.join("image.png"), b"demo").unwrap();
    let image = alias.join("image.png").display().to_string();
    let view = tauri::async_runtime::block_on(m3::read_file_binary_data_url(image.clone())).unwrap();
    assert_eq!(serde_json::to_value(view).unwrap()["path"], image);
    assert!(rename_case_file(raw.clone(), input, "bad\\name".into(), None).is_err());
    let create = |name: &str| create_case(CreateCaseReq {
        root_dir: base.clone(), name: name.into(), stage: "一审".into(),
        role: "原告".into(), folders: vec![], template_label: None,
    });
    assert!(create(".").is_err());
    assert!(create("bad\\name").is_err());
    let recreated = root.join("recreated").display().to_string();
    save_hidden_cases(&[recreated.clone()]).unwrap();
    create("recreated").unwrap();
    assert!(!load_hidden_cases().unwrap().contains(&recreated));
    let outside = root.join("outside.txt");
    fs::write(&outside, "external fixture").unwrap();
    let escape = folder.join("external.txt");
    std::os::unix::fs::symlink(outside, &escape).unwrap();
    assert!(preview_path(&escape.display().to_string()).is_err());
}

#[test]
fn dropped_batch_never_reports_success_for_only_the_remaining_files() {
    let root = fixture("qa-drop-batch");
    let source = root.join("来源");
    let target = root.join("既有案");
    fs::create_dir_all(&source).unwrap();
    fs::create_dir_all(&target).unwrap();
    let path = |p: &Path| p.to_string_lossy().into_owned();
    let valid = source.join("模拟证据.txt");
    fs::write(&valid, "样本").unwrap();
    let missing = path(&source.join("未同步.txt"));
    let inputs = vec![path(&valid), missing.clone()];
    let inspect = m2::inspect_dropped_paths(inputs.clone()).is_err();
    let new = m2::import_as_new_case(path(&root), inputs.clone(), "新案".into()).is_err();
    let temp = m2::import_into_temp_area(path(&root), inputs.clone()).is_err();
    let existing = tauri::async_runtime::block_on(m2::import_into_existing_case(
        inputs, path(&target), Some("材料".into()),
    )).is_err();
    assert_eq!([inspect, new, temp, existing], [true; 4]);
    assert!(!root.join("新案").exists());
    assert!(!target.join("材料").exists());
    assert!(!root.join("_临时文件区").exists());
    assert!(m2::import_as_new_case(path(&root), vec![missing], "空案".into()).is_err());
    assert!(m2::import_into_temp_area(path(&root), vec![]).is_err());
    let paths = vec![path(&valid)];
    assert_eq!(m2::inspect_dropped_paths(paths.clone()).unwrap().len(), 1);
    let created = m2::import_as_new_case(path(&root), paths.clone(), "新案".into()).unwrap();
    assert_eq!(fs::read_to_string(Path::new(&created.path).join("模拟证据.txt")).unwrap(), "样本");
    assert_eq!(m2::import_into_temp_area(path(&root), paths.clone()).unwrap().len(), 1);
    for _ in 0..2 {
        assert_eq!(tauri::async_runtime::block_on(m2::import_into_existing_case(
            paths.clone(), path(&target), None,
        )).unwrap(), 1);
    }
    for file in [&valid, &target.join("模拟证据.txt"), &target.join("模拟证据-1.txt")] {
        assert_eq!(fs::read_to_string(file).unwrap(), "样本");
    }
}

fn indexed_search_fixture(id: &str, count: usize) -> m2::CaseRefInput {
    let folder = fixture(id);
    let lines = (0..count)
        .map(|i| format!("虚构检索记录 {i} 合同 确认"))
        .collect::<Vec<_>>().join("\n\n");
    fs::write(folder.join("检索.txt"), lines).unwrap();
    sync(id, &folder);
    m2::CaseRefInput { id: id.into(), name: id.into() }
}

#[test]
fn r12_single_case_returns_matches_after_paragraph_thirty() {
    let case = indexed_search_fixture("r12-one", 41);
    let found = m2::search_case_knowledge(case.id, "合同 确认".into()).unwrap();
    assert_eq!(found.len(), 41);
    assert_eq!(found.last().unwrap().para_index, 40);
}

#[test]
fn r12_global_returns_matches_after_twenty_five_and_from_following_case() {
    let a = indexed_search_fixture("r12-first", 41);
    let b = indexed_search_fixture("r12-second", 2);
    let found = m2::search_all_cases_knowledge(vec![a,b], "确认 合同".into()).unwrap();
    assert_eq!(found.len(), 43);
    assert_eq!(found.last().unwrap().case_id, "r12-second");
}

#[test]
fn r12_unreadable_global_index_is_not_an_empty_result() {
    let a = indexed_search_fixture("r12-broken", 1);
    let file = app_support_dir().unwrap().join("index/r12-broken/index.json");
    fs::write(&file, b"{invalid").unwrap();
    assert!(m2::search_all_cases_knowledge(vec![a], "合同".into()).is_err());
    assert_eq!(fs::read(file).unwrap(), b"{invalid");
}

#[test]
fn r12_partial_search_keeps_good_hits_and_counts_unreadable_and_missing() {
    let a = indexed_search_fixture("r12-readable", 2);
    let b = indexed_search_fixture("r12-damaged", 1);
    let c = m2::CaseRefInput { id:"r12-missing".into(), name:"未建索引".into() };
    let file = app_support_dir().unwrap().join("index/r12-damaged/index.json");
    fs::write(&file,b"{invalid").unwrap();
    let report = m2::search_all_cases_report(vec![b,c,a], "确认".into()).unwrap();
    assert_eq!((report.hits.len(),report.unreadable,report.missing),(2,1,1));
    assert!(report.hits.iter().all(|x| x.case_id=="r12-readable"));
    assert_eq!(fs::read(file).unwrap(), b"{invalid");
}

#[test]
fn r12_search_respects_aggregate_limit_and_unicode_excerpt() {
    let a = indexed_search_fixture("r12-limit", 508);
    let result = m2::search_case_knowledge(a.id.clone(), "确认".into()).unwrap();
    assert_eq!(result.len(),500);
    let all=m2::search_all_cases_knowledge(vec![a],"确认".into()).unwrap();
    assert_eq!(all.len(),500);
    let id="r12-unicode";
    let dir=fixture(id);
    fs::write(dir.join("note.txt"), format!("{} 核对Z", "İ".repeat(120))).unwrap();
    sync(id,&dir);
    let result=m2::search_case_knowledge(id.into(),"核对z".into()).unwrap();
    assert!(result[0].snippet.contains("核对Z"));
}

#[test]
fn r18_regular_file_cannot_be_opened_as_an_empty_folder() {
    let file = fixture("r18-invalid").join("不是目录.txt");
    fs::write(&file, "synthetic").unwrap();
    assert!(tauri::async_runtime::block_on(crate::read_case_tree(file.display().to_string())).is_err());
}

#[cfg(unix)]
#[test]
fn r18_partial_tree_read_cannot_be_published_as_complete() {
    use std::os::unix::fs::PermissionsExt;
    let root = fixture("r18-tree");
    let nested = root.join("暂不可读");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("样本.txt"), "example").unwrap();
    fs::write(root.join("仍可读.txt"), "control").unwrap();
    fs::set_permissions(&nested, fs::Permissions::from_mode(0)).unwrap();
    let inaccessible = fs::read_dir(&nested).is_err();
    let scan = || tauri::async_runtime::block_on(crate::read_case_tree(root.display().to_string()));
    let result = scan();
    fs::set_permissions(&nested, fs::Permissions::from_mode(0o700)).unwrap();
    if inaccessible { assert!(result.is_err()); }
    let recovered = scan().unwrap();
    assert!(recovered.iter().any(|n| n.name == "仍可读.txt"));
    assert!(recovered.iter().any(|n| n.name == "暂不可读" && n.children.len() == 1));
}

#[test]
fn r19_preserved_timestamp_replacement_changes_the_file_version() {
    let root = fixture("r19-stamp");
    let path = root.join("dummy.txt");
    let stamp = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
    let snapshot = || {
        let nodes = tauri::async_runtime::block_on(crate::read_case_tree(root.display().to_string())).unwrap();
        serde_json::to_value(&nodes[0]).unwrap()
    };
    let put = |data: &str| {
        fs::write(&path, data).unwrap();
        fs::File::options().write(true).open(&path).unwrap().set_modified(stamp).unwrap();
        snapshot()
    };
    let a = put("AAA");
    assert_eq!(a, snapshot());
    pause();
    let b = put("BBB");
    assert_eq!(a["size"], b["size"]);
    assert_eq!(a["modifiedMs"], b["modifiedMs"]);
    assert_ne!(a["fileRevision"], b["fileRevision"]);
    assert_eq!(b, snapshot());
}

#[cfg(unix)]
#[test]
fn r19_incomplete_sync_preserves_searchable_index_and_overview() {
    use std::os::unix::fs::PermissionsExt;
    for (suffix, block_dir) in [("folder",true),("file",false)] {
        let id = format!("r19-permissions-{suffix}");
        let root = fixture(&id);
        let folder = root.join("模拟");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("记录.txt");
        fs::write(&file, "R19INDEXED").unwrap();
        let summary = sync(&id,&root);
        let index = app_support_dir().unwrap().join("index").join(&id).join("index.json");
        let overview = Path::new(&summary.md_dir).join("_案件全貌索引.md");
        let previous = (fs::read(&index).unwrap(),fs::read(&overview).unwrap());
        let blocked = if block_dir {&folder} else {&file};
        let permissions = fs::metadata(blocked).unwrap().permissions();
        fs::set_permissions(blocked,fs::Permissions::from_mode(0)).unwrap();
        let inaccessible = fs::File::open(&file).is_err();
        let result = m2::sync_case_markdown_index_inner(id.clone(),root.display().to_string(),None);
        fs::set_permissions(blocked,permissions).unwrap();
        if inaccessible {
            assert!(result.is_err(),"{suffix} unreadable");
            assert_eq!(previous,(fs::read(&index).unwrap(),fs::read(&overview).unwrap()));
        }
        assert_eq!(hits(&id,"R19INDEXED"),1);
        fs::write(&file,"R19RECOVERED").unwrap();
        sync(&id,&root);
        assert_eq!(hits(&id,"R19RECOVERED"),1);
    }
}

#[test]
fn r19_sync_reuses_verified_full_digest_without_losing_trailing_digits() {
    let id = "r19-fullhash";
    let root = fixture(id);
    let file = root.join("scan.png");
    fs::write(&file,b"fictional image bytes").unwrap();
    let hash = crate::toolkit::sha256_file(&file).unwrap();
    let draft = root.join("scan.png.md");
    let wrong = format!("{}{}", &hash[..16], "0".repeat(48));
    assert_ne!(wrong,hash);
    for (key,declared,expected) in [
        ("sha256",wrong,0),
        ("source_sha256",hash.to_uppercase(),1),
        ("content_hash",hash.clone(),1),
        ("content_hash",hash[..16].to_string(),1),
    ] {
        let text = format!("---\nsource: scan.png\n{key}: {declared}\nstatus: reviewed\n---\n\nR19DRAFT");
        fs::write(&draft,&text).unwrap();
        sync(id,&root);
        assert_eq!(hits(id,"R19DRAFT"),expected,"{key}");
        assert_eq!(fs::read_to_string(&draft).unwrap(),text);
    }
}

#[test]
fn r19_reuse_never_accepts_conflicting_draft_hashes() {
    let id = "r19-conflict";
    let root = fixture(id);
    let file = root.join("scan.png");
    fs::write(&file,b"new original").unwrap();
    let text = format!("---\nsource: scan.png\ncontent_hash: {}\nsha256: {}\nstatus: reviewed\n---\n\nR19WRONG",
        m2::file_content_hash(&file),crate::sha256_hex(b"old original"));
    fs::write(root.join("scan.png.md"), text).unwrap();
    sync(id,&root);
    assert_eq!(hits(id,"R19WRONG"),0);
}

#[test]
fn r19_search_keeps_user_headings_and_windows_paragraphs_across_syncs() {
    let id = "r19-headings";
    let root = fixture(id);
    fs::write(root.join("记录.md"),"# R19HEADER\r\n\r\nR19FIRST\r\n\r\nR19SECOND").unwrap();
    for _ in 0..2 {
        sync(id,&root);
        assert_eq!(hits(id,"R19HEADER"),1);
        assert_eq!(hits(id,"R19FIRST R19SECOND"),0);
        assert_eq!(hits(id,"R19FIRST"),1);
    }
    assert_eq!(sync(id,&root).updated_count,0);
}

#[test]
fn r19_generated_filename_is_not_an_extra_source_paragraph() {
    let id = "r19-generated-heading";
    let root = fixture(id);
    fs::write(root.join("R19FILENAME.txt"),"R19BODY").unwrap();
    for _ in 0..2 {
        sync(id,&root);
        assert_eq!(hits(id,"R19FILENAME"),0);
        assert_eq!(hits(id,"R19BODY"),1);
    }
}

#[test]
fn r19_blank_text_is_not_counted_as_searchable_content() {
    let id = "r19-blank";
    let root = fixture(id);
    fs::write(root.join("控制.txt"),"有效正文").unwrap();
    fs::write(root.join("空白.txt")," \t\n\n").unwrap();
    assert_eq!(sync(id,&root).indexed_count,1);
    assert_eq!(hits(id,"有效正文"),1);
}

#[test]
fn r19_old_blank_mirror_does_not_invent_searchable_text() {
    let id = "r19-old-blank";
    let root = fixture(id);
    let file = root.join("R19EMPTY.txt");
    fs::write(&file, "   \n").unwrap();
    let summary = sync(id, &root);
    let mirror = Path::new(&summary.md_dir).join(m2::canonical_md_filename("R19EMPTY.txt"));
    fs::write(mirror, format!(
        "---\nsource: R19EMPTY.txt\ncontent_hash: {}\nstatus: indexed\n---\n\n# R19EMPTY.txt\n\n   \n",
        m2::file_content_hash(&file),
    )).unwrap();
    assert_eq!(sync(id, &root).indexed_count, 0);
    assert_eq!(hits(id, "R19EMPTY"), 0);
}

#[test]
fn r20_compact_markers_keep_search_results_on_their_own_page() {
    let id = "r20-pages";
    let root = fixture(id);
    fs::write(root.join("稿.md"), "[第1页]\n甲样本\n[第2页]\n乙样本\n\n乙续文").unwrap();
    for _ in 0..2 {
        sync(id, &root);
        let page = |term: &str| m2::search_case_knowledge(id.into(), term.into()).unwrap()[0].page;
        assert_eq!(page("甲样本"), Some(1));
        assert_eq!(page("乙样本"), Some(2));
        assert_eq!(page("乙续文"), Some(2));
        assert_eq!(hits(id, "甲样本 乙样本"), 0);
    }
}

#[test]
fn r20_quoted_page_in_a_sentence_does_not_merge_unrelated_paragraphs() {
    assert_eq!(m2::split_indexed_paragraphs("请见[第 2 页]附件\n\n另段"), ["请见[第 2 页]附件", "另段"]);
}

#[test]
fn r20_space_only_lines_and_classic_mac_newlines_separate_paragraphs() {
    for sep in ["\r\n  \r\n", "\n\t\n", "\r\r"] {
        assert_eq!(m2::split_indexed_paragraphs(&format!("上段{sep}下段")), ["上段", "下段"]);
    }
}

#[test]
fn r20_invalid_frontmatter_is_not_a_hashless_legacy_draft() {
    let id = "r20-incomplete";
    let root = fixture(id);
    fs::write(root.join("scan.png"), "fictional").unwrap();
    let draft = root.join("scan.png.md");
    for closing in ["", "---invalid\n"] {
        fs::write(&draft, format!("---\nsource: other.png\ncontent_hash: 0000000000000000\n{closing}R20INVALID")).unwrap();
        sync(id, &root);
        assert_eq!(hits(id, "R20INVALID"), 0);
    }
    fs::write(draft, "R20LEGACY text without metadata").unwrap();
    sync(id, &root);
    assert_eq!(hits(id, "R20LEGACY"), 1);
}

#[test]
fn r20_duplicate_source_or_digest_does_not_hide_a_mismatch() {
    let id = "r20-duplicate-header";
    let root = fixture(id);
    let source = root.join("scan.png");
    fs::write(&source, "fictional").unwrap();
    let hash = m2::file_content_hash(&source);
    for key in ["source: other.png","content_hash: 0000000000000000"] {
        fs::write(root.join("scan.png.md"), format!("---\n{key}\nsource: scan.png\ncontent_hash: {hash}\n---\nR20WRONG")).unwrap();
        sync(id, &root);
        assert_eq!(hits(id, "R20WRONG"), 0);
    }
}


#[test]
fn u002_import_permissions_follow_filesystem() {
    if std::env::var_os("FOLION_U002_CHILD").is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .env("FOLION_U002_CHILD", "1")
            .args(["--exact", "regression_tests::u002_import_permissions_follow_filesystem"])
            .status().unwrap();
        assert!(status.success());
        return;
    }
    use std::os::unix::fs::MetadataExt;
    let root = fixture("u002").canonicalize().unwrap();
    let base = root.join("模拟案");
    let dir = base.join("蓝 盒/2024");
    let target = base.join("3.我方证据/0.原始材料");
    fs::create_dir_all(&dir).unwrap();
    fs::create_dir_all(&target).unwrap();
    let original = dir.join("A.txt");
    fs::write(&original, b"sample").unwrap();
    fs::write(base.join("B.txt"), b"sample").unwrap();
    let raw = |p: &Path| p.display().to_string();
    let case = m2::import_as_new_case(raw(&root), vec![raw(&base)], "demo".into()).unwrap();
    let m = base.metadata().unwrap();
    let legacy = app_support_dir().unwrap().join("originals").join(format!("{}-{}.json", m.dev(), m.ino()));
    assert!(!legacy.exists());
    fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    fs::write(&legacy, "{invalid").unwrap();
    let tree = tauri::async_runtime::block_on(read_case_tree(case.path.clone())).unwrap();
    assert!(tree.iter().all(|node| !node.readonly));
    let groups = tauri::async_runtime::block_on(toolkit::scan_case_duplicates(raw(&base))).unwrap();
    assert!(groups[0].files.iter().all(|f| !f.readonly));
    let renamed = rename_case_file(raw(&base), raw(&original), "原件_修订.txt".into(), None).unwrap();
    let moved = move_case_file(raw(&base), renamed, raw(&target), None).unwrap();
    assert_eq!(fs::read(&moved).unwrap(), b"sample");
    let sub = create_case_folder(raw(&base), Some("3.我方证据/0.原始材料".into()), "内层".into()).unwrap();
    move_case_file(raw(&base), moved, sub, None).unwrap();
    let changed = rename_case_file(raw(&base), raw(&base.join("3.我方证据")), "材料".into(), None).unwrap();
    let nested = move_case_file(raw(&base), changed, raw(&dir), None).unwrap();
    assert!(Path::new(&nested).join("0.原始材料/内层/原件_修订.txt").exists());
    assert_eq!(fs::read_to_string(&legacy).unwrap(), "{invalid");
    assert!(rename_case_file(raw(&base), raw(&base), "越界".into(), None).is_err());
    assert!(move_case_file(raw(&base), raw(&dir), nested, None).is_err());
    assert!(move_case_file(raw(&base), raw(&base.join("B.txt")), raw(&root), None).is_err());
}

#[test]
fn u003_move_reuses_reviewed_text_even_if_old_name_is_reoccupied() {
    let id = "u003-move";
    let folder = fixture(id);
    let old = folder.join("scan.png");
    fs::write(&old, b"fake-png").unwrap();
    draft(&folder, "MOVED830");
    assert_eq!(sync(id, &folder).indexed_count, 1);
    let first = m2::load_indexed_docs(id).unwrap().pop().unwrap();
    let md = Path::new(&first.md_path);
    let reviewed = format!("---\nsource: scan.png\ncontent_hash: {}\nstatus: reviewed\n---\n\n[第 3 页]\n人工校正 MARK830", first.content_hash);
    fs::write(md, &reviewed).unwrap();
    let nested = folder.join("模拟");
    fs::create_dir(&nested).unwrap();
    fs::rename(&old, nested.join("new.png")).unwrap();
    fs::write(&old, b"other").unwrap();
    let counts = sync(id, &folder);
    assert_eq!(counts.pending_ocr_count, 1);
    let found = m2::search_case_knowledge(id.into(), "MARK830".into()).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].rel_path, "模拟/new.png");
    assert_eq!(found[0].page, Some(3));
    assert_eq!(fs::read_to_string(md).unwrap(), reviewed);
    assert_eq!(sync(id, &folder).updated_count, 0);
    fs::rename(nested, folder.join("改目录")).unwrap();
    assert_eq!(sync(id, &folder).pending_ocr_count, 1);
    assert_eq!(hits(id, "MARK830"), 1);
    let moved = folder.join("改目录/new.png");
    fs::write(&moved, b"changed!").unwrap();
    fs::rename(moved, folder.join("changed.png")).unwrap();
    assert_eq!(sync(id, &folder).pending_ocr_count, 2);
    assert_eq!(hits(id, "MARK830"), 0);
}

#[test]
fn u003_sync_during_external_move_keeps_recovery_without_stale_hits() {
    let id = "u003-gap";
    let folder = fixture(id);
    let old = folder.join("scan.png");
    fs::write(&old, b"scan").unwrap();
    draft(&folder, "GAP445");
    assert_eq!(sync(id, &folder).indexed_count, 1);
    let temp = folder.join(".temporary");
    fs::rename(&old, &temp).unwrap();
    sync(id, &folder);
    assert_eq!(hits(id, "GAP445"), 0);
    fs::rename(&temp, folder.join("restored.png")).unwrap();
    assert_eq!(sync(id, &folder).indexed_count, 1);
    assert_eq!(hits(id, "GAP445"), 1);
}

#[test]
fn u003_swapping_scans_does_not_overwrite_a_mirror_before_reuse() {
    let id = "u003-swap";
    let folder = fixture(id);
    for name in ["a.png", "b.png"] {
        fs::write(folder.join(name), name).unwrap();
    }
    sync(id, &folder);
    for d in m2::load_indexed_docs(id).unwrap() {
        fs::write(d.md_path, format!("---\nsource: {}\ncontent_hash: {}\nstatus: ocr_indexed\n---\n\n识别原文 MARK-{}", d.rel_path, d.content_hash, d.file_name)).unwrap();
    }
    assert_eq!(sync(id, &folder).indexed_count, 2);
    for (from,to) in [("a.png",".swap"),("b.png","a.png"),(".swap","b.png")] {
        fs::rename(folder.join(from),folder.join(to)).unwrap();
    }
    for _ in 0..2 {
        assert_eq!(sync(id, &folder).indexed_count, 2);
        for (from,to) in [("a.png","b.png"),("b.png","a.png")] {
            let hits = m2::search_case_knowledge(id.into(), format!("MARK-{from}")).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].rel_path, to);
        }
    }
}

#[test]
fn u003_identical_scans_with_distinct_corrections_keep_their_own_text() {
    let id = "u003-identical";
    let folder = fixture(id);
    for name in ["a.png","b.png"] { fs::write(folder.join(name), b"same").unwrap(); }
    sync(id, &folder);
    for d in m2::load_indexed_docs(id).unwrap() {
        fs::write(d.md_path, format!("---\nsource: {}\ncontent_hash: {}\nstatus: reviewed\n---\n\n人工校对 原编号{}", d.rel_path, d.content_hash, d.file_name)).unwrap();
    }
    sync(id, &folder);
    for (from,to) in [("a.png",".swap"),("b.png","a.png"),(".swap","b.png")] {
        fs::rename(folder.join(from),folder.join(to)).unwrap();
    }
    for _ in 0..2 {
        sync(id, &folder);
        let hits = m2::search_case_knowledge(id.into(),"原编号a.png".into()).unwrap();
        assert_eq!(hits.len(),1);
        assert_eq!(hits[0].rel_path,"b.png");
    }
}

#[test]
fn gate28_return_to_original_path_preserves_latest_correction() {
    let id="gate28-return";
    let folder=fixture(id);
    let original=folder.join("scan.png");
    let moved=folder.join("changed.png");
    fs::write(&original,b"synthetic image").unwrap();
    sync(id,&folder);
    let correct = |marker: &str| {
        let doc=m2::load_indexed_docs(id).unwrap().pop().unwrap();
        fs::write(doc.md_path,format!("---\nsource: {}\ncontent_hash: {}\nstatus: reviewed\n---\n\n[第 2 页]\n校正文本 {marker}",doc.rel_path,doc.content_hash)).unwrap();
        sync(id,&folder);
        assert_eq!(hits(id,marker),1);
    };
    correct("EARLY901");
    fs::rename(&original,&moved).unwrap();
    sync(id,&folder);
    correct("LATER902");
    fs::rename(&moved,&original).unwrap();
    for _ in 0..2 {
        sync(id,&folder);
        assert_eq!(hits(id,"LATER902"),1);
        assert_eq!(hits(id,"EARLY901"),0);
    }
}
