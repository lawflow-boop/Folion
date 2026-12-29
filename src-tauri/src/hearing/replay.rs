//! Fully offline native regression. Use scripts/check_live_asr.py with the
//! optional local models. No microphone, user preferences, cases or AI calls.
use super::*;

// All executables must come from the same runtime. A signed bundle
// replay must fail if a shipped worker is absent, never fall back to the checkout.
struct Replay {
    dir: PathBuf,
    bin: PathBuf,
    models: PathBuf,
}

impl Replay {
    fn from_env() -> Option<Self> {
        let dir = PathBuf::from(std::env::var_os("FOLION_LIVE_FIXTURES")?);
        let bin = PathBuf::from(std::env::var_os("FOLION_LIVE_BUNDLE_DIR").unwrap());
        let models = PathBuf::from(std::env::var_os("FOLION_LIVE_MODELS").unwrap());
        assert!(dir.is_absolute() && bin.is_absolute() && models.is_absolute());
        Some(Self { dir, bin, models })
    }

    fn engine(&self) -> sherpa::Engine {
        let speaker = self.models.join(SPEAKER_MODEL_FILENAME);
        assert!(pack::speaker_ready(&speaker));
        let engine = sherpa::Engine::open(
            &self.bin.join("folion-live"), &self.models.join(pack::ID), Some(&speaker),
        ).expect("cannot open folion-live with the Beta models");
        assert!(engine.has_speakers());
        engine
    }

    fn resident(&self) -> whisper_worker::WhisperWorker {
        let start = std::time::Instant::now();
        let worker = whisper_worker::WhisperWorker::open(
            &self.bin.join("folion-whisper"), &self.models.join("ggml-large-v3-turbo-q5_0.bin"),
        ).expect("cannot start bundled folion-whisper");
        eprintln!("folion-whisper initialized in {:?}", start.elapsed());
        worker
    }

    fn check(&self) -> mandarin::Check {
        mandarin::Check::open(&self.bin, &self.models).expect("cannot start Mandarin check worker")
    }

    fn complete(&self, name: &str) {
        // Cargo accepts unmatched filters with a successful exit code.
        fs::write(self.dir.join(format!("{name}.ok")), b"ok").unwrap();
    }
}

fn checked_decision(checker: &mut mandarin::Check, seg: &segmenter::Segment, text: &str, score: Option<f32>) -> reconcile::Decision {
    let active = checker.enabled();
    let result = checker.evaluate(seg, text, score);
    assert_eq!(active, checker.enabled(), "Mandarin worker stopped during replay");
    result
}

#[test]
fn live_hearing_replay() {
    let Some(run) = Replay::from_env() else { return };
    let dir = &run.dir;
    let lib = &run.bin;
    let speaker = run.models.join(SPEAKER_MODEL_FILENAME);
    let mut resident = run.resident();
    let mut checker = run.check();
    let mut detector = segmenter::Segmenter::with_engine(run.engine());
    assert!(!voiceprint_file().unwrap().exists(), "test voiceprint vault must be empty");
    let mut issues = vec![];
    let mut identity = HashMap::new();
    for name in ["test0", "test1", "low0.01", "low0.02", "mixed6", "mixed7", "mixed8", "mixed9", "test2"] {
        let wav = fs::read(dir.join(format!("{name}.wav"))).unwrap();
        let (pcm, sr) = parse_wav_pcm16(&wav).unwrap();
        assert_eq!(sr, 16000);
        let mut segments = vec![];
        let mut onset = None;
        for (idx, block) in pcm.chunks(2400).enumerate() {
            detector.push(block, &mut |segment| segments.push(segment));
            if !detector.partial.is_empty() { onset.get_or_insert((idx + 1) * 150); }
        }
        detector.finish(&mut |segment| segments.push(segment));
        assert!(detector.partial.is_empty());
        eprintln!("{name} first partial {onset:?} ms, {} turns", segments.len());
        let expected = match name { "test2" => 4, "mixed6" | "mixed7" | "mixed9" => 2, _ => 1 };
        if segments.len() != expected { issues.push(format!("segment count {name}")); }
        let session = Uuid::new_v4().to_string();
        let mut prev_role = String::new();
        let mut prev_text = String::new();
        for (index, seg) in segments.iter().enumerate() {
            let last_role = std::mem::take(&mut prev_role);
            let last_text = std::mem::take(&mut prev_text);
            let prompt = build_legal_whisper_prompt("", "", "", if seg.short {""} else {&last_text});
            let text = resident.decode(&seg.whisper_input(), &prompt).unwrap();
            let decision = checked_decision(&mut checker, &seg, &text, resident.mean_probability);
            let short = seg.short || reconcile::check_short_position(&decision.text, seg.samples.len());
            let pending = seg.review.or(decision.review).or(short.then_some("短答待核"));
            let mut label = String::new();
            if !short && seg.review.is_none() {
                let emb = neural_embedding(&speaker, &lib.join("folion-speaker"), &seg.samples, 16000)
                    .expect("bundled CAM++ encoder did not return an embedding");
                let (speech, old_role, old_text) = if pending.is_some() {
                    ("", "", "")
                } else {
                    (decision.text.as_str(), last_role.as_str(), last_text.as_str())
                };
                let (id, who, role, _, _) = assign_speaker_for_chunk(
                    &session, emb, (&seg.samples, 16000), speech,
                    old_role, old_text, "", "我方为原告",
                );
                identity.insert((name, index), id.clone());
                label = format!("{id} {who}");
                if pending.is_none() {
                    prev_role = role;
                    prev_text = decision.text.clone();
                }
            }
            eprintln!("  {index} {} / {} / {label} short={} {:?}", seg.draft, decision.text, seg.short, pending);
            if name == "test0" && (!seg.short || !decision.text.contains("没有")) { issues.push("lost short answer".into()); }
            if name == "test1" && (!seg.short || decision.text.is_empty()) { issues.push("unsafe short turn".into()); }
            if name == "mixed8" && seg.review.is_none() { issues.push("unflagged overlap".into()); }
            if name.starts_with("low") && !["没有","30万","13万"].iter().all(|s| decision.text.contains(s)) {
                issues.push(format!("weak speech {name}"));
            }
        }
        if name == "test2" || name == "mixed6" || name == "mixed7" || name == "mixed9" {
            let id = |i| identity.get(&(name, i));
            if id(0).is_none() || id(1).is_none() || id(0) == id(1) {
                issues.push(format!("two speakers {name}"));
            }
            if name == "test2" && (id(0) != id(2) || id(1) != id(3)) {
                issues.push("unstable speaker labels".into());
            }
        }
    }
    assert!(issues.is_empty(), "{issues:?}");
    run.complete("live_hearing_replay");
}

// Measured service times, replayed on a separate 1x FIFO clock. This is a
// demand estimate before queue limits, not a claim about a live recording.
#[derive(Default)]
struct ProjectedQueue {
    free_us: u64,
    starts: std::collections::VecDeque<(u64, usize)>,
    peak_jobs: usize,
    peak_samples: usize,
    peak_wait_us: u64,
}

impl ProjectedQueue {
    fn submit(&mut self, arrival_us: u64, cost_us: u64, samples: usize) -> u64 {
        while self.starts.front().is_some_and(|entry| entry.0 <= arrival_us) {
            self.starts.pop_front();
        }
        let begin = arrival_us.max(self.free_us);
        if begin > arrival_us {
            self.starts.push_back((begin, samples));
            self.peak_jobs = self.peak_jobs.max(self.starts.len());
            self.peak_samples = self.peak_samples.max(self.starts.iter().map(|x| x.1).sum());
            self.peak_wait_us = self.peak_wait_us.max(begin - arrival_us);
        }
        self.free_us = begin + cost_us;
        self.free_us
    }

    fn summary(&self) -> serde_json::Value {
        serde_json::json!({
            "peak_wait_ms": self.peak_wait_us / 1000,
            "peak_waiting_jobs": self.peak_jobs,
            "peak_queued_audio_ms": self.peak_samples / 16,
        })
    }
}

struct SoakJob {
    segment: segmenter::Segment,
    minute: usize,
    voice: usize,
    arrival_us: u64,
    enqueued: std::time::Instant,
}

fn soak_decode(run: &Replay, rx: std::sync::mpsc::Receiver<SoakJob>,
               mut resident: whisper_worker::WhisperWorker) -> (Vec<serde_json::Value>, ProjectedQueue) {
    let mut queue = ProjectedQueue::default();
    let mut checker = run.check();
    let session = Uuid::new_v4().to_string();
    let mut anchors = [String::new(), String::new()];
    let mut prev = (String::new(), String::new());
    let mut rows = vec![];
    for job in rx {
        let wait_ms = job.enqueued.elapsed().as_millis();
        let began = std::time::Instant::now();
        let seg = job.segment;
        let (role, previous) = std::mem::take(&mut prev);
        let prompt = build_legal_whisper_prompt("", "", "", if seg.short { "" } else { &previous });
        let text = resident.decode(&seg.whisper_input(), &prompt).expect("resident Whisper failed");
        let decision = checked_decision(&mut checker, &seg, &text, resident.mean_probability);
        let short = seg.short || reconcile::check_short_position(&decision.text, seg.samples.len());
        let review = seg.review.or(decision.review).or(short.then_some("短答待核"));
        let audio = seg.recognition_audio();
        let emb = neural_embedding(&run.models.join(SPEAKER_MODEL_FILENAME),
            &run.bin.join("folion-speaker"), audio, 16000).expect("missing speaker embedding");
        let (s, r, p) = if review.is_some() { ("", "", "") } else {
            (decision.text.as_str(), role.as_str(), previous.as_str())
        };
        let (id, _, inferred, _, _) = assign_speaker_for_chunk(
            &session, emb, (&seg.samples, 16000), s, r, p, "", "我方为原告",
        );
        if review.is_none() { prev = (inferred, decision.text.clone()); }
        let cost = began.elapsed().as_micros() as u64;
        queue.submit(job.arrival_us, cost, seg.samples.len());
        // Compare cluster IDs after inference. Expected turn order never
        // reaches Whisper, the speaker encoder, or assignment.
        if job.minute == 1 { anchors[job.voice] = id.clone(); }
        let stable = !id.is_empty() && anchors[job.voice] == id && anchors[1-job.voice] != id;
        rows.push(serde_json::json!({
            "minute": job.minute, "voice": job.voice, "stable": stable,
            "whisper": !text.is_empty(), "final": !decision.text.is_empty(), "review": review.is_some(),
            "service_us": cost, "accelerated_wait_ms": wait_ms,
        }));
        if job.minute % 10 == 0 && job.voice == 1 {
            eprintln!("secondary minute={} segments={} projected={}",job.minute, rows.len(), queue.summary());
        }
    }
    (rows, queue)
}

// One two-speaker question and answer each minute, with real inference on
// every segment. The accelerated sender waits instead of dropping test jobs.
fn exercise_soak(run: &Replay, minutes: usize) -> (usize, usize, usize, usize) {
    use std::time::Instant;
    assert!(!voiceprint_file().unwrap().exists());
    let mut detector = segmenter::Segmenter::with_engine(run.engine());
    let resident = run.resident();
    let (speech, rate) = parse_wav_pcm16(&fs::read(run.dir.join("mixed6.wav")).unwrap()).unwrap();
    assert_eq!(rate, 16000);
    let mut minute = vec![0.0; 60 * 16000];
    minute[16000..16000 + speech.len()].copy_from_slice(&speech);
    let mut count = 0;
    let mut pending = 0;
    let mut empty = 0;
    let mut preview_minutes = 0;
    let mut restarts = 0;
    let mut front = ProjectedQueue::default();
    let mut front_costs = vec![];
    let mut channel_full = 0;
    let mut elapsed_samples = 0u64;
    let started = Instant::now();
    let (tx, rx) = std::sync::mpsc::sync_channel(8);
    let (rows, second) = std::thread::scope(|scope| {
        let worker = scope.spawn(move || soak_decode(run, rx, resident));
        for i in 1..=minutes {
            let mut had_preview = false;
            let mut emitted = 0;
            let mut cost_us = 0;
            for block in minute.chunks(2400) {
                elapsed_samples += block.len() as u64;
                let mut outgoing = vec![];
                let began = Instant::now();
                detector.push(block, &mut |seg| outgoing.push(seg));
                let cost = began.elapsed().as_micros() as u64;
                cost_us += cost;
                let arrival = front.submit(elapsed_samples * 1_000_000 / 16_000, cost, block.len());
                for seg in outgoing {
                    count += 1;
                    empty += usize::from(seg.draft.is_empty());
                    pending += usize::from(seg.review.is_some());
                    assert!(emitted < 2, "extra segment at minute {i}");
                    let job = SoakJob { segment: seg, minute: i, voice: emitted,
                        arrival_us: arrival, enqueued: Instant::now() };
                    if let Err(err) = tx.try_send(job) {
                        match err {
                            std::sync::mpsc::TrySendError::Full(job) => {
                                channel_full += 1;
                                tx.send(job).expect("secondary worker lost");
                            }
                            _ => panic!("secondary worker disconnected"),
                        }
                    }
                    emitted += 1;
                }
                restarts += usize::from(detector.take_restart());
                assert!(detector.healthy(), "stream unavailable at minute {i}");
                had_preview |= !detector.partial.is_empty();
            }
            assert_eq!(emitted, 2, "missing turn at minute {i}");
            front_costs.push(cost_us);
            preview_minutes += usize::from(had_preview);
            assert!(detector.partial.is_empty());
            if i % 10 == 0 {
                eprintln!("minute={i} segments={count} empty={empty} review={pending} partials={preview_minutes} restarts={restarts} elapsed={:?}", started.elapsed());
            }
        }
        detector.finish(&mut |_| panic!("unexpected speech in final silence"));
        drop(tx);
        worker.join().unwrap()
    });
    let window = |start: usize, end: usize| {
        let data = &rows[2*start..2*end];
        let tally = |name: &str| data.iter().filter(|row| row[name] == true).count();
        let mut times: Vec<_> = data.iter().map(|r| r["service_us"].as_u64().unwrap()).collect();
        times.sort_unstable();
        let n = times.len();
        serde_json::json!({
            "turns": n, "whisper_nonempty": tally("whisper"), "final_nonempty": tally("final"),
            "stable_voice": tally("stable"), "review": tally("review"),
            "front_mean_ms_per_audio_minute": front_costs[start..end].iter().sum::<u64>() / (end-start) as u64 / 1000,
            "secondary_mean_ms": times.iter().sum::<u64>() / n as u64 / 1000,
            "secondary_p50_ms": times[(n-1)/2] / 1000,
            "secondary_p95_ms": times[(95*n).div_ceil(100)-1] / 1000,
        })
    };
    assert_eq!(rows.len(), 2 * minutes);
    let totals = window(0, minutes);
    let stats = serde_json::json!({
        "scope": "加速合成回放，非两小时连续墙钟实录。排队量按实测服务时间及一倍速音轨到达时序推算，未应用生产队列限额。",
        "audio_minutes": minutes, "wall_ms_excluding_startup": started.elapsed().as_millis(),
        "preview_minutes": preview_minutes, "empty_drafts": empty, "front_review": pending,
        "restarts": restarts, "all": totals, "first_10": window(0, 10.min(minutes)),
        "last_10": window(minutes.saturating_sub(10), minutes),
        "projected_1x_front": front.summary(), "projected_1x_secondary": second.summary(),
        "accelerated_channel_full": channel_full,
        "accelerated_peak_wait_ms": rows.iter().map(|r| r["accelerated_wait_ms"].as_u64().unwrap()).max(),
    });
    eprintln!("soak {stats}");
    fs::write(run.dir.join("soak.json"), serde_json::to_vec_pretty(&stats).unwrap()).unwrap();
    for metric in ["whisper_nonempty", "final_nonempty", "stable_voice"] {
        assert_eq!(totals[metric], 2 * minutes, "{metric}");
    }
    (count, empty, pending, preview_minutes)
}

#[test]
fn live_front_soak() {
    let Some(run) = Replay::from_env() else { return };
    let (count, empty, pending, preview_minutes) = exercise_soak(&run, 120);
    assert_eq!((count, empty, pending, preview_minutes), (240, 0, 0, 120));
    run.complete("live_front_soak");
}

#[test]
fn native_models_on_synthetic_pcm() {
    let Some(run) = Replay::from_env() else { return };
    let path = &run.dir;
    let mut engine = run.engine();
    for name in ["pad0", "pad1", "pad2", "pad3", "mixed6", "mixed7", "mixed8", "low0.01"] {
        let wav = std::fs::read(path.join(format!("{name}.wav"))).unwrap();
        let (pcm, sr) = parse_wav_pcm16(&wav).unwrap();
        assert_eq!(sr, 16000);
        let mut onset = None;
        let mut speech = 0;
        let now = std::time::Instant::now();
        for (i, block) in pcm.chunks(2400).enumerate() {
            for frame in block.chunks(320) {
                if engine.speech(frame) { speech += frame.len(); }
            }
            if !engine.decode(block, false).is_empty() { onset.get_or_insert((i+1)*150); }
        }
        let text = engine.decode(&[], true);
        engine.reset_vad();
        let turns = engine.turns(&pcm);
        assert!(engine.healthy(), "folion-live exited while processing {name}");
        eprintln!("{name} {onset:?} {speech} {text} {turns:?} {:?}",now.elapsed());
        if name == "pad2" || name == "pad3" {
            assert!(speech > 0 && onset.is_some() && !text.is_empty());
        }
        if name == "mixed6" {
            assert!(turns.iter().any(|turn| turn.2 != turns[0].2), "expected two speaker IDs");
        }
    }
    // Interrupt a private synthetic worker between two halves of a question.
    // Rebuild the prefix and compare against an uninterrupted recognition.
    let (pcm, _) = parse_wav_pcm16(&fs::read(path.join("pad2.wav")).unwrap()).unwrap();
    let mid = pcm.len() / 2;
    let baseline = engine.decode(&pcm, true);
    assert!(!baseline.is_empty());
    engine.decode(&pcm[..mid], false);
    engine.interrupt_for_test();
    assert_eq!(engine.decode(&pcm[mid..], true), baseline);
    assert!(engine.take_restart() && engine.healthy());
    // A second immediate failure must terminate retries and allow the
    // application to fall back to the regular beta.4 pipeline.
    engine.interrupt_for_test();
    assert!(engine.decode(&pcm, true).is_empty());
    assert!(!engine.healthy());
    run.complete("native_models_on_synthetic_pcm");
}

// Optional paced benchmark. Only the number of WAVs and the input mode cross
// into Rust. Reference text, reference speakers and boundaries stay in Python.
#[test]
fn live_paced_benchmark() {
    use serde_json::json;
    use std::time::{Duration, Instant};
    let Some(run) = Replay::from_env() else { return };
    let Some(flags) = std::env::var_os("FOLION_BENCH_MODES") else { return };
    assert!(!voiceprint_file().unwrap().exists());
    let mut detector = segmenter::Segmenter::with_engine(run.engine());
    let session = Uuid::new_v4().to_string();
    let mut results = vec![];
    let mut resident = run.resident();
    let mut checker = run.check();
    for (i, mode) in flags.to_str().unwrap().chars().enumerate() {
        let wav = fs::read(run.dir.join(format!("bench{i}.wav"))).unwrap();
        let (samples, sr) = parse_wav_pcm16(&wav).unwrap();
        assert_eq!(sr, 16000);
        detector.set_far_field(mode == '1');
        let mut first_partial = None;
        let mut restarts = 0;
        let mut max_lag = 0;
        let mut sent = 0;
        let (tx, rx) = std::sync::mpsc::channel::<(usize, segmenter::Segment)>();
        let start = Instant::now();
        let turns = std::thread::scope(|scope| {
            let worker = scope.spawn(|| {
                let mut rows = vec![];
                let mut prev = (String::new(), String::new());
                let whisper = run.models.join("ggml-large-v3-turbo-q5_0.bin");
                let speaker = run.models.join(SPEAKER_MODEL_FILENAME);
                let mut tracker = voice_turn::Tracker::default();
                for (sample, mut seg) in rx {
                    let began = Instant::now();
                    let (role, previous) = std::mem::take(&mut prev);
                    let prompt = build_legal_whisper_prompt("", "", "", if seg.short { "" } else { &previous });
                    let cli = |prompt| {
                        let input = WhisperInput::Memory(pcm16_wav(&seg.whisper_input(), 16000));
                        whisper_command(&run.bin.join("whisper-cli"), &run.bin, &whisper, input, prompt)
                    };
                    let mut text = resident.decode(&seg.whisper_input(), &prompt);
                    if let Err(err) = &text { panic!("resident benchmark stopped: {err}"); }
                    if text.as_ref().is_ok_and(|s| s.is_empty()) && seg.draft.is_empty() && seg.review.is_none() {
                        text = cli(None);
                    }
                    let decision = checked_decision(&mut checker, &seg, text.as_deref().unwrap_or_default(), resident.mean_probability);
                    if let Err(err) = &text { eprintln!("benchmark clip {i}: {err}"); }
                    seg.short |= reconcile::check_short_position(&decision.text, seg.samples.len());
                    let at = sample.saturating_sub(seg.offset_from_end_ms.max(0) as usize * 16);
                    let result = tracker.identify(voice_turn::Context {
                        session: &session, opposing: "", ours: "我方为原告",
                        previous_role: &role, previous_text: &previous,
                    }, &seg, start + Duration::from_secs_f64(at as f64 / 16000.), &decision.text,
                        decision.review.is_some(), |a| neural_embedding(&speaker, &run.bin.join("folion-speaker"), a, 16000));
                    let verified = result.as_ref().is_some_and(|(_, verified)| *verified);
                    let review = seg.review.filter(|_| !verified).or(decision.review).or(seg.short.then_some("短答待核"));
                    let cluster = result.map(|((id, _, inferred, _, _), _)| {
                        if review.is_none() { prev = (inferred, decision.text.clone()); }
                        id
                    });
                    let completed = Instant::now();
                    rows.push(json!({
                        "start": sample.saturating_sub(seg.offset_from_end_ms.max(0) as usize * 16),
                        "length": seg.samples.len(), "draft": seg.draft, "text": decision.text,
                        "cluster": cluster, "review": review, "engine_error": text.err(),
                        "done_ms": completed.duration_since(start).as_millis(),
                        "service_ms": completed.duration_since(began).as_millis(),
                    }));
                }
                rows
            });
            for block in samples.chunks(2400) {
                sent += block.len();
                let due = Duration::from_secs_f64(sent as f64 / 16000.);
                std::thread::sleep(due.saturating_sub(start.elapsed()));
                max_lag = max_lag.max(start.elapsed().saturating_sub(due).as_millis());
                detector.push(block, &mut |seg| tx.send((sent, seg)).unwrap());
                if first_partial.is_none() && !detector.partial.is_empty() {
                    first_partial = Some(start.elapsed().as_millis());
                }
                restarts += usize::from(detector.take_restart());
                assert!(detector.healthy());
            }
            detector.finish(&mut |seg| tx.send((sent, seg)).unwrap());
            drop(tx);
            worker.join().unwrap()
        });
        eprintln!("benchmark clip {i}: {} turns, wall {:?}", turns.len(), start.elapsed());
        results.push(json!({"turns": turns, "first_ms": first_partial, "restarts": restarts,
            "max_lag_ms": max_lag, "wall_ms": start.elapsed().as_millis()}));
    }
    fs::write(run.dir.join("observed.json"), serde_json::to_vec(&results).unwrap()).unwrap();
    run.complete("live_paced_benchmark");
}


// A-B-A with distinct prompts and a real CLI comparison. Reusing the model
// must not leak prompt or text from another segment into the next answer.
#[test]
fn resident_whisper_isolates_turns() {
    let Some(run) = Replay::from_env() else { return };
    let read = |name: &str| {
        let (pcm, rate) = parse_wav_pcm16(&fs::read(run.dir.join(name)).unwrap()).unwrap();
        assert_eq!(rate, 16000);
        pcm
    };
    let a = read("pad2.wav");
    let b = read("pad3.wav");
    let prompt = build_legal_whisper_prompt("", "", "", "");
    let other = build_legal_whisper_prompt("模拟文具采购争议", "", "", "请核对附件页码。");
    let mut child = run.resident();
    let before = child.decode(&a, &prompt).unwrap();
    assert!(!before.is_empty());
    let second = child.decode(&b, &other).unwrap();
    assert!(!second.is_empty() && second != before);
    assert_eq!(child.decode(&a, &prompt).unwrap(), before);
    drop(child);
    let cli = whisper_command(
        &run.bin.join("whisper-cli"), &run.bin, &run.models.join("ggml-large-v3-turbo-q5_0.bin"),
        WhisperInput::Memory(pcm16_wav(&a, 16000)), Some(&prompt),
    ).unwrap();
    assert_eq!(before, cli);
    run.complete("resident_whisper_isolates_turns");
}

#[test]
fn hearing_joint_local_replay() {
    let Some(run) = Replay::from_env() else { return };
    let Some(file) = std::env::var_os("FOLION_GEMMA_TEST_MODEL") else { return };
    let mut detector = segmenter::Segmenter::with_engine(run.engine());
    let mut resident = run.resident();
    let mut checker = run.check();
    let (audio,rate) = parse_wav_pcm16(&fs::read(run.dir.join("test2.wav")).unwrap()).unwrap();
    assert_eq!(rate, 16000);
    let ((captions, turn_count, finalized, wall_ms),startup,answer_ms) =
        crate::m3::hearing_alerts::synthetic_concurrent_advice(Path::new(&file),|| {
            let began = std::time::Instant::now();
            let mut seen = None;
            let mut sent = 0usize;
            let (tx,rx) = std::sync::mpsc::channel::<segmenter::Segment>();
            let worker = std::thread::spawn(move || {
                let mut count = 0;
                let mut final_count = 0;
                for segment in rx {
                    let text = resident.decode(&segment.whisper_input(),
                        &build_legal_whisper_prompt("", "", "", "")).unwrap();
                    count += 1;
                    if !checked_decision(&mut checker, &segment, &text, resident.mean_probability).text.is_empty() { final_count += 1; }
                }
                (count,final_count)
            });
            for block in audio.chunks(2400) {
                sent += block.len();
                let due = std::time::Duration::from_secs_f64(sent as f64 / 16000.);
                std::thread::sleep(due.saturating_sub(began.elapsed()));
                detector.push(block,&mut |s| tx.send(s).unwrap());
                if !detector.partial.is_empty() {
                    seen.get_or_insert(began.elapsed().as_millis());
                }
                assert!(detector.healthy());
            }
            detector.finish(&mut |s| tx.send(s).unwrap());
            drop(tx);
            let (total,done) = worker.join().unwrap();
            (seen,total,done,began.elapsed().as_millis())
        });
    eprintln!("joint local speech: startup_ms={startup}, answer_ms={answer_ms}, first_caption_ms={captions:?}, final={finalized}/{turn_count}, audio_ms={}, wall_ms={wall_ms}",audio.len()/16);
    assert!(captions.is_some());
    assert_eq!((turn_count,finalized),(4,4));
    run.complete("hearing_joint_local_replay");
}

#[test]
fn long_mandarin_speech() {
    let Some(run) = Replay::from_env() else { return };
    let Ok(n) = std::env::var("FOLION_LONG_COUNT") else { return };
    assert!(!voiceprint_file().unwrap().exists());
    let mut detector = segmenter::Segmenter::with_engine(run.engine());
    let mut whisper = run.resident();
    let mut checker = run.check();
    let mut output = Vec::new();
    for i in 0..n.parse::<usize>().unwrap() {
        let (pcm, rate) = parse_wav_pcm16(&fs::read(run.dir.join(format!("long{i}.wav"))).unwrap()).unwrap();
        assert_eq!(rate, 16000);
        let session = Uuid::new_v4().to_string();
        let mut turns = vec![];
        for chunk in pcm.chunks(2400) {
            detector.push(chunk, &mut |s| turns.push(s));
        }
        detector.finish(&mut |s| turns.push(s));
        assert!(detector.healthy());
        let mut previous = (String::new(), String::new());
        let mut labels = HashMap::new();
        let mut rows = vec![];
        let mut tracker = voice_turn::Tracker::default();
        let mut now = std::time::Instant::now();
        for mut seg in turns {
            let (old_role, old_text) = std::mem::take(&mut previous);
            let prompt = build_legal_whisper_prompt("", "", "", if seg.short { "" } else { &old_text });
            let txt = whisper.decode(&seg.whisper_input(), &prompt).unwrap();
            let decision = checked_decision(&mut checker, &seg, &txt, whisper.mean_probability);
            seg.short |= reconcile::check_short_position(&decision.text, seg.samples.len());
            let result = tracker.identify(voice_turn::Context {
                session: &session, opposing: "", ours: "原告",
                previous_role: &old_role, previous_text: &old_text,
            }, &seg, now, &decision.text, decision.review.is_some(),
                |a| neural_embedding(&run.models.join(SPEAKER_MODEL_FILENAME),
                    &run.bin.join("folion-speaker"), a, 16000));
            now += std::time::Duration::from_secs_f64(seg.samples.len() as f64 / 16000.);
            let verified = result.as_ref().is_some_and(|(_, verified)| *verified);
            let review = seg.review.filter(|_| !verified).or(decision.review).or(seg.short.then_some("短答待核"));
            let mut speaker = 0;
            let mut reason = String::new();
            if let Some(((id, _, role, why, _), _)) = result {
                let next = labels.len() + 1;
                speaker = *labels.entry(id).or_insert(next);
                reason = why;
                if review.is_none() { previous = (role,decision.text.clone()); }
            }
            rows.push(serde_json::json!({
                "speaker":speaker, "reason":reason, "length":seg.samples.len(),
                "forced":seg.forced_continuation, "verified":verified,
                "text":decision.text, "draft":seg.draft, "review":review.is_some(), "why":review,
                "whisper":txt, "candidate":decision.alternative, "additional":decision.additional,
            }));
        }
        eprintln!("long input {i} has {} segments",rows.len());
        output.push(rows);
    }
    fs::write(run.dir.join("long.json"),serde_json::to_vec(&output).unwrap()).unwrap();
}

// Reproduce an uncertain boundary independently of the segmentation model.
// No reference speaker names or transcripts are passed to the encoder.
#[test]
fn long_mandarin_speech_uncertain_boundaries() {
    let Some(run) = Replay::from_env() else { return };
    if !run.dir.join("probe0.wav").exists() { return; }
    assert!(!voiceprint_file().unwrap().exists());
    let model = run.models.join(SPEAKER_MODEL_FILENAME);
    let bin = run.bin.join("folion-speaker");
    for voice in 0..2 {
        let session = Uuid::new_v4().to_string();
        let mut clock = std::time::Instant::now();
        let mut tracker = voice_turn::Tracker::default();
        let mut first = String::new();
        for (j, index) in [voice*4, voice*4+1, voice*4+2, voice*4+3, (1-voice)*4+1].into_iter().enumerate() {
            let path = run.dir.join(format!("probe{index}.wav"));
            let (samples, rate) = parse_wav_pcm16(&fs::read(path).unwrap()).unwrap();
            assert_eq!(rate, 16000);
            let seg = segmenter::Segment {
                samples, enhanced: None, short: false, detected_speech: true,
                forced_continuation: false, draft: String::new(), offset_from_end_ms: 0,
                review: matches!(j,1|2|4).then_some("发言人待核"),
            };
            let result = tracker.identify(voice_turn::Context {
                session: &session, opposing: "", ours: "", previous_role: "", previous_text: "",
            }, &seg, clock, "测试", j == 1, |a| neural_embedding(&model, &bin, a, rate));
            clock += std::time::Duration::from_secs_f64(seg.samples.len() as f64 / 16000. + 0.52);
            eprintln!("probe {voice}/{j} {:?}", result.as_ref().map(|(r,_)| &r.3));
            if j == 4 {
                assert!(result.is_none(), "an unknown second speaker inherited the preceding identity");
            } else {
                let ((id, _, _, _, _), verified) = result.expect("same voice lost at an uncertain boundary");
                if j == 0 { first = id.clone(); }
                assert_eq!(id, first);
                if j == 1 || j == 2 { assert!(verified); }
            }
        }
    }
    run.complete("voice-probes");
}

// Run in a dedicated test process with a disposable HOME. Only fictional
// samples are used. The harness never accesses the user's Keychain.
#[test]
fn onset_identity_replay() {
    let Some(run) = Replay::from_env() else { return };
    if !run.dir.join("start0.wav").exists() { return; }
    let vault = voiceprint_file().unwrap();
    assert!(vault.starts_with(std::env::temp_dir()) && !vault.exists());
    let model = run.models.join(SPEAKER_MODEL_FILENAME);
    let bin = run.bin.join("folion-speaker");
    let read = |name: &str| {
        let (s,r) = parse_wav_pcm16(&fs::read(run.dir.join(format!("{name}.wav"))).unwrap()).unwrap();
        assert_eq!(r,16000);
        s
    };
    let segment = |name: &str| segmenter::Segment {
        samples: read(name), enhanced: None, short: false, detected_speech: true,
        forced_continuation: false, draft: String::new(), offset_from_end_ms: 0,
        review: Some("发言人待核"),
    };
    let identify = |tracker: &mut voice_turn::Tracker, session: &str, seg: &segmenter::Segment,
        clock: std::time::Instant| {
        tracker.identify(voice_turn::Context {
            session, opposing:"", ours:"", previous_role:"", previous_text:"",
        }, seg, clock, "模拟发言", false, |a| neural_embedding(&model,&bin,a,16000))
    };
    for voice in 0..2 {
        let session = Uuid::new_v4().to_string();
        let mut tracker = voice_turn::Tracker::default();
        let now = std::time::Instant::now();
        let first = segment(&format!("start{voice}"));
        let second = segment(&format!("probe{}",4*voice+1));
        assert!(identify(&mut tracker,&session,&first,now).is_none());
        let pending = tracker.unresolved_id.take().unwrap();
        let next = now + std::time::Duration::from_millis(first.samples.len() as u64/16 + 400);
        let pair = identify(&mut tracker,&session,&second,next).expect("first two unknown turns failed to match");
        assert!(pair.1 && pair.0.0.starts_with("spk-"));
        assert_eq!(tracker.backfill, vec![pending]);
        eprintln!("anonymous onset {voice}: matched adjacent unknown turns");
    }
    for voice in 0..2 {
        let reference = read(&format!("probe{}",voice*4+2));
        let enrolled = StoredVoiceprint {
            label: "模拟发言人".into(), created_at: "mock".into(),
            embedding: neural_embedding(&model,&bin,&reference,16000).unwrap(),
        };
        fs::write(&vault, serde_json::to_vec(&enrolled).unwrap()).unwrap();
        for (name,expected) in [
            (format!("start{voice}"),true), (format!("start{}",1-voice),false),
            (format!("end{voice}-0"),true), (format!("end{voice}-1"),false),
        ] {
            let session = Uuid::new_v4().to_string();
            let mut tracker = voice_turn::Tracker::default();
            let result = identify(&mut tracker,&session,&segment(&name),std::time::Instant::now());
            let matched = result.is_some_and(|(a,_)| a.0=="ours-vp");
            eprintln!("enrolled {voice}, {name}, matched={matched}");
            assert_eq!(matched,expected, "enrollment {voice}, {name}");
        }
    }
    run.complete("onset");
}

#[test]
fn local_clip_retry_replay() {
    let Some(run) = Replay::from_env() else { return };
    let owner = capture::Owner { window: "test".into(), task_id:"fixture".into(),
        case_id:Some("case".into()), proceeding_id:Some("p".into()), session_id:"s".into() };
    let c = capture::Capture::new(owner.clone());
    let mut recognizer = run.resident();
    for name in ["low0.01","pad3"] {
        let (pcm, rate) = parse_wav_pcm16(&fs::read(run.dir.join(format!("{name}.wav"))).unwrap()).unwrap();
        assert_eq!(rate,16000);
        let id = c.remember(std::time::Instant::now(),pcm).unwrap();
        let text = retry::retry(&c,&owner,&id,|s,prompt|recognizer.decode(s,prompt)).unwrap();
        eprintln!("local retry {name}: {text}");
        assert!(text.contains("没有") && (text.contains("30万元") || text.contains("三十万元"))
            && (text.contains("13万元") || text.contains("十三万元")));
    }
    c.close();
    run.complete("local_clip_retry_replay");
}

#[test]
fn double_speech_replay() {
    let Some(run) = Replay::from_env() else { return };
    if !run.models.join(pack::SPLIT_ID).exists() {return;}
    let (pcm, rate)=parse_wav_pcm16(&fs::read(run.dir.join("mixed8.wav")).unwrap()).unwrap();
    assert_eq!(rate,16000);
    let owner=capture::Owner { window:"demo".into(),task_id:"demo".into(),
        case_id:None,proceeding_id:None,session_id:"sample".into() };
    let c=capture::Capture::new(owner.clone());
    let id=c.keep_clip(std::time::Instant::now(),pcm.clone(),true).unwrap();
    let tracks=split_for_review(&run.bin,&run.models,&c,&owner,&id).unwrap();
    for track in &tracks {
        let wav=decode_base64(&track.audio).unwrap();
        let (samples,rate)=parse_wav_pcm16(&wav).unwrap();
        assert_eq!((samples.len(),rate),(pcm.len(),16000));
        assert!(turns::signal(&samples));
        eprintln!("separated candidate: {}",track.text);
    }
    if run.models.join(pack::CHECK_ID).exists() {
        assert!(tracks.iter().any(|t|t.text.contains("是否") && t.text.contains("30万")));
        assert!(tracks.iter().any(|t|t.text.contains("没有") && t.text.contains("13万")));
    }
    assert!(c.mixed(&owner,&id).unwrap()==pcm);
    c.close();
    assert!(split_for_review(&run.bin,&run.models,&c,&owner,&id).is_err());
    run.complete("double_speech_replay");
}

#[test]
fn local_mic_readback_replay() {
    let Some(run)=Replay::from_env() else {return};
    let (pcm,sr)=parse_wav_pcm16(&fs::read(run.dir.join("pad3.wav")).unwrap()).unwrap();
    assert_eq!(sr,16000);
    let model=run.models.join("ggml-large-v3-turbo-q5_0.bin");
    let mut input=vec![0.;16000];
    input.extend_from_slice(&pcm);
    input.resize(8*16000,0.);
    let output=mic_check::transcribe(&run.bin,&run.models,&model,input,false).unwrap();
    eprintln!("synthetic readback: {output}");
    assert!(output.contains("主稿与试读句相符") && output.contains("整段离线处理"));
    let quiet=mic_check::transcribe(&run.bin,&run.models,&model,vec![0.;8*16000],false).unwrap();
    assert!(quiet.contains("没有检测到可辨人声"));
    let (different,_)=parse_wav_pcm16(&fs::read(run.dir.join("pad2.wav")).unwrap()).unwrap();
    let other=mic_check::transcribe(&run.bin,&run.models,&model,different,false).unwrap();
    assert!(other.contains("有差异") && !other.contains("主稿与试读句相符"));
    run.complete("local_mic_readback_replay");
}
