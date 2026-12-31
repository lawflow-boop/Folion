use chrono::Local;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f32::consts::PI;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use crate::{app_support_dir, expand_tilde, WorkspaceConfig};

const EMBEDDED_CLOUD_ASR_BRIDGE_PY: &str = include_str!("../../scripts/cloud_asr_bridge.py");

const MODEL_SPECS: &[(&str, &str, &str, u64, &str)] = &[
    (
        "small-q5_1",
        "轻量标准版（语音转写）",
        "ggml-small-q5_1.bin",
        190,
        "体积最小、下载最快，适合轻度模拟演练（约 190 MB）",
    ),
    (
        "medium-q5_0",
        "经典高精度版（语音转写）",
        "ggml-medium-q5_0.bin",
        539,
        "传统高精度模型，速度中等（约 539 MB）",
    ),
    (
        "large-v3-turbo-q5_0",
        "极速旗舰中文版（语音转写 · 推荐）",
        "ggml-large-v3-turbo-q5_0.bin",
        574,
        "Large-v3 级别中文法律词准确率 + 约 3 倍于 Medium 的 Apple Silicon 推理速度（约 574 MB）",
    ),
    (
        "campp-zh-cn",
        "CAM++ 说话人分离模型（推荐）",
        "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
        27,
        "按音色区分不同发言人，适用于本机和带时间戳的云端转写。多人重叠时请人工核对。",
    ),
];

const SPEAKER_MODEL_ID: &str = "campp-zh-cn";
const SPEAKER_MODEL_FILENAME: &str = "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrModelInfo {
    pub id: String,
    pub label: String,
    pub filename: String,
    pub size_mb: u64,
    pub description: String,
    pub downloaded: bool,
    pub file_size_mb: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HearingEngineStatus {
    #[serde(default)]
    pub input_devices: Vec<String>,
    #[serde(default)]
    pub default_input_device: Option<String>,
    pub asr_binary_ready: bool,
    pub asr_binary_path: String,
    pub models: Vec<AsrModelInfo>,
    pub active_model_id: Option<String>,
    pub voiceprint_registered: bool,
    pub voiceprint_legacy: bool,
    pub voiceprint_error: Option<String>,
    pub voiceprint_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrDownloadProgress {
    pub model_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredVoiceprint {
    label: String,
    embedding: Vec<f32>,
    created_at: String,
}

#[derive(Debug, Clone)]
struct TempSpeakerCluster {
    cluster_id: String,
    label: String,
    role: String, // "judge" | "ours" | "opposing" | "other"
    embedding: Vec<f32>,
    sample_count: usize,
    // Relative mic level before gain, never an estimate in metres.
    level_db: Option<f32>,
    heard: std::time::Instant,
    manually_labeled: bool,
}

static SESSION_CLUSTERS: OnceLock<Mutex<HashMap<String, Vec<TempSpeakerCluster>>>> = OnceLock::new();

fn clusters_map() -> &'static Mutex<HashMap<String, Vec<TempSpeakerCluster>>> {
    SESSION_CLUSTERS.get_or_init(|| Mutex::new(HashMap::new()))
}

// Keep recently used speaker labels when switching hearings. Only transient
// embeddings are evicted. Saved transcripts and enrolled voiceprints stay intact.
fn session_clusters<'a>(
    map: &'a mut HashMap<String, Vec<TempSpeakerCluster>>,
    session: &str,
) -> &'a mut Vec<TempSpeakerCluster> {
    static ORDER: Mutex<std::collections::VecDeque<String>> = Mutex::new(std::collections::VecDeque::new());
    let mut recent = ORDER.lock().unwrap_or_else(|e| e.into_inner());
    recent.retain(|id| id != session);
    recent.push_back(session.into());
    if recent.len() > 64 {
        if let Some(old) = recent.pop_front() { map.remove(&old); }
    }
    map.entry(session.into()).or_default()
}

fn models_asr_dir() -> Result<PathBuf, String> {
    let d = app_support_dir()?.join("models").join("asr");
    fs::create_dir_all(&d).map_err(|e| format!("创建语音模型目录失败: {e}"))?;
    Ok(d)
}

fn voiceprint_file() -> Result<PathBuf, String> {
    let vault = app_support_dir()?.join("vault");
    fs::create_dir_all(&vault).map_err(|e| format!("创建 vault 目录失败: {e}"))?;
    Ok(vault.join("my_voiceprint.json"))
}

fn find_asr_binary(app: &AppHandle) -> Option<(PathBuf, PathBuf)> {
    // Priority 1: Bundled self-contained whisper-cli inside Folion Beta .app/Contents/Resources/resources/asr/
    if let Ok(res_dir) = app.path().resource_dir() {
        for sub in ["resources/asr/whisper-cli", "asr/whisper-cli"] {
            let cand = res_dir.join(sub);
            if cand.exists() {
                let lib_dir = cand.parent().unwrap().to_path_buf();
                return Some((cand, lib_dir));
            }
        }
    }
    // Priority 2: Dev workspace resources/asr/whisper-cli
    #[cfg(debug_assertions)]
    {
        let dev_cand = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/asr/whisper-cli");
        if dev_cand.exists() {
            let lib_dir = dev_cand.parent().unwrap().to_path_buf();
            return Some((dev_cand, lib_dir));
        }
    }
    // Priority 3: Local Application Support engines/asr
    if let Ok(app_dir) = app_support_dir() {
        let local_cand = app_dir.join("engines/asr/whisper-cli");
        if local_cand.exists() {
            let lib_dir = local_cand.parent().unwrap().to_path_buf();
            return Some((local_cand, lib_dir));
        }
    }
    None
}

// Device release precedes the final transcription. Keep the model in use
// until the worker has drained its queue, including across app processes.
struct ModelLease(fs::File);

impl Drop for ModelLease {
    fn drop(&mut self) {
        // An inherited/duplicated descriptor can survive this handle closing.
        // Release this open file's lock explicitly when the worker finishes.
        let _ = self.0.unlock();
    }
}

fn model_lease(dir: &Path, exclusive: bool) -> Result<ModelLease, String> {
    let file = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true)
        .open(dir.join(".asr-use.lock")).map_err(|e| format!("模型使用状态检查失败：{e}"))?;
    if exclusive {
        file.try_lock().map_err(|_| "模型正在使用，请等待录音及末段转写完成")?;
    } else {
        file.try_lock_shared().map_err(|_| "正在更新模型，请稍后重试")?;
    }
    Ok(ModelLease(file))
}

#[test]
fn model_cannot_be_removed_during_transcription_tail() {
    let dir = app_support_dir().unwrap().join("model-lease-test");
    fs::create_dir_all(&dir).unwrap();
    let tail = model_lease(&dir, false).unwrap();
    let import = model_lease(&dir, false).unwrap();
    assert!(model_lease(&dir, true).is_err());
    drop(import);
    assert!(model_lease(&dir, true).is_err());
    let _duplicate = tail.0.try_clone().unwrap();
    drop(tail);
    let removal = model_lease(&dir, true).unwrap();
    assert!(model_lease(&dir, false).is_err());
    drop(removal);
    assert!(model_lease(&dir, false).is_ok());
}

fn spec_min_bytes(size_mb: u64) -> u64 {
    size_mb * 950_000
}

fn model_file_ready(path: &Path, size_mb: u64) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() >= spec_min_bytes(size_mb))
}

fn pick_active_model(models_dir: &Path) -> Option<(String, PathBuf)> {
    // Prefer large-v3-turbo > medium > small (skip speaker embedding .onnx model)
    for (id, _, filename, size_mb, _) in MODEL_SPECS.iter().rev() {
        if *id == SPEAKER_MODEL_ID {
            continue;
        }
        let p = models_dir.join(filename);
        if model_file_ready(&p, *size_mb) {
            return Some((id.to_string(), p));
        }
    }
    None
}

/// Install a fully downloaded and checksum-verified weight file. The caller
/// removes the temporary download on error so a busy model lease never leaves
/// hundreds of megabytes behind.
fn install_downloaded_model(
    models_dir: &Path,
    tmp_path: &Path,
    final_path: &Path,
    filename: &str,
) -> Result<(), String> {
    if fs::symlink_metadata(final_path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("拒绝覆盖模型符号链接".into());
    }
    let _exclusive = model_lease(models_dir, true)?;
    if filename == SPEAKER_MODEL_FILENAME {
        *SPEAKER_WORKER.lock().map_err(|_| "声纹程序正在退出，请重试")? = None;
    }
    fs::rename(tmp_path, final_path).map_err(|e| format!("安装模型失败：{e}"))
}

#[test]
fn pick_active_model_skips_truncated_partial_weights() {
    let dir = app_support_dir().unwrap().join(format!("truncated-model-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let truncated = dir.join("ggml-large-v3-turbo-q5_0.bin");
    let f = fs::File::create(&truncated).unwrap();
    f.set_len(20_000_000).unwrap();
    assert_eq!(pick_active_model(&dir), None);
    let valid_small = dir.join("ggml-small-q5_1.bin");
    fs::File::create(&valid_small).unwrap().set_len(190_000_000).unwrap();
    assert_eq!(pick_active_model(&dir).map(|(id, _)| id), Some("small-q5_1".to_string()));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn downloaded_model_install_failure_leaves_temp_removable_and_busy_lease_safe() {
    let dir = app_support_dir().unwrap().join(format!("dl-install-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let tmp = dir.join("ggml-small-q5_1.bin.1.downloading");
    fs::write(&tmp, b"verified-weights").unwrap();
    let target = dir.join("ggml-small-q5_1.bin");
    let shared = model_lease(&dir, false).unwrap();
    let err = install_downloaded_model(&dir, &tmp, &target, "ggml-small-q5_1.bin").unwrap_err();
    assert!(err.contains("模型正在使用"), "busy lease should be reported: {err}");
    assert!(tmp.exists() && !target.exists(), "failed install must not move or drop the temp file itself");
    drop(shared);
    install_downloaded_model(&dir, &tmp, &target, "ggml-small-q5_1.bin").unwrap();
    assert!(!tmp.exists());
    assert_eq!(fs::read(&target).unwrap(), b"verified-weights");
    // Replacing through a planted symlink is refused and leaves its target untouched.
    let neighbor = dir.join("neighbor.txt");
    fs::write(&neighbor, b"keep").unwrap();
    fs::remove_file(&target).unwrap();
    std::os::unix::fs::symlink(&neighbor, &target).unwrap();
    assert!(install_downloaded_model(&dir, &tmp, &target, "ggml-small-q5_1.bin").is_err());
    assert_eq!(fs::read(&neighbor).unwrap(), b"keep");
    let _ = fs::remove_file(&tmp);
    let _ = fs::remove_dir_all(&dir);
}

/// Short microphone jobs are cancellable, but a session switch must only stop
/// the level test / readback — never a voiceprint enrollment running in the
/// same window.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ShortMicKind {
    Test,
    Voiceprint,
}

static SHORT_MIC_TASKS: Mutex<Vec<(String, ShortMicKind, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

pub(super) struct ShortMicCancel {
    window_label: String,
    flag: Arc<AtomicBool>,
}

impl ShortMicCancel {
    pub(super) fn register(window_label: &str, kind: ShortMicKind) -> Self {
        let flag = Arc::new(AtomicBool::new(false));
        SHORT_MIC_TASKS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((window_label.to_string(), kind, flag.clone()));
        Self {
            window_label: window_label.to_string(),
            flag,
        }
    }

    pub(super) fn stopped(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }

    pub(super) fn wait_ms(&self, total_ms: u64) -> bool {
        let step_ms = 100u64;
        let mut elapsed = 0u64;
        while elapsed < total_ms {
            if self.stopped() {
                return false;
            }
            let chunk = (total_ms - elapsed).min(step_ms);
            std::thread::sleep(std::time::Duration::from_millis(chunk));
            elapsed += chunk;
        }
        !self.stopped()
    }
}

impl Drop for ShortMicCancel {
    fn drop(&mut self) {
        let mut guard = SHORT_MIC_TASKS.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|(lbl, _, f)| !(lbl == &self.window_label && Arc::ptr_eq(f, &self.flag)));
    }
}

/// Cancels short microphone jobs of one window. `only` narrows the cancel to a
/// single job kind; `None` (window close / app shutdown) cancels every kind.
fn cancel_short_mic_window(window_label: &str, only: Option<ShortMicKind>) {
    let guard = SHORT_MIC_TASKS.lock().unwrap_or_else(|e| e.into_inner());
    for (lbl, kind, flag) in guard.iter() {
        if lbl == window_label && only.is_none_or(|wanted| wanted == *kind) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

fn cancel_all_short_mic() {
    let guard = SHORT_MIC_TASKS.lock().unwrap_or_else(|e| e.into_inner());
    for (_, _, flag) in guard.iter() {
        flag.store(true, Ordering::SeqCst);
    }
}

// Window and app shutdown touch both the short-task registry and the live capture slot.
#[cfg(test)]
static MIC_TEST_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn short_mic_cancel_stops_on_matching_window_or_shutdown_all() {
    let _serial = MIC_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let main_task = ShortMicCancel::register("main", ShortMicKind::Test);
    let other_task = ShortMicCancel::register("doc-popout", ShortMicKind::Test);
    assert!(!main_task.stopped());
    assert!(!other_task.stopped());
    shutdown_window("main");
    assert!(main_task.stopped());
    assert!(!other_task.stopped());
    assert!(!main_task.wait_ms(200));
    shutdown_all();
    assert!(other_task.stopped());
}

#[test]
fn test_cancel_command_leaves_voiceprint_enrollment_running() {
    let _serial = MIC_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let test_task = ShortMicCancel::register("main", ShortMicKind::Test);
    let voiceprint = ShortMicCancel::register("main", ShortMicKind::Voiceprint);
    // A session switch in the hearing cockpit must only stop the level test.
    cancel_short_mic_window("main", Some(ShortMicKind::Test));
    assert!(test_task.stopped());
    assert!(!voiceprint.stopped(), "voiceprint enrollment must survive a session switch");
    // Closing the window still cancels everything in it.
    cancel_short_mic_window("main", None);
    assert!(voiceprint.stopped());
}

pub(crate) fn shutdown_window(window_label: &str) {
    cancel_short_mic_window(window_label, None);
    live::shutdown_window(window_label);
}

pub(crate) fn shutdown_all() {
    cancel_all_short_mic();
    live::shutdown_all();
    *SPEAKER_WORKER.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

// ========== Real Neural Speaker Embedding Engine (sherpa-onnx + Alibaba DAMO 3D-Speaker CAM++) ==========

// The hardened GUI cannot load ad-hoc signed dylibs directly. Run the bundled
// encoder in its own process, reusing its model across frames.
struct SpeakerWorker {
    child: std::process::Child,
    pipe: std::os::unix::net::UnixStream,
    model: PathBuf,
    binary: PathBuf,
    modified: std::time::SystemTime,
}

impl Drop for SpeakerWorker {
    fn drop(&mut self) {
        let _ = self.pipe.shutdown(std::net::Shutdown::Both);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static SPEAKER_WORKER: Mutex<Option<SpeakerWorker>> = Mutex::new(None);

fn speaker_binary(app: &AppHandle) -> Option<PathBuf> {
    let root = app.path().resource_dir().ok()?;
    for relative in ["resources/asr/folion-speaker", "asr/folion-speaker"] {
        let candidate = root.join(relative);
        if candidate.is_file() { return Some(candidate); }
    }
    #[cfg(debug_assertions)]
    return Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/asr/folion-speaker"));
    #[cfg(not(debug_assertions))]
    None
}

impl SpeakerWorker {
    fn launch(model: &Path, binary: &Path, modified: std::time::SystemTime) -> std::io::Result<Self> {
        use std::os::fd::OwnedFd;
        use std::time::Duration;
        let (pipe, child_pipe) = std::os::unix::net::UnixStream::pair()?;
        pipe.set_write_timeout(Some(Duration::from_secs(3)))?;
        pipe.set_read_timeout(Some(Duration::from_secs(5)))?;
        let child = Command::new(binary)
            .arg(model)
            .env_remove("DYLD_LIBRARY_PATH")
            .stdin(Stdio::from(OwnedFd::from(child_pipe.try_clone()?)))
            .stdout(Stdio::from(OwnedFd::from(child_pipe)))
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Self { child, pipe, model: model.into(), binary: binary.into(), modified })
    }

    fn encode(&mut self, samples: &[f32], rate: u32) -> std::io::Result<Option<Vec<f32>>> {
        use std::io::Write;
        let mut input = Vec::with_capacity(8 + samples.len() * 4);
        input.extend_from_slice(&rate.to_le_bytes());
        input.extend_from_slice(&(samples.len() as u32).to_le_bytes());
        for sample in samples { input.extend_from_slice(&sample.to_le_bytes()); }
        self.pipe.write_all(&input)?;
        let mut header = [0; 4];
        self.pipe.read_exact(&mut header)?;
        let n = u32::from_le_bytes(header) as usize;
        if n == 0 { return Ok(None); }
        if !(128..=4096).contains(&n) { return Err(std::io::ErrorKind::InvalidData.into()); }
        let mut bytes = vec![0; n * 4];
        self.pipe.read_exact(&mut bytes)?;
        let mut v: Vec<_> = bytes.chunks_exact(4)
            .map(|b| f32::from_le_bytes([b[0],b[1],b[2],b[3]])).collect();
        let norm = v.iter().map(|x| x*x).sum::<f32>().sqrt();
        if !norm.is_finite() || norm < 1e-6 { return Ok(None); }
        for x in &mut v { *x /= norm; }
        Ok(Some(v))
    }
}

fn extract_neural_speaker_embedding(app: &AppHandle, samples: &[f32], sample_rate: u32) -> Option<Vec<f32>> {
    let model_path = models_asr_dir().ok()?.join(SPEAKER_MODEL_FILENAME);
    neural_embedding(&model_path, &speaker_binary(app)?, samples, sample_rate)
}

fn neural_embedding(model: &Path, binary: &Path, samples: &[f32], rate: u32) -> Option<Vec<f32>> {
    if rate == 0 || samples.len() < rate as usize / 6 { return None; }
    let span = turns::voice_span(samples);
    let prepared = turns::prepare(span, rate as usize / 2)?;
    let samples = prepared.as_ref();
    let modified = model.metadata().ok()?.modified().ok()?;
    let mut guard = SPEAKER_WORKER.lock().ok()?;
    let reusable = guard.as_mut().is_some_and(|w| {
        w.model == model && w.binary == binary && w.modified == modified
            && matches!(w.child.try_wait(), Ok(None))
    });
    if reusable {
        // A process can exit between try_wait and read. Retry this same
        // buffer once with a fresh worker, never an unrelated next utterance.
        match guard.as_mut()?.encode(samples, rate) {
            Ok(result) => return result,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
                *guard = None;
                return None;
            }
            Err(_) => {}
        }
    }
    *guard = None;
    let mut worker = SpeakerWorker::launch(model, binary, modified).ok()?;
    let result = worker.encode(samples, rate).ok()?;
    *guard = Some(worker);
    result
}

fn extract_best_speaker_embedding(app: &AppHandle, samples: &[f32], sample_rate: u32) -> (Vec<f32>, bool) {
    if let Some(neural) = extract_neural_speaker_embedding(app, samples, sample_rate) {
        return (neural, true);
    }
    (extract_voiceprint_embedding(samples, sample_rate), false)
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let clean = input
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(input)
        .trim();
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in clean.bytes() {
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' | b'\t' => continue,
            _ => return Err("无效的 Base64 音频数据".into()),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

/// Parses 16-bit PCM WAV bytes into normalized f32 mono samples + sample rate.
fn parse_wav_pcm16(wav: &[u8]) -> Result<(Vec<f32>, u32), String> {
    if wav.len() < 44 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return Err("音频格式不是有效的 WAV 文件".into());
    }
    let mut pos = 12usize;
    let mut sample_rate = 0u32;
    let mut channels = 0u16;
    let mut data_slice: Option<&[u8]> = None;

    while pos + 8 <= wav.len() {
        let chunk_id = &wav[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            wav[pos + 4],
            wav[pos + 5],
            wav[pos + 6],
            wav[pos + 7],
        ]) as usize;
        pos += 8;
        if pos + chunk_size > wav.len() {
            return Err("WAV 数据不完整，请核对音频文件".into());
        }
        if chunk_id == b"fmt " && chunk_size >= 16 {
            let encoding = u16::from_le_bytes([wav[pos], wav[pos + 1]]);
            let bits = u16::from_le_bytes([wav[pos + 14], wav[pos + 15]]);
            if encoding != 1 || bits != 16 {
                return Err("仅支持 16 位 PCM 格式的 WAV 数据".into());
            }
            channels = u16::from_le_bytes([wav[pos + 2], wav[pos + 3]]);
            sample_rate = u32::from_le_bytes([
                wav[pos + 4],
                wav[pos + 5],
                wav[pos + 6],
                wav[pos + 7],
            ]);
        } else if chunk_id == b"data" {
            data_slice = Some(&wav[pos..pos + chunk_size]);
            break;
        }
        pos += chunk_size + (chunk_size % 2);
    }

    let raw = data_slice.ok_or_else(|| "WAV 缺少音频数据段".to_string())?;
    if channels == 0 || sample_rate == 0 {
        return Err("无效的 WAV 声道数或采样率".into());
    }
    let ch = channels as usize;
    let frame_bytes = ch * 2;
    if raw.len() % frame_bytes != 0 {
        return Err("WAV 末帧不完整，请核对音频文件".into());
    }
    let samples = mix_channels(raw.len()/2, ch, |idx| {
        let offset = 2*idx;
        i16::from_le_bytes([raw[offset], raw[offset+1]]) as f32 / 32768.0
    });
    Ok((samples, sample_rate))
}

// Some stereo inputs present opposite polarities. Averaging such a signal
// erases real speech. In that case use one channel for the whole buffer,
// never flip polarity per sample. Preserve the normal mix for independent mics.
fn mix_channels(len: usize, channels: usize, sample: impl Fn(usize) -> f32) -> Vec<f32> {
    let channels = channels.max(1);
    let mut result = Vec::with_capacity(len / channels);
    let mut input_energy = 0.;
    let mut mixed_energy = 0.;
    for frame in 0..len / channels {
        let mut total = 0.;
        for channel in 0..channels {
            let v = sample(frame * channels + channel);
            if v.is_finite() {
                total += v;
                input_energy += v*v;
            }
        }
        let mean = total / channels as f32;
        mixed_energy += mean*mean;
        result.push(mean);
    }
    if channels == 2 && result.len() >= 32 && mixed_energy < input_energy * 0.008 {
        for (i, value) in result.iter_mut().enumerate() {
            let first = sample(i*2);
            if first.is_finite() { *value = first; }
        }
    }
    result
}

#[test]
fn audit4_opposite_polarity_stereo_preserves_voice_without_dropping_normal_channels() {
    let left = |i:usize| if i % 2 == 0 { 0.2_f32 } else { -0.2 };
    for ratio in [-1., -0.97, 0., 0.6, 1.] {
        let stereo = mix_channels(256, 2, |i| left(i/2) * if i%2==0 { 1. } else { ratio });
        assert_eq!(stereo.len(), 128);
        let gain = if ratio < -0.9 { 1. } else { (1.+ratio)/2. };
        for (i,x) in stereo.iter().enumerate() { assert!((*x-left(i)*gain).abs() < 1e-5); }
    }
    assert_eq!(mix_channels(64, 2, |i| if i%2==0 {0.} else {0.5}), vec![0.25;32]);
    assert_eq!(mix_channels(4, 1, left), vec![0.2,-0.2,0.2,-0.2]);
}

fn rms_energy(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|s| s * s).sum();
    (sum / samples.len() as f32).sqrt()
}

/// Pure-Rust 32-band Log-Mel spectral envelope voiceprint extractor (zero Python / external deps!).
fn extract_voiceprint_embedding(samples: &[f32], sample_rate: u32) -> Vec<f32> {
    const N_BANDS: usize = 32;
    const FRAME_LEN: usize = 400; // 25ms @ 16kHz
    const HOP_LEN: usize = 320;   // 20ms hop
    if samples.len() < FRAME_LEN {
        return vec![0.0; N_BANDS];
    }

    // Precompute 32 mel-spaced center frequencies from 80Hz to 4000Hz (human voice formant range)
    let hz_to_mel = |hz: f32| 2595.0 * (1.0 + hz / 700.0).log10();
    let mel_to_hz = |m: f32| 700.0 * (10.0f32.powf(m / 2595.0) - 1.0);
    let m_min = hz_to_mel(80.0);
    let m_max = hz_to_mel((sample_rate as f32 / 2.0).min(4200.0));
    let freqs: Vec<f32> = (0..N_BANDS)
        .map(|i| {
            let m = m_min + (m_max - m_min) * (i as f32 / (N_BANDS - 1) as f32);
            mel_to_hz(m)
        })
        .collect();

    // Precompute Goertzel coefficients for each mel frequency (super fast O(N*32)!)
    let coeffs: Vec<f32> = freqs
        .iter()
        .map(|&f| 2.0 * (2.0 * PI * f / sample_rate as f32).cos())
        .collect();

    let hann: Vec<f32> = (0..FRAME_LEN)
        .map(|n| 0.5 * (1.0 - (2.0 * PI * n as f32 / (FRAME_LEN - 1) as f32).cos()))
        .collect();

    let mut band_sums = vec![0.0f64; N_BANDS];
    let mut voiced_frames = 0usize;

    let mut offset = 0usize;
    while offset + FRAME_LEN <= samples.len() {
        let frame = &samples[offset..offset + FRAME_LEN];
        let e = rms_energy(frame);
        if e > 0.012 {
            voiced_frames += 1;
            for b in 0..N_BANDS {
                let c = coeffs[b];
                let mut s1 = 0.0f32;
                let mut s2 = 0.0f32;
                for n in 0..FRAME_LEN {
                    let s0 = frame[n] * hann[n] + c * s1 - s2;
                    s2 = s1;
                    s1 = s0;
                }
                let power = (s1 * s1 + s2 * s2 - c * s1 * s2).max(1e-9);
                band_sums[b] += (power.ln()) as f64;
            }
        }
        offset += HOP_LEN;
    }

    if voiced_frames == 0 {
        return vec![0.0; N_BANDS];
    }

    let mut vec_f: Vec<f32> = band_sums
        .into_iter()
        .map(|v| (v / voiced_frames as f64) as f32)
        .collect();

    // Mean-center (removes microphone volume differences) + L2 normalize
    let mean: f32 = vec_f.iter().sum::<f32>() / N_BANDS as f32;
    for v in &mut vec_f {
        *v -= mean;
    }
    let norm: f32 = vec_f.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 1e-6 {
        for v in &mut vec_f {
            *v /= norm;
        }
    }
    vec_f
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

// Only accept a roll call with a procedural instruction. A party can also
// start a sentence with “请被告” when asking for payment or performance.
fn judicial_call(text: &str) -> Option<&str> {
    let text = text.trim_start();
    let called = ["下面请", "现在请", "请"]
        .iter().find_map(|prefix| text.strip_prefix(prefix))?;
    let rest = [
        "被告人", "辩护人", "公诉人", "自诉人", "被害人", "劳动者", "用人单位",
        "原告", "被告", "申请人", "被申请人", "上诉人", "被上诉人", "再审申请人",
        "再审被申请人", "申请执行人", "被执行人",
    ].iter().find_map(|party| called.strip_prefix(party))?;
    let rest = rest.trim_start_matches([' ', '，', '、', '方']);
    let rest = ["委托诉讼代理人", "诉讼代理人", "代理人"]
        .iter().find_map(|s| rest.strip_prefix(s)).unwrap_or(rest)
        .trim_start_matches([' ', '，', '、', '先']);
    let action = ["回答", "陈述", "发表", "说明", "答辩", "举证", "质证", "核对", "核实", "出示",
        "补充", "确认", "宣读", "发言", "到庭", "作最后陈述", "提交证据"];
    let directed = action.iter().any(|a| rest.starts_with(a));
    let qualified = (rest.starts_with('就') || rest.starts_with("针对") || rest.starts_with("在举证期限内"))
        && ["发表意见", "发表质证意见", "进行质证", "进行答辩", "作出说明", "提交证据"]
            .iter().any(|a| rest.split(['。','！','？','；']).next().unwrap_or("").contains(a));
    (directed || qualified).then_some(called)
}

fn is_judge_utterance(text: &str) -> bool {
    let text = text.trim_start();
    let lead = ["下面", "现在", "接下来"]
        .iter().find_map(|prefix| text.strip_prefix(prefix)).unwrap_or(text)
        .trim_start_matches([' ', '，', ',']);
    judicial_call(text).is_some() ||
        ["现在开庭", "现在宣布开庭", "现在休庭", "现在闭庭", "本院依法公开审理",
         "本院依法不公开审理", "本院依法组成合议庭"].iter().any(|s| text.starts_with(s)) ||
        ["核对当事人", "核对身份", "开始法庭调查", "开始法庭辩论", "进行法庭",
         "双方有无异议", "双方有无补充", "原被告双方有无异议", "原被告双方有无补充"]
            .iter().any(|s| lead.starts_with(s))
}

// Accept a sequence of representation actions, not arbitrary prose after
// "委托". In particular, a trailing 的… turns the action into a description.
fn mandate_actions(mut rest: &str) -> bool {
    fn strip<'a>(text: &'a str, choices: &[&str]) -> Option<&'a str> {
        choices.iter().find_map(|word| text.strip_prefix(word))
    }
    while !rest.is_empty() {
        rest = rest.strip_prefix('并').unwrap_or(rest);
        if let Some(role) = strip(rest, &["担任", "作为"]) {
            let subject = strip(role, &["本案", "其", "原告", "被告", "我方"]).unwrap_or(role);
            let title = subject.strip_prefix('的').unwrap_or(subject);
            let Some(next) = strip(title, &["委托诉讼代理人", "诉讼代理人", "代理人", "代理律师"]) else {
                return false;
            };
            rest = next;
        } else if let Some(action) = strip(rest, &["参加", "出席"]) {
            let object = action.strip_prefix("本案").unwrap_or(action);
            let Some(next) = strip(object, &["诉讼", "庭审", "开庭", "审理", "仲裁"]) else {
                return false;
            };
            rest = next;
        } else if let Some(next) = strip(rest, &["出庭", "应诉", "代理本案"]) {
            rest = next;
        } else {
            return false;
        }
    }
    true
}

mod declaration;
use declaration::ambiguous_declaration;

fn infer_role_from_semantics(
    text: &str,
    prev_speaker_role: &str,
    prev_text: &str,
    opposing_party: &str,
    our_role: &str,
) -> Option<(String, String)> {
    if is_judge_utterance(text) {
        return Some(("审判长 / 法官".into(), "judge".into()));
    }
    let text = text.trim_start();
    let declaration = ["本人接受", "我接受", "受", "我代表", "我是", "本人代表", "本人是"]
        .iter().any(|prefix| text.starts_with(prefix));
    if declaration && ambiguous_declaration(text) {
        return None;
    }
    let mandate = ["本人接受", "我接受", "受"]
        .iter().find_map(|s| text.strip_prefix(s));
    // An acceptance of a settlement or apology identifies no speaker.
    let introduced = if let Some(rest) = mandate {
        let (principal, tail) = rest.split_once("委托")?;
        let action = tail.split(['，', ',', '。', '！', '；', ';']).next()?.trim();
        let rejected = ["撤销", "撤回", "解除", "终止", "取消", "拒绝", "否认", "建议", "提出", "意见"];
        if principal.contains(['，', '。', '、', '？', '?'])
            || rejected.iter().any(|word| principal.contains(word))
            || (principal.starts_with("被告") && tail.contains("原告代理人"))
            || (principal.starts_with("原告") && tail.contains("被告代理人"))
            || !mandate_actions(action)
        {
            return None;
        }
        Some(principal.trim_end_matches('的'))
    } else {
        ["我代表", "我是", "本人代表", "本人是"]
            .iter().find_map(|s| text.strip_prefix(s))
    };
    let called = if prev_speaker_role == "judge" { judicial_call(prev_text) } else { None };
    let speaker = introduced.or(called)?;
    let opposite = opposing_party.trim();
    if !opposite.is_empty() && speaker.starts_with(opposite) && text.contains("委托") {
        return Some(("对方代理人".into(), "opposing".into()));
    }
    let head = our_role.split(['（', '(']).next().unwrap_or(our_role);
    let current = if ["原告", "被告", "上诉人", "申请人", "执行人"].iter().any(|s| head.contains(s)) {
        head
    } else {
        our_role
    };
    // Criminal titles are independent of the civil plaintiff/defendant pair.
    // Do not infer a specific individual from a direction to the whole side.
    let criminal = ["被告人", "辩护人", "公诉人", "自诉人", "被害人", "检察员", "原审被告人"];
    if let Some(title) = criminal.iter().find(|title| speaker.starts_with(**title)) {
        let tail = speaker[title.len()..].trim_start_matches('的');
        let defender = *title == "辩护人" || tail.starts_with("辩护人");
        let ours = (current.contains("被告人") || current.contains("辩护人") ||
            our_role.contains("上诉人（原审被告人）")) && !current.contains("附带民事");
        if introduced.is_none() || mandate.is_some() || text.starts_with("我代表")
            || text.starts_with("本人代表") { return None; }
        let label = if defender { "辩护人" } else { *title };
        if !tail.is_empty() && !tail.starts_with(['，',',','。','、','；',' '])
            && !(defender && tail.starts_with("辩护人")) { return None; }
        let role = if (ours && matches!(label,"被告人"|"原审被告人"|"辩护人")) ||
            (matches!(label,"被害人"|"自诉人") && current.contains(label)) { "ours" } else { "other" };
        return Some((label.into(), role.into()));
    }
    if current.contains("被告人") && speaker.starts_with("被告") { return None; }
    for (claimant, respondent) in [
        ("劳动者", "用人单位"), ("申请执行人", "被执行人"), ("再审申请人", "再审被申请人"),
        ("上诉人", "被上诉人"), ("申请人", "被申请人"), ("原告", "被告"),
    ] {
        let defending = current.contains(respondent);
        if !defending && !current.contains(claimant) {
            continue;
        }
        let party = if claimant == "再审申请人" {
            speaker.strip_prefix("再审").unwrap_or(speaker)
        } else {
            speaker
        };
        let is_defending = party.starts_with(respondent.trim_start_matches("再审"));
        if !is_defending && !party.starts_with(claimant.trim_start_matches("再审")) {
            return None;
        }
        let role = if is_defending == defending { "ours" } else { "opposing" };
        let position = if is_defending { respondent } else { claimant };
        let label = if introduced.is_none() {
            // A question to the defendant can be answered by the party or counsel.
            format!("{position}方（推定）")
        } else if mandate.is_some() || text.contains("代理人")
            || text.starts_with("我代表") || text.starts_with("本人代表") {
            format!("{position}代理人")
        } else {
            position.to_owned()
        };
        return Some((label, role.into()));
    }
    None
}

fn build_legal_whisper_prompt(case_name: &str, our_party: &str, opposing_party: &str, prev_text: &str) -> String {
    let mut parts = vec![
        "以下是中国法院民事诉讼或仲裁庭审简体中文笔录，包含审判长、仲裁员、原告、被告、申请人、被申请人、委托诉讼代理人、举证、质证、诉讼请求、违约金、合同效力、事实调查等内容。".to_string(),
    ];
    if !case_name.trim().is_empty() {
        parts.push(format!("案件名称：{}。", case_name.trim()));
    }
    if !our_party.trim().is_empty() || !opposing_party.trim().is_empty() {
        parts.push(format!(
            "当事人：{}、{}。",
            our_party.trim(),
            opposing_party.trim()
        ));
    }
    if !prev_text.trim().is_empty() {
        let tail: String = prev_text.chars().rev().take(36).collect::<String>().chars().rev().collect();
        parts.push(format!("前文：{}", tail));
    }
    parts.join("")
}

fn run_whisper_on_wav(
    app: &AppHandle,
    model_path: &Path,
    wav_path: &Path,
    prompt_override: Option<&str>,
) -> Result<String, String> {
    let (bin, lib_dir) =
        find_asr_binary(app).ok_or_else(|| "未找到内置离线语音转写引擎".to_string())?;
    whisper_command(&bin, &lib_dir, model_path, WhisperInput::File(wav_path), prompt_override)
}

enum WhisperInput<'a> {
    File(&'a Path),
    Memory(Vec<u8>),
}

fn whisper_command(
    bin: &Path, lib_dir: &Path, model_path: &Path, input: WhisperInput<'_>, prompt_override: Option<&str>,
) -> Result<String, String> {
    let default_prompt = "以下是中国法院民事诉讼或仲裁庭审简体中文笔录，包含审判长、仲裁员、原告、被告、委托诉讼代理人、案号、违约金、证据质证等内容。";
    let prompt = prompt_override.unwrap_or(default_prompt);

    let mut cmd = Command::new(bin);
    cmd.env("GGML_BACKEND_SEARCH_PATH", &lib_dir)
        .env("DYLD_LIBRARY_PATH", &lib_dir)
        .args([
            "-m",
            &model_path.to_string_lossy(),
            "-l",
            "zh",
            "--no-timestamps",
            "-nt",
            "-bs",
            "1",
            "-bo",
            "1",
            "-t",
            "6",
            "--prompt",
            prompt,
        ]);
    match &input {
        WhisperInput::File(path) => { cmd.arg("-f").arg(path).stdin(Stdio::null()); }
        WhisperInput::Memory(_) => {
            // The CLI requires an explicit text sink when reading stdin.
            cmd.args(["-otxt", "-of", "-", "-f", "-"]).stdin(Stdio::piped());
        }
    }
    let mut child = cmd.stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动语音转写引擎失败: {e}"))?;
    let writer = if let WhisperInput::Memory(wav) = input {
        let mut stdin = child.stdin.take().ok_or("无法传入音频")?;
        Some(std::thread::spawn(move || stdin.write_all(&wav)))
    } else { None };
    // Drain concurrently: a stalled CLI must never block every later utterance.
    let mut pipe = child.stdout.take().ok_or("无法读取转写结果")?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.read_to_end(&mut bytes).map(|_| bytes)
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(25);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                if let Some(writer) = writer { let _ = writer.join(); }
                return Err("离线语音引擎超时或中断".into());
            }
        }
    };
    if let Some(writer) = writer {
        writer.join().map_err(|_| "传入音频中断")?.map_err(|_| "传入音频失败")?;
    }
    let bytes = reader.join().map_err(|_| "读取转写结果中断")?.map_err(|e| e.to_string())?;
    if !status.success() { return Err(format!("离线转写失败（{status}）")); }
    let raw = String::from_utf8_lossy(&bytes).trim().to_string();
    // Clean up Whisper bracket artifacts like [音乐] / (空白)
    let cleaned: String = raw
        .lines()
        .map(|l| l.trim())
        .filter(|l| {
            !l.is_empty()
                && !matches!(*l, "[音乐]" | "(音乐)" | "[空白]" | "(空白)" | "[静音]" | "[BLANK_AUDIO]" | "[MUSIC]")
                && *l != "谢谢观看"
                && *l != "请不吝点赞"
        })
        .collect::<Vec<_>>()
        .join(" ");
    Ok(cleaned.trim().to_string())
}

#[tauri::command]
pub fn get_hearing_engine_status(app: AppHandle) -> Result<HearingEngineStatus, String> {
    let models_dir = models_asr_dir()?;
    let mut models = Vec::new();
    for (id, label, filename, size_mb, desc) in MODEL_SPECS {
        let p = models_dir.join(filename);
        let downloaded = model_file_ready(&p, *size_mb);
        let bytes = if downloaded {
            fs::symlink_metadata(&p).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };
        models.push(AsrModelInfo {
            id: id.to_string(),
            label: label.to_string(),
            filename: filename.to_string(),
            size_mb: *size_mb,
            description: desc.to_string(),
            downloaded,
            file_size_mb: (bytes as f64) / (1024.0 * 1024.0),
        });
    }
    models.push(pack::info(&models_dir));
    models.push(pack::check_info(&models_dir));
    models.push(pack::split_info(&models_dir));
    let active_model_id = pick_active_model(&models_dir).map(|(id, _)| id);
    let (asr_binary_ready, asr_binary_path) = match find_asr_binary(&app) {
        Some((p, _)) => (true, p.to_string_lossy().to_string()),
        None => (false, String::new()),
    };

    let (vp, voiceprint_legacy, voiceprint_error) = match voiceprint::load() {
        Ok((value, legacy)) => (value, legacy, None),
        Err(error) => (None, false, Some(error)),
    };

    let mut input_devices = cpal::default_host().input_devices().ok().into_iter()
        .flatten().filter_map(|d| d.name().ok()).collect::<Vec<_>>();
    input_devices.sort();
    input_devices.dedup();
    Ok(HearingEngineStatus {
        input_devices,
        default_input_device: current_default_input_device_name(),
        asr_binary_ready,
        asr_binary_path,
        models,
        active_model_id,
        voiceprint_registered: vp.is_some(),
        voiceprint_legacy,
        voiceprint_error,
        voiceprint_label: vp.map(|v| v.label).unwrap_or_default(),
    })
}

#[tauri::command]
pub async fn download_asr_model(app: AppHandle, model_id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if model_id == pack::ID || model_id == pack::CHECK_ID || model_id == pack::SPLIT_ID {
            let dir = models_asr_dir()?;
            return pack::install(&app, &dir, &model_id);
        }
        let spec = MODEL_SPECS
            .iter()
            .find(|(id, _, _, _, _)| *id == model_id)
            .ok_or_else(|| format!("未知的语音模型: {}", model_id))?;
        let filename = spec.2;
        // Upstream LFS object ids and sherpa-onnx release digest, also required for mirrors.
        let expected = match filename {
            "ggml-small-q5_1.bin" => "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
            "ggml-medium-q5_0.bin" => "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",
            "ggml-large-v3-turbo-q5_0.bin" => "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
            SPEAKER_MODEL_FILENAME => "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25",
            _ => return Err("模型缺少校验值".into()),
        };
        let est_total_bytes = spec.3 * 1024 * 1024;
        let models_dir = models_asr_dir()?;
        let final_path = models_dir.join(filename);
        if fs::symlink_metadata(&final_path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err("拒绝覆盖模型符号链接".into());
        }
        let tmp_path = models_dir.join(format!("{}.{}.downloading", filename, Local::now().timestamp_nanos_opt().unwrap_or_default()));

        let urls: Vec<String> = if model_id == SPEAKER_MODEL_ID {
            vec![
                format!(
                    "https://ghfast.top/https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/{}",
                    filename
                ),
                format!(
                    "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/{}",
                    filename
                ),
            ]
        } else {
            vec![
                format!("https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/{}", filename),
                format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{}", filename),
            ]
        };

        let mut last_err = String::new();
        'urls: for url in &urls {
            let _ = fs::remove_file(&tmp_path);
            let mut child = match Command::new("/usr/bin/curl")
                .args(["-q", "-L", "--proto", "=https", "--connect-timeout", "15", "--max-time", "1800", "--fail", "--silent", "--show-error", "-o"])
                .arg(&tmp_path)
                .arg(url)
                .stderr(Stdio::piped())
                .spawn()
            {
                Ok(c) => c,
                Err(e) => {
                    last_err = format!("启动下载失败: {e}");
                    continue;
                }
            };

            // Poll file size every 400ms to emit smooth progress events
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if status.success()
                            && fs::metadata(&tmp_path)
                                .map(|m| m.len() > 5_000_000)
                                .unwrap_or(false)
                        {
                            match crate::toolkit::sha256_file(&tmp_path) {
                                Ok(hash) if hash == expected => {}
                                Ok(_) => {
                                    last_err = "模型 SHA-256 校验失败".into();
                                    let _ = fs::remove_file(&tmp_path);
                                    break;
                                }
                                Err(e) => {
                                    last_err = format!("模型 SHA-256 校验失败：{e}");
                                    let _ = fs::remove_file(&tmp_path);
                                    break;
                                }
                            }
                            if let Err(e) = install_downloaded_model(
                                &models_dir,
                                &tmp_path,
                                &final_path,
                                filename,
                            ) {
                                let _ = fs::remove_file(&tmp_path);
                                last_err = e;
                                break 'urls;
                            }
                            let _ = app.emit(
                                "clearfolio://asr-download-progress",
                                AsrDownloadProgress {
                                    model_id: model_id.clone(),
                                    downloaded_bytes: est_total_bytes,
                                    total_bytes: est_total_bytes,
                                    percent: 100,
                                    done: true,
                                    error: None,
                                },
                            );
                            return Ok(final_path.to_string_lossy().to_string());
                        } else {
                            let mut err_buf = String::new();
                            if let Some(mut se) = child.stderr.take() {
                                let _ = se.read_to_string(&mut err_buf);
                            }
                            last_err = format!("下载失败: {}", err_buf.trim());
                            let _ = fs::remove_file(&tmp_path);
                            break;
                        }
                    }
                    Ok(None) => {
                        let cur = fs::metadata(&tmp_path).map(|m| m.len()).unwrap_or(0);
                        let pct = ((cur as f64 / est_total_bytes as f64) * 99.0).min(99.0) as u8;
                        let _ = app.emit(
                            "clearfolio://asr-download-progress",
                            AsrDownloadProgress {
                                model_id: model_id.clone(),
                                downloaded_bytes: cur,
                                total_bytes: est_total_bytes,
                                percent: pct,
                                done: false,
                                error: None,
                            },
                        );
                        std::thread::sleep(std::time::Duration::from_millis(400));
                    }
                    Err(e) => {
                        last_err = format!("监控下载进程异常: {e}");
                        break;
                    }
                }
            }
        }

        let _ = app.emit(
            "clearfolio://asr-download-progress",
            AsrDownloadProgress {
                model_id,
                downloaded_bytes: 0,
                total_bytes: est_total_bytes,
                percent: 0,
                done: true,
                error: Some(last_err.clone()),
            },
        );
        Err(last_err)
    })
    .await
    .map_err(|e| format!("模型下载任务异常: {e}"))?
}

#[tauri::command]
pub async fn delete_asr_model(model_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if live::in_use() { return Err("正在使用麦克风，请在本场结束后移除模型".into()); }
        if model_id == pack::ID || model_id == pack::CHECK_ID || model_id == pack::SPLIT_ID {
            let dir = models_asr_dir()?;
            let _exclusive = model_lease(&dir, true)?;
            let pack_dir = dir.join(&model_id);
            return match fs::symlink_metadata(&pack_dir) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Ok(m) if m.file_type().is_symlink() => Err("拒绝移除链接目录".into()),
                Ok(_) => crate::move_to_user_trash_or_remove(&pack_dir).map(|_| ()),
                Err(e) => Err(format!("读取模型目录状态失败: {e}")),
            };
        }
        let spec = MODEL_SPECS
            .iter()
            .find(|(id, _, _, _, _)| *id == model_id)
            .ok_or_else(|| "未知模型".to_string())?;
        let models_dir = models_asr_dir()?;
        let _exclusive = model_lease(&models_dir, true)?;
        let p = models_dir.join(spec.2);
        if fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err("拒绝移除链接文件".into());
        }
        if spec.2 == SPEAKER_MODEL_FILENAME {
            *SPEAKER_WORKER.lock().map_err(|_| "声纹程序正在退出，请重试")? = None;
        }
        if p.exists() {
            fs::remove_file(p).map_err(|e| format!("删除模型失败: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("移除模型任务中断: {e}"))?
}

#[tauri::command]
pub fn register_my_voiceprint(app: AppHandle, wav_base64: String, speaker_label: String) -> Result<String, String> {
    let _lease = model_lease(&models_asr_dir()?, false)?;
    let wav = decode_base64(&wav_base64)?;
    let (samples, sr) = parse_wav_pcm16(&wav)?;
    if rms_energy(&samples) < 0.002 {
        return Err("录音音量过小或麦克风静音，请确认系统已允许 Folion Beta 访问麦克风并清晰朗读 5–6 秒".into());
    }
    let (emb, _) = extract_best_speaker_embedding(&app, &samples, sr);
    let label = if speaker_label.trim().is_empty() {
        "我方代理人".to_string()
    } else {
        speaker_label.trim().to_string()
    };
    let stored = StoredVoiceprint {
        label: label.clone(),
        embedding: emb,
        created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    };
    voiceprint::save(&stored)?;
    Ok(label)
}

#[tauri::command]
pub fn delete_my_voiceprint() -> Result<(), String> {
    voiceprint::delete()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HearingChunkReq {
    pub session_id: String,
    pub wav_base64: String,
    #[serde(default)]
    pub prev_speaker_role: String,
    #[serde(default)]
    pub prev_text: String,
    #[serde(default)]
    pub opposing_party: String,
    #[serde(default)]
    pub our_role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HearingUtteranceResult {
    pub skipped: bool,
    #[serde(default)]
    pub short_speech: bool,
    #[serde(default)]
    pub continuation: bool,
    #[serde(default)]
    pub voice_continuation: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub backfill_clusters: Vec<String>,
    #[serde(default)]
    pub review_reason: Option<String>,
    #[serde(default)]
    pub alternative_text: Option<String>,
    #[serde(default)]
    pub additional_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidate_sources: Option<[String; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recognition_delay_ms: Option<u64>,
    #[serde(default)]
    pub replay_id: Option<String>,
    #[serde(default)]
    pub replay_remaining_ms: Option<u64>,
    pub text: String,
    pub cluster_id: String,
    pub speaker_label: String,
    pub speaker_role: String, // "judge" | "ours" | "opposing" | "other"
    pub match_reason: String,
    pub time: String,
    pub relabel_cluster: Option<(String, String, String)>, // (cluster_id, new_label, new_role)
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub proceeding_id: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
}

#[test]
fn speaker_continuity_needs_timbre_and_cannot_depend_on_loudness_alone() {
    let session = Uuid::new_v4().to_string();
    let identify = |sim: f32, level: f32| {
        let mut vector = vec![0.; 192];
        vector[0] = sim;
        vector[1] = (1.-sim*sim).sqrt();
        assign_speaker_for_chunk(&session, vector, (&vec![level;16000],16000),
            "模拟发言", "", "", "", "原告").0
    };
    let a = identify(1., 0.04);
    assert_eq!(a, identify(0.43, 0.035));
    assert_eq!(a, identify(0.95, 0.002));
    assert_ne!(a, identify(0.1, 0.002));
}

#[test]
fn audit4_cached_enrollment_cannot_authorize_an_ordinary_match() {
    let session = Uuid::new_v4().to_string();
    let mut vector = vec![0.; 192];
    vector[0] = 1.;
    {
        let mut map = clusters_map().lock().unwrap();
        session_clusters(&mut map, &session).push(TempSpeakerCluster {
            cluster_id: "ours-vp".into(), label: "模拟我方".into(), role: "ours".into(),
            embedding: vector.clone(), sample_count: 1, level_db: Some(-20.),
            heard: std::time::Instant::now(), manually_labeled: false,
        });
    }
    let (key, _, role, _, _) = assign_speaker_for_chunk(&session, vector, (&[0.1;16000],16000),
        "模拟发言", "", "", "", "原告");
    assert_ne!(key, "ours-vp");
    assert_ne!(role, "ours");
}

// Caller holds the enrollment lock and has verified the current registration.
fn label_enrolled_speaker(session_id: &str, vp: StoredVoiceprint, level_db: Option<f32>,
    sim: f32, neural: bool) -> (String, String, String, String, Option<(String, String, String)>) {
    let now = std::time::Instant::now();
    let mut map = clusters_map().lock().unwrap_or_else(|err| err.into_inner());
    let list = session_clusters(&mut map, session_id);
    if let Some(c) = list.iter().find(|c| c.cluster_id == "ours-vp" && c.manually_labeled) {
        return (c.cluster_id.clone(), c.label.clone(), c.role.clone(), "人工更正".into(), None);
    }
    if let Some(c) = list.iter_mut().find(|c| c.cluster_id == "ours-vp") {
        c.heard = now;
        c.level_db = level_db;
        // Never add enrolled audio to ordinary speaker matching.
    } else {
        list.push(TempSpeakerCluster {
            cluster_id: "ours-vp".into(), label: vp.label.clone(), role: "ours".into(),
            embedding: Vec::new(), sample_count: 1, level_db, heard: now, manually_labeled: false,
        });
    }
    return (
        "ours-vp".into(),
        vp.label,
        "ours".into(),
        format!(
            "{}声纹匹配 ({:.0}%)",
            if neural { "CAM++ 神经" } else { "基础" },
            sim * 100.0
        ),
        None,
    );
}

fn assign_speaker_for_chunk(
    session_id: &str,
    embedding: Vec<f32>,
    audio: (&[f32], u32),
    text: &str,
    prev_speaker_role: &str,
    prev_text: &str,
    opposing_party: &str,
    our_role: &str,
) -> (String, String, String, String, Option<(String, String, String)>) {
    let is_neural = embedding.len() >= 128;
    // Cosine thresholds for the installed speaker encoder and legacy profiles.
    let vp_threshold = if is_neural { 0.58 } else { 0.87 };
    let level = turns::level(audio.0);
    let level_db = (level > 0.).then(|| 20. * level.log10());
    let now = std::time::Instant::now();

    // 1. Check voluntary registered our-side voiceprint first
    // Keep a registration change from racing its in-memory label.
    let enrollment = voiceprint::WRITE.lock().ok();
    let my_vp = enrollment.as_ref().and_then(|_| voiceprint::load().ok()?.0);
    if let Some(vp) = my_vp {
        let legacy = (is_neural && vp.embedding.len() == 32)
            .then(|| extract_voiceprint_embedding(audio.0, audio.1));
        let probe = legacy.as_ref().unwrap_or(&embedding);
        if vp.embedding.len() == probe.len() {
            let vp_threshold = if legacy.is_some() { 0.87 } else { vp_threshold };
            let sim = cosine_similarity(probe, &vp.embedding);
            if sim >= vp_threshold && !is_judge_utterance(text) {
                return label_enrolled_speaker(session_id, vp, level_db, sim, probe.len() >= 128);
            }
        }
    }

    drop(enrollment);

    // 2. Match or create ephemeral session cluster (never stored cross-case!)
    let mut map = clusters_map().lock().unwrap_or_else(|err| err.into_inner());
    let list = session_clusters(&mut map, session_id);

    let recent = list.iter().enumerate().filter(|(_, c)| c.cluster_id != "ours-vp")
        .max_by_key(|(_, c)| c.heard)
        .filter(|(_, c)| now.saturating_duration_since(c.heard).as_secs() < 15)
        .map(|(i, _)| i);
    let mut best_idx: Option<(usize, f32)> = None;
    for (i, c) in list.iter().enumerate() {
        if c.cluster_id == "ours-vp" || c.embedding.len() != embedding.len() {
            continue;
        }
        let sim = cosine_similarity(&embedding, &c.embedding);
        // A similar apparent distance may support continuity only for an
        // already similar voice. A clear match survives microphone movement.
        let nearby = level_db.zip(c.level_db).is_some_and(|(a,b)| (a-b).abs() < 8.0);
        let exchange = (c.role == "judge" && judicial_call(prev_text).is_some())
            || (c.role != "judge" && is_judge_utterance(text));
        let threshold = if !is_neural { 0.84 }
            else if recent == Some(i) && nearby && !exchange { 0.40 }
            else { 0.50 };
        if sim >= threshold && best_idx.map(|b| sim > b.1).unwrap_or(true) {
            best_idx = Some((i, sim));
        }
    }

    let idx = if let Some((i, similarity)) = best_idx {
        // Running average update of cluster centroid
        let c = &mut list[i];
        c.heard = now;
        // Borderline continuations must not gradually change the group identity.
        if similarity >= 0.50 {
            c.level_db = level_db;
            let n = c.sample_count as f32;
            for (cv, ev) in c.embedding.iter_mut().zip(embedding.iter()) {
                *cv = (*cv * n + *ev) / (n + 1.0);
            }
            let norm: f32 = c.embedding.iter().map(|v| v * v).sum::<f32>().sqrt();
            if norm > 1e-6 {
                for cv in &mut c.embedding {
                    *cv /= norm;
                }
            }
            c.sample_count += 1;
        }
        i
    } else {
        let num = list.len() + 1;
        list.push(TempSpeakerCluster {
            cluster_id: format!("spk-{}-{num}", Uuid::new_v4()),
            label: format!("说话人 {}", num),
            role: "other".into(),
            embedding,
            sample_count: 1, level_db, heard: now,
            manually_labeled: false,
        });
        list.len() - 1
    };

    // 3. Semantic identification (Judge opening phrases / Party roll-call)
    let mut relabel = None;
    let mut reason = if !is_neural { "基础音色匹配 · 待核对" }
        else if best_idx.is_some_and(|(_, score)| score < 0.50) { "音色相近 · 参考收音强度续接" }
        else { "本机 CAM++ 分人" }.to_string();
    if let Some((sem_label, sem_role)) =
        infer_role_from_semantics(text, prev_speaker_role, prev_text, opposing_party, our_role)
    {
        let c = &mut list[idx];
        if c.role == "other" && !c.manually_labeled {
            let changed = c.label != sem_label || c.role != sem_role;
            c.label = sem_label.clone();
            c.role = sem_role.clone();
            if changed {
                relabel = Some((c.cluster_id.clone(), sem_label, sem_role.clone()));
            }
            reason = if sem_role == "judge" {
                "根据主持庭审用语推断".into()
            } else {
                "根据当前程序推断发言方".into()
            };
        }
    }

    let c = &list[idx];
    (
        c.cluster_id.clone(),
        c.label.clone(),
        c.role.clone(),
        reason,
        relabel,
    )
}

#[tauri::command]
pub async fn transcribe_hearing_chunk(
    app: AppHandle,
    req: HearingChunkReq,
) -> Result<HearingUtteranceResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let models_dir = models_asr_dir()?;
        let _lease = model_lease(&models_dir, false)?;
        let (_, model_path) = pick_active_model(&models_dir).ok_or_else(|| {
            "尚未下载中文离线语音模型，请先前往「设置 → 庭审与语音」一键下载".to_string()
        })?;

        let wav = decode_base64(&req.wav_base64)?;
        let (samples, sr) = parse_wav_pcm16(&wav)?;
        // Skip silent chunks cleanly so Whisper never hallucinates
        if !turns::signal(&samples) {
            return Ok(HearingUtteranceResult {
                skipped: true,
                short_speech: false,
                continuation: false, voice_continuation: false, backfill_clusters: vec![],
                review_reason: None,
                alternative_text: None,
                additional_text: None, candidate_sources: None, recognition_delay_ms: None,
                replay_id: None,
                replay_remaining_ms: None,
                text: String::new(),
                cluster_id: String::new(),
                speaker_label: String::new(),
                speaker_role: "other".into(),
                match_reason: String::new(),
                time: Local::now().format("%H:%M:%S").to_string(),
                relabel_cluster: None,
                case_id: None,
                proceeding_id: None,
                session_id: Some(req.session_id.clone()),
                task_id: None,
            });
        }

        let tmp_dir = app_support_dir()?.join("vault").join("_asr_tmp");
        fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
        let wav_path = tmp_dir.join(format!("chunk_{}.wav", Uuid::new_v4()));
        let cleanup = TemporaryWav(&wav_path);
        let prepared = turns::prepare(&samples, sr as usize).ok_or("音频数据为空")?;
        write_pcm16_wav(&prepared, sr, &wav_path)?;

        let text = run_whisper_on_wav(&app, &model_path, &wav_path, None);
        drop(cleanup);
        let text = text?;

        if text.trim().is_empty() {
            return Ok(HearingUtteranceResult {
                skipped: true,
                short_speech: false,
                continuation: false, voice_continuation: false, backfill_clusters: vec![],
                review_reason: None,
                alternative_text: None,
                additional_text: None, candidate_sources: None, recognition_delay_ms: None,
                replay_id: None,
                replay_remaining_ms: None,
                text: String::new(),
                cluster_id: String::new(),
                speaker_label: String::new(),
                speaker_role: "other".into(),
                match_reason: String::new(),
                time: Local::now().format("%H:%M:%S").to_string(),
                relabel_cluster: None,
                case_id: None,
                proceeding_id: None,
                session_id: Some(req.session_id.clone()),
                task_id: None,
            });
        }

        let (emb, _) = extract_best_speaker_embedding(&app, &samples, sr);
        let (cluster_id, speaker_label, speaker_role, match_reason, relabel_cluster) =
            assign_speaker_for_chunk(
                &req.session_id,
                emb,
                (&samples, sr),
                &text,
                &req.prev_speaker_role,
                &req.prev_text,
                &req.opposing_party,
                &req.our_role,
            );

        Ok(HearingUtteranceResult {
            skipped: false,
            short_speech: false,
            continuation: false, voice_continuation: false, backfill_clusters: vec![],
            review_reason: None,
            alternative_text: None,
            additional_text: None, candidate_sources: None, recognition_delay_ms: None,
            replay_id: None,
            replay_remaining_ms: None,
            text,
            cluster_id,
            speaker_label,
            speaker_role,
            match_reason,
            time: Local::now().format("%H:%M:%S").to_string(),
            relabel_cluster,
            case_id: None,
            proceeding_id: None,
            session_id: Some(req.session_id.clone()),
            task_id: None,
        })
    })
    .await
    .map_err(|e| format!("实时转写任务异常: {e}"))?
}

#[tauri::command]
pub fn relabel_hearing_cluster(
    session_id: String,
    cluster_id: String,
    new_label: String,
    new_role: String,
) -> Result<(), String> {
    let mut map = clusters_map().lock().unwrap_or_else(|err| err.into_inner());
    if let Some(list) = map.get_mut(&session_id) {
        if let Some(c) = list.iter_mut().find(|x| x.cluster_id == cluster_id) {
            c.label = new_label;
            c.role = new_role;
            c.manually_labeled = true;
            return Ok(());
        }
    }
    Err("本场实时声纹已失效".into())
}

// Used only for generated paths in the private ASR scratch directory.
struct TemporaryWav<'a>(&'a Path);
impl Drop for TemporaryWav<'_> {
    fn drop(&mut self) { let _ = fs::remove_file(self.0); }
}

#[test]
fn failed_audio_conversion_does_not_leave_partial_audio() {
    let path = app_support_dir().unwrap().join("partial-conversion.wav");
    let simulate_failure = || -> Result<(), String> {
        let _cleanup = TemporaryWav(&path);
        fs::write(&path, b"partial").unwrap();
        Err("conversion failed".into())
    };
    assert!(simulate_failure().is_err());
    assert!(!path.exists());
}

fn write_pcm16_wav(samples: &[f32], sample_rate: u32, path: &Path) -> Result<(), String> {
    fs::write(path, pcm16_wav(samples, sample_rate)).map_err(|e| format!("写入分片 WAV 失败: {e}"))
}

fn pcm16_wav(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVEfmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
    buf.extend_from_slice(&1u16.to_le_bytes()); // mono
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    buf.extend_from_slice(&2u16.to_le_bytes());
    buf.extend_from_slice(&16u16.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        buf.extend_from_slice(&v.to_le_bytes());
    }
    buf
}

fn live_recognizer_input(samples: &[f32]) -> Option<std::borrow::Cow<'_, [f32]>> {
    turns::prepare(samples, 16000)
}

#[test]
fn short_live_tail_is_padded_only_for_recognition() {
    let tail = vec![0.03; 4800];
    let input = live_recognizer_input(&tail).unwrap();
    assert_eq!(input.len(), 16000);
    assert_eq!(&input[..4800], &tail);
    assert!(input[4800..].iter().all(|v| *v == 0.0));
    assert!(live_recognizer_input(&[0.0; 4800]).is_none());
}

// Resolve all speech segments before changing speaker clusters. Positions refer
// to the original recording, including silence and unrecognized intervals.
fn collect_import_turns(
    samples: &[f32],
    sr: u32,
    mut boundaries: impl FnMut(&[f32]) -> Vec<usize>,
    mut recognize: impl FnMut(usize, &[f32]) -> Result<String, String>,
) -> Result<Vec<(std::ops::Range<usize>, String)>, String> {
    let mut segments = Vec::new();
    let segment_len = (sr as usize).checked_mul(12).filter(|len| *len > 0)
        .ok_or("录音采样率无效")?;
    let mut index = 0;
    for (block, samples) in samples.chunks(segment_len).enumerate() {
        let base = block * segment_len;
        let mut start = 0;
        for end in boundaries(samples).into_iter().chain([samples.len()]) {
            let range = base+start..base+end;
            let chunk = &samples[start..end];
            start = end;
            let idx = index;
            index += 1;
            let Some(prepared) = turns::prepare(chunk, sr as usize) else { continue; };
            let input = prepared.as_ref();
            let text = recognize(idx, input).map_err(|error| {
                let seconds = range.start / sr as usize;
                format!("第{}段（{:02}:{:02}）转写失败，本次未导入任何片段。{}", idx + 1, seconds / 60, seconds % 60, error)
            })?;
            if !text.trim().is_empty() { segments.push((range, text)); }
        }
    }
    Ok(segments)
}

#[cfg(test)]
fn collect_import_segments(
    samples: &[f32], sr: u32, recognize: impl FnMut(usize, &[f32]) -> Result<String, String>,
) -> Result<Vec<(usize, String)>, String> {
    Ok(collect_import_turns(samples, sr, |_| vec![], recognize)?
        .into_iter().map(|(r,t)| (r.start / (sr as usize * 12), t)).collect())
}

#[test]
fn imports_keep_original_offsets_after_speaker_changes() {
    let frames = vec![0.3; 1400];
    let chunks = collect_import_turns(&frames, 100,
        |s| if s.len() > 400 { vec![400, 900] } else { vec![] },
        |idx,_| Ok(format!("{idx}"))).unwrap();
    assert_eq!(chunks.iter().map(|(r,_)| r.clone()).collect::<Vec<_>>(),
        [0..400,400..900,900..1200,1200..1400]);
}

/// Offline post-hearing audio import (.m4a / .mp3 / .wav) using macOS native `afconvert` (zero ffmpeg needed!).
#[tauri::command]
pub async fn transcribe_imported_audio(
    app: AppHandle,
    session_id: String,
    audio_path: String,
    opposing_party: String,
    our_role: Option<String>,
) -> Result<Vec<HearingUtteranceResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let src = expand_tilde(&audio_path);
        if !src.exists() {
            return Err("所选录音文件不存在".into());
        }
        let models_dir = models_asr_dir()?;
        let _lease = model_lease(&models_dir, false)?;
        let (_, model_path) = pick_active_model(&models_dir).ok_or_else(|| {
            "尚未下载中文离线语音模型，请先前往「设置 → 庭审与语音」一键下载".to_string()
        })?;

        let tmp_dir = app_support_dir()?.join("vault").join("_asr_tmp");
        fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
        let full_wav = tmp_dir.join(format!("import_{}.wav", Uuid::new_v4()));
        let cleanup = TemporaryWav(&full_wav);

        // macOS built-in afconvert: works on 100% of Macs with ZERO external dependencies!
        let conv = Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"])
            .arg(&src)
            .arg(&full_wav)
            .output()
            .map_err(|e| format!("音频格式转换失败: {e}"))?;
        if !conv.status.success() || !full_wav.exists() {
            return Err(format!(
                "无法转换此音频文件：{}",
                String::from_utf8_lossy(&conv.stderr).trim()
            ));
        }

        let wav_bytes = fs::read(&full_wav).map_err(|e| e.to_string())?;
        drop(cleanup);
        let (samples, sr) = parse_wav_pcm16(&wav_bytes)?;

        if sr != 16000 { return Err("转换后的采样率异常，请重新导入".into()); }
        let segments = collect_import_turns(&samples, sr, |s| turns::boundaries(&app, s), |seg_idx, chunk| {
            let seg_wav = tmp_dir.join(format!("seg_{}_{}.wav", Uuid::new_v4(), seg_idx));
            let _cleanup = TemporaryWav(&seg_wav);
            write_pcm16_wav(chunk, sr, &seg_wav)?;
            run_whisper_on_wav(&app, &model_path, &seg_wav, None)
        })?;
        let mut results = Vec::new();
        let mut prev_role = String::new();
        let mut prev_text = String::new();
        for (range, txt) in segments {
            let total_secs = range.start / sr as usize;
            let chunk = &samples[range];
            let (emb, _) = extract_best_speaker_embedding(&app, chunk, sr);
            let (cluster_id, speaker_label, speaker_role, match_reason, relabel_cluster) =
                assign_speaker_for_chunk(
                    &session_id,
                    emb,
                    (chunk, sr),
                    &txt,
                    &prev_role,
                    &prev_text,
                    &opposing_party,
                    our_role.as_deref().unwrap_or_default(),
                );

            let time_str = format!("{:02}:{:02}", total_secs / 60, total_secs % 60);
            prev_role = speaker_role.clone();
            prev_text = txt.clone();

            results.push(HearingUtteranceResult {
                skipped: false,
                short_speech: false,
                continuation: false, voice_continuation: false, backfill_clusters: vec![],
                review_reason: None,
                alternative_text: None,
                additional_text: None, candidate_sources: None, recognition_delay_ms: None,
                replay_id: None,
                replay_remaining_ms: None,
                text: txt,
                cluster_id,
                speaker_label,
                speaker_role,
                match_reason,
                time: time_str,
                relabel_cluster,
                case_id: None,
                proceeding_id: None,
                session_id: Some(session_id.clone()),
                task_id: None,
            });
        }

        Ok(results)
    })
    .await
    .map_err(|e| format!("导入录音转写异常: {e}"))?
}

// ========== Native macOS CoreAudio Microphone Capture (Zero WKWebView / External CLI Deps) ==========

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MicLevelEvent {
    pub task_id: Option<String>,
    pub elapsed_sec: f32,
    pub level: f32,
}

#[cfg(target_os = "macos")]
fn microphone_permission(status: i32) -> Result<(), String> {
    match status {
        3 => Ok(()), // AVAuthorizationStatusAuthorized
        1 => Err("此 Mac 的麦克风访问受到系统限制，请检查设备管理策略。".into()),
        2 => Err("麦克风访问被拒绝。请在「系统设置 → 隐私与安全性 → 麦克风」中允许 Folion Beta，然后重新打开应用。".into()),
        -1 => Err("等待麦克风授权超时，请处理系统提示后重试。".into()),
        _ => Err("未获得麦克风授权，请检查系统权限后重试。".into()),
    }
}

async fn authorize_microphone() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn folion_microphone_authorization() -> i32;
        }
        // SAFETY: The linked Objective-C helper takes no pointers and returns
        // the OS authorization status. Its completion block owns its semaphore.
        let status = tauri::async_runtime::spawn_blocking(|| unsafe {
            folion_microphone_authorization()
        }).await.map_err(|e| format!("检查麦克风权限失败：{e}"))?;
        microphone_permission(status)?;
    }
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn microphone_requires_explicit_os_approval() {
    for status in [-1, 0, 1, 2, 4] {
        assert!(microphone_permission(status).is_err());
    }
    assert!(microphone_permission(3).is_ok());
}

static MIC_DEVICE: Mutex<()> = Mutex::new(());
mod live;
mod boundary;
mod overlap;
mod segmenter;
mod capture;
mod pack;
mod mic_check;
mod retry;
mod separate;
mod sherpa;
mod whisper_worker;
mod sense_worker;
mod mandarin;
mod reconcile;
mod voice_pitch;
mod voice_turn;
mod local_pipeline;
#[cfg(all(test, target_os = "macos"))]
mod replay;
#[cfg(all(test, target_os = "macos"))]
mod replay_drift;
mod turns;
mod voiceprint;

#[tauri::command]
pub async fn test_hearing_mic(
    window: tauri::Window,
    input_device: Option<String>,
) -> Result<String, String> {
    let win_label = window.label().to_string();
    let cancel = ShortMicCancel::register(&win_label, ShortMicKind::Test);
    authorize_microphone().await?;
    tauri::async_runtime::spawn_blocking(move || {
        mic_check::run(
            input_device.as_deref().filter(|s| !s.trim().is_empty()),
            &cancel,
        )
    })
    .await
    .map_err(|_| "试音任务中断，请重新试音".to_string())?
}

#[tauri::command]
pub async fn test_hearing_readback(
    window: tauri::Window,
    app: AppHandle,
    input_device: Option<String>,
    far_field: bool,
) -> Result<String, String> {
    let win_label = window.label().to_string();
    let cancel = ShortMicCancel::register(&win_label, ShortMicKind::Test);
    authorize_microphone().await?;
    tauri::async_runtime::spawn_blocking(move || {
        mic_check::readback(
            &app,
            input_device.as_deref().filter(|s| !s.trim().is_empty()),
            far_field,
            &cancel,
        )
    })
    .await
    .map_err(|_| "试读中断，请重试".to_string())?
}

#[tauri::command]
pub fn cancel_hearing_mic_test(window: tauri::Window) {
    // Only the level test / readback of this window; a voiceprint enrollment
    // running in the same window must not be interrupted by a session switch.
    cancel_short_mic_window(window.label(), Some(ShortMicKind::Test));
}

#[tauri::command]
pub fn replay_hearing_clip(
    window: tauri::Window, task_id: String, case_id: Option<String>, proceeding_id: Option<String>,
    session_id: String, replay_id: String,
) -> Result<String, String> {
    let task = live::current(&task_id)?;
    let owner = capture::Owner {
        window: window.label().to_owned(), task_id, case_id, proceeding_id, session_id,
    };
    task.as_ref().and_then(|t| t.capture.get()).and_then(|c| c.audio(&owner, &replay_id))
        .ok_or_else(|| "该片段已过期或已停录，仅可回听本场最近 30 秒内的待核发言。".into())
}

#[tauri::command]
pub async fn retry_hearing_clip(
    window: tauri::Window, app: AppHandle, task_id: String, case_id: Option<String>,
    proceeding_id: Option<String>, session_id: String, replay_id: String,
) -> Result<String, String> {
    let owner = capture::Owner {
        window: window.label().to_owned(), task_id, case_id, proceeding_id, session_id,
    };
    tauri::async_runtime::spawn_blocking(move || retry::run(&app, owner, &replay_id))
        .await.map_err(|_| "本机重识别中断，请回听核对".to_string())?
}

#[derive(Serialize)]
pub struct SplitTrack {
    audio: String,
    text: String,
}

fn split_for_review(runtime: &Path, models: &Path, capture: &capture::Capture,
    owner: &capture::Owner, id: &str) -> Result<[SplitTrack;2],String> {
    let expired = "录音已停止或该重叠片段已过期。";
    let pcm = capture.mixed(owner,id).ok_or(expired)?;
    let dir = models.join(pack::SPLIT_ID);
    pack::verify_split(&dir)?;
    let [left,right] = separate::separate(&runtime.join("folion-separate"), &dir.join(pack::SPLIT_FILE), &pcm)?;
    let live = || capture.with_clip(owner,id, |_| ()).ok_or_else(|| expired.to_string());
    live()?;
    let check = models.join(pack::CHECK_ID);
    let mut worker = pack::verify_check(&check).ok().and_then(|_| sense_worker::SenseWorker::open(
        &runtime.join("folion-sense"), &check.join("model.int8.onnx"), &check.join("tokens.txt")).ok());
    let mut channel = |data:Vec<f32>| -> Result<SplitTrack,String> {
        live()?;
        let audio = crate::m3::encode_base64(&pcm16_wav(&data,16000));
        let input = live_recognizer_input(&data).ok_or("分离后未检测到人声")?;
        let text = worker.as_mut().and_then(|w| w.decode(&input).ok())
            .filter(|s| s.chars().any(char::is_alphanumeric)).unwrap_or_default();
        live()?;
        Ok(SplitTrack {audio,text})
    };
    Ok([channel(left)?,channel(right)?])
}

#[tauri::command]
pub async fn separate_hearing_clip(
    window: tauri::Window, app: AppHandle, task_id: String, case_id: Option<String>,
    proceeding_id: Option<String>, session_id: String, replay_id: String,
) -> Result<[SplitTrack; 2], String> {
    let owner = capture::Owner { window:window.label().to_owned(),task_id,case_id,proceeding_id,session_id };
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = retry::BUSY.try_lock().map_err(|_| "另一段原声正在复核，请稍后再试。")?;
        let task = live::current(&owner.task_id)?.ok_or("录音已停止")?;
        let capture = task.capture.get().ok_or("录音尚未就绪")?;
        let models = models_asr_dir()?;
        let _lease = model_lease(&models,false)?;
        let bin = speaker_binary(&app).ok_or("未找到语音程序")?;
        split_for_review(bin.parent().ok_or("未找到本机语音程序")?, &models, capture, &owner, &replay_id)
    }).await.map_err(|_| "本机分离中断，请回听原声".to_string())?
}

#[tauri::command]
pub async fn prepare_hearing_mic() -> Result<(), String> {
    authorize_microphone().await
}

#[tauri::command]
pub async fn switch_hearing_to_local(task_id: String) -> Result<(), String> {
    live::change(task_id, true).await
}

fn resample_to_16k(mono: &[f32], src_rate: u32) -> Vec<f32> {
    if mono.is_empty() || src_rate == 16000 {
        return mono.to_vec();
    }
    let ratio = src_rate as f64 / 16000.0;
    let out_len = ((mono.len() as f64) / ratio).floor().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let start = ((i as f64) * ratio).floor() as usize;
        let end = ((((i + 1) as f64) * ratio).ceil() as usize).min(mono.len());
        if start >= end {
            out.push(mono[start.min(mono.len() - 1)]);
        } else {
            let sum: f32 = mono[start..end].iter().sum();
            out.push(sum / (end - start) as f32);
        }
    }
    out
}

fn build_cpal_mono_stream(
    buffer: Arc<Mutex<Vec<f32>>>,
    peak_level: Arc<Mutex<f32>>,
) -> Result<(cpal::Stream, u32), String> {
    let err_flag = Arc::new(AtomicBool::new(false));
    let (stream, sr, _dev_name) =
        build_cpal_mono_stream_with_watchdog(buffer, peak_level, err_flag, Arc::default(), None)?;
    Ok((stream, sr))
}

fn current_default_input_device_name() -> Option<String> {
    let host = cpal::default_host();
    host.default_input_device().and_then(|d| d.name().ok())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MicDeviceChangedEvent {
    task_id: String,
    device_name: String,
    sample_rate: u32,
    switched: bool,
}

fn update_idle_ticks(idle: u32, arrived: &AtomicBool) -> u32 {
    if arrived.swap(false, Ordering::Relaxed) { 0 } else { idle.saturating_add(1) }
}

// CoreAudio can hold exclusive access even after pause() succeeds.
fn replace_input_stream<S>(
    stream: &mut Option<S>,
    pause: impl FnOnce(&S),
    drain: impl FnOnce(),
    mut open: impl FnMut(Option<&str>) -> Result<(S, u32, String), String>,
    fallback: Option<&str>,
) -> Result<(u32, String), String> {
    if let Some(old) = stream.take() {
        pause(&old);
        drop(old);
    }
    drain();
    let (next, rate, name) = match (open(None), fallback) {
        (Err(_), Some(previous)) => open(Some(previous))?,
        (result, _) => result?,
    };
    *stream = Some(next);
    Ok((rate, name))
}

fn build_cpal_mono_stream_with_watchdog(
    buffer: Arc<Mutex<Vec<f32>>>,
    peak_level: Arc<Mutex<f32>>,
    stream_error: Arc<AtomicBool>,
    arrived: Arc<AtomicBool>,
    fallback_name: Option<&str>,
) -> Result<(cpal::Stream, u32, String), String> {
    let host = cpal::default_host();
    let device = match fallback_name {
        None => host.default_input_device(),
        Some(name) => host.input_devices().ok()
            .and_then(|mut devices| devices.find(|d| d.name().ok().as_deref() == Some(name))),
    }
        .ok_or_else(|| "未检测到本机可用麦克风，请检查系统声音输入设置".to_string())?;
    let device_name = device.name().unwrap_or_else(|_| "系统默认麦克风".to_string());
    let supported = device
        .default_input_config()
        .map_err(|e| format!("读取麦克风配置失败（请确认已在 macOS「隐私与安全性 → 麦克风」允许 Folion Beta）: {e}"))?;
    let sample_rate = supported.sample_rate().0;
    let channels = supported.channels() as usize;
    let config: cpal::StreamConfig = supported.clone().into();

    let err_flag_cb = stream_error.clone();
    let err_fn = move |err| {
        eprintln!("CoreAudio stream error: {err}");
        err_flag_cb.store(true, Ordering::SeqCst);
    };

    let push_mono = move |mono_slice: &[f32]| {
        if mono_slice.is_empty() {
            return;
        }
        let rms = rms_energy(mono_slice);
        if let Ok(mut lv) = peak_level.lock() {
            let meter = if rms > 0.0 { ((rms.log10() * 20. + 84.) / 72.).clamp(0.01, 1.) } else { 0. };
            *lv = lv.max(meter);
        }
        if let Ok(mut b) = buffer.lock() {
            if b.len() < sample_rate as usize * 30 {
                b.extend_from_slice(mono_slice);
                arrived.store(true, Ordering::Relaxed);
            } else {
                stream_error.store(true, Ordering::SeqCst);
            }
        }
    };

    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => {
            let push = push_mono.clone();
            device.build_input_stream(
                &config,
                move |data: &[f32], _: &cpal::InputCallbackInfo| {
                    let mono = mix_channels(data.len(), channels, |i| data[i]);
                    push(&mono);
                },
                err_fn,
                None,
            )
        }
        cpal::SampleFormat::I16 => {
            let push = push_mono.clone();
            device.build_input_stream(
                &config,
                move |data: &[i16], _: &cpal::InputCallbackInfo| {
                    let mono = mix_channels(data.len(), channels, |i| data[i] as f32 / 32768.);
                    push(&mono);
                },
                err_fn,
                None,
            )
        }
        cpal::SampleFormat::U16 => {
            let push = push_mono.clone();
            device.build_input_stream(
                &config,
                move |data: &[u16], _: &cpal::InputCallbackInfo| {
                    let mono = mix_channels(data.len(), channels, |i| (data[i] as f32 - 32768.) / 32768.);
                    push(&mono);
                },
                err_fn,
                None,
            )
        }
        other => {
            return Err(format!("不支持的麦克风采样格式: {:?}", other));
        }
    }
    .map_err(|e| format!("打开本机麦克风流失败（请确认 macOS 已授予麦克风权限）: {e}"))?;

    stream
        .play()
        .map_err(|e| format!("启动本机麦克风采集失败: {e}"))?;
    Ok((stream, sample_rate, device_name))
}

#[tauri::command]
pub async fn record_my_voiceprint_native(
    window: tauri::Window,
    app: AppHandle,
    speaker_label: String,
    duration_secs: u64,
) -> Result<String, String> {
    let win_label = window.label().to_string();
    let cancel = ShortMicCancel::register(&win_label, ShortMicKind::Voiceprint);
    authorize_microphone().await?;
    let secs = duration_secs.clamp(3, 12);
    tauri::async_runtime::spawn_blocking(move || {
        let buf = Arc::new(Mutex::new(Vec::<f32>::new()));
        let peak = Arc::new(Mutex::new(0.0f32));
        let _lease = model_lease(&models_asr_dir()?, false)?;
        let _mic = MIC_DEVICE.try_lock().map_err(|_| "麦克风正在使用中，请先停止采音")?;
        if cancel.stopped() {
            return Err("窗口已关闭，已停止声纹采音".into());
        }
        let (stream, sr) = build_cpal_mono_stream(buf.clone(), peak.clone())?;

        let total_ms = secs * 1000;
        let step_ms = 120u64;
        let mut elapsed = 0u64;
        while elapsed < total_ms {
            if cancel.stopped() {
                drop(stream);
                return Err("窗口已关闭，已停止声纹采音".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(step_ms));
            elapsed += step_ms;
            let lv = peak.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or(0.0);
            let _ = app.emit(
                "clearfolio://mic-level",
                MicLevelEvent {
                    task_id: None,
                    elapsed_sec: (elapsed as f32 / 1000.0).min(secs as f32),
                    level: lv,
                },
            );
        }
        drop(stream);
        if cancel.stopped() {
            return Err("窗口已关闭，已停止声纹采音".into());
        }

        let raw = buf.lock().map(|v| v.clone()).unwrap_or_default();
        if raw.len() < (sr as usize) {
            return Err("未采集到有效麦克风数据，请检查 macOS「系统设置 → 隐私与安全性 → 麦克风」是否已勾选 Folion Beta".into());
        }
        let samples = resample_to_16k(&raw, sr);
        let energy = rms_energy(&samples);
        if energy < 0.002 {
            return Err("麦克风音量过小（可能处于静音或未授予麦克风权限），请靠近麦克风正常朗读后重试".into());
        }

        let (emb, is_neural) = extract_best_speaker_embedding(&app, &samples, 16000);
        let label = if speaker_label.trim().is_empty() {
            "我方代理人".to_string()
        } else {
            speaker_label.trim().to_string()
        };
        let stored = StoredVoiceprint {
            label: label.clone(),
            embedding: emb,
            created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        };
        voiceprint::save(&stored)?;
        Ok(format!(
            "已成功录入我方声纹（{} · {}）",
            label,
            if is_neural { "CAM++ 神经声纹" } else { "基础声纹，建议下载 27MB CAM++ 模型以获得高精区分" }
        ))
    })
    .await
    .map_err(|e| format!("本机声纹录制异常: {e}"))?
}

#[tauri::command]
pub async fn stop_hearing_mic_native(task_id: String) -> Result<(), String> {
    live::change(task_id, false).await
}

fn ensure_cloud_asr_bridge_script() -> Result<PathBuf, String> {
    let dir = app_support_dir()?.join("scripts");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let script = dir.join("cloud_asr_bridge.py");
    crate::m2::atomic_write_text(&script, EMBEDDED_CLOUD_ASR_BRIDGE_PY).map_err(|e| e.to_string())?;
    Ok(script)
}

fn find_python3_bin() -> String {
    for py in [
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
        "python3",
    ] {
        if Command::new(py).arg("--version").output().map(|o| o.status.success()).unwrap_or(false) {
            return py.to_string();
        }
    }
    "python3".to_string()
}

fn load_saved_workspace_config() -> WorkspaceConfig {
    if let Ok(dir) = app_support_dir() {
        let p = dir.join("config.json");
        if let Ok(raw) = fs::read_to_string(p) {
            if let Ok(cfg) = serde_json::from_str::<WorkspaceConfig>(&raw) {
                return cfg;
            }
        }
    }
    WorkspaceConfig::default()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAsrTestRequest {
    pub engine: String,
    pub xfyun_app_id: String,
    pub xfyun_api_key: String,
    pub tingwu_access_key_id: String,
    pub tingwu_access_key_secret: String,
    pub tingwu_app_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAsrTestResult {
    pub ok: bool,
    pub message: String,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HearingEngineFallbackEvent {
    pub task_id: String,
    pub reason: String,
    pub active_engine: String,
}

#[tauri::command]
pub async fn test_cloud_asr_connection(req: CloudAsrTestRequest) -> Result<CloudAsrTestResult, String> {
    tauri::async_runtime::spawn_blocking(move || test_cloud_connection_blocking(req))
        .await.map_err(|e| e.to_string())?
}

fn test_cloud_connection_blocking(req: CloudAsrTestRequest) -> Result<CloudAsrTestResult, String> {
    let script = ensure_cloud_asr_bridge_script()?;
    let py = find_python3_bin();
    let provider = if req.engine == "xfyun" { "xfyun" } else { "tingwu" };
    let out = Command::new(&py)
        .arg(&script)
        .arg("test")
        .arg(provider)
        .env("CF_XFYUN_APP_ID", req.xfyun_app_id.trim())
        .env("CF_XFYUN_API_KEY", req.xfyun_api_key.trim())
        .env("CF_TINGWU_AK_ID", req.tingwu_access_key_id.trim())
        .env("CF_TINGWU_AK_SECRET", req.tingwu_access_key_secret.trim())
        .env("CF_TINGWU_APP_KEY", req.tingwu_app_key.trim())
        .output()
        .map_err(|e| format!("启动云端测试桥接脚本失败：{e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let last_line = stdout.lines().last().unwrap_or("");
    serde_json::from_str::<CloudAsrTestResult>(last_line).map_err(|_| {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        format!(
            "云端连通性测试返回异常：{}",
            if !stderr.is_empty() { stderr } else { stdout }
        )
    })
}

fn samples_f32_to_pcm16_le(samples: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for &s in samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

// A provider ID is scoped to one connection. Missing IDs never name a shared speaker.
fn cloud_identity(session: &str, task: &str, id: Option<&str>, text: &str, mixed: bool)
    -> (String, String, String, String, Option<(String, String, String)>)
{
    if let Some(raw) = id {
        let (key, label, role) = resolve_cloud_speaker_label(session, &format!("{task}:{raw}"));
        return (key, label, role, "云端分人".into(), None);
    }
    let key = format!("unbound-{}", Uuid::new_v4());
    if mixed {
        return (key, "多人待核".into(), "other".into(), "可能多人发言，缺少可靠词时间".into(), None);
    }
    (key, "身份待核".into(), "other".into(),
        if is_judge_utterance(text) { "疑似庭审指令".into() } else { "缺少可靠分人信息".into() }, None)
}

#[test]
fn unknown_speakers_and_distinct_connections_cannot_share_a_role() {
    let next = |task, key| cloud_identity("fixture-cloud", task, key, "模拟答复", false);
    assert_ne!(next("a", None).0, next("a", None).0);
    let first = next("a", Some("1"));
    relabel_hearing_cluster("fixture-cloud".into(), first.0, "审判长".into(), "judge".into()).unwrap();
    assert_eq!(next("a", Some("1")).2, "judge");
    assert_eq!(next("b", Some("1")).2, "other");
}

fn resolve_cloud_speaker_label(session_id: &str, raw_speaker_id: &str) -> (String, String, String) {
    let mut reg = clusters_map().lock().unwrap_or_else(|err| err.into_inner());
    let clusters = session_clusters(&mut reg, session_id);
    if let Some(existing) = clusters.iter().find(|c| c.cluster_id == raw_speaker_id) {
        return (existing.cluster_id.clone(), existing.label.clone(), existing.role.clone());
    }
    let idx = clusters.len() + 1;
    let label = format!("说话人 {}", idx);
    let role = "other".to_string();
    clusters.push(TempSpeakerCluster {
        cluster_id: raw_speaker_id.to_string(),
        label: label.clone(),
        role: role.clone(),
        embedding: vec![],
        sample_count: 1, level_db: None, heard: std::time::Instant::now(),
        manually_labeled: false,
    });
    (raw_speaker_id.to_string(), label, role)
}

#[tauri::command]
pub async fn start_hearing_mic_native(
    app: AppHandle,
    window: tauri::Window,
    session_id: String,
    opposing_party: String,
    case_name: Option<String>,
    our_party: Option<String>,
    our_role: Option<String>,
    case_id: Option<String>,
    proceeding_id: Option<String>,
    task_id: Option<String>,
    expected_engine: String,
    input_device: Option<String>,
    far_field: Option<bool>,
) -> Result<(), String> {
    let locked = input_device.filter(|name| !name.trim().is_empty());
    let bound_case_id = case_id;
    let bound_proceeding_id = proceeding_id;
    let bound_task_id = task_id.unwrap_or_else(|| format!("task-{}", Uuid::new_v4()));
    let case_name_str = case_name.unwrap_or_default();
    let our_party_str = our_party.unwrap_or_default();
    let ws_cfg = load_saved_workspace_config();
    let requested_engine = ws_cfg.hearing_asr_engine.as_str();
    let cloud_provider: Option<&'static str> = match requested_engine {
        "xfyun" if !ws_cfg.xfyun_app_id.trim().is_empty() && !ws_cfg.xfyun_api_key.trim().is_empty() => {
            Some("xfyun")
        }
        "tingwu"
            if !ws_cfg.tingwu_access_key_id.trim().is_empty()
                && !ws_cfg.tingwu_access_key_secret.trim().is_empty()
                && !ws_cfg.tingwu_app_key.trim().is_empty() =>
        {
            Some("tingwu")
        }
        _ => None,
    };

    if expected_engine != cloud_provider.unwrap_or("local") {
        return Err("转写设置已变化，请确认当前引擎后重新开启".into());
    }
    let models_dir = models_asr_dir()?;
    let model_reader = model_lease(&models_dir, false)?;
    let far_field = far_field.unwrap_or(false);
    if far_field && !pack::info(&models_dir).downloaded {
        return Err("请先下载「实时字幕与多人分段」或关闭远场收音。".into());
    }
    let local_model_opt = find_asr_binary(&app).and_then(|_| pick_active_model(&models_dir)).map(|(_, p)| p);
    if cloud_provider.is_none() && local_model_opt.is_none() {
        return Err(
            "本机语音引擎或模型不可用，且未配置云端转写接口；请先前往「设置 → 庭审与语音」下载本机模型或配置讯飞/通义听悟"
                .to_string(),
        );
    }

    let lease = live::Control::claim(
        window.label().to_owned(),
        bound_task_id.clone(),
        cloud_provider.is_none(),
        local_model_opt.is_some(),
    )?;
    let task = lease.0.clone();
    authorize_microphone().await?;
    if task.stop.load(Ordering::SeqCst) {
        return Err("录音窗口已关闭，已取消启动采音".into());
    }

    let stop_flag = task.stop.clone();
    let mut capture = capture::Capture::new(capture::Owner {
        window: window.label().to_owned(), task_id: bound_task_id.clone(),
        case_id: bound_case_id.clone(), proceeding_id: bound_proceeding_id.clone(),
        session_id: session_id.clone(),
    });
    capture.stop = stop_flag.clone();
    let capture = Arc::new(capture);
    task.capture.set(capture.clone()).map_err(|_| "本场录音状态已被占用")?;

    // Verify mic can open synchronously before spawning background worker so errors surface immediately
    let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<(), String>>();

    let cancel_init = stop_flag.clone();
    std::thread::spawn(move || {
        let device_lease = lease;
        let Ok(device_guard) = MIC_DEVICE.try_lock() else {
            let _ = init_tx.send(Err("麦克风正在使用中，请等待声纹录入完成后重试".into()));
            return;
        };
        if stop_flag.load(Ordering::SeqCst) {
            let _ = init_tx.send(Err("采音已取消".into()));
            return;
        }
        let buf = Arc::new(Mutex::new(Vec::<f32>::new()));
        let peak = Arc::new(Mutex::new(0.0f32));
        let stream_error = Arc::new(AtomicBool::new(false));
        let arrived = Arc::new(AtomicBool::new(false));
        let (initial_stream, mut sr, mut current_dev_name) =
            match build_cpal_mono_stream_with_watchdog(
                buf.clone(),
                peak.clone(),
                stream_error.clone(),
                arrived.clone(),
                locked.as_deref(),
            ) {
                Ok(s) => {
                    // Core Audio may successfully open a device without delivering any frames.
                    let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
                    while !arrived.load(Ordering::Relaxed) {
                        if stop_flag.load(Ordering::SeqCst) || stream_error.load(Ordering::SeqCst)
                            || std::time::Instant::now() >= until
                        {
                            let _ = init_tx.send(Err("未收到麦克风数据，请检查「系统设置 → 声音 → 输入」中的设备后重试。".into()));
                            return;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    }
                    if stop_flag.load(Ordering::SeqCst) || init_tx.send(Ok(())).is_err() {
                        return;
                    }
                    s
                }
                Err(e) => {
                    let _ = init_tx.send(Err(e));
                    return;
                }
            };
        if cloud_provider.is_none() { capture.progress(&app, 0, false); }
        let _ = app.emit(
            "clearfolio://mic-device-changed",
            MicDeviceChangedEvent {
                task_id: bound_task_id.clone(),
                device_name: current_dev_name.clone(),
                sample_rate: sr,
                switched: false,
            },
        );

        // Keep PCM in the capture buffer until the server acknowledges the stream.
        let mut bridge = None;
        if let Some(provider) = cloud_provider.filter(|_| !task.wants_local()) {
            let spawned = ensure_cloud_asr_bridge_script().and_then(|script| {
                let mut cmd = Command::new(find_python3_bin());
                cmd.arg(script).arg("stream").arg(provider);
                if provider == "xfyun" {
                    cmd.env("CF_XFYUN_APP_ID", ws_cfg.xfyun_app_id.trim())
                        .env("CF_XFYUN_API_KEY", ws_cfg.xfyun_api_key.trim());
                } else {
                    cmd.env("CF_TINGWU_AK_ID", ws_cfg.tingwu_access_key_id.trim())
                        .env("CF_TINGWU_AK_SECRET", ws_cfg.tingwu_access_key_secret.trim())
                        .env("CF_TINGWU_APP_KEY", ws_cfg.tingwu_app_key.trim());
                }
                live::Bridge::spawn(&mut cmd)
            });
            match spawned {
                Ok((pipe, events, out)) => {
                    let audio = pipe.audio.clone();
                    let reader_role = our_role.clone().unwrap_or_default();
                    let reader_opposing = opposing_party.clone();
                    let arbitration = case_name_str.contains("仲裁");
                    bridge = Some(pipe);
                    let reader_app = app.clone();
                    let reader_window = capture.owner.window.clone();
                    let connection_id = Uuid::new_v4().to_string();
                    let reader_session = session_id.clone();
                    let reader_case_id = bound_case_id.clone();
                    let reader_proc_id = bound_proceeding_id.clone();
                    let reader_task_id = bound_task_id.clone();
                    let reader_task = task.clone();
                    let provider_label = if provider == "xfyun" { "讯飞 RTASR" } else { "阿里云通义听悟" };
                    std::thread::spawn(move || {
                        let mut prev_role = String::new();
                        let mut prev_text = String::new();
                        for line in BufReader::new(out).lines().map_while(Result::ok) {
                            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue; };
                            let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                            if kind == "ready" {
                                let _ = events.send(live::CloudEvent::Ready);
                            } else if kind == "utterance" {
                                let txt = v.get("text").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                                if txt.is_empty() { continue; }
                                let provider_id = v.get("speakerId").and_then(|id| id.as_str()).filter(|id| !id.is_empty());
                                for turn in turns::cloud_turns(&reader_app, &audio, &v, &txt) {
                                    let txt = turn.text.trim().to_owned();
                                    let neural = extract_neural_speaker_embedding(&reader_app, &turn.samples, 16000);
                                    let (cluster_id, mut speaker_label, speaker_role, reason, mut relabel_cluster) =
                                        if let Some(embedding) = neural {
                                            assign_speaker_for_chunk(&reader_session, embedding, (&turn.samples,16000),
                                                &txt, &prev_role, &prev_text, &reader_opposing, &reader_role)
                                        } else {
                                            cloud_identity(&reader_session, &connection_id,
                                                provider_id.filter(|_| !turn.mixed), &txt, turn.mixed)
                                        };
                                    if arbitration && speaker_label == "审判长 / 法官" {
                                        speaker_label = "仲裁员".into();
                                        if let Some((_, label, _)) = &mut relabel_cluster { *label = speaker_label.clone(); }
                                    }
                                    prev_role = speaker_role.clone();
                                    prev_text = txt.clone();
                                    let _ = reader_app.emit_to(reader_window.as_str(),
                                        "clearfolio://hearing-utterance",
                                        HearingUtteranceResult {
                                            skipped: false,
                                            short_speech: false,
                                            continuation: false, voice_continuation: false, backfill_clusters: vec![],
                                            review_reason: None,
                                            alternative_text: None,
                                            additional_text: None, candidate_sources: None, recognition_delay_ms: None,
                                            replay_id: None,
                                            replay_remaining_ms: None,
                                            text: txt,
                                            cluster_id,
                                            speaker_label,
                                            speaker_role,
                                            match_reason: format!("{provider_label} · {reason}"),
                                            time: Local::now().format("%H:%M:%S").to_string(),
                                            relabel_cluster,
                                            case_id: reader_case_id.clone(),
                                            proceeding_id: reader_proc_id.clone(),
                                            session_id: Some(reader_session.clone()),
                                            task_id: Some(reader_task_id.clone()),
                                        },
                                    );
                                }
                            } else if kind == "warning" {
                                // Cleanup runs after the streaming pipe may already be gone.
                                reader_task.report(&reader_app, "warning", "未确认听悟任务已结束，请到控制台核对任务状态。");
                            } else if kind == "error" {
                                let msg = v.get("message").and_then(|x| x.as_str()).unwrap_or("云端连接中断");
                                let _ = events.send(live::CloudEvent::Failed(format!("{provider_label}异常（{msg}）")));
                                // Drain subsequent cleanup warnings even after falling back.
                            }
                        }
                        let _ = events.send(live::CloudEvent::Failed(format!("{provider_label}连接已断开")));
                    });
                }
                Err(e) => {
                    task.offline.store(true, Ordering::SeqCst);
                    task.report(&app, if task.has_local { "local" } else { "none" },
                        format!("启动云端转写失败：{e}"));
                }
            }
        }

        let (local, worker_handle) = local_pipeline::Input::start(local_pipeline::Context {
            app: app.clone(), task: task.clone(), capture: capture.clone(), models: models_dir,
            model: local_model_opt, name: case_name_str, our_role: our_role.unwrap_or_default(),
            ours: our_party_str, opposing: opposing_party, far_field,
        }, model_reader);

        let mut ticks = 0u32;
        let mut zero_sample_ticks = 0u32;
        let mut stream = Some(initial_stream);
        let mut failed_default: Option<(String, u32)> = None;

        while !stop_flag.load(Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(150));
            ticks += 1;
            capture.expire();

            if stop_flag.load(Ordering::SeqCst) { break; }
            let mut failure = None;
            if let Some(pipe) = bridge.as_mut() {
                while let Ok(event) = pipe.events.try_recv() {
                    match event {
                        live::CloudEvent::Ready => {
                            pipe.ready = true;
                            if !task.wants_local() {
                                task.report(&app, cloud_provider.unwrap_or("local"), "");
                            }
                        }
                        live::CloudEvent::Failed(reason) => { failure = Some(reason); break; }
                    }
                }
                if !pipe.ready && pipe.since.elapsed().as_secs() >= 12 {
                    failure = Some("等待云端识别就绪超时".into());
                }
            }
            if failure.is_some() || task.wants_local() {
                bridge.take();
                task.offline.store(true, Ordering::SeqCst);
                if !task.switched.swap(true, Ordering::SeqCst) {
                    task.report(&app, if task.has_local { "local" } else { "none" },
                        failure.unwrap_or_else(|| "已停止向云端发送新音频".into()));
                    capture.progress(&app, 0, false);
                }
                if !task.has_local { break; }
            }

            // Detect Bluetooth/external microphone hot-plug or CoreAudio stream error & hot-switch seamlessly (#REQ-014)
            // Measure incoming callbacks independently of the cloud/local drain cadence.
            zero_sample_ticks = update_idle_ticks(zero_sample_ticks, &arrived);
            let should_check_device =
                ticks % 7 == 0 || stream_error.load(Ordering::SeqCst) || zero_sample_ticks >= 14;
            if should_check_device {
                let latest_dev = locked.clone().or_else(current_default_input_device_name);
                let dev_changed = latest_dev
                    .as_ref()
                    .is_some_and(|n| n != &current_dev_name && !failed_default.as_ref()
                        .is_some_and(|(failed, until)| failed == n && ticks < *until));
                let had_err = stream_error.swap(false, Ordering::SeqCst);
                let stalled = zero_sample_ticks >= 14;
                if stream.is_none() || dev_changed || had_err || stalled {
                    // Exclusive inputs require releasing the handle before opening
                    // any replacement. Drain the old samples at their old rate.
                    let recovering = stream.is_none();
                    let drain = || {
                        arrived.store(false, Ordering::Relaxed);
                        stream_error.store(false, Ordering::SeqCst);
                        if let Ok(mut level) = peak.lock() { *level = 0.0; }
                        let old_drained = buf
                            .lock()
                            .map(|mut b| std::mem::take(&mut *b))
                            .unwrap_or_default();
                        if !old_drained.is_empty() {
                            let samples = resample_to_16k(&old_drained, sr);
                            let sent = bridge.as_mut().is_some_and(|pipe| {
                                pipe.send(&task, &samples_f32_to_pcm16_le(&samples)).is_ok()
                            });
                            if !sent && !task.has_local {
                                task.report(&app, "warning", "设备切换时有音频未转写，请核对笔录。");
                            } else if !sent {
                                local.push(samples, true);
                            }
                        } else if task.wants_local() {
                            local.push(Vec::new(), true);
                        }
                    };
                    let prev_name = current_dev_name.clone();
                    let fallback = (dev_changed || latest_dev.is_none()).then_some(prev_name.as_str());
                    let replacement = replace_input_stream(
                        &mut stream,
                        |old| { let _ = old.pause(); },
                        drain,
                        |name| build_cpal_mono_stream_with_watchdog(
                            buf.clone(), peak.clone(), stream_error.clone(), arrived.clone(), locked.as_deref().or(name),
                        ),
                        fallback,
                    );
                    if let Ok((new_sr, new_name)) = replacement {
                        // Avoid interrupting a functioning fallback every second.
                        failed_default = latest_dev.filter(|d| d != &new_name)
                            .map(|d| (d, ticks.saturating_add(70)));
                        sr = new_sr;
                        current_dev_name = new_name.clone();
                        zero_sample_ticks = 0;
                        if new_name != prev_name || had_err || recovering {
                            let _ = app.emit(
                                "clearfolio://mic-device-changed",
                                MicDeviceChangedEvent {
                                    task_id: bound_task_id.clone(),
                                    device_name: new_name,
                                    sample_rate: new_sr,
                                    switched: true,
                                },
                            );
                        }
                    } else {
                        // With no stream the next watchdog interval retries the default.
                        if !recovering {
                            let _ = app.emit("clearfolio://mic-device-changed", MicDeviceChangedEvent {
                                task_id: bound_task_id.clone(),
                                device_name: "麦克风暂不可用，正在重连".into(),
                                sample_rate: 0,
                                switched: false,
                            });
                        }
                        zero_sample_ticks = 0;
                    }
                }
            }

            let lv = peak.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or(0.0);
            let _ = app.emit(
                "clearfolio://mic-level",
                MicLevelEvent {
                    task_id: Some(bound_task_id.clone()),
                    elapsed_sec: ticks as f32 * 0.15,
                    level: lv,
                },
            );

            if let Some(pipe) = bridge.as_mut() {
                if !pipe.ready { continue; }
                let drained = std::mem::take(&mut *buf.lock().unwrap_or_else(|err| err.into_inner()));
                if !drained.is_empty() {
                    let samples = resample_to_16k(&drained, sr);
                    if let Err(reason) = pipe.send(&task, &samples_f32_to_pcm16_le(&samples)) {
                        bridge.take();
                        task.offline.store(true, Ordering::SeqCst);
                        task.switched.store(true, Ordering::SeqCst);
                        task.report(&app, if task.has_local { "local" } else { "none" }, reason);
                        if !task.has_local { break; }
                        // Return unconfirmed PCM to the local segment at its original rate.
                        let mut b = buf.lock().unwrap_or_else(|err| err.into_inner());
                        b.splice(0..0, drained);
                        capture.progress(&app, 0, false);
                    }
                }
                continue;
            }

            let drained = std::mem::take(&mut *buf.lock().unwrap_or_else(|e| e.into_inner()));
            local.push(resample_to_16k(&drained, sr), false);
        }

        // Flush remaining spoken tail on stop, then close cloud & local workers cleanly
        drop(stream);
        drop(device_guard);
        let drained = buf.lock().map(|mut b| std::mem::take(&mut *b)).unwrap_or_default();
        if !drained.is_empty() {
            let samples = resample_to_16k(&drained, sr);
            let sent = bridge.as_mut().is_some_and(|pipe| {
                pipe.send(&task, &samples_f32_to_pcm16_le(&samples)).is_ok()
            });
            if !sent && turns::signal(&samples) {
                if task.has_local { local.push(samples, true); }
                else { task.report(&app, "warning", "结束时有音频未送达云端，请核对末段笔录。"); }
            }
        }
        drop(bridge);
        drop(device_lease);
        drop(local);
        if worker_handle.join().is_err() {
            task.report(&app, "warning", "本机识别线程意外结束，请核对末段笔录。");
        }
        capture.progress(&app, 0, true);
    });

    init_rx
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| {
            cancel_init.store(true, Ordering::SeqCst);
            "初始化本机麦克风超时，请重试".to_string()
        })?
}

#[test]
fn invalid_pcm_header_is_rejected_before_resampling() {
    let mut wav = *b"RIFF\x24\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\0\0\0\0";
    assert!(parse_wav_pcm16(&wav).is_ok());
    for (offset, value) in [(20, 3), (34, 8), (40, 2)] {
        let mut invalid = wav;
        invalid[offset] = value;
        assert!(parse_wav_pcm16(&invalid).is_err());
    }
    let mut incomplete = wav.to_vec();
    incomplete[4] += 1;
    incomplete[40] = 1;
    incomplete.push(0);
    assert!(parse_wav_pcm16(&incomplete).is_err());
    wav[24..28].fill(0);
    assert!(parse_wav_pcm16(&wav).is_err());
}

#[test]
fn steady_cloud_frames_do_not_trigger_stall_recovery() {
    let arrived = AtomicBool::new(false);
    let mut idle = 0;
    for _ in 0..500 {
        arrived.store(true, Ordering::Relaxed);
        idle = update_idle_ticks(idle, &arrived);
        assert_eq!(idle, 0);
    }
    for _ in 0..14 { idle = update_idle_ticks(idle, &arrived); }
    assert_eq!(idle, 14);
    arrived.store(true, Ordering::Relaxed);
    assert_eq!(update_idle_ticks(idle, &arrived), 0);
}

#[test]
fn exclusive_input_is_released_before_reopen_and_retried_after_failure() {
    use std::cell::Cell;
    let held = Cell::new(true);
    let drained = Cell::new(false);
    struct Input<'a>(&'a Cell<bool>);
    impl Drop for Input<'_> {
        fn drop(&mut self) { self.0.set(false); }
    }
    let mut stream = Some(Input(&held));
    let (rate, name) = replace_input_stream(
        &mut stream,
        |_| assert!(held.get()),
        || { assert!(!held.get()); drained.set(true); },
        |fallback| {
            assert!(!held.get() && drained.get());
            let name = fallback.ok_or("default unavailable")?;
            held.set(true);
            Ok((Input(&held), 48000, name.into()))
        },
        Some("previous"),
    ).unwrap();
    assert_eq!((rate, name.as_str()), (48000, "previous"));
    assert!(replace_input_stream(&mut stream, |_| {}, || {}, |_| Err("offline".into()), None).is_err());
    assert!(stream.is_none() && !held.get());
    replace_input_stream(&mut stream, |_| {}, || {}, |_| {
        held.set(true);
        Ok((Input(&held), 16000, "new".into()))
    }, None).unwrap();
    assert!(stream.is_some() && held.get());
}

#[cfg(test)]
mod speaker_regressions {
    use super::*;

    #[test]
    fn unknown_side_does_not_make_the_defendant_an_opponent() {
        for (text, previous) in [
            ("我代表被告出庭", ""),
            ("我是被申请人代理人", ""),
            ("我方已提交书面意见", "请被告发表答辩意见"),
        ] {
            assert_eq!(infer_role_from_semantics(text, "judge", previous, "", ""), None);
        }
    }

    #[test]
    fn a_call_to_one_side_does_not_identify_counsel() {
        let speaker = infer_role_from_semantics("没有收到。", "judge", "请被告说明情况。", "", "原告").unwrap();
        assert_eq!(speaker, ("被告方（推定）".into(), "opposing".into()));
    }

    #[test]
    fn role_is_relative_to_the_current_side() {
        for (role, text, previous, expected) in [
            ("我方为被告", "我代表被告出庭", "", "ours"),
            ("我方为原告", "我代表被告出庭", "", "opposing"),
            ("被申请人", "我是被申请人代理人", "", "ours"),
            ("被上诉人（原审原告）", "我是上诉人代理人", "", "opposing"),
            ("被告", "我方已提交", "请被告发表答辩意见", "ours"),
        ] {
            let result = infer_role_from_semantics(text, "judge", previous, "", role);
            assert_eq!(result.unwrap().1, expected);
        }
        assert!(infer_role_from_semantics("被告代理人刚才说", "", "", "", "原告").is_none());
    }

    #[test]
    fn manual_witness_label_survives_judicial_vocabulary() {
        let session = Uuid::new_v4().to_string();
        let identify = |text| {
            assign_speaker_for_chunk(&session, vec![1., 0.], (&[], 16000), text, "", "", "", "被告")
        };
        let (cluster, ..) = identify("我是证人");
        relabel_hearing_cluster(session.clone(), cluster, "证人".into(), "other".into()).unwrap();
        let (_, label, role, _, relabel) = identify("请原告核对证言");
        assert_eq!((label.as_str(), role.as_str()), ("证人", "other"));
        assert!(relabel.is_none());
    }

    #[test]
    fn addressing_the_bench_does_not_make_a_speaker_the_judge() {
        for text in ["审判长，我有补充意见。", "我方对合议庭组成人员没有异议。", "请审判员核实"] {
            assert!(!is_judge_utterance(text), "{text}");
        }
        assert!(is_judge_utterance("现在开庭，核对当事人身份。"));
        assert!(is_judge_utterance("请被告发表答辩意见。"));
    }
}

#[cfg(test)]
mod hearing_context_tests {
    use super::*;

    #[test]
    fn identifies_chairing_phrases_but_not_party_requests() {
        for line in [
            "下面核对当事人身份。", "下面开始法庭调查。", "原被告双方有无异议？",
            "本院依法组成合议庭，适用普通程序审理本案。", "现在开庭", "请被告发表答辩意见。",
        ] {
            assert!(is_judge_utterance(line), "{line}");
        }
        for line in ["请被告向我方支付欠款。", "审判长，请被告举证。", "我方对合议庭组成没有异议。"] {
            assert!(!is_judge_utterance(line), "{line}");
        }
    }

    #[test]
    fn distinguishes_retrial_and_enforcement_parties() {
        for (ours, speaker, role) in [
            ("再审被申请人", "我是再审被申请人代理人", "ours"),
            ("再审申请人（原审被上诉人）", "我是再审被申请人代理人", "opposing"),
            ("我方为被执行人", "我是申请执行人代理人", "opposing"),
            ("我方为被告", "本人接受被告委托，担任其诉讼代理人。", "ours"),
            ("上诉人（原审被告）", "我是上诉人代理人", "ours"),
        ] {
            let found = infer_role_from_semantics(speaker, "", "", "", ours);
            assert_eq!(found.as_ref().map(|p| p.1.as_str()), Some(role), "{speaker}");
        }
        assert!(infer_role_from_semantics("请被告向我方支付欠款。", "", "", "", "原告").is_none());
    }
}

#[test]
fn acceptance_is_not_a_declaration_of_representation() {
    for (text, role) in [("我接受被告提出的调解方案。","原告"), ("本人接受原告的道歉。","被告"),
        ("我接受被告提出的委托方案。","原告")] {
        assert!(infer_role_from_semantics(text, "", "", "", role).is_none(), "{text}");
    }
    assert_eq!(infer_role_from_semantics("我接受被告委托出庭", "", "", "", "被告").unwrap().1, "ours");
}

#[test]
fn recognizes_procedural_speech_without_guessing_payment_requests() {
    for text in ["请被告方代理人发表质证意见。","请原告代理人先陈述诉讼请求。","请被告就原告的主张发表意见。"] {
        assert!(is_judge_utterance(text), "{text}");
    }
    for text in ["请被告向我方支付欠款。","请被告就欠款支付利息。"] {
        assert!(!is_judge_utterance(text), "{text}");
    }
    for (text, role) in [("我是原告代理人。","我方（原告）"), ("我代表被上诉人。","我方（被上诉人）")] {
        assert_eq!(infer_role_from_semantics(text, "", "", "", role).unwrap().1,"ours");
    }
    assert_eq!(infer_role_from_semantics("没有异议", "judge", "请被告方代理人发表质证意见。", "", "被告").unwrap().1,"ours");
}

#[test]
fn mandate_third_party_description_is_not_a_speaker_identity() {
    for text in ["受被告委托的律师刚才说错了，我是原告。", "受被告委托代理本案的是他。", "受原告委托的人尚未到庭。"] {
        assert!(infer_role_from_semantics(text, "", "", "", "原告").is_none(), "{text}");
    }
}

#[test]
fn mandate_accepting_a_representatives_offer_is_not_a_mandate() {
    for text in ["我接受被告委托代理人的调解建议。", "本人接受被告的委托代理人提出的报价。",
                 "我接受示例公司委托律师的意见。", "我接受被告委托代理人的建议。"] {
        assert!(infer_role_from_semantics(text, "", "", "示例公司", "原告").is_none(), "{text}");
    }
    for text in ["我接受被告委托。", "受被告委托出庭。", "本人接受被告的委托，担任诉讼代理人。", "受被告委托代理本案。"] {
        assert_eq!(infer_role_from_semantics(text, "", "", "", "原告").unwrap().1, "opposing", "{text}");
    }
}

#[test]
fn mandate_declarations_handle_connected_speech_and_exclude_revocation() {
    let role = |text| infer_role_from_semantics(text, "", "", "", "原告").map(|p| p.1);
    for (text, expected) in [
        ("我接受被告委托出庭参加本案诉讼。", "opposing"),
        ("本人接受被告的委托担任诉讼代理人。", "opposing"),
        ("我接受被告委托担任本案诉讼代理人。", "opposing"),
        ("受原告委托作为本案代理人出席庭审。", "ours"),
        ("受原告委托，作为原告的诉讼代理人出庭。", "ours"),
        ("受原告委托代理本案并出庭参加诉讼。", "ours"),
    ] {
        assert_eq!(role(text).as_deref(), Some(expected), "{text}");
    }
    for text in ["我接受被告撤销委托。", "我接受被告的建议并撤销委托。", "我接受被告解除委托。",
                 "受被告委托出庭的是他，不是我。", "我接受被告委托？", "我接受原告终止委托。"] {
        assert_eq!(role(text), None, "{text}");
    }
}

#[test]
fn representation_must_be_current_personal_and_unambiguous() {
    for text in [
        "我接受被告委托，后已解除委托。", "我接受被告委托，还是原告委托？",
        "受被告委托，出庭的是他。", "我是被告的代理人吗？", "我是被告的代理人吗",
        "我接受被告委托出庭参加本案诉讼，但现已解除委托。",
        "本人接受被告委托，现已撤销。", "我接受被告委托担任原告代理人。",
        "受被告委托，出庭的并不是我。", "我接受被告委托，后来终止了代理关系。",
    ] {
        assert_eq!(infer_role_from_semantics(text, "", "", "", "原告"), None, "{text}");
    }
    for text in ["我接受被告委托出庭参加本案诉讼。", "受被告委托，今天我作为其代理人出庭。",
        "我是被告的代理人。请问能否提交证据？", "受被告委托，申请撤销原判。"] {
        assert_eq!(infer_role_from_semantics(text, "", "", "", "原告").unwrap().1, "opposing", "{text}");
    }
}

#[test]
fn imported_audio_errors_never_masquerade_as_silence_or_partial_success() {
    let samples = vec![0.5; 36 * 100];
    for failed in 0..3 {
        let result = collect_import_segments(&samples, 100, |i, _| {
            if i == failed { Err("模拟引擎故障".into()) } else { Ok("已识别".into()) }
        });
        let error = result.unwrap_err();
        assert!(error.contains("模拟引擎故障") && error.contains(&format!("第{}段", failed + 1)));
    }
    let result = collect_import_segments(&samples, 100, |i, _| {
        Ok(if i == 1 { String::new() } else { format!("片段{i}") })
    }).unwrap();
    assert_eq!(result, vec![(0, "片段0".to_string()), (2, "片段2".to_string())]);
    assert!(collect_import_segments(&vec![0.; 1200], 100, |_, _| panic!()).unwrap().is_empty());
}

#[test]
fn eleven_role_scope_preserves_independent_statements() {
    for text in [
        "我接受被告委托出庭。双方的合同已经解除。",
        "我接受被告委托，关于合同是否有效我有意见。",
        "我是被告的代理人。对方的上诉已撤回。",
        "我接受被告委托，合同是否有效？",
        "我是被告的代理人，原告的授权已经撤销。",
        "我接受被告委托，申请撤销原判。",
    ] {
        assert_eq!(infer_role_from_semantics(text, "other", "", "", "原告").map(|v|v.1).as_deref(),
                   Some("opposing"), "{text}");
    }
}

#[test]
fn eleven_role_requires_personal_current_mandate() {
    for text in [
        "我接受被告委托，现已被解聘。", "我接受被告委托，委托关系已经结束。",
        "我接受被告委托，后来改由其他律师代理。", "受被告委托，出庭的并非本人。",
        "我接受被告委托。我的代理权限已终止。", "受被告委托，出庭的不是本人。",
        "我接受被告委托，还是原告委托？", "我是被告代理人吗？",
    ] {
        assert_eq!(infer_role_from_semantics(text, "other", "", "", "原告"), None, "{text}");
    }
}

#[test]
fn eleven_short_speech_is_not_dropped_at_window_boundaries() {
    for duration_ms in [750, 12001, 12800, 12999, 13000, 24000, 24800] {
        let samples = vec![0.25; duration_ms];
        let mut calls = Vec::new();
        let segments = collect_import_segments(&samples, 1000, |idx, pcm| {
            calls.push((idx, pcm.len()));
            Ok(format!("发言{idx}"))
        }).unwrap();
        assert_eq!(calls.len(), duration_ms.div_ceil(12000), "{duration_ms}");
        assert!(calls.iter().all(|(_, n)| *n >= 1000));
        assert_eq!(segments.last().unwrap().0, calls.len()-1);
    }
    let mut samples = vec![0.5; 12800];
    assert!(collect_import_segments(&samples, 1000, |idx, _| {
        if idx == 1 {Err("离线故障".into())} else {Ok("开始".into())}
    }).unwrap_err().contains("00:12"));
    samples[12000..].fill(0.);
    assert_eq!(collect_import_segments(&samples, 1000, |_,_| Ok("开始".into())).unwrap().len(), 1);
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn synthetic_speech_reaches_recognizer_on_both_sides_of_boundary() {
    // The stability runner supplies a generated 16 kHz mono fixture.
    // Plain cargo test exercises the exact same sample accounting with a pulse.
    let voice: Vec<f32> = if let Some(path) = std::env::var_os("FOLION_SYNTHETIC_PCM") {
        let bytes = std::fs::read(path).unwrap();
        bytes.chunks_exact(2).map(|x| i16::from_le_bytes([x[0], x[1]]) as f32 / 32768.).collect()
    } else {
        vec![0.2; 8000]
    };
    let boundary = 12 * 16000;
    assert!(voice.len() < 16000 && rms_energy(&voice) > 0.04);
    for start in [boundary - voice.len(), boundary, boundary + 160] {
        let mut samples = vec![0.; start];
        samples.extend_from_slice(&voice);
        let mut received = vec![];
        collect_import_segments(&samples, 16000, |idx, input| {
            let offset = start - idx * boundary;
            assert_eq!(&input[offset..offset + voice.len()], &voice);
            assert!(input[offset + voice.len()..].iter().all(|&x| x == 0.));
            received.push(idx);
            Ok(String::from("模拟识别回执"))
        }).unwrap();
        assert_eq!(received, vec![start / boundary]);
    }
}

#[test]
fn self_description_respects_mandate_changes_and_procedural_sides() {
    for text in [
        "我是被告已解聘的代理人。",
        "本人是被告已解除委托的诉讼代理人。",
        "我是被告代理人，授权已终 止。",
        "我代表被告出庭，现已改由张三。",
        "我代表被告出庭，转由李某。",
    ] {
        assert_eq!(infer_role_from_semantics(text, "", "", "", "被告"), None, "{text}");
    }
    for (side, other) in [
        ("被告", "原告"), ("上诉人", "被上诉人"), ("被上诉人", "上诉人"),
        ("申请人", "被申请人"), ("再审申请人", "再审被申请人"), ("被执行人", "申请执行人"),
    ] {
        let text = format!("我是{side}代理人，{other}已另行委托律师。");
        assert_eq!(infer_role_from_semantics(&text, "", "", "", side).unwrap().1, "ours", "{text}");
        let text = format!("我是{side}代理人，{side}已解除委托。");
        assert_eq!(infer_role_from_semantics(&text, "", "", "", side), None, "{text}");
    }
}


#[cfg(all(test, target_os = "macos"))]
#[test]
fn synthetic_turns_using_bundled_speaker_encoder() {
    let Some(fixtures) = std::env::var_os("FOLION_TURN_FIXTURES") else { return };
    let model = PathBuf::from(std::env::var_os("FOLION_TURN_MODELS").unwrap()).join(SPEAKER_MODEL_FILENAME);
    let lib = std::env::var_os("FOLION_TEST_SPEAKER_BIN").map(PathBuf::from).unwrap_or_else(||
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/asr/folion-speaker"));
    let audio: Vec<_> = (0..4).map(|n| {
        let raw = fs::read(Path::new(&fixtures).join(format!("{n}.wav"))).unwrap();
        let (samples, hz) = parse_wav_pcm16(&raw).unwrap();
        assert_eq!(hz, 16000);
        samples
    }).collect();
    let encode = |pcm: &[f32]| neural_embedding(&model, &lib, pcm, 16000);
    let first = encode(&audio[0]).unwrap();
    {
        // Terminate only the child spawned by this isolated test.
        let mut worker = SPEAKER_WORKER.lock().unwrap();
        let child = &mut worker.as_mut().unwrap().child;
        child.kill().unwrap();
        child.wait().unwrap();
    }
    let after_restart = encode(&audio[0]).expect("first utterance after worker exit must be retried");
    assert!(cosine_similarity(&first, &after_restart) > 0.99);
    let mut voices = Vec::new();
    for (n, x) in audio.iter().enumerate() {
        let (id, _, _, _, _) = assign_speaker_for_chunk("synthetic-turns", encode(x).unwrap(),
            (x, 16000), "模拟材料", "", "", "", "我方为原告");
        println!("turn {n}: {id}");
        voices.push(id);
    }
    assert_eq!(voices[0],voices[2]);
    assert_eq!(voices[1],voices[3]);
    assert_ne!(voices[0],voices[1]);
    for &(a,b) in &[(0,1),(1,2),(2,3),(0,2),(1,3)] {
        let joined = [audio[a].as_slice(),audio[b].as_slice()].concat();
        let points = turns::cuts(&joined, encode);
        println!("voices {a}-{b}: expected boundary {}, actual {points:?}",audio[a].len());
        if voices[a] == voices[b] { assert!(points.is_empty()); }
        else {
            assert_eq!(points.len(), 1);
            assert!(points[0].abs_diff(audio[a].len()) < 8000);
        }
    }
}

#[test]
fn party_names_respect_criminal_and_employment_roles() {
    let identify = |text,side| infer_role_from_semantics(text,"","","",side);
    assert_eq!(identify("我是被告人。","我方为被告人"),Some(("被告人".into(),"ours".into())));
    assert_eq!(identify("我是辩护人。","我方为上诉人（原审被告人）"),Some(("辩护人".into(),"ours".into())));
    assert_eq!(identify("我是公诉人。","我方为被告人"),Some(("公诉人".into(),"other".into())));
    assert_eq!(identify("我是被告人的家属。","我方为被告人"),None);
    assert_eq!(identify("我是劳动者。","我方为申请人"),None);
    assert_eq!(identify("我是劳动者。","我方为用人单位"),Some(("劳动者".into(),"opposing".into())));
    assert!(is_judge_utterance("请辩护人发表意见"));
    assert!(is_judge_utterance("请被告人作最后陈述"));
}
