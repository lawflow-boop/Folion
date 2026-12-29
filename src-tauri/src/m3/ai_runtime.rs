use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;
use tauri::ipc::{Channel, JavaScriptChannelId};
use uuid::Uuid;

use crate::{
    app_support_dir, enriched_macos_path, expand_tilde, load_workspace_config_inner,
    parse_case_agents, write_case_metadata, CaseSummary, UpdateCaseMetaReq, WorkspaceConfig,
};
use super::agent_config::{
    build_active_skills_prompt_block, find_pi_binary, PiRuntimeStatus,
};
use super::docx_ops::{
    derive_doc_title, export_word_draft_to_case_inner, query_wants_word_doc, query_wants_word_redline,
    resolve_redline_target_docx, resolve_reference_docx, run_ai_word_redline,
};
use super::safe_slug;

pub(super) fn validate_http(url: &str, key: &str) -> Result<(), String> {
    let url = url.trim_matches(|c: char| c.is_whitespace() && !c.is_control());
    let invalid = || "接口须为有效的 HTTP(S) 地址，密钥和地址不得含控制字符".to_string();
    if url.chars().any(char::is_control) || key.chars().any(char::is_control)
        || url.contains(['\\', '"']) || !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(invalid());
    }
    let parsed = tauri::Url::parse(url).map_err(|_| invalid())?;
    if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn model_response_error(value: &serde_json::Value) -> Option<String> {
    let err = value.get("error").filter(|e| {
        !e.is_null() && e.as_bool() != Some(false) && !e.as_str().is_some_and(|s| s.trim().is_empty())
    });
    if err.is_none() && value["type"] != "error" { return None; }
    let detail = err.unwrap_or(value);
    let message = detail["message"].as_str().or_else(|| detail.as_str())
        .or_else(|| detail["type"].as_str()).unwrap_or("模型请求失败");
    Some(format!("模型接口返回错误：{}", message.chars().take(360).collect::<String>()))
}

pub(super) struct IsolatedRun(pub(super) PathBuf);

impl IsolatedRun {
    pub(super) fn create() -> Result<Self, String> {
        let parent = app_support_dir()?.join("pi-sandbox").join("_isolated_runs");
        fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
        let path = parent.join(Uuid::new_v4().to_string());
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&path).map_err(|e| e.to_string())?;
        Ok(Self(path))
    }
}

impl Drop for IsolatedRun {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn set_pi_credentials(cmd: &mut Command, provider: &str, key: &str) {
    let variable = match provider {
        "anthropic" => "ANTHROPIC_API_KEY",
        "deepseek" => "DEEPSEEK_API_KEY",
        "kimi" | "moonshot" | "moonshotai" => "MOONSHOT_API_KEY",
        "openrouter" => "OPENROUTER_API_KEY",
        "google" => "GEMINI_API_KEY",
        _ => "OPENAI_API_KEY",
    };
    cmd.env(variable, key);
}

pub(super) fn is_local_endpoint(url: &str) -> bool {
    tauri::Url::parse(url).ok().is_some_and(|u| matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
}

fn configure_pi_model(cmd: &mut Command, cfg: &WorkspaceConfig) -> Result<(), String> {
    if cfg.ai_engine != "pi_cli" {
        return Err("当前设置未选择 Pi 引擎，已停止调用".into());
    }
    let provider = cfg.pi_provider.trim();
    let model = cfg.pi_model.trim();
    if !provider.is_empty() && model.is_empty() {
        return Err("指定 Pi 服务商后还需填写模型".into());
    }
    if !model.is_empty() {
        if !provider.is_empty() { cmd.args(["--provider", provider]); }
        cmd.args(["--model", model]);
    } else if !cfg.ai_api_key.trim().is_empty() {
        let model = cfg.ai_model.trim();
        if model.is_empty() || matches!(cfg.ai_provider.as_str(), "custom" | "ollama") {
            return Err("当前接口无法映射至 Pi，请选用直连 API 或配置 Pi 模型".into());
        }
        let provider = if cfg.ai_provider == "kimi" { "moonshotai" } else { &cfg.ai_provider };
        let mapped = if provider == "deepseek" && model == "deepseek-v4-flash" { "deepseek-flash" } else { model };
        cmd.args(["--provider", provider, "--model", mapped]);
    }
    // Never forward one provider's credential to another. With no overrides,
    // explicit Pi mode uses the user's own configured Pi model and login.
    if !cfg.ai_api_key.trim().is_empty() && (model.is_empty() || provider == cfg.ai_provider) {
        set_pi_credentials(cmd, &cfg.ai_provider, cfg.ai_api_key.trim());
    }
    Ok(())
}

fn pi_command(binary: &Path, run: &IsolatedRun, case: Option<&Path>) -> Result<Command, String> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("缺少用户目录")?);
    pi_command_in(binary, run, case, home.canonicalize().map_err(|e| e.to_string())?)
}

fn pi_command_in(binary: &Path, run: &IsolatedRun, case: Option<&Path>, home: PathBuf) -> Result<Command, String> {
    let dir = run.0.canonicalize().map_err(|e| e.to_string())?;
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    // Deny writes outside this invocation and reads of private user files.
    // The managed CLI needs its runtime, auth, settings and MCP definitions.
    let mut profile = String::from(r#"(version 1)
        (allow default)
        (deny file-write*)
        (deny file-read-data (subpath (param "HOME")))
        (allow file-read-data (subpath (param "PI")) (subpath (param "NODE")))"#);
    let agent = home.join(".pi/agent");
    for (key, path) in [("HOME", &home), ("PI", &agent), ("NODE", &home.join(".local/share/pi-node")),
                        ("WORK", &dir)] {
        cmd.arg("-D").arg(format!("{key}={}", path.display()));
    }
    // Permit the selected executables and installed modules, never their whole home prefix.
    let mut path = enriched_macos_path();
    if let Some(bin) = binary.parent().filter(|dir| dir.starts_with(home.join(".nvm/versions/node"))
        && super::pi_paths::executable(&dir.join("node"))) {
        path = format!("{}:{path}", bin.display());
    }
    let node = std::env::split_paths(&path)
        .map(|p| p.join("node")).find(|p| super::pi_paths::executable(p));
    for (index, exe) in std::iter::once(binary).chain(node.as_deref()).enumerate() {
        let actual = exe.canonicalize().map_err(|e| e.to_string())?;
        for (kind, path) in [("BIN", exe), ("REAL", actual.as_path())] {
            cmd.arg("-D").arg(format!("{kind}{index}={}", path.display()));
            profile.push_str(&format!("\n(allow file-read-data (literal (param \"{kind}{index}\")))"));
        }
        for (i, dir) in super::pi_paths::runtime_paths(&home, exe, &actual).iter().enumerate() {
            let key = format!("RUNTIME{index}_{i}");
            cmd.arg("-D").arg(format!("{key}={}", dir.display()));
            profile.push_str(&format!("\n(allow file-read-data (subpath (param \"{key}\")))"));
        }
    }
    if let Some(path) = case {
        cmd.arg("-D").arg(format!("CASE={}", path.canonicalize().map_err(|e| e.to_string())?.display()));
        profile.push_str(r#"
        (deny file-read-data (subpath (param "CASE")))"#);
    }
    profile.push_str(r#"
        (allow file-read-data file-write* (subpath (param "WORK")) (literal "/dev/null"))"#);
    cmd.args(["-p", &profile]).arg(binary).current_dir(&dir)
        .env("PATH", path).env("TMPDIR", &dir)
        .args(["--print", "--no-session", "--no-extensions", "--no-context-files", "--no-skills"]);
    Ok(cmd)
}

fn pi_output(cmd: &mut Command, run: &IsolatedRun) -> Result<std::process::Output, String> {
    use std::os::unix::process::CommandExt;
    let out = run.0.join("stdout");
    let err = run.0.join("stderr");
    let mut child = cmd.process_group(0).stdin(Stdio::null())
        .stdout(fs::File::create_new(&out).map_err(|e| e.to_string())?)
        .stderr(fs::File::create_new(&err).map_err(|e| e.to_string())?)
        .spawn().map_err(|e| format!("启动隔离代理失败：{e}"))?;
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Ok(std::process::Output { status, stdout: fs::read(out).map_err(|e| e.to_string())?,
                stderr: fs::read(err).map_err(|e| e.to_string())? });
        }
        if started.elapsed().as_secs() >= 300 {
            let _ = Command::new("/bin/kill").args(["-KILL", "--", &format!("-{}", child.id())]).status();
            let _ = child.kill();
            let _ = child.wait();
            return Err("Pi 执行超时，已停止本轮任务".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(80));
    }
}

fn call_full_agent_runtime(
    case_path: &str, cfg: &WorkspaceConfig, system_prompt: &str, user_prompt: &str,
) -> Result<(String, Option<GeneratedDocFile>), String> {
    let pi = find_pi_binary().ok_or("未检测到本机 Pi")?;
    let base = expand_tilde(case_path).canonicalize().map_err(|e| e.to_string())?;
    let run = IsolatedRun::create()?;
    let mut cmd = pi_command(&pi, &run, Some(&base))?;
    let sys_prompt_file = run.0.join("system.txt");
    let user_prompt_file = run.0.join("question.txt");
    fs::write(&sys_prompt_file, system_prompt).map_err(|e| e.to_string())?;
    fs::write(&user_prompt_file, user_prompt).map_err(|e| e.to_string())?;
    let at_prompt_arg = format!("@{}", user_prompt_file.display());
    cmd.args(["--no-builtin-tools", "--tools", "mcp__yuandian*,mcp__pkulaw*", "--append-system-prompt"])
        .arg(&sys_prompt_file);

    configure_pi_model(&mut cmd, cfg)?;

    cmd.arg("--")
        .arg(&at_prompt_arg)
        .arg("请严格依据上述已附带的本案材料与律师提问直接作答。");

    let out = pi_output(&mut cmd, &run)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("完整代理执行失败: {}", stderr.chars().take(240).collect::<String>()));
    }
    let answer = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if answer.is_empty() {
        return Err("完整代理返回为空".into());
    }

    Ok((answer, None))
}

#[tauri::command]
pub fn get_pi_runtime_status() -> PiRuntimeStatus {
    match find_pi_binary() {
        Some(p) => PiRuntimeStatus {
            available: true,
            binary_path: p.to_string_lossy().to_string(),
            sandbox_mode: "独立临时工作目录 · 禁止直访案卷原件".into(),
        },
        None => PiRuntimeStatus {
            available: false,
            binary_path: String::new(),
            sandbox_mode: "离线本地 Markdown 核验模式".into(),
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PiQueryReq {
    #[serde(default)]
    pub self_case_numbers: Vec<String>,
    pub case_id: String,
    #[serde(default)]
    pub case_path: Option<String>,
    pub query: String,
    #[serde(default)]
    pub context_prefix: String,
    pub scope: String, // "doc" | "case"
    pub active_rel_path: Option<String>,
    #[serde(default)]
    pub mentioned_rel_paths: Vec<String>,
    #[serde(default)]
    pub allow_pi_cli: bool,
    #[serde(default)]
    pub read_only_analysis: bool,
    #[serde(default)]
    pub prior_turns: Vec<String>,
    #[serde(default)]
    pub stream_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PiCite {
    pub label: String,
    pub rel_path: String,
    pub para_index: usize,
    #[serde(default)]
    pub page: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedDocFile {
    pub path: String,
    pub name: String,
    pub rel_path: String,
    #[serde(default)]
    pub format_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PiQueryResult {
    pub trace: String,
    pub verified_text: String,
    pub cites: Vec<PiCite>,
    pub unverified_hint: Option<String>,
    pub engine: String, // "api:<model>" | "pi_cli" | "full_agent" | "local_index" | "needs_config"
    #[serde(default)]
    pub needs_config: bool,
    #[serde(default)]
    pub generated_file: Option<GeneratedDocFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub message: String,
    pub latency_ms: u64,
}

pub(super) use crate::m2::IndexedDocRecord as StoredDoc;

pub(super) fn call_llm_via_curl(
    provider: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let clean_base = base_url.trim().trim_end_matches('/');
    if clean_base.is_empty() {
        return Err("API Base URL 不能为空".into());
    }
    let clean_model = model.trim();
    if clean_model.is_empty() {
        return Err("模型名称不能为空".into());
    }

    let is_anthropic = provider == "anthropic" || clean_base.contains("anthropic.com");
    let endpoint = if is_anthropic {
        if clean_base.ends_with("/messages") {
            clean_base.to_string()
        } else {
            format!("{}/messages", clean_base)
        }
    } else if clean_base.ends_with("/chat/completions") {
        clean_base.to_string()
    } else {
        format!("{}/chat/completions", clean_base)
    };

    let payload = if is_anthropic {
        serde_json::json!({
            "model": clean_model,
            "max_tokens": 4096,
            "system": system_prompt,
            "messages": [
                { "role": "user", "content": user_prompt }
            ]
        })
    } else {
        serde_json::json!({
            "model": clean_model,
            "temperature": 0.2,
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt }
            ]
        })
    };

    validate_http(base_url, api_key)?;
    validate_http(&endpoint, api_key)?;
    let run = IsolatedRun::create()?;
    let tmp_dir = &run.0;
    let req_id = Uuid::new_v4().to_string();
    let body_path = tmp_dir.join(format!("body_{}.json", req_id));
    let cfg_path = tmp_dir.join(format!("cfg_{}.txt", req_id));

    crate::m2::atomic_write_text(&body_path, &serde_json::to_string(&payload).map_err(|e| e.to_string())?)
        .map_err(|e| format!("写入请求载荷失败: {e}"))?;

    // Pass API key via private curl config file (-K) so it NEVER appears in process args or logs
    let mut cfg_lines = vec![
        format!("url = \"{}\"", endpoint.replace('"', "\\\"")),
        "request = \"POST\"".to_string(),
        "header = \"Content-Type: application/json\"".to_string(),
    ];
    let key_trimmed = api_key.trim();
    if !key_trimmed.is_empty() {
        let escaped_key = key_trimmed.replace('\\', "\\\\").replace('"', "\\\"");
        if is_anthropic {
            cfg_lines.push(format!("header = \"x-api-key: {}\"", escaped_key));
            cfg_lines.push("header = \"anthropic-version: 2023-06-01\"".to_string());
        } else {
            cfg_lines.push(format!("header = \"Authorization: Bearer {}\"", escaped_key));
        }
    } else if is_anthropic {
        let _ = fs::remove_file(&body_path);
        return Err("Claude (Anthropic) 接口需要配置 API Key".into());
    }
    crate::m2::atomic_write_text(&cfg_path, &cfg_lines.join("\n")).map_err(|e| format!("写入请求配置失败: {e}"))?;

    let out = Command::new("/usr/bin/curl").args(["-q", "--globoff"])
        .args(["--silent", "--show-error", "--connect-timeout", "20", "--max-time", "300", "-w", "\n__HTTP_CODE__:%{http_code}"])
        .arg("-K")
        .arg(&cfg_path)
        .arg("--data-binary")
        .arg(format!("@{}", body_path.display()))
        .output();

    // Always clean up temp files immediately
    let _ = fs::remove_file(&body_path);
    let _ = fs::remove_file(&cfg_path);

    let out = out.map_err(|e| format!("调用网络请求失败: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("连接模型服务失败：{}", stderr));
    }

    let raw = String::from_utf8_lossy(&out.stdout).to_string();
    let (resp_body, http_code) = match raw.rsplit_once("\n__HTTP_CODE__:") {
        Some((b, c)) => (b.trim(), c.trim().parse::<u16>().unwrap_or(0)),
        None => (raw.trim(), 200),
    };

    if http_code >= 400 {
        let err_msg = serde_json::from_str::<serde_json::Value>(resp_body)
            .ok()
            .and_then(|v| {
                v.get("error")
                    .and_then(|e| e.get("message").or(Some(e)))
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| resp_body.chars().take(240).collect());
        return Err(format!("模型接口返回错误（HTTP {}）：{}", http_code, err_msg));
    }

    parse_model_response(resp_body, is_anthropic)
}

pub(super) fn parse_model_response(resp_body: &str, is_anthropic: bool) -> Result<String, String> {
    let parsed: serde_json::Value = serde_json::from_str(resp_body)
        .map_err(|e| format!("解析模型响应 JSON 失败: {e}"))?;

    if let Some(error) = model_response_error(&parsed) {
        return Err(error);
    }
    super::model_output::check_stop(&parsed)?;
    let text = if is_anthropic {
        parsed
            .get("content")
            .and_then(|c| c.as_array())
            .and_then(|arr| {
                let parts: Vec<&str> = arr
                    .iter()
                    .filter_map(|item| item.get("text").and_then(|t| t.as_str()))
                    .collect();
                if parts.is_empty() {
                    None
                } else {
                    Some(parts.join("\n"))
                }
            })
    } else {
        parsed
            .get("choices")
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|first| first.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_str())
            .map(|s| s.to_string())
    };

    match text {
        Some(t) if !t.trim().is_empty() => Ok(t.trim().to_string()),
        _ => Err("模型返回为空，请检查模型名称与配额".into()),
    }
}

/// Real-time SSE streaming LLM call (OpenAI-compatible + Anthropic Claude).
/// Preview only in the requesting webview. The returned text still requires review.
#[allow(clippy::too_many_arguments)]
pub(super) fn call_llm_via_curl_stream(
    channel: Option<&Channel<String>>,
    redline: bool,
    stream_id: Option<&str>,
    provider: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    max_tokens: Option<u32>,
) -> Result<String, String> {
    let Some(_) = stream_id.filter(|s| !s.trim().is_empty()) else {
        return call_llm_via_curl(provider, base_url, api_key, model, system_prompt, user_prompt);
    };

    let clean_base = base_url.trim().trim_end_matches('/');
    if clean_base.is_empty() {
        return Err("API Base URL 不能为空".into());
    }
    let clean_model = model.trim();
    if clean_model.is_empty() {
        return Err("模型名称不能为空".into());
    }

    let is_anthropic = provider == "anthropic" || clean_base.contains("anthropic.com");
    let endpoint = if is_anthropic {
        if clean_base.ends_with("/messages") {
            clean_base.to_string()
        } else {
            format!("{}/messages", clean_base)
        }
    } else if clean_base.ends_with("/chat/completions") {
        clean_base.to_string()
    } else {
        format!("{}/chat/completions", clean_base)
    };

    let payload = if is_anthropic {
        serde_json::json!({
            "model": clean_model,
            "max_tokens": max_tokens.unwrap_or(4096),
            "stream": true,
            "system": system_prompt,
            "messages": [
                { "role": "user", "content": user_prompt }
            ]
        })
    } else {
        let mut obj = serde_json::json!({
            "model": clean_model,
            "temperature": 0.2,
            "stream": true,
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt }
            ]
        });
        if let Some(mt) = max_tokens {
            obj["max_tokens"] = serde_json::json!(mt);
        }
        obj
    };

    validate_http(base_url, api_key)?;
    validate_http(&endpoint, api_key)?;
    let run = IsolatedRun::create()?;
    let tmp_dir = &run.0;
    let req_id = Uuid::new_v4().to_string();
    let body_path = tmp_dir.join(format!("sbody_{}.json", req_id));
    let cfg_path = tmp_dir.join(format!("scfg_{}.txt", req_id));

    crate::m2::atomic_write_text(&body_path, &serde_json::to_string(&payload).map_err(|e| e.to_string())?)
        .map_err(|e| format!("写入流式请求载荷失败: {e}"))?;

    let mut cfg_lines = vec![
        format!("url = \"{}\"", endpoint.replace('"', "\\\"")),
        "request = \"POST\"".to_string(),
        "header = \"Content-Type: application/json\"".to_string(),
        "header = \"Accept: text/event-stream\"".to_string(),
    ];
    let key_trimmed = api_key.trim();
    if !key_trimmed.is_empty() {
        let escaped_key = key_trimmed.replace('\\', "\\\\").replace('"', "\\\"");
        if is_anthropic {
            cfg_lines.push(format!("header = \"x-api-key: {}\"", escaped_key));
            cfg_lines.push("header = \"anthropic-version: 2023-06-01\"".to_string());
        } else {
            cfg_lines.push(format!("header = \"Authorization: Bearer {}\"", escaped_key));
        }
    } else if is_anthropic {
        let _ = fs::remove_file(&body_path);
        return Err("Claude (Anthropic) 接口需要配置 API Key".into());
    }
    crate::m2::atomic_write_text(&cfg_path, &cfg_lines.join("\n")).map_err(|e| format!("写入流式配置失败: {e}"))?;

    let mut child = Command::new("/usr/bin/curl").args(["-q", "--globoff"])
        .args(["--no-buffer", "--fail", "--silent", "--show-error", "--connect-timeout", "20", "--max-time", "300"])
        .arg("-K")
        .arg(&cfg_path)
        .arg("--data-binary")
        .arg(format!("@{}", body_path.display()))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let _ = fs::remove_file(&body_path);
            let _ = fs::remove_file(&cfg_path);
            format!("启动流式请求失败: {e}")
        })?;

    let mut stream = super::model_output::Stream::default();
    let read: Result<(), String> = if let Some(stdout) = child.stdout.take() {
        BufReader::new(stdout).lines().try_for_each(|line| {
            stream.line(&line.map_err(|e| format!("读取模型响应失败：{e}"))?, is_anthropic)?;
            if let Some(target) = channel {
                let delta = stream.preview_delta(redline);
                if !delta.is_empty() {
                    // A closed preview must not cancel processing of a valid answer.
                    let _ = target.send(delta.to_owned());
                }
            }
            Ok(())
        })
    } else {
        Err("无法读取模型响应".into())
    };
    if read.is_err() { let _ = child.kill(); }
    let status = child.wait();
    let _ = fs::remove_file(&body_path);
    let _ = fs::remove_file(&cfg_path);
    read?;
    stream.finish(status.is_ok_and(|s| s.success()), is_anthropic)
}

pub(super) fn call_pi_cli_isolated(
    case: Option<&Path>,
    cfg: &WorkspaceConfig,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let pi_bin = find_pi_binary().ok_or_else(|| "未检测到本机原版 Pi（~/.pi/agent/bin/pi）".to_string())?;
    let run = IsolatedRun::create()?;
    let system_file = run.0.join("system.txt");
    let prompt_file = run.0.join("question.txt");
    fs::write(&system_file, system_prompt).map_err(|e| e.to_string())?;
    fs::write(&prompt_file, user_prompt).map_err(|e| e.to_string())?;
    let mut cmd = pi_command(&pi_bin, &run, case)?;
    cmd.args(["--no-tools", "--no-mcp", "--system-prompt"]).arg(system_file);

    configure_pi_model(&mut cmd, cfg)?;

    cmd.arg("--").arg(format!("@{}", prompt_file.display())).arg("请按附件中的问题作答。");
    let out = pi_output(&mut cmd, &run)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!(
            "原版 Pi 执行失败：{}",
            if stderr.is_empty() {
                "请确认本机 pi 已通过 pi auth 登录或在设置中填写 API Key".to_string()
            } else {
                stderr.chars().take(240).collect()
            }
        ));
    }
    let answer = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if answer.is_empty() {
        return Err("原版 Pi 返回为空".into());
    }
    Ok(answer)
}

#[tauri::command]
pub async fn test_ai_connection(config: WorkspaceConfig) -> Result<AiTestResult, String> {
    tauri::async_runtime::spawn_blocking(move || test_ai_connection_inner(config))
        .await
        .map_err(|e| format!("连通性测试任务异常: {e}"))?
}

fn test_ai_connection_inner(config: WorkspaceConfig) -> Result<AiTestResult, String> {
    let start = Instant::now();
    match config.ai_engine.as_str() {
        "offline" => Ok(AiTestResult {
            ok: true,
            message: "纯离线本地 Markdown 核验模式已就绪（零网络请求）".into(),
            latency_ms: start.elapsed().as_millis() as u64,
        }),
        "pi_cli" => match call_pi_cli_isolated(
            None,
            &config,
            "你是连通性测试助手。",
            "请仅回复四个字：连接正常",
        ) {
            Ok(reply) => Ok(AiTestResult {
                ok: true,
                message: format!("原版 Pi 隔离沙箱连通成功：{}", reply.chars().take(60).collect::<String>()),
                latency_ms: start.elapsed().as_millis() as u64,
            }),
            Err(e) => Ok(AiTestResult {
                ok: false,
                message: e,
                latency_ms: start.elapsed().as_millis() as u64,
            }),
        },
        _ => match call_llm_via_curl(
            &config.ai_provider,
            &config.ai_base_url,
            &config.ai_api_key,
            &config.ai_model,
            "你是连通性测试助手。",
            "请仅回复四个字：连接正常",
        ) {
            Ok(reply) => Ok(AiTestResult {
                ok: true,
                message: format!(
                    "模型 {} 连通成功：{}",
                    config.ai_model,
                    reply.chars().take(60).collect::<String>()
                ),
                latency_ms: start.elapsed().as_millis() as u64,
            }),
            Err(e) => Ok(AiTestResult {
                ok: false,
                message: e,
                latency_ms: start.elapsed().as_millis() as u64,
            }),
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelListResult {
    pub ok: bool,
    pub source: String, // "live" | "error"
    pub models: Vec<crate::AiModelOption>,
    pub message: String,
}

fn is_chat_capable_model_id(id: &str) -> bool {
    let lower = id.to_lowercase();
    if lower.is_empty() {
        return false;
    }
    for blocked in [
        "embedding",
        "embed-",
        "text-embedding",
        "whisper",
        "tts-",
        "dall-e",
        "moderation",
        "babbage",
        "davinci-002",
        "rerank",
        "omni-moderation",
        "realtime",
        "transcribe",
        "image-",
        "sora",
    ] {
        if lower.contains(blocked) {
            return false;
        }
    }
    true
}

fn extract_context_tokens_from_json(item: &serde_json::Value) -> Option<usize> {
    for key in [
        "context_length",
        "context_window",
        "max_context_tokens",
        "max_input_tokens",
        "input_token_limit",
        "max_model_len",
    ] {
        if let Some(n) = item.get(key).and_then(|v| v.as_u64()) {
            if n >= 4096 {
                return Some(n as usize);
            }
        }
    }
    None
}

fn list_ai_models_inner(config: WorkspaceConfig) -> Result<AiModelListResult, String> {
    if config.ai_engine == "offline" { return Err("纯离线模式下不联网获取模型".into()); }
    validate_http(&config.ai_base_url, &config.ai_api_key)?;
    let provider = config.ai_provider.trim().to_lowercase();
    let base_raw = config.ai_base_url.trim().trim_end_matches('/');
    if base_raw.is_empty() {
        return Ok(AiModelListResult {
            ok: false,
            source: "error".into(),
            models: vec![],
            message: "请先填写接口路径（Base URL）".into(),
        });
    }
    let key = config.ai_api_key.trim();
    let is_ollama = provider == "ollama" || base_raw.contains("11434");

    // 1. Ollama native /api/tags first (gives locally pulled models immediately without API key)
    if is_ollama {
        let origin = base_raw.strip_suffix("/v1").unwrap_or(base_raw);
        let tags_url = format!("{}/api/tags", origin);
        if let Ok(out) = Command::new("/usr/bin/curl")
            .args(["-q", "--globoff", "-sS", "--connect-timeout", "5", "--max-time", "10", "--", &tags_url])
            .output()
        {
            if out.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(arr) = val.get("models").and_then(|m| m.as_array()) {
                        let mut list = Vec::new();
                        for m in arr {
                            let id = m
                                .get("name")
                                .or_else(|| m.get("model"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            if !id.is_empty() && is_chat_capable_model_id(&id) {
                                list.push(crate::AiModelOption {
                                    label: id.clone(),
                                    id,
                                    context_tokens: extract_context_tokens_from_json(m),
                                });
                            }
                        }
                        if !list.is_empty() {
                            return Ok(AiModelListResult {
                                ok: true,
                                source: "live".into(),
                                message: format!("已从本地 Ollama 读取 {} 个可用模型", list.len()),
                                models: list,
                            });
                        }
                    }
                }
            }
        }
    }

    // 2. Standard /models endpoint (OpenAI, DeepSeek, Kimi, Anthropic, OpenRouter, etc.)
    let models_url = if base_raw.ends_with("/models") {
        base_raw.to_string()
    } else {
        format!("{}/models", base_raw)
    };
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.args(["-q", "--globoff"]);
    cmd.args([
        "-sS",
        "--connect-timeout",
        "8",
        "--max-time",
        "15",
        "-H",
        "Accept: application/json",
    ]);
    let header = if provider == "anthropic" {
        cmd.args(["-H", "anthropic-version: 2023-06-01"]);
        "x-api-key: "
    } else {
        "Authorization: Bearer "
    };
    if key.contains(['\r', '\n']) { return Err("API 密钥格式异常".into()); }
    cmd.args(["-H", "@-", "--"]).arg(&models_url);
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("拉取模型列表失败: {e}"))?;
    if let Some(mut input) = child.stdin.take() {
        use std::io::Write;
        if !key.is_empty() {
            writeln!(input, "{header}{key}").map_err(|e| e.to_string())?;
        }
    }
    let out = child.wait_with_output().map_err(|e| format!("拉取模型列表失败: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Ok(AiModelListResult {
            ok: false,
            source: "error".into(),
            models: vec![],
            message: format!("无法连接模型列表接口：{stderr}"),
        });
    }
    let parsed: serde_json::Value = match serde_json::from_slice(&out.stdout) {
        Ok(v) => v,
        Err(_) => {
            return Ok(AiModelListResult {
                ok: false,
                source: "error".into(),
                models: vec![],
                message: "接口未返回标准 JSON 模型列表（可手动填写模型名）".into(),
            });
        }
    };
    if let Some(err_obj) = parsed.get("error") {
        let emsg = err_obj
            .get("message")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| err_obj.to_string());
        return Ok(AiModelListResult {
            ok: false,
            source: "error".into(),
            models: vec![],
            message: format!("接口鉴权或请求返回错误：{emsg}"),
        });
    }
    let arr_opt = parsed
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| parsed.get("models").and_then(|v| v.as_array()))
        .or_else(|| parsed.as_array());
    let Some(arr) = arr_opt else {
        return Ok(AiModelListResult {
            ok: false,
            source: "error".into(),
            models: vec![],
            message: "未在接口响应中解析到模型列表（可手动填写模型名）".into(),
        });
    };

    let mut seen = std::collections::HashSet::new();
    let mut models = Vec::new();
    for item in arr {
        let id = item
            .get("id")
            .or_else(|| item.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() || !is_chat_capable_model_id(&id) || !seen.insert(id.clone()) {
            continue;
        }
        let display = item
            .get("display_name")
            .or_else(|| item.get("name"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != &id)
            .map(|d| format!("{id}（{d}）"))
            .unwrap_or_else(|| id.clone());
        models.push(crate::AiModelOption {
            id,
            label: display,
            context_tokens: extract_context_tokens_from_json(item),
        });
    }
    models.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(AiModelListResult {
        ok: !models.is_empty(),
        source: if models.is_empty() { "error".into() } else { "live".into() },
        message: if models.is_empty() {
            "接口返回的可用对话模型为空".into()
        } else {
            format!("已自动识别 {} 个可用模型", models.len())
        },
        models,
    })
}

#[tauri::command]
pub async fn list_ai_models(config: WorkspaceConfig) -> Result<AiModelListResult, String> {
    tauri::async_runtime::spawn_blocking(move || list_ai_models_inner(config))
        .await
        .map_err(|e| format!("拉取模型列表异常: {e}"))?
}

struct ContextBuildResult {
    text: String,
    truncated_files: Vec<String>,
    omitted_files: Vec<String>,
    total_case_chars: usize,
    budget_chars: usize,
}

fn build_full_case_context(
    case_path: Option<&str>,
    all_docs: &[StoredDoc],
    scope: &str,
    active_rel_path: Option<&str>,
    mentioned_rel_paths: &[String],
    matched: &[(usize, String, String, usize, String)],
    budget_chars: usize,
) -> ContextBuildResult {
    let total_budget = budget_chars.clamp(20_000, 1_200_000);
    let mut sections: Vec<String> = Vec::new();
    let mut truncated_files: Vec<String> = Vec::new();
    let mut omitted_files: Vec<String> = Vec::new();

    let total_case_chars: usize = all_docs
        .iter()
        .map(|d| d.paragraphs.iter().map(|p| p.chars().count()).sum::<usize>())
        .sum();

    // Hearing requests carry their own role and question. Only include the
    // matched passages. Paragraph numbers must never be presented as pages.
    if scope == "hearing_fast" {
        let passages = matched.iter().take(3).map(|(_, rel, _, idx, excerpt)| {
            let location = crate::m2::paragraph_page(excerpt)
                .map(|n| format!("第{n}页")).unwrap_or_else(|| format!("第{}段", idx + 1));
            format!("《{rel}》{location}\n{excerpt}")
        }).collect::<Vec<_>>();
        let text = if passages.is_empty() {
            "本案索引中未找到与发问直接相关的原文。不得补造事实、证据或页码，无法确定时请建议核对。".to_owned()
        } else {
            format!("【本案索引节选，须核对原件】\n{}", passages.join("\n"))
        };
        return ContextBuildResult {
            text, truncated_files: vec![], omitted_files: vec![], total_case_chars, budget_chars: 6000,
        };
    }

    // 1. Case AGENTS.md metadata if present
    if let Some(cp) = case_path {
        let agents_md = expand_tilde(cp).join("AGENTS.md");
        if let Ok(raw) = fs::read_to_string(&agents_md) {
            let trimmed: String = raw.trim().chars().take(2500).collect();
            if !trimmed.is_empty() {
                sections.push(format!("【案件基本概况（AGENTS.md）】\n{}", trimmed));
            }
        }
    }

    // 2. Complete file inventory so AI always knows every single document in the case
    let inventory: Vec<String> = all_docs
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let st = match d.status.as_str() {
                "pending_local_ocr" => "待OCR",
                "ocr_empty" => "未识别到文字待核",
                "ocr_failed" => "OCR失败待核",
                "non_ocr_media" => "音视频/非文本附件",
                _ => "已同步Markdown",
            };
            format!("{}. {} [{} · {}段]", i + 1, d.rel_path, st, d.paragraphs.len())
        })
        .collect();
    if !inventory.is_empty() {
        sections.push(format!(
            "【本案材料清单（共 {} 份）】\n{}",
            all_docs.len(),
            inventory.join("\n")
        ));
    }

    let mut used = 0usize;
    let mut included_rels: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut content_blocks: Vec<String> = Vec::new();

    // Priority 0: Explicitly @-mentioned or dragged-in files get FULL-TEXT priority
    for rel in mentioned_rel_paths {
        if let Some(doc) = all_docs.iter().find(|d| &d.rel_path == rel) {
            included_rels.insert(doc.rel_path.clone());
            let full_text = doc.paragraphs.join("\n\n");
            let full_len = full_text.chars().count();
            if used >= total_budget {
                omitted_files.push(doc.file_name.clone());
                continue;
            }
            let take_len = full_len.min(total_budget - used);
            let excerpt: String = full_text.chars().take(take_len).collect();
            if full_len > take_len {
                truncated_files.push(doc.file_name.clone());
            }
            used += take_len;
            content_blocks.push(format!(
                "### 律师重点指定的文档：《{}》（{}）\n{}",
                doc.file_name, doc.rel_path, excerpt
            ));
        }
    }

    // Priority 1: Active document in single-doc mode (full text!)
    if scope == "doc" {
        if let Some(active) = active_rel_path {
            if !included_rels.contains(active) {
                if let Some(doc) = all_docs.iter().find(|d| d.rel_path == active) {
                    included_rels.insert(doc.rel_path.clone());
                    let full_text = doc.paragraphs.join("\n\n");
                    let full_len = full_text.chars().count();
                    let take_len = full_len.min(total_budget.saturating_sub(used));
                    let excerpt: String = full_text.chars().take(take_len).collect();
                    if full_len > take_len {
                        truncated_files.push(doc.file_name.clone());
                    }
                    used += take_len;
                    content_blocks.push(format!(
                        "### 当前正在阅览文档：《{}》（{}）\n{}",
                        doc.file_name, doc.rel_path, excerpt
                    ));
                }
            }
        }
    }

    // Priority 2: Include ALL indexed files in full (in case mode) without artificial per-doc cap!
    if scope != "doc" {
        let remaining_docs: Vec<&StoredDoc> = all_docs
            .iter()
            .filter(|d| !d.paragraphs.is_empty() && !included_rels.contains(&d.rel_path))
            .collect();

        for doc in remaining_docs {
            let body = doc.paragraphs.join("\n");
            let body_len = body.chars().count();
            if used >= total_budget {
                omitted_files.push(doc.file_name.clone());
                continue;
            }
            let avail = total_budget - used;
            if body_len <= avail {
                used += body_len;
                content_blocks.push(format!(
                    "### 《{}》（{}）\n{}",
                    doc.file_name, doc.rel_path, body
                ));
            } else {
                let excerpt: String = body.chars().take(avail).collect();
                used += avail;
                truncated_files.push(doc.file_name.clone());
                content_blocks.push(format!(
                    "### 《{}》（{}）\n{}\n…（此文件后文超出当前上下文上限，已向律师显式告警）",
                    doc.file_name, doc.rel_path, excerpt
                ));
            }
        }
    } else if !matched.is_empty() && used < total_budget {
        let mut hit_lines = Vec::new();
        for (_, _, fname, pi, para) in matched {
            hit_lines.push(format!("- [《{}》P{}] {}", fname, pi + 1, para));
        }
        let block = format!("### 其他关联材料命中原文\n{}", hit_lines.join("\n"));
        content_blocks.push(block);
    }

    if !content_blocks.is_empty() {
        sections.push(format!("【案卷材料全文】\n{}", content_blocks.join("\n\n")));
    }

    ContextBuildResult {
        text: sections.join("\n\n"),
        truncated_files,
        omitted_files,
        total_case_chars,
        budget_chars: total_budget,
    }
}

#[tauri::command]
pub async fn run_pi_query(
    webview: tauri::Webview, req: PiQueryReq, on_delta: Option<JavaScriptChannelId>,
) -> Result<PiQueryResult, String> {
    let channel = on_delta.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || run_pi_query_inner(channel.as_ref(), req))
        .await
        .map_err(|e| format!("Pi 对话任务异常: {e}"))?
}

fn configuration_gap(cfg: &WorkspaceConfig, allow_pi: bool, pi_installed: impl FnOnce() -> bool) -> Option<&'static str> {
    match cfg.ai_engine.as_str() {
        "offline" => None,
        "pi_cli" if !allow_pi => Some("当前任务未启用 Pi，请检查 AI 模型设置。"),
        "pi_cli" => (!pi_installed()).then_some("未检测到本机 Pi，请安装 Pi 或在「设置 → AI 模型」中切换引擎。"),
        "api" if !cfg.ai_api_key.trim().is_empty() || is_local_endpoint(&cfg.ai_base_url) => None,
        _ => Some("请在「设置 → AI 模型」中配置所选接口的地址和 API Key。"),
    }
}

fn run_pi_query_inner(channel: Option<&Channel<String>>, req: PiQueryReq) -> Result<PiQueryResult, String> {
    let cfg = load_workspace_config_inner();
    let all_docs = crate::m2::load_indexed_docs(&req.case_id)?;

    let indexed_doc_count = all_docs.iter().filter(|d| !d.paragraphs.is_empty()).count();
    let pending_ocr_count = all_docs
        .iter()
        .filter(|d| d.status == "pending_local_ocr")
        .count();
    let empty_ocr_count = all_docs
        .iter()
        .filter(|d| d.status == "ocr_empty")
        .count();
    let failed_ocr_count = all_docs
        .iter()
        .filter(|d| d.status == "ocr_failed")
        .count();
    let mut incomplete_parts: Vec<String> = Vec::new();
    if pending_ocr_count > 0 {
        incomplete_parts.push(format!("{} 份待本机 OCR", pending_ocr_count));
    }
    if empty_ocr_count > 0 {
        incomplete_parts.push(format!("{} 份未识别到文字待核", empty_ocr_count));
    }
    if failed_ocr_count > 0 {
        incomplete_parts.push(format!("{} 份 OCR 失败待核", failed_ocr_count));
    }
    let ocr_incomplete_hint = if !incomplete_parts.is_empty() {
        Some(format!(
            "本案尚有扫描件未纳入正文（{}），以上回答仅基于已识别的 {} 份材料，请先完成识别或核验原件后再作全案综合判断。",
            incomplete_parts.join("、"),
            indexed_doc_count
        ))
    } else {
        None
    };

    let search_docs: Vec<&StoredDoc> = if req.scope == "doc" {
        if let Some(ref active) = req.active_rel_path {
            all_docs.iter().filter(|d| &d.rel_path == active).collect()
        } else {
            all_docs.iter().collect()
        }
    } else {
        all_docs.iter().collect()
    };

    // Score paragraphs against query tokens for clickable citations
    let q_terms: Vec<String> = req
        .query
        .split(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '，' | '。' | '？' | '！' | '、' | '的' | '与' | '和' | '请' | '帮' | '我' | '吗' | '呢'
                )
        })
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.chars().count() >= 2)
        .collect();

    let mut matched: Vec<(usize, String, String, usize, String)> = Vec::new();
    if req.scope == "hearing_fast" {
        for hit in super::hearing_sources::for_reply(&all_docs, &req.query) {
            let excerpt = match hit.page {
                Some(n) => format!("[第{n}页] {}", hit.snippet),
                None => hit.snippet,
            };
            matched.push((1, hit.rel_path, hit.file_name, hit.para_index, excerpt));
        }
    }
    for doc in search_docs.iter().filter(|_| req.scope != "hearing_fast") {
        for (pi, para) in doc.paragraphs.iter().enumerate() {
            let lower = para.to_lowercase();
            let mut score = 0usize;
            for t in &q_terms {
                if lower.contains(t) {
                    score += 1;
                }
            }
            if score > 0 {
                matched.push((
                    score,
                    doc.rel_path.clone(),
                    doc.file_name.clone(),
                    pi,
                    para.clone(),
                ));
            }
        }
    }
    matched.sort_by(|a, b| b.0.cmp(&a.0));
    matched.truncate(6);

    let cites: Vec<PiCite> = matched
        .iter()
        .take(5)
        .map(|(_, rel, fname, pi, para)| {
            let page = crate::m2::paragraph_page(para);
            let location = page.map(|n| format!("第{n}页")).unwrap_or_else(|| format!("第{}段", pi + 1));
            PiCite {
                label: format!("{} · {}", fname, location),
                rel_path: rel.clone(),
                para_index: *pi,
                page,
            }
        })
        .collect();

    // Build full-case Markdown context (zero silent truncation!) + multi-turn history
    let ctx_res = build_full_case_context(
        req.case_path.as_deref(),
        &all_docs,
        &req.scope,
        req.active_rel_path.as_deref(),
        &req.mentioned_rel_paths,
        &matched,
        cfg.context_budget_chars,
    );
    // Background facts can contain document names and action verbs.
    // Only the user's question drives routing, keyword search and output names.
    let case_context = format!("{}{}", req.context_prefix, ctx_res.text);

    // Never silently omit/truncate files: explicitly warn the lawyer with exact filenames!
    let mut hint_parts: Vec<String> = Vec::new();
    if let Some(h) = ocr_incomplete_hint {
        hint_parts.push(h);
    }
    if !ctx_res.omitted_files.is_empty() || !ctx_res.truncated_files.is_empty() {
        let mut missing_list = Vec::new();
        for f in &ctx_res.truncated_files {
            missing_list.push(format!("{}（部分截断）", f));
        }
        for f in &ctx_res.omitted_files {
            missing_list.push(format!("{}（未载入）", f));
        }
        hint_parts.push(format!(
            "【防漏提醒】本案共约 {:.1} 万字，超出当前单次上下文上限（{:.0} 万字），以下 {} 份文件未全文载入：{}。建议用 @ 指定重点核查，或在「设置 → AI 模型」调高上下文上限。",
            ctx_res.total_case_chars as f64 / 10000.0,
            ctx_res.budget_chars as f64 / 10000.0,
            missing_list.len(),
            missing_list.iter().take(6).cloned().collect::<Vec<_>>().join("、")
        ));
    }
    let ocr_incomplete_hint = if hint_parts.is_empty() {
        None
    } else {
        Some(hint_parts.join("\n"))
    };
    let prior_block = if req.prior_turns.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n【本案前序对话记录】\n{}",
            req.prior_turns
                .iter()
                .rev()
                .take(6)
                .rev()
                .cloned()
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    let user_prompt = format!(
        "{}{}\n\n【律师当前提问 / 任务安排】\n{}",
        if case_context.is_empty() {
            "（当前案件尚未同步到可读取的 Markdown 材料，请提示律师先导入文件或完成本机 OCR。）"
        } else {
            case_context.as_str()
        },
        prior_block,
        req.query
    );

    let own_skills_block = build_active_skills_prompt_block();
    let effective_system_prompt = format!(
        "{}{}\n\n【原生文档处理与真修订能力】你所在的Folion工作台具备原生 Word（.docx）文档生成、格式克隆与真修订留痕（Track Changes）能力。不得凭记忆引用外部裁判或法条，无法核实的依据仅提示需核验的事项。严禁说「无法生成 Word 文档」「无法用修订模式修改」「只能输出文本」或「纯文本工作台」。当律师要求起草、生成或参考某个文档格式来写文书时，请直接完整起草正文（首行写明文书标题），系统会自动继承参考文档或默认模板版式生成 .docx 文件并附在回复下方。\n\n【格式要求】请直接输出干净的纯中文段落和常规序号（一、二、/ 1. 2.），绝对不要使用任何 Markdown 标记符号（如 **、##、###、```、--- 等）。",
        cfg.ai_system_prompt.trim(),
        own_skills_block
    );
    let wants_redline = !req.read_only_analysis && query_wants_word_redline(&req.query);
    let wants_word = !req.read_only_analysis && query_wants_word_doc(&req.query);
    let resolved_ref = req.case_path.as_deref().and_then(|cp| {
        // Priority 0: Explicitly @-mentioned or dragged-in .docx
        for rel in &req.mentioned_rel_paths {
            if rel.to_lowercase().ends_with(".docx") {
                let abs = expand_tilde(cp).join(rel);
                if abs.exists() {
                    let fname = abs.file_name().unwrap_or_default().to_string_lossy().to_string();
                    return Some((abs, format!("参照指定《{}》格式", fname)));
                }
            }
        }
        resolve_reference_docx(cp, &req.query, req.active_rel_path.as_deref(), &all_docs, &cfg)
    });
    let effective_engine = cfg.ai_engine.as_str();

    let is_hearing_fast = req.scope == "hearing_fast";


    if let Some(reason) = configuration_gap(&cfg, req.allow_pi_cli || req.read_only_analysis,
        || find_pi_binary().is_some()) {
        return Ok(PiQueryResult {
            trace: format!("已掌握本案 {} 份材料 · 等待配置模型", indexed_doc_count),
            verified_text: reason.into(),
            cites, unverified_hint: None, engine: "needs_config".into(),
            needs_config: true, generated_file: None,
        });
    }

    // Resolve redlines once, after validating the selected engine and before full-agent routing.
    if effective_engine != "offline" && wants_redline {
        if let Some(cp) = req.case_path.as_deref() {
            let mut mentioned: Vec<_> = req.mentioned_rel_paths.iter()
                .filter(|rel| rel.to_lowercase().ends_with(".docx")).collect();
            mentioned.sort_unstable();
            mentioned.dedup();
            let target = match mentioned.as_slice() {
                [] => resolve_redline_target_docx(cp, &req.query, req.active_rel_path.as_deref(), &all_docs)?,
                [rel] => Some((expand_tilde(cp).join(rel), rel.to_string())),
                _ => return Err("请只指定一份待修订的 Word 文档".into()),
            };
            if let Some((target_docx, target_rel)) = target {
                return run_ai_word_redline(
                    channel, req.stream_id.as_deref(), cp,
                    &target_docx,
                    &target_rel,
                    &req.query,
                    &req.self_case_numbers,
                    &case_context,
                    &cfg,
                    cites.clone(),
                    ocr_incomplete_hint.clone(),
                    indexed_doc_count,
                    all_docs.len(),
                );
            }
        }
    }

    // Isolated Pi with a legal research tool allowlist.
    // Fast hearing responses use the selected engine without the full tool agent.
    if !is_hearing_fast
        && !req.read_only_analysis
        && req.allow_pi_cli
        && effective_engine == "pi_cli"
        && cfg.enable_full_agent
    {
        if let Some(cp) = req.case_path.as_deref() {
            match call_full_agent_runtime(cp, &cfg, &effective_system_prompt, &user_prompt) {
                Ok((answer, mut agent_doc)) => {
                    super::model_output::review(&answer, &req.self_case_numbers)?;
                    if agent_doc.is_none() && wants_word && answer.chars().count() >= 60 {
                        let doc_title = derive_doc_title(&answer, &req.query);
                        agent_doc = export_word_draft_to_case_inner(
                            cp,
                            &req.self_case_numbers,
                            &doc_title,
                            &answer,
                            resolved_ref.as_ref().map(|(p, _)| p.as_path()),
                            resolved_ref.as_ref().map(|(_, lbl)| lbl.as_str()),
                        )
                        .ok();
                    }
                    return Ok(PiQueryResult {
                        trace: format!(
                            "隔离代理（仅允许法律检索工具）· 已研读本案 {}/{} 份材料{}",
                            indexed_doc_count,
                            all_docs.len(),
                            if agent_doc.is_some() { " · 已产出 Word 文件" } else { "" }
                        ),
                        verified_text: answer,
                        cites,
                        unverified_hint: ocr_incomplete_hint,
                        engine: "full_agent".into(),
                        needs_config: false,
                        generated_file: agent_doc,
                    });
                }
                Err(err) => return Err(err),
            }
        }
    }

    // Use only the selected engine.
    if effective_engine != "offline" {
        if effective_engine == "api" {
            match call_llm_via_curl_stream(
                channel, false, req.stream_id.as_deref(),
                &cfg.ai_provider,
                &cfg.ai_base_url,
                &cfg.ai_api_key,
                &cfg.ai_model,
                &effective_system_prompt,
                &user_prompt,
                if is_hearing_fast { Some(650) } else { None },
            ) {
                Ok(answer) => {
                    super::model_output::review(&answer, &req.self_case_numbers)?;
                    let gen_file = if wants_word && answer.chars().count() >= 60 {
                        req.case_path.as_deref().and_then(|cp| {
                            let doc_title = derive_doc_title(&answer, &req.query);
                            export_word_draft_to_case_inner(
                                cp,
                                &req.self_case_numbers,
                                &doc_title,
                                &answer,
                                resolved_ref.as_ref().map(|(p, _)| p.as_path()),
                                resolved_ref.as_ref().map(|(_, lbl)| lbl.as_str()),
                            )
                            .ok()
                        })
                    } else {
                        None
                    };
                    let combined_hint = ocr_incomplete_hint.clone();
                    return Ok(PiQueryResult {
                        trace: format!(
                            "直连模型 API · {} · 已研读本案 {}/{} 份材料{}",
                            cfg.ai_model,
                            indexed_doc_count,
                            all_docs.len(),
                            if gen_file.is_some() { " · 已自动生成 Word" } else { "" }
                        ),
                        verified_text: answer,
                        cites,
                        unverified_hint: combined_hint,
                        engine: format!("api:{}", cfg.ai_model),
                        needs_config: false,
                        generated_file: gen_file,
                    });
                }
                Err(err) => return Err(format!("生成未完成：{err}")),
            }
        }

        // Only configured Pi can reach this branch.
        let answer = call_pi_cli_isolated(req.case_path.as_deref().map(expand_tilde).as_deref(), &cfg, &effective_system_prompt, &user_prompt)?;
        super::model_output::review(&answer, &req.self_case_numbers)?;
        let gen_file = if wants_word && answer.chars().count() >= 60 {
            req.case_path.as_deref().and_then(|cp| {
                let doc_title = derive_doc_title(&answer, &req.query);
                export_word_draft_to_case_inner(
                    cp,
                    &req.self_case_numbers,
                    &doc_title,
                    &answer,
                    resolved_ref.as_ref().map(|(p, _)| p.as_path()),
                    resolved_ref.as_ref().map(|(_, lbl)| lbl.as_str()),
                )
                .ok()
            })
        } else {
            None
        };
        return Ok(PiQueryResult {
            trace: format!(
                "AI 助手 · 已研读本案 {}/{} 份材料{}",
                indexed_doc_count,
                all_docs.len(),
                if gen_file.is_some() { " · 已自动生成 Word" } else { "" }
            ),
            verified_text: answer,
            cites,
            unverified_hint: ocr_incomplete_hint,
            engine: "pi_cli".into(),
            needs_config: false,
            generated_file: gen_file,
        });
    }

    // Mode 2: Pure Offline Local Markdown Verification (Zero Network)
    let verified_text = if matched.is_empty() {
        format!(
            "【纯离线检索模式】已扫描本案 {} 份材料，暂未发现与「{}」直接匹配的关键词段落。如需智能理解案情、归纳争议焦点或起草文书，请在「设置 → AI 模型」中关闭纯离线模式并配置大模型接口。",
            indexed_doc_count,
            req.query
        )
    } else {
        matched
            .iter()
            .take(3)
            .map(|(_, _, fname, pi, para)| {
                let excerpt: String = para.chars().take(160).collect();
                let position = crate::m2::paragraph_page(para)
                    .map(|p| format!("第{p}页")).unwrap_or_else(|| format!("第{}段", pi + 1));
                format!("据《{fname}》（{position}）：{excerpt}")
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    };

    Ok(PiQueryResult {
        trace: format!(
            "纯离线核验 · 已扫描 {} 份材料 · 命中 {} 处原文",
            indexed_doc_count,
            cites.len()
        ),
        verified_text,
        cites,
        unverified_hint: None,
        engine: "local_index".into(),
        needs_config: false,
        generated_file: None,
    })
}

fn extract_json_object(raw: &str) -> Option<serde_json::Value> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if v.is_object() {
            return Some(v);
        }
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end > start {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&trimmed[start..=end]) {
            if v.is_object() {
                return Some(v);
            }
        }
    }
    None
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfileScope {
    secondary: bool,
    stage: String,
    bound_folder_rel: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedProfile {
    summary: CaseSummary,
    // Secondary fields belong only to their local proceeding, never to AGENTS.md.
    secondary: Option<serde_json::Value>,
}

#[tauri::command]
pub async fn extract_case_profile_ai(
    case_id: String,
    case_path: String,
    scope: Option<ProfileScope>,
) -> Result<ExtractedProfile, String> {
    tauri::async_runtime::spawn_blocking(move || extract_case_profile_ai_inner(case_id, case_path, scope.unwrap_or_default()))
        .await
        .map_err(|e| format!("AI 提炼案件概况异常: {e}"))?
}

fn extract_case_profile_ai_inner(case_id: String, case_path: String, scope: ProfileScope) -> Result<ExtractedProfile, String> {
    let cfg = load_workspace_config_inner();
    if cfg.ai_engine == "offline" {
        return Err("当前处于纯离线模式，无法自动提炼案件概况".into());
    }
    let base = expand_tilde(&case_path);
    if !base.exists() {
        return Err("案件目录不存在".into());
    }

    let original = match fs::read_to_string(base.join("AGENTS.md")) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("读取案件概况失败: {e}")),
    };
    let all_docs = crate::m2::load_indexed_docs(&case_id)?;

    let mut indexed_docs: Vec<&StoredDoc> = all_docs
        .iter()
        .filter(|d| scope.bound_folder_rel.is_empty() || Path::new(&d.rel_path).starts_with(&scope.bound_folder_rel))
        .filter(|d| !d.paragraphs.is_empty())
        .collect();
    if indexed_docs.is_empty() {
        return Err("当前案件尚无已识别的文本材料，待同步或 OCR 完成后可自动提炼".into());
    }

    // 1. Prioritize procedural & pleading documents (送达/传票/受理/起诉状/答辩状/裁定/判决) first!
    let doc_priority = |d: &StoredDoc| -> usize {
        let name = format!("{} {}", d.rel_path, d.file_name);
        if ["送达", "传票", "受理", "举证通知", "应诉通知", "开庭"]
            .iter()
            .any(|k| name.contains(k))
        {
            return 100;
        }
        if ["起诉状", "答辩状", "仲裁申请", "反诉", "判决", "裁定", "调解书"]
            .iter()
            .any(|k| name.contains(k))
        {
            return 90;
        }
        if ["代理词", "申请书", "授权", "委托", "证据清单", "提纲"]
            .iter()
            .any(|k| name.contains(k))
        {
            return 70;
        }
        if ["合同", "协议"].iter().any(|k| name.contains(k)) {
            return 50;
        }
        10
    };
    indexed_docs.sort_by(|a, b| doc_priority(b).cmp(&doc_priority(a)));

    // 2. Deterministic full-case scan for Chinese case numbers (案号) & court lines across ALL docs
    let mut found_case_numbers: Vec<String> = Vec::new();
    let mut clue_lines: Vec<String> = Vec::new();
    for d in &indexed_docs {
        for para in &d.paragraphs {
            for line in para.lines() {
                let s = line.trim();
                if s.is_empty() {
                    continue;
                }
                // Detect standard Chinese case number pattern: (20xx)...号 or （20xx）...号
                let has_year_paren = (s.contains("（20") || s.contains("(20"))
                    && s.contains('号')
                    && (s.contains("民")
                        || s.contains("执")
                        || s.contains("行")
                        || s.contains("刑")
                        || s.contains("仲")
                        || s.contains("破")
                        || s.contains("财保")
                        || s.contains("诉前"));
                if has_year_paren {
                    if clue_lines.len() < 12 {
                        clue_lines.push(format!("《{}》：{}", d.file_name, s.chars().take(120).collect::<String>()));
                    }
                    // Extract the exact token starting with （20 or (20 up to 号
                    let start_opt = s.find("（20").or_else(|| s.find("(20"));
                    if let Some(st) = start_opt {
                        let tail = &s[st..];
                        if let Some(end_off) = tail.find('号') {
                            let cn = tail[..end_off + '号'.len_utf8()].trim().to_string();
                            if cn.chars().count() <= 32 && !found_case_numbers.contains(&cn) {
                                found_case_numbers.push(cn);
                            }
                        }
                    }
                } else if (s.contains("人民法院") || s.contains("仲裁委员会") || s.contains("案号"))
                    && clue_lines.len() < 12
                {
                    clue_lines.push(format!("《{}》：{}", d.file_name, s.chars().take(120).collect::<String>()));
                }
            }
        }
    }

    // 3. Build high-signal sample (~80,000 chars) prioritizing procedural docs first
    let budget = 80_000usize;
    let mut blocks = Vec::new();
    let mut used = 0usize;
    for d in &indexed_docs {
        if used >= budget {
            break;
        }
        let pri = doc_priority(d);
        let limit = if pri >= 90 { 12_000 } else if pri >= 70 { 6_000 } else { 2_500 };
        let text = d.paragraphs.join("\n");
        let excerpt: String = text.chars().take(limit.min(budget - used)).collect();
        used += excerpt.chars().count();
        blocks.push(format!("【{}】\n{}", d.file_name, excerpt));
    }

    let clues_block = if clue_lines.is_empty() {
        String::new()
    } else {
        format!(
            "【材料中的案号及法院线索（仅采纳与目标程序相符的内容）】\n{}\n\n",
            clue_lines.join("\n")
        )
    };

    let sys_prompt = "你是律师办案信息提炼引擎。请严格根据提供的案卷材料及案号原文线索，提炼结构化的案件概况，并仅输出一个合法 JSON 对象，不要包含任何解释或 Markdown 标记。找不到确切信息的字段请填空字符串 \"\"，严禁编造。";
    let user_prompt = format!(
        "请从以下本案材料中提取案件概况，严格按以下 JSON 字段名输出：\n{{\n  \"stage\": \"程序阶段（如一审/二审/仲裁/执行/再审）\",\n  \"role\": \"我方地位（如我方为原告/我方为被告/我方为申请人）\",\n  \"caseNumber\": \"案号（如(2026)沪0104民初1234号）\",\n  \"causeOfAction\": \"案由（如建设工程施工合同纠纷）\",\n  \"court\": \"审理法院或仲裁委员会全称\",\n  \"ourParty\": \"我方当事人名称\",\n  \"opposingParty\": \"对方当事人名称\",\n  \"claimAmount\": \"诉讼标的金额（如128万元）\",\n  \"coreIssues\": \"核心争议焦点（不超过35字，简洁明了）\",\n  \"nextMilestone\": \"最近关键时间节点（如2026-12-13开庭/举证期满，无则留空）\"\n}}\n\n本案目录名：{}\n\n{}材料节选：\n{}",
        base.file_name().unwrap_or_default().to_string_lossy(),
        clues_block,
        blocks.join("\n\n")
    );

    let user_prompt = if scope.stage.is_empty() {
        user_prompt
    } else {
        format!("仅提炼「{}」程序，其他程序的案号、地位、法院及节点不得混用，无法区分时留空。\n{}", scope.stage, user_prompt)
    };
    if let Some(reason) = configuration_gap(&cfg, true, || find_pi_binary().is_some()) {
        return Err(reason.into());
    }
    let raw_reply = if cfg.ai_engine == "api" {
        call_llm_via_curl(
            &cfg.ai_provider,
            &cfg.ai_base_url,
            &cfg.ai_api_key,
            &cfg.ai_model,
            sys_prompt,
            &user_prompt,
        )?
    } else {
        call_pi_cli_isolated(Some(&base), &cfg, sys_prompt, &user_prompt)?
    };

    let obj = extract_json_object(&raw_reply)
        .ok_or_else(|| "模型未返回有效的结构化 JSON 概况".to_string())?;
    save_extracted_profile(case_path, &scope, &obj, &found_case_numbers, &original)
}

fn save_extracted_profile(case_path: String, scope: &ProfileScope, obj: &serde_json::Value,
                          _found_case_numbers: &[String], original: &str) -> Result<ExtractedProfile, String> {
    let base = expand_tilde(&case_path);
    let pick = |key: &str, fallback: String| -> String {
        obj.get(key)
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "未知" && s != "无" && s != "待补充")
            .unwrap_or(fallback)
    };

    let old = parse_case_agents(&base)?;
    // Scanned numbers include citations and other cases. They are clues only.
    let fallback_case_num = old.case_number.clone();
    let secondary = scope.secondary.then(|| serde_json::json!({
        "role": pick("role", String::new()),
        "caseNumber": pick("caseNumber", String::new()),
        "court": pick("court", String::new()),
        "coreIssues": pick("coreIssues", String::new()),
        "nextMilestone": pick("nextMilestone", String::new()),
    }));
    let primary = |key, value| if scope.secondary { value } else { pick(key, value) };
    let summary = write_case_metadata(UpdateCaseMetaReq {
        shared_patch: None,
        case_path,
        stage: if scope.stage.is_empty() { primary("stage", old.stage) } else { old.stage },
        role: primary("role", old.role),
        case_number: if scope.secondary { old.case_number } else { pick("caseNumber", fallback_case_num) },
        our_party: pick("ourParty", old.our_party),
        opposing_party: pick("opposingParty", old.opposing_party),
        claim_amount: pick("claimAmount", old.claim_amount),
        cause_of_action: pick("causeOfAction", old.cause_of_action),
        court: primary("court", old.court),
        core_issues: primary("coreIssues", old.core_issues),
        next_milestone: primary("nextMilestone", old.next_milestone),
    }, Some(original))?;
    Ok(ExtractedProfile { summary, secondary })
}

#[tauri::command]
pub fn save_pi_history(case_id: String, history_json: String) -> Result<(), String> {
    let dir = app_support_dir()?
        .join("pi-sandbox")
        .join(safe_slug(&case_id));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    crate::m2::atomic_write_text(&dir.join("history.json"), &history_json).map_err(|e| format!("保存 Pi 会话失败: {e}"))
}

#[tauri::command]
pub fn load_pi_history(case_id: String) -> Result<Option<String>, String> {
    let file = app_support_dir()?
        .join("pi-sandbox")
        .join(safe_slug(&case_id))
        .join("history.json");
    if !file.exists() {
        return Ok(None);
    }
    fs::read_to_string(file)
        .map(Some)
        .map_err(|e| format!("读取 Pi 会话失败: {e}"))
}


#[cfg(test)]
mod runtime_regressions {
    use super::*;

    #[test]
    fn credentials_stay_out_of_arguments_and_new_run_is_disposed_on_early_return() {
        let mut command = Command::new("pi");
        set_pi_credentials(&mut command, "deepseek", "test-value");
        assert_eq!(command.get_args().count(), 0);
        assert!(command.get_envs().any(|(k, _)| k == "DEEPSEEK_API_KEY"));
        let path = {
            let run = IsolatedRun::create().unwrap();
            fs::write(run.0.join("prompt.txt"), "fictional").unwrap();
            run.0.clone()
        };
        assert!(!path.exists());
    }
}

#[test]
fn http_config_requires_valid_single_line_values() {
    let url = "https://example.invalid/v1";
    assert!(validate_http(url, "demo").is_ok());
    assert!(validate_http(url, "demo\r\n").is_err());
    assert!(validate_http("file:///example", "").is_err());
    assert!(validate_http("https://user@example.invalid", "").is_err());
}

#[test]
fn trims_pasted_spaces_but_not_header_controls_and_reports_stream_errors() {
    assert!(validate_http("  https://example.invalid/v1  ", "").is_ok());
    assert!(validate_http("https://example.invalid/v1\r\n", "").is_err());
    let error = serde_json::json!({"type":"error","error":{"message":"demo overloaded"}});
    assert!(model_response_error(&error).unwrap().contains("demo overloaded"));
    assert!(model_response_error(&serde_json::json!({"type":"content_block_delta"})).is_none());
}

#[cfg(target_os = "macos")]
#[test]
fn home_installed_cli_can_read_modules_but_not_private_files() {
    use std::os::unix::fs::PermissionsExt;
    let run = IsolatedRun::create().unwrap();
    let home = app_support_dir().unwrap().canonicalize().unwrap().join("fictional-pi-home");
    let prefix = home.join(".nvm/versions/node/fixture");
    let bin = prefix.join("bin/pi");
    let package = prefix.join("lib/node_modules/demo");
    fs::create_dir_all(bin.parent().unwrap()).unwrap();
    fs::create_dir_all(&package).unwrap();
    let case = package.join("case");
    fs::create_dir(&case).unwrap();
    fs::write(home.join("private.txt"), "private").unwrap();
    fs::write(case.join("private.txt"), "private").unwrap();
    fs::write(package.join("runtime"), "runtime").unwrap();
    let script = package.join("cli");
    fs::write(&script, "#!/bin/sh\ncat \"$DEMO/runtime\" || exit 1\nif cat \"$HOME/private.txt\" || cat \"$DEMO/case/private.txt\"; then exit 2; fi\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
    std::os::unix::fs::symlink(&script, &bin).unwrap();
    let mut cmd = pi_command_in(&bin, &run, Some(&case), home.clone()).unwrap();
    cmd.env("HOME", home);
    let out = cmd.env("DEMO", package).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(out.stdout, b"runtime");
}

#[test]
fn selected_engine_must_be_ready_before_redline_or_analysis() {
    let mut cfg = WorkspaceConfig {
        ai_engine: "api".into(), ai_base_url: "https://example.invalid".into(),
        ai_api_key: String::new(), ..Default::default()
    };
    assert!(configuration_gap(&cfg, true, || true).is_some());
    cfg.ai_base_url = "http://localhost:9988".into();
    assert!(configuration_gap(&cfg, false, || false).is_none());
    cfg.ai_engine = "pi_cli".into();
    assert!(configuration_gap(&cfg, true, || false).unwrap().contains("Pi"));
    assert!(configuration_gap(&cfg, false, || true).is_some());
    assert!(configuration_gap(&cfg, true, || true).is_none());
}

#[test]
fn model_success_status_can_contain_a_provider_error() {
    for anthropic in [false, true] {
        let err = parse_model_response(r#"{"error":{"message":"fixture quota"}}"#, anthropic).unwrap_err();
        assert!(err.contains("fixture quota"));
    }
    assert_eq!(parse_model_response(r#"{"error":null,"choices":[{"message":{"content":"ok"}}]}"#, false).unwrap(), "ok");
}

#[cfg(target_os = "macos")]
#[test]
fn sandbox_allows_pnpm_dependencies_and_volta_metadata_without_private_files() {
    use std::os::unix::fs::PermissionsExt;
    let run = IsolatedRun::create().unwrap();
    let home = app_support_dir().unwrap().canonicalize().unwrap().join("fixture-manager-home");
    let modules = "Library/pnpm/global/5/node_modules/.pnpm";
    for (bin, data) in [
        (format!("{modules}/pi/node_modules/pi/bin/pi"), format!("{modules}/dep/node_modules/dep/data")),
        ("Library/pnpm/pi".into(), format!("{modules}/dep/node_modules/dep/data")),
        (".volta/bin/pi".into(), ".volta/default.json".into()),
    ] {
        let bin = home.join(bin);
        let data = home.join(data);
        fs::create_dir_all(bin.parent().unwrap()).unwrap();
        fs::create_dir_all(data.parent().unwrap()).unwrap();
        fs::write(&data, "ok").unwrap();
        fs::write(home.join("private"), "no").unwrap();
        fs::write(&bin, "#!/bin/sh\ncat \"$DATA\" || exit 1\nif cat \"$HOME/private\"; then exit 2; fi\n").unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        let out = pi_command_in(&bin, &run, None, home.clone()).unwrap()
            .env("DATA", data).env("HOME", &home).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(out.stdout, b"ok");
    }
}

#[test]
fn secondary_extraction_preserves_primary_case_metadata_on_disk() {
    let dir = app_support_dir().unwrap().join("fixture-profile");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("AGENTS.md"), "## 案件基础信息\n- 程序阶段: 一审\n- 案号: 示例一\n- 审理机构: 甲机构\n").unwrap();
    let scope = ProfileScope { secondary: true, stage: "二审".into(), ..Default::default() };
    let obj = serde_json::json!({"court":"乙机构","caseNumber":"示例二","claimAmount":"18元","stage":"二审"});
    let result = save_extracted_profile(dir.display().to_string(), &scope, &obj, &[],
        &fs::read_to_string(dir.join("AGENTS.md")).unwrap()).unwrap();
    let meta = parse_case_agents(&dir).unwrap();
    assert_eq!(meta.stage, "一审");
    assert_eq!(meta.case_number, "示例一");
    assert_eq!(meta.court, "甲机构");
    assert_eq!(meta.claim_amount, "18元");
    assert_eq!(result.secondary.unwrap()["caseNumber"], "示例二");
}

#[test]
fn regression_false_error_flags_keep_valid_content() {
    for flag in [serde_json::json!(false), serde_json::json!(""), serde_json::Value::Null] {
        let response = serde_json::json!({"error":flag,"choices":[{"message":{"content":"ok"}}]});
        assert_eq!(parse_model_response(&response.to_string(), false).unwrap(), "ok");
    }
    assert!(parse_model_response(r#"{"type":"error","error":false}"#, false).is_err());
    assert!(parse_model_response(r#"{"error":"quota","choices":[{"message":{"content":"ok"}}]}"#, false).is_err());
}

#[test]
fn regression_late_profile_must_not_replace_manual_changes() {
    let dir = app_support_dir().unwrap().join("late-profile");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("AGENTS.md");
    fs::write(&file, "## 案件基础信息\n- 案号: 原编号\n").unwrap();
    let original = fs::read_to_string(&file).unwrap();
    let manual = "## 案件基础信息\n- 案号: 新编号\n- 审理机构: 手动更新\n";
    fs::write(&file, manual).unwrap();
    assert_ne!(original, manual);
    let reply = serde_json::json!({"caseNumber":"旧回复","court":"旧机构"});
    let saved = save_extracted_profile(dir.display().to_string(), &ProfileScope::default(), &reply, &[], &original);
    assert_eq!(fs::read_to_string(&file).unwrap(), manual);
    assert!(saved.is_err());
}

#[test]
fn no_external_number_fallback_on_inconclusive_extraction() {
    let dir = app_support_dir().unwrap().join("fixture-unknown-number");
    fs::create_dir_all(&dir).unwrap();
    let original = "## 案件基础信息\n- 程序阶段: 一审\n- 案号: \n";
    fs::write(dir.join("AGENTS.md"),original).unwrap();
    let scanned = vec!["（2026）示民终77号".to_string()];
    save_extracted_profile(dir.display().to_string(), &ProfileScope::default(),
        &serde_json::json!({"caseNumber":""}), &scanned, original).unwrap();
    assert!(!parse_case_agents(&dir).unwrap().case_number.contains("77号"));
}

#[test]
fn secondary_manual_updates_never_replace_newer_primary_fields() {
    let dir = app_support_dir().unwrap().join("fixture-manual-secondary");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("AGENTS.md");
    let original = "## 案件基础信息\n- 程序阶段: 一审\n- 案号: 新主案\n- 审理机构: 新机构\n- 标的金额: 18元\n";
    fs::write(&path, original).unwrap();
    let save = |patch: serde_json::Value| {
        let req = serde_json::from_value(serde_json::json!({
            "casePath":dir, "caseNumber":"旧编号", "court":"旧机构", "stage":"二审", "role":"",
            "ourParty":"", "opposingParty":"", "claimAmount":"旧金额", "sharedPatch":patch
        })).unwrap();
        crate::update_case_metadata_inner(req).unwrap()
    };
    let saved = save(serde_json::json!({}));
    assert_eq!(saved.case_number, "新主案");
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    let changed = save(serde_json::json!({"causeOfAction":"模拟案由"}));
    assert_eq!(changed.cause_of_action, "模拟案由");
    assert_eq!(changed.claim_amount, "18元");
    assert_eq!(changed.stage, "一审");
    assert_eq!(changed.court, "新机构");
    assert_eq!(parse_case_agents(&dir).unwrap().case_number, "新主案");
}

#[test]
fn gate28_model_truncation_cannot_be_reported_as_success() {
    for (body, anthropic) in [
        (r#"{"choices":[{"finish_reason":"length","message":{"content":"未完成的正文"}}]}"#,false),
        (r#"{"stop_reason":"max_tokens","content":[{"text":"未完成的正文"}]}"#,true),
    ] {
        assert!(parse_model_response(body,anthropic).is_err());
    }
    assert_eq!(parse_model_response(r#"{"choices":[{"finish_reason":"stop","message":{"content":"完整正文"}}]}"#,false).unwrap(),"完整正文");
}

#[test]
fn hearing_context_distinguishes_index_paragraphs_from_real_pages() {
    let input = vec![
        (2,"模拟/甲.pdf".into(),"甲.pdf".into(),11,"[第 4 页] 模拟收款".into()),
        (1,"模拟/乙.docx".into(),"乙.docx".into(),6,"模拟对账".into()),
    ];
    let context = build_full_case_context(None,&[],"hearing_fast",None,&[],&input,60_000);
    assert!(context.text.contains("《模拟/甲.pdf》第4页"));
    assert!(context.text.contains("《模拟/乙.docx》第7段"));
    assert!(!context.text.contains("第12页"));
    assert!(!context.text.contains("第7页"));
    let none = build_full_case_context(None,&[],"hearing_fast",None,&[],&[],60_000);
    assert!(none.text.contains("未找到"));
}
