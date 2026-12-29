//! Local inference is kept off the CoreAudio and cloud-control threads.
//! A separate queue keeps Whisper from blocking streaming and speaker changes.
use super::*;
use std::sync::atomic::AtomicUsize;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::Instant;
use segmenter::Segment;
use whisper_worker::WhisperWorker;

const LIMIT: usize = 30 * 16_000;

pub(super) struct Context {
    pub app: AppHandle,
    pub task: Arc<live::Control>,
    pub capture: Arc<capture::Capture>,
    pub models: PathBuf,
    pub model: Option<PathBuf>,
    pub name: String,
    pub our_role: String,
    pub ours: String,
    pub far_field: bool,
    pub opposing: String,
}

struct Frame {
    samples: Vec<f32>,
    end: Instant,
    boundary: bool,
    sequence: usize,
}

pub(super) struct Input {
    sequence: AtomicUsize,
    tx: SyncSender<Frame>,
    pending: Arc<AtomicUsize>,
    ctx: Arc<Context>,
}

impl Input {
    pub fn start(ctx: Context, lease: ModelLease) -> (Self, std::thread::JoinHandle<()>) {
        let (tx, rx) = sync_channel::<Frame>(256);
        let ctx = Arc::new(ctx);
        let pending = Arc::new(AtomicUsize::new(0));
        let input = Input { sequence: AtomicUsize::new(0), tx, ctx: ctx.clone(), pending: pending.clone() };
        let handle = std::thread::spawn(move || {
            let _lease = lease;
            let mut front = None;
            for frame in rx {
                pending.fetch_sub(frame.samples.len(), Ordering::Relaxed);
                let engine = front.get_or_insert_with(|| Front::new(ctx.clone()));
                engine.process(frame);
            }
            if let Some(mut engine) = front {
                engine.flush();
                engine.finish();
            }
        });
        (input, handle)
    }

    pub fn push(&self, samples: Vec<f32>, boundary: bool) {
        let size = samples.len();
        if !self.ctx.task.has_local || (size == 0 && !boundary) { return; }
        let sequence = self.sequence.fetch_add(1, Ordering::Relaxed);
        if self.pending.load(Ordering::Relaxed) + size <= LIMIT {
            self.pending.fetch_add(size, Ordering::Relaxed);
            if self.tx.try_send(Frame {samples, end: Instant::now(), boundary, sequence}).is_ok() { return; }
            self.pending.fetch_sub(size, Ordering::Relaxed);
        }
        self.ctx.gap(Instant::now(), "本机处理积压或中断，部分采音未转写");
    }
}

struct Job {
    epoch: usize,
    segment: Segment,
    start: Instant,
}

struct Front {
    expected: usize,
    epoch: usize,
    ctx: Arc<Context>,
    detector: Option<segmenter::Segmenter>,
    legacy: Vec<f32>,
    partial: String,
    end: Instant,
    tx: SyncSender<Job>,
    pending: Arc<AtomicUsize>,
    handle: std::thread::JoinHandle<()>,
}

impl Front {
    fn new(ctx: Arc<Context>) -> Self {
        let pack = ctx.models.join(pack::ID);
        let cam = ctx.models.join(SPEAKER_MODEL_FILENAME);
        let detector = if !pack.exists() { None } else {
            let result = speaker_binary(&ctx.app).ok_or_else(|| "无法定位本机语音程序".to_string())
                .and_then(|speaker| sherpa::Engine::open(&speaker.with_file_name("folion-live"),
                    &pack, pack::speaker_ready(&cam).then_some(cam.as_path())));
            match result {
                Ok(engine) => {
                    if !engine.has_speakers() {
                        ctx.task.report(&ctx.app, "warning", "未加载 CAM++，本机多人分段不可用，请手动核对发言人。");
                    }
                    let mut detector = segmenter::Segmenter::with_engine(engine);
                    detector.set_far_field(ctx.far_field);
                    Some(detector)
                }
                Err(e) => {
                    ctx.task.report(&ctx.app, "warning", format!("{e}，已使用本机常规分段转写。"));
                    None
                }
            }
        };
        let (tx, rx) = sync_channel::<Job>(96);
        let pending = Arc::new(AtomicUsize::new(0));
        let queue = pending.clone();
        let worker = ctx.clone();
        let handle = std::thread::spawn(move || {
            let whisper = find_asr_binary(&worker.app);
            let mut resident = match (&whisper, &worker.model) {
                (Some((bin, _)), Some(model)) => {
                    match WhisperWorker::open(&bin.with_file_name("folion-whisper"), model) {
                        Ok(child) => Some(child),
                        Err(_) => {
                            worker.task.report(&worker.app, "warning",
                                "常驻转写程序未就绪，已改为逐段复核，出字可能稍慢。");
                            None
                        }
                    }
                }
                _ => None,
            };
            let mut check = match &whisper {
                Some((bin, _)) => mandarin::Check::open(bin.parent().unwrap_or(&worker.models), &worker.models)
                    .unwrap_or_else(|_| {
                        worker.task.report(&worker.app, "warning", "普通话复核未启动，继续使用原有本机转写。");
                        mandarin::Check::default()
                    }),
                None => mandarin::Check::default(),
            };
            let mut previous = Previous::default();
            for job in rx {
                let _complete = capture::Completion(&worker.capture, &worker.app);
                queue.fetch_sub(job.segment.samples.len(), Ordering::Relaxed);
                worker.transcribe(job, &mut previous, whisper.as_ref(), &mut resident, &mut check, queue.load(Ordering::Relaxed));
            }
        });
        Self { expected: 0, epoch: 0, ctx, detector, legacy: vec![], partial: String::new(), end: Instant::now(), tx, pending, handle }
    }

    fn process(&mut self, frame: Frame) {
        if frame.sequence != self.expected {
            self.flush();
            self.epoch += 1;
        }
        self.expected = frame.sequence.wrapping_add(1);
        self.end = frame.end;
        if let Some(detector) = &mut self.detector {
            let mut outgoing = Vec::new();
            detector.push(&frame.samples, &mut |s| outgoing.push(s));
            let caption = detector.partial.clone();
            let healthy = detector.healthy();
            if detector.take_restart() {
                self.ctx.task.report(&self.ctx.app, "warning", "本机字幕已恢复，请核对中断前后的发言。");
            }
            for segment in outgoing { self.enqueue(segment); }
            self.caption(caption);
            if !healthy {
                self.flush();
                self.epoch += 1;
                self.detector = None;
                self.ctx.task.report(&self.ctx.app, "warning", "实时字幕中断，已切回本机常规分段转写。请核对切换前后的发言。");
            }
        } else {
            // Retain beta.4's quiet-voice and speaker segmentation fallback.
            self.legacy.extend_from_slice(&frame.samples);
            if self.legacy.len() >= 86400 || turns::pause_after_voice(&self.legacy, 16000) {
                self.flush();
            }
        }
        if frame.boundary { self.flush(); self.epoch += 1; }
    }

    fn caption(&mut self, text: String) {
        if self.partial == text { return; }
        self.partial = text;
        let o = &self.ctx.capture.owner;
        let _ = self.ctx.app.emit_to(o.window.as_str(), "clearfolio://hearing-partial", serde_json::json!({
            "taskId":o.task_id, "caseId":o.case_id, "proceedingId":o.proceeding_id,
            "sessionId":o.session_id, "text":self.partial,
        }));
    }

    fn flush(&mut self) {
        if let Some(detector) = &mut self.detector {
            let mut outgoing = vec![];
            detector.finish(&mut |s| outgoing.push(s));
            for segment in outgoing { self.enqueue(segment); }
        } else if turns::signal(&self.legacy) {
            let samples = std::mem::take(&mut self.legacy);
            let mut start = 0;
            let cuts = turns::boundaries(&self.ctx.app, &samples);
            for end in cuts.into_iter().chain([samples.len()]) {
                let pcm = &samples[start..end];
                if turns::signal(pcm) {
                    self.enqueue(Segment {
                        samples: pcm.to_vec(), enhanced: None, forced_continuation: false, draft: String::new(), review: None, detected_speech: false,
                        short: turns::voice_span(pcm).len() < 16000,
                        offset_from_end_ms: (samples.len() - start) as i64 / 16,
                    });
                }
                start = end;
            }
        }
        self.legacy.clear();
        self.caption(String::new());
    }

    fn enqueue(&mut self, mut segment: Segment) {
        let elapsed = std::time::Duration::from_millis(segment.offset_from_end_ms.max(0) as u64);
        let start = self.end.checked_sub(elapsed).unwrap_or(self.end);
        if self.pending.load(Ordering::Relaxed) + segment.samples.len() > LIMIT {
            if segment.draft.is_empty() {
                self.epoch += 1;
                self.ctx.gap(start, "本机转写积压且未获得字幕");
                return;
            }
            segment.samples = vec![];
            segment.enhanced = None;
            segment.review = segment.review.or(Some("转写积压，仅保留临时字幕"));
        }
        let n = segment.samples.len();
        self.pending.fetch_add(n, Ordering::Relaxed);
        self.ctx.capture.progress(&self.ctx.app, 1, false);
        if self.tx.try_send(Job { segment, start, epoch: self.epoch }).is_err() {
            self.pending.fetch_sub(n, Ordering::Relaxed);
            self.ctx.capture.progress(&self.ctx.app, -1, false);
            self.epoch += 1;
            self.ctx.gap(start, "本机转写积压或识别中断");
        }
    }

    fn finish(self) {
        drop(self.tx);
        if self.handle.join().is_err() { self.ctx.gap(self.end, "本机识别意外结束"); }
    }
}

#[derive(Default)]
struct Previous {
    epoch: usize,
    tracker: voice_turn::Tracker,
    text: String,
    role: String,
    // A textual disagreement does not, on its own, undo a known voice match.
    voice: Option<String>,
}

impl Previous {
    // A microphone change, an input gap and a dropped decoder job each
    // isolate both the text prompt and the preceding speaker reference.
    fn take_for(&mut self, epoch: usize) -> Self {
        let saved = std::mem::replace(self, Self { epoch, ..Self::default() });
        if saved.epoch == epoch { saved } else { Self::default() }
    }
}

#[test]
fn switching_input_or_losing_audio_clears_continuation_and_prompt() {
    let mut prev = Previous {
        epoch: 3, voice: Some("spk-test".into()), text: "前句".into(),
        role: "other".into(), ..Previous::default()
    };
    let old = prev.take_for(4);
    assert!(old.voice.is_none() && old.text.is_empty() && old.role.is_empty());
    assert_eq!(prev.epoch, 4);
    prev.voice = Some("spk-new".into());
    assert_eq!(prev.take_for(4).voice.as_deref(), Some("spk-new"));
    assert!(prev.voice.is_none());
}

fn continues_turn(forced: bool, previous: Option<&str>, current: &str) -> bool {
    forced && !current.is_empty() && !current.starts_with("unbound-") && previous == Some(current)
}

fn timestamp(start: Instant) -> String {
    (Local::now() - chrono::Duration::milliseconds(start.elapsed().as_millis() as i64))
        .format("%H:%M:%S").to_string()
}

impl Context {
    fn gap(&self, start: Instant, msg: &str) {
        self.task.report(&self.app, "overloaded", format!("{} {msg}，请核对该时段笔录。", timestamp(start)));
    }

    fn transcribe(&self, job: Job, previous: &mut Previous, whisper: Option<&(PathBuf, PathBuf)>, resident: &mut Option<WhisperWorker>, check: &mut mandarin::Check, backlog: usize) {
        let Job { mut segment, start, epoch } = job;
        let mut prev = previous.take_for(epoch);
        if whisper_worker::pcm16_silent(segment.recognition_audio()) && segment.draft.is_empty() {
            return;
        }
        if whisper_worker::stationary_noise(segment.recognition_audio()) {
            segment.review = segment.review.or(Some("持续噪声，请核对原话"));
        }
        let o = &self.capture.owner;
        self.task.report(&self.app, "recognition", "已收音，正在识别");
        let result = if segment.samples.is_empty() {
            Ok(String::new())
        } else if let (Some((bin, lib)), Some(model)) = (whisper, &self.model) {
            let prompt = build_legal_whisper_prompt(&self.name, &self.ours, &self.opposing,
                if segment.short { "" } else { &prev.text });
            let audio = segment.whisper_input();
            let mut decode = |prompt: Option<&str>| {
                if let (Some(child), Some(p)) = (resident.as_mut(), prompt) {
                    if let Ok(text) = child.decode(&audio, p) { return Ok(text); }
                    // Retry this exact utterance. Do not wait for or reuse late replies.
                    *resident = None;
                    self.task.report(&self.app, "warning",
                        "常驻转写程序已中断，本句改用逐段复核。请核对本句及相邻发言。");
                }
                let bytes = pcm16_wav(&audio, 16000);
                whisper_command(bin, lib, model, WhisperInput::Memory(bytes), prompt)
            };
            let result = decode(Some(&prompt));
            if !whisper_worker::pcm16_silent(&audio)
                && result.as_ref().is_ok_and(|s| s.is_empty()) && segment.draft.is_empty()
                && segment.review.is_none() && backlog < 48000 {
                decode(None)
            } else { result }
        } else { Err("语音引擎不可用".into()) };
        let checked = check.enabled();
        let decision = if backlog > 5 * 16000 {
            reconcile::reconcile(&segment.draft, result.as_deref().unwrap_or(""))
        } else {
            check.evaluate(&segment, result.as_deref().unwrap_or(""), resident.as_ref().and_then(|r|r.mean_probability))
        };
        if checked && !check.enabled() {
            self.task.report(&self.app, "warning", "普通话复核中断，已保留本机转写结果。");
        }
        let mut txt = decision.text;
        let missing = txt.is_empty();
        segment.short |= reconcile::check_short_position(&txt, segment.samples.len());
        if missing {
            let msg = if result.is_err() { "本机识别失败" } else { "未识别出文字" };
            self.task.report(&self.app, "recognition", format!("已收音，{msg}"));
            self.gap(start, msg);
            // A positive voice detection with two empty decodes is still a
            // gap. Keep the time and a temporary replay handle, never a guess.
            if !segment.detected_speech || segment.samples.is_empty() { return; }
            txt = "〔未识别出文字〕".into();
        } else {
            self.task.report(&self.app, "recognition", "");
        }
        let identified = if missing { None } else {
            prev.tracker.identify(voice_turn::Context {
                session: &o.session_id, opposing: &self.opposing, ours: &self.our_role,
                previous_role: &prev.role, previous_text: &prev.text,
            }, &segment, start, &txt, decision.review.is_some(),
               |pcm| extract_neural_speaker_embedding(&self.app, pcm, 16000))
        };
        if !missing { previous.tracker = prev.tracker; }
        let voice_continuation = identified.as_ref().is_some_and(|(_, verified)| *verified);
        let backfill_clusters = std::mem::take(&mut previous.tracker.backfill);
        let unbound = previous.tracker.unresolved_id.take();
        let review = if segment.review == Some("多人同时发言") { segment.review }
            else if missing { Some("请补录原话") }
            else if segment.review == Some("发言人待核") ||
                (identified.is_none() && !segment.short && segment.review.is_none()) {
                decision.review.or_else(|| identified.is_none().then_some("发言人待核"))
            } else { segment.review.or(decision.review) };
        let (cluster_id, mut speaker_label, speaker_role, match_reason, mut relabel_cluster) =
            identified.map(|(assignment, _)| assignment).unwrap_or_else(||
                (unbound.unwrap_or_else(|| format!("unbound-{}", Uuid::new_v4())), "身份待核".into(), "other".into(),
                 if previous.tracker.voice_conflict { "音色接近但音高变化较大，请人工确认".into() }
                 else { review.unwrap_or("短句，需核对原话和身份").into() }, None));
        if speaker_label == "审判长 / 法官" {
            speaker_label = if self.name.contains("仲裁") || txt.contains("仲裁庭") || txt.contains("仲裁员") {
                "仲裁员".into()
            } else { "审判长".into() };
            if let Some((_, label, _)) = &mut relabel_cluster { *label = speaker_label.clone(); }
        }
        let continuation = continues_turn(segment.forced_continuation, prev.voice.as_deref(), &cluster_id);
        if !cluster_id.starts_with("unbound-") && !cluster_id.is_empty() {
            previous.voice = Some(cluster_id.clone());
        }
        // End of the last audible frame to final text, including time spent queued.
        // Only transient native event metadata; never persist audio or an identifier.
        let recognition_delay_ms = (!missing && !segment.samples.is_empty()).then(|| {
            let offset = turns::voice_range(segment.recognition_audio()).end / 16;
            (start.elapsed().as_millis() as u64).saturating_sub(offset as u64)
        });
        let candidate_sources = (segment.short || review.is_some()).then_some(decision.sources);
        let replay_id = if segment.short || review.is_some() {
            self.capture.keep_clip(start, segment.samples, segment.review == Some("多人同时发言"))
        } else {
            previous.text = txt.clone();
            previous.role = speaker_role.clone();
            None
        };
        let replay_remaining_ms = replay_id.as_ref().map(|_| 30000u64.saturating_sub(start.elapsed().as_millis() as u64));
        let _ = self.app.emit_to(o.window.as_str(), "clearfolio://hearing-utterance", HearingUtteranceResult {
            skipped: false, short_speech: segment.short, continuation, voice_continuation, backfill_clusters, review_reason: review.map(str::to_owned),
            alternative_text: decision.alternative, additional_text: decision.additional, candidate_sources, recognition_delay_ms, replay_id, replay_remaining_ms, text: txt,
            cluster_id, speaker_label, speaker_role, match_reason, time: timestamp(start), relabel_cluster,
            case_id: o.case_id.clone(), proceeding_id: o.proceeding_id.clone(),
            session_id: Some(o.session_id.clone()), task_id: Some(o.task_id.clone()),
        });
    }
}

#[test]
fn forced_cut_needs_the_same_confirmed_voice() {
    assert!(continues_turn(true,Some("spk-test-1"),"spk-test-1"));
    assert!(!continues_turn(false,Some("spk-test-1"),"spk-test-1"));
    assert!(!continues_turn(true,Some("spk-test-1"),"spk-test-2"));
    assert!(!continues_turn(true,None,"spk-test-1"));
    assert!(!continues_turn(true,Some("unbound-test"),"unbound-test"));
    assert!(!continues_turn(true,Some(""),""));
}
