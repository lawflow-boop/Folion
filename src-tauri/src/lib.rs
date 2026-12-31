mod hearing;
#[cfg(test)]
mod regression_tests;
mod identity_audit;
mod case_files;
mod m2;
mod m3;
mod toolkit;

#[cfg(test)]
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager, TitleBarStyle, WebviewUrl, WebviewWindowBuilder};
#[cfg(test)]
use uuid::Uuid;

fn default_ai_engine() -> String {
    "api".to_string()
}
fn default_ai_provider() -> String {
    "deepseek".to_string()
}
fn default_ai_base_url() -> String {
    "https://api.deepseek.com/v1".to_string()
}
fn default_ai_model() -> String {
    "deepseek-reasoner".to_string()
}
fn default_ai_system_prompt() -> String {
    "你是服务于我方律师的争议解决办案助手。请严格依据本案现有案卷材料回答问题或起草工作稿；严禁编造案卷中不存在的事实、金额、日期或法律、判例；法言法语、条理清晰。".to_string()
}
fn default_md_storage_mode() -> String {
    "app_support".to_string()
}
fn default_true() -> bool {
    true
}
fn default_redline_author() -> String {
    "律师".to_string()
}
fn default_context_budget_chars() -> usize {
    120_000
}
fn default_hearing_asr_engine() -> String {
    "local".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelOption {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub context_tokens: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderProfile {
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub cached_models: Vec<AiModelOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceConfig {
    // Only pre-existing installations may have a parent directory.
    #[serde(default)]
    pub root_dir: String,
    pub initialized: bool,
    #[serde(default)]
    pub onboarding_complete: bool,
    #[serde(default)]
    pub template_folders: Vec<String>,
    pub accent: String,
    pub theme: String,
    // AI / Pi settings (stored ONLY in local Application Support/Folion Beta/config.json)
    #[serde(default = "default_ai_engine")]
    pub ai_engine: String, // "api" | "pi_cli" | "offline"
    #[serde(default = "default_ai_provider")]
    pub ai_provider: String, // "deepseek" | "openai" | "anthropic" | "kimi" | "ollama" | "custom"
    #[serde(default = "default_ai_base_url")]
    pub ai_base_url: String,
    #[serde(default)]
    pub ai_api_key: String,
    #[serde(default = "default_ai_model")]
    pub ai_model: String,
    #[serde(default)]
    pub ai_provider_profiles: std::collections::HashMap<String, AiProviderProfile>,
    #[serde(default = "default_ai_system_prompt")]
    pub ai_system_prompt: String,
    #[serde(default)]
    pub pi_provider: String,
    #[serde(default)]
    pub pi_model: String,
    // Markdown knowledge base & OCR settings
    #[serde(default = "default_md_storage_mode")]
    pub md_storage_mode: String, // "case_hidden" (.clearfolio-md) | "app_support"
    #[serde(default = "default_true")]
    pub auto_sync_md: bool,
    #[serde(default = "default_true")]
    pub auto_ocr: bool,
    #[serde(default)]
    pub auto_analyze_case: bool,
    // Document render & Word redline / template settings
    #[serde(default = "default_redline_author")]
    pub redline_author: String,
    #[serde(default)]
    pub default_word_template: String,
    #[serde(default = "default_true")]
    pub enable_full_agent: bool,
    #[serde(default = "default_context_budget_chars")]
    pub context_budget_chars: usize,
    // Hearing real-time ASR engine: "local" (default offline) | "tingwu" | "xfyun"
    #[serde(default = "default_hearing_asr_engine")]
    pub hearing_asr_engine: String,
    #[serde(default)]
    pub xfyun_app_id: String,
    #[serde(default)]
    pub xfyun_api_key: String,
    #[serde(default)]
    pub tingwu_access_key_id: String,
    #[serde(default)]
    pub tingwu_access_key_secret: String,
    #[serde(default)]
    pub tingwu_app_key: String,
}

impl Default for WorkspaceConfig {
    fn default() -> Self {
        Self {
            root_dir: String::new(),
            initialized: false,
            onboarding_complete: false,
            template_folders: vec![],
            accent: "ink".to_string(),
            theme: "light".to_string(),
            ai_engine: default_ai_engine(),
            ai_provider: default_ai_provider(),
            ai_base_url: default_ai_base_url(),
            ai_api_key: String::new(),
            ai_model: default_ai_model(),
            ai_provider_profiles: std::collections::HashMap::new(),
            ai_system_prompt: default_ai_system_prompt(),
            pi_provider: String::new(),
            pi_model: String::new(),
            md_storage_mode: default_md_storage_mode(),
            auto_sync_md: true,
            auto_ocr: true,
            auto_analyze_case: false,
            redline_author: default_redline_author(),
            default_word_template: String::new(),
            enable_full_agent: true,
            context_budget_chars: default_context_budget_chars(),
            hearing_asr_engine: default_hearing_asr_engine(),
            xfyun_app_id: String::new(),
            xfyun_api_key: String::new(),
            tingwu_access_key_id: String::new(),
            tingwu_access_key_secret: String::new(),
            tingwu_app_key: String::new(),
        }
    }
}

pub(crate) fn load_workspace_config_inner() -> WorkspaceConfig {
    let cfg_path = match app_support_dir() {
        Ok(d) => d.join("config.json"),
        Err(_) => return WorkspaceConfig::default(),
    };
    if !cfg_path.exists() {
        return WorkspaceConfig::default();
    }
    fs::read_to_string(&cfg_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<WorkspaceConfig>(&raw).ok())
        .unwrap_or_default()
}

#[cfg(test)]
fn default_v18_first_instance() -> Vec<String> {
    vec![
        "0.程序文书（收）".into(),
        "1.我方诉辩文件".into(),
        "1.我方诉辩文件/0.定稿提交".into(),
        "2.对方诉辩材料".into(),
        "3.我方证据/0.原始材料".into(),
        "3.我方证据/1.首次证据".into(),
        "4.对方证据/1.证据材料".into(),
        "5.鉴定勘验".into(),
        "6.庭审事宜/1.庭前准备".into(),
        "6.庭审事宜/2.庭审记录".into(),
        "7.保全措施".into(),
        "8.管辖异议".into(),
        "9.其他程序".into(),
        "10.研究决策".into(),
    ]
}

#[cfg(test)]
fn default_v18_second_instance() -> Vec<String> {
    vec![
        "0.程序文书（收）".into(),
        "1.我方诉辩文件".into(),
        "1.我方诉辩文件/0.定稿提交".into(),
        "2.对方诉辩材料".into(),
        "3.我方证据/0.原始材料".into(),
        "4.对方证据/1.证据材料".into(),
        "5.鉴定勘验".into(),
        "6.庭审事宜/1.庭前准备".into(),
        "7.其他程序/2.保全措施".into(),
        "8.研究决策".into(),
    ]
}

#[cfg(test)]
fn default_v18_execution() -> Vec<String> {
    vec![
        "0.程序文书（收）".into(),
        "1.我方执行文书".into(),
        "2.被执行人材料".into(),
        "3.财产线索与查控".into(),
        "4.评估拍卖处置".into(),
        "5.执行异议与复议".into(),
        "6.和解与分配".into(),
        "7.研究决策".into(),
    ]
}

#[cfg(target_os = "macos")]
fn unicode_nfc(s: &str) -> String {
    use std::ffi::c_void;
    type CFAllocatorRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFMutableStringRef = *mut c_void;
    type CFIndex = isize;
    type CFStringEncoding = u32;
    type CFStringNormalizationForm = isize;
    const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
    const K_CF_STRING_NORMALIZATION_FORM_C: CFStringNormalizationForm = 2;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: CFIndex,
            encoding: CFStringEncoding,
            is_external_representation: u8,
        ) -> CFStringRef;
        fn CFStringCreateMutableCopy(
            alloc: CFAllocatorRef,
            max_length: CFIndex,
            the_string: CFStringRef,
        ) -> CFMutableStringRef;
        fn CFStringNormalize(
            the_string: CFMutableStringRef,
            the_form: CFStringNormalizationForm,
        );
        fn CFStringGetLength(the_string: CFStringRef) -> CFIndex;
        fn CFStringGetMaximumSizeForEncoding(
            length: CFIndex,
            encoding: CFStringEncoding,
        ) -> CFIndex;
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut u8,
            buffer_size: CFIndex,
            encoding: CFStringEncoding,
        ) -> u8;
        fn CFRelease(cf: *const c_void);
    }

    if s.is_ascii() {
        return s.to_string();
    }
    unsafe {
        let cf = CFStringCreateWithBytes(
            std::ptr::null(),
            s.as_ptr(),
            s.len() as CFIndex,
            K_CF_STRING_ENCODING_UTF8,
            0,
        );
        if cf.is_null() {
            return s.to_string();
        }
        let mcf = CFStringCreateMutableCopy(std::ptr::null(), 0, cf);
        CFRelease(cf);
        if mcf.is_null() {
            return s.to_string();
        }
        CFStringNormalize(mcf, K_CF_STRING_NORMALIZATION_FORM_C);
        let len = CFStringGetLength(mcf as CFStringRef);
        let max_bytes = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) + 1;
        let mut buf = vec![0u8; max_bytes.max(1) as usize];
        let ok = CFStringGetCString(
            mcf as CFStringRef,
            buf.as_mut_ptr(),
            buf.len() as CFIndex,
            K_CF_STRING_ENCODING_UTF8,
        );
        CFRelease(mcf as *const c_void);
        if ok != 0 {
            if let Some(nul_pos) = buf.iter().position(|&b| b == 0) {
                buf.truncate(nul_pos);
            }
            if let Ok(res) = String::from_utf8(buf) {
                return res;
            }
        }
    }
    s.to_string()
}

#[cfg(not(target_os = "macos"))]
fn unicode_nfc(s: &str) -> String {
    s.to_string()
}

fn normalize_template_folders(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in raw {
        let normalized_sep = item.replace('\\', "/");
        let segs: Vec<&str> = normalized_sep
            .split('/')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && *s != ".")
            .collect();
        if segs.is_empty() || segs.iter().any(|s| *s == "..") {
            continue;
        }
        let rel = segs.join("/");
        // Deduplicate canonically (Unicode NFC) + case-insensitively to match macOS APFS directory identity
        let dedup_key = unicode_nfc(&rel).to_lowercase();
        if seen.insert(dedup_key) {
            out.push(rel);
        }
    }
    out
}

#[cfg(test)]
fn resolve_case_template_label(valid_folders: &[String], explicit_label: Option<&str>) -> String {
    if valid_folders.is_empty() {
        return "空白案件目录（无预设子目录）".to_string();
    }
    let normalized: Vec<&str> = valid_folders.iter().map(|s| s.as_str()).collect();
    let v18_first = default_v18_first_instance();
    let v18_second = default_v18_second_instance();
    let v18_exec = default_v18_execution();
    let matches_preset = |preset: &[String]| {
        preset.len() == normalized.len()
            && preset.iter().zip(normalized.iter()).all(|(a, b)| a == b)
    };
    if matches_preset(&v18_first) || matches_preset(&v18_second) || matches_preset(&v18_exec) {
        return "争议解决案件目录骨架（范式v1.8）".to_string();
    }
    if let Some(lbl) = explicit_label
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && !s.starts_with("自定义目录模板") && !s.contains("范式v1.8"))
    {
        return lbl.to_string();
    }
    format!("自定义目录模板（共 {} 个子目录）", valid_folders.len())
}

// Unit tests share a process-local sandbox so concurrent commands still exercise
// the real registry, without ever opening the user's settings or case history.
#[cfg(test)]
pub(crate) fn app_support_dir() -> Result<PathBuf, String> {
    static ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    let dir = ROOT.get_or_init(|| {
        std::env::temp_dir().join(format!("folion-test-support-{}", Uuid::new_v4()))
    });
    fs::create_dir_all(dir).map_err(|e| format!("创建测试数据目录失败: {e}"))?;
    Ok(dir.clone())
}

#[cfg(not(test))]
pub(crate) fn app_support_dir() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|e| format!("无法获取 HOME 目录: {e}"))?;
    let dir = PathBuf::from(home)
        .join("Library")
        .join("Application Support")
        .join("Folion Beta");
    fs::create_dir_all(&dir).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
    Ok(dir)
}

pub(crate) fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(raw)
}

/// Finder-launched macOS .app bundles only inherit `/usr/bin:/bin:/usr/sbin:/sbin`.
/// Enrich PATH so `node`, `pi`, `pdftotext`, `soffice`, etc. work seamlessly on any Mac.
pub(crate) fn enriched_macos_path() -> String {
    let mut parts: Vec<String> = vec![
        "/opt/homebrew/bin".into(),
        "/opt/homebrew/sbin".into(),
        "/usr/local/bin".into(),
    ];
    if let Ok(home) = std::env::var("HOME") {
        parts.push(format!("{}/.pi/agent/bin", home));
        parts.push(format!("{}/.local/bin", home));
        parts.push(format!("{}/.npm-global/bin", home));
        parts.push(format!("{}/.volta/bin", home));
        parts.push(format!("{}/.fnm/current/bin", home));
        if let Ok(root) = std::env::var("PNPM_HOME") {
            if Path::new(&root).is_absolute() && !root.contains(':') { parts.push(root); }
        }
        parts.extend(m3::pi_paths::node_bins(Path::new(&home)).into_iter()
            .map(|bin| bin.to_string_lossy().into_owned()));
    }
    if let Ok(existing) = std::env::var("PATH") {
        if !existing.is_empty() {
            parts.push(existing);
        }
    } else {
        parts.push("/usr/bin:/bin:/usr/sbin:/sbin".into());
    }
    parts.join(":")
}

/// Resolve each directory before creating its children.
pub(crate) fn case_subdir(root: &Path, rel: &Path) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let mut dir = root.clone();
    for part in rel.components() {
        let std::path::Component::Normal(name) = part else {
            return Err("无效的案件子目录".into());
        };
        dir.push(name);
        if dir.is_symlink() {
            return Err("禁止通过符号链接写入案件子目录".into());
        }
        if !dir.exists() {
            match fs::create_dir(&dir) {
                Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e.to_string()),
                _ => {}
            }
        }
        if dir.is_symlink() || !dir.is_dir() || !dir.canonicalize().map_err(|e| e.to_string())?.starts_with(&root) {
            return Err("案件子目录异常".into());
        }
    }
    Ok(dir)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseSummary {
    pub id: String,
    pub name: String,
    pub path: String,
    pub stage: String,
    pub role: String,
    pub case_number: String,
    pub our_party: String,
    pub opposing_party: String,
    pub claim_amount: String,
    #[serde(default)]
    pub cause_of_action: String,
    #[serde(default)]
    pub court: String,
    #[serde(default)]
    pub core_issues: String,
    #[serde(default)]
    pub next_milestone: String,
    pub file_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub id: String,
    pub name: String,
    pub path: String,
    pub rel_path: String,
    pub kind: String, // "folder" | "file"
    pub readonly: bool,
    pub ext: String,
    pub size: u64,
    #[serde(default)]
    pub modified_ms: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_revision: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_identity: String,
    pub children: Vec<TreeNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCaseReq {
    pub root_dir: String,
    pub name: String,
    pub stage: String,
    pub role: String,
    pub folders: Vec<String>,
    #[serde(default)]
    pub template_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub is_text: bool,
    pub has_native_preview: bool,
    pub content: String,
}

#[tauri::command]
fn get_workspace_config() -> Result<WorkspaceConfig, String> {
    let cfg_path = app_support_dir()?.join("config.json");
    if !cfg_path.exists() {
        return Ok(WorkspaceConfig::default());
    }
    let raw = fs::read_to_string(&cfg_path).map_err(|e| format!("读取配置失败: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("解析配置失败: {e}"))
}

#[tauri::command]
fn save_workspace_config(config: WorkspaceConfig) -> Result<WorkspaceConfig, String> {
    let mut saved = config;
    if saved.root_dir.trim().is_empty() {
        saved.root_dir.clear();
    } else {
        let expanded = expand_tilde(&saved.root_dir);
        fs::create_dir_all(&expanded).map_err(|e| format!("无法创建根目录 {}: {e}", expanded.display()))?;
        saved.root_dir = expanded.to_string_lossy().to_string();
    }
    saved.template_folders = normalize_template_folders(&saved.template_folders);
    let cfg_path = app_support_dir()?.join("config.json");
    let json = serde_json::to_string_pretty(&saved).map_err(|e| e.to_string())?;
    m2::atomic_write_text(&cfg_path, &json).map_err(|e| format!("保存配置失败: {e}"))?;
    Ok(saved)
}

fn count_files_recursive(dir: &Path) -> usize {
    let mut count = 0;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let p = entry.path();
            if p.is_symlink() { continue; }
            if p.is_dir() {
                count += count_files_recursive(&p);
            } else {
                count += 1;
            }
        }
    }
    count
}

pub(crate) struct ParsedCaseMeta {
    pub id: String,
    pub stage: String,
    pub role: String,
    pub case_number: String,
    pub our_party: String,
    pub opposing_party: String,
    pub claim_amount: String,
    pub cause_of_action: String,
    pub court: String,
    pub core_issues: String,
    pub next_milestone: String,
}

pub(crate) struct Sha256Hasher {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256Hasher {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    pub(crate) fn new() -> Self {
        Self {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(h: &mut [u32; 8], block: &[u8; 64]) {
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
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = *h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    pub(crate) fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                Self::compress(&mut self.h, &block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            Self::compress(&mut self.h, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub(crate) fn finalize(mut self) -> String {
        let bit_len = self.total_len * 8;
        self.update(&[0x80]);
        let pad_zeros = if self.buf_len <= 56 {
            56 - self.buf_len
        } else {
            120 - self.buf_len
        };
        let zeros = [0u8; 64];
        let mut rem = pad_zeros;
        while rem > 0 {
            let n = rem.min(64);
            self.update(&zeros[..n]);
            rem -= n;
        }
        self.update(&bit_len.to_be_bytes());
        let mut out = String::with_capacity(64);
        for word in self.h {
            out.push_str(&format!("{:08x}", word));
        }
        out
    }
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256Hasher::new();
    h.update(data);
    h.finalize()
}

/// Collision-free filesystem-safe storage key for any case_id (including pure Chinese IDs).
pub(crate) fn canonical_case_storage_key(raw_id: &str) -> String {
    let trimmed = raw_id.trim();
    if trimmed.is_empty() {
        return "default".to_string();
    }
    let all_safe_ascii = trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if all_safe_ascii && trimmed != "case-" && trimmed != "default" && trimmed.len() <= 96 {
        return trimmed.to_string();
    }
    let digest = sha256_hex(trimmed.as_bytes());
    format!("cid-{}", &digest[..16])
}

/// Unified parser for the primary case_id in a case folder's AGENTS.md.
/// ALWAYS returns the FIRST non-empty `- case_id:` in the document (before any related-case references)
/// so `extract_agents_case_id` and `parse_case_agents` can NEVER disagree (#P0-1).
fn extract_agents_case_id_from_text(text: &str) -> Option<String> {
    for line in text.lines() {
        if let Some(v) = line.trim().strip_prefix("- case_id:") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

pub(crate) fn extract_agents_case_id(dir: &Path) -> Option<String> {
    let text = fs::read_to_string(dir.join("AGENTS.md")).ok()?;
    extract_agents_case_id_from_text(&text)
}

pub(crate) fn dir_birth_time(path: &Path) -> Option<std::time::SystemTime> {
    fs::metadata(path).ok()?.created().ok()
}

/// Check sibling directories in the same parent folder when upgrading an unbound explicit `case_id`
/// whose previously registered path was renamed/removed.
/// Returns `true` if `case_dir` should be treated as a copy/ambiguous conflict and MUST NOT claim `exp_id`.
fn is_copy_or_conflict_for_legacy_id(
    base: &Path,
    case_dir: &Path,
    canon: &str,
    exp_id: &str,
) -> Result<bool, String> {
    // A linked copy may be the only candidate under its parent. Check the
    // historical evidence before taking the single-sibling fast path.
    let hist_time = identity_audit::earliest_case_history_time(base, exp_id);
    let my_birth = dir_birth_time(case_dir);
    if let Some(ht) = hist_time {
        if my_birth.is_none_or(|birth| birth > ht) {
            return Ok(true);
        }
    }
    let mut siblings: Vec<(PathBuf, Option<std::time::SystemTime>)> = Vec::new();
    if let Some(parent) = case_dir.parent() {
        if let Ok(entries) = fs::read_dir(parent) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir() && extract_agents_case_id(&p).as_deref() == Some(exp_id) {
                    let c = fs::canonicalize(&p).unwrap_or(p);
                    let bt = dir_birth_time(&c);
                    siblings.push((c, bt));
                }
            }
        }
    }
    if siblings.len() <= 1 {
        return Ok(false);
    }
    if let Some(ht) = hist_time {
        let pre_history: Vec<&PathBuf> = siblings
            .iter()
            .filter(|(_, bt)| bt.map(|t| t <= ht).unwrap_or(false))
            .map(|(p, _)| p)
            .collect();
        if pre_history.len() == 1 {
            return Ok(pre_history[0].to_string_lossy() != canon);
        }
    }

    // 2. Otherwise compare directory birth times; ONLY claim if strictly earliest among all siblings.
    // If tied/indistinguishable, pause binding for ALL candidates and log conflict so a copy never hijacks history!
    let mut known_births: Vec<(&PathBuf, std::time::SystemTime)> = siblings
        .iter()
        .filter_map(|(p, bt)| bt.map(|t| (p, t)))
        .collect();
    if known_births.len() == siblings.len() {
        known_births.sort_by_key(|(_, t)| *t);
        if known_births.len() >= 2 && known_births[0].1 < known_births[1].1 {
            return Ok(known_births[0].0.to_string_lossy() != canon);
        }
    }

    let mut conflicts = identity_audit::load_conflicts(base)?;
    let paths = siblings.into_iter().map(|(p, _)| p.to_string_lossy().into_owned()).collect();
    conflicts.insert(exp_id.to_string(), paths);
    identity_audit::save_map(base, "case_identity_conflicts.json", &conflicts)?;
    Ok(true)
}

#[cfg(unix)]
pub(crate) fn dir_inode_key(case_dir: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(case_dir)
        .ok()
        .map(|m| format!("{}:{}", m.dev(), m.ino()))
}

#[cfg(not(unix))]
pub(crate) fn dir_inode_key(_case_dir: &Path) -> Option<String> {
    None
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub(crate) struct CaseInodeRegistry {
    pub(crate) inode_to_id: std::collections::HashMap<String, String>,
    pub(crate) id_to_inode: std::collections::HashMap<String, String>,
}

/// Persistent per-directory stable Case ID registry stored in Application Support/Folion Beta/
/// (`case_registry.json` + `case_inodes.json`).
/// Uses POSIX `(dev, ino)` directory identity so:
/// 1) Renaming a folder (with or without AGENTS.md) ALWAYS keeps its original ID & history.
/// 2) Creating a new folder at a reused old path ALWAYS gets a fresh ID (never reads old history).
/// 3) Copying a folder with identical AGENTS.md `case_id` ALWAYS gets a fresh ID regardless of enumeration order!
pub(crate) fn resolve_stable_case_id(case_dir: &Path, agents_case_id: Option<&str>) -> Result<String, String> {
    let base = app_support_dir()?;
    let _lock = identity_audit::lock_registry(&base)?;
    let canon = fs::canonicalize(case_dir)
        .unwrap_or_else(|_| case_dir.to_path_buf())
        .to_string_lossy()
        .to_string();
    let inode_key = dir_inode_key(case_dir);

    let mut reg = identity_audit::load_registry(&base)?;
    let mut inodes = identity_audit::load_inodes(&base)?;

    let explicit_valid = agents_case_id
        .map(|s| s.trim())
        .filter(|s| {
            !s.is_empty()
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                && *s != "case-"
                && *s != "default"
        })
        .map(|s| s.to_string());

    let mut dirty = false;

    // 1. Exact physical directory identity match (survives rename/move even without AGENTS.md, order-independent!)
    let assigned = if let Some(ref ik) = inode_key {
        if let Some(existing_id) = inodes.inode_to_id.get(ik).cloned() {
            // Never guess ownership of a shared file created before this guard.
            if let Some(other) = identity_audit::storage_alias(&existing_id, &reg, &inodes) {
                return Err(format!("历史案件编号 {existing_id} 与 {other} 共用存储位置，请先在案件身份检查中隔离冲突目录"));
            }
            if reg.get(&canon) != Some(&existing_id) {
                reg.insert(canon.clone(), existing_id.clone());
                dirty = true;
            }
            existing_id
        } else if let Some(exp_id) = explicit_valid {
            // Check if exp_id is already owned by a DIFFERENT physical directory (in case_inodes.json)
            // OR by a DIFFERENT still-existing path in legacy case_registry.json (first-time upgrade safety!)
            let owned_by_other_inode = inodes
                .id_to_inode
                .get(&exp_id)
                .map(|owner_ik| owner_ik != ik)
                .unwrap_or(false);
            let owned_by_other_legacy_path = reg.iter().any(|(other_path, other_id)| {
                other_path != &canon
                    && other_id == &exp_id
                    && Path::new(other_path).exists()
                    && extract_agents_case_id(Path::new(other_path)).as_deref() == Some(exp_id.as_str())
            });
            let alias = identity_audit::storage_alias(&exp_id, &reg, &inodes).is_some();
            let copy_or_conflict = if !alias && !owned_by_other_inode && !owned_by_other_legacy_path {
                is_copy_or_conflict_for_legacy_id(&base, case_dir, &canon, &exp_id)?
            } else {
                false
            };
            if alias || owned_by_other_inode || owned_by_other_legacy_path || copy_or_conflict {
                let fresh = format!(
                    "case-{}",
                    &sha256_hex(format!("copy::{}::{}", ik, canon).as_bytes())[..16]
                );
                inodes.inode_to_id.insert(ik.clone(), fresh.clone());
                inodes.id_to_inode.insert(fresh.clone(), ik.clone());
                reg.insert(canon.clone(), fresh.clone());
                dirty = true;
                fresh
            } else {
                inodes.inode_to_id.insert(ik.clone(), exp_id.clone());
                inodes.id_to_inode.insert(exp_id.clone(), ik.clone());
                reg.insert(canon.clone(), exp_id.clone());
                dirty = true;
                exp_id
            }
        } else {
            // No AGENTS.md and new inode: ONLY reuse reg[canon] if it has NO bound inode yet (legacy upgrade)
            // AND this directory is genuinely older than or equal to the legacy history/registry timestamp
            // (so a brand-new folder created at a renamed old folder's path NEVER hijacks old history! #P0-1).
            let reg_mtime = fs::metadata(base.join("case_registry.json"))
                .ok()
                .and_then(|m| m.modified().ok());
            let my_birth = dir_birth_time(case_dir);
            let legacy_unbound = reg.get(&canon).cloned().filter(|old_id| {
                if old_id.trim().is_empty() || inodes.id_to_inode.contains_key(old_id)
                    || identity_audit::storage_alias(old_id, &reg, &inodes).is_some()
                {
                    return false;
                }
                if let Some(mb) = my_birth {
                    if let Some(ht) = identity_audit::earliest_case_history_time(&base, old_id) {
                        if mb > ht {
                            return false;
                        }
                    }
                    if let Some(rm) = reg_mtime {
                        if mb > rm {
                            return false;
                        }
                    }
                }
                true
            });
            let chosen = legacy_unbound.unwrap_or_else(|| {
                format!(
                    "case-{}",
                    &sha256_hex(format!("dir::{}::{}", ik, canon).as_bytes())[..16]
                )
            });
            inodes.inode_to_id.insert(ik.clone(), chosen.clone());
            inodes.id_to_inode.insert(chosen.clone(), ik.clone());
            reg.insert(canon.clone(), chosen.clone());
            dirty = true;
            chosen
        }
    } else {
        // Non-unix fallback
        let chosen = explicit_valid
            .or_else(|| reg.get(&canon).cloned())
            .filter(|id| identity_audit::storage_alias(id, &reg, &inodes).is_none())
            .unwrap_or_else(|| format!("case-{}", &sha256_hex(canon.as_bytes())[..16]));
        if reg.get(&canon) != Some(&chosen) {
            reg.insert(canon.clone(), chosen.clone());
            dirty = true;
        }
        chosen
    };

    if dirty {
        // Persist the authoritative physical binding first. A later scan can
        // reconstruct the path entry if the second write fails.
        identity_audit::save_map(&base, "case_inodes.json", &inodes)?;
        identity_audit::save_map(&base, "case_registry.json", &reg)?;
    }
    Ok(assigned)
}

pub(crate) fn parse_case_agents(case_dir: &Path) -> Result<ParsedCaseMeta, String> {
    let dir_name = case_dir
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let mut agents_explicit_id: Option<String> = None;
    let mut meta = ParsedCaseMeta {
        id: String::new(),
        stage: "一审".to_string(),
        role: "我方为原告".to_string(),
        case_number: String::new(),
        our_party: String::new(),
        opposing_party: String::new(),
        claim_amount: String::new(),
        cause_of_action: String::new(),
        court: String::new(),
        core_issues: String::new(),
        next_milestone: String::new(),
    };
    // Best-effort party inference from folder name like "261201 A vs B 案由"
    if let Some((left, right)) = dir_name.split_once(" vs ").or_else(|| dir_name.split_once(" VS ")) {
        let left_clean = left
            .split_whitespace()
            .skip_while(|t| t.chars().all(|c| c.is_ascii_digit()))
            .collect::<Vec<_>>()
            .join(" ");
        let right_clean = right.split_whitespace().next().unwrap_or("").to_string();
        if !left_clean.is_empty() {
            meta.our_party = left_clean;
        }
        if !right_clean.is_empty() {
            meta.opposing_party = right_clean;
        }
    }
    let agents = case_dir.join("AGENTS.md");
    if let Ok(text) = fs::read_to_string(agents) {
        agents_explicit_id = extract_agents_case_id_from_text(&text);
        let mut lines = text.lines();
        let fields: Vec<_> = if lines.any(|l| l.trim() == "## 案件基础信息") {
            // Match the writer's exact section boundary.
            lines.take_while(|l| !l.trim_start().starts_with('#')).collect()
        } else {
            text.lines().collect()
        };
        for line in fields {
            let trimmed_line = line.trim();
            if trimmed_line.strip_prefix("- case_id:").is_some() {
                // Already resolved via unified extract_agents_case_id_from_text (first primary ID only)
            } else if let Some(v) = trimmed_line.strip_prefix("- 程序阶段:") {
                if !v.trim().is_empty() {
                    meta.stage = v.trim().to_string();
                }
            } else if let Some(v) = trimmed_line.strip_prefix("- 我方地位:") {
                if !v.trim().is_empty() {
                    meta.role = v.trim().to_string();
                }
            } else if let Some(v) = trimmed_line.strip_prefix("- 案号:") {
                meta.case_number = v.trim().to_string();
            } else if let Some(v) = trimmed_line.strip_prefix("- 我方当事人:") {
                meta.our_party = v.trim().to_string();
            } else if let Some(v) = trimmed_line.strip_prefix("- 对方当事人:") {
                meta.opposing_party = v.trim().to_string();
            } else if let Some(v) = trimmed_line.strip_prefix("- 标的金额:") {
                meta.claim_amount = v.trim().to_string();
            } else if let Some(v) = trimmed_line.strip_prefix("- 案由:") {
                meta.cause_of_action = v.trim().to_string();
            } else if let Some(v) = trimmed_line.strip_prefix("- 审理机构:") {
                meta.court = v.trim().to_string();
            } else if let Some(v) = trimmed_line.strip_prefix("- 核心争点:") {
                meta.core_issues = v.trim().to_string();
            } else if let Some(v) = trimmed_line.strip_prefix("- 关键节点:") {
                meta.next_milestone = v.trim().to_string();
            }
        }
    }
    meta.id = resolve_stable_case_id(case_dir, agents_explicit_id.as_deref())?;
    Ok(meta)
}

fn hidden_cases_path() -> Result<PathBuf, String> {
    Ok(app_support_dir()?.join("hidden_cases.json"))
}

fn load_hidden_cases() -> Result<Vec<String>, String> {
    identity_audit::read_map(&app_support_dir()?, "hidden_cases.json")
}

fn save_hidden_cases(list: &[String]) -> Result<(), String> {
    let p = hidden_cases_path()?;
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    m2::atomic_write_text(&p, &json).map_err(|e| format!("保存隐藏案件列表失败: {e}"))
}

fn unhide_case(dir: &Path) -> Result<(), String> {
    let _lock = identity_audit::lock_registry(&app_support_dir()?)?;
    unhide_locked(dir, load_hidden_cases()?)
}

fn unhide_locked(dir: &Path, mut hidden: Vec<String>) -> Result<(), String> {
    let canonical = dir.canonicalize().map_err(|e| e.to_string())?;
    let count = hidden.len();
    hidden.retain(|entry| {
        let path = expand_tilde(entry);
        path != dir && path != canonical && path.canonicalize().ok().as_ref() != Some(&canonical)
    });
    if hidden.len() != count { save_hidden_cases(&hidden)?; }
    Ok(())
}

fn linked_cases_path() -> Result<PathBuf, String> {
    Ok(app_support_dir()?.join("linked_cases.json"))
}

pub(crate) fn load_linked_cases() -> Result<Vec<String>, String> {
    identity_audit::read_map(&app_support_dir()?, "linked_cases.json")
}

pub(crate) fn save_linked_cases(list: &[String]) -> Result<(), String> {
    let p = linked_cases_path()?;
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    m2::atomic_write_text(&p, &json).map_err(|e| format!("保存关联案件列表失败: {e}"))
}

pub(crate) fn build_case_summary(p: &Path) -> Result<CaseSummary, String> {
    let name = p
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let path_str = p.to_string_lossy().to_string();
    let meta = parse_case_agents(p)?;
    Ok(CaseSummary {
        id: meta.id,
        name,
        path: path_str,
        stage: meta.stage,
        role: meta.role,
        case_number: meta.case_number,
        our_party: meta.our_party,
        opposing_party: meta.opposing_party,
        claim_amount: meta.claim_amount,
        cause_of_action: meta.cause_of_action,
        court: meta.court,
        core_issues: meta.core_issues,
        next_milestone: meta.next_milestone,
        file_count: count_files_recursive(p),
    })
}

fn move_to_user_trash_or_remove(target: &Path) -> Result<String, String> {
    // 1. Prefer macOS Finder AppleScript Trash (handles iCloud Drive / external volumes safely & reversibly)
    #[cfg(target_os = "macos")]
    {
        let script = r#"on run argv
    set targetFile to POSIX file (item 1 of argv)
    tell application "Finder" to delete targetFile
end run"#;
        if let Ok(out) = std::process::Command::new("/usr/bin/osascript")
            .arg("-e")
            .arg(script)
            .arg(target)
            .output()
        {
            if out.status.success() && !target.exists() {
                return Ok("trash".into());
            }
        }
    }
    // 2. Same-volume move to ~/.Trash
    if let Ok(home) = std::env::var("HOME") {
        let trash_dir = PathBuf::from(home).join(".Trash");
        if trash_dir.exists() {
            let name = target
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("deleted");
            // `exclusive` already performs the atomic no-overwrite rename. Retry
            // only on a raced name collision; real failures (cross-volume,
            // permissions) must not fall through to silent removal.
            for idx in 0..64u32 {
                let dest = if idx == 0 {
                    trash_dir.join(name)
                } else {
                    trash_dir.join(format!("{}-{}", name, idx))
                };
                match case_files::exclusive(target, &dest) {
                    Ok(()) => return Ok("trash".into()),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(_) => break,
                }
            }
        }
    }
    // 3. NEVER silently fall back to permanent fs::remove_dir_all / fs::remove_file!
    Err(format!(
        "移入系统废纸篓失败（可能因跨卷或权限限制），为保护案卷数据安全已中止操作且未执行永久删除：{}",
        target.display()
    ))
}

pub(crate) fn list_cases_inner(root_dir: &str) -> Result<Vec<CaseSummary>, String> {
    Ok(enumerate_cases(root_dir)?.cases)
}

#[derive(Serialize)]
struct CaseListing {
    cases: Vec<CaseSummary>,
    skipped: usize,
}

fn enumerate_cases(root_dir: &str) -> Result<CaseListing, String> {
    enumerate_with(root_dir, build_case_summary)
}

fn enumerate_with(
    root_dir: &str,
    describe: impl Fn(&Path) -> Result<CaseSummary, String>,
) -> Result<CaseListing, String> {
    let mut skipped = 0;
    let (hidden, linked) = {
        let _lock = identity_audit::lock_registry(&app_support_dir()?)?;
        (load_hidden_cases()?, load_linked_cases()?)
    };
    let mut out = Vec::new();
    let blocked = identity_audit::conflicted_inodes(&app_support_dir()?)?;
    let available = |p: &Path| blocked.is_empty()
        || dir_inode_key(p).is_none_or(|ik| !blocked.contains(&ik));
    let mut seen_canon: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();

    // 1. Linked in-place case folders (single source of truth — wherever they live on disk!)
    for raw in &linked {
        let p = expand_tilde(raw);
        if !p.is_dir() || p.is_symlink() {
            skipped += 1;
            continue;
        }
        let canon = fs::canonicalize(&p).unwrap_or_else(|_| p.clone());
        let path_str = p.to_string_lossy().to_string();
        let canon_str = canon.to_string_lossy().to_string();
        if hidden.iter().any(|h| h == &path_str || h == &canon_str) {
            continue;
        }
        if seen_canon.insert(canon) && available(&p) {
            match describe(&p) {
                Ok(case) => out.push(case),
                Err(_) => skipped += 1,
            }
        }
    }

    // 2. Only legacy installations enumerate a previously selected parent.
    let root = expand_tilde(root_dir);
    if !root_dir.trim().is_empty() && root.exists() {
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries {
                let Ok(entry) = entry else { skipped += 1; continue };
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || name.starts_with('_') || name == "0.样式模板" {
                    continue;
                }
                let canon = fs::canonicalize(&p).unwrap_or_else(|_| p.clone());
                let path_str = p.to_string_lossy().to_string();
                let canon_str = canon.to_string_lossy().to_string();
                if hidden.iter().any(|h| h == &path_str || h == &canon_str) {
                    continue;
                }
                if seen_canon.insert(canon) && available(&p) {
                    match describe(&p) {
                        Ok(case) => out.push(case),
                        Err(_) => skipped += 1,
                    }
                }
            }
        } else {
            skipped += 1;
        }
    }

    out.sort_by(|a, b| b.name.cmp(&a.name));
    Ok(CaseListing { cases: out, skipped })
}

#[tauri::command]
async fn list_cases(root_dir: String) -> Result<CaseListing, String> {
    tauri::async_runtime::spawn_blocking(move || enumerate_cases(&root_dir))
        .await
        .map_err(|e| format!("读取案件列表失败：{e}"))?
}

#[cfg(test)]
fn create_case(req: CreateCaseReq) -> Result<CaseSummary, String> {
    let clean_name = req.name.trim();
    if clean_name == "." || clean_name.is_empty() || clean_name.contains(['/', '\\']) || clean_name.contains("..") {
        return Err("案件名称不合法（不可为空或包含路径分隔符）".into());
    }
    let root = expand_tilde(&req.root_dir);
    fs::create_dir_all(&root).map_err(|e| format!("无法访问根目录: {e}"))?;

    let case_dir = root.join(clean_name);
    if case_dir.exists() {
        return Err(format!("案件目录「{}」已存在", clean_name));
    }
    fs::create_dir(&case_dir).map_err(|e| format!("创建案件目录失败: {e}"))?;

    let candidate_folders = normalize_template_folders(&req.folders);
    let mut created_folders: Vec<String> = Vec::new();
    let mut seen_inodes = std::collections::HashSet::new();
    for sub in candidate_folders {
        let target = case_dir.join(&sub);
        fs::create_dir_all(&target)
            .map_err(|e| format!("创建子目录 {} 失败: {e}", sub))?;
        if let Some(ino_key) = dir_inode_key(&target) {
            if seen_inodes.insert(ino_key) {
                created_folders.push(sub);
            }
        } else {
            created_folders.push(sub);
        }
    }

    let case_id = Uuid::new_v4().to_string();
    let today = Local::now().format("%Y-%m-%d").to_string();
    let template_desc =
        resolve_case_template_label(&created_folders, req.template_label.as_deref());
    let agents_md = format!(
        "# {name}\n\n## 案件基础信息\n- case_id: {id}\n- 建案日期: {today}\n- 案号: \n- 程序阶段: {stage}\n- 我方地位: {role}\n- 我方当事人: \n- 对方当事人: \n- 标的金额: \n- 骨架模板: {template_desc}\n\n## 当前进度\n- [{today}] 通过 Folion（案界）初始化案件目录。\n",
        name = clean_name,
        id = case_id,
        today = today,
        stage = req.stage,
        role = req.role,
        template_desc = template_desc
    );
    fs::File::create_new(case_dir.join("AGENTS.md"))
        .and_then(|mut file| std::io::Write::write_all(&mut file, agents_md.as_bytes()))
        .map_err(|e| format!("写入案件 AGENTS.md 失败: {e}"))?;

    let meta = parse_case_agents(&case_dir)?;
    unhide_case(&case_dir)?;
    Ok(CaseSummary {
        id: meta.id,
        name: clean_name.to_string(),
        path: case_dir.to_string_lossy().to_string(),
        stage: req.stage,
        role: req.role,
        case_number: meta.case_number,
        our_party: meta.our_party,
        opposing_party: meta.opposing_party,
        claim_amount: meta.claim_amount,
        cause_of_action: meta.cause_of_action,
        court: meta.court,
        core_issues: meta.core_issues,
        next_milestone: meta.next_milestone,
        file_count: 1,
    })
}

// Unlike file_revision this survives a rename. Never use the inode alone:
// file numbers may be recycled after deletion. Scope comparisons to one case.
pub(crate) fn file_identity(meta: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    let Some(birth) = meta.created().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        else { return String::new() };
    if meta.ino() == 0 || birth.is_zero() { return String::new(); }
    format!("v1:{}:{}:{}", meta.dev(), meta.ino(), birth.as_nanos())
}

// A sync client can preserve mtime and length. Use the file identity and
// nanosecond status change time already available in the metadata call.
// This is a change detector, not a content hash or an additional disk read.
pub(crate) fn file_revision(meta: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    format!("{}.{}.{}.{}.{}.{}.{}", meta.dev(), meta.ino(), meta.ctime(),
            meta.ctime_nsec(), meta.mtime(), meta.mtime_nsec(), meta.len())
}

fn build_tree(base: &Path, current: &Path) -> Result<Vec<TreeNode>, String> {
    let mut folders = Vec::new();
    let mut files = Vec::new();
    let failed = |err: std::io::Error| format!("案卷目录读取不完整，请核对文件状态和读取权限：{err}");
    for entry in fs::read_dir(current).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let name = entry.file_name().into_string().map_err(|_| "无法识别案卷中的文件名")?;
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let metadata = entry.metadata().map_err(failed)?;
        if !metadata.is_dir() && !metadata.is_file() {
            continue;
        }
        let relative = path.strip_prefix(base).map_err(|_| "案卷文件路径异常")?;
        let rel = relative.to_string_lossy().replace('\\', "/");
        let folder = metadata.is_dir();
        let children = if folder { build_tree(base, &path)? } else { vec![] };
        let node = TreeNode {
            id: rel.clone(),
            name,
            path: path.to_string_lossy().into_owned(),
            readonly: false,
            rel_path: rel,
            kind: if folder { "folder" } else { "file" }.into(),
            ext: if folder { String::new() } else {
                path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase()
            },
            size: if folder { 0 } else { metadata.len() },
            file_identity: if folder { String::new() } else { file_identity(&metadata) },
            file_revision: if folder { String::new() } else { file_revision(&metadata) },
            modified_ms: if folder { 0 } else {
                metadata.modified().map_err(failed)?
                    .duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
            },
            children,
        };
        if folder { folders.push(node); } else { files.push(node); }
    }
    folders.sort_by(|a, b| a.name.cmp(&b.name));
    files.sort_by(|a, b| a.name.cmp(&b.name));
    folders.extend(files);
    Ok(folders)
}

#[tauri::command]
async fn read_case_tree(case_path: String) -> Result<Vec<TreeNode>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = expand_tilde(&case_path);
        if !base.exists() {
            return Err("案件目录不存在".into());
        }
        build_tree(&base, &base)
    })
    .await
    .map_err(|e| format!("读取案卷树异常: {e}"))?
}

pub(crate) fn preview_path(file: &str) -> Result<PathBuf, String> {
    let target = expand_tilde(file).canonicalize().map_err(|e| e.to_string())?;
    let cfg = load_workspace_config_inner();
    let roots = std::iter::once(cfg.root_dir).chain(load_linked_cases()?);
    if !target.is_file() || !roots.filter(|s| !s.trim().is_empty())
        .filter_map(|s| expand_tilde(&s).canonicalize().ok())
        .any(|root| root.parent().is_some() && target.starts_with(&root)) {
        return Err("仅可预览案件根目录及已关联案件中的文件".into());
    }
    Ok(target)
}

#[tauri::command]
async fn read_file_text(file_path: String) -> Result<FilePreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = preview_path(&file_path)?;
        let mut view = read_file_text_inner(target.to_string_lossy().into_owned())?;
        // Keep the tree's identity while reading only the authorized canonical file.
        view.path = file_path;
        Ok(view)
    })
        .await
        .map_err(|e| format!("读取文本异常: {e}"))?
}

fn read_file_text_inner(file_path: String) -> Result<FilePreview, String> {
    let p = expand_tilde(&file_path);
    let meta = fs::metadata(&p).map_err(|e| format!("无法读取文件信息: {e}"))?;
    let name = p
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let text_exts = ["md", "markdown", "txt", "json", "csv", "log", "html", "xml", "yml", "yaml"];
    let native_preview_exts = [
        "pdf", "docx", "doc", "rtf", "xlsx", "xls", "pptx", "ppt", "png", "jpg", "jpeg", "webp",
        "gif",
    ];
    let has_native_preview = native_preview_exts.contains(&ext.as_str());
    let is_text = text_exts.contains(&ext.as_str());

    let content = if is_text && meta.len() <= 2 * 1024 * 1024 {
        fs::read_to_string(&p)
            .unwrap_or_else(|_| "（文件包含非 UTF-8 编码，暂以二进制摘要展示）".into())
    } else if matches!(ext.as_str(), "docx" | "doc" | "rtf") {
        Command::new("textutil")
            .args(["-convert", "txt", "-stdout"])
            .arg(&p)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "无法提取该 Word 文件文本，请点击「在 Finder 中显示」查看原件。".into())
    } else if ext == "pdf" {
        Command::new("pdftotext").env("PATH", enriched_macos_path())
            .arg(&p)
            .arg("-")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim_end_matches('\x0c').split('\x0c').enumerate()
                .map(|(i, page)| format!("[第 {} 页]\n{}", i + 1, page.trim().lines()
                    .filter(|l| !l.trim().is_empty()).collect::<Vec<_>>().join("\n")))
                .collect::<Vec<_>>().join("\n\n"))
            .unwrap_or_else(|| {
                "该 PDF 为扫描件或无文本层，上方可切换「原件视图」直接高清查阅原页；本机 OCR 队列已登记。".into()
            })
    } else if has_native_preview {
        format!("图片原件（{} KB），上方已自动开启高清原图预览。", (meta.len() / 1024).max(1))
    } else {
        format!(
            "该文件为 .{} 格式（大小 {} KB），右键「在 Finder 中显示」可用系统应用打开。",
            ext.to_uppercase(),
            (meta.len() / 1024).max(1)
        )
    };

    let is_doc_text = is_text || matches!(ext.as_str(), "docx" | "doc" | "rtf");
    Ok(FilePreview {
        path: p.to_string_lossy().to_string(),
        name,
        ext,
        size: meta.len(),
        is_text: is_doc_text,
        has_native_preview,
        content,
    })
}

#[tauri::command]
fn rename_case_file(case_path: String, file_path: String, new_name: String, replace: Option<String>) -> Result<String, String> {
    let clean = new_name.trim();
    if clean.is_empty() || matches!(clean, "." | "..") || clean.contains(['/', '\\']) {
        return Err("新文件名不合法".into());
    }
    let (_, src) = case_files::source(&case_path, &file_path)?;
    case_files::relocate(&src, &src.with_file_name(clean), replace.as_deref())
}

#[tauri::command]
fn move_case_file(case_path: String, file_path: String, target_dir: String, replace: Option<String>) -> Result<String, String> {
    let (base, src) = case_files::source(&case_path, &file_path)?;
    let dir = expand_tilde(&target_dir).canonicalize().map_err(|e| e.to_string())?;
    if !dir.is_dir() || !dir.starts_with(&base) {
        return Err("目标文件夹不在当前案件内".into());
    }
    let dest = dir.join(src.file_name().ok_or("无效文件名")?);
    case_files::relocate(&src, &dest, replace.as_deref())
}

#[tauri::command]
fn create_case_folder(
    case_path: String,
    parent_rel_path: Option<String>,
    folder_name: String,
) -> Result<String, String> {
    let clean = folder_name.trim();
    if clean == "." || clean.is_empty() || clean.contains('/') || clean.contains('\\') || clean == ".." {
        return Err("文件夹名称不合法（不可为空或包含路径分隔符）".into());
    }
    let base = fs::canonicalize(expand_tilde(&case_path)).map_err(|e| e.to_string())?;
    let target_parent = match parent_rel_path.as_deref().map(str::trim) {
        Some(rel) if !rel.is_empty() => {
            if Path::new(rel).components().any(|part| !matches!(part, std::path::Component::Normal(_))) {
                return Err("越界路径已拦截".into());
            }
            base.join(rel)
        }
        _ => base.clone(),
    };
    let target_parent = target_parent.canonicalize().map_err(|e| format!("无法访问上级目录：{e}"))?;
    let dest = target_parent.join(clean);
    if !dest.starts_with(&base) {
        return Err("越界操作已拦截".into());
    }
    if dest.exists() {
        return Err(format!("目录「{}」已存在", clean));
    }
    fs::create_dir(&dest).map_err(|e| format!("新建文件夹失败: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

/// Removes a case from Folion; optionally moves the local folder to macOS Trash (never silently permanent-deletes).
/// Supports unlinking external cases outside `root_dir` cleanly (#20).
#[tauri::command]
fn trash_case(root_dir: String, case_path: String, delete_local: bool) -> Result<String, String> {
    let root = if root_dir.trim().is_empty() { None } else {
        Some(fs::canonicalize(expand_tilde(&root_dir)).map_err(|e| e.to_string())?)
    };
    let target = fs::canonicalize(expand_tilde(&case_path)).map_err(|e| e.to_string())?;
    if root.as_ref() == Some(&target) {
        return Err("越界操作已拦截：不可移除案件根目录本身".into());
    }
    let target_str = target.to_string_lossy().to_string();
    let raw_str = expand_tilde(&case_path).to_string_lossy().to_string();
    if delete_local && expand_tilde(&case_path).is_symlink() {
        return Err("案件目录已变为链接，请刷新列表后核对".into());
    }
    let _lock = identity_audit::lock_registry(&app_support_dir()?)?;
    let mut linked = load_linked_cases()?;
    let mut hidden = load_hidden_cases()?;
    let is_linked = linked.iter().any(|l| {
        l == &target_str
            || l == &raw_str
            || fs::canonicalize(expand_tilde(l)).ok().as_ref() == Some(&target)
    });
    let is_in_root = root.as_deref().is_some_and(|dir| target.parent() == Some(dir));
    if !is_in_root && !is_linked {
        return Err("越界操作已拦截：目标既不在当前案件根目录内，也不在已关联外部案件列表中".into());
    }

    if is_linked {
        linked.retain(|l| {
            l != &target_str
                && l != &raw_str
                && fs::canonicalize(expand_tilde(l)).ok().as_ref() != Some(&target)
        });
    }

    if delete_local {
        let mode = move_to_user_trash_or_remove(&target)?;
        if is_linked { save_linked_cases(&linked)?; }
        let previous_len = hidden.len();
        hidden.retain(|h| h != &target_str && h != &case_path && h != &raw_str);
        if hidden.len() != previous_len { save_hidden_cases(&hidden)?; }
        Ok(mode)
    } else {
        if is_in_root {
            if !hidden.contains(&raw_str) {
                hidden.push(raw_str);
            }
            if !hidden.contains(&target_str) {
                hidden.push(target_str);
            }
            save_hidden_cases(&hidden)?;
        }
        if is_linked { save_linked_cases(&linked)?; }
        Ok("hidden".into())
    }
}

#[tauri::command]
fn trash_case_item(case_path: String, item_path: String) -> Result<(), String> {
    let (_, target) = case_files::source(&case_path, &item_path)?;
    move_to_user_trash_or_remove(&target)?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCaseMetaReq {
    // A secondary proceeding owns none of the primary profile fields.
    // Some(empty) is a read under the same lock, without rewriting AGENTS.md.
    #[serde(default)]
    pub shared_patch: Option<std::collections::BTreeMap<String, String>>,
    pub case_path: String,
    pub stage: String,
    pub role: String,
    pub case_number: String,
    pub our_party: String,
    pub opposing_party: String,
    pub claim_amount: String,
    #[serde(default)]
    pub cause_of_action: String,
    #[serde(default)]
    pub court: String,
    #[serde(default)]
    pub core_issues: String,
    #[serde(default)]
    pub next_milestone: String,
}

pub(crate) fn update_case_metadata_inner(req: UpdateCaseMetaReq) -> Result<CaseSummary, String> {
    write_case_metadata(req, None)
}

// Serialize manual and AI commits. Never hold this lock during model inference.
pub(crate) fn write_case_metadata(req: UpdateCaseMetaReq, expected: Option<&str>) -> Result<CaseSummary, String> {
    static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITES.lock().map_err(|_| "案件概况写入锁异常")?;
    let base = expand_tilde(&req.case_path);
    if !base.exists() {
        return Err("案件目录不存在".into());
    }
    let agents_path = base.join("AGENTS.md");
    if agents_path.is_symlink() { return Err("案件概况文件不可为链接".into()); }
    let existing = match fs::read_to_string(&agents_path) {
        Ok(value) => value,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
    if expected.is_some_and(|text| text != existing) {
        return Err("提炼期间案件概况已修改，已保留最新内容，请重新提炼".into());
    }
    let old_meta = parse_case_agents(&base)?;
    let case_name = base
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    let upsert_field = |text: String, key: &str, val: &str| -> String {
        let prefix = format!("- {}:", key);
        let new_line = format!("- {}: {}", key, val.trim().replace(['\r', '\n'], " "));
        let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
        let start = lines.iter().position(|l| l.trim() == "## 案件基础信息")
            .unwrap_or_else(|| {
                let pos = lines.iter().position(|l| l.starts_with("## ")).unwrap_or(lines.len());
                lines.insert(pos, "## 案件基础信息".into());
                pos
            }) + 1;
        let count = lines[start..].iter().take_while(|l| !l.trim_start().starts_with('#')).count();
        if let Some(line) = lines[start..start+count].iter_mut().find(|l| l.trim().starts_with(&prefix)) {
            *line = new_line;
        } else {
            lines.insert(start, new_line);
        }
        lines.join("\n")
    };

    let mut body = if existing.trim().is_empty() {
        format!(
            "# {}\n\n## 案件基础信息\n- case_id: {}\n",
            case_name, old_meta.id
        )
    } else {
        existing
    };
    let should_write = if let Some(patch) = &req.shared_patch {
        for (key, value) in patch {
            let label = match key.as_str() {
                "ourParty" => "我方当事人",
                "opposingParty" => "对方当事人",
                "claimAmount" => "标的金额",
                "causeOfAction" => "案由",
                _ => return Err("非主程序只能修改案件共享字段".into()),
            };
            body = upsert_field(body, label, value);
        }
        !patch.is_empty()
    } else {
        body = upsert_field(body, "案号", &req.case_number);
        body = upsert_field(body, "案由", &req.cause_of_action);
        body = upsert_field(body, "审理机构", &req.court);
        body = upsert_field(body, "程序阶段", &req.stage);
        body = upsert_field(body, "我方地位", &req.role);
        body = upsert_field(body, "我方当事人", &req.our_party);
        body = upsert_field(body, "对方当事人", &req.opposing_party);
        body = upsert_field(body, "标的金额", &req.claim_amount);
        body = upsert_field(body, "核心争点", &req.core_issues);
        body = upsert_field(body, "关键节点", &req.next_milestone);
        true
    };
    if should_write {
        if !body.ends_with('\n') {
            body.push('\n');
        }
        m2::atomic_write_text(&agents_path, &body).map_err(|e| format!("写入案件概况失败: {e}"))?;
    }

    let updated = parse_case_agents(&base)?;
    Ok(CaseSummary {
        id: updated.id,
        name: case_name,
        path: base.to_string_lossy().to_string(),
        stage: updated.stage,
        role: updated.role,
        case_number: updated.case_number,
        our_party: updated.our_party,
        opposing_party: updated.opposing_party,
        claim_amount: updated.claim_amount,
        cause_of_action: updated.cause_of_action,
        court: updated.court,
        core_issues: updated.core_issues,
        next_milestone: updated.next_milestone,
        file_count: count_files_recursive(&base),
    })
}

#[tauri::command]
fn update_case_metadata(req: UpdateCaseMetaReq) -> Result<CaseSummary, String> {
    update_case_metadata_inner(req)
}

fn encode_uri_component(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn authorize_workspace_item(
    raw_path: &str,
    block_executables: bool,
    allow_registry_paths: bool,
    allow_final_symlink: bool,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err("目标路径无效".into());
    }
    let p = expand_tilde(trimmed);
    let sym_meta = fs::symlink_metadata(&p)
        .map_err(|_| format!("目标文件不存在或已被移动：{}", p.display()))?;
    // Listing a symlink's target in Finder is read-only and must still work
    // for user-configured links such as ~/.agents/skills. Opening a symlink
    // through a system application remains blocked.
    if sym_meta.file_type().is_symlink() && !allow_final_symlink {
        return Err("安全限制：不支持直接通过系统调用打开符号链接".into());
    }
    let canonical = p
        .canonicalize()
        .map_err(|e| format!("无法解析目标路径: {e}"))?;

    let cfg = load_workspace_config_inner();
    let app_dir = app_support_dir()?;
    let mut allowed_roots: Vec<PathBuf> = Vec::new();
    if !cfg.root_dir.trim().is_empty() {
        allowed_roots.push(expand_tilde(&cfg.root_dir));
    }
    for linked in load_linked_cases()? {
        if !linked.trim().is_empty() {
            allowed_roots.push(expand_tilde(&linked));
        }
    }
    allowed_roots.push(app_dir.clone());
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            allowed_roots.push(PathBuf::from(home).join(".agents/skills"));
        }
    }
    if allow_registry_paths {
        if let Ok(reg) = identity_audit::read_map::<std::collections::HashMap<String, String>>(
            &app_dir,
            "case_registry.json",
        ) {
            for registered_path in reg.keys() {
                if !registered_path.trim().is_empty() {
                    allowed_roots.push(expand_tilde(registered_path));
                }
            }
        }
        if let Ok(conflicts) = identity_audit::load_conflicts(&app_dir) {
            for paths in conflicts.values() {
                for conflict_path in paths {
                    if !conflict_path.trim().is_empty() {
                        allowed_roots.push(expand_tilde(conflict_path));
                    }
                }
            }
        }
    }

    let in_workspace = allowed_roots
        .into_iter()
        .filter_map(|r| r.canonicalize().ok())
        .any(|canon_root| canon_root.parent().is_some() && canonical.starts_with(&canon_root));
    if !in_workspace {
        return Err("安全限制：仅可操作当前案件工作区或应用数据目录内的文件".into());
    }

    if block_executables {
        const BLOCKED_OPEN_EXTS: &[&str] = &[
            "app", "bundle", "command", "tool", "terminal", "workflow", "action",
            "pkg", "mpkg", "dmg", "scpt", "scptd", "applescript", "osa",
            "sh", "zsh", "bash", "csh", "ksh", "py", "rb", "pl", "js",
            "kext", "plugin", "prefpane", "qlgenerator", "xpc",
        ];
        for ancestor in canonical.ancestors() {
            if let Some(ext) = ancestor
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
            {
                if BLOCKED_OPEN_EXTS.contains(&ext.as_str()) {
                    return Err(format!(
                        "安全限制：禁止直接启动可执行程序、脚本或安装包（.{ext}），请在访达中查看"
                    ));
                }
            }
        }
        if canonical.is_file() {
            use std::io::Read;
            let mut magic = [0u8; 4];
            if let Ok(mut f) = fs::File::open(&canonical) {
                let n = f.read(&mut magic).unwrap_or(0);
                let is_shebang = n >= 2 && &magic[..2] == b"#!";
                let is_macho = n == 4
                    && matches!(
                        magic,
                        [0xcf, 0xfa, 0xed, 0xfe]
                            | [0xfe, 0xed, 0xfa, 0xcf]
                            | [0xce, 0xfa, 0xed, 0xfe]
                            | [0xfe, 0xed, 0xfa, 0xce]
                            | [0xca, 0xfe, 0xba, 0xbe]
                            | [0xbe, 0xba, 0xfe, 0xca]
                    );
                if is_shebang || is_macho {
                    return Err("安全限制：禁止直接启动可执行二进制或脚本文件，请在访达中查看".into());
                }
            }
        }
    }

    Ok(canonical)
}

#[tauri::command]
fn open_document_popout_window(
    app: AppHandle,
    case_id: String,
    file_path: String,
    file_name: String,
    rel_path: String,
    readonly: bool,
) -> Result<String, String> {
    if fs::symlink_metadata(expand_tilde(&file_path))
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err("独立阅卷窗口不支持符号链接文件".into());
    }
    let authorized = preview_path(&file_path)?;
    let mut hash: u64 = 14695981039346656037;
    let identity = file_identity(&fs::metadata(&authorized).map_err(|e| e.to_string())?);
    for b in file_path.as_bytes().iter().chain(identity.as_bytes()) {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    let label = format!("doc-{:016x}", hash);

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let query = format!(
        "index.html?popout=1&caseId={}&filePath={}&fileName={}&relPath={}&fileIdentity={}&readonly={}",
        encode_uri_component(&case_id),
        encode_uri_component(&file_path),
        encode_uri_component(&file_name),
        encode_uri_component(&rel_path),
        encode_uri_component(&identity),
        if readonly { "1" } else { "0" }
    );

    let open_doc_count = app
        .webview_windows()
        .keys()
        .filter(|k| k.starts_with("doc-"))
        .count() as f64;
    let offset = (open_doc_count % 6.0) * 36.0;

    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(query.into()))
        .title(&file_name)
        .inner_size(760.0, 880.0)
        .min_inner_size(420.0, 380.0)
        .position(140.0 + offset, 72.0 + offset)
        .title_bar_style(TitleBarStyle::Visible)
        .resizable(true)
        .build()
        .map_err(|e| format!("创建独立阅卷窗口失败: {e}"))?;

    Ok(label)
}

#[tauri::command]
fn set_window_always_on_top(window: tauri::Window, on_top: bool) -> Result<(), String> {
    window
        .set_always_on_top(on_top)
        .map_err(|e| format!("设置窗口置顶失败: {e}"))
}

#[tauri::command]
fn open_with_system_app(path: String) -> Result<(), String> {
    let target = authorize_workspace_item(&path, true, false, false)?;
    Command::new("/usr/bin/open")
        .arg("--")
        .arg(&target)
        .spawn()
        .map_err(|e| format!("无法调用系统应用打开文件: {e}"))?;
    Ok(())
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let target = authorize_workspace_item(&path, false, true, true)?;
    Command::new("/usr/bin/open")
        .args(["-R", "--"])
        .arg(&target)
        .spawn()
        .map_err(|e| format!("无法打开 Finder: {e}"))?;
    Ok(())
}

#[tauri::command]
fn save_case_ui_state(case_id: String, state_json: String) -> Result<(), String> {
    let dir = app_support_dir()?.join("state");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe_id = canonical_case_storage_key(&case_id);
    let file = dir.join(format!("{}.json", safe_id));
    m2::atomic_write_text(&file, &state_json).map_err(|e| format!("保存现场状态失败: {e}"))
}

#[tauri::command]
fn load_case_ui_state(case_id: String) -> Result<Option<String>, String> {
    let dir = app_support_dir()?.join("state");
    let safe_id = canonical_case_storage_key(&case_id);
    let file = dir.join(format!("{}.json", safe_id));
    if !file.exists() {
        return Ok(None);
    }
    fs::read_to_string(file)
        .map(Some)
        .map_err(|e| format!("读取现场状态失败: {e}"))
}

#[cfg(test)]
fn save_case_deliverables(case_id: String, deliverables_json: String) -> Result<(), String> {
    let dir = app_support_dir()?.join("deliverables");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe_id = canonical_case_storage_key(&case_id);
    let file = dir.join(format!("{}.json", safe_id));
    m2::atomic_write_text(&file, &deliverables_json).map_err(|e| format!("保存自动成果失败: {e}"))
}

#[cfg(test)]
fn load_case_deliverables(case_id: String) -> Result<Option<String>, String> {
    let dir = app_support_dir()?.join("deliverables");
    let safe_id = canonical_case_storage_key(&case_id);
    let file = dir.join(format!("{}.json", safe_id));
    if !file.exists() {
        return Ok(None);
    }
    fs::read_to_string(file)
        .map(Some)
        .map_err(|e| format!("读取自动成果失败: {e}"))
}

#[cfg(test)]
fn save_case_tabular(case_id: String, tabular_json: String) -> Result<(), String> {
    let dir = app_support_dir()?.join("tabular");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe_id = canonical_case_storage_key(&case_id);
    let file = dir.join(format!("{}.json", safe_id));
    m2::atomic_write_text(&file, &tabular_json).map_err(|e| format!("保存表格审查数据失败: {e}"))
}

#[cfg(test)]
fn load_case_tabular(case_id: String) -> Result<Option<String>, String> {
    let dir = app_support_dir()?.join("tabular");
    let safe_id = canonical_case_storage_key(&case_id);
    let file = dir.join(format!("{}.json", safe_id));
    if !file.exists() {
        return Ok(None);
    }
    fs::read_to_string(file)
        .map(Some)
        .map_err(|e| format!("读取表格审查数据失败: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                m3::hearing_alerts::shutdown(window.label(), None);
                hearing::shutdown_window(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            m3::hearing_alerts::hearing_alert_model_status,
            m3::hearing_alerts::download_hearing_alert_model,
            m3::hearing_alerts::start_hearing_alerts,
            m3::hearing_alerts::stop_hearing_alerts,
            m3::hearing_alerts::hearing_alert_sources,
            m3::hearing_alerts::infer_hearing_alert,
            get_workspace_config,
            save_workspace_config,
            list_cases,
            m2::link_case_folder,
            read_case_tree,
            read_file_text,
            rename_case_file,
            move_case_file,
            create_case_folder,
            trash_case,
            trash_case_item,
            update_case_metadata,
            open_with_system_app,
            open_document_popout_window,
            set_window_always_on_top,
            reveal_in_finder,
            save_case_ui_state,
            load_case_ui_state,
            identity_audit::inspect_case_identity_audit,
            identity_audit::rebind_case_identity,
            identity_audit::isolate_case_folder_identity,
            identity_audit::dismiss_case_identity_conflict,
            m2::analyze_incoming_files,
            m2::inspect_dropped_paths,
            m2::import_as_new_case,
            m2::import_into_existing_case,
            m2::import_into_temp_area,
            m2::ingest_file_to_case,
            m2::ingest_file_to_temp,
            m2::list_temp_files,
            m2::sync_case_markdown_index,
            m2::get_case_knowledge_summary,
            m2::search_case_knowledge,
            m2::search_all_cases_knowledge,
            m2::search_all_cases_report,
            m2::get_ocr_runtime_status,
            m2::run_local_ocr_queue,
            m2::cancel_local_ocr_queue,
            m2::set_ocr_issue_ignored,
            m3::read_file_binary_data_url,
            m3::get_office_render_engine_status,
            m3::clear_render_cache,
            m3::save_case_annotations,
            m3::load_case_annotations,
            m3::get_pi_runtime_status,
            m3::get_agent_capabilities,
            m3::list_mcp_servers,
            m3::save_mcp_server,
            m3::delete_mcp_server,
            m3::import_system_mcp_servers,
            m3::test_mcp_server,
            m3::list_skills,
            m3::save_custom_skill,
            m3::import_skill_from_path,
            m3::toggle_skill_enabled,
            m3::delete_skill,
            m3::scan_local_agent_configs,
            m3::migrate_selected_agent_items,
            m3::test_ai_connection,
            m3::list_ai_models,
            m3::run_pi_query,
            m3::extract_case_profile_ai,
            m3::save_pi_history,
            m3::load_pi_history,
            m3::save_draft_to_case,
            m3::export_word_draft_to_case,
            m3::read_docx_for_redline,
            m3::apply_docx_redline_edits,
            hearing::get_hearing_engine_status,
            hearing::download_asr_model,
            hearing::delete_asr_model,
            hearing::register_my_voiceprint,
            hearing::delete_my_voiceprint,
            hearing::transcribe_hearing_chunk,
            hearing::relabel_hearing_cluster,
            hearing::transcribe_imported_audio,
            hearing::record_my_voiceprint_native,
            hearing::replay_hearing_clip,
            hearing::retry_hearing_clip,
            hearing::separate_hearing_clip,
            hearing::test_hearing_mic,
            hearing::test_hearing_readback,
            hearing::cancel_hearing_mic_test,
            hearing::prepare_hearing_mic,
            hearing::switch_hearing_to_local,
            hearing::start_hearing_mic_native,
            hearing::stop_hearing_mic_native,
            hearing::test_cloud_asr_connection,
            toolkit::scan_case_duplicates,
            toolkit::trash_duplicate,
            toolkit::merge_and_bates_pdfs,
            toolkit::redact_pdf_file,
            toolkit::run_mineru_refine_file,
            toolkit::adopt_mineru_draft,
            toolkit::generate_evidence_list_docx,
            toolkit::export_encrypted_vault_backup,
            toolkit::restore_encrypted_vault_backup,
            toolkit::export_annotated_pdf,
            toolkit::get_environment_health
        ])
        .build(tauri::generate_context!())
        .expect("error while building Folion Beta")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                m3::hearing_alerts::shutdown_all();
                hearing::shutdown_all();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_default_accent_matches_design_and_respects_saved_choices() {
        let defaults = WorkspaceConfig::default();
        assert_eq!(defaults.accent, "ink");
        let mut saved = serde_json::to_value(defaults).unwrap();
        saved["accent"] = "pine".into();
        assert_eq!(serde_json::from_value::<WorkspaceConfig>(saved).unwrap().accent, "pine");
    }

    #[test]
    fn u002_standard_folders_are_editable() {
        let base = app_support_dir().unwrap().join("五类目录");
        for rel in ["0.程序文书（收）", "2.对方诉辩材料", "3.我方证据/0.原始材料",
                    "4.对方证据/1.证据材料", "1.我方诉辩文件/0.定稿提交"] {
            let dir = base.join(rel);
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("文件.txt");
            fs::write(&path, "虚构").unwrap();
            let next = rename_case_file(base.display().to_string(), path.display().to_string(), "版本..二.txt".into(), None).unwrap();
            assert_eq!(fs::read_to_string(next).unwrap(), "虚构");
        }
    }

    #[test]
    fn create_case_and_index_after_rename() {
        let tmp = std::env::temp_dir().join(format!("clearfolio-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let root_str = tmp.to_string_lossy().to_string();

        // 1. Create case with v1.8 folders
        let created = create_case(CreateCaseReq {
            root_dir: root_str.clone(),
            name: "261213 测试原告 vs 测试被告 合同纠纷".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: default_v18_first_instance(),
            template_label: None,
        })
        .expect("create_case should succeed");

        assert!(Path::new(&created.path).join("AGENTS.md").exists());
        assert!(Path::new(&created.path).join("3.我方证据/0.原始材料").exists());

        // 2. Rename a file in the standard evidence directory and restore its name
        let orig_file = Path::new(&created.path).join("3.我方证据/0.原始材料/原件合同.txt");
        fs::write(&orig_file, "第六条 违约金按日万分之五计算。\n\n第四条 质量异议期为七日。").unwrap();
        let renamed_original = rename_case_file(
            created.path.clone(),
            orig_file.to_string_lossy().to_string(),
            "更名.txt".into(), None,
        );
        rename_case_file(created.path.clone(), renamed_original.unwrap(), "原件合同.txt".into(), None).unwrap();

        // 3. Write a writable draft file & verify rename succeeds
        let draft_file = Path::new(&created.path).join("1.我方诉辩文件/起诉状草稿.txt");
        fs::write(&draft_file, "诉讼请求：支付违约金 67840 元。").unwrap();
        let renamed = rename_case_file(
            created.path.clone(),
            draft_file.to_string_lossy().to_string(),
            "起诉状_修订版.txt".into(), None,
        )
        .expect("writable draft rename should succeed");
        assert!(Path::new(&renamed).exists());

        // 4. Verify path traversal is rejected
        let escape_err = rename_case_file(
            created.path.clone(),
            renamed.clone(),
            "../escape.txt".into(), None,
        );
        assert!(escape_err.is_err(), "path traversal MUST be rejected");

        // 5. Verify M2 incremental Markdown indexing & cross-document knowledge link + full-text search
        let sum = m2::sync_case_markdown_index_inner(created.id.clone(), created.path.clone(), None)
            .expect("sync index should succeed");
        assert!(sum.indexed_count >= 2);
        assert!(sum.updated_count >= 2, "first sync should convert files");
        assert!(sum.link_count >= 1, "should detect shared '违约金' link across files");

        // Second sync without file edits should be an incremental no-op (updated_count == 0)
        let sum2 = m2::sync_case_markdown_index_inner(created.id.clone(), created.path.clone(), None)
            .expect("second incremental sync should succeed");
        assert_eq!(sum2.updated_count, 0, "unchanged files must not be re-converted");

        // Editing a file should trigger incremental re-sync for only that file
        fs::write(&renamed, "诉讼请求：支付违约金 88000 元（已更新）。").unwrap();
        let sum3 = m2::sync_case_markdown_index_inner(created.id.clone(), created.path.clone(), None)
            .expect("third incremental sync after edit should succeed");
        assert_eq!(sum3.updated_count, 1, "only the edited file should be re-converted");

        let hits = m2::search_case_knowledge(created.id.clone(), "88000".into())
            .expect("search should find updated content");
        assert_eq!(hits.len(), 1, "updated markdown content must be searchable");

        let hits = m2::search_case_knowledge(created.id.clone(), "违约金".into())
            .expect("search should succeed");
        assert!(hits.len() >= 2, "should match both contract and draft");

        // 6. Verify ingest deduplication never overwrites existing file
        let incoming = tmp.join("原件合同.txt");
        fs::write(&incoming, "新版本内容").unwrap();
        let saved_path = m2::ingest_file_to_case(
            incoming.to_string_lossy().to_string(),
            created.path.clone(),
            "3.我方证据/0.原始材料".into(),
        )
        .expect("ingest should succeed");
        assert!(saved_path.ends_with("原件合同-1.txt"), "must auto-deduplicate without overwriting");

        // 7. Verify M3 controlled draft saving into 1.我方诉辩文件/ without overwriting
        let d1 = m3::save_draft_to_case(
            created.path.clone(),
            "违约金分析".into(),
            "# 违约金分析\n第一稿".into(),
        )
        .expect("first draft save should succeed");
        let d2 = m3::save_draft_to_case(
            created.path.clone(),
            "违约金分析".into(),
            "# 违约金分析\n第二稿".into(),
        )
        .expect("second draft save should auto-deduplicate");
        assert!(d1.contains("1.我方诉辩文件"));
        assert!(d2.ends_with("违约金分析_工作稿-1.md"));

        // 8. Verify M3 per-case Pi history persistence
        m3::save_pi_history(created.id.clone(), r#"[{"id":"1"}]"#.into()).unwrap();
        let loaded_pi = m3::load_pi_history(created.id.clone()).unwrap();
        assert_eq!(loaded_pi.as_deref(), Some(r#"[{"id":"1"}]"#));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn audit_regression_p0_p1_p2() {
        let tmp = std::env::temp_dir().join(format!("folion_audit_{}", Uuid::new_v4()));
        let case_a = tmp.join("青山案");
        let case_b = tmp.join("白水案");
        fs::create_dir_all(case_a.join("3.我方证据/0.原始材料")).unwrap();
        fs::create_dir_all(case_b.join("3.我方证据/0.原始材料")).unwrap();

        // #01: Pure Chinese case folders MUST NOT collide in storage key or index
        let key_a = canonical_case_storage_key("case-青山案");
        let key_b = canonical_case_storage_key("case-白水案");
        assert_ne!(key_a, key_b, "Pure Chinese case IDs must produce distinct storage keys");
        assert_ne!(key_a, "case-");

        let meta_a = parse_case_agents(&case_a).unwrap();
        let meta_b = parse_case_agents(&case_b).unwrap();
        assert_ne!(meta_a.id, meta_b.id, "Pure Chinese folders must get distinct stable IDs");

        fs::write(case_a.join("3.我方证据/0.原始材料/甲案凭证.txt"), "青山独有金额10000元").unwrap();
        fs::write(case_b.join("3.我方证据/0.原始材料/乙案凭证.txt"), "白水独有金额88888元").unwrap();
        m2::sync_case_markdown_index_inner(meta_a.id.clone(), case_a.to_string_lossy().to_string(), None).unwrap();
        m2::sync_case_markdown_index_inner(meta_b.id.clone(), case_b.to_string_lossy().to_string(), None).unwrap();

        let hits_a_own = m2::search_case_knowledge(meta_a.id.clone(), "青山独有".into()).unwrap();
        let hits_a_leak = m2::search_case_knowledge(meta_a.id.clone(), "白水独有".into()).unwrap();
        assert_eq!(hits_a_own.len(), 1, "Case A must find its own unique keyword");
        assert_eq!(hits_a_leak.len(), 0, "Case A must NEVER see Case B's content");

        // #04: A parent directory can be renamed and restored.
        let parent_rename = rename_case_file(
            case_a.to_string_lossy().to_string(),
            case_a.join("3.我方证据").to_string_lossy().to_string(),
            "3.模拟新名称".into(), None,
        );
        rename_case_file(case_a.display().to_string(), parent_rename.unwrap(), "3.我方证据".into(), None).unwrap();

        // #12: Same-second, same-byte-length edit (10000 -> 90000) MUST trigger re-indexing!
        fs::write(case_a.join("3.我方证据/0.原始材料/甲案凭证.txt"), "青山独有金额90000元").unwrap();
        let resync = m2::sync_case_markdown_index_inner(meta_a.id.clone(), case_a.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(resync.updated_count, 1, "Same-length same-second edit must re-index");
        assert_eq!(m2::search_case_knowledge(meta_a.id.clone(), "90000".into()).unwrap().len(), 1);
        assert_eq!(m2::search_case_knowledge(meta_a.id.clone(), "10000".into()).unwrap().len(), 0);

        // #18: Default markdown storage mode is app_support (does not pollute case folder)
        assert_eq!(WorkspaceConfig::default().md_storage_mode, "app_support");

        // Priority 1 (#01): Rename folder + recreate new case at old path MUST NOT leak history!
        let root_r = tmp.join("root_reuse");
        fs::create_dir_all(&root_r).unwrap();
        let created_a = create_case(CreateCaseReq {
            root_dir: root_r.to_string_lossy().to_string(),
            name: "复用路径案".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: vec!["3.我方证据/0.原始材料".into()],
            template_label: None,
        })
        .unwrap();
        m3::save_pi_history(created_a.id.clone(), r#"[{"case":"A_ONLY"}]"#.into()).unwrap();
        let renamed_a = root_r.join("复用路径案_已改名");
        fs::rename(&created_a.path, &renamed_a).unwrap();

        let created_b = create_case(CreateCaseReq {
            root_dir: root_r.to_string_lossy().to_string(),
            name: "复用路径案".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: vec!["3.我方证据/0.原始材料".into()],
            template_label: None,
        })
        .unwrap();
        assert_ne!(created_a.id, created_b.id);
        m3::save_pi_history(created_b.id.clone(), r#"[{"case":"B_ONLY"}]"#.into()).unwrap();

        let re_a = parse_case_agents(&renamed_a).unwrap();
        let re_b = parse_case_agents(Path::new(&created_b.path)).unwrap();
        assert_eq!(re_a.id, created_a.id, "Renamed Case A must retain its original UUID");
        assert_eq!(re_b.id, created_b.id, "New Case B at reused path must retain its own UUID");
        assert_eq!(m3::load_pi_history(re_a.id).unwrap().as_deref(), Some(r#"[{"case":"A_ONLY"}]"#));
        assert_eq!(m3::load_pi_history(re_b.id).unwrap().as_deref(), Some(r#"[{"case":"B_ONLY"}]"#));

        // P0-1 Case A: External folders WITHOUT AGENTS.md — rename A, create B at old path -> ZERO cross-case leak!
        let ext_old = tmp.join("无编号外置案");
        let ext_renamed = tmp.join("无编号外置案_改名");
        fs::create_dir_all(&ext_old).unwrap();
        let ext_a_meta = parse_case_agents(&ext_old).unwrap();
        m3::save_pi_history(ext_a_meta.id.clone(), r#"[{"ext":"A"}]"#.into()).unwrap();
        fs::rename(&ext_old, &ext_renamed).unwrap();
        fs::create_dir_all(&ext_old).unwrap(); // brand new inode at old path!
        let ext_b_meta = parse_case_agents(&ext_old).unwrap();
        let ext_a_after = parse_case_agents(&ext_renamed).unwrap();
        assert_eq!(ext_a_after.id, ext_a_meta.id, "Renamed no-AGENTS folder must keep original ID via inode");
        assert_ne!(ext_b_meta.id, ext_a_meta.id, "New folder reusing old path must get fresh ID");
        assert_eq!(m3::load_pi_history(ext_b_meta.id).unwrap(), None, "New folder must NEVER read old folder history");

        // P0-1 Case B: Copied folder with identical AGENTS.md case_id — rename original, enumerate COPY FIRST!
        let orig_dir = tmp.join("原件案");
        let orig_renamed = tmp.join("原件案_改名");
        let copy_dir = tmp.join("副本案");
        let shared_uuid = format!("shared-{}", Uuid::new_v4());
        fs::create_dir_all(&orig_dir).unwrap();
        fs::write(orig_dir.join("AGENTS.md"), format!("- case_id: {}\n", shared_uuid)).unwrap();
        let orig_meta = parse_case_agents(&orig_dir).unwrap();
        assert_eq!(orig_meta.id, shared_uuid);
        m3::save_pi_history(orig_meta.id.clone(), r#"[{"orig":"SECRET"}]"#.into()).unwrap();
        fs::create_dir_all(&copy_dir).unwrap();
        fs::write(copy_dir.join("AGENTS.md"), format!("- case_id: {}\n", shared_uuid)).unwrap();
        fs::rename(&orig_dir, &orig_renamed).unwrap();
        // Enumerate COPY FIRST, then renamed ORIGINAL!
        let copy_meta = parse_case_agents(&copy_dir).unwrap();
        let orig_after = parse_case_agents(&orig_renamed).unwrap();
        assert_ne!(copy_meta.id, shared_uuid, "Copy must NEVER hijack original's UUID even if enumerated first");
        assert_eq!(orig_after.id, shared_uuid, "Renamed original must keep its UUID");
        assert_eq!(m3::load_pi_history(copy_meta.id).unwrap(), None, "Copy must NEVER read original's history");
        assert_eq!(m3::load_pi_history(orig_after.id).unwrap().as_deref(), Some(r#"[{"orig":"SECRET"}]"#));

        // #10: 3-page OCR paragraph split keeps [第 X 页] attached to each page
        let ocr_paras = m2::split_indexed_paragraphs("[第 1 页]\n首行\n\n[第 2 页]\n第二页独有\n\n[第 3 页]\n第三页独有");
        assert_eq!(ocr_paras.len(), 3);
        assert!(ocr_paras[1].starts_with("[第 2 页]") && ocr_paras[1].contains("第二页独有"));
        assert!(ocr_paras[2].starts_with("[第 3 页]") && ocr_paras[2].contains("第三页独有"));

        // Round-3 regression: Markdown H1 followed by single newline + body text MUST NOT drop body text!
        let h1_paras = m2::split_indexed_paragraphs("# 合同补充条款\n金额88901元正文\n\n末段文字");
        assert!(
            h1_paras.iter().any(|p| p.contains("88901")),
            "H1-adjacent body text must be preserved, got {:?}",
            h1_paras
        );

        // #12: Full-file streaming SHA-256 detects 1-byte change inside a >9MB file!
        let big_file = tmp.join("big9mb.bin");
        let mut big_bytes = vec![b'A'; 9_380_819];
        big_bytes[4_000_000..4_000_005].copy_from_slice(b"10000");
        fs::write(&big_file, &big_bytes).unwrap();
        let h1 = m2::file_content_hash(&big_file);
        big_bytes[4_000_000..4_000_005].copy_from_slice(b"90000");
        fs::write(&big_file, &big_bytes).unwrap();
        let h2 = m2::file_content_hash(&big_file);
        assert_ne!(h1, h2, "Streaming SHA-256 must detect middle-of-file same-length edit in >9MB file");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn p0_1_multi_case_id_and_legacy_upgrade_and_hashless_ocr_regression() {
        let tmp = std::env::temp_dir().join(format!("folion_p01_reg_{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        // 1. Multi case_id in AGENTS.md (line 4 primary, line 69 related case):
        // extract_agents_case_id and parse_case_agents MUST agree on the FIRST primary case_id!
        let multi_dir = tmp.join("多编号原卷");
        fs::create_dir_all(&multi_dir).unwrap();
        let primary_id = format!("primary-{}", Uuid::new_v4());
        let related_id = format!("related-{}", Uuid::new_v4());
        let mut agents_lines = vec![
            "# 案件信息".to_string(),
            "".to_string(),
            "## 基本信息".to_string(),
            format!("- case_id: {}", primary_id),
        ];
        for i in 0..64 {
            agents_lines.push(format!("占位行 {}", i));
        }
        agents_lines.push("## 关联案件".to_string());
        agents_lines.push(format!("- case_id: {}", related_id));
        fs::write(multi_dir.join("AGENTS.md"), agents_lines.join("\n")).unwrap();

        assert_eq!(extract_agents_case_id(&multi_dir).as_deref(), Some(primary_id.as_str()));
        let parsed_multi = parse_case_agents(&multi_dir).unwrap();
        assert_eq!(parsed_multi.id, primary_id, "parse_case_agents must use primary (first) case_id");
        m3::save_pi_history(primary_id.clone(), r#"[{"only":"PRIMARY"}]"#.into()).unwrap();
        assert_eq!(
            m3::load_pi_history(parsed_multi.id.clone()).unwrap().as_deref(),
            Some(r#"[{"only":"PRIMARY"}]"#)
        );

        // 2. Legacy upgrade before inode binding: original renamed before upgrade, COPY enumerated FIRST!
        let upg_root = tmp.join("legacy_upg");
        fs::create_dir_all(&upg_root).unwrap();
        let orig = upg_root.join("原卷");
        let orig_renamed = upg_root.join("原卷_已改名");
        let copy = upg_root.join("副本");
        let legacy_id = format!("legacy-{}", Uuid::new_v4());
        fs::create_dir_all(&orig).unwrap();
        fs::write(orig.join("AGENTS.md"), format!("- case_id: {}\n", legacy_id)).unwrap();
        // Wait slightly so persisted history & subsequent copy have strictly later APFS timestamps
        std::thread::sleep(std::time::Duration::from_millis(25));
        m3::save_pi_history(legacy_id.clone(), r#"[{"hist":"B_ONLY"}]"#.into()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(25));
        fs::create_dir_all(&copy).unwrap();
        fs::write(copy.join("AGENTS.md"), format!("- case_id: {}\n", legacy_id)).unwrap();
        fs::rename(&orig, &orig_renamed).unwrap();

        // Enumerate COPY FIRST, then renamed ORIGINAL (no prior inode entry for legacy_id!)
        let copy_meta = parse_case_agents(&copy).unwrap();
        let orig_meta = parse_case_agents(&orig_renamed).unwrap();
        assert_ne!(copy_meta.id, legacy_id, "Copy created after history MUST NOT hijack legacy_id");
        assert_eq!(orig_meta.id, legacy_id, "Renamed original created before history MUST recover legacy_id");
        assert_eq!(m3::load_pi_history(copy_meta.id).unwrap(), None);
        assert_eq!(m3::load_pi_history(orig_meta.id).unwrap().as_deref(), Some(r#"[{"hist":"B_ONLY"}]"#));

        // 3. Hashless legacy OCR mirror replaced with same-size, same-mtime file MUST NOT keep stale amount!
        let ocr_case = tmp.join("无摘要镜像案");
        fs::create_dir_all(ocr_case.join("3.我方证据/0.原始材料")).unwrap();
        let src_doc = ocr_case.join("3.我方证据/0.原始材料/结算单.txt");
        fs::write(&src_doc, "结算金额为90000元整").unwrap();
        let ocr_meta = parse_case_agents(&ocr_case).unwrap();
        // First sync to establish md_dir path
        let s1 = m2::sync_case_markdown_index_inner(ocr_meta.id.clone(), ocr_case.to_string_lossy().to_string(), None).unwrap();
        // Overwrite the mirror with a legacy hashless ocr_indexed file carrying stale amount 10000 and matching mtime/size
        let (mtime, size) = {
            let md = fs::metadata(&src_doc).unwrap();
            let mt = md.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
            (mt, md.len())
        };
        let md_dir = PathBuf::from(&s1.md_dir);
        for e in fs::read_dir(&md_dir).unwrap().flatten() {
            let p = e.path();
            if p.file_name().and_then(|n| n.to_str()).map(|n| n.ends_with(".md") && !n.starts_with('_')).unwrap_or(false) {
                fs::write(
                    &p,
                    format!("---\nsource: 3.我方证据/0.原始材料/结算单.txt\nmtime: {}\nsize: {}\nstatus: ocr_indexed\n---\n\n# 结算单.txt\n\n结算金额为10000元整\n", mtime, size),
                ).unwrap();
            }
        }
        // Delete index JSON so sync must decide whether to resurrect the hashless OCR mirror
        let idx_file = app_support_dir().unwrap()
            .join("index")
            .join(canonical_case_storage_key(&ocr_meta.id))
            .join("index.json");
        fs::remove_file(&idx_file).expect("test requires a missing index before resync");

        let _s2 = m2::sync_case_markdown_index_inner(ocr_meta.id.clone(), ocr_case.to_string_lossy().to_string(), None).unwrap();
        assert_eq!(m2::search_case_knowledge(ocr_meta.id.clone(), "10000".into()).unwrap().len(), 0, "Stale hashless OCR mirror must NOT be resurrected");
        assert_eq!(m2::search_case_knowledge(ocr_meta.id.clone(), "90000".into()).unwrap().len(), 1, "Fresh content must be indexed");

        // Cleanup test artifacts in app_support_dir
        let base_app = app_support_dir().unwrap();
        for cid in [&primary_id, &legacy_id, &ocr_meta.id] {
            let slug = canonical_case_storage_key(cid);
            let _ = fs::remove_dir_all(base_app.join("pi-sandbox").join(&slug));
            let _ = fs::remove_dir_all(base_app.join("index").join(&slug));
        }
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn f2_hybrid_pdf_preserves_native_pages_and_merges_ocr_in_order() {
        let raw_pdftotext = "QA AQUA991 Page 1 Native-only QAMIX 合同金额 5280 元\x0c   \x0c第三页原生文本 合同编号 8888\x0c";
        let pages = m2::parse_pdftotext_pages(raw_pdftotext);
        assert_eq!(pages.len(), 3);
        assert!(matches!(&pages[0], m2::PdfPageExtract::Native(s) if s.contains("5280")));
        assert!(matches!(&pages[1], m2::PdfPageExtract::NeedsOcr));
        assert!(matches!(&pages[2], m2::PdfPageExtract::Native(s) if s.contains("8888")));

        let (partial_opt, st) = m2::format_pdf_pages_for_index(&pages);
        assert_eq!(st, "pending_local_ocr");
        let partial = partial_opt.expect("hybrid pdf should preserve native text during initial sync");
        assert!(partial.contains("[第 1 页]"));
        assert!(partial.contains("5280"));
        assert!(partial.contains("[第 2 页]\n（扫描/图片页，待本地 OCR 识别）"));

        // Simulate PaddleOCR running ONLY on scanned page 2
        let mut ocr_pages = std::collections::HashMap::new();
        ocr_pages.insert(2usize, "扫描页二 合同金额 5280 元".to_string());
        let merged = m2::merge_pdf_native_and_ocr_pages(&pages, &ocr_pages);
        let paras = m2::split_indexed_paragraphs(&merged);
        assert_eq!(paras.len(), 3);
        assert!(paras[0].starts_with("[第 1 页]") && paras[0].contains("5280") && !paras[0].contains('０'));
        assert!(paras[1].starts_with("[第 2 页]") && paras[1].contains("5280"));
        assert!(paras[2].starts_with("[第 3 页]") && paras[2].contains("8888"));
    }

    #[test]
    fn f7_create_case_records_truthful_template_label_for_blank_custom_and_v18() {
        let tmp = std::env::temp_dir().join(format!("folion_f7_tpl_{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let root_str = tmp.to_string_lossy().to_string();

        // 1. Blank case (empty folders)
        let blank = create_case(CreateCaseReq {
            root_dir: root_str.clone(),
            name: "QA空白卷".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: vec![],
            template_label: None,
        })
        .expect("blank case creation should succeed");
        let blank_entries: Vec<String> = fs::read_dir(&blank.path)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(blank_entries, vec!["AGENTS.md".to_string()]);
        let blank_agents = fs::read_to_string(Path::new(&blank.path).join("AGENTS.md")).unwrap();
        assert!(blank_agents.contains("骨架模板: 空白案件目录（无预设子目录）"));
        assert!(!blank_agents.contains("范式v1.8"));

        // 2. Custom template case
        let custom = create_case(CreateCaseReq {
            root_dir: root_str.clone(),
            name: "QA自定义卷".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: vec!["甲卷材料".into(), "乙卷证据/银行流水".into()],
            template_label: None,
        })
        .expect("custom case creation should succeed");
        assert!(Path::new(&custom.path).join("甲卷材料").is_dir());
        assert!(Path::new(&custom.path).join("乙卷证据/银行流水").is_dir());
        let custom_agents = fs::read_to_string(Path::new(&custom.path).join("AGENTS.md")).unwrap();
        assert!(custom_agents.contains("骨架模板: 自定义目录模板（共 2 个子目录）"));
        assert!(!custom_agents.contains("范式v1.8"));

        // 3. Standard v1.8 template case
        let v18 = create_case(CreateCaseReq {
            root_dir: root_str.clone(),
            name: "QA标准范式卷".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: default_v18_first_instance(),
            template_label: None,
        })
        .expect("v18 case creation should succeed");
        assert!(Path::new(&v18.path).join("0.程序文书（收）").is_dir());
        assert!(Path::new(&v18.path).join("10.研究决策").is_dir());
        let v18_agents = fs::read_to_string(Path::new(&v18.path).join("AGENTS.md")).unwrap();
        assert!(v18_agents.contains("骨架模板: 争议解决案件目录骨架（范式v1.8）"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn r2_b_ocr_merge_preserves_concurrently_added_and_updated_files() {
        let tmp = std::env::temp_dir().join(format!("folion_r2_b_race_{}", Uuid::new_v4()));
        let case_a = tmp.join("QA-Race-A");
        let case_b = tmp.join("QA-Race-B");
        fs::create_dir_all(&case_a).unwrap();
        fs::create_dir_all(&case_b).unwrap();

        let id_a = format!("race-a-{}", Uuid::new_v4());
        let id_b = format!("race-b-{}", Uuid::new_v4());
        fs::write(case_a.join("doc1.txt"), "初始文本 INITIAL-111").unwrap();
        fs::write(case_a.join("scan_sim.png"), b"fake-png-bytes-1").unwrap();
        fs::write(case_b.join("only_b.txt"), "乙卷独有 ONLY-B-999").unwrap();

        // 1. Initial sync: scan_sim.png is pending_local_ocr
        let s1 = m2::sync_case_markdown_index_inner(
            id_a.clone(),
            case_a.to_string_lossy().to_string(),
            None,
        )
        .unwrap();
        assert_eq!(s1.indexed_count, 1);
        assert_eq!(s1.pending_ocr_count, 1);
        let _ = m2::sync_case_markdown_index_inner(
            id_b.clone(),
            case_b.to_string_lossy().to_string(),
            None,
        )
        .unwrap();

        // 2. While OCR for scan_sim.png is in flight, new file added.txt arrives AND doc1.txt is updated!
        fs::write(case_a.join("added.txt"), "RACE-SYNTHETIC-680991").unwrap();
        fs::write(case_a.join("added2.txt"), "RACE-SECOND-770011").unwrap();
        fs::write(case_a.join("doc1.txt"), "更新后文本 UPDATED-222").unwrap();
        let s_mid = m2::sync_case_markdown_index_inner(
            id_a.clone(),
            case_a.to_string_lossy().to_string(),
            None,
        )
        .unwrap();
        assert_eq!(s_mid.indexed_count, 3);
        assert_eq!(s_mid.pending_ocr_count, 1);

        // 3. OCR finishes for scan_sim.png: writes ocr_indexed mirror & merges into latest index.json + reconciles
        let scan_abs = case_a.join("scan_sim.png");
        let scan_hash = m2::file_content_hash(&scan_abs);
        let md_path = PathBuf::from(&s1.md_dir).join(m2::canonical_md_filename("scan_sim.png"));
        let ocr_text = "扫描回执 OCR-DONE-5280";
        fs::write(
            &md_path,
            format!(
                "---\nsource: scan_sim.png\nmtime: 1\nsize: 16\ncontent_hash: {}\nstatus: ocr_indexed\nsynced_at: 2026-12-22 19:00:00\n---\n\n# scan_sim.png\n\n{}\n",
                scan_hash, ocr_text
            ),
        )
        .unwrap();
        let idx_path = app_support_dir()
            .unwrap()
            .join("index")
            .join(canonical_case_storage_key(&id_a))
            .join("index.json");
        m2::merge_ocr_doc_into_latest_index(
            &id_a,
            &case_a,
            &idx_path,
            m2::IndexedDocRecord {
                file_identity: String::new(),
                rel_path: "scan_sim.png".into(),
                file_name: "scan_sim.png".into(),
                md_path: md_path.to_string_lossy().to_string(),
                status: "indexed".into(),
                mtime: 1,
                size: 16,
                content_hash: scan_hash,
                ocr_error: None,
                paragraphs: m2::split_indexed_paragraphs(ocr_text),
            },
        )
        .unwrap();

        // Also add a third file right before final reconciliation (simulating addition just before OCR finishes)
        fs::write(case_a.join("added3.txt"), "RACE-LATE-990022").unwrap();
        let s_final = m2::sync_case_markdown_index_inner(
            id_a.clone(),
            case_a.to_string_lossy().to_string(),
            None,
        )
        .unwrap();
        assert_eq!(s_final.indexed_count, 5);
        assert_eq!(s_final.pending_ocr_count, 0);

        // Immediately searchable without manual resync or restart!
        assert_eq!(m2::search_case_knowledge(id_a.clone(), "RACE-SYNTHETIC-680991".into()).unwrap().len(), 1);
        assert_eq!(m2::search_case_knowledge(id_a.clone(), "RACE-SECOND-770011".into()).unwrap().len(), 1);
        assert_eq!(m2::search_case_knowledge(id_a.clone(), "RACE-LATE-990022".into()).unwrap().len(), 1);
        assert_eq!(m2::search_case_knowledge(id_a.clone(), "UPDATED-222".into()).unwrap().len(), 1);
        assert_eq!(m2::search_case_knowledge(id_a.clone(), "OCR-DONE-5280".into()).unwrap().len(), 1);
        // Cross-case isolation intact
        assert_eq!(m2::search_case_knowledge(id_a.clone(), "ONLY-B-999".into()).unwrap().len(), 0);
        assert_eq!(m2::search_case_knowledge(id_b.clone(), "RACE-SYNTHETIC-680991".into()).unwrap().len(), 0);
        assert_eq!(m2::search_case_knowledge(id_b.clone(), "ONLY-B-999".into()).unwrap().len(), 1);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn r2_d_duplicate_custom_folders_deduplicated_consistently() {
        let tmp = std::env::temp_dir().join(format!("folion_r2_d_dup_{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let root_str = tmp.to_string_lossy().to_string();

        let dup = create_case(CreateCaseReq {
            root_dir: root_str.clone(),
            name: "QA-Duplicate".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: vec![
                "QA-Docs".into(),
                "QA-Docs".into(),
                "QA-Docs/".into(),
                "./qa-docs".into(),
                "  QA-Docs  ".into(),
                "../escape".into(),
            ],
            template_label: Some("自定义目录模板（共 5 个子目录）".into()),
        })
        .expect("duplicate custom template creation should succeed");

        let mut entries: Vec<String> = fs::read_dir(&dup.path)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        entries.sort();
        assert_eq!(entries, vec!["AGENTS.md".to_string(), "QA-Docs".to_string()]);

        let agents = fs::read_to_string(Path::new(&dup.path).join("AGENTS.md")).unwrap();
        assert!(
            agents.contains("骨架模板: 自定义目录模板（共 1 个子目录）"),
            "AGENTS.md must report deduplicated folder count 1, got:\n{}",
            agents
        );
        assert!(!agents.contains("共 2 个") && !agents.contains("共 5 个"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn r3_4_unicode_nfc_nfd_duplicate_folders_deduplicated() {
        let tmp = std::env::temp_dir().join(format!("folion_r3_unicode_{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let root_str = tmp.to_string_lossy().to_string();

        let created = create_case(CreateCaseReq {
            root_dir: root_str.clone(),
            name: "QA-Unicode".into(),
            stage: "一审".into(),
            role: "我方为原告".into(),
            folders: vec![
                "Caf\u{00e9}".into(),     // NFC
                "Cafe\u{0301}".into(),     // NFD canonically equivalent to Café
                "CAF\u{00c9}".into(),      // case-insensitive equivalent on APFS
                "Cafe".into(),             // genuinely distinct directory
            ],
            template_label: None,
        })
        .expect("unicode custom template creation should succeed");

        let dir_count = fs::read_dir(&created.path)
            .unwrap()
            .flatten()
            .filter(|e| e.path().is_dir())
            .count();
        assert_eq!(dir_count, 2, "Expected 2 distinct directories (Café and Cafe)");

        let agents = fs::read_to_string(Path::new(&created.path).join("AGENTS.md")).unwrap();
        assert!(
            agents.contains("骨架模板: 自定义目录模板（共 2 个子目录）"),
            "AGENTS.md must record exact 2 unique directories, got:\n{}",
            agents
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn r4_2_redact_pdf_file_blocks_risky_attachment_without_publishing() {
        let tmp = std::env::temp_dir().join(format!("folion_r4_att_block_{}", Uuid::new_v4()));
        let case_dir = tmp.join("QA-Attach-Block");
        fs::create_dir_all(&case_dir).unwrap();

        let src_pdf = case_dir.join("attach_risk.pdf");
        let py_gen = Command::new("python3")
            .args([
                "-c",
                "import fitz, sys; d=fitz.open(); p=d.new_page(); p.insert_text((60,80),'Phone: 13800000000'); d.embfile_add('note.txt', b'Phone: 13800000000', filename='note.txt', desc='QA'); d.save(sys.argv[1]); d.close()",
            ])
            .arg(&src_pdf)
            .output()
            .expect("python3 with fitz should run");
        assert!(py_gen.status.success());

        let res = toolkit::redact_pdf_file_inner(toolkit::RedactPdfRequest {
            case_path: case_dir.to_string_lossy().to_string(),
            source_path: src_pdf.to_string_lossy().to_string(),
            redact_id_card: true,
            redact_bank_card: true,
            redact_phone: true,
            custom_terms: vec![],
        })
        .expect("redact_pdf_file_inner should return structured blocked result");

        assert!(res.blocked, "risky attachment must be blocked before publishing");
        assert!(res.output_path.is_empty());
        assert!(res.output_rel_path.is_empty());
        assert!(!res.residual_locations.is_empty());
        assert!(res.warning.contains("已拦截输出"));
        let would_be_out = case_dir.join("Folion成果输出/脱敏副本/attach_risk_脱敏版.pdf");
        assert!(!would_be_out.exists(), "blocked redaction must NOT create output PDF on disk");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn req_001_002_reuses_existing_local_markdown_draft_without_reocr() {
        let tmp = std::env::temp_dir().join(format!("folion_req001_md_{}", Uuid::new_v4()));
        let case_dir = tmp.join("QA-Local-Md-Reuse");
        fs::create_dir_all(case_dir.join("3.我方证据")).unwrap();
        fs::create_dir_all(case_dir.join("材料文本/3.我方证据")).unwrap();

        // 1. Scan PNG with existing valid Markdown draft under 材料文本/<rel>.md (Codex legacy layout)
        let png1 = case_dir.join("3.我方证据/回执1.png");
        fs::write(&png1, b"\x89PNG\r\n\x1a\nFAKEPNG1").unwrap();
        let draft1 = case_dir.join("材料文本/3.我方证据/回执1.png.md");
        fs::write(
            &draft1,
            "---\nsource: 3.我方证据/回执1.png\n---\n\n# 回执1.png\n\n银行电子回执：收款金额人民币880000元，付款日期2026年3月15日，付款人示例甲公司。\n",
        )
        .unwrap();

        // 2. Scan PNG with sibling <filename>.md draft right next to it
        let png2 = case_dir.join("3.我方证据/回执2.png");
        fs::write(&png2, b"\x89PNG\r\n\x1a\nFAKEPNG2").unwrap();
        let draft2 = case_dir.join("3.我方证据/回执2.png.md");
        fs::write(
            &draft2,
            "# 回执2.png\n\n快递签收单据：签收人示例乙公司财务部，签收时间2026年3月18日，单号SF1234567890。\n",
        )
        .unwrap();

        // 3. Scan PNG with unusable placeholder draft -> MUST NOT be reused, MUST remain pending_ocr
        let png3 = case_dir.join("3.我方证据/待识别3.png");
        fs::write(&png3, b"\x89PNG\r\n\x1a\nFAKEPNG3").unwrap();
        let draft3 = case_dir.join("材料文本/3.我方证据/待识别3.png.md");
        fs::write(&draft3, "待本机离线 OCR 识别中...\n").unwrap();

        let cid = format!("req001-{}", Uuid::new_v4());
        let summary = m2::sync_case_markdown_index_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            None,
        )
        .expect("sync should succeed");

        assert_eq!(summary.pending_ocr_count, 1, "Only placeholder-draft PNG should remain pending OCR");
        assert_eq!(summary.indexed_count, 2, "Both valid local Markdown drafts should be adopted and indexed");

        // Immediately searchable without running OCR
        let hits1 = m2::search_case_knowledge(cid.clone(), "880000".into()).unwrap();
        let hits2 = m2::search_case_knowledge(cid.clone(), "SF1234567890".into()).unwrap();
        assert_eq!(hits1.len(), 1);
        assert_eq!(hits1[0].rel_path, "3.我方证据/回执1.png");
        assert_eq!(hits2.len(), 1);
        assert_eq!(hits2[0].rel_path, "3.我方证据/回执2.png");

        // Cleanup app_support artifacts
        let base_app = app_support_dir().unwrap();
        let slug = canonical_case_storage_key(&cid);
        let _ = fs::remove_dir_all(base_app.join("index").join(&slug));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn deliverable_word_export_accepts_evidence_dir_and_rejects_traversal() {
        let tmp = std::env::temp_dir().join(format!("folion_docx_dir_{}", Uuid::new_v4()));
        let case_dir = tmp.join("QA-Docx-Target-Dir");
        fs::create_dir_all(case_dir.join("10.研究决策")).unwrap();
        fs::create_dir_all(case_dir.join("3.我方证据/0.原始材料")).unwrap();

        // 1. User-selected evidence folder is valid
        let evidence_output = m3::export_word_draft_to_case_with_options(
            &case_dir.to_string_lossy(),
            "测试意见书",
            "一、事实\n正文内容。",
            None,
            None,
            None,
            None,
            None,
            Some("3.我方证据/0.原始材料"),
        );
        assert!(Path::new(&evidence_output.unwrap().path).is_file());

        // 2. Path traversal MUST be rejected
        let err_trav = m3::export_word_draft_to_case_with_options(
            &case_dir.to_string_lossy(),
            "测试意见书",
            "一、事实\n正文内容。",
            None,
            None,
            None,
            None,
            None,
            Some("../outside"),
        );
        assert!(err_trav.is_err(), "Path traversal target_rel_dir MUST fail");

        // 3. Writable target folder succeeds and lands in exact folder
        let ok = m3::export_word_draft_to_case_with_options(
            &case_dir.to_string_lossy(),
            "初步法律意见书",
            "一、案件概况\n本案系买卖合同纠纷。",
            None,
            None,
            Some("standard"),
            None,
            None,
            Some("10.研究决策"),
        )
        .expect("Exporting into writable 10.研究决策 should succeed");
        assert!(ok.rel_path.starts_with("10.研究决策/"));
        assert!(ok.rel_path.ends_with(".docx"));
        assert!(PathBuf::from(&ok.path).exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn ocr_queue_unified_states_text_empty_error_writeback_cancel_and_resync() {
        let tmp = std::env::temp_dir().join(format!("folion_ocr_states_{}", Uuid::new_v4()));
        let case_dir = tmp.join("SyntheticOcrCase");
        fs::create_dir_all(case_dir.join("3.我方证据")).unwrap();

        // Synthetic files: text, blank (zero-line), corrupt (error), writeback fail, audio non-ocr
        fs::write(case_dir.join("3.我方证据/01_text.png"), b"\x89PNG\r\n\x1a\nTEXT1").unwrap();
        fs::write(case_dir.join("3.我方证据/02_blank.png"), b"\x89PNG\r\n\x1a\nBLANK2").unwrap();
        fs::write(case_dir.join("3.我方证据/03_err.jpg"), b"corrupt-bytes-3").unwrap();
        fs::write(case_dir.join("3.我方证据/04_writefail.png"), b"\x89PNG\r\n\x1a\nWFAIL4").unwrap();
        fs::write(case_dir.join("3.我方证据/05_audio.mp3"), b"ID3-fake-audio").unwrap();

        // Deterministic mock OCR worker script (JSONL protocol identical to local_ocr.py --worker)
        let mock_script = tmp.join("mock_ocr_worker.py");
        fs::write(
            &mock_script,
            r#"import json, os, sys
sys.stdout.write(json.dumps({"type": "ready"}) + "\n")
sys.stdout.flush()
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    if req.get("cmd") == "quit":
        break
    fp = req.get("file", "")
    name = os.path.basename(fp)
    if "01_text" in name or "04_writefail" in name or "06_cancel" in name:
        out = {"type": "result", "status": "ok", "text": f"识别正文 {name} 金额 12345 元", "lineCount": 1, "softRestart": False}
    elif "02_blank" in name:
        out = {"type": "result", "status": "empty", "text": "", "lineCount": 0, "softRestart": False}
    elif "03_err" in name:
        out = {"type": "result", "status": "error", "error": "image ocr failed: UnidentifiedImageError", "lineCount": 0, "softRestart": False}
    else:
        out = {"type": "result", "status": "empty", "text": "", "lineCount": 0, "softRestart": False}
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()
"#,
        )
        .unwrap();

        let py = PathBuf::from("/usr/bin/python3");
        let cid = format!("ocr-unified-{}", Uuid::new_v4());
        let s0 = m2::sync_case_markdown_index_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            None,
        )
        .unwrap();
        assert_eq!(s0.indexed_count, 0);
        assert_eq!(s0.pending_ocr_count, 4);
        assert_eq!(s0.non_ocr_count, 1);

        // Verify overview markdown matches exact pending count (4, NOT 5 including mp3!)
        let overview0 = fs::read_to_string(PathBuf::from(&s0.md_dir).join("_案件全貌索引.md")).unwrap();
        assert!(overview0.contains("待本机 OCR 4 份"), "overview should not count non_ocr_media as pending OCR: {overview0}");
        assert!(overview0.contains("非文本附件 1 份"));

        // Force mirror write-back failure for 04_writefail.png by placing a directory at its target md_path
        let fail_md_path = PathBuf::from(&s0.md_dir)
            .join(m2::canonical_md_filename("3.我方证据/04_writefail.png"));
        fs::create_dir_all(&fail_md_path).unwrap();

        // 1. Run OCR queue in Pending mode
        let s1 = m2::run_local_ocr_queue_with_env(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            m2::OcrQueueMode::Pending,
            &py,
            &mock_script,
            None,
            |_, _| {},
        )
        .unwrap();

        assert_eq!(s1.indexed_count, 1, "Only 01_text.png genuinely wrote back");
        assert_eq!(s1.pending_ocr_count, 0, "No silent pending loop");
        assert_eq!(s1.empty_ocr_count, 1, "02_blank.png classified as ocr_empty");
        assert_eq!(s1.failed_ocr_count, 2, "03_err.jpg + 04_writefail.png classified as ocr_failed");
        assert_eq!(s1.non_ocr_count, 1);
        assert_eq!(s1.ocr_issues.len(), 3);

        let r1 = s1.last_ocr_run.as_ref().expect("last_ocr_run present");
        assert_eq!(r1.outcome, "partial");
        assert_eq!(r1.targeted_count, 4);
        assert_eq!(r1.succeeded_count, 1);
        assert_eq!(r1.empty_count, 1);
        assert_eq!(r1.failed_count, 2);
        assert_eq!(r1.cancelled_count, 0);
        assert!(!r1.cancelled);

        let single = m2::run_local_ocr_queue_with_env_filtered(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            m2::OcrQueueMode::RetryAttention,
            Some(vec!["3.我方证据/01_text.png".into()]),
            &py,
            &mock_script,
            None,
            |_, _| panic!("An indexed file must not be retried"),
        ).unwrap();
        assert_eq!(single.last_ocr_run.unwrap().targeted_count, 0);

        // 2. Resync preserves all classified statuses & overview matches panel counts
        let s_resync = m2::sync_case_markdown_index_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            None,
        )
        .unwrap();
        assert_eq!(s_resync.indexed_count, 1);
        assert_eq!(s_resync.pending_ocr_count, 0);
        assert_eq!(s_resync.empty_ocr_count, 1);
        assert_eq!(s_resync.failed_ocr_count, 2);
        assert_eq!(s_resync.non_ocr_count, 1);
        let overview1 = fs::read_to_string(PathBuf::from(&s_resync.md_dir).join("_案件全貌索引.md")).unwrap();
        assert!(overview1.contains("已索引 1 份，待本机 OCR 0 份，未识别到文字待核 1 份，OCR 失败待核 2 份，非文本附件 1 份"));

        // 3. Running Pending again is a clean noop (no false completion!)
        let s_noop = m2::run_local_ocr_queue_with_env(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            m2::OcrQueueMode::Pending,
            &py,
            &mock_script,
            None,
            |_, _| {},
        )
        .unwrap();
        let r_noop = s_noop.last_ocr_run.as_ref().unwrap();
        assert_eq!(r_noop.outcome, "noop");
        assert_eq!(r_noop.targeted_count, 0);
        assert_eq!(r_noop.succeeded_count, 0);

        // 4. Fix 04_writefail.png mirror path and run targeted RetryFailed
        fs::remove_dir(&fail_md_path).unwrap();
        let s_retry_fail = m2::run_local_ocr_queue_with_env(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            m2::OcrQueueMode::RetryFailed,
            &py,
            &mock_script,
            None,
            |_, _| {},
        )
        .unwrap();
        assert_eq!(s_retry_fail.indexed_count, 2);
        assert_eq!(s_retry_fail.failed_ocr_count, 1);
        assert_eq!(s_retry_fail.empty_ocr_count, 1);
        let r_rf = s_retry_fail.last_ocr_run.as_ref().unwrap();
        assert_eq!(r_rf.targeted_count, 2);
        assert_eq!(r_rf.succeeded_count, 1);
        assert_eq!(r_rf.failed_count, 1);

        // 5. Cancellation mid-batch: add 2 new PNGs, cancel before 2nd item
        fs::write(case_dir.join("3.我方证据/06_cancel_a.png"), b"\x89PNG\r\n\x1a\nCANA").unwrap();
        fs::write(case_dir.join("3.我方证据/06_cancel_b.png"), b"\x89PNG\r\n\x1a\nCANB").unwrap();
        let _ = m2::sync_case_markdown_index_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            None,
        )
        .unwrap();
        let s_cancel = m2::run_local_ocr_queue_with_env(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            m2::OcrQueueMode::Pending,
            &py,
            &mock_script,
            None,
            |idx, _| {
                if idx == 1 {
                    let _ = m2::cancel_local_ocr_queue();
                }
            },
        )
        .unwrap();
        let r_can = s_cancel.last_ocr_run.as_ref().unwrap();
        assert!(r_can.cancelled);
        assert_eq!(r_can.outcome, "cancelled");
        assert_eq!(r_can.succeeded_count, 1);
        assert_eq!(r_can.cancelled_count, 1);
        assert_eq!(s_cancel.indexed_count, 3);
        assert_eq!(s_cancel.pending_ocr_count, 1, "Cancelled item remains pending_local_ocr");

        // 6. Worker startup fatal error leaves remaining pending file untouched and reports actionable failure
        let fatal_script = tmp.join("fatal_worker.py");
        fs::write(
            &fatal_script,
            "import json, sys\nsys.stdout.write(json.dumps({'type':'fatal','error':'mock model load failed'}) + '\\n')\nsys.stdout.flush()\nsys.exit(1)\n",
        )
        .unwrap();
        let s_fatal = m2::run_local_ocr_queue_with_env(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            m2::OcrQueueMode::Pending,
            &py,
            &fatal_script,
            None,
            |_, _| {},
        )
        .unwrap();
        let r_fat = s_fatal.last_ocr_run.as_ref().unwrap();
        assert_eq!(r_fat.outcome, "failed");
        assert_eq!(r_fat.succeeded_count, 0);
        assert!(r_fat.reason.as_deref().unwrap_or("").contains("mock model load failed"));
        assert_eq!(s_fatal.pending_ocr_count, 1, "Untouched pending item not falsely marked corrupted on startup error");

        // 7. Index merge write-back failure returns Err (never silently Ok)
        let bad_idx = tmp.join("nonexistent_dir/index.json");
        let merge_res = m2::merge_ocr_doc_into_latest_index(
            &cid,
            &case_dir,
            &bad_idx,
            m2::IndexedDocRecord {
                file_identity: String::new(),
                rel_path: "3.我方证据/06_cancel_b.png".into(),
                file_name: "06_cancel_b.png".into(),
                md_path: String::new(),
                status: "indexed".into(),
                mtime: 1,
                size: 10,
                content_hash: "abc".into(),
                ocr_error: None,
                paragraphs: vec!["x".into()],
            },
        );
        assert!(merge_res.is_err(), "Index merge failure must return Err");

        // Cleanup
        let base_app = app_support_dir().unwrap();
        let slug = canonical_case_storage_key(&cid);
        let _ = fs::remove_dir_all(base_app.join("index").join(&slug));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn knowledge_links_order_is_deterministic_and_ocr_ignore_persists_across_resync() {
        let tmp = std::env::temp_dir().join(format!("folion_links_ignore_{}", Uuid::new_v4()));
        let case_dir = tmp.join("QA-Links-Ignore");
        fs::create_dir_all(case_dir.join("3.我方证据")).unwrap();

        fs::write(
            case_dir.join("3.我方证据/a_合同.txt"),
            "本合同约定违约金、管辖法院、利息、开庭、律师费、签收与保全条款。",
        )
        .unwrap();
        fs::write(
            case_dir.join("3.我方证据/b_起诉状.txt"),
            "原告诉请违约金、管辖、利息、开庭、律师费、签收与保全。",
        )
        .unwrap();
        fs::write(case_dir.join("3.我方证据/c_纯照片.png"), b"\x89PNG\r\n\x1a\nPUREPHOTO").unwrap();

        let cid = format!("links-ignore-{}", Uuid::new_v4());
        let sum1 = m2::sync_case_markdown_index_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            None,
        )
        .expect("sync 1");
        let order1: Vec<String> = sum1.links.iter().map(|l| l.title.clone()).collect();
        assert!(order1.len() >= 7);

        for _ in 0..5 {
            let sum_n = m2::sync_case_markdown_index_inner(
                cid.clone(),
                case_dir.to_string_lossy().to_string(),
                None,
            )
            .expect("repeat sync");
            let order_n: Vec<String> = sum_n.links.iter().map(|l| l.title.clone()).collect();
            assert_eq!(order_n, order1, "Cross-document knowledge links order MUST stay stable");
        }

        let ignored_sum = m2::set_ocr_issue_ignored_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            "3.我方证据/c_纯照片.png".into(),
            true,
            Some("纯图/照片，无需文字识别".into()),
        )
        .expect("ignore ocr issue");
        assert_eq!(ignored_sum.pending_ocr_count, 0);
        assert_eq!(ignored_sum.empty_ocr_count, 0);
        assert_eq!(ignored_sum.ignored_ocr_count, 1);
        assert_eq!(ignored_sum.ignored_ocr_items.len(), 1);

        let after_resync = m2::sync_case_markdown_index_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            None,
        )
        .expect("resync after ignore");
        assert_eq!(after_resync.ignored_ocr_count, 1, "Ignored status MUST persist across resync");
        assert_eq!(after_resync.empty_ocr_count, 0);
        assert_eq!(after_resync.pending_ocr_count, 0);

        let restored = m2::set_ocr_issue_ignored_inner(
            cid.clone(),
            case_dir.to_string_lossy().to_string(),
            "3.我方证据/c_纯照片.png".into(),
            false,
            None,
        )
        .expect("restore ocr issue");
        assert_eq!(restored.ignored_ocr_count, 0);
        assert_eq!(restored.empty_ocr_count, 1);
        assert_eq!(restored.ocr_issues.len(), 1);

        let review = |path: &str, ignore| m2::set_ocr_issue_ignored_inner(
            cid.clone(), case_dir.to_string_lossy().to_string(), path.into(), ignore, None,
        );
        assert!(review("3.我方证据/a_合同.txt", true).is_err());
        let photo = "3.我方证据/c_纯照片.png";
        assert!(review(photo, false).is_err());
        fs::write(case_dir.join(photo), b"REPLACED").unwrap();
        assert!(review(photo, true).is_err());
        let after = m2::get_case_knowledge_summary(cid.clone()).unwrap().unwrap();
        assert_eq!(after.indexed_count, 2);
        assert_eq!(after.empty_ocr_count, 1);
        assert_eq!(after.ignored_ocr_count, 0);

        let base_app = app_support_dir().unwrap();
        let slug = canonical_case_storage_key(&cid);
        let _ = fs::remove_dir_all(base_app.join("index").join(&slug));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn authorize_workspace_item_enforces_boundary_symlink_and_executable_guards() {
        let base_app = app_support_dir().unwrap();
        let ws = base_app.join(format!("auth-ws-{}", Uuid::new_v4()));
        fs::create_dir_all(&ws).unwrap();

        let doc = ws.join("合同.docx");
        fs::write(&doc, b"PK\x03\x04dummy-docx").unwrap();
        assert!(authorize_workspace_item(doc.to_str().unwrap(), true, false, false).is_ok());

        let app_bundle = ws.join("Payload.app");
        fs::create_dir_all(&app_bundle).unwrap();
        assert!(authorize_workspace_item(app_bundle.to_str().unwrap(), true, false, false).is_err());
        assert!(authorize_workspace_item(app_bundle.to_str().unwrap(), false, false, true).is_ok());

        let cmd_script = ws.join("run.command");
        fs::write(&cmd_script, b"echo hi").unwrap();
        assert!(authorize_workspace_item(cmd_script.to_str().unwrap(), true, false, false).is_err());

        let disguised_shebang = ws.join("说明.txt");
        fs::write(&disguised_shebang, b"#!/bin/sh\necho pwn").unwrap();
        assert!(authorize_workspace_item(disguised_shebang.to_str().unwrap(), true, false, false).is_err());

        let disguised_macho = ws.join("附件.pdf");
        fs::write(&disguised_macho, [0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]).unwrap();
        assert!(authorize_workspace_item(disguised_macho.to_str().unwrap(), true, false, false).is_err());

        let link = ws.join("link.docx");
        std::os::unix::fs::symlink(&doc, &link).unwrap();
        assert!(authorize_workspace_item(link.to_str().unwrap(), true, false, false).is_err());
        // Finder reveal is read-only: symlinks inside allowed roots are allowed,
        // but links pointing outside the workspace are still refused.
        assert!(authorize_workspace_item(link.to_str().unwrap(), false, true, true).is_ok());
        assert!(authorize_workspace_item(link.to_str().unwrap(), false, true, false).is_err());

        let outside = std::env::temp_dir().join(format!("outside-folion-{}.txt", Uuid::new_v4()));
        fs::write(&outside, b"outside").unwrap();
        assert!(authorize_workspace_item(outside.to_str().unwrap(), false, true, true).is_err());
        let outside_link = ws.join("outside-link.txt");
        std::os::unix::fs::symlink(&outside, &outside_link).unwrap();
        assert!(authorize_workspace_item(outside_link.to_str().unwrap(), false, true, true).is_err());
        assert!(authorize_workspace_item("-a Calculator", true, false, false).is_err());
        let _ = fs::remove_file(&outside_link);

        let _ = fs::remove_file(&outside);
        let _ = fs::remove_dir_all(&ws);
    }
}
