mod drafts;
mod relocation;
mod search;

use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

pub(crate) fn lock_ocr_process() -> Result<fs::File, String> {
    // The native window, popouts and another running build share this lock.
    let file = fs::OpenOptions::new().create(true).truncate(false).write(true)
        .open(app_support_dir()?.join(".ocr-process.lock")).map_err(|e| e.to_string())?;
    file.lock().map_err(|e| format!("无法取得本地识别锁：{e}"))?;
    Ok(file)
}
static OCR_RUN_GEN: AtomicU64 = AtomicU64::new(0);
static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn case_index_lock(case_id: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let key = safe_case_slug(case_id);
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

pub(crate) fn atomic_write_text(path: &Path, content: &str) -> Result<(), String> {
    atomic_write_bytes(path, content.as_bytes(), 0o600)
}

pub(crate) fn atomic_write_bytes(path: &Path, content: &[u8], mode: u32) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败（{}）：{e}", parent.display()))?;
    }
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tmp");
    let tmp_path = path.with_file_name(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new().create_new(true).write(true).mode(mode).open(&tmp_path)
        .and_then(|mut f| f.write_all(content)).map_err(|e| format!("写入临时文件失败（{}）：{e}", tmp_path.display()))?;
    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换文件失败（{}）：{rename_err}", path.display()));
    }
    Ok(())
}

use crate::{
    app_support_dir, enriched_macos_path, expand_tilde, list_cases_inner,
    load_workspace_config_inner,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BgProgressEvent {
    pub kind: String, // "md" | "ocr"
    pub case_id: String,
    pub current: usize,
    pub total: usize,
    pub file_name: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzedIncomingFile {
    pub source_path: String,
    pub filename: String,
    pub size_label: String,
    pub status: String, // "matched" | "unknown"
    pub reason: String,
    pub suggested_case_id: Option<String>,
    pub suggested_case_name: Option<String>,
    pub suggested_folder_rel: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempFileEntry {
    pub id: String,
    pub filename: String,
    pub path: String,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeLink {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub source_rel_path: String,
    pub target_rel_path: String,
    pub para_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedDocRecord {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_identity: String,
    pub rel_path: String,
    pub file_name: String,
    pub md_path: String,
    pub status: String, // "indexed" | "pending_local_ocr" | "ocr_empty" | "ocr_failed" | "ocr_ignored" | "non_ocr_media"
    #[serde(default)]
    pub mtime: u64,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub content_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_error: Option<String>,
    pub paragraphs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrIssueItem {
    pub rel_path: String,
    pub file_name: String,
    pub status: String, // "ocr_empty" | "ocr_failed" | "ocr_ignored"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRunReport {
    pub mode: String, // "pending" | "retry_failed" | "retry_empty" | "retry_attention"
    pub outcome: String, // "completed" | "partial" | "empty_only" | "failed" | "cancelled" | "noop"
    pub targeted_count: usize,
    pub succeeded_count: usize,
    #[serde(default)]
    pub reused_count: usize,
    pub empty_count: usize,
    pub failed_count: usize,
    pub cancelled_count: usize,
    #[serde(default)]
    pub skipped_changed_count: usize,
    pub remaining_pending_count: usize,
    pub cancelled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub finished_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSummary {
    pub case_id: String,
    pub indexed_count: usize,
    pub pending_ocr_count: usize,
    #[serde(default)]
    pub empty_ocr_count: usize,
    #[serde(default)]
    pub failed_ocr_count: usize,
    #[serde(default)]
    pub ignored_ocr_count: usize,
    #[serde(default)]
    pub non_ocr_count: usize,
    #[serde(default)]
    pub ocr_issues: Vec<OcrIssueItem>,
    #[serde(default)]
    pub ignored_ocr_items: Vec<OcrIssueItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_ocr_run: Option<OcrRunReport>,
    pub link_count: usize,
    pub links: Vec<KnowledgeLink>,
    pub updated_at: String,
    #[serde(default)]
    pub updated_count: usize,
    #[serde(default)]
    pub md_dir: String,
    #[serde(default)]
    pub storage_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaseIndexFile {
    summary: KnowledgeSummary,
    docs: Vec<IndexedDocRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    missing: Vec<IndexedDocRecord>,
}

fn read_case_index(path: &Path, case_id: &str) -> Result<CaseIndexFile, String> {
    read_index_for_sync(path, case_id, false)?
        .ok_or_else(|| "索引不存在".to_string())
}

// Only a full scan may rebuild corrupt JSON. Searches, AI reads and OCR merges
// must never interpret an unreadable index as an empty case.
fn read_index_for_sync(
    path: &Path,
    case_id: &str,
    rebuild: bool,
) -> Result<Option<CaseIndexFile>, String> {
    let raw = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if rebuild && e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("读取索引失败: {e}")),
    };
    let index = match serde_json::from_slice::<CaseIndexFile>(&raw) {
        Ok(index) => index,
        Err(e) if rebuild && (e.is_eof() || e.is_syntax()) => {
            // Even when a document is truncated its owner may still be legible.
            if let Some((_, tail)) = String::from_utf8_lossy(&raw).split_once("\"caseId\"") {
                let owner = tail.trim_start().strip_prefix(':')
                    .and_then(|s| serde_json::Deserializer::from_str(s).into_iter::<String>().next())
                    .and_then(Result::ok);
                if owner.as_deref() != Some(case_id) {
                    return Err("无法确认损坏索引的案件归属，已停止重建".into());
                }
            }
            let backup = path.with_file_name(format!("index.corrupt-{}.bak", uuid::Uuid::new_v4()));
            // Leave index.json in place until the new index is atomically committed.
            let mut file = fs::File::create_new(&backup)
                .map_err(|err| format!("无法备份损坏索引，已停止重建：{err}"))?;
            file.write_all(&raw).and_then(|_| file.sync_all())
                .map_err(|err| format!("备份损坏索引失败，已停止重建：{err}"))?;
            return Ok(None);
        }
        Err(e) => return Err(format!("解析索引失败: {e}")),
    };
    if index.summary.case_id != case_id {
        return Err("索引与案件编号不一致，已停止读写，请检查案件身份".into());
    }
    Ok(Some(index))
}

pub(crate) fn load_indexed_docs(case_id: &str) -> Result<Vec<IndexedDocRecord>, String> {
    let path = app_support_dir()?.join("index").join(safe_case_slug(case_id)).join("index.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    Ok(read_case_index(&path, case_id)?.docs)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeSearchHit {
    pub rel_path: String,
    pub file_name: String,
    pub para_index: usize,
    pub page: Option<usize>,
    pub snippet: String,
}

fn format_size(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{} KB", (bytes / 1024).max(1))
    }
}

fn classify_subfolder(text: &str) -> (&'static str, &'static str) {
    if ["传票", "裁定", "判决", "通知书", "受理", "送达", "举证通知", "开庭"]
        .iter()
        .any(|k| text.contains(k))
    {
        return ("0.程序文书（收）", "识别为法院/仲裁程序文书");
    }
    if ["答辩状", "反诉", "对方", "质证意见（对方）"]
        .iter()
        .any(|k| text.contains(k))
    {
        return ("2.对方诉辩材料", "识别为对方诉辩材料");
    }
    if ["提纲", "笔录", "模拟法庭", "庭审"]
        .iter()
        .any(|k| text.contains(k))
    {
        return ("6.庭审事宜/1.庭前准备", "识别为庭审准备或记录材料");
    }
    if ["起诉状", "代理词", "申请书", "上诉状", "律师函"]
        .iter()
        .any(|k| text.contains(k))
    {
        return ("1.我方诉辩文件", "识别为我方诉辩文书");
    }
    (
        "3.我方证据/0.原始材料",
        "识别为客户事实或证据类材料，先归入原始材料区",
    )
}

fn is_ocr_candidate_ext(ext: &str) -> bool {
    matches!(
        ext,
        "pdf" | "png" | "jpg" | "jpeg" | "webp" | "bmp" | "tif" | "tiff" | "heic"
    )
}

fn is_media_ext(ext: &str) -> bool {
    matches!(
        ext,
        "m4a" | "mp3" | "wav" | "aac" | "flac" | "ogg" | "mp4" | "mov" | "avi" | "mkv" | "webm"
    )
}

fn extract_xlsx_text_local(path: &Path) -> Option<String> {
    let py_code = r#"
import sys, zipfile, xml.etree.ElementTree as ET
p = sys.argv[1]
ns = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
out = []
with zipfile.ZipFile(p) as z:
    shared = []
    if 'xl/sharedStrings.xml' in z.namelist():
        root = ET.fromstring(z.read('xl/sharedStrings.xml'))
        for si in root.findall('.//m:si', ns):
            shared.append(''.join(t.text or '' for t in si.findall('.//m:t', ns)))
    sheets = sorted(n for n in z.namelist() if n.startswith('xl/worksheets/sheet') and n.endswith('.xml'))
    for idx, sh in enumerate(sheets, 1):
        root = ET.fromstring(z.read(sh))
        rows = []
        for r in root.findall('.//m:row', ns):
            vals = []
            for c in r.findall('m:c', ns):
                t = c.attrib.get('t')
                v = c.find('m:v', ns)
                if v is None or v.text is None:
                    is_el = c.find('m:is', ns)
                    if is_el is not None:
                        vals.append(''.join(x.text or '' for x in is_el.findall('.//m:t', ns)).strip())
                    continue
                if t == 's':
                    i = int(v.text)
                    vals.append(shared[i].strip() if 0 <= i < len(shared) else '')
                else:
                    vals.append(v.text.strip())
            line = ' | '.join(x for x in vals if x)
            if line:
                rows.append(line)
        if rows:
            out.append(f'【工作表 {idx}】\n' + '\n'.join(rows))
print('\n\n'.join(out))
"#;
    let out = Command::new("python3")
        .env("PATH", enriched_macos_path())
        .args(["-c", py_code])
        .arg(path)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PdfPageExtract {
    Native(String),
    NeedsOcr,
}

pub(crate) fn parse_pdftotext_pages(raw: &str) -> Vec<PdfPageExtract> {
    let mut pages: Vec<&str> = raw.split('\x0c').collect();
    if pages.len() > 1 && pages.last().map(|p| p.trim().is_empty()).unwrap_or(false) {
        pages.pop();
    }
    pages
        .into_iter()
        .map(|p| {
            let pt = p.trim();
            if pt.chars().count() < 15 {
                PdfPageExtract::NeedsOcr
            } else {
                PdfPageExtract::Native(pt.to_string())
            }
        })
        .collect()
}

pub(crate) fn extract_pdf_pages_local(path: &Path) -> Option<Vec<PdfPageExtract>> {
    let out = Command::new("pdftotext")
        .env("PATH", enriched_macos_path())
        .arg(path)
        .arg("-")
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout).to_string();
    let pages = parse_pdftotext_pages(&raw);
    if pages.is_empty() {
        None
    } else {
        Some(pages)
    }
}

pub(crate) fn format_pdf_pages_for_index(pages: &[PdfPageExtract]) -> (Option<String>, &'static str) {
    if pages.is_empty() {
        return (None, "pending_local_ocr");
    }
    let mut formatted_pages: Vec<String> = Vec::with_capacity(pages.len());
    let mut has_scanned_page = false;
    let mut any_text = false;
    for (idx, p) in pages.iter().enumerate() {
        match p {
            PdfPageExtract::NeedsOcr => {
                has_scanned_page = true;
                formatted_pages.push(format!("[第 {} 页]\n（扫描/图片页，待本地 OCR 识别）", idx + 1));
            }
            PdfPageExtract::Native(pt) => {
                any_text = true;
                formatted_pages.push(format!("[第 {} 页]\n{}", idx + 1, pt));
            }
        }
    }
    let joined = formatted_pages.join("\n\n");
    if !has_scanned_page && any_text {
        return (Some(joined), "indexed");
    }
    if any_text {
        return (Some(joined), "pending_local_ocr");
    }
    (None, "pending_local_ocr")
}

pub(crate) fn merge_pdf_native_and_ocr_pages(
    pages: &[PdfPageExtract],
    ocr_pages: &HashMap<usize, String>,
) -> String {
    let mut out: Vec<String> = Vec::with_capacity(pages.len());
    for (idx, p) in pages.iter().enumerate() {
        let pno = idx + 1;
        match p {
            PdfPageExtract::Native(native) => {
                out.push(format!("[第 {} 页]\n{}", pno, native));
            }
            PdfPageExtract::NeedsOcr => {
                let body = ocr_pages
                    .get(&pno)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("（空白或无可识别文字）");
                out.push(format!("[第 {} 页]\n{}", pno, body));
            }
        }
    }
    out.join("\n\n")
}

fn extract_local_text(path: &Path) -> (Option<String>, &'static str) {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return (None, "non_ocr_media"),
    };
    if matches!(
        ext.as_str(),
        "md" | "markdown" | "txt" | "csv" | "json" | "log" | "yml" | "yaml"
    ) && meta.len() <= 3 * 1024 * 1024
    {
        if let Ok(s) = fs::read_to_string(path) {
            if !s.trim().is_empty() { return (Some(s), "indexed"); }
        }
    }
    if matches!(ext.as_str(), "docx" | "doc" | "rtf") {
        // Native macOS textutil (100% local, zero cloud)
        if let Ok(out) = Command::new("textutil")
            .args(["-convert", "txt", "-stdout"])
            .arg(path)
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return (Some(s), "indexed");
                }
            }
        }
        return (None, "non_ocr_media");
    }
    if ext == "xlsx" {
        if let Some(s) = extract_xlsx_text_local(path) {
            return (Some(s), "indexed");
        }
        return (None, "non_ocr_media");
    }
    if ext == "pdf" {
        // Per-page text-layer extraction via pdftotext (form-feed \x0c separates pages, per OCR-RULES v1.0)
        if let Some(pages) = extract_pdf_pages_local(path) {
            return format_pdf_pages_for_index(&pages);
        }
        return (None, "pending_local_ocr");
    }
    if is_ocr_candidate_ext(&ext) {
        return (None, "pending_local_ocr");
    }
    // Audio/video/other binary attachments cannot be image-OCR'd (per OCR-RULES v1.0 rule 7)
    if is_media_ext(&ext) {
        return (None, "non_ocr_media");
    }
    (None, "non_ocr_media")
}

fn case_keywords(case_name: &str) -> Vec<String> {
    case_name
        .split(|c: char| {
            c.is_whitespace() || matches!(c, 'v' | 's' | 'V' | 'S' | '-' | '_' | '（' | '）' | '(' | ')')
        })
        .map(|s| s.trim())
        .filter(|s| s.chars().count() >= 2 && !s.chars().all(|c| c.is_ascii_digit()))
        .map(|s| s.to_string())
        .collect()
}

#[tauri::command]
pub fn analyze_incoming_files(
    root_dir: String,
    file_paths: Vec<String>,
) -> Result<Vec<AnalyzedIncomingFile>, String> {
    let cases = list_cases_inner(&root_dir)?;
    let mut results = Vec::new();

    for raw in file_paths {
        let p = expand_tilde(&raw);
        let filename = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        let (head_opt, _) = extract_local_text(&p);
        let sample_text = format!(
            "{} {}",
            filename,
            head_opt
                .as_deref()
                .unwrap_or("")
                .chars()
                .take(800)
                .collect::<String>()
        );

        let mut best_case: Option<(&crate::CaseSummary, usize, String)> = None;
        for c in &cases {
            let kws = case_keywords(&c.name);
            let mut hits = Vec::new();
            for kw in &kws {
                if sample_text.contains(kw) {
                    hits.push(kw.clone());
                }
            }
            if !hits.is_empty() {
                let score = hits.len();
                if best_case.as_ref().map(|b| score > b.1).unwrap_or(true) {
                    best_case = Some((c, score, hits.join("、")));
                }
            }
        }

        if let Some((matched_case, _, matched_kws)) = best_case {
            let (folder_rel, folder_reason) = classify_subfolder(&sample_text);
            results.push(AnalyzedIncomingFile {
                source_path: p.to_string_lossy().to_string(),
                filename,
                size_label: format_size(size),
                status: "matched".into(),
                reason: format!("匹配关键词「{}」；{}", matched_kws, folder_reason),
                suggested_case_id: Some(matched_case.id.clone()),
                suggested_case_name: Some(matched_case.name.clone()),
                suggested_folder_rel: Some(folder_rel.into()),
            });
        } else {
            results.push(AnalyzedIncomingFile {
                source_path: p.to_string_lossy().to_string(),
                filename,
                size_label: format_size(size),
                status: "unknown".into(),
                reason: "未在文件名或文本头部匹配到已有案件特征，请选择处理方式".into(),
                suggested_case_id: None,
                suggested_case_name: None,
                suggested_folder_rel: None,
            });
        }
    }
    Ok(results)
}

fn copy_file_safe(src: &Path, dest: &Path) -> std::io::Result<()> {
    crate::toolkit::copy_exclusive(src, dest)
}

// Without a legacy parent, staging belongs to the application's private data area.
fn temp_parent(root_dir: &str) -> Result<PathBuf, String> {
    if root_dir.trim().is_empty() { app_support_dir() } else { Ok(expand_tilde(root_dir)) }
}

fn temp_destination(root_dir: &str) -> Result<PathBuf, String> {
    let root = temp_parent(root_dir)?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    crate::case_subdir(&root, Path::new("_临时文件区"))
}

fn copy_unique(src: &Path, dest_dir: &Path) -> Result<PathBuf, String> {
    if src.is_symlink() { return Err("禁止导入符号链接".into()); }
    fs::create_dir_all(dest_dir).map_err(|e| format!("创建目标目录失败: {e}"))?;
    let is_dir = src.is_dir();
    if is_dir {
        if let (Ok(c_src), Ok(c_dest)) = (fs::canonicalize(src), fs::canonicalize(dest_dir)) {
            if c_dest.starts_with(&c_src) {
                return Err("不能将文件夹复制到其自身或子目录中".into());
            }
        }
    }
    let stem = if is_dir { src.file_name() } else { src.file_stem() }
        .and_then(|s| s.to_str())
        .unwrap_or("item");
    let ext = if is_dir {
        None
    } else {
        src.extension().and_then(|s| s.to_str())
    };
    let mut candidate = dest_dir.join(src.file_name().ok_or("无效源路径")?);
    let mut counter = 1;
    loop {
        let claim = if is_dir { fs::create_dir(&candidate) } else { copy_file_safe(src, &candidate) };
        match claim {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("导入「{}」失败：{e}", src.display())),
        }
        let next_name = match ext {
            Some(e) => format!("{}-{}.{}", stem, counter, e),
            None => format!("{}-{}", stem, counter),
        };
        candidate = dest_dir.join(next_name);
        counter += 1;
    }
    if is_dir { copy_dir_contents(src, &candidate)?; }
    Ok(candidate)
}

fn copy_dir_recursive(src: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir(dest).map_err(|e| format!("创建目录失败: {e}"))?;
    copy_dir_contents(src, dest)
}

fn copy_dir_contents(src: &Path, dest: &Path) -> Result<(), String> {
    let entries = fs::read_dir(src).map_err(|e| format!("读取源目录失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取导入目录失败：{e}"))?;
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let from = entry.path();
        let kind = entry.file_type().map_err(|e| format!("读取来件失败：{e}"))?;
        let to = dest.join(&name);
        if kind.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if kind.is_file() {
            copy_file_safe(&from, &to).map_err(|e| format!("复制「{}」失败：{e}", from.display()))?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedPathInfo {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub item_count: usize,
}

fn count_items(p: &Path) -> usize {
    if p.is_symlink() { return 0; }
    if p.is_file() {
        return 1;
    }
    let mut c = 0;
    if let Ok(entries) = fs::read_dir(p) {
        for e in entries.flatten() {
            if e.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let sub = e.path();
            if sub.is_symlink() { continue; }
            if sub.is_dir() {
                c += count_items(&sub);
            } else {
                c += 1;
            }
        }
    }
    c
}

// Recheck the complete selection both at drop time and after the user
// chooses a destination. A cloud file can vanish while that dialog is open.
fn checked_sources(paths: &[String]) -> Result<Vec<PathBuf>, String> {
    if paths.is_empty() {
        return Err("未选择导入材料".into());
    }
    paths.iter().map(|raw| {
        let path = expand_tilde(raw);
        let meta = fs::metadata(&path)
            .map_err(|e| format!("导入材料不存在或无法访问「{}」：{e}", path.display()))?;
        if !meta.is_file() && !meta.is_dir() {
            return Err(format!("无法导入此类型的材料「{}」", path.display()));
        }
        Ok(path)
    }).collect()
}

fn copy_batch(sources: &[PathBuf], dest: &Path) -> Result<usize, String> {
    for (index, path) in sources.iter().enumerate() {
        copy_unique(path, dest).map_err(|e| format!(
            "导入未完成，已复制 {index}/{} 项，请核对目标目录后再重试。{e}", sources.len()
        ))?;
    }
    Ok(sources.len())
}

#[tauri::command]
pub fn inspect_dropped_paths(paths: Vec<String>) -> Result<Vec<DroppedPathInfo>, String> {
    let mut out = Vec::new();
    for p in checked_sources(&paths)? {
        let name = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let is_dir = p.is_dir();
        let item_count = count_items(&p);
        out.push(DroppedPathInfo {
            path: p.to_string_lossy().to_string(),
            name,
            is_dir,
            item_count,
        });
    }
    Ok(out)
}

/// A folder picked on this Mac is the case itself. Never synthesize a child or template.
#[tauri::command]
pub async fn link_case_folder(
    root_dir: String,
    folder: String,
    source_paths: Vec<String>,
) -> Result<crate::CaseSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sources = if source_paths.is_empty() { Vec::new() } else { checked_sources(&source_paths)? };
        link_local_folder(&root_dir, &expand_tilde(&folder), &sources)
    }).await.map_err(|e| format!("打开案件文件夹失败：{e}"))?
}

fn link_local_folder(root_dir: &str, folder: &Path, sources: &[PathBuf]) -> Result<crate::CaseSummary, String> {
    let canon = folder.canonicalize().map_err(|e| format!("无法打开案件文件夹：{e}"))?;
    if !canon.is_dir() || canon.parent().is_none() {
        return Err("请选择单个案件的文件夹".into());
    }
    let private_dir = app_support_dir()?.canonicalize().map_err(|e| e.to_string())?;
    if canon.starts_with(&private_dir.join("_临时文件区")) || private_dir.starts_with(&canon) {
        return Err("不能将应用数据目录、上级目录或临时文件区作为案件".into());
    }
    if !root_dir.trim().is_empty() {
        let root = expand_tilde(root_dir);
        let root = root.canonicalize().unwrap_or(root);
        if root.starts_with(&canon) || canon.starts_with(root.join("_临时文件区")) {
            return Err("请选择单个案件的文件夹，不能选择案件根目录、上级目录或临时文件区".into());
        }
    }
    fs::read_dir(&canon).map_err(|e| format!("无法读取所选文件夹：{e}"))?;
    let mut incoming = Vec::new();
    for src in sources {
        if src.is_symlink() { return Err("不能导入符号链接".into()); }
        let original = src.canonicalize().map_err(|e| format!("无法读取待归入材料：{e}"))?;
        if original.starts_with(&canon) { continue; }
        if canon.starts_with(&original) { return Err("不能将文件夹归入其子目录".into()); }
        incoming.push(original);
    }
    let mut case = crate::build_case_summary(&canon)?;
    {
        // Link, unlink and unhide share the same cross-process registry lock.
        let _lock = crate::identity_audit::lock_registry(&app_support_dir()?)?;
        let mut linked = crate::load_linked_cases()?;
        let hidden = crate::load_hidden_cases()?;
        if !linked.iter().any(|p| p == &case.path || expand_tilde(p).canonicalize().ok().as_ref() == Some(&canon)) {
            linked.push(case.path.clone());
            crate::save_linked_cases(&linked)?;
        }
        crate::unhide_locked(&canon, hidden)?;
    }
    if !incoming.is_empty() {
        copy_batch(&incoming, &canon).map_err(|e| format!("案件已关联，{e}"))?;
        case.file_count = crate::count_files_recursive(&canon);
    }
    Ok(case)
}

/// Option 1: Link dropped folder IN PLACE (single source of truth, ZERO copying!).
/// Only if loose files (not a single folder) are dropped, create a new case folder in root_dir.
#[tauri::command]
pub fn import_as_new_case(
    root_dir: String,
    source_paths: Vec<String>,
    case_name: String,
) -> Result<crate::CaseSummary, String> {
    let sources = checked_sources(&source_paths)?;
    if sources.len() == 1 && sources[0].is_dir() {
        return link_local_folder(&root_dir, &sources[0], &[]);
    }

    // Only older clients can request creation under a previously selected parent.
    if root_dir.trim().is_empty() {
        return Err("请先选择本地案件文件夹".into());
    }
    let clean = case_name.trim();
    if clean == "." || clean.is_empty() || clean.contains('/') || clean.contains('\\') || clean.contains("..") {
        return Err("案件名称不合法".into());
    }
    let root = expand_tilde(&root_dir);
    fs::create_dir_all(&root).map_err(|e| format!("无法访问根目录: {e}"))?;

    let mut case_dir = root.join(clean);
    let mut counter = 1;
    loop {
        match fs::create_dir(&case_dir) {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("创建案件目录失败：{e}")),
        }
        case_dir = root.join(format!("{}-{}", clean, counter));
        counter += 1;
    }

    copy_batch(&sources, &case_dir)?;

    // Ensure AGENTS.md exists for newly created case folder
    let agents_path = case_dir.join("AGENTS.md");
    if !agents_path.exists() {
        let id = uuid::Uuid::new_v4().to_string();
        let today = Local::now().format("%Y-%m-%d").to_string();
        let final_name = case_dir
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let md = format!(
            "# {name}\n\n## 案件基础信息\n- case_id: {id}\n- 建案日期: {today}\n- 案号: \n- 程序阶段: 一审\n- 我方地位: 我方为原告\n- 我方当事人: \n- 对方当事人: \n- 标的金额: \n",
            name = final_name,
            id = id,
            today = today
        );
        fs::File::create_new(agents_path).and_then(|mut f| f.write_all(md.as_bytes()))
            .map_err(|e| format!("已导入材料，写入案件信息失败：{e}"))?;
    }

    let case = crate::build_case_summary(&case_dir)?;
    crate::unhide_case(&case_dir)?;
    Ok(case)
}

/// Option 2: Import dropped folder/files into an existing case (root or chosen subfolder).
#[tauri::command]
pub async fn import_into_existing_case(
    source_paths: Vec<String>,
    target_case_path: String,
    target_sub_rel: Option<String>,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sources = checked_sources(&source_paths)?;
        let base = expand_tilde(&target_case_path);
        if !base.exists() {
            return Err(format!("目标案件目录不存在：{}", base.display()));
        }
        let dest_dir = match target_sub_rel.as_deref().map(str::trim) {
            Some(rel) if !rel.is_empty() => {
                let norm = rel.replace('\\', "/");
                if norm.contains("..") {
                    return Err("目标子目录路径不合法".into());
                }
                crate::case_subdir(&base, Path::new(&norm))?
            }
            _ => base,
        };
        fs::create_dir_all(&dest_dir)
            .map_err(|e| format!("创建目标子目录「{}」失败: {e}", dest_dir.display()))?;
        copy_batch(&sources, &dest_dir)
    })
    .await
    .map_err(|e| format!("归入已有案件任务异常: {e}"))?
}

/// Option 3: Import dropped folder/files into the root `_临时文件区`.
#[tauri::command]
pub fn import_into_temp_area(
    root_dir: String,
    source_paths: Vec<String>,
) -> Result<Vec<TempFileEntry>, String> {
    let sources = checked_sources(&source_paths)?;
    let temp_dir = temp_destination(&root_dir)?;
    copy_batch(&sources, &temp_dir)?;
    list_temp_files(root_dir)
}

#[tauri::command]
pub fn ingest_file_to_case(
    source_path: String,
    target_case_path: String,
    target_folder_rel: String,
) -> Result<String, String> {
    let src = expand_tilde(&source_path);
    if !src.exists() {
        return Err("源文件不存在".into());
    }
    let clean_rel = target_folder_rel.trim().trim_start_matches('/');
    if clean_rel.contains("..") {
        return Err("目标子目录路径不合法".into());
    }
    let dest_dir = crate::case_subdir(&expand_tilde(&target_case_path), Path::new(&clean_rel))?;
    let saved = copy_unique(&src, &dest_dir)?;
    Ok(saved.to_string_lossy().to_string())
}

#[tauri::command]
pub fn ingest_file_to_temp(root_dir: String, source_path: String) -> Result<TempFileEntry, String> {
    let src = expand_tilde(&source_path);
    if !src.exists() {
        return Err("源文件不存在".into());
    }
    let temp_dir = temp_destination(&root_dir)?;
    let saved = copy_unique(&src, &temp_dir)?;
    let filename = saved
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    Ok(TempFileEntry {
        id: saved.to_string_lossy().to_string(),
        filename,
        path: saved.to_string_lossy().to_string(),
        added_at: Local::now().format("%m-%d %H:%M").to_string(),
    })
}

#[tauri::command]
pub fn list_temp_files(root_dir: String) -> Result<Vec<TempFileEntry>, String> {
    let temp_dir = temp_parent(&root_dir)?.join("_临时文件区");
    if temp_dir.is_symlink() { return Err("临时文件区不能是符号链接".into()); }
    if !temp_dir.exists() {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(&temp_dir) {
        for e in entries.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            // `addedAt` is rendered as a timestamp by the panel. Approximate the
            // add time with mtime — copied files keep their copy time.
            let added_at = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .map(|t| {
                    let dt: chrono::DateTime<Local> = t.into();
                    dt.format("%m-%d %H:%M").to_string()
                })
                .unwrap_or_else(|| "未知".into());
            out.push(TempFileEntry {
                id: p.to_string_lossy().to_string(),
                filename: if p.is_dir() { format!("{}/", name) } else { name },
                path: p.to_string_lossy().to_string(),
                added_at,
            });
        }
    }
    out.sort_by(|a, b| a.filename.cmp(&b.filename));
    Ok(out)
}

fn safe_case_slug(case_id: &str) -> String {
    crate::canonical_case_storage_key(case_id)
}

fn collect_case_files(base: &Path, current: &Path, out: &mut Vec<(PathBuf, String)>) -> Result<(), String> {
    let failed = |err: std::io::Error| format!("目录读取不完整，未更新全文索引：{err}");
    for entry in fs::read_dir(current).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let name = entry.file_name().into_string().map_err(|_| "文件名无法识别，未更新全文索引")?;
        if name.starts_with('.') { continue; }
        let p = entry.path();
        let kind = entry.file_type().map_err(failed)?;
        if kind.is_dir() {
            collect_case_files(base, &p, out)?;
        } else if kind.is_file() {
            let rel = p.strip_prefix(base).map_err(|_| "索引路径不在本案内")?
                .to_string_lossy().replace('\\', "/");
            // Do not index a companion draft as a second original.
            if let Some(orig) = rel.strip_prefix("材料文本/").and_then(|s| s.strip_suffix(".md")) {
                if base.join(orig).try_exists().map_err(failed)? { continue; }
            }
            if let Some(orig) = rel.strip_suffix(".md") {
                if orig.contains('.') && base.join(orig).try_exists().map_err(failed)? { continue; }
            }
            out.push((p, rel));
        }
    }
    Ok(())
}

// Parse only a complete header. A malformed declaration must never be
// reinterpreted as an unlabelled legacy transcript.
pub(crate) fn strip_markdown_frontmatter(raw: &str) -> Option<(HashMap<String, String>, String)> {
    let text = raw.trim_start_matches('\u{feff}');
    let mut headers = HashMap::new();
    let mut lines = text.split_inclusive('\n');
    let opening = lines.next().unwrap_or_default();
    if opening.trim_end() != "---" {
        return Some((headers, text.trim().to_string()));
    }
    let mut offset = opening.len();
    for line in lines {
        offset += line.len();
        if line.trim_end() == "---" {
            return Some((headers, text[offset..].trim().to_string()));
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_lowercase();
            if matches!(key.as_str(), "source" | "content_hash" | "sha256" | "source_sha256" | "status" | "engine")
                && (headers.contains_key(&key) || v.trim().trim_matches(['"', '\'']).is_empty()) {
                return None;
            }
            headers.insert(key, v.trim().to_string());
        }
    }
    None
}

fn is_usable_reusable_markdown(body: &str, verified_hash: bool) -> bool {
    let t = body.trim();
    if t.is_empty() || (!verified_hash && t.chars().count() < 12) {
        return false;
    }
    if t.contains("（扫描/图片页，待本地 OCR 识别）")
        || t.contains("待本机离线 OCR 识别")
        || t.contains("待本地 OCR 识别")
        || t.contains("等待本机 OCR")
        || t == "（空白或无可识别文字）"
    {
        return false;
    }
    true
}

const ANCHOR_TERMS: [&str; 10] = [
    "违约金",
    "质量异议",
    "签收",
    "验收合格",
    "律师费",
    "开庭",
    "回购",
    "管辖",
    "保全",
    "利息",
];

fn extract_anchor_terms(text: &str) -> HashSet<String> {
    let mut anchors = HashSet::new();
    for term in ANCHOR_TERMS {
        if text.contains(term) {
            anchors.insert(term.to_string());
        }
    }
    anchors
}

/// Build cross-document knowledge links in strictly deterministic order (canonical ANCHOR_TERMS order + sorted rel_path)
/// so the UI list NEVER shuffles across syncs or OCR updates.
fn build_deterministic_knowledge_links(
    term_to_docs: &HashMap<String, Vec<(String, String, usize)>>,
) -> Vec<KnowledgeLink> {
    let mut links = Vec::new();
    for term in ANCHOR_TERMS {
        let Some(occurrences) = term_to_docs.get(term) else {
            continue;
        };
        let mut sorted_occ = occurrences.clone();
        sorted_occ.sort_by(|a, b| a.0.cmp(&b.0).then(a.2.cmp(&b.2)));
        let mut unique_files: Vec<(String, String, usize)> = Vec::new();
        for occ in sorted_occ {
            if !unique_files.iter().any(|u| u.0 == occ.0) {
                unique_files.push(occ);
            }
        }
        if unique_files.len() >= 2 {
            let a = &unique_files[0];
            let b = &unique_files[1];
            links.push(KnowledgeLink {
                id: format!("lk-{}", term),
                title: format!("「{}」跨文档关联", term),
                detail: format!("{} ↔ {}", a.1, b.1),
                source_rel_path: a.0.clone(),
                target_rel_path: b.0.clone(),
                para_index: a.2,
            });
        }
    }
    links
}

/// Full-file streaming SHA-256 hash in 64KB chunks (#12): zero sampling blind spots even on 10MB+ PDFs!
pub(crate) fn file_content_hash(path: &Path) -> String {
    use std::io::Read;
    let Ok(mut f) = fs::File::open(path) else {
        return String::new();
    };
    let mut hasher = crate::Sha256Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => hasher.update(&buf[..n]),
            Err(_) => return String::new(),
        }
    }
    hasher.finalize()[..16].to_string()
}

/// Collision-free Markdown mirror filename for any relative path (distinguishes `a/b.txt` vs `a__b.txt`).
pub(crate) fn canonical_md_filename(rel_path: &str) -> String {
    let norm = rel_path.replace('\\', "/");
    let h = crate::sha256_hex(norm.as_bytes());
    let stem: String = norm
        .replace('/', "__")
        .chars()
        .take(80)
        .collect();
    format!("{}_{}.md", stem, &h[..8])
}

/// Split indexed text preserving `[第 X 页]` markers attached to each page's body (#10).
pub(crate) fn split_indexed_paragraphs(raw: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut current = String::new();
    let mut paged = false;
    let normalized = raw.replace("\r\n", "\n");
    for line in normalized.split(['\n', '\r']) {
        let line = line.trim();
        if line.is_empty() {
            if !paged && !current.is_empty() { result.push(std::mem::take(&mut current)); }
            continue;
        }
        if paragraph_page(line).is_some() {
            if !current.is_empty() { result.push(std::mem::take(&mut current)); }
            paged = true;
        }
        if !current.is_empty() { current.push('\n'); }
        current.push_str(line);
    }
    if !current.is_empty() { result.push(current); }
    result
}

fn page_line(line: &str) -> Option<(usize, &str)> {
    let (number, body) = line.trim_start().strip_prefix("[第")?.split_once("页]")?;
    let digits = number.trim_matches([' ', '\t', '　']);
    if !digits.bytes().all(|b| b.is_ascii_digit()) { return None; }
    let page = digits.parse::<usize>().ok()?;
    (page > 0 && page <= 9_007_199_254_740_991).then_some((page, body.trim()))
}

pub(crate) fn paragraph_page(para: &str) -> Option<usize> {
    page_line(para).map(|(page, _)| page)
}

pub(crate) fn file_mtime_and_size(path: &Path) -> (u64, u64) {
    match fs::metadata(path) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (mtime, m.len())
        }
        Err(_) => (0, 0),
    }
}

struct DocStatusStats {
    indexed_count: usize,
    pending_ocr_count: usize,
    empty_ocr_count: usize,
    failed_ocr_count: usize,
    ignored_ocr_count: usize,
    non_ocr_count: usize,
    ocr_issues: Vec<OcrIssueItem>,
    ignored_ocr_items: Vec<OcrIssueItem>,
}

fn summarize_docs_counts(docs: &[IndexedDocRecord]) -> DocStatusStats {
    let mut stats = DocStatusStats {
        indexed_count: 0,
        pending_ocr_count: 0,
        empty_ocr_count: 0,
        failed_ocr_count: 0,
        ignored_ocr_count: 0,
        non_ocr_count: 0,
        ocr_issues: Vec::new(),
        ignored_ocr_items: Vec::new(),
    };
    for d in docs {
        match d.status.as_str() {
            "indexed" => stats.indexed_count += 1,
            "pending_local_ocr" => stats.pending_ocr_count += 1,
            "ocr_empty" => {
                stats.empty_ocr_count += 1;
                stats.ocr_issues.push(OcrIssueItem {
                    rel_path: d.rel_path.clone(),
                    file_name: d.file_name.clone(),
                    status: d.status.clone(),
                    reason: d.ocr_error.clone(),
                });
            }
            "ocr_failed" => {
                stats.failed_ocr_count += 1;
                stats.ocr_issues.push(OcrIssueItem {
                    rel_path: d.rel_path.clone(),
                    file_name: d.file_name.clone(),
                    status: d.status.clone(),
                    reason: d.ocr_error.clone(),
                });
            }
            "ocr_ignored" => {
                stats.ignored_ocr_count += 1;
                stats.ignored_ocr_items.push(OcrIssueItem {
                    rel_path: d.rel_path.clone(),
                    file_name: d.file_name.clone(),
                    status: d.status.clone(),
                    reason: d.ocr_error.clone(),
                });
            }
            _ => stats.non_ocr_count += 1,
        }
    }
    stats.ocr_issues.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    stats.ignored_ocr_items.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    stats
}

fn write_case_overview_md(base: &Path, md_dir: &Path, docs: &[IndexedDocRecord]) {
    let case_name = base
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let stats = summarize_docs_counts(docs);
    let mut breakdown = vec![
        format!("已索引 {} 份", stats.indexed_count),
        format!("待本机 OCR {} 份", stats.pending_ocr_count),
    ];
    if stats.empty_ocr_count > 0 {
        breakdown.push(format!("未识别到文字待核 {} 份", stats.empty_ocr_count));
    }
    if stats.failed_ocr_count > 0 {
        breakdown.push(format!("OCR 失败待核 {} 份", stats.failed_ocr_count));
    }
    if stats.non_ocr_count > 0 {
        breakdown.push(format!("非文本附件 {} 份", stats.non_ocr_count));
    }
    let mut lines = vec![
        format!("# {} · 案件全貌索引", case_name),
        format!(
            "> 自动同步时间：{} · 共 {} 份材料（{}）",
            Local::now().format("%Y-%m-%d %H:%M:%S"),
            docs.len(),
            breakdown.join("，")
        ),
        String::new(),
        "## 材料清单与摘录".to_string(),
        String::new(),
    ];
    for (i, d) in docs.iter().enumerate() {
        let (badge, fallback_preview) = match d.status.as_str() {
            "indexed" => ("已索引", "（已索引文本）".to_string()),
            "pending_local_ocr" => ("待OCR", "（扫描件/图片，待本机 OCR 识别）".to_string()),
            "ocr_empty" => (
                "未识别到文字待核",
                d.ocr_error
                    .clone()
                    .unwrap_or_else(|| "（本机 OCR 未识别到文字，待人工核验）".to_string()),
            ),
            "ocr_failed" => (
                "OCR失败待核",
                d.ocr_error
                    .clone()
                    .unwrap_or_else(|| "（本机 OCR 识别失败，待核验或重试）".to_string()),
            ),
            "ocr_ignored" => (
                "已核验无文字",
                d.ocr_error
                    .clone()
                    .unwrap_or_else(|| "（人工核验确认为纯图/空白页，无需文字识别）".to_string()),
            ),
            "non_ocr_media" => ("非文本附件", "（音视频或非文本附件，不参与图片 OCR）".to_string()),
            _ => ("待核", "（状态待核）".to_string()),
        };
        let preview = d
            .paragraphs
            .first()
            .map(|p| p.chars().take(90).collect::<String>())
            .unwrap_or(fallback_preview);
        lines.push(format!(
            "{}. **[{}]** `{}` — {}",
            i + 1,
            badge,
            d.rel_path,
            preview.replace('\n', " ")
        ));
    }
    let index = md_dir.join("_案件全貌索引.md");
    // Never replace a manually maintained index. Detect edits to our own
    // generated copy by checking the checksum of the previous body.
    if index.is_symlink() || md_dir.is_symlink() { return; }
    if index.exists() {
        let Ok(old) = fs::read_to_string(&index) else { return; };
        let Some((body, tag)) = old.rsplit_once("\n<!-- folion-index:") else { return; };
        if tag.trim_end() != format!("{} -->", crate::sha256_hex(body.as_bytes())) { return; }
    }
    let body = lines.join("\n");
    let tagged = format!("{body}\n<!-- folion-index:{} -->\n", crate::sha256_hex(body.as_bytes()));
    let _ = atomic_write_text(&index, &tagged);
}

pub(crate) fn sync_case_markdown_index_inner(
    case_id: String,
    case_path: String,
    app: Option<&AppHandle>,
) -> Result<KnowledgeSummary, String> {
    sync_case_markdown_index_inner_ex(case_id, case_path, app, &HashSet::new())
}

fn sync_case_markdown_index_inner_ex(
    case_id: String,
    case_path: String,
    app: Option<&AppHandle>,
    skip_recover_rels: &HashSet<String>,
) -> Result<KnowledgeSummary, String> {
    let lock = case_index_lock(&case_id);
    let _index_guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    let base = expand_tilde(&case_path);
    if !base.exists() {
        return Err("案件目录不存在".into());
    }
    let cfg = load_workspace_config_inner();
    let storage_mode = if cfg.md_storage_mode == "app_support" {
        "app_support".to_string()
    } else {
        "case_hidden".to_string()
    };

    let idx_dir = app_support_dir()?
        .join("index")
        .join(safe_case_slug(&case_id));
    fs::create_dir_all(&idx_dir).map_err(|e| format!("创建索引目录失败: {e}"))?;

    let md_dir = if storage_mode == "case_hidden" {
        base.join(".clearfolio-md")
    } else {
        idx_dir.join("md")
    };
    if md_dir.is_symlink() { return Err("底稿目录不可为链接".into()); }
    fs::create_dir_all(&md_dir).map_err(|e| format!("创建 Markdown 镜像目录失败: {e}"))?;

    // Load previous index for incremental mtime + size comparison
    let (previous, mut missing) = read_index_for_sync(&idx_dir.join("index.json"), &case_id, true)?
        .map(|index| (index.docs, index.missing)).unwrap_or_default();
    let prev_docs: HashMap<String, IndexedDocRecord> = previous.into_iter()
        .map(|doc| (doc.rel_path.clone(), doc))
        .collect();

    let mut files = Vec::new();
    collect_case_files(&base, &base, &mut files)?;
    files.sort_by(|a, b| a.1.cmp(&b.1));
    let total_files = files.len();
    let collisions = drafts::collisions(files.iter().map(|(_, rel)| rel.as_str()));
    let moves = relocation::Moves::new(&files, prev_docs.values().chain(missing.iter()), &base, &idx_dir, &collisions);

    let mut docs = Vec::new();
    let mut updated_count = 0usize;
    let mut term_to_docs: HashMap<String, Vec<(String, String, usize)>> = HashMap::new();

    for (idx, (abs_path, rel_path)) in files.into_iter().enumerate() {
        let file_name = abs_path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let metadata = || fs::symlink_metadata(&abs_path)
            .map_err(|e| format!("无法确认原件版本，未更新全文索引：{e}"));
        let initial = metadata()?;
        if !initial.is_file() { return Err("原件已移动或变为链接，未更新全文索引".into()); }
        let (mtime, size) = file_mtime_and_size(&abs_path);
        let content_hash = file_content_hash(&abs_path);
        if content_hash.is_empty() {
            return Err(format!("无法读取原件「{rel_path}」，未更新全文索引"));
        }
        let check_version = || -> Result<(), String> {
            if crate::file_revision(&initial) != crate::file_revision(&metadata()?) {
                return Err(format!("同步期间「{rel_path}」已变更，请重新同步"));
            }
            Ok(())
        };
        let file_identity = crate::file_identity(&initial);
        let prior = moves.previous(&file_identity, &rel_path, &content_hash, size);
        let safe_md_name = canonical_md_filename(&rel_path);
        let mut md_path = md_dir.join(&safe_md_name);
        // A reviewed older version belongs to the user. Keep it in place and
        // use a separate local mirror for this version of the original.
        let conflicting = !file_identity.is_empty() && prev_docs.get(&rel_path).is_some_and(|d|
            !d.file_identity.is_empty() && d.file_identity != file_identity && d.content_hash == content_hash);
        let stored_private = prev_docs.get(&rel_path).filter(|d|
            !file_identity.is_empty() && d.file_identity == file_identity &&
            Path::new(&d.md_path) != md_path && relocation::private_mirror(
                &idx_dir, &content_hash, &file_identity, &safe_md_name, Path::new(&d.md_path)));
        let isolated = conflicting || stored_private.is_some();
        if let Some(saved) = stored_private {
            md_path = PathBuf::from(&saved.md_path);
        } else if conflicting {
            md_path = relocation::private_dir(&idx_dir, &content_hash, &file_identity).join(&safe_md_name);
        }
        let resolve = |target: &Path| {
            let source = drafts::Source {
                base: &base, rel: &rel_path, mtime, hash: &content_hash, target, collisions: &collisions,
            };
            if isolated { source.direct() } else { source.resolve() }
        };
        let mut draft = if skip_recover_rels.contains(&rel_path) { None } else { resolve(&md_path) };
        if !isolated && draft.as_ref().is_none_or(|d| d.origin.is_some()) && drafts::protected(&md_path) {
            md_path = idx_dir.join("versions").join(&content_hash).join(&safe_md_name);
            if !skip_recover_rels.contains(&rel_path) {
                draft = resolve(&md_path);
            }
        }
        // Resolve the identity-bound draft even when the destination name
        // already has a valid mirror. A same-hash mirror can predate the move.
        if !skip_recover_rels.contains(&rel_path) {
            if let Some(old) = prior.filter(|p| p.status == "indexed") {
                if let Some(mirror) = moves.staged(&file_identity).or_else(|| relocation::relocated_mirror(
                    old, &base, &idx_dir, &rel_path, &content_hash, mtime, size, &collisions,
                )) {
                    let (_, body) = strip_markdown_frontmatter(&mirror).ok_or("改名底稿头部不完整")?;
                    if draft.as_ref().is_none_or(|d| d.body != body) {
                        if draft.is_some() || drafts::protected(&md_path) {
                            md_path = relocation::private_dir(&idx_dir, &content_hash, &file_identity)
                                .join(uuid::Uuid::new_v4().to_string()).join(&safe_md_name);
                        }
                        check_version()?;
                        drafts::write_mirror(&md_path, &mirror)?;
                        draft = Some(drafts::Draft { body, origin: None });
                    }
                }
            }
        }
        let md_path_str = md_path.to_string_lossy().to_string();

        // Incremental check: require content_hash + mtime + size + md_path match (#12)
        let ext_lower = abs_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let reused = prev_docs.get(&rel_path).filter(|prev| {
            let stale_wrong_ocr = matches!(
                prev.status.as_str(),
                "pending_local_ocr" | "ocr_empty" | "ocr_failed"
            ) && !is_ocr_candidate_ext(&ext_lower);
            let hash_matches = !content_hash.is_empty() && prev.content_hash == content_hash;
            !stale_wrong_ocr
                && !conflicting
                && hash_matches
                && prev.mtime == mtime
                && prev.size == size
                && prev.md_path == md_path_str
                && ((prev.status == "indexed" && md_path.exists())
                    || prev.status == "pending_local_ocr"
                    || prev.status == "ocr_empty"
                    || prev.status == "ocr_failed"
                    || prev.status == "ocr_ignored"
                    || prev.status == "non_ocr_media")
        });

        // Original metadata alone cannot invalidate a corrected or newly added draft.
        let reused = reused.or_else(|| prior.filter(|p|
            matches!(p.status.as_str(), "pending_local_ocr" | "ocr_failed" | "ocr_empty" | "ocr_ignored")
                && is_ocr_candidate_ext(&ext_lower)));
        let ignored = reused.is_some_and(|prev| prev.status == "ocr_ignored");
        if ignored {
            draft = None;
        }
        let (status, ocr_error, paragraphs) = if let Some(draft) = draft {
            let paras = split_indexed_paragraphs(&draft.body);
            let unchanged = reused.is_some_and(|p| p.status == "indexed" && p.paragraphs == paras);
            if !unchanged {
                updated_count += 1;
                if let Some(origin) = draft.origin {
                    let md_body = format!(
                        "---\nsource: {rel_path}\nmtime: {mtime}\nsize: {size}\ncontent_hash: {content_hash}\nstatus: reused_local_md\nreused_from: {origin}\nsynced_at: {}\n---\n\n{}\n",
                        Local::now().format("%Y-%m-%d %H:%M:%S"),
                        draft.body
                    );
                    check_version()?;
                    drafts::write_mirror(&md_path, &md_body)
                        .map_err(|e| format!("写入复用 Markdown 镜像失败（{}）：{e}", md_path.display()))?;
                }
            }
            ("indexed".to_string(), None, paras)
        } else if let Some(prev) = reused.filter(|p| p.status != "indexed") {
            (prev.status.clone(), prev.ocr_error.clone(), prev.paragraphs.clone())
        } else {
            updated_count += 1;
            if let Some(a) = app {
                let _ = a.emit(
                    "clearfolio://bg-progress",
                    BgProgressEvent {
                        kind: "md".into(),
                        case_id: case_id.clone(),
                        current: idx + 1,
                        total: total_files,
                        file_name: file_name.clone(),
                        done: false,
                    },
                );
            }
            let (text_opt, st) = extract_local_text(&abs_path);
            check_version()?;
            if let Some(raw_text) = text_opt {
                let md_body = format!(
                    "---\nsource: {}\nmtime: {}\nsize: {}\ncontent_hash: {}\nstatus: {}\nsynced_at: {}\n---\n\n# {}\n\n{}\n",
                    rel_path,
                    mtime,
                    size,
                    content_hash,
                    st,
                    Local::now().format("%Y-%m-%d %H:%M:%S"),
                    file_name,
                    raw_text
                );
                drafts::write_mirror(&md_path, &md_body)
                    .map_err(|e| format!("写入 Markdown 镜像失败（{}）：{e}", md_path.display()))?;
                let paras = split_indexed_paragraphs(&raw_text);
                (st.to_string(), None, paras)
            } else {
                (st.to_string(), None, vec![])
            }
        };

        check_version()?;
        if status == "indexed" {
            for (pi, para) in paragraphs.iter().enumerate() {
                for term in extract_anchor_terms(para) {
                    term_to_docs
                        .entry(term)
                        .or_default()
                        .push((rel_path.clone(), file_name.clone(), pi));
                }
            }
        }

        docs.push(IndexedDocRecord {
            file_identity,
            rel_path,
            file_name,
            md_path: md_path_str,
            status,
            mtime,
            size,
            content_hash,
            ocr_error,
            paragraphs,
        });
    }

    // The new index excludes absent files. Keep sidecars for recovery,
    // including quoted YAML and mirrors produced by other applications.
    // Changes in this case must never cancel another case's OCR.
    write_case_overview_md(&base, &md_dir, &docs);

    // Build cross-document knowledge links in strictly deterministic order
    let links = build_deterministic_knowledge_links(&term_to_docs);

    let stats = summarize_docs_counts(&docs);
    let summary = KnowledgeSummary {
        case_id: case_id.clone(),
        indexed_count: stats.indexed_count,
        pending_ocr_count: stats.pending_ocr_count,
        empty_ocr_count: stats.empty_ocr_count,
        failed_ocr_count: stats.failed_ocr_count,
        ignored_ocr_count: stats.ignored_ocr_count,
        non_ocr_count: stats.non_ocr_count,
        ocr_issues: stats.ocr_issues,
        ignored_ocr_items: stats.ignored_ocr_items,
        last_ocr_run: None,
        link_count: links.len(),
        links,
        updated_at: Local::now().format("%H:%M:%S").to_string(),
        updated_count,
        md_dir: md_dir.to_string_lossy().to_string(),
        storage_mode,
    };

    relocation::remember_missing(&mut missing, prev_docs.into_values(), &docs);
    let idx_file = CaseIndexFile {
        missing,
        summary: summary.clone(),
        docs,
    };
    let json = serde_json::to_string_pretty(&idx_file).map_err(|e| e.to_string())?;
    atomic_write_text(&idx_dir.join("index.json"), &json).map_err(|e| format!("写入索引失败: {e}"))?;

    if let Some(a) = app {
        let _ = a.emit(
            "clearfolio://bg-progress",
            BgProgressEvent {
                kind: "md".into(),
                case_id,
                current: total_files,
                total: total_files,
                file_name: String::new(),
                done: true,
            },
        );
    }

    Ok(summary)
}

#[tauri::command]
pub async fn sync_case_markdown_index(
    app: AppHandle,
    case_id: String,
    case_path: String,
) -> Result<KnowledgeSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        sync_case_markdown_index_inner(case_id, case_path, Some(&app))
    })
    .await
    .map_err(|e| format!("后台索引任务异常: {e}"))?
}

#[tauri::command]
pub fn get_case_knowledge_summary(case_id: String) -> Result<Option<KnowledgeSummary>, String> {
    let p = app_support_dir()?
        .join("index")
        .join(safe_case_slug(&case_id))
        .join("index.json");
    if !p.exists() {
        return Ok(None);
    }
    let parsed = read_case_index(&p, &case_id)?;
    Ok(Some(parsed.summary))
}

#[tauri::command]
pub fn search_case_knowledge(
    case_id: String,
    query: String,
) -> Result<Vec<KnowledgeSearchHit>, String> {
    let path = app_support_dir()?.join("index").join(safe_case_slug(&case_id)).join("index.json");
    if !path.try_exists().map_err(|e| format!("读取索引失败: {e}"))? {
        return Ok(vec![]);
    }
    search::matches(&path, &case_id, &search::terms(&query), search::LIMIT)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseRefInput {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSearchHit {
    pub case_id: String,
    pub case_name: String,
    pub rel_path: String,
    pub file_name: String,
    pub para_index: usize,
    pub page: Option<usize>,
    pub snippet: String,
}

#[tauri::command]
pub fn search_all_cases_knowledge(
    cases: Vec<CaseRefInput>,
    query: String,
) -> Result<Vec<GlobalSearchHit>, String> {
    let report = search_all_cases_report(cases, query)?;
    if report.unreadable > 0 {
        return Err(format!("有 {} 个案件的索引读取失败，检索不完整", report.unreadable));
    }
    Ok(report.hits)
}

#[tauri::command]
pub fn search_all_cases_report(
    cases: Vec<CaseRefInput>,
    query: String,
) -> Result<search::SearchReport, String> {
    Ok(search::collect(&app_support_dir()?.join("index"), cases, &query))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRuntimeStatus {
    pub available: bool,
    pub python_path: String,
    pub script_path: String,
}

const EMBEDDED_LOCAL_OCR_PY: &str = include_str!("../../scripts/local_ocr.py");

fn find_local_ocr_env() -> Option<(PathBuf, PathBuf)> {
    let home = std::env::var("HOME").ok()?;
    let py = PathBuf::from(&home).join(".local/paddleocr-venv/bin/python");
    if !py.exists() {
        return None;
    }
    let dir = app_support_dir().ok()?.join("scripts");
    let _ = fs::create_dir_all(&dir);
    let script = dir.join("local_ocr.py");
    atomic_write_text(&script, EMBEDDED_LOCAL_OCR_PY).ok()?;
    Some((py, script))
}

#[tauri::command]
pub fn get_ocr_runtime_status() -> OcrRuntimeStatus {
    match find_local_ocr_env() {
        Some((py, script)) => OcrRuntimeStatus {
            available: true,
            python_path: py.to_string_lossy().to_string(),
            script_path: script.to_string_lossy().to_string(),
        },
        None => OcrRuntimeStatus {
            available: false,
            python_path: String::new(),
            script_path: String::new(),
        },
    }
}

#[derive(Debug, Deserialize)]
struct OcrScriptOutput {
    status: String,
    text: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    pages: Option<HashMap<String, String>>,
    #[serde(default, rename = "lineCount")]
    line_count: Option<usize>,
    #[serde(default, rename = "softRestart")]
    soft_restart: bool,
}

struct PersistentOcrWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: std::sync::mpsc::Receiver<std::io::Result<String>>,
}

impl PersistentOcrWorker {
    fn spawn(py: &Path, script: &Path, expected_gen: u64) -> Result<Self, String> {
        let mut child = Command::new("nice")
            .args(["-n", "15"])
            .arg(py)
            .arg(script)
            .arg("--worker")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动本机 OCR 常驻进程失败: {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法打开 OCR Worker stdin".to_string())?;
        let stdout_pipe = child
            .stdout
            .take()
            .ok_or_else(|| "无法打开 OCR Worker stdout".to_string())?;
        let (tx, stdout) = std::sync::mpsc::sync_channel(8);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout_pipe).lines() {
                if tx.send(line).is_err() { break; }
            }
        });
        let mut worker = Self { child, stdin, stdout };
        loop {
            let line = worker.protocol_line(expected_gen)?;
            let lt = line.trim();
            if lt.starts_with('{') {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(lt) {
                    match v.get("type").and_then(|t| t.as_str()) {
                        Some("ready") => break,
                        Some("fatal") => {
                            let err = v
                                .get("error")
                                .and_then(|e| e.as_str())
                                .unwrap_or("OCR 模型加载失败")
                                .to_string();
                            return Err(err);
                        }
                        _ => {}
                    }
                }
            }
        }
        Ok(worker)
    }

    fn protocol_line(&mut self, expected_gen: u64) -> Result<String, String> {
        use std::sync::mpsc::RecvTimeoutError;
        use std::time::{Duration, Instant};
        let start = Instant::now();
        loop {
            if OCR_RUN_GEN.load(Ordering::SeqCst) != expected_gen {
                return Err("OCR_CANCELLED".into());
            }
            if start.elapsed() > Duration::from_secs(600) {
                return Err("本机识别进程超过 10 分钟未响应".into());
            }
            match self.stdout.recv_timeout(Duration::from_millis(200)) {
                Ok(line) => return line.map_err(|e| format!("读取本机识别结果失败：{e}")),
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => {
                    return match self.child.try_wait().ok().flatten().and_then(|s| s.code()) {
                        Some(137) => Err("OCR Worker 内存超 6GB，已保护性终止".into()),
                        Some(code) => Err(format!("OCR Worker 退出码 {code}")),
                        None => Err("OCR Worker 意外断开".into()),
                    };
                }
            }
        }
    }

    fn run_file<F>(
        &mut self,
        file_path: &Path,
        pages: Option<&[usize]>,
        expected_gen: u64,
        mut on_page_progress: F,
    ) -> Result<OcrScriptOutput, String>
    where
        F: FnMut(usize, usize),
    {
        if OCR_RUN_GEN.load(Ordering::SeqCst) != expected_gen {
            return Err("OCR_CANCELLED".to_string());
        }
        let req = serde_json::json!({
            "file": file_path.to_string_lossy(),
            "pages": pages,
        });
        let req_line = format!("{}\n", req);
        self.stdin
            .write_all(req_line.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("发送 OCR 任务失败: {e}"))?;

        loop {
            let line = self.protocol_line(expected_gen)?;
            let lt = line.trim();
            if !lt.starts_with('{') {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(lt) else {
                continue;
            };
            match v.get("type").and_then(|t| t.as_str()) {
                Some("page") => {
                    if OCR_RUN_GEN.load(Ordering::SeqCst) != expected_gen {
                        let _ = self.child.kill();
                        let _ = self.child.wait();
                        return Err("OCR_CANCELLED".to_string());
                    }
                    let done_p = v.get("donePages").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                    let total_p = v.get("totalPages").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                    if total_p > 0 {
                        on_page_progress(done_p, total_p);
                    }
                }
                Some("result") => {
                    let parsed: OcrScriptOutput = serde_json::from_value(v)
                        .map_err(|e| format!("解析 OCR 结果失败: {e}"))?;
                    return Ok(parsed);
                }
                _ => {}
            }
        }
    }

    fn shutdown(mut self) {
        let _ = self.stdin.write_all(b"{\"cmd\":\"quit\"}\n");
        let _ = self.stdin.flush();
        for _ in 0..20 {
            if matches!(self.child.try_wait(), Ok(Some(_))) { break; }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
}

impl Drop for PersistentOcrWorker {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[allow(dead_code)]
fn parse_ocr_stdout(stdout: &str) -> Option<OcrScriptOutput> {
    let trimmed = stdout.trim();
    if let Ok(parsed) = serde_json::from_str::<OcrScriptOutput>(trimmed) {
        return Some(parsed);
    }
    for line in trimmed.lines().rev() {
        let lt = line.trim();
        if lt.starts_with('{') {
            if let Ok(parsed) = serde_json::from_str::<OcrScriptOutput>(lt) {
                return Some(parsed);
            }
        }
    }
    None
}

fn parse_ocr_pages_map(parsed: &OcrScriptOutput) -> HashMap<usize, String> {
    let mut out = HashMap::new();
    if let Some(ref pages_map) = parsed.pages {
        for (k, v) in pages_map {
            if let Ok(pno) = k.trim().parse::<usize>() {
                if pno >= 1 {
                    out.insert(pno, v.clone());
                }
            }
        }
    }
    if out.is_empty() {
        if let Some(ref txt) = parsed.text {
            for para in split_indexed_paragraphs(txt) {
                if let Some((page, body)) = page_line(&para) {
                    out.insert(page, body.to_owned());
                }
            }
        }
    }
    out
}

/// Merge a single completed OCR record into the LATEST on-disk `index.json` under the per-case lock.
/// Never overwrites files concurrently added or updated while OCR was running!
/// Returns `Ok(true)` only when the record was genuinely written back to `index.json`,
/// `Ok(false)` when skipped because the source file disappeared or changed mid-flight,
/// and `Err(...)` when reading/parsing/writing `index.json` fails.
pub(crate) fn merge_ocr_doc_into_latest_index(
    case_id: &str,
    base: &Path,
    idx_path: &Path,
    updated_doc: IndexedDocRecord,
) -> Result<bool, String> {
    merge_indexed_draft(case_id, base, idx_path, updated_doc, None)
}

// Commit the mirror and its index entry under the same lock as incremental sync.
pub(crate) fn merge_indexed_draft(
    case_id: &str,
    base: &Path,
    idx_path: &Path,
    updated_doc: IndexedDocRecord,
    mirror: Option<&str>,
) -> Result<bool, String> {
    merge_checked_draft(case_id, base, idx_path, updated_doc, mirror, || Ok(()))
}

pub(crate) fn merge_checked_draft(
    case_id: &str,
    base: &Path,
    idx_path: &Path,
    updated_doc: IndexedDocRecord,
    mirror: Option<&str>,
    verify_review: impl FnOnce() -> Result<(), String>,
) -> Result<bool, String> {
    let lock = case_index_lock(case_id);
    let _index_guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut idx_file = read_case_index(idx_path, case_id)?;

    // Prune any files that no longer exist on disk
    let absent: Vec<_> = idx_file.docs.extract_if(.., |d| !base.join(&d.rel_path).exists()).collect();
    relocation::remember_missing(&mut idx_file.missing, absent.into_iter(), &idx_file.docs);

    let source = base.join(&updated_doc.rel_path);
    if !source.is_file() || (!updated_doc.content_hash.is_empty()
        && file_content_hash(&source) != updated_doc.content_hash) {
        return Ok(false);
    }
    verify_review()?;
    let target = PathBuf::from(&updated_doc.md_path);
    let adopting = mirror.is_some_and(|s| s.lines().take(8).any(|l| l == "engine: mineru_adopted"));
    let previous_mineru = adopting && drafts::replaceable_mineru(&target, &updated_doc.rel_path);
    if drafts::protected(&target) && !previous_mineru {
        if mirror.is_some() { return Ok(false); }
        // A late worker failure or older result cannot replace a confirmed draft.
        let raw = fs::read_to_string(&target).map_err(|e| e.to_string())?;
        let Some((_, body)) = strip_markdown_frontmatter(&raw) else { return Ok(false) };
        if updated_doc.status != "indexed" || split_indexed_paragraphs(&body) != updated_doc.paragraphs {
            return Ok(false);
        }
    }

    let slot = idx_file.docs.iter().position(|doc| doc.rel_path == updated_doc.rel_path);
    if let Some(i) = slot {
        let previous = &idx_file.docs[i];
        if !adopting && !previous.content_hash.is_empty() && previous.content_hash != updated_doc.content_hash {
            return Ok(false);
        }
    }
    let mut record = updated_doc;
    record.file_identity = crate::file_identity(&fs::metadata(&source).map_err(|e| e.to_string())?);
    let mut write_error = None;
    if let Some(body) = mirror {
        let write = if previous_mineru {
            let backup = target.with_extension(format!("{}.previous.md", uuid::Uuid::new_v4()));
            fs::copy(&target, &backup).map_err(|e| format!("旧分稿备份失败：{e}"))?;
            atomic_write_text(&target, body)
        } else {
            drafts::write_mirror(&target, body)
        };
        if let Err(err) = write {
            if slot.is_some_and(|i| idx_file.docs[i].status == "indexed") {
                return Err(err);
            }
            record.status = "ocr_failed".into();
            record.paragraphs.clear();
            record.ocr_error = Some(err.clone());
            write_error = Some(err);
        }
    }
    if let Some(i) = slot {
        idx_file.docs[i] = record;
    } else {
        idx_file.docs.push(record);
        idx_file.docs.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    }
    let mut term_to_docs: HashMap<String, Vec<(String, String, usize)>> = HashMap::new();
    for doc in &idx_file.docs {
        if doc.status == "indexed" {
            for (pi, para) in doc.paragraphs.iter().enumerate() {
                for term in extract_anchor_terms(para) {
                    term_to_docs
                        .entry(term)
                        .or_default()
                        .push((doc.rel_path.clone(), doc.file_name.clone(), pi));
                }
            }
        }
    }
    let stats = summarize_docs_counts(&idx_file.docs);
    let links = build_deterministic_knowledge_links(&term_to_docs);
    if !idx_file.summary.md_dir.is_empty() {
        write_case_overview_md(base, Path::new(&idx_file.summary.md_dir), &idx_file.docs);
    }
    idx_file.summary = KnowledgeSummary {
        case_id: case_id.to_string(),
        indexed_count: stats.indexed_count,
        pending_ocr_count: stats.pending_ocr_count,
        empty_ocr_count: stats.empty_ocr_count,
        failed_ocr_count: stats.failed_ocr_count,
        ignored_ocr_count: stats.ignored_ocr_count,
        non_ocr_count: stats.non_ocr_count,
        ocr_issues: stats.ocr_issues,
        ignored_ocr_items: stats.ignored_ocr_items,
        last_ocr_run: None,
        link_count: links.len(),
        links,
        updated_at: Local::now().format("%H:%M:%S").to_string(),
        updated_count: 1,
        md_dir: idx_file.summary.md_dir.clone(),
        storage_mode: idx_file.summary.storage_mode.clone(),
    };
    let json = serde_json::to_string_pretty(&idx_file).map_err(|e| e.to_string())?;
    atomic_write_text(idx_path, &json).map_err(|e| format!("写回索引失败: {e}"))?;
    if let Some(err) = write_error { return Err(err); }
    Ok(true)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OcrQueueMode {
    Pending,
    RetryFailed,
    RetryEmpty,
    RetryAttention,
}

impl OcrQueueMode {
    pub(crate) fn parse(raw: Option<&str>) -> Self {
        match raw.unwrap_or("pending").trim() {
            "retry_failed" => Self::RetryFailed,
            "retry_empty" => Self::RetryEmpty,
            "retry_attention" => Self::RetryAttention,
            _ => Self::Pending,
        }
    }

    pub(crate) fn as_str(&self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::RetryFailed => "retry_failed",
            Self::RetryEmpty => "retry_empty",
            Self::RetryAttention => "retry_attention",
        }
    }
}

enum ItemOcrOutcome {
    Text(String),
    Empty,
    Failed(String),
    WorkerFatal(String),
    Cancelled,
}

#[tauri::command]
pub fn cancel_local_ocr_queue() -> bool {
    OCR_RUN_GEN.fetch_add(1, Ordering::SeqCst);
    true
}

pub(crate) fn set_ocr_issue_ignored_inner(
    case_id: String,
    case_path: String,
    rel_path: String,
    ignored: bool,
    note: Option<String>,
) -> Result<KnowledgeSummary, String> {
    let base = expand_tilde(&case_path);
    let idx_dir = app_support_dir()?
        .join("index")
        .join(safe_case_slug(&case_id));
    let idx_path = idx_dir.join("index.json");
    if !idx_path.exists() {
        let _ = sync_case_markdown_index_inner(case_id.clone(), case_path.clone(), None)?;
    }

    let lock = case_index_lock(&case_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut idx_file = read_case_index(&idx_path, &case_id)?;

    let target = idx_file
        .docs
        .iter_mut()
        .find(|d| d.rel_path == rel_path)
        .ok_or_else(|| format!("未在索引中找到文件：{}", rel_path))?;

    let reviewable = matches!(target.status.as_str(), "pending_local_ocr" | "ocr_empty" | "ocr_failed");
    if (ignored && !reviewable) || (!ignored && target.status != "ocr_ignored") {
        return Err("识别状态已变化，请刷新后重新核对".into());
    }
    if target.content_hash.is_empty() || file_content_hash(&base.join(&rel_path)) != target.content_hash {
        return Err("原件已变化或无法读取，请重新同步后核对".into());
    }
    if ignored {
        target.status = "ocr_ignored".to_string();
        let clean_note = note
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "人工核验确认为纯图/空白页，无需文字识别".to_string());
        target.ocr_error = Some(clean_note);
    } else {
        target.status = "ocr_empty".to_string();
        target.ocr_error = Some("已恢复为待核，请核验原件或重试 OCR".to_string());
    }

    let stats = summarize_docs_counts(&idx_file.docs);
    if !idx_file.summary.md_dir.is_empty() {
        write_case_overview_md(&base, Path::new(&idx_file.summary.md_dir), &idx_file.docs);
    }
    let keep_last_run = if stats.empty_ocr_count == 0 && stats.failed_ocr_count == 0 {
        None
    } else {
        idx_file.summary.last_ocr_run.clone()
    };
    idx_file.summary = KnowledgeSummary {
        case_id: case_id.clone(),
        indexed_count: stats.indexed_count,
        pending_ocr_count: stats.pending_ocr_count,
        empty_ocr_count: stats.empty_ocr_count,
        failed_ocr_count: stats.failed_ocr_count,
        ignored_ocr_count: stats.ignored_ocr_count,
        non_ocr_count: stats.non_ocr_count,
        ocr_issues: stats.ocr_issues,
        ignored_ocr_items: stats.ignored_ocr_items,
        last_ocr_run: keep_last_run,
        link_count: idx_file.summary.links.len(),
        links: idx_file.summary.links.clone(),
        updated_at: Local::now().format("%H:%M:%S").to_string(),
        updated_count: 1,
        md_dir: idx_file.summary.md_dir.clone(),
        storage_mode: idx_file.summary.storage_mode.clone(),
    };

    let json = serde_json::to_string_pretty(&idx_file).map_err(|e| e.to_string())?;
    atomic_write_text(&idx_path, &json).map_err(|e| format!("写入索引失败: {e}"))?;
    Ok(idx_file.summary)
}

#[tauri::command]
pub fn set_ocr_issue_ignored(
    case_id: String,
    case_path: String,
    rel_path: String,
    ignored: bool,
    note: Option<String>,
) -> Result<KnowledgeSummary, String> {
    set_ocr_issue_ignored_inner(case_id, case_path, rel_path, ignored, note)
}

#[cfg(test)]
pub(crate) fn run_local_ocr_queue_with_env<F>(
    case_id: String,
    case_path: String,
    mode: OcrQueueMode,
    py: &Path,
    script: &Path,
    app: Option<&AppHandle>,
    on_before_item: F,
) -> Result<KnowledgeSummary, String>
where
    F: FnMut(usize, &str),
{
    run_local_ocr_queue_with_env_filtered(
        case_id,
        case_path,
        mode,
        None,
        py,
        script,
        app,
        on_before_item,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_local_ocr_queue_with_env_filtered<F>(
    case_id: String,
    case_path: String,
    mode: OcrQueueMode,
    target_rel_paths: Option<Vec<String>>,
    py: &Path,
    script: &Path,
    app: Option<&AppHandle>,
    mut on_before_item: F,
) -> Result<KnowledgeSummary, String>
where
    F: FnMut(usize, &str),
{
    let _worker = lock_ocr_process()?;
    let my_gen = OCR_RUN_GEN.load(Ordering::SeqCst);
    let base = expand_tilde(&case_path);
    let idx_dir = app_support_dir()?
        .join("index")
        .join(safe_case_slug(&case_id));
    let idx_path = idx_dir.join("index.json");
    if !idx_path.exists() {
        let _ = sync_case_markdown_index_inner(case_id.clone(), case_path.clone(), app)?;
    }

    let filter_set: Option<HashSet<String>> = target_rel_paths
        .filter(|v| !v.is_empty())
        .map(|v| v.into_iter().collect());

    let collisions;
    let target_tasks: Vec<(String, String, String)> = {
        let lock = case_index_lock(&case_id);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let idx_file = read_case_index(&idx_path, &case_id)?;
        collisions = drafts::collisions(idx_file.docs.iter().map(|d| d.rel_path.as_str()));
        idx_file
            .docs
            .into_iter()
            .filter(|d| {
                if !base.join(&d.rel_path).exists() {
                    return false;
                }
                // A single-file retry narrows the queue. It must not override
                // a successful recognition or a later manual ignore decision.
                if filter_set.as_ref().is_some_and(|set| !set.contains(&d.rel_path)) {
                    return false;
                }
                match mode {
                    OcrQueueMode::Pending => d.status == "pending_local_ocr",
                    OcrQueueMode::RetryFailed => d.status == "ocr_failed",
                    OcrQueueMode::RetryEmpty => d.status == "ocr_empty",
                    OcrQueueMode::RetryAttention => matches!(
                        d.status.as_str(),
                        "pending_local_ocr" | "ocr_failed" | "ocr_empty"
                    ),
                }
            })
            .map(|d| (d.rel_path, d.file_name, d.md_path))
            .collect()
    };

    let targeted_count = target_tasks.len();
    if targeted_count == 0 {
        let mut summary = sync_case_markdown_index_inner(case_id, case_path, None)?;
        summary.last_ocr_run = Some(OcrRunReport {
            mode: mode.as_str().into(),
            outcome: "noop".into(),
            targeted_count: 0,
            succeeded_count: 0,
            reused_count: 0,
            empty_count: 0,
            failed_count: 0,
            cancelled_count: 0,
            skipped_changed_count: 0,
            remaining_pending_count: summary.pending_ocr_count,
            cancelled: false,
            reason: Some("当前没有需要本次处理的待识别项".into()),
            finished_at: Local::now().format("%H:%M:%S").to_string(),
        });
        return Ok(summary);
    }

    let mut total_pending = targeted_count;
    let mut processed_pending = 0usize;
    let mut succeeded_count = 0usize;
    let mut reused_count = 0usize;
    let mut empty_count = 0usize;
    let mut failed_count = 0usize;
    let mut cancelled_count = 0usize;
    let mut skipped_changed_count = 0usize;
    let mut cancelled = false;
    let mut worker_fatal_err: Option<String> = None;
    let mut failure_reasons: Vec<String> = Vec::new();
    let mut merge_failed_rels: HashSet<String> = HashSet::new();
    let mut worker_opt: Option<PersistentOcrWorker> = None;

    let mut push_reason = |msg: String| {
        if !failure_reasons.iter().any(|r| r == &msg) && failure_reasons.len() < 4 {
            failure_reasons.push(msg);
        }
    };

    for (task_idx, (rel_path, file_name, md_path)) in target_tasks.into_iter().enumerate() {
        on_before_item(task_idx, &rel_path);
        if OCR_RUN_GEN.load(Ordering::SeqCst) != my_gen {
            cancelled = true;
            cancelled_count += targeted_count.saturating_sub(task_idx);
            break;
        }
        let abs = base.join(&rel_path);
        if !abs.exists() {
            total_pending = total_pending.saturating_sub(1);
            skipped_changed_count += 1;
            continue;
        }
        processed_pending += 1;
        if let Some(a) = app {
            let _ = a.emit(
                "clearfolio://bg-progress",
                BgProgressEvent {
                    kind: "ocr".into(),
                    case_id: case_id.clone(),
                    current: processed_pending,
                    total: total_pending.max(processed_pending).max(1),
                    file_name: file_name.clone(),
                    done: false,
                },
            );
        }

        let pre_ocr_hash = file_content_hash(&abs);
        let (mtime, size) = file_mtime_and_size(&abs);

        // Re-check if a reusable local Markdown draft appeared before spawning OCR (#REQ-001)
        let draft = drafts::Source {
            base: &base,
            rel: &rel_path,
            mtime,
            hash: &pre_ocr_hash,
            target: Path::new(&md_path),
            collisions: &collisions,
        }.resolve();
        if let Some(drafts::Draft { body: reused_body, origin }) = draft {
            let mirror = if let Some(reused_origin) = origin {
                let md_body = format!(
                    "---\nsource: {rel_path}\nmtime: {mtime}\nsize: {size}\ncontent_hash: {pre_ocr_hash}\nstatus: reused_local_md\nreused_from: {reused_origin}\nsynced_at: {}\n---\n\n{reused_body}\n",
                    Local::now().format("%Y-%m-%d %H:%M:%S")
                );
                Some(md_body)
            } else {
                None
            };
            let updated_record = IndexedDocRecord {
                file_identity: String::new(),
                rel_path: rel_path.clone(),
                file_name: file_name.clone(),
                md_path: md_path.clone(),
                status: "indexed".into(),
                mtime,
                size,
                content_hash: pre_ocr_hash,
                ocr_error: None,
                paragraphs: split_indexed_paragraphs(&reused_body),
            };
            match merge_indexed_draft(&case_id, &base, &idx_path, updated_record, mirror.as_deref()) {
                Ok(true) => reused_count += 1,
                Ok(false) => skipped_changed_count += 1,
                Err(merge_err) => {
                    failed_count += 1;
                    merge_failed_rels.insert(rel_path.clone());
                    push_reason(format!("合并写回索引失败：{merge_err}"));
                }
            }
            continue;
        }

        let ext_lower = abs
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();

        let pdf_pages_opt = if ext_lower == "pdf" {
            extract_pdf_pages_local(&abs)
        } else {
            None
        };
        let scanned_page_nums: Vec<usize> = pdf_pages_opt
            .as_ref()
            .map(|pages| {
                pages
                    .iter()
                    .enumerate()
                    .filter_map(|(i, p)| match p {
                        PdfPageExtract::NeedsOcr => Some(i + 1),
                        PdfPageExtract::Native(_) => None,
                    })
                    .collect()
            })
            .unwrap_or_default();

        let item_outcome: ItemOcrOutcome = if let Some(ref pdf_pages) = pdf_pages_opt {
            if scanned_page_nums.is_empty() {
                ItemOcrOutcome::Text(merge_pdf_native_and_ocr_pages(pdf_pages, &HashMap::new()))
            } else {
                let is_hybrid = scanned_page_nums.len() < pdf_pages.len();
                let req_pages_slice = if is_hybrid {
                    Some(scanned_page_nums.as_slice())
                } else {
                    None
                };
                let mut spawn_fatal: Option<String> = None;
                if worker_opt.is_none() {
                    match PersistentOcrWorker::spawn(py, script, my_gen) {
                        Ok(w) => worker_opt = Some(w),
                        Err(err) => spawn_fatal = Some(err),
                    }
                }
                if let Some(err) = spawn_fatal {
                    ItemOcrOutcome::WorkerFatal(err)
                } else {
                    let app_clone = app.cloned();
                    let cid_clone = case_id.clone();
                    let fname_clone = file_name.clone();
                    let cur_idx = processed_pending;
                    let tot_idx = total_pending.max(processed_pending).max(1);
                    let run_res = if let Some(ref mut w) = worker_opt {
                        w.run_file(&abs, req_pages_slice, my_gen, |done_p, total_p| {
                            if let Some(ref a) = app_clone {
                                let _ = a.emit(
                                    "clearfolio://bg-progress",
                                    BgProgressEvent {
                                        kind: "ocr".into(),
                                        case_id: cid_clone.clone(),
                                        current: cur_idx,
                                        total: tot_idx,
                                        file_name: format!("{fname_clone}（第 {done_p}/{total_p} 页）"),
                                        done: false,
                                    },
                                );
                            }
                        })
                    } else {
                        Err("本机 OCR Worker 未就绪".to_string())
                    };
                    match run_res {
                        Ok(parsed) => {
                            if parsed.soft_restart {
                                if let Some(old_w) = worker_opt.take() {
                                    old_w.shutdown();
                                }
                            }
                            if OCR_RUN_GEN.load(Ordering::SeqCst) != my_gen {
                                ItemOcrOutcome::Cancelled
                            } else {
                                match parsed.status.as_str() {
                                    "ok" => {
                                        if is_hybrid {
                                            let ocr_map = parse_ocr_pages_map(&parsed);
                                            ItemOcrOutcome::Text(merge_pdf_native_and_ocr_pages(
                                                pdf_pages, &ocr_map,
                                            ))
                                        } else {
                                            let txt = parsed.text.unwrap_or_default();
                                            if txt.trim().is_empty() || parsed.line_count == Some(0) {
                                                ItemOcrOutcome::Empty
                                            } else {
                                                ItemOcrOutcome::Text(txt)
                                            }
                                        }
                                    }
                                    "empty" => {
                                        if is_hybrid {
                                            let ocr_map = parse_ocr_pages_map(&parsed);
                                            ItemOcrOutcome::Text(merge_pdf_native_and_ocr_pages(
                                                pdf_pages, &ocr_map,
                                            ))
                                        } else {
                                            ItemOcrOutcome::Empty
                                        }
                                    }
                                    _ => ItemOcrOutcome::Failed(
                                        parsed
                                            .error
                                            .unwrap_or_else(|| "本机 OCR 返回识别错误".to_string()),
                                    ),
                                }
                            }
                        }
                        Err(e) => {
                            if let Some(old_w) = worker_opt.take() {
                                old_w.shutdown();
                            }
                            if e == "OCR_CANCELLED" || OCR_RUN_GEN.load(Ordering::SeqCst) != my_gen {
                                ItemOcrOutcome::Cancelled
                            } else {
                                ItemOcrOutcome::Failed(e)
                            }
                        }
                    }
                }
            }
        } else {
            // Image or fallback when pdftotext unavailable
            let mut spawn_fatal: Option<String> = None;
            if worker_opt.is_none() {
                match PersistentOcrWorker::spawn(py, script, my_gen) {
                    Ok(w) => worker_opt = Some(w),
                    Err(err) => spawn_fatal = Some(err),
                }
            }
            if let Some(err) = spawn_fatal {
                ItemOcrOutcome::WorkerFatal(err)
            } else {
                let run_res = if let Some(ref mut w) = worker_opt {
                    w.run_file(&abs, None, my_gen, |_, _| {})
                } else {
                    Err("本机 OCR Worker 未就绪".to_string())
                };
                match run_res {
                    Ok(parsed) => {
                        if parsed.soft_restart {
                            if let Some(old_w) = worker_opt.take() {
                                old_w.shutdown();
                            }
                        }
                        if OCR_RUN_GEN.load(Ordering::SeqCst) != my_gen {
                            ItemOcrOutcome::Cancelled
                        } else {
                            match parsed.status.as_str() {
                                "ok" => {
                                    let txt = parsed.text.unwrap_or_default();
                                    if txt.trim().is_empty() || parsed.line_count == Some(0) {
                                        ItemOcrOutcome::Empty
                                    } else {
                                        ItemOcrOutcome::Text(txt)
                                    }
                                }
                                "empty" => ItemOcrOutcome::Empty,
                                _ => ItemOcrOutcome::Failed(
                                    parsed
                                        .error
                                        .unwrap_or_else(|| "本机 OCR 返回识别错误".to_string()),
                                ),
                            }
                        }
                    }
                    Err(e) => {
                        if let Some(old_w) = worker_opt.take() {
                            old_w.shutdown();
                        }
                        if e == "OCR_CANCELLED" || OCR_RUN_GEN.load(Ordering::SeqCst) != my_gen {
                            ItemOcrOutcome::Cancelled
                        } else {
                            ItemOcrOutcome::Failed(e)
                        }
                    }
                }
            }
        };

        if OCR_RUN_GEN.load(Ordering::SeqCst) != my_gen
            || matches!(item_outcome, ItemOcrOutcome::Cancelled)
        {
            cancelled = true;
            cancelled_count += targeted_count.saturating_sub(task_idx);
            break;
        }

        match item_outcome {
            ItemOcrOutcome::Text(txt) => {
                if !abs.exists() {
                    skipped_changed_count += 1;
                    continue;
                }
                let post_ocr_hash = file_content_hash(&abs);
                if !pre_ocr_hash.is_empty() && post_ocr_hash != pre_ocr_hash {
                    skipped_changed_count += 1;
                    continue;
                }
                let (cur_mtime, cur_size) = file_mtime_and_size(&abs);
                let c_hash = pre_ocr_hash;
                let md_body = format!(
                    "---\nsource: {}\nmtime: {}\nsize: {}\ncontent_hash: {}\nstatus: ocr_indexed\nsynced_at: {}\n---\n\n# {}\n\n{}\n",
                    rel_path,
                    cur_mtime,
                    cur_size,
                    c_hash,
                    Local::now().format("%Y-%m-%d %H:%M:%S"),
                    file_name,
                    txt
                );
                let updated_record = IndexedDocRecord {
                    file_identity: String::new(),
                    rel_path: rel_path.clone(),
                    file_name: file_name.clone(),
                    md_path: md_path.clone(),
                    status: "indexed".into(),
                    mtime: cur_mtime,
                    size: cur_size,
                    content_hash: c_hash,
                    ocr_error: None,
                    paragraphs: split_indexed_paragraphs(&txt),
                };
                match merge_indexed_draft(&case_id, &base, &idx_path, updated_record, Some(&md_body)) {
                    Ok(true) => succeeded_count += 1,
                    Ok(false) => skipped_changed_count += 1,
                    Err(merge_err) => {
                        failed_count += 1;
                        merge_failed_rels.insert(rel_path.clone());
                        push_reason(format!("合并写回索引失败：{merge_err}"));
                    }
                }
            }
            ItemOcrOutcome::Empty => {
                if !abs.exists() {
                    skipped_changed_count += 1;
                    continue;
                }
                let post_ocr_hash = file_content_hash(&abs);
                if !pre_ocr_hash.is_empty() && post_ocr_hash != pre_ocr_hash {
                    skipped_changed_count += 1;
                    continue;
                }
                let (cur_mtime, cur_size) = file_mtime_and_size(&abs);
                let empty_reason =
                    "本机 OCR 未识别到文字（可能为空白页、纯图/印章或图像模糊），请核验原件或重试"
                        .to_string();
                let updated_record = IndexedDocRecord {
                    file_identity: String::new(),
                    rel_path: rel_path.clone(),
                    file_name: file_name.clone(),
                    md_path: md_path.clone(),
                    status: "ocr_empty".into(),
                    mtime: cur_mtime,
                    size: cur_size,
                    content_hash: pre_ocr_hash,
                    ocr_error: Some(empty_reason),
                    paragraphs: vec![],
                };
                match merge_ocr_doc_into_latest_index(&case_id, &base, &idx_path, updated_record) {
                    Ok(true) => empty_count += 1,
                    Ok(false) => skipped_changed_count += 1,
                    Err(merge_err) => {
                        failed_count += 1;
                        push_reason(format!("未识别到文字且写回索引失败：{merge_err}"));
                    }
                }
            }
            ItemOcrOutcome::Failed(err_msg) => {
                if !abs.exists() {
                    skipped_changed_count += 1;
                    continue;
                }
                let (cur_mtime, cur_size) = file_mtime_and_size(&abs);
                let reason = format!("本机 OCR 失败：{err_msg}");
                failed_count += 1;
                push_reason(reason.clone());
                let updated_record = IndexedDocRecord {
                    file_identity: String::new(),
                    rel_path: rel_path.clone(),
                    file_name: file_name.clone(),
                    md_path: md_path.clone(),
                    status: "ocr_failed".into(),
                    mtime: cur_mtime,
                    size: cur_size,
                    content_hash: pre_ocr_hash,
                    ocr_error: Some(reason),
                    paragraphs: vec![],
                };
                if let Err(merge_err) =
                    merge_ocr_doc_into_latest_index(&case_id, &base, &idx_path, updated_record)
                {
                    push_reason(format!("记录失败状态写回索引失败：{merge_err}"));
                }
            }
            ItemOcrOutcome::WorkerFatal(err) => {
                worker_fatal_err = Some(err);
                failed_count += targeted_count.saturating_sub(task_idx);
                break;
            }
            ItemOcrOutcome::Cancelled => {
                cancelled = true;
                cancelled_count += targeted_count.saturating_sub(task_idx);
                break;
            }
        }
    }

    if let Some(w) = worker_opt.take() {
        w.shutdown();
    }

    if let Some(a) = app {
        let _ = a.emit(
            "clearfolio://bg-progress",
            BgProgressEvent {
                kind: "ocr".into(),
                case_id: case_id.clone(),
                current: total_pending,
                total: total_pending,
                file_name: String::new(),
                done: true,
            },
        );
    }

    let mut summary =
        sync_case_markdown_index_inner_ex(case_id, case_path, None, &merge_failed_rels)
            .map_err(|e| format!("本机 OCR 后同步写回索引失败：{e}"))?;

    let delta = succeeded_count + reused_count;
    let outcome = if cancelled {
        "cancelled"
    } else if worker_fatal_err.is_some()
        || (failed_count > 0 && delta == 0 && empty_count == 0)
    {
        "failed"
    } else if failed_count > 0 || (delta > 0 && empty_count > 0) {
        "partial"
    } else if empty_count > 0 && delta == 0 {
        "empty_only"
    } else if delta > 0 {
        "completed"
    } else {
        "noop"
    };

    let reason = if let Some(err) = worker_fatal_err {
        Some(format!("本机 OCR 引擎启动失败：{err}"))
    } else if cancelled {
        Some(format!("任务已取消，本次未处理 {} 份", cancelled_count))
    } else if !failure_reasons.is_empty() {
        Some(failure_reasons.join("；"))
    } else if empty_count > 0 {
        Some(format!(
            "{} 份未识别到文字（可能为空白页、纯图/印章或图像模糊），请核验原件或重试",
            empty_count
        ))
    } else if skipped_changed_count > 0 {
        Some(format!("{} 份原件在识别期间变动或已移除，已跳过", skipped_changed_count))
    } else {
        None
    };

    summary.last_ocr_run = Some(OcrRunReport {
        mode: mode.as_str().into(),
        outcome: outcome.into(),
        targeted_count,
        succeeded_count,
        reused_count,
        empty_count,
        failed_count,
        cancelled_count,
        skipped_changed_count,
        remaining_pending_count: summary.pending_ocr_count,
        cancelled,
        reason,
        finished_at: Local::now().format("%H:%M:%S").to_string(),
    });

    Ok(summary)
}

/// Runs sequential single-process persistent local PaddleOCR worker (nice -n 15, 6GB hard RSS watchdog,
/// 4.2GB graceful recycle) on pending or targeted retry scanned PDF/image files in a background thread (#REQ-005).
/// Loads PaddleOCR ONCE per batch instead of cold-starting Python on every file!
#[tauri::command]
pub async fn run_local_ocr_queue(
    app: AppHandle,
    case_id: String,
    case_path: String,
    mode: Option<String>,
    target_rel_paths: Option<Vec<String>>,
) -> Result<KnowledgeSummary, String> {
    let queue_mode = OcrQueueMode::parse(mode.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        let (py, script) = find_local_ocr_env()
            .ok_or_else(|| "未检测到本机 PaddleOCR 环境（~/.local/paddleocr-venv）".to_string())?;
        run_local_ocr_queue_with_env_filtered(
            case_id,
            case_path,
            queue_mode,
            target_rel_paths,
            &py,
            &script,
            Some(&app),
            |_, _| {},
        )
    })
    .await
    .map_err(|e| format!("后台 OCR 任务异常: {e}"))?
}

#[test]
fn page_references_require_an_explicit_marker() {
    assert_eq!(paragraph_page("[第 17 页]\n材料"), Some(17));
    assert_eq!(paragraph_page("[第3页]"), Some(3));
    assert_eq!(paragraph_page("[第 0 页]"), None);
    assert_eq!(paragraph_page("第一段"), None);
}

#[test]
fn index_writer_preserves_manually_edited_notes() {
    let case = app_support_dir().unwrap().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&case).unwrap();
    write_case_overview_md(&case, &case, &[]);
    let path = case.join("_案件全貌索引.md");
    let notes = fs::read_to_string(&path).unwrap() + "\n手工核对说明";
    fs::write(&path, &notes).unwrap();
    write_case_overview_md(&case, &case, &[]);
    assert_eq!(fs::read_to_string(&path).unwrap(), notes);
}

#[test]
fn r20_ocr_fallback_does_not_silently_drop_compact_page_markers() {
    let result: OcrScriptOutput = serde_json::from_value(serde_json::json!({
        "status":"ok","text":"[第1页]\n甲\n[第 2 页]\n乙"
    })).unwrap();
    let pages = parse_ocr_pages_map(&result);
    assert_eq!(pages.get(&1).map(String::as_str), Some("甲"));
    assert_eq!(pages.get(&2).map(String::as_str), Some("乙"));
}

#[cfg(test)]
mod import_gate_tests {
    use super::*;
    #[test]
    fn gate28_late_destination_cannot_be_overwritten_or_merged() {
        let root = app_support_dir().unwrap().join("gate28-import");
        fs::create_dir_all(&root).unwrap();
        let src = root.join("来件");
        let dest = root.join("已占用");
        fs::write(&src, "new").unwrap();
        fs::write(&dest, "existing").unwrap();
        // A competing writer wins after the candidate name was chosen.
        let refused = copy_file_safe(&src, &dest).is_err();
        assert_eq!(fs::read(&dest).unwrap(), b"existing");
        assert!(refused);
        let other = copy_unique(&src, &root).unwrap();
        assert_ne!(other,src);
        assert_eq!(fs::read(other).unwrap(), b"new");
        let folders = root.join("文件夹");
        fs::create_dir(&folders).unwrap();
        assert!(copy_dir_recursive(&folders, &root).is_err());
    }
    #[test]
    fn gate28_temp_drop_rejects_redirected_destination() {
        let root = app_support_dir().unwrap().join("gate28-inbox");
        let other = root.join("隔离对照");
        fs::create_dir_all(&other).unwrap();
        let src = root.join("文件.txt");
        fs::write(&src, "sample").unwrap();
        std::os::unix::fs::symlink(&other,root.join("_临时文件区")).unwrap();
        assert!(ingest_file_to_temp(root.display().to_string(),src.display().to_string()).is_err());
        assert!(!other.join("文件.txt").exists());
    }
    #[test]
    fn duplicate_folder_preserves_dotted_name() {
        let root = app_support_dir().unwrap().join("duplicate-folder-name");
        let folder = root.join("3.我方证据");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("示例.txt"), "demo").unwrap();
        let saved = copy_unique(&folder, &root).unwrap();
        assert_eq!(saved, root.join("3.我方证据-1"));
        assert_eq!(fs::read(saved.join("示例.txt")).unwrap(), b"demo");
        let file = copy_unique(&folder.join("示例.txt"), &folder).unwrap();
        assert_eq!(file, folder.join("示例-1.txt"));
    }

    #[test]
    fn temp_listing_reports_timestamps_not_kind_labels() {
        let root = app_support_dir().unwrap().join("gate28-temp-list");
        let temp = root.join("_临时文件区");
        fs::create_dir_all(temp.join("证据组")).unwrap();
        fs::write(temp.join("票据.pdf"), "x").unwrap();
        let items = list_temp_files(root.display().to_string()).unwrap();
        assert_eq!(items.len(), 2);
        for item in &items {
            // The panel renders `addedAt` as a timestamp, not a type label.
            assert!(
                item.added_at.len() == 11
                    && item.added_at.as_bytes()[2] == b'-'
                    && item.added_at.as_bytes()[8] == b':',
                "unexpected added_at: {}",
                item.added_at
            );
        }
        assert!(items.iter().any(|i| i.filename == "证据组/"));
    }
}
