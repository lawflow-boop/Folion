use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;
use uuid::Uuid;

use crate::{app_support_dir, enriched_macos_path, expand_tilde};
use super::ai_runtime::AiTestResult;
use super::safe_slug;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PiRuntimeStatus {
    pub available: bool,
    pub binary_path: String,
    pub sandbox_mode: String,
}

pub(super) fn find_pi_binary() -> Option<PathBuf> {
    if let Ok(home) = std::env::var("HOME") {
        let p = PathBuf::from(&home).join(".pi/agent/bin/pi");
        if super::pi_paths::executable(&p) {
            return Some(p);
        }
    }
    std::env::split_paths(&enriched_macos_path())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("pi"))
        .find(|path| super::pi_paths::executable(path))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    pub transport: String, // "http" | "stdio"
    #[serde(default = "default_true_m3")]
    pub enabled: bool,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env_text: String, // KEY=VALUE per line
    #[serde(default)]
    pub description: String,
}

fn default_true_m3() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillItem {
    pub id: String,
    pub name: String,
    pub description: String,
    pub content: String,
    pub enabled: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSkillReq {
    pub id: Option<String>,
    pub name: String,
    pub description: String,
    pub content: String,
    pub enabled: bool,
}

pub(super) fn own_mcp_file() -> Result<PathBuf, String> {
    Ok(app_support_dir()?.join("mcp.json"))
}

pub(super) fn own_skills_dir() -> Result<PathBuf, String> {
    let d = app_support_dir()?.join("skills");
    fs::create_dir_all(&d).map_err(|e| format!("创建技能目录失败: {e}"))?;
    Ok(d)
}

fn own_skills_state_file() -> Result<PathBuf, String> {
    Ok(app_support_dir()?.join("skills_disabled.json"))
}

fn try_load_disabled_skills() -> Result<Vec<String>, String> {
    let p = own_skills_state_file()?;
    let raw = match fs::read_to_string(&p) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("读取技能启用状态失败: {e}")),
    };
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<String>>(&raw).map_err(|e| {
        format!("现有技能启用状态配置（skills_disabled.json）格式损坏（{e}），为避免丢失原状态已停止覆写")
    })
}

fn load_disabled_skills() -> Vec<String> {
    try_load_disabled_skills().unwrap_or_default()
}

fn save_disabled_skills(list: &[String]) -> Result<(), String> {
    let p = own_skills_state_file()?;
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    crate::m2::atomic_write_text(&p, &json).map_err(|e| format!("保存技能状态失败: {e}"))
}

fn try_load_own_mcp_servers() -> Result<Vec<McpServerConfig>, String> {
    let p = own_mcp_file()?;
    let raw = match fs::read_to_string(&p) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("读取现有 MCP 配置失败: {e}")),
    };
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<McpServerConfig>>(&raw).map_err(|e| {
        format!("现有 MCP 配置文件（mcp.json）格式损坏（{e}），为避免覆盖原配置已停止写入")
    })
}

pub(super) fn load_own_mcp_servers() -> Vec<McpServerConfig> {
    try_load_own_mcp_servers().unwrap_or_default()
}

fn persist_own_mcp_servers(list: &[McpServerConfig]) -> Result<(), String> {
    let p = own_mcp_file()?;
    let json = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    crate::m2::atomic_write_text(&p, &json).map_err(|e| format!("保存 MCP 配置失败: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn list_mcp_servers() -> Result<Vec<McpServerConfig>, String> {
    try_load_own_mcp_servers()
}

#[tauri::command]
pub fn save_mcp_server(mut server: McpServerConfig) -> Result<Vec<McpServerConfig>, String> {
    if server.name.trim().is_empty() {
        return Err("MCP 服务名称不能为空".into());
    }
    if server.id.trim().is_empty() {
        server.id = format!("mcp-{}", Uuid::new_v4().to_string().chars().take(8).collect::<String>());
    }
    let mut list = try_load_own_mcp_servers()?;
    if let Some(pos) = list.iter().position(|x| x.id == server.id) {
        list[pos] = server;
    } else {
        list.push(server);
    }
    persist_own_mcp_servers(&list)?;
    Ok(list)
}

#[tauri::command]
pub fn delete_mcp_server(id: String) -> Result<Vec<McpServerConfig>, String> {
    let mut list = try_load_own_mcp_servers()?;
    list.retain(|x| x.id != id);
    persist_own_mcp_servers(&list)?;
    Ok(list)
}

#[tauri::command]
pub fn import_system_mcp_servers() -> Result<Vec<McpServerConfig>, String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let sys_path = PathBuf::from(home).join(".pi/agent/mcp.json");
    if !sys_path.exists() {
        return Err("本机未检测到 ~/.pi/agent/mcp.json".into());
    }
    let raw = fs::read_to_string(&sys_path).map_err(|e| format!("读取本机 MCP 配置失败: {e}"))?;
    let val: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析本机 MCP JSON 失败: {e}"))?;
    let obj = val
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .or_else(|| val.as_object())
        .ok_or_else(|| "MCP 配置格式不正确".to_string())?;

    let mut list = try_load_own_mcp_servers()?;
    for (name, cfg) in obj {
        if list.iter().any(|x| x.name == *name) {
            continue;
        }
        let url = cfg
            .get("url")
            .or_else(|| cfg.get("serverUrl"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let command = cfg
            .get("command")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let args: Vec<String> = cfg
            .get("args")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|i| i.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let transport = if !url.is_empty() { "http" } else { "stdio" }.to_string();
        list.push(McpServerConfig {
            id: format!("mcp-{}", safe_slug(name)),
            name: name.clone(),
            transport,
            enabled: true,
            url,
            api_key: String::new(),
            command,
            args,
            env_text: String::new(),
            description: "从本机配置导入".into(),
        });
    }
    persist_own_mcp_servers(&list)?;
    Ok(list)
}

#[tauri::command]
pub async fn test_mcp_server(server: McpServerConfig) -> Result<AiTestResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        if server.transport == "http" {
            let url = server.url.trim();
            if url.is_empty() {
                return Ok(AiTestResult {
                    ok: false,
                    message: "请填写 MCP 服务 URL".into(),
                    latency_ms: 0,
                });
            }
            super::ai_runtime::validate_http(url, "")?;
            let out = Command::new("/usr/bin/curl").args(["-q", "--globoff"])
                .args([
                    "--silent",
                    "--show-error",
                    "--max-time",
                    "10",
                    "-o",
                    "/dev/null",
                    "-w",
                    "%{http_code}",
                    "--", url,
                ])
                .output();
            match out {
                Ok(o) if o.status.success() => {
                    let code = String::from_utf8_lossy(&o.stdout).trim().to_string();
                    let ok = !code.starts_with('0') && code != "404";
                    Ok(AiTestResult {
                        ok,
                        message: if ok {
                            format!("远程 MCP 端点可达（HTTP {}）", code)
                        } else {
                            format!("远程 MCP 端点返回 HTTP {}", code)
                        },
                        latency_ms: start.elapsed().as_millis() as u64,
                    })
                }
                Ok(o) => Ok(AiTestResult {
                    ok: false,
                    message: format!("连接失败：{}", String::from_utf8_lossy(&o.stderr).trim()),
                    latency_ms: start.elapsed().as_millis() as u64,
                }),
                Err(e) => Ok(AiTestResult {
                    ok: false,
                    message: format!("测试异常：{e}"),
                    latency_ms: 0,
                }),
            }
        } else {
            let cmd_name = server.command.trim();
            if cmd_name.is_empty() {
                return Ok(AiTestResult {
                    ok: false,
                    message: "请填写本地执行命令（如 npx / python3 / uvx）".into(),
                    latency_ms: 0,
                });
            }
            if cmd_name.starts_with('-') {
                return Ok(AiTestResult {
                    ok: false,
                    message: "命令名称不能以连字符开头".into(),
                    latency_ms: 0,
                });
            }
            let check = Command::new("/usr/bin/which")
                .env("PATH", enriched_macos_path())
                .arg("--")
                .arg(cmd_name)
                .output();
            let exists = Path::new(cmd_name).exists()
                || check.map(|o| o.status.success()).unwrap_or(false);
            Ok(AiTestResult {
                ok: exists,
                message: if exists {
                    format!("本地命令「{}」已就绪", cmd_name)
                } else {
                    format!("本机未找到命令「{}」，请确认已安装", cmd_name)
                },
                latency_ms: start.elapsed().as_millis() as u64,
            })
        }
    })
    .await
    .map_err(|e| format!("测试 MCP 异常: {e}"))?
}

use super::skill_markdown::{parse_skill_md, render_skill};

fn list_own_skills_inner() -> Result<Vec<SkillItem>, String> {
    let dir = own_skills_dir()?;
    let disabled = load_disabled_skills();
    let mut items = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for e in entries.flatten() {
            let p = e.path();
            let id = e.file_name().to_string_lossy().to_string();
            if id.starts_with('.') || p.is_symlink() || p.join("SKILL.md").is_symlink() {
                continue;
            }
            let md_path = if p.is_dir() {
                let sm = p.join("SKILL.md");
                if sm.exists() {
                    sm
                } else {
                    continue;
                }
            } else if id.to_lowercase().ends_with(".md") {
                p.clone()
            } else {
                continue;
            };
            if let Ok(raw) = fs::read_to_string(&md_path) {
                let (name, description, content) = parse_skill_md(&raw, &id);
                items.push(SkillItem {
                    id: id.clone(),
                    name,
                    description,
                    content,
                    enabled: !disabled.contains(&id),
                    path: md_path.to_string_lossy().to_string(),
                });
            }
        }
    }
    items.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(items)
}

#[tauri::command]
pub fn list_skills() -> Result<Vec<SkillItem>, String> {
    list_own_skills_inner()
}

fn skill_target(root: &Path, id: &str) -> Result<PathBuf, String> {
    if id.trim().is_empty() || id.trim() != id || matches!(id, "." | "..")
        || id.contains(['/', '\\', ':']) || id.chars().any(char::is_control) {
        return Err("非法技能标识".into());
    }
    let target = root.join(id);
    if root.is_symlink() || target.is_symlink() || target.join("SKILL.md").is_symlink() {
        return Err("技能路径不可使用符号链接".into());
    }
    Ok(target)
}

#[tauri::command]
pub fn save_custom_skill(req: SaveSkillReq) -> Result<Vec<SkillItem>, String> {
    let clean_name = req.name.trim();
    if clean_name.is_empty() {
        return Err("技能名称不能为空".into());
    }
    let dir = own_skills_dir()?;
    let editing = req.id.is_some();
    let slug = match req.id {
        Some(existing) => existing,
        None => {
            let s: String = clean_name
                .chars()
                .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
                .take(36)
                .collect();
            if s.is_empty() {
                format!("skill-{}", Uuid::new_v4().to_string().chars().take(6).collect::<String>())
            } else {
                s
            }
        }
    };
    let skill_folder = skill_target(&dir, &slug)?;
    let md_path = if editing && skill_folder.is_file()
        && skill_folder.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("md")) {
        skill_folder
    } else {
        fs::create_dir_all(&skill_folder).map_err(|e| format!("创建技能目录失败: {e}"))?;
        skill_folder.join("SKILL.md")
    };
    let raw = if editing {
        fs::read_to_string(&md_path).map_err(|e| format!("无法读取原技能，未保存: {e}"))?
    } else {
        if md_path.exists() { return Err("同名技能已存在，请选择编辑或更换名称".into()); }
        String::new()
    };
    let md_content = render_skill(&raw, &slug, clean_name, req.description.trim(), &req.content);
    crate::m2::atomic_write_text(&md_path, &md_content)
        .map_err(|e| format!("写入技能文件失败: {e}"))?;

    let mut disabled = try_load_disabled_skills()?;
    disabled.retain(|x| x != &slug);
    if !req.enabled {
        disabled.push(slug);
    }
    save_disabled_skills(&disabled)?;
    list_own_skills_inner()
}

#[tauri::command]
pub fn import_skill_from_path(source_path: String) -> Result<Vec<SkillItem>, String> {
    let src = expand_tilde(&source_path);
    if !src.exists() {
        return Err("所选技能路径不存在".into());
    }
    let dir = own_skills_dir()?;
    let read_root = if src.is_symlink() {
        let resolved = src
            .canonicalize()
            .map_err(|_| "所选技能符号链接目标不存在".to_string())?;
        if !resolved.is_dir() {
            return Err("单文件技能来源不可为符号链接".into());
        }
        resolved
    } else {
        src.clone()
    };
    let (id, files) = if read_root.is_dir() {
        let mut files = Vec::new();
        for entry in fs::read_dir(&read_root).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            if kind.is_symlink() { return Err("技能文件不可为符号链接".into()); }
            if kind.is_file() { files.push((entry.path(), entry.file_name())); }
        }
        let skill_md = read_root.join("SKILL.md");
        if !fs::symlink_metadata(&skill_md).is_ok_and(|m| m.is_file()) {
            return Err("所选文件夹中未找到 SKILL.md 文件".into());
        }
        (src.file_name(), files)
    } else if read_root.is_file() && read_root.extension().is_some_and(|s| s.eq_ignore_ascii_case("md")) {
        (src.file_stem(), vec![(read_root, "SKILL.md".into())])
    } else {
        return Err("请选择包含 SKILL.md 的技能文件夹，或单个 .md 技能文件".into());
    };
    let dest = skill_target(&dir, id.and_then(|s| s.to_str()).ok_or("非法技能标识")?)?;
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    if files.iter().any(|(_, name)| dest.join(name).is_symlink()) {
        return Err("技能目标不可为符号链接".into());
    }
    for (source, name) in files {
        let target = dest.join(name);
        if target.exists() && source.canonicalize().map_err(|e| e.to_string())?
            == target.canonicalize().map_err(|e| e.to_string())? { continue; }
        use std::os::unix::fs::PermissionsExt;
        let perms = source.metadata().map_err(|e| e.to_string())?.permissions();
        let mode = if perms.mode() & 0o100 != 0 { 0o700 } else { 0o600 };
        let data = fs::read(&source).map_err(|e| e.to_string())?;
        crate::m2::atomic_write_bytes(&target, &data, mode).map_err(|e| format!("复制技能文件失败: {e}"))?;
    }
    list_own_skills_inner()
}

#[tauri::command]
pub fn toggle_skill_enabled(id: String, enabled: bool) -> Result<Vec<SkillItem>, String> {
    let mut disabled = try_load_disabled_skills()?;
    disabled.retain(|x| x != &id);
    if !enabled {
        disabled.push(id);
    }
    save_disabled_skills(&disabled)?;
    list_own_skills_inner()
}

#[tauri::command]
pub fn delete_skill(id: String) -> Result<Vec<SkillItem>, String> {
    let disabled_before = try_load_disabled_skills()?;
    let target = skill_target(&own_skills_dir()?, &id)?;
    if target.is_dir() && target.join("SKILL.md").is_file() {
        fs::remove_dir_all(&target).map_err(|e| format!("移除技能失败：{e}"))?;
    } else if target.is_file() && !id.starts_with('.') && id.to_lowercase().ends_with(".md") {
        fs::remove_file(&target).map_err(|e| format!("移除技能失败：{e}"))?;
    } else if target.exists() {
        return Err("选定目录不是本地技能".into());
    }
    let mut disabled = disabled_before;
    disabled.retain(|x| x != &id);
    save_disabled_skills(&disabled)?;
    list_own_skills_inner()
}

pub(super) fn build_active_skills_prompt_block() -> String {
    let skills = match list_own_skills_inner() {
        Ok(s) => s,
        Err(_) => return String::new(),
    };
    let enabled: Vec<&SkillItem> = skills.iter().filter(|s| s.enabled).collect();
    if enabled.is_empty() {
        return String::new();
    }
    let mut out = Vec::new();
    let mut budget = 4000usize;
    for s in enabled {
        if budget == 0 {
            break;
        }
        let body: String = s.content.chars().take(budget.min(1200)).collect();
        budget = budget.saturating_sub(body.chars().count());
        out.push(format!("【技能：{}】\n{}", s.name, body));
    }
    format!("\n\n【已启用的自定义专业技能规范】\n{}", out.join("\n\n"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpItem {
    pub key: String,
    pub source: String, // e.g. "Claude Code" | "Cursor" | "Antigravity" | "Pi" | "Codex"
    pub name: String,
    pub transport: String,
    pub endpoint_preview: String,
    pub already_imported: bool,
    pub config: McpServerConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSkillItem {
    pub key: String,
    pub source: String,
    pub name: String,
    pub description: String,
    pub source_path: String,
    pub already_imported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAgentScanResult {
    pub discovered_sources: Vec<String>,
    pub mcps: Vec<DiscoveredMcpItem>,
    pub skills: Vec<DiscoveredSkillItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationSummary {
    pub imported_mcps: usize,
    pub imported_skills: usize,
}

fn scan_mcp_json_file(
    path: &Path,
    source_label: &str,
    existing_names: &std::collections::HashSet<String>,
    out_mcps: &mut Vec<DiscoveredMcpItem>,
    sources_seen: &mut Vec<String>,
) {
    let raw = match fs::read_to_string(path) {
        Ok(r) => r,
        Err(_) => return,
    };
    let val: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    let obj = match val
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .or_else(|| val.as_object())
    {
        Some(o) if !o.is_empty() => o,
        _ => return,
    };
    if !sources_seen.iter().any(|s| s == source_label) {
        sources_seen.push(source_label.to_string());
    }
    for (name, cfg) in obj {
        if !cfg.is_object() {
            continue;
        }
        let url = cfg
            .get("url")
            .or_else(|| cfg.get("serverUrl"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let command = cfg
            .get("command")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if url.is_empty() && command.is_empty() {
            continue;
        }
        let args: Vec<String> = cfg
            .get("args")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|i| i.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let env_text = cfg
            .get("env")
            .and_then(|v| v.as_object())
            .map(|m| {
                m.iter()
                    .filter_map(|(k, v)| v.as_str().map(|sv| format!("{}={}", k, sv)))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        let transport = if !url.is_empty() { "http" } else { "stdio" }.to_string();
        let endpoint_preview = if transport == "http" {
            url.clone()
        } else {
            format!("{} {}", command, args.join(" ")).trim().to_string()
        };
        let key = format!("{}::{}", source_label, name);
        if out_mcps.iter().any(|m| m.key == key) {
            continue;
        }
        out_mcps.push(DiscoveredMcpItem {
            key,
            source: source_label.to_string(),
            name: name.clone(),
            transport: transport.clone(),
            endpoint_preview,
            already_imported: existing_names.contains(name),
            config: McpServerConfig {
                id: format!("mcp-{}", safe_slug(name)),
                name: name.clone(),
                transport,
                enabled: true,
                url,
                api_key: String::new(),
                command,
                args,
                env_text,
                description: format!("从 {} 移植", source_label),
            },
        });
    }
}

fn scan_skills_directory(
    dir: &Path,
    source_label: &str,
    existing_skill_ids: &std::collections::HashSet<String>,
    seen_canonical_skills: &mut std::collections::HashSet<PathBuf>,
    out_skills: &mut Vec<DiscoveredSkillItem>,
    sources_seen: &mut Vec<String>,
) {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut found_any = false;
    for e in entries.flatten() {
        let p = e.path();
        let folder_name = e.file_name().to_string_lossy().to_string();
        if folder_name.starts_with('.') || !p.is_dir() {
            continue;
        }
        let skill_md = p.join("SKILL.md");
        if !fs::symlink_metadata(&skill_md).is_ok_and(|m| m.is_file()) {
            continue;
        }
        if let Ok(canon_md) = skill_md.canonicalize() {
            if !seen_canonical_skills.insert(canon_md) {
                continue;
            }
        }
        found_any = true;
        let raw = fs::read_to_string(&skill_md).unwrap_or_default();
        let (name, description, _) = parse_skill_md(&raw, &folder_name);
        let key = format!("{}::{}", source_label, folder_name);
        if out_skills.iter().any(|s| s.key == key) {
            continue;
        }
        out_skills.push(DiscoveredSkillItem {
            key,
            source: source_label.to_string(),
            name,
            description: description.chars().take(120).collect(),
            source_path: p.to_string_lossy().to_string(),
            already_imported: existing_skill_ids.contains(&folder_name),
        });
    }
    if found_any && !sources_seen.iter().any(|s| s == source_label) {
        sources_seen.push(source_label.to_string());
    }
}

/// Read-only scan of common local AI agents (Claude, Cursor, Codex, Antigravity, Pi)
/// so the user can deliberately review and cherry-pick which MCPs and Skills to migrate into Folion Beta.
#[tauri::command]
pub fn scan_local_agent_configs() -> Result<LocalAgentScanResult, String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let h = PathBuf::from(&home);

    let existing_mcp_names: std::collections::HashSet<String> = load_own_mcp_servers()
        .into_iter()
        .map(|m| m.name)
        .collect();
    let existing_skill_ids: std::collections::HashSet<String> = list_own_skills_inner()
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.id)
        .collect();

    let mut sources_seen = Vec::new();
    let mut mcps = Vec::new();
    let mut skills = Vec::new();

    // 1. MCP config files across common macOS agents (strictly read-only)
    let mcp_candidates: Vec<(PathBuf, &str)> = vec![
        (h.join("Library/Application Support/Claude/claude_desktop_config.json"), "Claude Desktop"),
        (h.join(".claude.json"), "Claude Code"),
        (h.join(".cursor/mcp.json"), "Cursor"),
        (h.join(".gemini/antigravity/mcp_config.json"), "Antigravity"),
        (h.join(".gemini/settings.json"), "Gemini CLI"),
        (h.join(".codex/mcp.json"), "Codex CLI"),
        (h.join(".pi/agent/mcp.json"), "Pi Agent"),
    ];
    for (p, label) in mcp_candidates {
        if p.exists() {
            scan_mcp_json_file(&p, label, &existing_mcp_names, &mut mcps, &mut sources_seen);
        }
    }

    // 2. Skills directories across common macOS agents (strictly read-only)
    let skill_candidates: Vec<(PathBuf, &str)> = vec![
        (h.join(".agents/skills"), "通用技能库 (.agents)"),
        (h.join(".claude/skills"), "Claude Code"),
        (h.join(".cursor/skills"), "Cursor"),
        (h.join(".codex/skills"), "Codex CLI"),
        (h.join(".pi/agent/skills"), "Pi Agent"),
    ];
    let mut seen_canonical_skills = std::collections::HashSet::new();
    for (p, label) in skill_candidates {
        if p.exists() {
            scan_skills_directory(
                &p,
                label,
                &existing_skill_ids,
                &mut seen_canonical_skills,
                &mut skills,
                &mut sources_seen,
            );
        }
    }

    mcps.sort_by(|a, b| a.source.cmp(&b.source).then(a.name.cmp(&b.name)));
    skills.sort_by(|a, b| a.source.cmp(&b.source).then(a.name.cmp(&b.name)));

    Ok(LocalAgentScanResult {
        discovered_sources: sources_seen,
        mcps,
        skills,
    })
}

#[tauri::command]
pub fn migrate_selected_agent_items(
    mcps: Vec<McpServerConfig>,
    skill_paths: Vec<String>,
) -> Result<MigrationSummary, String> {
    let mut imported_mcps = 0usize;
    if !mcps.is_empty() {
        let mut current = try_load_own_mcp_servers()?;
        for mut srv in mcps {
            if srv.name.trim().is_empty() {
                continue;
            }
            if srv.id.trim().is_empty() {
                srv.id = format!("mcp-{}", safe_slug(&srv.name));
            }
            if let Some(pos) = current.iter().position(|x| x.name == srv.name) {
                current[pos] = srv;
            } else {
                current.push(srv);
            }
            imported_mcps += 1;
        }
        persist_own_mcp_servers(&current)?;
    }

    let mut imported_skills = 0usize;
    for sp in skill_paths {
        if import_skill_from_path(sp).is_ok() {
            imported_skills += 1;
        }
    }

    Ok(MigrationSummary {
        imported_mcps,
        imported_skills,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCapabilities {
    pub full_agent_available: bool,
    pub mcp_servers: Vec<String>,
    pub mcp_config_path: String,
    pub skills: Vec<String>,
    pub skills_dir: String,
}

#[tauri::command]
pub fn get_agent_capabilities() -> AgentCapabilities {
    let home = std::env::var("HOME").unwrap_or_default();
    let mcp_path = PathBuf::from(&home).join(".pi/agent/mcp.json");
    let mut mcp_servers = Vec::new();
    if let Ok(raw) = fs::read_to_string(&mcp_path) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            let map_opt = val
                .get("mcpServers")
                .and_then(|v| v.as_object())
                .or_else(|| val.as_object());
            if let Some(obj) = map_opt {
                for k in obj.keys() {
                    mcp_servers.push(k.clone());
                }
                mcp_servers.sort();
            }
        }
    }

    let skills_dir = PathBuf::from(&home).join(".agents/skills");
    let mut skills = Vec::new();
    for dir in [
        skills_dir.clone(),
        PathBuf::from(&home).join(".pi/agent/skills"),
    ] {
        if let Ok(entries) = fs::read_dir(&dir) {
            for e in entries.flatten() {
                let p = e.path();
                let name = e.file_name().to_string_lossy().to_string();
                if !name.starts_with('.') && p.is_dir() && !skills.contains(&name) {
                    skills.push(name);
                }
            }
        }
    }
    skills.sort();

    AgentCapabilities {
        full_agent_available: find_pi_binary().is_some(),
        mcp_servers,
        mcp_config_path: mcp_path.to_string_lossy().to_string(),
        skills,
        skills_dir: skills_dir.to_string_lossy().to_string(),
    }
}


#[test]
fn skill_id_is_one_nonempty_component() {
    let root = Path::new("test-skills");
    for id in ["", " ", ".", "..", "sub/name", "name/", "/absolute", "x\\y"] {
        assert!(skill_target(root, id).is_err());
    }
    assert_eq!(skill_target(root, "demo").unwrap(), root.join("demo"));
}

#[test]
fn skill_import_checks_companions_and_flat_markdown_is_manageable() {
    let root = own_skills_dir().unwrap();
    let src = app_support_dir().unwrap().join("fixture-skill");
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("SKILL.md"), "fixture").unwrap();
    let dest = root.join("fixture-skill");
    fs::create_dir_all(&dest).unwrap();
    let other = src.join("companion");
    fs::write(&other, "source").unwrap();
    let outside = app_support_dir().unwrap().join("protected");
    fs::write(&outside, "unchanged").unwrap();
    std::os::unix::fs::symlink(&outside, dest.join("companion")).unwrap();
    assert!(import_skill_from_path(src.display().to_string()).is_err());
    assert_eq!(fs::read_to_string(outside).unwrap(), "unchanged");
    let flat = root.join("fictional.md");
    fs::write(&flat, "demo").unwrap();
    assert!(list_skills().unwrap().iter().any(|s| s.id == "fictional.md"));
    let result = save_custom_skill(SaveSkillReq {
        id: Some("fictional.md".into()), name: "虚构技能".into(),
        description: "示例".into(), content: "已修改".into(), enabled: true,
    }).unwrap();
    assert!(flat.is_file());
    assert!(result.iter().any(|s| s.id == "fictional.md" && s.content.trim() == "已修改"));
    delete_skill("fictional.md".into()).unwrap();
    assert!(!flat.exists());
}

#[test]
fn damaged_mcp_config_is_not_silently_overwritten_and_symlinked_skill_dir_migrates() {
    let mcp_path = own_mcp_file().unwrap();
    let backup = fs::read(&mcp_path).ok();
    fs::write(&mcp_path, b"{damaged-json").unwrap();
    let res = save_mcp_server(McpServerConfig {
        id: "mcp-1".into(),
        name: "demo".into(),
        transport: "http".into(),
        enabled: true,
        url: "https://example.invalid/mcp".into(),
        api_key: String::new(),
        command: String::new(),
        args: vec![],
        env_text: String::new(),
        description: String::new(),
    });
    assert!(res.is_err(), "corrupted mcp.json must not be silently overwritten");
    assert_eq!(fs::read(&mcp_path).unwrap(), b"{damaged-json");
    match backup {
        Some(bytes) => fs::write(&mcp_path, bytes).unwrap(),
        None => { let _ = fs::remove_file(&mcp_path); }
    }

    let tmp = app_support_dir().unwrap().join(format!("symlink-skill-{}", Uuid::new_v4()));
    let real_dir = tmp.join("shared-skills").join("mock-legal-skill");
    let link_parent = tmp.join("claude-skills");
    fs::create_dir_all(&real_dir).unwrap();
    fs::create_dir_all(&link_parent).unwrap();
    fs::write(real_dir.join("SKILL.md"), "---\nname: 模拟迁移技能\ndescription: 示例\n---\n\n技能正文\n").unwrap();
    let link_dir = link_parent.join("mock-legal-skill");
    std::os::unix::fs::symlink(&real_dir, &link_dir).unwrap();
    let imported = import_skill_from_path(link_dir.display().to_string());
    assert!(imported.is_ok(), "top-level symlinked skill directory should migrate cleanly: {imported:?}");
    let _ = delete_skill("mock-legal-skill".into());
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn regression_skill_metadata_survives_edit() {
    let root = own_skills_dir().unwrap();
    let original = "---\nname: 示例\ndescription: |\n  第一行\n  第二行\nmetadata:\n  version: 3\n---\n\n正文\n";
    for id in ["retain.md", "retain-folder"] {
        let mut path = root.join(id);
        if id == "retain-folder" {
            fs::create_dir_all(&path).unwrap();
            path = path.join("SKILL.md");
        }
        fs::write(&path, original).unwrap();
        let skill = list_skills().unwrap().into_iter().find(|s| s.id == id).unwrap();
        let mut edit = SaveSkillReq {
            id: Some(skill.id), name: skill.name, description: skill.description,
            content: skill.content, enabled: true,
        };
        edit.content.push_str("更新");
        save_custom_skill(edit).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original.replace("正文", "正文更新"));
    }
}
