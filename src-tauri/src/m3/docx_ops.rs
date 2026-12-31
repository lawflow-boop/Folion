use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use uuid::Uuid;

use crate::{app_support_dir, expand_tilde, load_workspace_config_inner, WorkspaceConfig};
use super::ai_runtime::{
    call_llm_via_curl_stream, call_pi_cli_isolated, GeneratedDocFile, PiCite, PiQueryResult, StoredDoc,
};

const EMBEDDED_DOCX_REDLINE_PY: &str = include_str!("../../../scripts/docx_redline.py");
const EMBEDDED_DOCX_EXPORT_PY: &str = include_str!("../../../scripts/docx_export.py");

fn find_python3_bin() -> String {
    for cand in [
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
        "python3",
    ] {
        if Path::new(cand).exists() {
            return cand.to_string();
        }
    }
    "python3".to_string()
}

pub(super) fn query_wants_word_redline(query: &str) -> bool {
    let q = query.to_lowercase();
    [
        "修订",
        "红线",
        "留痕",
        "track changes",
        "redline",
        "修改",
        "改一下",
        "改改",
        "润色",
        "校对",
        "审改",
        "批改",
        "改写",
    ]
    .iter()
    .any(|kw| q.contains(kw))
}

pub(super) fn resolve_redline_target_docx(
    case_path: &str,
    query: &str,
    active_rel_path: Option<&str>,
    all_docs: &[StoredDoc],
) -> Result<Option<(PathBuf, String)>, String> {
    let base = expand_tilde(case_path);
    let query = query.to_lowercase();
    let hints = ["起诉状", "答辩状", "代理词", "上诉状", "申请书", "律师函", "意见书",
                 "证据清单", "质证意见", "和解协议", "合同"];
    let active = active_rel_path.filter(|rel| rel.to_lowercase().ends_with(".docx")
        && base.join(rel).is_file());
    let mut matches = Vec::new();
    for d in all_docs {
        let name = d.file_name.to_lowercase();
        let Some(stem) = name.strip_suffix(".docx") else { continue };
        // Explicit paths and names outrank type hints regardless of length.
        let path = d.rel_path.to_lowercase();
        let (rank, token) = if d.rel_path != d.file_name && !path.is_empty() && query.contains(&path) {
            (4, path.as_str())
        } else if query.contains(&name) {
            (3, name.as_str())
        } else if stem.chars().count() >= 3 && query.contains(stem) {
            (2, stem)
        } else if !name.contains("_ai修订稿") &&
            hints.iter().any(|hint| query.contains(hint) && name.contains(hint)) {
            (1, "")
        } else {
            continue;
        };
        if base.join(&d.rel_path).is_file() {
            if token.is_empty() {
                matches.push((rank, d.rel_path.as_str(), 0, 0));
            } else {
                for (start, _) in query.match_indices(token) {
                    matches.push((rank, d.rel_path.as_str(), start, start + token.len()));
                }
            }
        }
    }
    let rank = matches.iter().map(|m| m.0).max().unwrap_or(0);
    // Only discard a shorter match inside the very same mention. Two
    // separately named documents or equal basenames still need resolution.
    let mut candidates: Vec<_> = matches.iter()
        .filter(|m| m.0 == rank && (rank == 1 || !matches.iter().any(|other|
            other.0 == rank && other.2 <= m.2 && other.3 >= m.3 &&
            (other.2 < m.2 || other.3 > m.3))))
        .map(|m| m.1).collect();
    candidates.sort_unstable();
    candidates.dedup();
    let selected = match candidates.as_slice() {
        [] => active,
        [one] => Some(*one),
        _ => Some(active.filter(|rel| candidates.contains(rel)).ok_or(
            "存在多份匹配的 Word 文档，请打开目标文档或用 @ 明确指定一份")?),
    };
    Ok(selected.map(|rel| (base.join(rel), rel.to_string())))
}

fn parse_redline_edits_block(raw: &str) -> Result<(String, Vec<DocxEditItem>), String> {
    let start = "<<<REDLINE_EDITS>>>";
    let end = "<<<END_REDLINE_EDITS>>>";
    let invalid = || "修订指令不完整或格式有误，未生成修订稿，请重试".to_string();
    if raw.matches(start).count() != 1 || raw.matches(end).count() != 1 {
        return Err(invalid());
    }
    let (intro, rest) = raw.split_once(start).ok_or_else(invalid)?;
    let (body, tail) = rest.split_once(end).ok_or_else(invalid)?;
    let raw_json = body.trim();
    let json = if let Some(fenced) = raw_json.strip_prefix("```") {
        let content = fenced.strip_suffix("```").ok_or_else(invalid)?;
        content.strip_prefix("json").unwrap_or(content).trim()
    } else {
        raw_json
    };
    let edits = serde_json::from_str(json).map_err(|_| invalid())?;
    Ok((format!("{}\n{}", intro.trim(), tail.trim()).trim().to_string(), edits))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run_ai_word_redline(
    channel: Option<&tauri::ipc::Channel<String>>,
    stream_id: Option<&str>,
    case_path: &str,
    target_docx: &Path,
    target_rel: &str,
    query: &str,
    self_case_numbers: &[String],
    case_context: &str,
    cfg: &WorkspaceConfig,
    cites: Vec<PiCite>,
    ocr_incomplete_hint: Option<String>,
    indexed_doc_count: usize,
    total_doc_count: usize,
) -> Result<PiQueryResult, String> {
    let base = expand_tilde(case_path).canonicalize().map_err(|e| e.to_string())?;
    let physical = target_docx.canonicalize().map_err(|e| e.to_string())?;
    let relative = physical.strip_prefix(&base).map_err(|_| "待修订文档不在本案目录内")?;
    if target_docx.is_symlink() || Path::new(target_rel).components().any(|c| !matches!(c, std::path::Component::Normal(_))) ||
        base.join(target_rel).canonicalize().map_err(|e| e.to_string())? != physical {
        return Err("待修订文档路径异常".into());
    }
    let target_docx = physical.as_path();
    let paras = read_docx_for_redline_inner(target_docx.to_string_lossy().to_string())?;
    let mut numbered_lines = Vec::new();
    // ZERO truncation on the target Word document so no paragraph at the end is ever missed!
    for p in &paras {
        let t = p.text.trim();
        if t.is_empty() {
            continue;
        }
        numbered_lines.push(format!("[{}] {}", p.index, t));
    }
    if numbered_lines.is_empty() {
        return Err("目标 Word 文档中没有可修订的文本段落".into());
    }

    let target_name = target_docx
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    let sys_prompt = "你是资深争议解决律师文书修订助手。你正在执行真实的 Word 修订模式（Track Changes / OOXML w:del + w:ins）。请严格遵守以下输出结构：\n1. 先用简洁清晰的纯中文段落（不要使用任何 Markdown 符号如 **、##）逐条说明你的核心修订意见与理由；\n2. 然后在回复末尾单独输出一段机器可读的修订 JSON，必须用 <<<REDLINE_EDITS>>> 和 <<<END_REDLINE_EDITS>>> 包裹，格式为 JSON 数组：[{\"index\": 段落编号数字, \"newText\": \"修改后的该段落完整文字\"}]。\n3. 严格要求：仅输出需要修改的段落；未修改的段落不要放入 JSON；保持段内最小差异修改，不擅自改变原编号或捏造案卷中不存在的事实。";

    let user_prompt = format!(
        "【待修订的 Word 文档：《{}》（{}）】\n以下是该文档带真实段落编号的原文：\n{}\n\n【本案其他关联材料参考（供核对事实与金额）】\n{}\n\n【律师的修订要求】\n{}",
        target_name,
        target_rel,
        numbered_lines.join("\n"),
        case_context.chars().take(60_000).collect::<String>(),
        query
    );

    let is_local_url =
        super::ai_runtime::is_local_endpoint(&cfg.ai_base_url);
    let has_api_creds = !cfg.ai_api_key.trim().is_empty() || is_local_url;

    let engine = if cfg.ai_engine == "pi_cli" {
        "pi_cli".to_string()
    } else {
        format!("api:{}", cfg.ai_model)
    };
    let raw_reply = if has_api_creds && cfg.ai_engine == "api" {
        call_llm_via_curl_stream(
            channel, true, stream_id,
            &cfg.ai_provider,
            &cfg.ai_base_url,
            &cfg.ai_api_key,
            &cfg.ai_model,
            sys_prompt,
            &user_prompt,
            None,
        )?
    } else if cfg.ai_engine == "pi_cli" {
        call_pi_cli_isolated(Some(&base), cfg, sys_prompt, &user_prompt)?
    } else {
        return Err("请先配置所选模型接口".into());
    };

    let (summary_prose, edits) = parse_redline_edits_block(&raw_reply)?;
    super::model_output::review(&summary_prose, self_case_numbers)?;
    for edit in &edits {
        super::model_output::review(&edit.new_text, self_case_numbers)?;
    }
    if edits.is_empty() {
        return Ok(PiQueryResult {
            trace: format!(
                "AI 助手 · 已审阅《{}》 · 未生成具体段落改动",
                target_name
            ),
            verified_text: summary_prose,
            cites,
            unverified_hint: ocr_incomplete_hint,
            engine,
            needs_config: false,
            generated_file: None,
        });
    }

    // Never overwrite original .docx! Save a safe redlined copy alongside it
    let stem = target_docx
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("文书");
    let dest_rel = relative.parent().ok_or("文档目录不存在")?;
    let dest_dir = crate::case_subdir(&base, dest_rel)?;
    let run = super::ai_runtime::IsolatedRun::create()?;
    let staged = run.0.join("revision.docx");
    fs::copy(target_docx, &staged).map_err(|e| format!("复制待修订文档失败: {e}"))?;

    // Apply real OOXML <w:del>/<w:ins> Track Changes via embedded docx_redline.py
    let author = if cfg.redline_author.trim().is_empty() {
        "律师".to_string()
    } else {
        cfg.redline_author.trim().to_string()
    };
    let changed_count = apply_docx_redline_edits_with_author(
        &staged,
        &edits,
        &author,
        &paras[0].source_version,
    )?.changed_count;
    if changed_count == 0 {
        return Err("修订内容与原文相同，未生成重复稿件".into());
    }
    if crate::sha256_hex(&fs::read(target_docx).map_err(|e| e.to_string())?) != paras[0].source_version {
        return Err("Word 文件已变更，未保存过期的修订稿，请重新读取".into());
    }

    let copy_path = publish_word_version(&staged, &dest_dir, &format!("{stem}_AI修订稿"))?;
    let copy_name = copy_path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let copy_rel = copy_path
        .strip_prefix(&base)
        .map_err(|_| "修订稿不在本案目录内")?
        .to_string_lossy()
        .replace('\\', "/");

    Ok(PiQueryResult {
        trace: format!(
            "AI 助手 · {} · 已以 Word 真修订模式修改《{}》（{} 处留痕 · 已研读 {}/{} 份材料）",
            engine, target_name, changed_count, indexed_doc_count, total_doc_count
        ),
        verified_text: if summary_prose.is_empty() {
            format!(
                "已按你的要求以 Word 真修订模式（留痕）完成《{}》共 {} 处修改，并保留了原文档的全部字体、表格与版式。原稿未被覆盖，请点击下方文件卡片查看或用 Microsoft Word 逐条接受/拒绝修订。",
                target_name, changed_count
            )
        } else {
            summary_prose
        },
        cites,
        unverified_hint: ocr_incomplete_hint,
        engine,
        needs_config: false,
        generated_file: Some(GeneratedDocFile {
            path: expand_tilde(case_path).join(&copy_rel).to_string_lossy().to_string(),
            name: copy_name,
            rel_path: copy_rel,
            format_source: format!("Word 真修订留痕（{} 处修改 · 作者：{}）", changed_count, author),
        }),
    })
}

pub(super) fn query_wants_word_doc(query: &str) -> bool {
    let lower = query.to_lowercase();
    [
        "word",
        "docx",
        "生成文档",
        "导出文档",
        "发一份",
        "起草",
        "写一份",
        "起诉状",
        "答辩状",
        "代理词",
        "律师函",
        "申请书",
        "上诉状",
        "法律意见书",
        "证据清单",
        "和解协议",
        "调解协议",
        "质证意见",
        "发问提纲",
        "庭审提纲",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

pub(super) fn derive_doc_title(answer: &str, fallback_query: &str) -> String {
    if let Some(first_line) = answer
        .lines()
        .map(|l| l.trim().trim_start_matches('#').trim_matches('*').trim())
        .find(|l| !l.is_empty())
    {
        if first_line.chars().count() <= 28
            && !first_line.ends_with('。')
            && !first_line.ends_with('：')
        {
            return first_line.to_string();
        }
    }
    fallback_query.trim().chars().take(24).collect()
}

pub(super) fn find_docx_export_script() -> Result<PathBuf, String> {
    let dir = app_support_dir()?.join("scripts");
    fs::create_dir_all(&dir).map_err(|e| format!("创建脚本目录失败: {e}"))?;
    let script_path = dir.join("docx_export.py");
    crate::m2::atomic_write_text(&script_path, EMBEDDED_DOCX_EXPORT_PY)
        .map_err(|e| format!("释放 Word 生成引擎失败: {e}"))?;
    Ok(script_path)
}

pub(super) fn resolve_reference_docx(
    case_path: &str,
    query: &str,
    active_rel_path: Option<&str>,
    all_docs: &[StoredDoc],
    cfg: &WorkspaceConfig,
) -> Option<(PathBuf, String)> {
    let base = expand_tilde(case_path);
    let q_lower = query.to_lowercase();

    // Priority 1: Explicitly mentioned .docx file in the prompt
    let mut best_match: Option<(usize, PathBuf, String)> = None;
    for d in all_docs {
        if !d.file_name.to_lowercase().ends_with(".docx") {
            continue;
        }
        let stem = Path::new(&d.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let fname_lower = d.file_name.to_lowercase();
        let matched = (!fname_lower.is_empty() && q_lower.contains(&fname_lower))
            || (stem.chars().count() >= 3 && q_lower.contains(&stem));
        if matched {
            let abs = base.join(&d.rel_path);
            if abs.exists() {
                let score = stem.chars().count();
                if best_match.as_ref().map(|b| score > b.0).unwrap_or(true) {
                    best_match = Some((score, abs, format!("参照《{}》格式", d.file_name)));
                }
            }
        }
    }
    if let Some((_, p, lbl)) = best_match {
        return Some((p, lbl));
    }

    // Priority 2: Prompt refers to current/active document ("参考当前文档/按这个格式/参照本文件")
    let refers_current = ["当前文档", "本文件", "这个格式", "这个文档", "按此格式", "参照这份", "参考这份"]
        .iter()
        .any(|kw| query.contains(kw));
    if refers_current {
        if let Some(rel) = active_rel_path {
            if rel.to_lowercase().ends_with(".docx") {
                let abs = base.join(rel);
                if abs.exists() {
                    let fname = abs.file_name().unwrap_or_default().to_string_lossy().to_string();
                    return Some((abs, format!("参照当前《{}》格式", fname)));
                }
            }
        }
    }

    // Priority 3: Configured default Word template (.docx) in Settings
    if !cfg.default_word_template.trim().is_empty() {
        let tpl = expand_tilde(&cfg.default_word_template);
        if tpl.exists() && tpl.to_string_lossy().to_lowercase().ends_with(".docx") {
            let fname = tpl.file_name().unwrap_or_default().to_string_lossy().to_string();
            return Some((tpl, format!("使用默认模板《{}》", fname)));
        }
    }

    None
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedDocImage {
    #[serde(default)]
    pub caption: String,
    pub png_base64: String,
    #[serde(default)]
    pub width_px: Option<u32>,
    #[serde(default)]
    pub height_px: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineDocEvent {
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub party: Option<String>,
    #[serde(default)]
    pub source_file: Option<String>,
    #[serde(default)]
    pub rel_path: Option<String>,
    #[serde(default)]
    pub page: Option<u32>,
    /// Set by the interface after its date check; Python must not re-judge it.
    #[serde(default)]
    pub date_checked: bool,
}

pub(crate) fn export_word_draft_to_case_inner(
    case_path: &str,
    self_case_numbers: &[String],
    title: &str,
    content: &str,
    reference_docx: Option<&Path>,
    format_label: Option<&str>,
) -> Result<GeneratedDocFile, String> {
    super::model_output::review(title, self_case_numbers)?;
    super::model_output::review(content, self_case_numbers)?;
    export_word_draft_to_case_with_options(
        case_path,
        title,
        content,
        reference_docx,
        format_label,
        None,
        None,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn export_word_draft_to_case_with_options(
    case_path: &str,
    title: &str,
    content: &str,
    reference_docx: Option<&Path>,
    format_label: Option<&str>,
    doc_style: Option<&str>,
    embedded_images: Option<&[EmbeddedDocImage]>,
    timeline_events: Option<&[TimelineDocEvent]>,
    target_rel_dir: Option<&str>,
) -> Result<GeneratedDocFile, String> {
    let base = expand_tilde(case_path);
    if !base.exists() {
        return Err("案件目录不存在".into());
    }
    let clean_title: String = title
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .take(64)
        .collect();
    let stem = if clean_title.trim().is_empty() {
        "法律文书_工作稿".to_string()
    } else if clean_title.trim().ends_with("工作稿") {
        clean_title.trim().to_string()
    } else {
        format!("{}_工作稿", clean_title.trim())
    };

    // Resolve destination writable directory: respect user-selected target_rel_dir (blocking path traversal)
    let sub_rel: String = if let Some(raw_dir) = target_rel_dir.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let replaced = raw_dir.replace('\\', "/");
        if Path::new(&replaced).is_absolute() { return Err("请使用案件内相对路径".into()); }
        let normalized = replaced
            .split('/')
            .map(|seg| seg.trim())
            .filter(|seg| !seg.is_empty() && *seg != ".")
            .collect::<Vec<_>>();
        if normalized.is_empty() || normalized.iter().any(|seg| *seg == "..") {
            return Err("目标导出目录路径非法".into());
        }
        let rel = normalized.join("/");
        rel
    } else if base.join("1.我方诉辩文件").exists() {
        "1.我方诉辩文件".to_string()
    } else {
        "AI工作稿".to_string()
    };
    let target_dir = crate::case_subdir(&base, Path::new(&sub_rel))?;

    let script = find_docx_export_script()?;
    let job = super::ai_runtime::IsolatedRun::create()?;
    let tmp_dir = &job.0;
    let payload_path = tmp_dir.join(format!("payload_{}.json", Uuid::new_v4()));
    let ref_str = reference_docx
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let payload = serde_json::json!({
        "title": clean_title.trim(),
        "content": content,
        "referenceDocx": ref_str,
        "docStyle": doc_style.unwrap_or(""),
        "embeddedImages": embedded_images.unwrap_or(&[]),
        "timelineEvents": timeline_events.unwrap_or(&[]),
    });
    fs::write(&payload_path, serde_json::to_string(&payload).map_err(|e| e.to_string())?)
        .map_err(|e| format!("写入文书载荷失败: {e}"))?;

    // Render privately. Two simultaneous exports may finish in either order.
    let staged = payload_path.with_extension("docx");
    let python_bin = find_python3_bin();
    let out = Command::new(&python_bin)
        .arg(&script)
        .arg(&payload_path)
        .arg(&staged)
        .output();
    let _ = fs::remove_file(&payload_path);

    let out = out.map_err(|e| format!("调用 Word 生成引擎（{python_bin}）失败: {e}"))?;
    if !out.status.success() || !staged.is_file() {
        let _ = fs::remove_file(&staged);
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else if !out.status.success() {
            format!("脚本异常退出（{}）", out.status)
        } else {
            "脚本执行完成但未生成目标 .docx 文件".to_string()
        };
        return Err(format!("生成 Word 文件失败: {detail}"));
    }

    let stem = crate::toolkit::visible_output_name(&stem);
    let published = publish_word_version(&staged, &target_dir, &stem);
    let _ = fs::remove_file(&staged);
    let candidate = published?;
    let name = candidate
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let rel_path = format!("{}/{}", sub_rel, name);
    Ok(GeneratedDocFile {
        path: expand_tilde(case_path).join(&rel_path).to_string_lossy().to_string(),
        name,
        rel_path,
        format_source: format_label
            .unwrap_or("内置默认排版")
            .to_string(),
    })
}

// Exclusive creation also protects a draft created in Finder during rendering.
fn publish_word_version(staged: &Path, dir: &Path, stem: &str) -> Result<PathBuf, String> {
    for version in 0u64.. {
        let suffix = if version == 0 { String::new() } else { format!("-{version}") };
        let path = dir.join(format!("{stem}{suffix}.docx"));
        match crate::toolkit::copy_exclusive(staged, &path) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("写入 Word 工作稿失败：{e}")),
        }
    }
    Err("Word 工作稿版本编号已用尽".into())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn export_word_draft_to_case(
    case_path: String,
    title: String,
    content: String,
    reference_docx: Option<String>,
    doc_style: Option<String>,
    embedded_images: Option<Vec<EmbeddedDocImage>>,
    timeline_events: Option<Vec<TimelineDocEvent>>,
    target_rel_dir: Option<String>,
    self_case_numbers: Option<Vec<String>>,
) -> Result<GeneratedDocFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let own = self_case_numbers.unwrap_or_default();
        super::model_output::review(&title, &own)?;
        super::model_output::review(&content, &own)?;
        if let Some(images) = embedded_images.as_deref() {
            for img in images {
                super::model_output::review(&img.caption, &own)?;
            }
        }
        if let Some(events) = timeline_events.as_deref() {
            for ev in events {
                super::model_output::review(&ev.date, &own)?;
                super::model_output::review(&ev.title, &own)?;
                super::model_output::review(&ev.detail, &own)?;
                if let Some(party) = ev.party.as_deref() {
                    super::model_output::review(party, &own)?;
                }
                if let Some(src_file) = ev.source_file.as_deref() {
                    super::model_output::review(src_file, &own)?;
                }
                if let Some(base_name) = ev.rel_path.as_deref().and_then(|r| r.rsplit('/').next()) {
                    super::model_output::review(base_name, &own)?;
                }
            }
        }

        let cfg = load_workspace_config_inner();
        let is_interview = doc_style.as_deref() == Some("client_interview");
        let is_timeline = doc_style.as_deref() == Some("timeline");
        let (ref_path, label) = if is_interview {
            (None, Some("客户询问笔录标准版式（楷体小四）".to_string()))
        } else if is_timeline {
            (None, Some("案件事实时间轴专业版式（高清时间轴图 + 可编辑对照表）".to_string()))
        } else if let Some(r) = reference_docx.filter(|s| !s.trim().is_empty()) {
            let p = expand_tilde(&r);
            let fname = p.file_name().unwrap_or_default().to_string_lossy().to_string();
            (Some(p), Some(format!("参照《{}》格式", fname)))
        } else if !cfg.default_word_template.trim().is_empty() {
            let p = expand_tilde(&cfg.default_word_template);
            if p.exists() {
                let fname = p.file_name().unwrap_or_default().to_string_lossy().to_string();
                (Some(p), Some(format!("使用默认模板《{}》", fname)))
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };
        export_word_draft_to_case_with_options(
            &case_path,
            &title,
            &content,
            ref_path.as_deref(),
            label.as_deref(),
            doc_style.as_deref(),
            embedded_images.as_deref(),
            timeline_events.as_deref(),
            target_rel_dir.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("生成 Word 任务异常: {e}"))?
}

/// Controlled draft output: writes ONLY into `1.我方诉辩文件/` and never overwrites existing files.
#[tauri::command]
pub fn save_draft_to_case(
    case_path: String,
    title: String,
    content: String,
) -> Result<String, String> {
    let base = expand_tilde(&case_path);
    if !base.exists() {
        return Err("案件目录不存在".into());
    }
    let clean_title: String = title
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .take(40)
        .collect();
    let stem = if clean_title.trim().is_empty() {
        "Pi工作稿".to_string()
    } else {
        format!("{}_工作稿", clean_title.trim())
    };
    let stem = crate::toolkit::visible_output_name(&stem);
    let target_dir = crate::case_subdir(&base, Path::new("1.我方诉辩文件"))?;
    use std::io::Write;
    for version in 0u64.. {
        let suffix = if version == 0 { String::new() } else { format!("-{version}") };
        let file_name = format!("{stem}{suffix}.md");
        let candidate = target_dir.join(&file_name);
        match fs::File::create_new(&candidate) {
            Ok(mut file) => {
                file.write_all(content.as_bytes()).map_err(|e| format!("写入工作稿失败: {e}"))?;
                return Ok(base.join("1.我方诉辩文件").join(file_name).to_string_lossy().to_string());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("写入工作稿失败: {e}")),
        }
    }
    Err("工作稿版本编号已用尽".into())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraph {
    pub source_version: String,
    pub index: usize,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxEditItem {
    pub index: usize,
    pub new_text: String,
}

pub(super) fn find_docx_redline_script() -> Result<PathBuf, String> {
    // Always materialize embedded script into Application Support so the .app is 100% standalone on any Mac!
    let dir = app_support_dir()?.join("scripts");
    fs::create_dir_all(&dir).map_err(|e| format!("创建脚本目录失败: {e}"))?;
    let script_path = dir.join("docx_redline.py");
    crate::m2::atomic_write_text(&script_path, EMBEDDED_DOCX_REDLINE_PY)
        .map_err(|e| format!("释放修订引擎脚本失败: {e}"))?;
    Ok(script_path)
}

#[tauri::command]
pub async fn read_docx_for_redline(file_path: String) -> Result<Vec<DocxParagraph>, String> {
    tauri::async_runtime::spawn_blocking(move || read_docx_for_redline_inner(crate::preview_path(&file_path)?.to_string_lossy().into_owned()))
        .await
        .map_err(|e| format!("读取 Word 任务异常: {e}"))?
}

fn read_docx_for_redline_inner(file_path: String) -> Result<Vec<DocxParagraph>, String> {
    let p = expand_tilde(&file_path);
    if !p.exists() {
        return Err("Word 文件不存在".into());
    }
    let script = find_docx_redline_script()?;
    let python_bin = find_python3_bin();
    let out = Command::new(&python_bin)
        .arg(&script)
        .arg("read")
        .arg(&p)
        .output()
        .map_err(|e| format!("读取 Word 段落失败: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "解析 Word 失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    #[derive(Deserialize)]
    struct Resp {
        status: String,
        paragraphs: Option<Vec<DocxParagraph>>,
        error: Option<String>,
    }
    let parsed: Resp = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("解析脚本输出失败: {e}"))?;
    if parsed.status != "ok" {
        return Err(parsed.error.unwrap_or_else(|| "读取失败".into()));
    }
    Ok(parsed.paragraphs.unwrap_or_default())
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedlineResult {
    #[serde(default)]
    file_identity: Option<String>,
    changed_count: usize,
    saved_path: String,
    author: String,
}

#[tauri::command]
pub async fn apply_docx_redline_edits(
    file_path: String,
    edits: Vec<DocxEditItem>,
    source_version: String,
) -> Result<RedlineResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::preview_path(&file_path)?;
        apply_docx_redline_edits_inner(file_path, edits, source_version)
    })
        .await
        .map_err(|e| format!("写入修订任务异常: {e}"))?
}

fn apply_docx_redline_edits_with_author(
    p: &Path,
    edits: &[DocxEditItem],
    author: &str,
    source_version: &str,
) -> Result<RedlineResult, String> {
    if !p.exists() {
        return Err("Word 文件不存在".into());
    }
    let script = find_docx_redline_script()?;
    let job = super::ai_runtime::IsolatedRun::create()?;
    let tmp_dir = &job.0;
    let edits_file = tmp_dir.join(format!("edits_{}.json", Uuid::new_v4()));
    let edits_json = serde_json::to_string(edits).map_err(|e| e.to_string())?;
    fs::write(&edits_file, &edits_json).map_err(|e| format!("写入修订载荷失败: {e}"))?;

    let python_bin = find_python3_bin();
    let out = Command::new(&python_bin)
        .arg(&script)
        .arg("apply")
        .arg(p)
        .arg(format!("@{}", edits_file.display()))
        .arg(author)
        .arg(source_version)
        .arg("--in-place")
        .output();
    let _ = fs::remove_file(&edits_file);

    let out = out.map_err(|e| format!("执行 Word 真修订失败: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "写入真修订失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Resp {
        status: String,
        #[serde(flatten)]
        saved: Option<RedlineResult>,
        error: Option<String>,
    }
    let parsed: Resp = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("解析修订结果失败: {e}"))?;
    if parsed.status != "ok" {
        return Err(parsed.error.unwrap_or_else(|| "修订写入失败".into()));
    }
    parsed.saved.ok_or_else(|| "缺少修订文件保存路径".into())
}

fn apply_docx_redline_edits_inner(
    file_path: String,
    edits: Vec<DocxEditItem>,
    source_version: String,
) -> Result<RedlineResult, String> {
    let p = expand_tilde(&file_path);
    let canonical = p.canonicalize().map_err(|e| format!("无法读取 Word 文件：{e}"))?;
    if p.is_symlink() {
        return Err("文档已变为链接，请重新打开原文件".into());
    }
    let cfg = load_workspace_config_inner();
    let author = if cfg.redline_author.trim().is_empty() {
        "律师".to_string()
    } else {
        cfg.redline_author.trim().to_string()
    };
    let mut saved = apply_docx_redline_edits_with_author(&canonical, &edits, &author, &source_version)?;
    saved.file_identity = fs::metadata(&canonical).ok().map(|m| crate::file_identity(&m));
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipc_export_word_draft_enforces_citation_review_gate() {
        let root = app_support_dir().unwrap().join(format!("ipc-citation-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("1.我方诉辩文件")).unwrap();
        let blocked = tauri::async_runtime::block_on(export_word_draft_to_case(
            root.to_string_lossy().to_string(),
            "代理词初稿".into(),
            "依据（2099）示民初999号判决及《虚构示例法》第十条，请求支持诉请。".into(),
            None,
            None,
            None,
            None,
            None,
            None,
        ));
        assert!(blocked.is_err(), "unverified external citations must be blocked on IPC export");

        // Own case number is permitted when supplied in self_case_numbers.
        let allowed_own = tauri::async_runtime::block_on(export_word_draft_to_case(
            root.to_string_lossy().to_string(),
            "代理词初稿".into(),
            "就本案（2026）示01民初88号合同履行事实说明如下。".into(),
            None,
            None,
            None,
            None,
            None,
            Some(vec!["(2026)示01民初88号".into()]),
        ));
        assert!(allowed_own.is_ok(), "self case number must pass IPC export gate: {allowed_own:?}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn export_word_draft_succeeds_for_long_case_name_and_repeated_exports() {
        let tmp_root = std::env::temp_dir().join(format!("folion_docx_test_{}", Uuid::new_v4()));
        let case_dir = tmp_root.join("261223 虚构甲公司诉虚构乙公司买卖合同纠纷一审案");
        fs::create_dir_all(case_dir.join("1.我方诉辩文件")).expect("create case dir");

        let title = "261223 虚构甲公司诉虚构乙公司买卖合同纠纷_初步法律意见书";
        let content = "一、基本案情\n双方于2026年5月12日签署采购框架协议。\n二、初步意见\n建议主张违约金。";

        let first = export_word_draft_to_case_with_options(
            case_dir.to_string_lossy().as_ref(),
            title,
            content,
            None,
            None,
            Some("standard"),
            None,
            None,
            None,
        )
        .expect("first export must succeed");
        assert!(Path::new(&first.path).exists(), "first docx must exist on disk");
        assert!(
            first.name.contains("初步法律意见书"),
            "deliverable title must not be truncated: {}",
            first.name
        );
        assert!(first.rel_path.starts_with("1.我方诉辩文件/"));

        let second = export_word_draft_to_case_with_options(
            case_dir.to_string_lossy().as_ref(),
            title,
            content,
            None,
            None,
            Some("standard"),
            None,
            None,
            None,
        )
        .expect("second export must succeed without overwriting");
        assert!(Path::new(&second.path).exists(), "second docx must exist on disk");
        assert_ne!(first.path, second.path, "repeated export must create distinct version");
        assert!(second.name.contains("-1.docx"), "got {}", second.name);

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn concurrent_word_exports_keep_distinct_versions() {
        let root = app_support_dir().unwrap().join(format!("word-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let start = std::sync::Barrier::new(4);
        let paths = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..4).map(|i| {
                let root = &root;
                let start = &start;
                scope.spawn(move || {
                    start.wait();
                    export_word_draft_to_case_with_options(
                        &root.to_string_lossy(), "示例案_证据清单", &format!("版本 {i}"),
                        None, None, None, None, None, None,
                    ).unwrap().path
                })
            }).collect();
            jobs.into_iter().map(|job| job.join().unwrap()).collect::<std::collections::HashSet<_>>()
        });
        assert_eq!(paths.len(), 4);
        for path in paths {
            assert!(fs::read(path).unwrap().starts_with(b"PK"));
        }
    }

    #[test]
    fn export_timeline_word_embeds_images_and_structured_table() {
        let tmp_root = std::env::temp_dir().join(format!("folion_tl_test_{}", Uuid::new_v4()));
        let case_dir = tmp_root.join("虚构测试_时间轴案");
        fs::create_dir_all(case_dir.join("1.我方诉辩文件")).expect("create case dir");

        let tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let imgs = vec![EmbeddedDocImage {
            caption: "虚构测试案 · 案件事实时间轴（第 1/1 页）".to_string(),
            png_base64: tiny_png_b64.to_string(),
            width_px: Some(940),
            height_px: Some(640),
        }];
        let events = vec![
            TimelineDocEvent {
                date: "2026-03-01".to_string(),
                title: "签署采购框架合同".to_string(),
                detail: "约定总价款人民币 100 万元，分三期支付。".to_string(),
                party: Some("示例甲公司".to_string()),
                source_file: Some("采购合同.pdf".to_string()),
                rel_path: Some("3.我方证据/0.原始材料/采购合同.pdf".to_string()),
                page: Some(2),
                date_checked: false,
            },
            TimelineDocEvent {
                date: "2026-06-15".to_string(),
                title: "对方逾期未付尾款，我方发函催告".to_string(),
                detail: "要求 7 日内支付剩余 40 万元。".to_string(),
                party: Some("示例甲公司".to_string()),
                source_file: Some("催款律师函.pdf".to_string()),
                rel_path: Some("3.我方证据/0.原始材料/催款律师函.pdf".to_string()),
                page: Some(1),
                date_checked: false,
            },
        ];

        let saved = export_word_draft_to_case_with_options(
            case_dir.to_string_lossy().as_ref(),
            "虚构测试案_案件时间轴",
            "原始文本内容",
            None,
            Some("案件事实时间轴专业版式"),
            Some("timeline"),
            Some(&imgs),
            Some(&events),
            None,
        )
        .expect("timeline docx export must succeed");
        assert!(Path::new(&saved.path).exists());

        let inspect = Command::new("/usr/bin/python3")
            .args([
                "-c",
                "import sys, zipfile; z=zipfile.ZipFile(sys.argv[1]); print('\\n'.join(z.namelist())); print('---XML---'); print(z.read('word/document.xml').decode('utf-8'))",
                &saved.path,
            ])
            .output()
            .expect("inspect docx zip");
        assert!(inspect.status.success(), "inspect failed");
        let combined = String::from_utf8_lossy(&inspect.stdout);
        assert!(
            combined.contains("word/media/image1.png"),
            "timeline docx must embed visual diagram image1.png"
        );
        assert!(combined.contains("<w:tbl>"), "timeline docx must include native Word table");
        assert!(combined.contains("<w:tblHeader/>"), "timeline table must repeat header across pages");
        assert!(combined.contains("签署采购框架合同"));
        assert!(combined.contains("2026-06-15"));

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn embedded_docx_export_runs_under_macos_system_python3_path() {
        if !Path::new("/usr/bin/python3").exists() {
            return;
        }
        let tmp_root = std::env::temp_dir().join(format!("folion_syspy_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp_root).expect("create tmp dir");
        let script_path = tmp_root.join("docx_export.py");
        let payload_path = tmp_root.join("payload.json");
        let out_docx = tmp_root.join("out.docx");

        fs::write(&script_path, EMBEDDED_DOCX_EXPORT_PY).expect("write script");
        let payload = serde_json::json!({
            "title": "虚构测试_案件概况",
            "content": "一、当事人信息\n原告：示例甲公司。",
            "referenceDocx": "",
            "docStyle": "standard",
            "embeddedImages": []
        });
        fs::write(&payload_path, serde_json::to_string(&payload).unwrap()).expect("write payload");

        let out = Command::new("/usr/bin/python3")
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .arg(&script_path)
            .arg(&payload_path)
            .arg(&out_docx)
            .output()
            .expect("spawn /usr/bin/python3");
        assert!(
            out.status.success(),
            "/usr/bin/python3 failed: stderr={} stdout={}",
            String::from_utf8_lossy(&out.stderr),
            String::from_utf8_lossy(&out.stdout)
        );
        assert!(out_docx.exists(), "docx should be created under system python3");

        let _ = fs::remove_dir_all(&tmp_root);
    }
}

#[cfg(test)]
mod redline_regressions {
    use super::*;

    #[test]
    fn u002_explicit_word_save_edits_file_in_place() {
        let root = app_support_dir().unwrap().join("redline-roundtrip");
        fs::create_dir_all(&root).unwrap();
        let draft = export_word_draft_to_case_with_options(
            &root.to_string_lossy(), "虚构稿", "示例原文", None, None,
            Some("standard"), None, None, None,
        ).unwrap();
        fs::create_dir_all(root.join("2.对方诉辩材料")).unwrap();
        let original = root.join("2.对方诉辩材料/虚构稿_定稿.docx");
        fs::copy(draft.path, &original).unwrap();
        let path = original.display().to_string();
        let before = fs::read(&original).unwrap();
        let paras = read_docx_for_redline_inner(path.clone()).unwrap();
        let index = paras.iter().find(|p| p.text.contains("示例原文")).unwrap().index;
        let result = apply_docx_redline_edits_inner(path.clone(), vec![
            DocxEditItem { index, new_text: "示例修订".into() }
        ], paras[0].source_version.clone()).unwrap();
        assert_eq!(result.changed_count, 1);
        assert_eq!(original.canonicalize().unwrap(), Path::new(&result.saved_path));
        assert_ne!(before, fs::read(&original).unwrap());
        let revised = read_docx_for_redline_inner(result.saved_path).unwrap();
        assert!(revised.iter().any(|p| p.text.contains("示例修订")));
    }

    #[test]
    fn file_swapped_to_link_cannot_receive_revisions() {
        let root = app_support_dir().unwrap().join("readonly-alias");
        let protected = root.join("2.对方诉辩材料");
        fs::create_dir_all(&protected).unwrap();
        fs::write(protected.join("示例.docx"), "fictional").unwrap();
        std::os::unix::fs::symlink(protected.join("示例.docx"), root.join("alias.docx")).unwrap();
        let result = apply_docx_redline_edits_inner(root.join("alias.docx").display().to_string(), vec![], String::new());
        assert!(result.unwrap_err().contains("链接"));
    }
}

#[test]
fn leading_dot_drafts_remain_visible_in_case_tree() {
    let root = app_support_dir().unwrap().join("visible-drafts");
    fs::create_dir_all(&root).unwrap();
    let case = root.to_str().unwrap();
    let word = export_word_draft_to_case_inner(case, &[], ".示例", "正文", None, None).unwrap();
    let md = save_draft_to_case(case.into(), ".示例".into(), "正文".into()).unwrap();
    for output in [word.path, md] {
        let path = Path::new(&output);
        assert!(path.is_file());
        assert!(!path.file_name().unwrap().to_string_lossy().starts_with('.'));
    }
}

#[test]
fn generated_files_return_tree_alias_even_when_written_to_physical_directory() {
    let root = app_support_dir().unwrap();
    let physical = root.join("export-case");
    let alias = root.join("export-alias");
    fs::create_dir_all(&physical).unwrap();
    std::os::unix::fs::symlink(&physical, &alias).unwrap();
    let case = alias.to_str().unwrap();
    let word = export_word_draft_to_case_inner(case, &[], "示例", "正文", None, None).unwrap();
    assert_eq!(Path::new(&word.path), alias.join(&word.rel_path));
    assert!(physical.join(&word.rel_path).is_file());
    let md = save_draft_to_case(case.into(), "示例".into(), "正文".into()).unwrap();
    assert!(Path::new(&md).starts_with(&alias) && Path::new(&md).is_file());
}

#[test]
#[cfg(target_os = "macos")]
fn isolated_pi_redline_preserves_source_and_reports_actual_engine() {
    // Give this one test a private HOME without changing the other test threads.
    let root = app_support_dir().unwrap();
    if std::env::var_os("FOLION_FIXTURE_REDLINE").is_none() {
        use std::os::unix::fs::PermissionsExt;
        let pi = root.join(".pi/agent/bin/pi");
        fs::create_dir_all(pi.parent().unwrap()).unwrap();
        fs::write(&pi, r#"#!/bin/sh
echo '<<<REDLINE_EDITS>>>[{"index":0,"newText":"修订后的标题"}]<<<END_REDLINE_EDITS>>>'
"#).unwrap();
        fs::set_permissions(&pi, fs::Permissions::from_mode(0o700)).unwrap();
        let output = Command::new(std::env::current_exe().unwrap())
            .env("HOME", &root).env("FOLION_FIXTURE_REDLINE", "1")
            .args(["--exact", "m3::docx_ops::isolated_pi_redline_preserves_source_and_reports_actual_engine"])
            .output().unwrap();
        let log = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && log.contains("1 passed"), "{log}");
        return;
    }
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    let fixture = home.join(".pi/agent/bin/pi");
    assert!(fs::read_to_string(&fixture).unwrap().contains("<<<REDLINE_EDITS>>>"));
    assert_eq!(super::agent_config::find_pi_binary(), Some(fixture));
    let physical = root.join("physical");
    let alias = root.join("alias");
    fs::create_dir_all(&physical).unwrap();
    std::os::unix::fs::symlink(&physical, &alias).unwrap();
    let case = alias.to_str().unwrap();
    let source = export_word_draft_to_case_inner(case, &[], "原始标题", "原始内容", None, None).unwrap();
    let original = fs::read(&source.path).unwrap();
    let cfg = WorkspaceConfig { ai_engine: "pi_cli".into(), ..Default::default() };
    let result = run_ai_word_redline(None, None, case, Path::new(&source.path), &source.rel_path, "修订", &[], "", &cfg,
                                     vec![], None, 1, 1).unwrap();
    assert_eq!(result.engine, "pi_cli");
    let output = result.generated_file.unwrap();
    assert_eq!(Path::new(&output.path), alias.join(output.rel_path));
    assert_eq!(fs::read(source.path).unwrap(), original);
    assert_eq!(read_docx_for_redline_inner(output.path).unwrap()[0].text, "修订后的标题");
}

#[cfg(test)]
mod revision_target_tests {
    use super::*;

    fn candidates(root: &Path) -> Vec<StoredDoc> {
        fs::create_dir_all(root).unwrap();
        ["采购合同.docx", "服务合同.docx"].iter().map(|name| {
            fs::write(root.join(name), b"test only").unwrap();
            serde_json::from_value(serde_json::json!({
                "fileName":name,"relPath":name,"mdPath":"","status":"indexed","paragraphs":[]
            })).unwrap()
        }).collect()
    }

    #[test]
    fn r14_active_contract_wins_over_generic_type_hint() {
        let root = app_support_dir().unwrap().join("r14-active");
        let docs = candidates(&root);
        for name in ["服务合同.docx", "采购合同.docx"] {
            let hit = resolve_redline_target_docx(root.to_str().unwrap(), "请修改当前合同", Some(name), &docs);
            assert_eq!(hit.unwrap().unwrap().1, name);
        }
    }

    #[test]
    fn r14_ambiguous_hint_must_not_select_first_index_entry() {
        let root = app_support_dir().unwrap().join("r14-ambiguous");
        let docs = candidates(&root);
        assert!(resolve_redline_target_docx(root.to_str().unwrap(), "请修订合同", None, &docs).is_err());
    }

    #[test]
    fn r14_explicit_filename_still_selects_requested_contract() {
        let root = app_support_dir().unwrap().join("r14-explicit");
        let docs = candidates(&root);
        let hit = resolve_redline_target_docx(root.to_str().unwrap(), "请修订服务合同.docx",
            Some("采购合同.docx"), &docs);
        assert_eq!(hit.unwrap().unwrap().1, "服务合同.docx");
    }

    #[test]
    fn r14_partial_model_response_never_supplies_edits() {
        let parsed = parse_redline_edits_block(r#"说明<<<REDLINE_EDITS>>>[{"index":1,"newText":"未结束"}]"#);
        assert!(parsed.is_err());
    }

    #[test]
    fn r14_complete_empty_edits_and_malformed_responses_are_distinct() {
        let parse = |data: &str| parse_redline_edits_block(
            &format!("意见<<<REDLINE_EDITS>>>{data}<<<END_REDLINE_EDITS>>>"));
        assert!(parse("[]").unwrap().1.is_empty());
        assert!(parse("invalid").is_err());
        assert!(parse("[]<<<END_REDLINE_EDITS>>><<<REDLINE_EDITS>>>[]").is_err());
        assert_eq!(parse("```json\n[]\n```").unwrap().0, "意见");
    }

    #[test]
    fn r14_changed_source_rejects_stale_edits() {
        let root = app_support_dir().unwrap().join("r14-concurrent");
        fs::create_dir_all(&root).unwrap();
        let draft = export_word_draft_to_case_inner(&root.to_string_lossy(), &[], "虚构标题", "原文", None, None).unwrap();
        let read = read_docx_for_redline_inner(draft.path.clone()).unwrap();
        let save = |text: &str| apply_docx_redline_edits_inner(draft.path.clone(),
            vec![DocxEditItem { index: 0, new_text: text.into() }], read[0].source_version.clone());
        assert_eq!(save("新标题").unwrap().changed_count, 1);
        let newer = fs::read(&draft.path).unwrap();
        assert!(save("旧窗口").unwrap_err().contains("文件已变更"));
        assert_eq!(fs::read(&draft.path).unwrap(), newer);
    }
}

#[cfg(test)]
mod revision_name_overlap {
    use super::*;

    fn resolve(query: &str, active: Option<&str>) -> Result<Option<(PathBuf, String)>, String> {
        let root = app_support_dir().unwrap().join("r15-overlap");
        fs::create_dir_all(&root).unwrap();
        let docs = ["合同.docx","采购合同.docx","补充采购合同.docx","甲/采购合同.docx","乙/甲/采购合同.docx"]
            .iter().map(|rel| {
                let path = root.join(rel);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(&path,b"fictional").unwrap();
                serde_json::from_value(serde_json::json!({
                    "fileName":path.file_name().unwrap().to_str().unwrap(),
                    "relPath":rel,"mdPath":"","status":"indexed","paragraphs":[]
                })).unwrap()
            }).collect::<Vec<_>>();
        resolve_redline_target_docx(root.to_str().unwrap(),query,active,&docs)
    }

    #[test]
    fn r15_filename_beats_its_active_suffix() {
        for query in ["请修订补充采购合同.docx", "请修订补充采购合同"] {
            assert_eq!(resolve(query, Some("采购合同.docx")).unwrap().unwrap().1,"补充采购合同.docx");
        }
    }

    #[test]
    fn r15_path_beats_its_active_suffix() {
        assert_eq!(resolve("请修订乙/甲/采购合同.docx",Some("甲/采购合同.docx")).unwrap().unwrap().1,
                   "乙/甲/采购合同.docx");
    }

    #[test]
    fn r15_still_distinguishes_independent_mentions_and_same_name_paths() {
        assert!(resolve("修订采购合同.docx",None).is_err());
        assert!(resolve("修改合同.docx 和补充采购合同.docx",None).is_err());
        assert_eq!(resolve("修改采购合同.docx",Some("甲/采购合同.docx")).unwrap().unwrap().1,
                   "甲/采购合同.docx");
    }
}

#[test]
fn gate28_auto_word_does_not_publish_unverified_authorities() {
    let root = app_support_dir().unwrap().join("gate28-automatic-word");
    fs::create_dir_all(&root).unwrap();
    let path = root.to_str().unwrap();
    let generated = export_word_draft_to_case_inner(path, &[], "模拟草稿", "援引（2099）示初990号", None, None);
    assert!(generated.is_err());
    assert!(export_word_draft_to_case_inner(path, &[], "模拟草稿", "依据《虚构示例法》第十条。", None, None).is_err());
    assert!(export_word_draft_to_case_inner(path, &[], "模拟草稿", "合同第十条约定的交付日期。", None, None).is_ok());
}
