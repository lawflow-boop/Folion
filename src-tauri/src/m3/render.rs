use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::{app_support_dir, expand_tilde};
use super::safe_slug;

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub(crate) fn encode_base64(input: &[u8]) -> String {
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_TABLE[((n >> 18) & 63) as usize] as char);
        out.push(B64_TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryPreviewData {
    pub path: String,
    pub mime: String,
    pub data_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_digest: Option<String>,
}

fn find_soffice_binary() -> Option<PathBuf> {
    let mut candidates = vec![
        PathBuf::from("/opt/homebrew/bin/soffice"),
        PathBuf::from("/usr/local/bin/soffice"),
        PathBuf::from("/Applications/LibreOffice.app/Contents/MacOS/soffice"),
    ];
    if let Ok(app_dir) = app_support_dir() {
        // Support optional on-demand bundled/downloaded engine inside Application Support
        candidates.insert(
            0,
            app_dir.join("engines/LibreOffice.app/Contents/MacOS/soffice"),
        );
    }
    candidates.into_iter().find(|p| p.exists())
}

fn has_microsoft_word() -> bool {
    Path::new("/Applications/Microsoft Word.app").exists()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeEngineStatus {
    pub active_engine: String, // "libreoffice" | "ms_word" | "quicklook_fallback"
    pub label: String,
    pub detail: String,
}

#[tauri::command]
pub fn get_office_render_engine_status() -> OfficeEngineStatus {
    if let Some(p) = find_soffice_binary() {
        OfficeEngineStatus {
            active_engine: "libreoffice".into(),
            label: "LibreOffice 本机无头 1:1 引擎".into(),
            detail: format!("已就绪（{}），支持 Word / Excel / PPT 离线高保真还原", p.display()),
        }
    } else if has_microsoft_word() {
        OfficeEngineStatus {
            active_engine: "ms_word".into(),
            label: "Microsoft Word 本机 1:1 引擎".into(),
            detail: "已检测到本机 Microsoft Word，Word 文书将自动 1:1 原貌渲染".into(),
        }
    } else {
        OfficeEngineStatus {
            active_engine: "quicklook_fallback".into(),
            label: "内置轻量渲染 + macOS QuickLook".into(),
            detail: "未检测到 LibreOffice 或 Microsoft Word；安装任一软件即可自动升级为 1:1 高保真排版".into(),
        }
    }
}

struct MsWordStage {
    job_dir: PathBuf,
    input_path: PathBuf,
    output_pdf: PathBuf,
}

impl MsWordStage {
    fn create(cache_dir: &Path, src: &Path) -> Result<Self, String> {
        let ext = src
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("docx");
        let job_dir = cache_dir.join(format!("msword_job_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&job_dir).map_err(|e| format!("创建临时转换目录失败: {e}"))?;
        let input_path = job_dir.join(format!("preview_input.{ext}"));
        let output_pdf = job_dir.join("preview_output.pdf");
        if let Err(e) = fs::copy(src, &input_path) {
            let _ = fs::remove_dir_all(&job_dir);
            return Err(format!("复制临时预览副本失败: {e}"));
        }
        Ok(Self {
            job_dir,
            input_path,
            output_pdf,
        })
    }
}

impl Drop for MsWordStage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.job_dir);
    }
}

/// Tier 2: Convert Word (.docx/.doc/.rtf) to cached PDF via local Microsoft Word when LibreOffice is absent.
/// Always passes a private staged copy rather than the user's live original so `close doc saving no`
/// can never attach to or discard unsaved edits in an open Microsoft Word document.
fn convert_word_via_ms_word(staged_src: &Path, dest_pdf: &Path) -> Result<PathBuf, String> {
    if !has_microsoft_word() {
        return Err("未检测到本机 Microsoft Word".into());
    }
    let script = r#"on run argv
    set srcPath to item 1 of argv
    set destPath to item 2 of argv
    tell application "Microsoft Word"
        set doc to open file name srcPath read only true
        save as doc file name destPath file format format PDF
        close doc saving no
    end tell
end run"#;
    let out = Command::new("osascript")
        .args(["-e", script])
        .arg(staged_src)
        .arg(dest_pdf)
        .output()
        .map_err(|e| format!("调用 Microsoft Word 失败: {e}"))?;
    if out.status.success() && dest_pdf.exists() {
        Ok(dest_pdf.to_path_buf())
    } else {
        Err(format!(
            "Microsoft Word 导出失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn build_fontconfig_xml(existing_dirs: &[String]) -> String {
    let dirs_xml: String = existing_dirs
        .iter()
        .map(|d| format!("  <dir>{}</dir>", xml_escape(d)))
        .collect::<Vec<_>>()
        .join("\n");

    format!(
        r#"<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
{dirs_xml}
  <cachedir>/tmp/clearfolio-fc-cache-v3</cachedir>

  <!-- Standard Chinese legal document font aliases (works on any Mac with Word or Apple native fonts) -->
  <alias><family>仿宋_GB2312</family><prefer><family>FangSong</family><family>STFangsong</family><family>Songti SC</family></prefer></alias>
  <alias><family>FangSong_GB2312</family><prefer><family>FangSong</family><family>STFangsong</family><family>Songti SC</family></prefer></alias>
  <alias><family>仿宋</family><prefer><family>FangSong</family><family>STFangsong</family><family>Songti SC</family></prefer></alias>
  <alias><family>华文仿宋</family><prefer><family>STFangsong</family><family>FangSong</family></prefer></alias>
  <alias><family>楷体_GB2312</family><prefer><family>KaiTi</family><family>STKaiti</family><family>Kaiti SC</family></prefer></alias>
  <alias><family>KaiTi_GB2312</family><prefer><family>KaiTi</family><family>STKaiti</family><family>Kaiti SC</family></prefer></alias>
  <alias><family>楷体</family><prefer><family>KaiTi</family><family>STKaiti</family><family>Kaiti SC</family></prefer></alias>
  <alias><family>华文楷体</family><prefer><family>STKaiti</family><family>KaiTi</family></prefer></alias>
  <alias><family>黑体</family><prefer><family>SimHei</family><family>STHeiti</family><family>PingFang SC</family></prefer></alias>
  <alias><family>宋体</family><prefer><family>SimSun</family><family>Songti SC</family></prefer></alias>
  <alias><family>方正小标宋简体</family><prefer><family>FZXiaoBiaoSong-B05S</family><family>Songti SC</family><family>SimSun</family></prefer></alias>
  <alias><family>方正小标宋_GBK</family><prefer><family>FZXiaoBiaoSong-B05S</family><family>Songti SC</family><family>SimSun</family></prefer></alias>
  <alias><family>微软雅黑</family><prefer><family>Microsoft YaHei</family><family>PingFang SC</family></prefer></alias>
  <alias><family>等线</family><prefer><family>DengXian</family><family>PingFang SC</family></prefer></alias>
</fontconfig>
"#,
        dirs_xml = dirs_xml
    )
}

/// Writes a custom fontconfig file dynamically discovering ALL macOS system fonts
/// (including any MobileAsset_Font* version on any Mac), user fonts, Microsoft Word / WPS fonts,
/// and mapping standard Chinese legal font aliases to installed Word or Apple native CJK fonts.
fn ensure_libreoffice_fontconfig() -> Option<PathBuf> {
    let dir = app_support_dir().ok()?.join("render-cache");
    let _ = fs::create_dir_all(&dir);
    let conf_path = dir.join("fonts.conf");
    let home = std::env::var("HOME").unwrap_or_default();

    let mut font_dirs = vec![
        "/System/Library/Fonts".to_string(),
        "/System/Library/Fonts/Supplemental".to_string(),
        "/Library/Fonts".to_string(),
        format!("{}/Library/Fonts", home),
        "/Applications/Microsoft Word.app/Contents/Resources/DFonts".to_string(),
        "/Applications/Microsoft Word.app/Contents/Resources/Fonts".to_string(),
        "/Applications/wpsoffice.app/Contents/Resources/office6/mui/zh_CN/resource/fonts".to_string(),
    ];

    // Dynamically discover macOS MobileAsset_Font* directories across all macOS versions
    if let Ok(entries) = fs::read_dir("/System/Library/AssetsV2") {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("com_apple_MobileAsset_Font") {
                font_dirs.push(e.path().to_string_lossy().to_string());
            }
        }
    }

    let existing_dirs: Vec<String> = font_dirs
        .into_iter()
        .filter(|d| Path::new(d).exists())
        .collect();
    let xml = build_fontconfig_xml(&existing_dirs);
    let _ = fs::write(&conf_path, xml);
    Some(conf_path)
}

// Reject empty, interrupted and non-PDF cache entries without loading the
// entire document a second time. The viewer still validates the PDF structure.
fn valid_cached_pdf(path: &Path) -> bool {
    if path.is_symlink() { return false; }
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = fs::File::open(path) else { return false };
    let mut header = [0; 5];
    if file.read_exact(&mut header).is_err() || &header != b"%PDF-" { return false; }
    let Ok(size) = file.seek(SeekFrom::End(0)) else { return false };
    if file.seek(SeekFrom::Start(size.saturating_sub(1024))).is_err() { return false; }
    let mut tail = Vec::new();
    file.take(1024).read_to_end(&mut tail).is_ok() && tail.windows(5).any(|part| part == b"%%EOF")
}

/// Converts Word/Office documents (.docx/.doc/.rtf/.xlsx/.xls/.pptx) to a cached local PDF
/// using 4-tier adaptive chain: LibreOffice (with full macOS + Word fonts) -> Microsoft Word -> fallback.
fn convert_office_to_cached_pdf(src: &Path, meta: &fs::Metadata) -> Result<PathBuf, String> {
    // Canonicalize before deriving the cache key, including macOS /var aliases.
    let canonical = src.canonicalize().map_err(|e| format!("无法定位 Office 原件：{e}"))?;
    let src = canonical.as_path();
    let cache_dir = app_support_dir()?.join("render-cache");
    fs::create_dir_all(&cache_dir).map_err(|e| format!("创建渲染缓存目录失败: {e}"))?;

    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hash: u64 = 14695981039346656037;
    for b in src.to_string_lossy().as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    // Sync clients can preserve both file size and modification time.
    // Bind a render to the actual input and check it again before publication.
    let digest = crate::toolkit::sha256_file(src)?;
    let key = format!("v4_{hash:016x}_{mtime}_{}_{digest}", meta.len());
    let cached_pdf = cache_dir.join(format!("{key}.pdf"));
    if valid_cached_pdf(&cached_pdf) {
        return Ok(cached_pdf);
    }
    let publish = |generated: &Path| -> Result<PathBuf, String> {
        if !valid_cached_pdf(generated) {
            return Err("生成的预览不完整".into());
        }
        if crate::toolkit::sha256_file(src)? != digest {
            return Err("转换期间原件已更新，请重新打开".into());
        }
        fs::rename(generated, &cached_pdf).map_err(|e| format!("保存预览失败：{e}"))?;
        Ok(cached_pdf.clone())
    };

    // Tier 1: Local LibreOffice headless with full macOS + Word CJK fontconfig
    if let Some(soffice) = find_soffice_binary() {
        let job_dir = cache_dir.join(format!("job_{}", uuid::Uuid::new_v4()));
        let profile_dir = job_dir.join("profile");
        fs::create_dir_all(&job_dir).map_err(|e| e.to_string())?;
        let _ = fs::create_dir_all(&profile_dir);

        let mut cmd = Command::new(soffice);
        cmd.arg(format!("-env:UserInstallation={}", tauri::Url::from_directory_path(&profile_dir).map_err(|_| "预览目录无效")?))
            .args(["--headless", "--norestore", "--convert-to", "pdf", "--outdir"])
            .arg(&job_dir)
            .arg(src);
        if let Some(fc) = ensure_libreoffice_fontconfig() {
            cmd.env("FONTCONFIG_FILE", fc);
        }
        let out = cmd.output();

        if let Ok(o) = out {
            if o.status.success() {
                if let Some(produced) = fs::read_dir(&job_dir).ok().and_then(|mut it| {
                    it.find_map(|e| {
                        let p = e.ok()?.path();
                        if p.extension().and_then(|s| s.to_str()) == Some("pdf") {
                            Some(p)
                        } else {
                            None
                        }
                    })
                }) {
                    let result = publish(&produced);
                    let _ = fs::remove_dir_all(&job_dir);
                    return result;
                }
            }
        }
        let _ = fs::remove_dir_all(&job_dir);
    }

    // Tier 2: Local Microsoft Word (for .docx / .doc / .rtf on Macs without LibreOffice)
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if matches!(ext.as_str(), "docx" | "doc" | "rtf") && has_microsoft_word() {
        if let Ok(stage) = MsWordStage::create(&cache_dir, src) {
            if let Ok(pdf) = convert_word_via_ms_word(&stage.input_path, &stage.output_pdf) {
                return publish(&pdf);
            }
        }
    }

    Err("未找到可用的本机 1:1 Office 转换引擎，将使用内置预览".into())
}

#[tauri::command]
pub async fn read_file_binary_data_url(file_path: String) -> Result<BinaryPreviewData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = crate::preview_path(&file_path)?;
        let mut view = read_file_binary_data_url_inner(target.to_string_lossy().into_owned())?;
        // Keep the tree's identity while reading only the authorized canonical file.
        view.path = file_path;
        Ok(view)
    })
        .await
        .map_err(|e| format!("文档渲染任务异常: {e}"))?
}

fn office_extension(ext: &str) -> bool {
    matches!(ext, "docx" | "doc" | "rtf" | "xlsx" | "xls" | "pptx" | "ppt")
}

// Resolve the render from the authorized original. Never accept a cache
// path from a window or reinterpret Office bytes as a PDF.
pub(crate) fn annotation_pdf(src: &Path, meta: &fs::Metadata) -> Result<PathBuf, String> {
    let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext == "pdf" { return Ok(src.to_owned()); }
    if !office_extension(&ext) { return Err("当前文件没有可导出的 PDF 预览".into()); }
    convert_office_to_cached_pdf(src, meta)
        .map_err(|_| "无法取得原件的 PDF 预览，请重新打开文件并确认排版后再导出".into())
}

pub(crate) fn read_file_binary_data_url_inner(file_path: String) -> Result<BinaryPreviewData, String> {
    let p = expand_tilde(&file_path);
    let meta = fs::metadata(&p).map_err(|e| format!("无法读取文件: {e}"))?;
    if meta.len() > 25 * 1024 * 1024 {
        return Err("文件超过 25 MB 预览上限，请使用 Finder 打开".into());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    // For Word / Office formats: prefer local LibreOffice headless -> 1:1 faithful PDF (cached!)
    if office_extension(&ext) {
        if let Ok(pdf_path) = convert_office_to_cached_pdf(&p, &meta) {
            let bytes = fs::read(&pdf_path).map_err(|e| format!("读取缓存 PDF 失败: {e}"))?;
            let b64 = encode_base64(&bytes);
            return Ok(BinaryPreviewData {
                path: p.to_string_lossy().to_string(),
                mime: "application/pdf".into(),
                preview_digest: Some(crate::sha256_hex(&bytes)),
                data_url: format!("data:application/pdf;base64,{}", b64),
            });
        }
    }

    let mime = match ext.as_str() {
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => return Err(format!("不支持内嵌二进制预览的格式: .{}", ext)),
    };
    let bytes = fs::read(&p).map_err(|e| format!("读取原件失败: {e}"))?;
    let b64 = encode_base64(&bytes);
    Ok(BinaryPreviewData {
        path: p.to_string_lossy().to_string(),
        mime: mime.into(),
        preview_digest: None,
        data_url: format!("data:{};base64,{}", mime, b64),
    })
}

#[tauri::command]
pub fn clear_render_cache() -> Result<usize, String> {
    let cache_dir = app_support_dir()?.join("render-cache");
    if !cache_dir.exists() {
        return Ok(0);
    }
    let mut removed = 0usize;
    if let Ok(entries) = fs::read_dir(&cache_dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) == Some("pdf") {
                if fs::remove_file(&p).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    Ok(removed)
}

#[tauri::command]
pub fn save_case_annotations(case_id: String, annotations_json: String, previous_json: Option<String>) -> Result<bool, String> {
    static ANNOTATIONS: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = ANNOTATIONS.lock().map_err(|_| "批注存储暂不可用")?;
    if load_case_annotations(case_id.clone())? != previous_json {
        return Ok(false);
    }
    let dir = app_support_dir()?.join("annotations");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(format!("{}.json", safe_slug(&case_id)));
    crate::m2::atomic_write_text(&file, &annotations_json).map_err(|e| format!("保存标注失败: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub fn load_case_annotations(case_id: String) -> Result<Option<String>, String> {
    let file = app_support_dir()?
        .join("annotations")
        .join(format!("{}.json", safe_slug(&case_id)));
    if !file.exists() {
        return Ok(None);
    }
    fs::read_to_string(file)
        .map(Some)
        .map_err(|e| format!("读取标注失败: {e}"))
}

#[test]
fn stale_annotation_save_leaves_latest_snapshot_intact() {
    let case = uuid::Uuid::new_v4().to_string();
    let first = r#"[{"id":"first"}]"#.to_string();
    let merged = r#"[{"id":"second"},{"id":"first"}]"#.to_string();
    assert!(save_case_annotations(case.clone(), first.clone(), None).unwrap());
    assert!(!save_case_annotations(case.clone(), "[]".into(), None).unwrap());
    assert_eq!(load_case_annotations(case.clone()).unwrap(), Some(first.clone()));
    assert!(save_case_annotations(case.clone(), merged.clone(), Some(first)).unwrap());
    assert_eq!(load_case_annotations(case).unwrap(), Some(merged));
}

#[cfg(test)]
mod revision_cache_tests {
    use super::*;

    #[test]
    fn r18_same_size_same_time_office_replacement_gets_a_new_preview() {
        let root = app_support_dir().unwrap().join("r18-render");
        fs::create_dir_all(&root).unwrap();
        let source = root.join("模拟.rtf");
        let time = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        let render = |value: &str| {
            fs::write(&source, format!(r"{{\rtf1\ansi {value}}}")).unwrap();
            fs::File::options().write(true).open(&source).unwrap().set_modified(time).unwrap();
            convert_office_to_cached_pdf(&source, &source.metadata().unwrap()).unwrap()
        };
        let before = render("ExampleAAA");
        let after = render("ExampleBBB");
        assert_ne!(before, after);
        let read = |pdf: &Path| {
            let out = Command::new("pdftotext").env("PATH",crate::enriched_macos_path())
                .arg(pdf).arg("-").output().unwrap();
            assert!(out.status.success());
            String::from_utf8(out.stdout).unwrap()
        };
        assert!(read(&before).contains("ExampleAAA"));
        assert!(read(&after).contains("ExampleBBB"));
        assert_eq!(after, render("ExampleBBB"));
        fs::write(&after, b"%PDF-1.7 interrupted").unwrap();
        assert!(read(&render("ExampleBBB")).contains("ExampleBBB"));
    }

    #[test]
    fn msword_stage_isolates_original_and_cleans_up_on_drop() {
        let root = app_support_dir().unwrap().join(format!("msword-stage-{}", uuid::Uuid::new_v4()));
        let cache = root.join("cache");
        fs::create_dir_all(&cache).unwrap();
        let original = root.join("民事起诉状.doc");
        fs::write(&original, b"LIVE_UNSAVED_USER_DOC").unwrap();

        let job_dir = {
            let stage = MsWordStage::create(&cache, &original).unwrap();
            assert_ne!(stage.input_path, original);
            assert!(stage.input_path.starts_with(&cache));
            assert_eq!(stage.input_path.extension().and_then(|s| s.to_str()), Some("doc"));
            assert_eq!(fs::read(&stage.input_path).unwrap(), b"LIVE_UNSAVED_USER_DOC");
            fs::write(&stage.input_path, b"MUTATED_BY_CONVERTER").unwrap();
            fs::write(&stage.output_pdf, b"%PDF-1.4 partial").unwrap();
            assert_eq!(fs::read(&original).unwrap(), b"LIVE_UNSAVED_USER_DOC");
            stage.job_dir.clone()
        };
        assert!(!job_dir.exists(), "temporary MS Word stage dir must be removed on drop");
        assert_eq!(fs::read(&original).unwrap(), b"LIVE_UNSAVED_USER_DOC");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fontconfig_xml_escapes_special_characters_in_paths() {
        let xml = build_fontconfig_xml(&["/Users/A&B/Library/<Fonts>'\"dir".to_string()]);
        assert!(xml.contains("  <dir>/Users/A&amp;B/Library/&lt;Fonts&gt;&apos;&quot;dir</dir>"));
        assert!(!xml.contains("A&B"));
    }
}
