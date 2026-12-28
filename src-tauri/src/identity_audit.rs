use crate::{
    app_support_dir, canonical_case_storage_key, dir_birth_time, dir_inode_key, expand_tilde,
    extract_agents_case_id, load_linked_cases, sha256_hex, CaseInodeRegistry,
};
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseArtifactStats {
    pub has_ai_history: bool,
    pub has_annotations: bool,
    pub has_index: bool,
    pub has_deliverables: bool,
    pub has_tabular: bool,
    pub earliest_artifact_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseIdentityCandidate {
    pub path: String,
    pub name: String,
    pub exists: bool,
    pub inode_key: Option<String>,
    pub bound_case_id: Option<String>,
    pub agents_case_id: Option<String>,
    pub dir_birth_time: Option<String>,
    pub is_current_holder: bool,
    pub causal_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseIdentityIssue {
    pub issue_key: String,
    /// "conflict_logged" | "agents_mismatch" | "causal_anomaly" | "storage_alias"
    pub kind: String,
    /// "high" | "medium"
    pub severity: String,
    pub target_case_id: String,
    pub title: String,
    pub summary: String,
    pub current_holder_path: Option<String>,
    pub current_holder_inode: Option<String>,
    pub artifacts: CaseArtifactStats,
    pub candidates: Vec<CaseIdentityCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseIdentityBindingRow {
    pub path: String,
    pub name: String,
    pub exists: bool,
    pub inode_key: Option<String>,
    pub bound_case_id: String,
    pub agents_case_id: Option<String>,
    pub dir_birth_time: Option<String>,
    pub artifacts: CaseArtifactStats,
    pub has_anomaly: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseIdentityAuditReport {
    pub scanned_dir_count: usize,
    pub bound_inode_count: usize,
    pub conflict_count: usize,
    pub issues: Vec<CaseIdentityIssue>,
    pub bindings: Vec<CaseIdentityBindingRow>,
    pub registry_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseIdentityActionChange {
    pub path: String,
    pub inode_key: Option<String>,
    pub before_case_id: Option<String>,
    pub after_case_id: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseIdentityActionResult {
    pub dry_run: bool,
    pub applied: bool,
    pub target_case_id: String,
    pub summary: String,
    pub backup_path: Option<String>,
    pub changes: Vec<CaseIdentityActionChange>,
}

fn fmt_system_time(st: SystemTime) -> String {
    let dt: DateTime<Local> = st.into();
    dt.format("%Y-%m-%d %H:%M:%S").to_string()
}

// Registration and the read-only audit must use the same evidence of prior ownership.
pub(crate) fn earliest_case_history_time(base: &Path, raw_id: &str) -> Option<SystemTime> {
    inspect_artifacts_in(base, raw_id).1
}

fn inspect_artifacts_in(base: &Path, raw_id: &str) -> (CaseArtifactStats, Option<SystemTime>) {
    let slug = canonical_case_storage_key(raw_id);
    let p_hist = base.join("pi-sandbox").join(&slug).join("history.json");
    let p_ann = base.join("annotations").join(format!("{slug}.json"));
    let p_idx = base.join("index").join(&slug).join("index.json");
    let legacy_idx = base.join("index").join(format!("{slug}.json"));
    let p_deliv = base.join("deliverables").join(format!("{slug}.json"));

    let mut earliest: Option<SystemTime> = None;
    let mut inspect = |path: &Path| {
        let Ok(meta) = fs::metadata(path) else {
            return false;
        };
        if !meta.is_file() {
            return false;
        }
        earliest = [earliest, meta.created().ok(), meta.modified().ok()]
            .into_iter()
            .flatten()
            .min();
        true
    };
    let has_ai_history = inspect(&p_hist);
    let has_annotations = inspect(&p_ann);
    // Both files may exist after an upgrade. Keep the older timestamp.
    let current_index = inspect(&p_idx);
    let legacy_index = inspect(&legacy_idx);
    let has_index = current_index || legacy_index;
    let has_deliverables = inspect(&p_deliv);
    let has_tabular = inspect(&base.join("tabular").join(format!("{slug}.json")));

    (
        CaseArtifactStats {
            has_ai_history,
            has_annotations,
            has_index,
            has_deliverables,
            has_tabular,
            earliest_artifact_time: earliest.map(fmt_system_time),
        },
        earliest,
    )
}

/// The ID namespace must be at least as strict as a case-insensitive APFS volume.
/// Compare actual storage keys, including the fallback for long or non-ASCII IDs.
pub(crate) fn storage_alias<'a>(
    id: &str,
    reg: &'a HashMap<String, String>,
    inodes: &'a CaseInodeRegistry,
) -> Option<&'a str> {
    let key = canonical_case_storage_key(id);
    inodes.id_to_inode.keys().chain(reg.values())
        .map(String::as_str)
        .find(|other| *other != id && canonical_case_storage_key(other).eq_ignore_ascii_case(&key))
}

// Resolve the entire collision set once for listing/auditing, without changing
// an old binding or moving any files. Other cases remain available.
fn storage_conflicts(
    reg: &HashMap<String, String>,
    inodes: &CaseInodeRegistry,
) -> HashMap<String, String> {
    let mut keys = HashMap::new();
    let mut conflicts = HashMap::new();
    for id in inodes.id_to_inode.keys().chain(reg.values()) {
        let key = canonical_case_storage_key(id).to_ascii_lowercase();
        let first = keys.entry(key).or_insert(id);
        if *first != id {
            conflicts.insert((*first).clone(), id.clone());
            conflicts.insert(id.clone(), (*first).clone());
        }
    }
    conflicts
}

pub(crate) fn conflicted_inodes(base: &Path) -> Result<HashSet<String>, String> {
    let _lock = lock_registry(base)?;
    let inodes = load_inodes(base)?;
    let conflicts = storage_conflicts(&load_registry(base)?, &inodes);
    Ok(inodes.inode_to_id.into_iter()
        .filter_map(|(ik, id)| conflicts.contains_key(&id).then_some(ik))
        .collect())
}

// Keep the lock on a separate file. The JSON files themselves are atomically
// replaced, so locking one of their old inodes would not serialize writers.
pub(crate) fn lock_registry(base: &Path) -> Result<fs::File, String> {
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(base.join(".case_identity.lock"))
        .map_err(|e| format!("无法打开案件身份登记锁：{e}"))?;
    lock.lock().map_err(|e| format!("无法锁定案件身份登记表：{e}"))?;
    Ok(lock)
}

// A missing registry is normal on first launch. Never replace unreadable
// or malformed existing bindings with an empty map.
pub(crate) fn read_map<T: serde::de::DeserializeOwned + Default>(base: &Path, name: &str) -> Result<T, String> {
    match fs::read(base.join(name)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("解析 {name} 失败：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(format!("读取 {name} 失败：{e}")),
    }
}

pub(crate) fn load_inodes(base: &Path) -> Result<CaseInodeRegistry, String> {
    read_map(base, "case_inodes.json")
}

pub(crate) fn load_registry(base: &Path) -> Result<HashMap<String, String>, String> {
    read_map(base, "case_registry.json")
}

pub(crate) fn load_conflicts(base: &Path) -> Result<HashMap<String, Vec<String>>, String> {
    read_map(base, "case_identity_conflicts.json")
}

pub(crate) fn save_map(base: &Path, name: &str, data: &impl Serialize) -> Result<(), String> {
    let json = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    crate::m2::atomic_write_text(&base.join(name), &json)
}

fn save_identity_backup(
    base: &Path,
    inodes: &CaseInodeRegistry,
    reg: &HashMap<String, String>,
    conflicts: &HashMap<String, Vec<String>>,
) -> Result<String, String> {
    let backup_dir = base.join("backups");
    fs::create_dir_all(&backup_dir).map_err(|e| format!("创建备份目录失败: {e}"))?;
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    let short = &Uuid::new_v4().to_string()[..8];
    let backup_path = backup_dir.join(format!("identity-backup-{stamp}-{short}.json"));
    let payload = serde_json::json!({
        "createdAt": Local::now().to_rfc3339(),
        "caseInodes": inodes,
        "caseRegistry": reg,
        "caseIdentityConflicts": conflicts,
    });
    let text = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    fs::write(&backup_path, text).map_err(|e| format!("写入身份映射备份失败: {e}"))?;
    Ok(backup_path.to_string_lossy().to_string())
}

fn persist_identity_files(
    base: &Path,
    inodes: &CaseInodeRegistry,
    reg: &HashMap<String, String>,
    conflicts: &HashMap<String, Vec<String>>,
) -> Result<(), String> {
    fs::create_dir_all(base).map_err(|e| e.to_string())?;
    save_map(base, "case_inodes.json", inodes)?;
    save_map(base, "case_registry.json", reg)?;
    save_map(base, "case_identity_conflicts.json", conflicts)?;
    Ok(())
}

#[derive(Clone)]
struct ScannedDir {
    canon: String,
    name: String,
    exists: bool,
    inode_key: Option<String>,
    bound_case_id: Option<String>,
    agents_case_id: Option<String>,
    birth: Option<SystemTime>,
}

fn scan_candidate_dir(
    path: &Path,
    inodes: &CaseInodeRegistry,
    reg: &HashMap<String, String>,
) -> ScannedDir {
    let exists = path.is_dir();
    let canon_pb = if exists {
        fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };
    let canon = canon_pb.to_string_lossy().to_string();
    let name = canon_pb
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let inode_key = if exists { dir_inode_key(&canon_pb) } else { None };
    let bound_case_id = inode_key
        .as_ref()
        .and_then(|ik| inodes.inode_to_id.get(ik).cloned())
        .or_else(|| reg.get(&canon).cloned());
    let agents_case_id = if exists {
        extract_agents_case_id(&canon_pb)
    } else {
        None
    };
    let birth = if exists {
        dir_birth_time(&canon_pb)
    } else {
        None
    };
    ScannedDir {
        canon,
        name,
        exists,
        inode_key,
        bound_case_id,
        agents_case_id,
        birth,
    }
}

fn build_candidate_dto(
    d: &ScannedDir,
    target_case_id: &str,
    earliest_hist: Option<SystemTime>,
) -> CaseIdentityCandidate {
    let is_current_holder = d.bound_case_id.as_deref() == Some(target_case_id);
    let causal_warning = match (d.birth, earliest_hist) {
        (Some(bt), Some(ht)) if bt > ht + Duration::from_secs(2) => Some(format!(
            "目录创建时间（{}）晚于历史记录时间（{}），疑似副本或占坑目录",
            fmt_system_time(bt),
            fmt_system_time(ht)
        )),
        _ => None,
    };
    CaseIdentityCandidate {
        path: d.canon.clone(),
        name: d.name.clone(),
        exists: d.exists,
        inode_key: d.inode_key.clone(),
        bound_case_id: d.bound_case_id.clone(),
        agents_case_id: d.agents_case_id.clone(),
        dir_birth_time: d.birth.map(fmt_system_time),
        is_current_holder,
        causal_warning,
    }
}

fn mint_fresh_isolated_id(
    seed: &str,
    existing_ids: &HashSet<String>,
) -> String {
    let mut nonce = 0u32;
    loop {
        let input = if nonce == 0 {
            seed.to_string()
        } else {
            format!("{seed}::{nonce}")
        };
        let cand = format!("case-{}", &sha256_hex(input.as_bytes())[..16]);
        if !existing_ids.iter().any(|id| id.eq_ignore_ascii_case(&cand)) {
            return cand;
        }
        nonce += 1;
    }
}

/// Pure read-only audit of case identity bindings & conflicts inside `base` and `root_dir`.
/// NEVER modifies `case_inodes.json`, `case_registry.json`, or any case folder on disk.
pub(crate) fn inspect_case_identity_audit_in(
    base: &Path,
    root_dir: &str,
    linked_paths: &[String],
) -> Result<CaseIdentityAuditReport, String> {
    let _lock = lock_registry(base)?;
    let inodes = load_inodes(base)?;
    let reg = load_registry(base)?;
    let conflicts = load_conflicts(base)?;
    drop(_lock); // Directory inspection only needs the consistent snapshot.

    let mut seen_canon: HashSet<String> = HashSet::new();
    let mut scanned: Vec<ScannedDir> = Vec::new();

    let mut push_dir = |p: PathBuf| {
        if !p.is_dir() {
            return;
        }
        let d = scan_candidate_dir(&p, &inodes, &reg);
        if seen_canon.insert(d.canon.clone()) {
            scanned.push(d);
        }
    };

    // 1. Linked cases
    for raw in linked_paths {
        let p = expand_tilde(raw);
        if p.is_dir() {
            push_dir(p);
        }
    }

    // 2. Direct children of root_dir
    if !root_dir.trim().is_empty() {
        let root = expand_tilde(root_dir);
        if root.is_dir() {
            if let Ok(entries) = fs::read_dir(&root) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !p.is_dir() {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with('.') || name.starts_with('_') || name == "0.样式模板" {
                        continue;
                    }
                    push_dir(p);
                }
            }
        }
    }

    // 3. Existing paths referenced in conflicts or case_registry
    for paths in conflicts.values() {
        for raw in paths {
            let p = PathBuf::from(raw);
            if p.is_dir() {
                push_dir(p);
            }
        }
    }
    for raw in reg.keys() {
        let p = PathBuf::from(raw);
        if p.is_dir() {
            push_dir(p);
        }
    }

    // Helper: lookup current holder directory for a given case_id
    let find_holder = |cid: &str, scanned_list: &[ScannedDir]| -> (Option<String>, Option<String>) {
        let holder_inode = inodes.id_to_inode.get(cid).cloned();
        let holder_path = if let Some(ref hik) = holder_inode {
            scanned_list
                .iter()
                .find(|d| d.inode_key.as_deref() == Some(hik.as_str()))
                .map(|d| d.canon.clone())
                .or_else(|| {
                    reg.iter()
                        .find(|(_, v)| v.as_str() == cid)
                        .map(|(k, _)| k.clone())
                })
        } else {
            reg.iter()
                .find(|(_, v)| v.as_str() == cid)
                .map(|(k, _)| k.clone())
        };
        (holder_path, holder_inode)
    };

    let mut issues: Vec<CaseIdentityIssue> = Vec::new();
    let mut covered_case_ids: HashSet<String> = HashSet::new();
    let mut anomaly_paths: HashSet<String> = HashSet::new();

    let aliases = storage_conflicts(&reg, &inodes);
    for d in &scanned {
        let Some(id) = &d.bound_case_id else { continue };
        let Some(other) = aliases.get(id) else { continue };
        anomaly_paths.insert(d.canon.clone());
        if !covered_case_ids.insert(id.clone()) {
            continue;
        }
        let (artifacts, earliest) = inspect_artifacts_in(base, id);
        issues.push(CaseIdentityIssue {
            issue_key: format!("storage::{id}"),
            kind: "storage_alias".into(),
            severity: "high".into(),
            target_case_id: id.clone(),
            title: format!("案件编号存储冲突：{id}"),
            summary: format!("编号 {id} 和 {other} 对应同一本机存储位置，已暂停加载。请核对历史记录归属，再将不应继承记录的目录解绑为独立编号。"),
            current_holder_path: Some(d.canon.clone()),
            current_holder_inode: d.inode_key.clone(),
            artifacts,
            candidates: vec![build_candidate_dto(d, id, earliest)],
        });
    }

    // --- Issue Type 1: Logged unresolved conflicts from case_identity_conflicts.json ---
    let mut conflict_keys: Vec<String> = conflicts.keys().cloned().collect();
    conflict_keys.sort();
    for exp_id in conflict_keys {
        covered_case_ids.insert(exp_id.clone());
        let (artifacts, earliest_hist) = inspect_artifacts_in(base, &exp_id);
        let (holder_path, holder_inode) = find_holder(&exp_id, &scanned);

        let mut cand_paths: Vec<PathBuf> = Vec::new();
        let mut seen_cand: HashSet<String> = HashSet::new();
        if let Some(raw_list) = conflicts.get(&exp_id) {
            for raw in raw_list {
                let pb = PathBuf::from(raw);
                let key = if pb.is_dir() {
                    fs::canonicalize(&pb)
                        .unwrap_or_else(|_| pb.clone())
                        .to_string_lossy()
                        .to_string()
                } else {
                    raw.clone()
                };
                if seen_cand.insert(key) {
                    cand_paths.push(pb);
                }
            }
        }
        for d in &scanned {
            if (d.agents_case_id.as_deref() == Some(exp_id.as_str())
                || d.bound_case_id.as_deref() == Some(exp_id.as_str()))
                && seen_cand.insert(d.canon.clone())
            {
                cand_paths.push(PathBuf::from(&d.canon));
            }
        }

        let mut candidates: Vec<CaseIdentityCandidate> = cand_paths
            .iter()
            .map(|pb| {
                let sd = scan_candidate_dir(pb, &inodes, &reg);
                anomaly_paths.insert(sd.canon.clone());
                build_candidate_dto(&sd, &exp_id, earliest_hist)
            })
            .collect();
        candidates.sort_by(|a, b| a.dir_birth_time.cmp(&b.dir_birth_time));

        issues.push(CaseIdentityIssue {
            issue_key: format!("conflict::{exp_id}"),
            kind: "conflict_logged".to_string(),
            severity: "high".to_string(),
            target_case_id: exp_id.clone(),
            title: format!("待裁决冲突编号：{exp_id}"),
            summary: format!(
                "检测到 {} 个候选目录同时声明编号 {}，系统升级时无法自动分辨原卷与副本，已暂停自动继承。请核对创建时间后指定唯一原卷。",
                candidates.len(),
                exp_id
            ),
            current_holder_path: holder_path,
            current_holder_inode: holder_inode,
            artifacts,
            candidates,
        });
    }

    // --- Issue Type 2: Historical AGENTS.md case_id misbinding ---
    let mut by_agents_id: HashMap<String, Vec<&ScannedDir>> = HashMap::new();
    for d in &scanned {
        if let Some(ref aid) = d.agents_case_id {
            by_agents_id.entry(aid.clone()).or_default().push(d);
        }
    }
    let mut agents_keys: Vec<String> = by_agents_id.keys().cloned().collect();
    agents_keys.sort();
    for exp_id in agents_keys {
        if covered_case_ids.contains(&exp_id) {
            continue;
        }
        let group = &by_agents_id[&exp_id];
        let (artifacts, earliest_hist) = inspect_artifacts_in(base, &exp_id);
        let (holder_path, holder_inode) = find_holder(&exp_id, &scanned);

        let current_holder_dir = group
            .iter()
            .copied()
            .find(|d| d.bound_case_id.as_deref() == Some(exp_id.as_str()));

        let mut suspect_reason: Option<String> = None;

        if let Some(holder) = current_holder_dir {
            // Check if any OTHER folder with the same AGENTS case_id is STRICTLY OLDER than the current holder,
            // OR the current holder was created AFTER earliest persisted history (classic 21:28 copy-hijack signature!)
            let holder_after_hist = match (holder.birth, earliest_hist) {
                (Some(hb), Some(ht)) => hb > ht + Duration::from_secs(2),
                _ => false,
            };
            let older_unclaimed = group.iter().any(|other| {
                other.canon != holder.canon
                    && match (other.birth, holder.birth) {
                        (Some(ob), Some(hb)) => ob < hb,
                        _ => false,
                    }
            });
            if holder_after_hist || older_unclaimed {
                suspect_reason = Some(format!(
                    "当前持有编号 {} 的目录「{}」创建时间晚于同编号其他目录或历史记录，疑似历史旧版升级时副本抢占了原卷编号。",
                    exp_id, holder.name
                ));
            }
        } else {
            // No folder in `group` currently holds `exp_id`!
            // Flag if `exp_id` has persisted local history OR is bound to a missing/different directory OR has multiple folders claiming it.
            let has_any_artifact = artifacts.has_ai_history
                || artifacts.has_annotations
                || artifacts.has_index
                || artifacts.has_deliverables
                || artifacts.has_tabular;
            let bound_elsewhere = holder_inode.is_some();
            if has_any_artifact || bound_elsewhere || group.len() > 1 {
                suspect_reason = Some(format!(
                    "有 {} 个案卷目录在 AGENTS.md 中声明编号 {}，但目前均未绑定到该编号（当前持有者：{}），可核对后重新绑定原卷。",
                    group.len(),
                    exp_id,
                    holder_path.as_deref().unwrap_or("无或原路径已移除")
                ));
            }
        }

        if let Some(summary) = suspect_reason {
            covered_case_ids.insert(exp_id.clone());
            let mut candidates: Vec<CaseIdentityCandidate> = Vec::new();
            let mut seen_c: HashSet<String> = HashSet::new();
            for d in group {
                if seen_c.insert(d.canon.clone()) {
                    anomaly_paths.insert(d.canon.clone());
                    candidates.push(build_candidate_dto(d, &exp_id, earliest_hist));
                }
            }
            if let Some(ref hp) = holder_path {
                if seen_c.insert(hp.clone()) {
                    let sd = scan_candidate_dir(Path::new(hp), &inodes, &reg);
                    anomaly_paths.insert(sd.canon.clone());
                    candidates.push(build_candidate_dto(&sd, &exp_id, earliest_hist));
                }
            }
            candidates.sort_by(|a, b| a.dir_birth_time.cmp(&b.dir_birth_time));
            issues.push(CaseIdentityIssue {
                issue_key: format!("mismatch::{exp_id}"),
                kind: "agents_mismatch".to_string(),
                severity: "high".to_string(),
                target_case_id: exp_id.clone(),
                title: format!("疑似历史映射错配：{exp_id}"),
                summary,
                current_holder_path: holder_path,
                current_holder_inode: holder_inode,
                artifacts,
                candidates,
            });
        }
    }

    // --- Issue Type 3: Causal anomaly (folder created AFTER its own bound case_id's earliest history) ---
    for d in &scanned {
        let Some(ref bid) = d.bound_case_id else {
            continue;
        };
        if covered_case_ids.contains(bid) {
            continue;
        }
        let (artifacts, earliest_hist) = inspect_artifacts_in(base, bid);
        if let (Some(bt), Some(ht)) = (d.birth, earliest_hist) {
            if bt > ht + Duration::from_secs(2) {
                covered_case_ids.insert(bid.clone());
                anomaly_paths.insert(d.canon.clone());
                issues.push(CaseIdentityIssue {
                    issue_key: format!("causal::{bid}"),
                    kind: "causal_anomaly".to_string(),
                    severity: "medium".to_string(),
                    target_case_id: bid.clone(),
                    title: format!("创建时间因果异常：{}", d.name),
                    summary: format!(
                        "目录「{}」创建于 {}，但所绑定编号 {} 已有更早的本机历史记录（{}）。若该目录是新占坑目录或副本，建议将其解绑为全新独立编号以隔离历史数据。",
                        d.name,
                        fmt_system_time(bt),
                        bid,
                        fmt_system_time(ht)
                    ),
                    current_holder_path: Some(d.canon.clone()),
                    current_holder_inode: d.inode_key.clone(),
                    artifacts,
                    candidates: vec![build_candidate_dto(d, bid, earliest_hist)],
                });
            }
        }
    }

    // Build full transparent bindings table for all scanned existing directories
    let mut bindings: Vec<CaseIdentityBindingRow> = scanned
        .iter()
        .filter_map(|d| {
            let bid = d.bound_case_id.clone()?;
            let (artifacts, _) = inspect_artifacts_in(base, &bid);
            Some(CaseIdentityBindingRow {
                path: d.canon.clone(),
                name: d.name.clone(),
                exists: d.exists,
                inode_key: d.inode_key.clone(),
                bound_case_id: bid,
                agents_case_id: d.agents_case_id.clone(),
                dir_birth_time: d.birth.map(fmt_system_time),
                artifacts,
                has_anomaly: anomaly_paths.contains(&d.canon),
            })
        })
        .collect();
    bindings.sort_by(|a, b| b.has_anomaly.cmp(&a.has_anomaly).then_with(|| a.name.cmp(&b.name)));

    Ok(CaseIdentityAuditReport {
        scanned_dir_count: scanned.len(),
        bound_inode_count: inodes.inode_to_id.len(),
        conflict_count: issues.len(),
        issues,
        bindings,
        registry_dir: base.to_string_lossy().to_string(),
    })
}

/// Preview or apply rebinding `target_case_id` to `winner_path`.
/// Only touches本机 `case_inodes.json` / `case_registry.json` / `case_identity_conflicts.json`;
/// NEVER touches any file or folder inside the case directory.
pub(crate) fn rebind_case_identity_in(
    base: &Path,
    target_case_id: &str,
    winner_path: &str,
    dry_run: bool,
) -> Result<CaseIdentityActionResult, String> {
    let tid = target_case_id.trim();
    if tid.is_empty()
        || tid.contains('/')
        || tid.contains('\\')
        || tid.contains("..")
        || tid == "default"
        || tid == "case-"
    {
        return Err(format!("无效的目标案件编号：{target_case_id}"));
    }

    let wp = PathBuf::from(winner_path);
    if !wp.is_dir() {
        return Err(format!("目标案件目录不存在：{winner_path}"));
    }
    let winner_canon = fs::canonicalize(&wp)
        .unwrap_or(wp)
        .to_string_lossy()
        .to_string();
    let winner_ik = dir_inode_key(Path::new(&winner_canon))
        .ok_or_else(|| format!("无法读取目录底层物理标识（inode）：{winner_canon}"))?;

    let _lock = lock_registry(base)?;
    let mut inodes = load_inodes(base)?;
    let mut reg = load_registry(base)?;
    let mut conflicts = load_conflicts(base)?;

    let mut changes: Vec<CaseIdentityActionChange> = Vec::new();
    if let Some(other) = storage_alias(tid, &reg, &inodes) {
        return Err(format!("编号 {tid} 与 {other} 的本机存储位置冲突，无法重新绑定"));
    }
    let mut used_ids: HashSet<String> = inodes.id_to_inode.keys().chain(reg.values()).cloned().collect();
    used_ids.insert(tid.to_string());

    // 1. If another inode currently owns `tid`, displace it to a fresh isolated ID
    let prev_holder_ik = inodes.id_to_inode.get(tid).cloned();
    if let Some(ref other_ik) = prev_holder_ik {
        if other_ik != &winner_ik {
            let fresh_displaced = mint_fresh_isolated_id(
                &format!("rebind-displaced::{other_ik}::{tid}"),
                &used_ids,
            );
            used_ids.insert(fresh_displaced.clone());

            let displaced_paths: Vec<String> = reg
                .iter()
                .filter(|(p, cid)| cid.as_str() == tid && p.as_str() != winner_canon.as_str())
                .map(|(p, _)| p.clone())
                .collect();

            inodes
                .inode_to_id
                .insert(other_ik.clone(), fresh_displaced.clone());
            inodes
                .id_to_inode
                .insert(fresh_displaced.clone(), other_ik.clone());

            if displaced_paths.is_empty() {
                changes.push(CaseIdentityActionChange {
                    path: "(原持有目录路径未登记或已移动)".to_string(),
                    inode_key: Some(other_ik.clone()),
                    before_case_id: Some(tid.to_string()),
                    after_case_id: fresh_displaced.clone(),
                    note: "原持有者将分配全新独立编号，避免与原卷发生串案".to_string(),
                });
            } else {
                for dp in displaced_paths {
                    reg.insert(dp.clone(), fresh_displaced.clone());
                    changes.push(CaseIdentityActionChange {
                        path: dp,
                        inode_key: Some(other_ik.clone()),
                        before_case_id: Some(tid.to_string()),
                        after_case_id: fresh_displaced.clone(),
                        note: "原持有目录将隔离至全新独立编号，不再占用原卷历史".to_string(),
                    });
                }
            }
        }
    }

    // 2. Unbind winner's previous ID (if different from tid), keeping its artifacts untouched on disk
    let winner_prev_id = inodes
        .inode_to_id
        .get(&winner_ik)
        .cloned()
        .or_else(|| reg.get(&winner_canon).cloned());
    if let Some(ref old_id) = winner_prev_id {
        if old_id != tid && inodes.id_to_inode.get(old_id).map(|v| v.as_str()) == Some(winner_ik.as_str()) {
            inodes.id_to_inode.remove(old_id);
        }
    }

    // 3. Bind winner <-> tid
    inodes.inode_to_id.insert(winner_ik.clone(), tid.to_string());
    inodes.id_to_inode.insert(tid.to_string(), winner_ik.clone());
    reg.insert(winner_canon.clone(), tid.to_string());

    let had_conflict = conflicts.remove(tid).is_some();

    changes.push(CaseIdentityActionChange {
        path: winner_canon.clone(),
        inode_key: Some(winner_ik),
        before_case_id: winner_prev_id.clone(),
        after_case_id: tid.to_string(),
        note: if had_conflict {
            "指定为原卷并继承历史数据，同时关闭该冲突条目（原卷文件零改动）".to_string()
        } else {
            "绑定至目标历史编号以恢复关联记录（原卷文件零改动）".to_string()
        },
    });

    let backup_path = if !dry_run {
        let orig_inodes = load_inodes(base)?;
        let orig_reg = load_registry(base)?;
        let orig_conflicts = load_conflicts(base)?;
        let bp = save_identity_backup(base, &orig_inodes, &orig_reg, &orig_conflicts)?;
        persist_identity_files(base, &inodes, &reg, &conflicts)?;
        Some(bp)
    } else {
        None
    };

    let summary = if dry_run {
        format!(
            "预览：将目录绑定至编号 {}（涉及 {} 项本机映射变更，绝不修改任何案卷原件）。",
            tid,
            changes.len()
        )
    } else {
        format!(
            "已完成修复：已将目录绑定至编号 {}，旧映射已自动备份至本机 backups 目录。",
            tid
        )
    };

    Ok(CaseIdentityActionResult {
        dry_run,
        applied: !dry_run,
        target_case_id: tid.to_string(),
        summary,
        backup_path,
        changes,
    })
}

/// Preview or apply isolating a folder onto a brand-new fresh case_id, releasing its previous ID
/// without deleting any persisted history of the previous ID.
pub(crate) fn isolate_case_folder_identity_in(
    base: &Path,
    folder_path: &str,
    dry_run: bool,
) -> Result<CaseIdentityActionResult, String> {
    let fp = PathBuf::from(folder_path);
    if !fp.is_dir() {
        return Err(format!("目标案件目录不存在：{folder_path}"));
    }
    let canon = fs::canonicalize(&fp)
        .unwrap_or(fp)
        .to_string_lossy()
        .to_string();
    let ik = dir_inode_key(Path::new(&canon))
        .ok_or_else(|| format!("无法读取目录底层物理标识（inode）：{canon}"))?;

    let _lock = lock_registry(base)?;
    let mut inodes = load_inodes(base)?;
    let mut reg = load_registry(base)?;
    let conflicts = load_conflicts(base)?;

    let prev_id = inodes
        .inode_to_id
        .get(&ik)
        .cloned()
        .or_else(|| reg.get(&canon).cloned());
    let mut used_ids: HashSet<String> = inodes.id_to_inode.keys().chain(reg.values()).cloned().collect();
    if let Some(ref pid) = prev_id {
        used_ids.insert(pid.clone());
    }

    let fresh_id = mint_fresh_isolated_id(&format!("isolated::{ik}::{canon}"), &used_ids);

    if let Some(ref pid) = prev_id {
        if inodes.id_to_inode.get(pid).map(|v| v.as_str()) == Some(ik.as_str()) {
            inodes.id_to_inode.remove(pid);
            // A rename can leave several paths for the same physical owner.
            // Retire only confirmed missing paths for the released ID. Keep live
            // and inaccessible paths protected. The original map is backed up below.
            reg.retain(|path, id| id != pid || !matches!(Path::new(path).try_exists(), Ok(false)));
        }
    }
    inodes.inode_to_id.insert(ik.clone(), fresh_id.clone());
    inodes.id_to_inode.insert(fresh_id.clone(), ik.clone());
    reg.insert(canon.clone(), fresh_id.clone());

    let changes = vec![CaseIdentityActionChange {
        path: canon,
        inode_key: Some(ik),
        before_case_id: prev_id.clone(),
        after_case_id: fresh_id.clone(),
        note: "解绑为全新独立编号，原编号的本机历史记录保持完好不删除（原卷文件零改动）"
            .to_string(),
    }];

    let backup_path = if !dry_run {
        let orig_inodes = load_inodes(base)?;
        let orig_reg = load_registry(base)?;
        let bp = save_identity_backup(base, &orig_inodes, &orig_reg, &conflicts)?;
        persist_identity_files(base, &inodes, &reg, &conflicts)?;
        Some(bp)
    } else {
        None
    };

    let summary = if dry_run {
        format!(
            "预览：将该目录从 {} 解绑并分配独立编号 {}（不删除历史数据，不修改案卷原件）。",
            prev_id.as_deref().unwrap_or("未绑定"),
            fresh_id
        )
    } else {
        format!(
            "已解绑：该目录现使用全新独立编号 {}，旧映射已自动备份。",
            fresh_id
        )
    };

    Ok(CaseIdentityActionResult {
        dry_run,
        applied: !dry_run,
        target_case_id: fresh_id,
        summary,
        backup_path,
        changes,
    })
}

pub(crate) fn dismiss_case_identity_conflict_in(
    base: &Path,
    target_case_id: &str,
) -> Result<bool, String> {
    let tid = target_case_id.trim();
    let _lock = lock_registry(base)?;
    let inodes = load_inodes(base)?;
    let reg = load_registry(base)?;
    let mut conflicts = load_conflicts(base)?;
    let removed = conflicts.remove(tid).is_some();
    if removed {
        let orig_conflicts = load_conflicts(base)?;
        let _ = save_identity_backup(base, &inodes, &reg, &orig_conflicts)?;
        persist_identity_files(base, &inodes, &reg, &conflicts)?;
    }
    Ok(removed)
}

#[tauri::command]
pub(crate) fn inspect_case_identity_audit(
    root_dir: String,
) -> Result<CaseIdentityAuditReport, String> {
    let base = app_support_dir()?;
    let linked = load_linked_cases()?;
    inspect_case_identity_audit_in(&base, &root_dir, &linked)
}

#[tauri::command]
pub(crate) fn rebind_case_identity(
    target_case_id: String,
    winner_path: String,
    dry_run: bool,
) -> Result<CaseIdentityActionResult, String> {
    let base = app_support_dir()?;
    rebind_case_identity_in(&base, &target_case_id, &winner_path, dry_run)
}

#[tauri::command]
pub(crate) fn isolate_case_folder_identity(
    folder_path: String,
    dry_run: bool,
) -> Result<CaseIdentityActionResult, String> {
    let base = app_support_dir()?;
    isolate_case_folder_identity_in(&base, &folder_path, dry_run)
}

#[tauri::command]
pub(crate) fn dismiss_case_identity_conflict(target_case_id: String) -> Result<bool, String> {
    let base = app_support_dir()?;
    dismiss_case_identity_conflict_in(&base, &target_case_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_recognizes_current_and_legacy_indexes_without_other_history() {
        let base = app_support_dir().unwrap().join(format!("audit-{}", Uuid::new_v4()));
        let root = base.join("cases");
        let index = base.join("index");
        for id in ["current", "legacy", "empty"] {
            let folder = root.join(id);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("AGENTS.md"), format!("- case_id: {id}\n")).unwrap();
            fs::create_dir_all(index.join(id)).unwrap();
        }
        fs::write(index.join("current/index.json"), "{}").unwrap();
        fs::write(index.join("legacy.json"), "{}").unwrap();

        let report = inspect_case_identity_audit_in(&base, &root.to_string_lossy(), &[]).unwrap();
        assert_eq!(report.issues.len(), 2);
        for id in ["current", "legacy"] {
            let issue = report.issues.iter().find(|i| i.target_case_id == id).unwrap();
            assert_eq!(issue.kind, "agents_mismatch");
            assert!(issue.artifacts.has_index);
            assert!(issue.artifacts.earliest_artifact_time.is_some());
        }
        assert!(!base.join("case_registry.json").exists());
        assert!(!base.join("case_inodes.json").exists());
    }

    #[test]
    #[cfg(unix)]
    fn reused_path_cannot_inherit_an_unbound_id_with_an_older_index() {
        let base = app_support_dir().unwrap();
        let old_id = format!("old-{}", Uuid::new_v4());
        let folder = base.join(format!("reused-{}", Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let Some(birth) = dir_birth_time(&folder) else {
            // The registration check depends on filesystem birth times.
            return;
        };
        let index = base.join("index").join(&old_id);
        fs::create_dir_all(&index).unwrap();
        let file = fs::File::create(index.join("index.json")).unwrap();
        file.set_modified(birth - Duration::from_secs(60)).unwrap();
        let canon = folder.canonicalize().unwrap().to_string_lossy().into_owned();
        {
            let _lock = lock_registry(&base).unwrap();
            let mut registry = load_registry(&base).unwrap();
            registry.insert(canon, old_id.clone());
            save_map(&base, "case_registry.json", &registry).unwrap();
        }
        let assigned = crate::resolve_stable_case_id(&folder, None).unwrap();
        assert_ne!(assigned, old_id);
        assert_eq!(crate::resolve_stable_case_id(&folder, None).unwrap(), assigned);
        assert!(index.join("index.json").is_file());
    }

    #[test]
    fn identity_audit_detects_conflicts_historical_misbinding_and_safely_rebinds() {
        let tmp = std::env::temp_dir().join(format!("folion_id_audit_{}", Uuid::new_v4()));
        let base = tmp.join("app_support");
        let root = tmp.join("cases");
        fs::create_dir_all(&base).unwrap();
        fs::create_dir_all(&root).unwrap();

        // 1. Create original folder first, then wait slightly and create copy folder (simulating 21:28 legacy hijack)
        let orig_dir = root.join("原卷-已改名");
        fs::create_dir_all(&orig_dir).unwrap();
        let orig_agents = "# 原卷\n- case_id: case-legacy-orig\n";
        fs::write(orig_dir.join("AGENTS.md"), orig_agents).unwrap();

        std::thread::sleep(Duration::from_millis(1200));

        let copy_dir = root.join("副本-抢占了原编号");
        fs::create_dir_all(&copy_dir).unwrap();
        fs::write(copy_dir.join("AGENTS.md"), orig_agents).unwrap();

        // Simulate 21:28 old build having written a misbinding: copy_dir holds `case-legacy-orig`, orig_dir got `case-wrong-new`
        let orig_canon = fs::canonicalize(&orig_dir).unwrap().to_string_lossy().to_string();
        let copy_canon = fs::canonicalize(&copy_dir).unwrap().to_string_lossy().to_string();
        let orig_ik = dir_inode_key(&orig_dir).unwrap();
        let copy_ik = dir_inode_key(&copy_dir).unwrap();

        let mut inodes = CaseInodeRegistry::default();
        inodes.inode_to_id.insert(copy_ik.clone(), "case-legacy-orig".into());
        inodes.id_to_inode.insert("case-legacy-orig".into(), copy_ik.clone());
        inodes.inode_to_id.insert(orig_ik.clone(), "case-wrong-new".into());
        inodes.id_to_inode.insert("case-wrong-new".into(), orig_ik.clone());

        let mut reg = HashMap::new();
        reg.insert(copy_canon.clone(), "case-legacy-orig".into());
        reg.insert(orig_canon.clone(), "case-wrong-new".into());

        // Persist AI history for `case-legacy-orig`
        let hist_dir = base.join("pi-sandbox").join("case-legacy-orig");
        fs::create_dir_all(&hist_dir).unwrap();
        fs::write(hist_dir.join("history.json"), r#"[{"id":"s1","messages":[]}]"#).unwrap();

        // Also add a logged conflict entry
        let mut conflicts = HashMap::new();
        conflicts.insert(
            "case-conflict-logged".to_string(),
            vec![orig_canon.clone(), copy_canon.clone()],
        );
        persist_identity_files(&base, &inodes, &reg, &conflicts).unwrap();

        // 2. Audit MUST detect both the logged conflict AND the historical misbinding without modifying any file
        let report = inspect_case_identity_audit_in(&base, &root.to_string_lossy(), &[]).unwrap();
        assert_eq!(report.scanned_dir_count, 2);
        assert!(report.issues.iter().any(|i| i.kind == "conflict_logged" && i.target_case_id == "case-conflict-logged"));
        assert!(report.issues.iter().any(|i| i.kind == "agents_mismatch" && i.target_case_id == "case-legacy-orig"));

        // 3. Dry-run preview MUST NOT mutate case_inodes.json
        let preview = rebind_case_identity_in(&base, "case-legacy-orig", &orig_canon, true).unwrap();
        assert!(preview.dry_run);
        assert!(!preview.applied);
        assert!(preview.backup_path.is_none());
        assert_eq!(preview.changes.len(), 2);
        let inodes_after_preview = load_inodes(&base).unwrap();
        assert_eq!(inodes_after_preview.id_to_inode.get("case-legacy-orig"), Some(&copy_ik));

        // 4. Apply rebind: orig_dir gets `case-legacy-orig`, copy_dir gets displaced fresh ID, backup created, case folder untouched!
        let applied = rebind_case_identity_in(&base, "case-legacy-orig", &orig_canon, false).unwrap();
        assert!(applied.applied);
        assert!(applied.backup_path.as_ref().map(|p| Path::new(p).exists()).unwrap_or(false));
        let inodes_after = load_inodes(&base).unwrap();
        assert_eq!(inodes_after.id_to_inode.get("case-legacy-orig"), Some(&orig_ik));
        assert_eq!(inodes_after.inode_to_id.get(&orig_ik).map(|s| s.as_str()), Some("case-legacy-orig"));
        let copy_new_id = inodes_after.inode_to_id.get(&copy_ik).unwrap();
        assert_ne!(copy_new_id, "case-legacy-orig");
        assert!(copy_new_id.starts_with("case-"));

        // Verify original AGENTS.md and AI history were NEVER modified or deleted
        assert_eq!(fs::read_to_string(orig_dir.join("AGENTS.md")).unwrap(), orig_agents);
        assert!(hist_dir.join("history.json").exists());

        // 5. Re-audit after fix: `agents_mismatch` for `case-legacy-orig` is now GONE!
        let report_after = inspect_case_identity_audit_in(&base, &root.to_string_lossy(), &[]).unwrap();
        assert!(!report_after.issues.iter().any(|i| i.target_case_id == "case-legacy-orig"));

        // 6. Test isolate_case_folder_identity on copy_dir
        let iso_applied = isolate_case_folder_identity_in(&base, &copy_canon, false).unwrap();
        assert!(iso_applied.applied);
        assert_ne!(iso_applied.target_case_id, *copy_new_id);

        // 7. Test dismiss_case_identity_conflict
        let dismissed = dismiss_case_identity_conflict_in(&base, "case-conflict-logged").unwrap();
        assert!(dismissed);
        let report_final = inspect_case_identity_audit_in(&base, &root.to_string_lossy(), &[]).unwrap();
        assert_eq!(report_final.conflict_count, 0);

        let _ = fs::remove_dir_all(&tmp);
    }
}

#[cfg(all(test, unix))]
#[test]
fn concurrent_case_registration_survives_rename_and_path_reuse() {
    use std::sync::Barrier;
    let base = app_support_dir().unwrap();
    assert!(base.starts_with(std::env::temp_dir()));
    let root = base.join(format!("concurrent-{}", Uuid::new_v4()));
    let dirs: Vec<_> = (0..12).map(|i| root.join(format!("case-{i}"))).collect();
    for dir in &dirs {
        fs::create_dir_all(dir).unwrap();
    }
    let start = Barrier::new(dirs.len());
    let ids = std::thread::scope(|scope| {
        let workers: Vec<_> = dirs.iter().map(|dir| {
            scope.spawn(|| {
                start.wait();
                crate::parse_case_agents(dir).unwrap().id
            })
        }).collect();
        workers.into_iter().map(|w| w.join().unwrap()).collect::<Vec<_>>()
    });
    assert_eq!(ids.iter().collect::<HashSet<_>>().len(), dirs.len());
    for (dir, id) in dirs.iter().zip(ids) {
        let moved = dir.with_extension("moved");
        fs::rename(dir, &moved).unwrap();
        fs::create_dir(dir).unwrap();
        assert_ne!(crate::parse_case_agents(dir).unwrap().id, id);
        assert_eq!(crate::parse_case_agents(&moved).unwrap().id, id);
    }
}


#[cfg(test)]
#[test]
fn malformed_identity_registry_is_preserved() {
    let base = app_support_dir().unwrap().join(format!("bad-{}", Uuid::new_v4()));
    let folder = base.join("example");
    fs::create_dir_all(&folder).unwrap();
    let reg = base.join("case_registry.json");
    fs::write(&reg, b"{").unwrap();
    let result = isolate_case_folder_identity_in(&base, &folder.to_string_lossy(), false);
    assert!(result.unwrap_err().contains("case_registry.json"));
    assert_eq!(fs::read(reg).unwrap(), b"{");
    assert!(!base.join("case_inodes.json").exists());
}
