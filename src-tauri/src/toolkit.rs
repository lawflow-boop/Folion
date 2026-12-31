use serde::{Deserialize, Serialize};
mod duplicates;
mod evidence;
mod mineru_review;
use evidence::EvidenceVersion;
use duplicates::scan_case_duplicates_inner;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const EMBEDDED_PDF_TOOLKIT_PY: &str = include_str!("../../scripts/pdf_toolkit.py");
const EMBEDDED_EVIDENCE_LIST_PY: &str = include_str!("../../scripts/evidence_list_docx.py");

// Pure-Rust FIPS 180-4 SHA-256 (zero external crate dependencies)
struct Sha256 {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(Self::K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        self.h[0] = self.h[0].wrapping_add(a);
        self.h[1] = self.h[1].wrapping_add(b);
        self.h[2] = self.h[2].wrapping_add(c);
        self.h[3] = self.h[3].wrapping_add(d);
        self.h[4] = self.h[4].wrapping_add(e);
        self.h[5] = self.h[5].wrapping_add(f);
        self.h[6] = self.h[6].wrapping_add(g);
        self.h[7] = self.h[7].wrapping_add(h);
    }

    fn update(&mut self, data: &[u8]) {
        let mut i = 0;
        self.total_len += data.len() as u64;
        while i < data.len() {
            let take = (64 - self.buf_len).min(data.len() - i);
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[i..i + take]);
            self.buf_len += take;
            i += take;
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len * 8;
        self.update(&[0x80]);
        if self.buf_len > 56 {
            let pad = vec![0u8; 64 - self.buf_len];
            self.update(&pad);
        }
        let pad = vec![0u8; 56 - self.buf_len];
        self.update(&pad);
        self.update(&bit_len.to_be_bytes());
        let mut out = String::with_capacity(64);
        for v in self.h {
            out.push_str(&format!("{:08x}", v));
        }
        out
    }
}

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateFileItem {
    pub name: String,
    pub rel_path: String,
    pub path: String,
    pub readonly: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub hash: String,
    pub size_bytes: u64,
    pub files: Vec<DuplicateFileItem>,
}

#[tauri::command]
pub async fn scan_case_duplicates(case_path: String) -> Result<Vec<DuplicateGroup>, String> {
    tauri::async_runtime::spawn_blocking(move || scan_case_duplicates_inner(case_path))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

#[tauri::command]
pub async fn trash_duplicate(
    case_path: String, selected: String, retained: String, hash: String, size_bytes: u64,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move ||
        duplicates::trash_duplicate_inner(case_path, selected, retained, hash, size_bytes))
        .await.map_err(|e| format!("查重操作异常：{e}"))?
}

fn ensure_pdf_toolkit_script() -> Result<PathBuf, String> {
    let dir = crate::app_support_dir()?.join("scripts");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let script = dir.join("pdf_toolkit.py");
    crate::m2::atomic_write_text(&script, EMBEDDED_PDF_TOOLKIT_PY).map_err(|e| e.to_string())?;
    Ok(script)
}

fn find_python_with_fitz() -> String {
    let candidates = [
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
        "python3",
    ];
    for py in candidates {
        if let Ok(out) = Command::new(py).args(["-c", "import fitz"]).output() {
            if out.status.success() {
                return py.to_string();
            }
        }
    }
    "python3".to_string()
}

fn run_pdf_toolkit(subcmd: &str, payload_json: &str) -> Result<serde_json::Value, String> {
    let script = ensure_pdf_toolkit_script()?;
    let py = find_python_with_fitz();
    let mut child = Command::new(&py)
        .arg(&script)
        .arg(subcmd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动本地 PDF 工具失败 ({py}): {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(payload_json.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let parsed: serde_json::Value = serde_json::from_str(&stdout).map_err(|_| {
        if subcmd == "export_annotated" {
            return "未能处理批注副本，请刷新预览并确认文件可以正常打开".to_string();
        }
        format!(
            "PDF 处理返回异常：{}",
            if !stderr.is_empty() { stderr } else { stdout }
        )
    })?;
    if !parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = parsed
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("PDF 处理失败");
        return Err(err.to_string());
    }
    Ok(parsed)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePdfInputItem {
    pub path: String,
    pub file_name: String,
    pub rel_path: String,
    #[serde(default)]
    pub file_revision: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeBatesRequest {
    pub case_path: String,
    pub files: Vec<MergePdfInputItem>,
    pub output_name: String,
    pub prefix: String,
    pub start_number: u32,
    pub position: String,
    pub stamp_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergedPageRange {
    pub file_name: String,
    pub rel_path: String,
    pub start_page: u32,
    pub end_page: u32,
    pub page_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeBatesResult {
    pub source_versions: Vec<EvidenceVersion>,
    pub output_path: String,
    pub output_rel_path: String,
    pub total_pages: u32,
    pub page_ranges: Vec<MergedPageRange>,
}

#[tauri::command]
pub async fn merge_and_bates_pdfs(req: MergeBatesRequest) -> Result<MergeBatesResult, String> {
    tauri::async_runtime::spawn_blocking(move || merge_and_bates_pdfs_inner(req))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

// Some network volumes lack hard links. Never truncate an existing file.
pub(crate) fn copy_exclusive(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let mut input = fs::File::open(src)?;
    let mut out = fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(dst)?;
    let result = std::io::copy(&mut input, &mut out).and_then(|_| out.sync_all());
    if result.is_err() {
        if let (Ok(a), Ok(b)) = (out.metadata(), dst.symlink_metadata()) {
            if a.dev() == b.dev() && a.ino() == b.ino() { let _ = fs::remove_file(dst); }
        }
    }
    result
}

// The case tree and Finder hide dotfiles. Preserve the user's title in
// the document and make only the published filename visible.
pub(crate) fn visible_output_name(name: &str) -> String {
    if name.starts_with('.') { format!("_{name}") } else { name.to_owned() }
}

// Render in the destination filesystem, prefer atomic publication and
// never replace a file another window (or Finder) created in the meantime.
struct OutputStage(PathBuf);

impl OutputStage {
    fn new(root: &Path, destination: &Path) -> Result<Self, String> {
        let rel = destination.strip_prefix(root).map_err(|_| "输出目录不在本案内")?;
        let dir = crate::case_subdir(root, rel)?;
        let path = dir.join(format!(".folion-{}", uuid::Uuid::new_v4()));
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&path).map_err(|e| e.to_string())?;
        Ok(Self(path))
    }

    fn publish(&self, root: &Path, name: &str) -> Result<(PathBuf, String), String> {
        let staged = self.0.join(name);
        let visible = visible_output_name(name);
        let published = Path::new(&visible);
        let stem = published.file_stem().unwrap_or_default().to_string_lossy();
        let ext = published.extension().unwrap_or_default().to_string_lossy();
        let dir = self.0.parent().ok_or("无效的输出目录")?;
        if !staged.is_file() || staged.is_symlink() || !dir.canonicalize().map_err(|e| e.to_string())?.starts_with(root) {
            return Err("输出文件或目录异常".into());
        }
        for n in 0u64.. {
            let path = dir.join(if n == 0 { visible.clone() } else { format!("{stem}-{n}.{ext}") });
            match fs::hard_link(&staged, &path).or_else(|err| {
                use std::io::ErrorKind;
                match err.kind() {
                    ErrorKind::Unsupported | ErrorKind::PermissionDenied | ErrorKind::CrossesDevices =>
                        copy_exclusive(&staged, &path),
                    _ => Err(err),
                }
            }) {
                Ok(()) => {
                    let rel = path.strip_prefix(root).map_err(|_| "输出目录异常")?.to_string_lossy().into_owned();
                    return Ok((path, rel));
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(format!("无法发布成果文件：{e}")),
            }
        }
        Err("版本号已用尽".into())
    }
}

#[test]
fn leading_dot_outputs_are_visible_and_versioned() {
    let root = crate::app_support_dir().unwrap().canonicalize().unwrap();
    let stage = OutputStage::new(&root, &root.join("visible-outputs")).unwrap();
    fs::write(stage.0.join(".汇编.pdf"), b"sample").unwrap();
    for expected in ["_.汇编.pdf", "_.汇编-1.pdf"] {
        let (path, rel) = stage.publish(&root, ".汇编.pdf").unwrap();
        assert_eq!(path.file_name().unwrap(), expected);
        assert_eq!(root.join(rel), path);
    }
}

impl Drop for OutputStage {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

fn merge_and_bates_pdfs_inner(req: MergeBatesRequest) -> Result<MergeBatesResult, String> {
    let root = crate::expand_tilde(&req.case_path).canonicalize().map_err(|e| e.to_string())?;
    let mut source_versions = req.files.iter()
        .map(|input| EvidenceVersion::for_input(&root, input))
        .collect::<Result<Vec<_>, _>>()?;
    let safe_name = req
        .output_name
        .trim()
        .replace(['/', '\\', ':'], "_");
    let final_name = if safe_name.to_lowercase().ends_with(".pdf") {
        safe_name
    } else {
        format!("{}.pdf", if safe_name.is_empty() { "证据汇编_连续编页" } else { &safe_name })
    };
    let out_dir = root.join("3.我方证据/2.证据汇编");
    let target_dir = if root.join("3.我方证据").exists() {
        out_dir
    } else {
        root.join("Folion成果输出")
    };
    let stage = OutputStage::new(&root, &target_dir)?;
    let out_path = stage.0.join(&final_name);

    let payload = serde_json::json!({
        "files": req.files.iter().map(|f| serde_json::json!({
            "path": crate::expand_tilde(&f.path),
            "fileName": f.file_name,
            "relPath": f.rel_path,
        })).collect::<Vec<_>>(),
        "outputPath": out_path.to_string_lossy(),
        "prefix": req.prefix,
        "startNumber": req.start_number,
        "position": req.position,
        "stampEnabled": req.stamp_enabled,
    });
    let res = run_pdf_toolkit("merge_bates", &payload.to_string())?;
    EvidenceVersion::verify(&root, &source_versions)?;
    let (out_path, out_rel) = stage.publish(&root, &final_name)?;
    // Removing the staging hard link changes ctime on the final file.
    drop(stage);
    source_versions.push(EvidenceVersion::capture(&root, &out_rel)
        .map_err(|_| format!("汇编已输出到 {out_rel}，但无法确认文件版本，请核对目录"))?);
    let total_pages = res.get("totalPages").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let page_ranges: Vec<MergedPageRange> = serde_json::from_value(
        res.get("pageRanges").cloned().unwrap_or(serde_json::json!([])),
    )
    .unwrap_or_default();

    Ok(MergeBatesResult {
        source_versions,
        output_path: out_path.to_string_lossy().to_string(),
        output_rel_path: out_rel,
        total_pages,
        page_ranges,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactPdfRequest {
    pub case_path: String,
    pub source_path: String,
    pub redact_id_card: bool,
    pub redact_bank_card: bool,
    pub redact_phone: bool,
    pub custom_terms: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedactPdfResult {
    pub output_path: String,
    pub output_rel_path: String,
    pub redacted_count: u32,
    pub affected_pages: Vec<u32>,
    #[serde(default)]
    pub unverified_pages: Vec<u32>,
    #[serde(default)]
    pub residual_locations: Vec<String>,
    #[serde(default)]
    pub blocked: bool,
    #[serde(default)]
    pub warning: String,
}

pub(crate) fn redact_pdf_file_inner(req: RedactPdfRequest) -> Result<RedactPdfResult, String> {
    let root = crate::expand_tilde(&req.case_path).canonicalize().map_err(|e| e.to_string())?;
    let src = crate::expand_tilde(&req.source_path).canonicalize().map_err(|e| e.to_string())?;
    if !src.starts_with(&root) { return Err("源文件不在本案目录内".into()); }
    if !src.exists() {
        return Err("源 PDF 文件不存在".to_string());
    }
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "文档".to_string());
    let out_dir = root.join("Folion成果输出/脱敏副本");
    let final_name = format!("{}_脱敏版.pdf", stem);
    let stage = OutputStage::new(&root, &out_dir)?;
    let out_path = stage.0.join(&final_name);

    let payload = serde_json::json!({
        "sourcePath": src,
        "outputPath": out_path.to_string_lossy(),
        "redactIdCard": req.redact_id_card,
        "redactBankCard": req.redact_bank_card,
        "redactPhone": req.redact_phone,
        "customTerms": req.custom_terms,
    });
    let res = run_pdf_toolkit("redact", &payload.to_string())?;
    let blocked = res.get("blocked").and_then(|v| v.as_bool()).unwrap_or(false);
    let (out_path, out_rel) = if blocked { (PathBuf::new(), String::new()) } else { stage.publish(&root, &final_name)? };
    let redacted_count = res.get("redactedCount").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let affected_pages: Vec<u32> = serde_json::from_value(
        res.get("affectedPages").cloned().unwrap_or(serde_json::json!([])),
    )
    .unwrap_or_default();
    let unverified_pages: Vec<u32> = serde_json::from_value(
        res.get("unverifiedPages").cloned().unwrap_or(serde_json::json!([])),
    )
    .unwrap_or_default();
    let residual_locations: Vec<String> = serde_json::from_value(
        res.get("residualLocations").cloned().unwrap_or(serde_json::json!([])),
    )
    .unwrap_or_default();
    let warning = res
        .get("warning")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    Ok(RedactPdfResult {
        output_path: if blocked {
            String::new()
        } else {
            out_path.to_string_lossy().to_string()
        },
        output_rel_path: if blocked { String::new() } else { out_rel },
        redacted_count,
        affected_pages,
        unverified_pages,
        residual_locations,
        blocked,
        warning,
    })
}

/// Run PDF redaction off the main AppKit/WKWebView UI thread so multi-hundred-page PDFs never freeze the window.
#[tauri::command]
pub async fn redact_pdf_file(req: RedactPdfRequest) -> Result<RedactPdfResult, String> {
    tauri::async_runtime::spawn_blocking(move || redact_pdf_file_inner(req))
        .await
        .map_err(|e| format!("脱敏后台任务异常：{e}"))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MineruRefineResult {
    pub ok: bool,
    pub message: String,
    pub char_count: usize,
    pub engine: String,
    pub existing_text: String,
    pub mineru_text: String,
    pub review_version: String,
}

fn mineru_source(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let path = Path::new(rel);
    if rel.is_empty() || rel.contains(['\n', '\r', '\\'])
        || !path.components().all(|c| matches!(c, std::path::Component::Normal(_)))
        || !path.extension().is_some_and(|v| v.eq_ignore_ascii_case("pdf")) {
        return Err("请选择案内 PDF 文件".into());
    }
    let src = root.join(path).canonicalize().map_err(|e| format!("无法访问原 PDF：{e}"))?;
    if !src.starts_with(root) || !src.is_file() {
        return Err("PDF 文件不在案件目录内".into());
    }
    Ok(src)
}

fn resolve_unified_md_dir(case_path: &Path) -> Result<PathBuf, String> {
    let cfg = crate::load_workspace_config_inner();
    if cfg.md_storage_mode != "app_support" {
        let dir = case_path.join(".clearfolio-md");
        if dir.is_symlink() { return Err("底稿目录不可为链接".into()); }
        return Ok(dir);
    }
    let meta = crate::parse_case_agents(case_path)?;
    let slug = crate::canonical_case_storage_key(&meta.id);
    Ok(crate::app_support_dir()?.join("index").join(slug).join("md"))
}

#[tauri::command]
pub async fn run_mineru_refine_file(
    case_path: String,
    rel_path: String,
) -> Result<MineruRefineResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_mineru_refine_file_inner(case_path, rel_path))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

fn find_mineru_bin() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("FOLION_MINERU_BIN") {
        let p = crate::expand_tilde(explicit.trim());
        if !explicit.trim().is_empty() && p.exists() {
            return Some(p);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        for rel in [".local/bin/mineru-local", ".local/bin/mineru"] {
            let p = PathBuf::from(&home).join(rel);
            if p.exists() {
                return Some(p);
            }
        }
    }
    for dir in std::env::split_paths(&crate::enriched_macos_path()) {
        for name in ["mineru-local", "mineru"] {
            let p = dir.join(name);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

fn run_mineru_refine_file_inner(
    case_path: String,
    rel_path: String,
) -> Result<MineruRefineResult, String> {
    let _worker = crate::m2::lock_ocr_process()?;
    let root = crate::expand_tilde(&case_path).canonicalize().map_err(|e| e.to_string())?;
    let src_pdf = mineru_source(&root, &rel_path)?;
    let md_dir = resolve_unified_md_dir(&root)?;
    if md_dir.is_symlink() { return Err("底稿目录不可为链接".into()); }
    let safe_md_name = crate::m2::canonical_md_filename(&rel_path);
    let mirror_path = md_dir.join(&safe_md_name);
    let existing = mineru_review::read_original(&mirror_path)?;

    let Some(mineru_bin) = find_mineru_bin() else {
        return Ok(MineruRefineResult {
            ok: false,
            message: "当前 Mac 未检测到本机 MinerU（可在 PATH 或环境变量 FOLION_MINERU_BIN 中配置），请先使用内置离线 OCR。".to_string(),
            char_count: 0,
            engine: "unavailable".to_string(),
            existing_text: existing.unwrap_or_default(),
            review_version: String::new(),
            mineru_text: String::new(),
        });
    };

    let pre_src_hash = crate::m2::file_content_hash(&src_pdf);
    if pre_src_hash.is_empty() { return Err("无法核对原 PDF 内容，已停止精修".into()); }

    let tmp_out = std::env::temp_dir().join(format!(
        "clearfolio_mineru_{}",
        chrono::Utc::now().timestamp_millis()
    ));
    fs::create_dir_all(&tmp_out).map_err(|e| e.to_string())?;

    // Strictly offline local execution with low priority (nice -n 15), never --remote
    let output = Command::new("nice")
        .env("PATH", crate::enriched_macos_path())
        .arg("-n")
        .arg("15")
        .arg(&mineru_bin)
        .arg("-p")
        .arg(&src_pdf)
        .arg("-o")
        .arg(&tmp_out)
        .arg("-m")
        .arg("auto")
        .output()
        .map_err(|e| format!("调用本机 MinerU 失败：{e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let _ = fs::remove_dir_all(&tmp_out);
        return Err(format!(
            "MinerU 精修退出异常：{}",
            stderr.chars().take(240).collect::<String>()
        ));
    }

    let mut found_md: Option<PathBuf> = None;
    fn find_md(dir: &Path, out: &mut Option<PathBuf>) {
        if out.is_some() {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_symlink() { continue; }
            if p.is_dir() {
                find_md(&p, out);
            } else if p.extension().and_then(|s| s.to_str()) == Some("md") {
                *out = Some(p);
                return;
            }
        }
    }
    find_md(&tmp_out, &mut found_md);

    let Some(md_path) = found_md else {
        let _ = fs::remove_dir_all(&tmp_out);
        return Err("MinerU 已运行，但未产出 Markdown 底稿文件".to_string());
    };

    let md_text = fs::read_to_string(&md_path).map_err(|e| e.to_string())?;

    // Verify source PDF did NOT change while MinerU was running!
    let post_src_hash = crate::m2::file_content_hash(&src_pdf);
    if post_src_hash != pre_src_hash {
        let _ = fs::remove_dir_all(&tmp_out);
        return Err("MinerU 识别期间原 PDF 文件发生了变更，已丢弃过期分稿，请重新执行精修".to_string());
    }
    let staged_path = mirror_path.with_extension("mineru.md");
    let result = mineru_review::stage(&staged_path, &rel_path, &pre_src_hash, existing, &md_text);
    let _ = fs::remove_dir_all(&tmp_out);
    result
}

#[tauri::command]
pub async fn adopt_mineru_draft(case_path: String, rel_path: String, review_version: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || adopt_mineru_draft_inner(case_path, rel_path, &review_version))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

fn adopt_mineru_draft_inner(case_path: String, rel_path: String, review_version: &str) -> Result<String, String> {
    let root = crate::expand_tilde(&case_path).canonicalize().map_err(|e| e.to_string())?;
    let src_pdf = mineru_source(&root, &rel_path)?;
    let md_dir = resolve_unified_md_dir(&root)?;
    if md_dir.is_symlink() { return Err("底稿目录不可为链接".into()); }
    let _ = fs::create_dir_all(&md_dir);
    let safe_md_name = crate::m2::canonical_md_filename(&rel_path);
    let staged_canon = md_dir.join(format!("{}.mineru.md", safe_md_name.trim_end_matches(".md")));
    let staged_unified = md_dir.join(format!("{}.mineru.md", rel_path.replace(['/', '\\'], "__")));
    let staged_legacy = root.join(".clearfolio-md").join(format!("{}.mineru.md", rel_path));
    let staged_path = if staged_canon.exists() {
        staged_canon
    } else if staged_unified.exists() {
        staged_unified
    } else if staged_legacy.exists() {
        staged_legacy
    } else {
        return Err("未找到待选录的 MinerU 分稿文件".to_string());
    };
    let target_path = md_dir.join(&safe_md_name);
    let allowed_dir = if staged_path.starts_with(&md_dir) { &md_dir } else { &root };
    let physical_dir = allowed_dir.canonicalize().map_err(|e| e.to_string())?;
    if staged_path.is_symlink() || target_path.is_symlink() ||
        !staged_path.canonicalize().map_err(|e| e.to_string())?.starts_with(&physical_dir) {
        return Err("分稿路径异常，已停止采用".into());
    }
    let raw_staged = fs::read_to_string(&staged_path).map_err(|e| e.to_string())?;
    let abs_src = src_pdf;
    if !abs_src.exists() {
        return Err("原 PDF 文件已不存在或已被移走，无法采用该分稿".to_string());
    }
    let current_hash = crate::m2::file_content_hash(&abs_src);
    let content = mineru_review::checked_body(&raw_staged, &rel_path, &abs_src, &current_hash)?;
    let meta = crate::parse_case_agents(&root)?;
    let slug = crate::canonical_case_storage_key(&meta.id);
    let idx_path = crate::app_support_dir()?.join("index").join(slug).join("index.json");
    let (mtime, size) = crate::m2::file_mtime_and_size(&abs_src);
    let md_body = format!(
        "---\nsource: {rel_path}\nmtime: {mtime}\nsize: {size}\ncontent_hash: {current_hash}\nstatus: ocr_indexed\nengine: mineru_adopted\nsynced_at: {}\n---\n\n{content}\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
    );
    let record = crate::m2::IndexedDocRecord {
        file_identity: String::new(),
        rel_path,
        file_name: abs_src.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        md_path: target_path.to_string_lossy().into_owned(),
        status: "indexed".into(),
        mtime,
        size,
        content_hash: current_hash,
        paragraphs: crate::m2::split_indexed_paragraphs(&content),
        ocr_error: None,
    };
    if !crate::m2::merge_checked_draft(&meta.id, &root, &idx_path, record, Some(&md_body), || {
        let existing = mineru_review::read_original(&target_path)?;
        if mineru_review::version(existing.as_deref(), &raw_staged) != review_version {
            return Err("分稿或原底稿已变化，请重新精修并核对".into());
        }
        Ok(())
    })? {
        return Err("原件或索引已变更，请同步后重新核对分稿".into());
    }
    Ok("已确认采用 MinerU 复杂表格分稿作为本案底稿，并同步更新检索索引".to_string())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceListItemInput {
    pub name: String,
    pub content: String,
    pub purpose: String,
    pub page_range: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceListGroupInput {
    pub title: String,
    pub items: Vec<EvidenceListItemInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateEvidenceListRequest {
    #[serde(default)]
    pub source_versions: Vec<EvidenceVersion>,
    pub case_path: String,
    pub title: String,
    pub subtitle: String,
    pub output_name: String,
    pub groups: Vec<EvidenceListGroupInput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateEvidenceListResult {
    pub output_path: String,
    pub output_rel_path: String,
    pub item_count: usize,
}

#[tauri::command]
pub async fn generate_evidence_list_docx(
    req: GenerateEvidenceListRequest,
) -> Result<GenerateEvidenceListResult, String> {
    tauri::async_runtime::spawn_blocking(move || generate_evidence_list_docx_inner(req))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

fn generate_evidence_list_docx_inner(
    req: GenerateEvidenceListRequest,
) -> Result<GenerateEvidenceListResult, String> {
    let script_dir = crate::app_support_dir()?.join("scripts");
    fs::create_dir_all(&script_dir).map_err(|e| e.to_string())?;
    let script = script_dir.join("evidence_list_docx.py");
    crate::m2::atomic_write_text(&script, EMBEDDED_EVIDENCE_LIST_PY).map_err(|e| e.to_string())?;

    let root = crate::expand_tilde(&req.case_path).canonicalize().map_err(|e| e.to_string())?;
    EvidenceVersion::verify(&root, &req.source_versions)?;
    let safe_name = req.output_name.trim().replace(['/', '\\', ':'], "_");
    let final_name = if safe_name.to_lowercase().ends_with(".docx") {
        safe_name
    } else {
        format!("{}.docx", if safe_name.is_empty() { "证据清单" } else { &safe_name })
    };
    let target_dir = if root.join("3.我方证据").exists() {
        root.join("3.我方证据")
    } else {
        root.join("Folion成果输出")
    };
    let stage = OutputStage::new(&root, &target_dir)?;
    let out_path = stage.0.join(&final_name);

    let payload = serde_json::json!({
        "outputPath": out_path.to_string_lossy(),
        "title": req.title,
        "subtitle": req.subtitle,
        "groups": req.groups.iter().map(|g| serde_json::json!({
            "title": g.title,
            "items": g.items.iter().map(|i| serde_json::json!({
                "name": i.name,
                "content": i.content,
                "purpose": i.purpose,
                "pageRange": i.page_range,
            })).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
    });

    let py = find_python_with_fitz();
    let mut child = Command::new(&py)
        .arg(&script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动证据清单生成器失败：{e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(payload.to_string().as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let parsed: serde_json::Value = serde_json::from_str(&stdout).map_err(|_| {
        format!(
            "生成证据清单异常：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        )
    })?;
    if !parsed.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err(
            parsed
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("生成证据清单失败")
                .to_string(),
        );
    }
    EvidenceVersion::verify(&root, &req.source_versions)?;
    let (out_path, out_rel) = stage.publish(&root, &final_name)?;
    let item_count = parsed.get("itemCount").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    Ok(GenerateEvidenceListResult {
        output_path: out_path.to_string_lossy().to_string(),
        output_rel_path: out_rel,
        item_count,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultBackupResult {
    pub backup_path: String,
    pub size_bytes: u64,
    pub message: String,
}

struct VaultTemp(PathBuf);

impl VaultTemp {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("cf-vault-{}.tar.gz", uuid::Uuid::new_v4())))
    }
}

impl Drop for VaultTemp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn vault_archive(action: &str, root: &Path, path: &Path, snapshot: &str) -> Result<String, String> {
    let mut child = Command::new("python3")
        .env("PATH", crate::enriched_macos_path())
        .args(["-I", "-c", include_str!("../../scripts/vault_archive.py"), action])
        .arg(root)
        .arg(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法启动本机备份工具：{e}"))?;
    let written = child.stdin.take().ok_or("无法传入状态快照")?.write_all(snapshot.as_bytes());
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        let reason = String::from_utf8_lossy(&out.stderr);
        return Err(format!("备份内容处理失败：{}", reason.lines().last().unwrap_or("格式异常")));
    }
    written.map_err(|e| e.to_string())?;
    String::from_utf8(out.stdout).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_encrypted_vault_backup(
    password: String,
    frontend_state_json: String,
    output_path: Option<String>,
) -> Result<VaultBackupResult, String> {
    tauri::async_runtime::spawn_blocking(move || export_encrypted_vault_backup_inner(password, frontend_state_json, output_path))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

fn export_encrypted_vault_backup_inner(
    password: String,
    frontend_state_json: String,
    output_path: Option<String>,
) -> Result<VaultBackupResult, String> {
    if password.trim().len() < 4 {
        return Err("请设置至少 4 位备份加密密码".to_string());
    }
    export_vault_in(&crate::app_support_dir()?, password, frontend_state_json, output_path)
}

fn export_vault_in(
    app_dir: &Path,
    password: String,
    frontend_state_json: String,
    output_path: Option<String>,
) -> Result<VaultBackupResult, String> {
    let home = std::env::var("HOME").map_err(|_| "无法读取 HOME".to_string())?;
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
    let dest = output_path
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(&home)
                .join("Desktop")
                .join(format!("Folion Beta_加密备份_{}.cfvault", stamp))
        });
    if let Some(parent) = dest.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let temp = VaultTemp::new();
    let tmp_tar = &temp.0;
    vault_archive("pack", app_dir, tmp_tar, &frontend_state_json)?;
    let published = vault_archive("seal", tmp_tar, &dest, password.trim())?;
    let dest: PathBuf = serde_json::from_str(&published).map_err(|e| format!("备份路径异常：{e}"))?;
    let size_bytes = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    Ok(VaultBackupResult {
        backup_path: dest.to_string_lossy().to_string(),
        size_bytes,
        message: format!("已完成 AES-256 加密备份：{}", dest.to_string_lossy()),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRestoreResult {
    pub frontend_state_json: Option<String>,
    pub message: String,
}

#[tauri::command]
pub async fn restore_encrypted_vault_backup(
    password: String,
    backup_path: String,
) -> Result<VaultRestoreResult, String> {
    tauri::async_runtime::spawn_blocking(move || restore_encrypted_vault_backup_inner(password, backup_path))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

fn restore_encrypted_vault_backup_inner(
    password: String,
    backup_path: String,
) -> Result<VaultRestoreResult, String> {
    let src = PathBuf::from(backup_path.trim());
    if !src.exists() {
        return Err("备份文件不存在".to_string());
    }
    restore_vault_in(&crate::app_support_dir()?, password, &src)
}

fn restore_vault_in(app_dir: &Path, password: String, src: &Path) -> Result<VaultRestoreResult, String> {
    let temp = VaultTemp::new();
    let tmp_tar = &temp.0;
    let format = vault_archive("open", src, tmp_tar, password.trim())?;
    let _guard = crate::identity_audit::lock_registry(app_dir)?;
    let snap = Some(vault_archive("restore", app_dir, tmp_tar, "")?);
    Ok(VaultRestoreResult {
        frontend_state_json: snap,
        message: if format.trim() == "legacy" {
            "已恢复旧版备份。旧版不含完整性认证，请核对数据并重新备份。".into()
        } else { "已校验并恢复本机数据区，请刷新页面生效".into() },
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAnnotatedPdfRequest {
    #[serde(default)]
    pub preview_digest: Option<String>,
    pub case_path: String,
    pub source_path: String,
    pub annotations: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAnnotatedPdfResult {
    pub output_path: String,
    pub output_rel_path: String,
    pub written_count: u32,
}

#[tauri::command]
pub async fn export_annotated_pdf(
    req: ExportAnnotatedPdfRequest,
) -> Result<ExportAnnotatedPdfResult, String> {
    tauri::async_runtime::spawn_blocking(move || export_annotated_pdf_inner(req))
        .await
        .map_err(|e| format!("工具任务异常：{e}"))?
}

fn export_annotated_pdf_inner(
    req: ExportAnnotatedPdfRequest,
) -> Result<ExportAnnotatedPdfResult, String> {
    let root = crate::expand_tilde(&req.case_path).canonicalize().map_err(|e| e.to_string())?;
    let src = crate::expand_tilde(&req.source_path).canonicalize().map_err(|e| e.to_string())?;
    if !src.starts_with(&root) { return Err("源文件不在本案目录内".into()); }
    if !src.exists() {
        return Err("源 PDF 文件不存在".to_string());
    }
    let metadata = fs::metadata(&src).map_err(|e| e.to_string())?;
    let identity = crate::file_identity(&metadata);
    let revision = crate::file_revision(&metadata);
    if req.annotations.as_array().is_some_and(|items| items.iter().any(|row| {
        row["linkPending"].as_bool() == Some(true)
            || row["fileIdentity"].as_str().is_some_and(|expected| expected != identity)
    })) {
        return Err("原文件已替换或批注关联待核，请刷新后重新核对".into());
    }
    let pdf = crate::m3::annotation_pdf(&src, &metadata)?;
    if pdf != src && req.preview_digest.is_none() {
        return Err("缺少预览版本，请重新打开原件后再导出".into());
    }
    if let Some(expected) = &req.preview_digest {
        if sha256_file(&pdf)? != *expected {
            return Err("页面预览已变化，请刷新预览并核对批注位置后再导出".into());
        }
    }
    let pdf_revision = crate::file_revision(&fs::metadata(&pdf).map_err(|e| e.to_string())?);
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "文档".to_string());
    let out_dir = root.join("Folion成果输出/批注副本");
    let final_name = format!("{}_批注版.pdf", stem);
    let stage = OutputStage::new(&root, &out_dir)?;
    let out_path = stage.0.join(&final_name);

    let cfg = crate::load_workspace_config_inner();
    let author = if cfg.redline_author.trim().is_empty() {
        "律师".to_string()
    } else {
        cfg.redline_author.trim().to_string()
    };

    let payload = serde_json::json!({
        "sourcePath": pdf,
        "outputPath": out_path.to_string_lossy(),
        "annotations": req.annotations,
        "author": author,
    });
    let res = run_pdf_toolkit("export_annotated", &payload.to_string())?;
    if crate::file_revision(&fs::metadata(&src).map_err(|e| e.to_string())?) != revision
        || crate::file_revision(&fs::metadata(&pdf).map_err(|e| e.to_string())?) != pdf_revision
    {
        return Err("导出期间 PDF 已发生变化，请重新打开后再试".into());
    }
    let (out_path, out_rel) = stage.publish(&root, &final_name)?;
    let written_count = res.get("writtenCount").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    Ok(ExportAnnotatedPdfResult {
        output_path: out_path.to_string_lossy().to_string(),
        output_rel_path: out_rel,
        written_count,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentHealthReport {
    pub pymupdf_ready: bool,
    pub mineru_ready: bool,
    pub paddleocr_ready: bool,
    pub openssl_ready: bool,
}

#[tauri::command]
pub fn get_environment_health() -> Result<EnvironmentHealthReport, String> {
    let py = find_python_with_fitz();
    let pymupdf_ready = Command::new(&py)
        .args(["-c", "import fitz"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let home = std::env::var("HOME").unwrap_or_default();
    let mineru_ready = find_mineru_bin().is_some();
    let paddleocr_ready = PathBuf::from(&home)
        .join(".local/paddleocr-venv/bin/python")
        .exists()
        || PathBuf::from(&home).join(".local/bin/paddleocr").exists();
    let openssl_ready = PathBuf::from("/usr/bin/openssl").exists();
    Ok(EnvironmentHealthReport {
        pymupdf_ready,
        mineru_ready,
        paddleocr_ready,
        openssl_ready,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn scan_case_duplicates_detects_identical_files_only() {
        let tmp = std::env::temp_dir().join(format!("folion_dup_test_{}", Uuid::new_v4()));
        fs::create_dir_all(tmp.join("3.我方证据/0.原始材料")).unwrap();
        fs::create_dir_all(tmp.join("1.我方诉辩文件")).unwrap();

        fs::write(tmp.join("3.我方证据/0.原始材料/合同原件.txt"), "完全相同的合同正文内容12345").unwrap();
        fs::write(tmp.join("1.我方诉辩文件/合同副本.txt"), "完全相同的合同正文内容12345").unwrap();
        fs::write(tmp.join("1.我方诉辩文件/不同文件.txt"), "这是一份不同的文件").unwrap();

        let groups = scan_case_duplicates_inner(tmp.to_string_lossy().to_string())
            .expect("scan_case_duplicates should succeed");
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].files.len(), 2);
        assert!(groups[0].files.iter().all(|f| !f.readonly));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn vault_backup_rejects_short_password_and_missing_restore_file() {
        let err = export_encrypted_vault_backup_inner("123".into(), "{}".into(), None);
        assert!(err.is_err(), "password shorter than 4 chars must be rejected");

        let restore_err = restore_encrypted_vault_backup_inner(
            "valid-pass".into(),
            "/tmp/folion_nonexistent_backup_file.cfvault".into(),
        );
        assert!(restore_err.is_err(), "missing backup file must return error");
    }

    #[test]
    fn environment_health_returns_structured_report() {
        let report = get_environment_health().expect("health check should succeed");
        assert!(report.openssl_ready, "macOS /usr/bin/openssl should exist");
    }
}

#[cfg(test)]
mod toolkit_regressions {
    use super::*;

    #[test]
    fn mineru_uses_case_lock_and_rejects_stale_ocr_after_adoption() {
        let root = crate::app_support_dir().unwrap().join("mineru-fixture");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("another.txt"), "虚构独立文件").unwrap();
        let pdf = root.join("示例.pdf");
        fs::write(&pdf, b"fictional").unwrap();
        assert!(mineru_source(&root, "../foreign.pdf").is_err());
        assert!(mineru_source(&root, &pdf.to_string_lossy()).is_err());
        let id = crate::parse_case_agents(&root).unwrap().id;
        let case = root.display().to_string();
        let summary = crate::m2::sync_case_markdown_index_inner(id.clone(), case.clone(), None).unwrap();
        let md = PathBuf::from(summary.md_dir).join(crate::m2::canonical_md_filename("示例.pdf"));
        let staged = md.with_extension("mineru.md");
        let hash = crate::m2::file_content_hash(&pdf);
        fs::write(&staged, format!("---\nsource: 示例.pdf\ncontent_hash: {hash}\n---\n\n已确认的虚构正文")).unwrap();
        mineru_review_tests::confirm(case.clone(), "示例.pdf", &staged).unwrap();
        fs::write(&staged, format!("---\nsource: 示例.pdf\ncontent_hash: {hash}\n---\n\n再次已确认的虚构正文")).unwrap();
        mineru_review_tests::confirm(case, "示例.pdf", &staged).unwrap();
        assert!(fs::read_to_string(&md).unwrap().contains("再次已确认"));
        let docs = crate::m2::load_indexed_docs(&id).unwrap();
        assert!(docs.iter().any(|doc| doc.rel_path == "another.txt"));
        let mut late = docs.into_iter().find(|doc| doc.rel_path == "示例.pdf").unwrap();
        assert!(late.paragraphs.join("").contains("已确认的虚构正文"));
        late.paragraphs = vec!["迟到的识别结果".into()];
        let index = crate::app_support_dir().unwrap().join("index")
            .join(crate::canonical_case_storage_key(&id)).join("index.json");
        assert!(!crate::m2::merge_indexed_draft(&id, &root, &index, late, Some("旧结果")).unwrap());
        assert!(fs::read_to_string(md).unwrap().contains("已确认的虚构正文"));
    }

    #[test]
    fn archive_bridge_round_trips_in_isolated_storage() {
        let root = crate::app_support_dir().unwrap().join("backup-test");
        let output = root.join("restore");
        fs::create_dir_all(&output).unwrap();
        fs::write(root.join("mcp.json"), "{}").unwrap();
        let artifact = root.join("demo.cfvault");
        let password = uuid::Uuid::new_v4().to_string();
        export_vault_in(&root, password.clone(), "{}".into(), Some(artifact.display().to_string())).unwrap();
        assert!(restore_vault_in(&output, "wrong".into(), &artifact).is_err());
        assert!(!output.join("mcp.json").exists());
        let restored = restore_vault_in(&output, password, &artifact).unwrap();
        assert_eq!(restored.frontend_state_json.as_deref(), Some("{}"));
        assert_eq!(fs::read_to_string(output.join("mcp.json")).unwrap(), "{}");
        assert!(ensure_pdf_toolkit_script().unwrap().starts_with(crate::app_support_dir().unwrap()));
    }
}

#[test]
fn staged_output_never_overwrites_finalized_documents() {
    let root = crate::app_support_dir().unwrap().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let name = "样本_定稿.docx";
    fs::write(root.join(name), "original").unwrap();
    let stage = OutputStage::new(&root, &root).unwrap();
    fs::write(stage.0.join(name), "new").unwrap();
    let (path, _) = stage.publish(&root, name).unwrap();
    assert_ne!(path, root.join(name));
    assert_eq!(fs::read_to_string(path).unwrap(), "new");
    assert_eq!(fs::read_to_string(root.join(name)).unwrap(), "original");
}

#[test]
fn exclusive_copy_preserves_occupied_targets_without_links() {
    let root = crate::app_support_dir().unwrap().join("fictional-output");
    fs::create_dir_all(&root).unwrap();
    let src = root.join("stage");
    let dst = root.join("result.pdf");
    fs::write(&src, b"first").unwrap();
    copy_exclusive(&src, &dst).unwrap();
    fs::write(&src, b"second").unwrap();
    assert_eq!(copy_exclusive(&src, &dst).unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(dst).unwrap(), b"first");
}

#[cfg(test)]
mod duplicate_regressions {
    use super::*;

    fn fixture() -> PathBuf {
        let dir = crate::app_support_dir().unwrap().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn scan(root: &Path) -> Result<Vec<DuplicateGroup>,String> {
        scan_case_duplicates_inner(root.to_string_lossy().into_owned())
    }

    #[test]
    fn r16_file_is_not_an_empty_case() {
        let path = fixture().join("模拟.txt");
        fs::write(&path, "text").unwrap();
        assert!(scan(&path).is_err());
    }

    #[test]
    fn r16_empty_duplicates_and_distinct_same_size() {
        let root = fixture();
        for (name, body) in [("甲", ""), ("乙", ""), ("丙", "one"), ("丁", "two")] {
            fs::write(root.join(name), body).unwrap();
        }
        let groups = scan(&root).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].size_bytes, 0);
        assert_eq!(groups[0].files.len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn r16_incomplete_read_never_reports_no_duplicates() {
        use std::os::unix::fs::PermissionsExt;
        let root = fixture();
        let file = root.join("模拟甲");
        fs::write(&file, "identical").unwrap();
        fs::write(root.join("模拟乙"), "identical").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0)).unwrap();
        let blocked = fs::File::open(&file).is_err();
        let result = scan(&root);
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        if blocked { assert!(result.is_err()); }
        assert_eq!(scan(&root).unwrap().len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn r16_unreadable_folder_never_reports_complete_scan() {
        use std::os::unix::fs::PermissionsExt;
        let root = fixture();
        let dir = root.join("模拟目录");
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0)).unwrap();
        let blocked = fs::read_dir(&dir).is_err();
        let result = scan(&root);
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        if blocked { assert!(result.is_err()); }
        assert!(scan(&root).unwrap().is_empty());
    }

    #[test]
    fn r16_tilde_root_matches_absolute_case_path() {
        if std::env::var_os("FOLION_DUP_FIXTURE").is_none() {
            let output = Command::new(std::env::current_exe().unwrap())
                .env("HOME", fixture()).env("FOLION_DUP_FIXTURE","1")
                .args(["--exact", "toolkit::duplicate_regressions::r16_tilde_root_matches_absolute_case_path"])
                .output().unwrap();
            let log = String::from_utf8_lossy(&output.stdout);
            assert!(output.status.success() && log.contains("1 passed"), "{log}");
            return;
        }
        let root = crate::expand_tilde("~/").join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        fs::write(root.join("模拟甲"), "demo").unwrap();
        fs::write(root.join("模拟乙"), "demo").unwrap();
        let tilde = Path::new("~").join(root.file_name().unwrap());
        assert_eq!(scan(&tilde).unwrap()[0].hash, scan(&root).unwrap()[0].hash);
    }
}

#[cfg(test)]
mod mineru_review_tests;

#[test]
fn gate28_annotation_copy_rejects_a_replaced_original() {
    let root=crate::app_support_dir().unwrap().join("gate28-annotated");
    fs::create_dir_all(&root).unwrap();
    let src=root.join("虚构材料.pdf");
    let make = |file:&Path, label:&str| {
        let status=std::process::Command::new(find_python_with_fitz()).args(["-c",
            "import sys,fitz; d=fitz.open(); d.new_page().insert_text((50,80),sys.argv[2]); d.save(sys.argv[1])"])
            .arg(file).arg(label).status().unwrap();
        assert!(status.success());
    };
    make(&src,"original");
    let previous=crate::file_identity(&src.metadata().unwrap());
    fs::rename(&src,root.join("旧版.pdf")).unwrap();
    make(&src,"new file");
    let export=|identity:&str| export_annotated_pdf_inner(ExportAnnotatedPdfRequest {
        preview_digest:None,case_path:root.display().to_string(),source_path:src.display().to_string(),
        annotations:serde_json::json!([{"page":1,"fileIdentity":identity,"note":"虚构摘录","rects":[{"x":0.1,"y":0.1,"w":0.2,"h":0.1}]}]),
    });
    assert!(export(&crate::file_identity(&src.metadata().unwrap())).is_ok());
    assert!(export(&previous).is_err());
}

#[test]
fn u018_office_annotations_use_the_rendered_pdf_with_original_layout() {
    let root = crate::app_support_dir().unwrap().join("模拟合同批注");
    fs::create_dir_all(&root).unwrap();
    let rtf = root.join("虚构合同.rtf");
    fs::write(&rtf, r"{\rtf1\ansi Folion mock page 1\page Second test page\page Third test page}").unwrap();
    for ext in ["doc", "docx"] {
        let src = root.join(format!("虚构合同.{ext}"));
        let status = Command::new("soffice")
            .arg(format!("-env:UserInstallation={}",tauri::Url::from_directory_path(root.join("profile")).unwrap()))
            .args(["--headless", "--convert-to", ext, "--outdir"]).arg(&root).arg(&rtf)
            .status().unwrap();
        assert!(status.success() && src.is_file());
        let before = sha256_file(&src).unwrap();
        let original = fs::read(&src).unwrap();
        assert!(original.starts_with(if ext == "doc" { b"\xd0\xcf" } else { b"PK" }));
        let view = crate::m3::read_file_binary_data_url_inner(src.display().to_string()).unwrap();
        assert_eq!(view.mime, "application/pdf");
        let export = |preview_digest| export_annotated_pdf_inner(ExportAnnotatedPdfRequest {
            preview_digest,
            case_path: root.display().to_string(), source_path: src.display().to_string(),
            annotations: serde_json::json!([{"page":2, "kind":"area", "note":"模拟批注",
                "rects":[{"x":10,"y":15,"w":40,"h":12}]}]),
        });
        assert!(export(Some("stale".into())).unwrap_err().contains("预览已变化"));
        let result = export(view.preview_digest).unwrap();
        assert_eq!(result.written_count,1);
        assert!(result.output_rel_path.starts_with("Folion成果输出/批注副本/虚构合同_批注版"));
        let checked = Command::new(find_python_with_fitz()).args(["-c", r#"
import fitz,sys
with fitz.open(sys.argv[1]) as d:
    assert len(d)==3 and 'Second test page' in d[1].get_text()
    assert not list(d[0].annots()) and not list(d[2].annots())
    page=d[1]
    a,=page.annots()
    assert a.info['content']=='模拟批注'
    assert abs(a.rect.x0-page.rect.width*.10)<2 and abs(a.rect.y0-page.rect.height*.15)<2
"#]).arg(&result.output_path).status().unwrap();
        assert!(checked.success());
        assert_eq!(sha256_file(&src).unwrap(),before);
    }
}
