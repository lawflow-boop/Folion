//! Synthetic acoustic regression only. Invoke via scripts/check_hearing_speaker_drift.py.
//! The script runs this one test in a fresh process with a disposable HOME.
use super::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[test]
fn registered_speaker_drift_replay() {
    let Some(root) = std::env::var_os("FOLION_DRIFT_DIR") else { return };
    let root = isolated(std::path::PathBuf::from(root));
    let vault = voiceprint_file().unwrap();
    let model = PathBuf::from(std::env::var_os("FOLION_DRIFT_MODEL").unwrap());
    assert!(pack::speaker_ready(&model));
    let binary = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/asr/folion-speaker");
    assert!(binary.is_file() && !binary.is_symlink());
    let read = |file: &str| {
        let path = root.join(file);
        assert!(path.is_file() && !path.is_symlink());
        fs::read(path).unwrap()
    };
    let manifest: Value = serde_json::from_slice(&read("manifest.json")).unwrap();
    assert_eq!(manifest["version"], 1);
    let clip = |id: u64| {
        let (pcm, rate) = parse_wav_pcm16(&read(&format!("clip-{id}.wav"))).unwrap();
        assert_eq!(rate, 16_000);
        assert!(!pcm.is_empty() && pcm.len() <= 30 * 16_000);
        pcm
    };
    let encode = |samples: &[f32]| neural_embedding(&model, &binary, samples, 16_000);
    let calibration: Vec<_> = manifest["calibration"].as_array().unwrap().iter()
        .map(|id| encode(&clip(id.as_u64().unwrap())).expect("CAM++ calibration failed")).collect();
    let reference = &calibration[0];
    assert!(reference.len() >= 128);
    let similarity: Vec<_> = calibration.iter().map(|v| cosine_similarity(reference, v)).collect();
    // Choose the nearest and farthest distinct voices by their enrollment
    // clips. The subsequent challenge uses different speech and room noise.
    let mut controls: Vec<_> = (1..similarity.len()).collect();
    controls.sort_by(|&a, &b| similarity[a].total_cmp(&similarity[b]));
    let far = controls[0];
    let near = *controls.last().unwrap();
    assert_ne!(far, near);

    // Exercise the live profile matching code using a test-only inline
    // record. No Keychain entry is created, read, overwritten or removed.
    let fake = StoredVoiceprint {
        label: "合成登记音".into(), created_at: "fixture".into(), embedding: reference.clone(),
    };
    let mut file = fs::File::create_new(&vault).unwrap();
    file.write_all(&serde_json::to_vec(&fake).unwrap()).unwrap();
    drop(file);

    let mut rows: Vec<Value> = Vec::new();
    let mut pending = HashMap::new();
    let mut tracker = voice_turn::Tracker::default();
    let mut session = String::new();
    let mut previous = None;
    let mut clock = Instant::now();
    let mut scenario = "";
    for item in manifest["paths"].as_array().unwrap() {
        let name = item["test"].as_str().unwrap();
        if name != scenario {
            scenario = name;
            tracker = voice_turn::Tracker::default();
            previous = None;
            pending.clear();
            session = Uuid::new_v4().to_string();
        }
        let truth = match item["clip"].as_str() {
            Some("near_voice") => near,
            Some("distinct_voice") => far,
            None => 0,
            _ => panic!("unknown test voice"),
        };
        let id = if truth == 0 { &item["clip"] } else { &manifest["controls"][truth] };
        let seg = segmenter::Segment {
            samples: clip(id.as_u64().unwrap()), enhanced: None, short: false,
            detected_speech: true, forced_continuation: item["forced"].as_bool().unwrap(),
            draft: String::new(), offset_from_end_ms: 0,
            review: item["uncertain"].as_bool().unwrap().then_some("发言人待核"),
        };
        let samples = seg.recognition_audio();
        let vector = encode(samples).expect("CAM++ challenge failed");
        assert_eq!(vector.len(), reference.len());
        let score = cosine_similarity(reference, &vector);
        let prior = previous.as_deref().map(|v| cosine_similarity(v, &vector));
        let gap = item["pause"].as_u64().unwrap();
        clock += Duration::from_millis(gap);
        // No supplied transcript, expected speaker, or semantic role hint.
        let result = tracker.identify(voice_turn::Context {
            session: &session, opposing: "", ours: "", previous_role: "", previous_text: "",
        }, &seg, clock, "模拟发言", false, encode);
        let assigned = result.as_ref().map(|((speaker, ..), _)| speaker.as_str());
        let label = match assigned {
            Some("ours-vp") => "registered",
            Some(_) => "other",
            None => "pending",
        };
        for id in &tracker.backfill {
            let row: usize = pending.remove(id).expect("unknown backfill");
            rows[row]["final"] = json!(label);
        }
        if let Some(id) = tracker.unresolved_id.take() { pending.insert(id, rows.len()); }
        rows.push(json!({
            "scenario": name, "clip": id, "voice": truth,
            "gap_ms": gap, "duration_ms": samples.len()/16, "uncertain": seg.review.is_some(),
            "enrolled_similarity": score, "previous_similarity": prior,
            "initial": label, "final": label,
        }));
        previous = Some(vector);
        clock += Duration::from_secs_f64(samples.len() as f64 / 16_000.);
    }
    let run = Uuid::parse_str(&std::env::var("FOLION_DRIFT_RUN").unwrap()).unwrap();
    let output = root.join(format!("result-{run}.json"));
    let report = json!({"calibration": similarity, "nearest": near, "farthest": far, "turns": rows});
    fs::File::create_new(output).unwrap().write_all(&serde_json::to_vec_pretty(&report).unwrap()).unwrap();
}

fn isolated(root: PathBuf) -> PathBuf {
    let root = root.canonicalize().unwrap();
    let scratch = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("tmp").canonicalize().unwrap();
    assert_eq!(root.parent(), Some(scratch.as_path()));
    assert!(root.file_name().unwrap().to_string_lossy().starts_with("drift-"));
    let sandbox = std::env::temp_dir().canonicalize().unwrap();
    assert!(sandbox.starts_with(&root) && sandbox != root);
    let home = PathBuf::from(std::env::var_os("HOME").unwrap()).canonicalize().unwrap();
    assert!(home.starts_with(&sandbox));
    let vault = voiceprint_file().unwrap();
    assert!(vault.parent().unwrap().canonicalize().unwrap().starts_with(&sandbox));
    assert!(!vault.exists() && !vault.is_symlink());

    root
}

// A single uninterrupted waveform. No sentence boundaries, reference speaker
// IDs, expected words, or synthetic enrollment are supplied to the pipeline.
#[test]
fn dense_native_conversation() {
    use std::sync::atomic::AtomicUsize;
    use std::sync::mpsc::sync_channel;
    let Some(root) = std::env::var_os("FOLION_DRIFT_DIR") else { return };
    let root = isolated(root.into());
    let speed: u32 = std::env::var("FOLION_DRIFT_SPEED").unwrap().parse().unwrap();
    assert!((1..=4).contains(&speed));
    let speaker = PathBuf::from(std::env::var_os("FOLION_DRIFT_MODEL").unwrap());
    assert!(pack::speaker_ready(&speaker));
    let models = speaker.parent().unwrap();
    let bin = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/asr");
    let wav = root.join("dense.wav");
    assert!(wav.is_file() && !wav.is_symlink());
    let (audio, sr) = parse_wav_pcm16(&fs::read(wav).unwrap()).unwrap();
    assert_eq!(sr, 16000);
    assert!((240*16000..=260*16000).contains(&audio.len()));
    let startup = Instant::now();
    let engine = sherpa::Engine::open(&bin.join("folion-live"), &models.join(pack::ID), Some(&speaker)).unwrap();
    assert!(engine.has_speakers());
    let mut front = segmenter::Segmenter::with_engine(engine);
    let mut resident = whisper_worker::WhisperWorker::open(
        &bin.join("folion-whisper"), &models.join("ggml-large-v3-turbo-q5_0.bin")).unwrap();
    let mut checker = mandarin::Check::open(&bin, models).unwrap();
    let extra = checker.enabled();
    let startup_ms = startup.elapsed().as_millis();
    let (tx, rx) = sync_channel::<(usize, usize, Instant, segmenter::Segment)>(96);
    let queued = AtomicUsize::new(0);
    let depth = AtomicUsize::new(0);
    let (mut dropped, mut drafts, mut peak, mut peak_n, mut late, mut restarts) = (0,0,0,0,0,0);
    let start = Instant::now();
    let mut first = None;
    let rows = std::thread::scope(|scope| {
        let consumer = scope.spawn(|| {
            let session = Uuid::new_v4().to_string();
            let mut tracker = voice_turn::Tracker::default();
            let mut prior = (String::new(), String::new());
            let mut rows: Vec<Value> = vec![];
            let mut pending: HashMap<String, usize> = HashMap::new();
            for (at, length, enqueued, mut seg) in rx {
                let began = Instant::now();
                depth.fetch_sub(1, Ordering::Relaxed);
                let backlog = queued.fetch_sub(seg.samples.len(), Ordering::Relaxed) - seg.samples.len();
                let (role, last) = std::mem::take(&mut prior);
                let draft_only = seg.samples.is_empty();
                let text = if draft_only {
                    String::new()
                } else {
                    let prompt = build_legal_whisper_prompt("", "", "", if seg.short { "" } else { &last });
                    resident.decode(&seg.whisper_input(), &prompt).expect("resident Whisper interrupted")
                };
                let decision = if backlog > 5 * 16000 || draft_only {
                    reconcile::reconcile(&seg.draft, &text)
                } else {
                    checker.evaluate(&seg, &text, resident.mean_probability)
                };
                assert_eq!(checker.enabled(), extra, "Mandarin worker stopped");
                seg.short |= reconcile::check_short_position(&decision.text, length);
                let result = tracker.identify(voice_turn::Context {
                    session: &session, opposing: "", ours: "我方为原告",
                    previous_role: &role, previous_text: &last,
                }, &seg, start + Duration::from_secs_f64(at as f64 / 16000.),
                    &decision.text, decision.review.is_some(),
                    |x| neural_embedding(&speaker, &bin.join("folion-speaker"), x, 16000));
                let verified = result.as_ref().is_some_and(|(_, ok)| *ok);
                let review = seg.review.filter(|_| !verified).or(decision.review)
                    .or(seg.short.then_some("短答待核"));
                let cluster = result.map(|((id, _, inferred, _, _), _)| {
                    if review.is_none() { prior = (inferred, decision.text.clone()); }
                    id
                });
                for id in &tracker.backfill {
                    if let Some(row) = pending.remove(id) {
                        rows[row]["cluster"] = json!(cluster);
                    }
                }
                if let Some(id) = tracker.unresolved_id.take() { pending.insert(id, rows.len()); }
                rows.push(json!({
                    "start":at, "length":length, "text":decision.text, "cluster":cluster,
                    "review":review, "draft_only":draft_only, "whisper_nonempty":!text.trim().is_empty(),
                    "wait_ms":began.duration_since(enqueued).as_millis(),
                    "service_ms":began.elapsed().as_millis(), "done_ms":start.elapsed().as_millis(),
                }));
            }
            rows
        });
        let mut sent = 0;
        for block in audio.chunks(2400) {
            sent += block.len();
            let due = Duration::from_secs_f64(sent as f64 / (16000 * speed) as f64);
            std::thread::sleep(due.saturating_sub(start.elapsed()));
            late = late.max(start.elapsed().saturating_sub(due).as_millis());
            let mut out = vec![];
            front.push(block, &mut |s| out.push(s));
            if !front.partial.is_empty() { first.get_or_insert(start.elapsed().as_millis()); }
            if sent == audio.len() { front.finish(&mut |s| out.push(s)); }
            assert!(front.healthy());
            restarts += usize::from(front.take_restart());
            for mut seg in out {
                let at = sent.saturating_sub(seg.offset_from_end_ms.max(0) as usize * 16);
                let length = seg.samples.len();
                if queued.load(Ordering::Relaxed) + length > 30 * 16000 {
                    if seg.draft.is_empty() { dropped += 1; continue; }
                    seg.samples.clear();
                    seg.enhanced = None;
                    seg.review = Some("转写积压");
                }
                let n = seg.samples.len();
                let bytes = queued.fetch_add(n, Ordering::Relaxed) + n;
                let jobs = depth.fetch_add(1, Ordering::Relaxed) + 1;
                if tx.try_send((at, length, Instant::now(), seg)).is_err() {
                    queued.fetch_sub(n, Ordering::Relaxed);
                    depth.fetch_sub(1, Ordering::Relaxed);
                    dropped += 1;
                } else {
                    peak = peak.max(bytes);
                    peak_n = peak_n.max(jobs);
                    drafts += usize::from(n == 0);
                }
            }
        }
        drop(tx);
        consumer.join().unwrap()
    });
    let report = json!({
        "turns":rows, "speed":speed, "startup_ms":startup_ms, "duration_ms":audio.len()/16,
        "wall_ms":start.elapsed().as_millis(), "first_ms":first, "max_lag_ms":late,
        "peak_audio_ms":peak/16, "peak_jobs":peak_n, "dropped":dropped,
        "draft_only":drafts, "restarts":restarts, "mandarin":extra,
    });
    let run = Uuid::parse_str(&std::env::var("FOLION_DRIFT_RUN").unwrap()).unwrap();
    fs::File::create_new(root.join(format!("result-{run}.json"))).unwrap()
        .write_all(&serde_json::to_vec_pretty(&report).unwrap()).unwrap();
}
