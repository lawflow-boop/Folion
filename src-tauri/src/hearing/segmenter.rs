//! Local capture only. Detect pauses on the actual PCM, independently of the
//! UI meter, the microphone callback size and the 150 ms device watchdog.
use super::{rms_energy, sherpa::Engine, boundary, turns};
use std::time::{Duration, Instant};

#[path = "acoustics.rs"]
mod acoustics;

// Enhance only an on-demand copy; never alter the underlying playback buffer.
pub(super) fn enhance_copy(pcm: &[f32]) -> Vec<f32> {
    let mut filter = acoustics::FarField::default();
    let mut output = Vec::with_capacity(pcm.len());
    for frame in pcm.chunks(FRAME) { filter.process(frame, &mut output); }
    output
}

const RATE: usize = 16_000;
const FRAME: usize = RATE / 50; // 20 ms
const PRE_ROLL: usize = 8 * FRAME;
const MIN_VOICE: usize = 4 * FRAME;
const PAUSE: usize = 22 * FRAME;
const HOLD: usize = 50 * FRAME;
const SOFT_LIMIT: usize = 430 * FRAME;
const MAX_SEGMENT: usize = 600 * FRAME;
const SPEECH_GRACE: usize = 40 * FRAME;

pub(super) struct Segment {
    pub samples: Vec<f32>,
    pub enhanced: Option<Vec<f32>>,
    pub short: bool,
    pub detected_speech: bool,
    pub forced_continuation: bool,
    pub draft: String,
    pub review: Option<&'static str>,
    pub offset_from_end_ms: i64,
}

impl Segment {
    // Playback and level checks always use samples, never this copy.
    pub fn recognition_audio(&self) -> &[f32] {
        self.enhanced.as_deref().unwrap_or(&self.samples)
    }

    // Keep artificial silence out of speaker recognition and pause detection.
    pub fn whisper_input(&self) -> std::borrow::Cow<'_, [f32]> {
        let pcm = self.recognition_audio();
        if self.short {
            let audio = turns::prepare(pcm, 0);
            return super::reconcile::short_input(audio.as_deref().unwrap_or(pcm)).into();
        }
        super::live_recognizer_input(pcm).unwrap_or_else(|| pcm.into())
    }
}

// At most two distinct pause probes per utterance. Check elapsed time
// between model calls, so a slow worker cannot schedule more probes.
const PROBE_BUDGET: Duration = Duration::from_millis(360);

#[derive(Default)]
struct EarlySplit {
    last_gap: usize,
    attempts: u8,
    spent: Duration,
}

impl EarlySplit {
    fn pause(&self, pcm: &[f32], first_voice: usize) -> Option<(usize, usize)> {
        if self.attempts >= 2 || self.spent >= PROBE_BUDGET
            || pcm.len() < first_voice + 140 * FRAME || pcm.len() > 6 * RATE
        {
            return None;
        }
        let gate = (turns::level(pcm) * 0.075).clamp(0.00025, 0.004);
        // Check only the last 0.90–1.06 s of resumed speech. Longer
        // pauses already use the normal, less expensive endpoint path.
        for resumed in 45..=53 {
            let b = pcm.len() - resumed * FRAME;
            if b <= self.last_gap || rms_energy(&pcm[b..b + FRAME]) < gate { continue; }
            let gap = pcm[..b].rchunks_exact(FRAME).take(21)
                .take_while(|frame| rms_energy(frame) < gate).count();
            let a = b - gap * FRAME;
            if (5..=20).contains(&gap) && a >= first_voice + 90 * FRAME {
                return Some((a, b));
            }
        }
        None
    }

    fn confirm(&mut self, pcm: &[f32], a: usize, b: usize, engine: &Engine) -> bool {
        self.last_gap = b;
        self.attempts += 1;
        let began = Instant::now();
        let deadline = began + PROBE_BUDGET.saturating_sub(self.spent);
        let verify = || -> Option<bool> {
            let audio = turns::prepare(pcm, 0)?;
            let turns = engine.turns(&audio);
            let exact = match turns.as_slice() {
                &[(_, end, first), (start, last, second)] if first>=0 && second>=0 &&
                    first!=second && end<=start && end.abs_diff(a)<2400 &&
                    start.abs_diff(b)<2400 && last+RATE/4>=audio.len() => true,
                // The online diarizer can report just one region when the
                // second speaker has spoken for less than a second. Require
                // two mutually consistent voice windows on EACH side.
                &[(from,to,id)] if id>=0 && from<to && to<=audio.len() => false,
                _ => return None,
            };
            if !exact {
                let flank = rms_energy(&audio[a-45*FRAME..a]).min(rms_energy(&audio[b..]));
                let gap = rms_energy(&audio[a..b]);
                if flank < 0.0006 || gap > flank*0.22 { return None; }
                if audio[b..].chunks_exact(FRAME).filter(|x| rms_energy(x)>gap.max(0.0001)*2.).count()<15 {
                    return None;
                }
            }
            let embedding = |x: &[f32]| {
                if Instant::now() >= deadline { return None; }
                engine.embedding(x)
            };
            let left = embedding(&audio[a - 60 * FRAME..a])?;
            let right = embedding(&audio[b..])?;
            let head = embedding(&audio[a - 90 * FRAME..a - 30 * FRAME])?;
            if left.len() != head.len() || right.len() != head.len() { return None; }
            let sim = super::cosine_similarity;
            let cross = sim(&left, &right).max(sim(&head, &right));
            let steady = sim(&head,&left);
            if exact { return Some(cross < 0.35 && steady > 0.50); }
            if cross > 0.30 || steady < 0.65 { return Some(false); }
            let tail = embedding(&audio[audio.len()-30*FRAME..])?;
            Some(sustained_change(&head,&left,&right,&tail))
        };
        let ok = verify() == Some(true);
        self.spent += began.elapsed();
        // A completed check stays valid if its last call consumed the budget.
        // Do not issue another probe for this utterance in that case.
        ok
    }
}

fn sustained_change(head:&[f32], left:&[f32], right:&[f32], tail:&[f32])->bool {
    let sim=super::cosine_similarity;
    if head.len()<128 || [head,left,right,tail].iter().any(|x|
        x.len()!=head.len() || !(0.98..=1.02).contains(&sim(x,x))) {return false;}
    sim(head,left)>=0.65 && sim(right,tail)>=0.65 &&
        [head,left].iter().all(|a| [right,tail].iter().all(|b| sim(a,b)<=0.30))
}

#[test]
fn short_pause_needs_two_coherent_sides_and_no_shared_voice() {
    let mut a=vec![0.;192];
    let mut b=a.clone();
    a[0]=1.; b[1]=1.;
    assert!(sustained_change(&a,&a,&b,&b));
    assert!(!sustained_change(&a,&a,&a,&a));
    assert!(!sustained_change(&a,&b,&b,&b));
    assert!(!sustained_change(&a,&a,&b,&a));
    assert!(!sustained_change(&a,&a,&b,&[]));
    let mut near=b.clone();
    near[0]=0.6; near[1]=0.8;
    assert!(!sustained_change(&a,&a,&near,&near));
}

#[derive(Default)]
pub(super) struct Segmenter {
    samples: Vec<f32>,
    pending: Vec<f32>,
    far_field: Option<Box<acoustics::FarField>>,
    enhanced: Vec<f32>,
    first_voice: usize,
    voiced: usize,
    quiet: usize,
    noise: [f32; 20],
    noise_cursor: usize,
    engine: Option<Engine>,
    decoded: usize,
    pub partial: String,
    neural_voice: bool,
    early: EarlySplit,
    resumed: Option<(usize, usize)>,
    forced_continuation: bool,
    keep_silence: usize,
    recent_detected: u128,
    recent_voice: u128, // one bit per 20 ms frame, enough to restore the trailing turn
}

impl Segmenter {
    pub fn with_engine(engine: Engine) -> Self {
        Self { engine: Some(engine), ..Self::default() }
    }

    pub fn set_far_field(&mut self, enabled: bool) {
        if self.far_field.is_some() == enabled { return; }
        self.far_field = enabled.then(Box::default);
        self.enhanced = if enabled { self.samples.clone() } else { Vec::new() };
        self.noise_cursor = 0;
    }

    pub fn take_restart(&self) -> bool {
        self.engine.as_ref().is_some_and(|engine| engine.take_restart())
    }

    pub fn healthy(&self) -> bool {
        self.engine.as_ref().is_some_and(|engine| engine.healthy())
    }

    pub fn push(&mut self, mut input: &[f32], emit: &mut impl FnMut(Segment)) {
        while !input.is_empty() {
            let take = (FRAME - self.pending.len()).min(input.len());
            self.pending.extend_from_slice(&input[..take]);
            input = &input[take..];
            if self.pending.len() == FRAME {
                // A pause can end inside the 150 ms callback. The retained
                // tail's timestamp must still point exactly to the earlier cut.
                let remainder = input.len();
                self.process_frame(&mut |mut segment| {
                    segment.offset_from_end_ms += remainder as i64 / 16;
                    emit(segment);
                });
            }
        }
        if self.voiced >= MIN_VOICE && self.decoded < self.samples.len() {
            // Don't feed an unverified new speaker to the previous decoder.
            // Keep collecting the original frames until the pause is resolved.
            if self.resumed.is_some() || self.quiet >= PAUSE { return; }
            if let Some(first) = self.take_early_turn() { emit(first); }
            if let Some(engine) = &mut self.engine {
                let pcm = if self.far_field.is_some() { &self.enhanced } else { &self.samples };
                self.partial = engine.decode(&pcm[self.decoded..], false);
                self.decoded = self.samples.len();
            }
        }
    }

    fn take_early_turn(&mut self) -> Option<Segment> {
        let engine = self.engine.as_mut()?;
        if !engine.has_speakers() { return None; }
        let audio = if self.far_field.is_some() { &self.enhanced } else { &self.samples };
        let (a, b) = self.early.pause(audio, self.first_voice)?;
        let resumed = (audio.len() - b) / FRAME;
        let voice = self.recent_voice as u64 & ((1u64 << resumed) - 1);
        if voice.count_ones() < 4 || !self.early.confirm(audio, a, b, engine) { return None; }

        // Keep the physical VAD and acoustic history intact. Discard the
        // mixed decoder result, finalize the head and let push replay the
        // retained tail exactly once into a fresh recognizer stream.
        let cut = a + (b - a) / (2 * FRAME) * FRAME;
        if self.decoded != 0 {
            let _ = engine.decode(&[], true);
            if !engine.healthy() { return None; }
        }
        let draft = engine.decode(&audio[..cut], true);
        Some(self.detach_head(cut, voice, draft))
    }

    fn detach_head(&mut self, cut: usize, voice: u64, draft: String) -> Segment {
        let offset_from_end_ms = (self.samples.len() + self.pending.len()) as i64 / 16;
        let samples = self.samples.drain(..cut).collect();
        let enhanced = self.far_field.is_some().then(|| self.enhanced.drain(..cut).collect());
        self.recent_voice = u128::from(voice);
        self.recent_detected &= (1u128 << 53) - 1;
        self.keep_silence = 0;
        self.voiced = voice.count_ones() as usize * FRAME;
        self.first_voice = self.samples.len() - voice.ilog2() as usize * FRAME - FRAME;
        self.decoded = 0;
        self.partial.clear();
        self.early = EarlySplit::default();
        self.neural_voice = true; // both sides confirmed by the diarizer
        Segment {
            samples, enhanced, short: false, detected_speech: true, forced_continuation: std::mem::take(&mut self.forced_continuation),
            draft, review: None, offset_from_end_ms,
        }
    }

    fn process_frame(&mut self, emit: &mut impl FnMut(Segment)) {
        // Calibrate on 400 ms of actual background, never on an ongoing turn.
        // In a quiet room weak voices can still be clear well below 0.004.
        let energy = rms_energy(&self.pending);
        let threshold = if self.noise_cursor < self.noise.len() {
            0.004
        } else {
            let background = self.noise.iter().copied().fold(0.0_f32, f32::max);
            (background * 3.0).clamp(0.0006, 0.004)
        };
        let evidence = self.far_field.as_mut()
            .map(|filter| filter.process(&self.pending, &mut self.enhanced));
        let frame = if evidence.is_some() { &self.enhanced[self.samples.len()..] } else { &self.pending };
        let detected = self.engine.as_mut().is_some_and(|e| e.speech(frame));
        self.neural_voice |= detected;
        self.recent_detected = (self.recent_detected << 1) | u128::from(detected);
        // Strong evidence from either detector is sufficient. The neural
        // detector has a trailing hold, so don't count digital silence twice.
        let speech = match evidence {
            Some(far) => far.speech(detected),
            None => energy >= threshold || (detected && energy >= 0.0001),
        };
        self.recent_voice = (self.recent_voice << 1) | u128::from(speech);
        if speech {
            if self.voiced >= MIN_VOICE && self.quiet >= PAUSE && self.resumed.is_none() {
                self.resumed = Some((self.samples.len() - self.quiet, self.samples.len()));
            }
            if self.voiced == 0 {
                self.first_voice = self.samples.len();
            }
            self.voiced += self.pending.len();
            self.quiet = 0;
        } else {
            self.quiet += self.pending.len();
        }
        self.samples.append(&mut self.pending);
        if self.voiced == 0 {
            if self.samples.len() >= PRE_ROLL { self.forced_continuation = false; }
            self.noise[self.noise_cursor % self.noise.len()] = energy;
            self.noise_cursor += 1;
            let keep = if self.far_field.is_some() { 2 * PRE_ROLL } else { PRE_ROLL };
            // A soft length limit can fall mid-breath. Preserve the
            // remainder of that pause on the tail, bounded by HOLD.
            if self.samples.len() >= self.keep_silence { self.keep_silence = 0; }
            let discard = self.samples.len().saturating_sub(keep.max(self.keep_silence));
            if self.far_field.is_some() { self.enhanced.drain(..discard); }
            self.samples.drain(..discard);
            self.quiet = 0;
            return;
        }
        if let Some((_, b)) = self.resumed {
            if self.samples.len() >= b + 40 * FRAME || self.quiet >= PAUSE
                || self.samples.len() >= MAX_SEGMENT
            {
                self.resolve_pause(emit);
            } else {
                // Never let the soft length limit bypass the pending speaker
                // decision: the new speech may be an independent short reply.
                return;
            }
        }
        let n = self.samples.len();
        let short = n - self.first_voice - self.quiet < RATE;
        // Keep the original low-latency endpoint for short replies and
        // when a voiceprint cannot be checked. Longer explanations may
        // continue across a breath, including its real silence samples.
        let wait = if short || n >= SOFT_LIMIT || !self.engine.as_ref().is_some_and(Engine::has_speakers) {
            PAUSE
        } else { HOLD };
        let natural = n >= SOFT_LIMIT && self.quiet >= 10 * FRAME;
        // Near the cap, prefer a 60 ms trough at least 34 dB below the
        // preceding 200 ms. This also works when a VAD hold masks the dip.
        let narrow = n >= 475 * FRAME && {
            let audio = if self.far_field.is_some() { &self.enhanced } else { &self.samples };
            let trough = rms_energy(&audio[n - 3 * FRAME..]);
            let preceding = rms_energy(&audio[n - 13 * FRAME..n - 3 * FRAME]);
            self.quiet >= 4 * FRAME || trough < (preceding * 0.02).min(0.0025)
        };
        // Let a live utterance finish its last syllables before forcing a
        // split. Real pauses and the existing noise bound still win.
        let cap = if self.neural_voice { MAX_SEGMENT + SPEECH_GRACE } else { MAX_SEGMENT };
        if self.quiet >= wait || natural || narrow || n >= cap {
            let forced = n >= cap && self.quiet < 6 * FRAME && !narrow;
            if forced && self.roll_at_trough(emit) { return; }
            let keep_silence = if n >= SOFT_LIMIT { HOLD.saturating_sub(self.quiet) } else { 0 };
            self.flush(emit);
            self.forced_continuation = forced;
            self.keep_silence = keep_silence;
        }
    }

    // A turn can end a syllable after the stream limit. Splitting exactly
    // there sends that syllable alone to Whisper. Prefer a deep trough with
    // a full second of speech context already buffered on the trailing side.
    fn roll_at_trough(&mut self, emit: &mut impl FnMut(Segment)) -> bool {
        let n = self.samples.len();
        let pcm = if self.far_field.is_some() { &self.enhanced } else { &self.samples };
        let mut best = None;
        let mut ratio = 0.08;
        for frames in 60..=125 {
            let cut = n - frames * FRAME;
            let center = rms_energy(&pcm[cut - FRAME / 2..cut + FRAME / 2]);
            let sides = rms_energy(&pcm[cut - 8 * FRAME..cut])
                .min(rms_energy(&pcm[cut..cut + 8 * FRAME]));
            if center >= ratio * sides { continue; }
            let mask = (1_u128 << frames) - 1;
            let voice = self.recent_voice & mask;
            if voice.count_ones() < 30 || voice.ilog2() < 50 { continue; }
            ratio = center / sides;
            best = Some((cut, voice, self.recent_detected & mask));
        }
        let Some((cut, voice, detected)) = best else { return false };
        let first = n - cut - (voice.ilog2() as usize + 1) * FRAME;
        self.split_buffer(cut, first, 0, voice, detected, emit);
        self.forced_continuation = true;
        true
    }

    // A pause that would previously have ended the turn can only be
    // bridged on affirmative voiceprint evidence. Otherwise split at the
    // original silence and re-run the normal overlap checks on each side.
    fn resolve_pause(&mut self, emit: &mut impl FnMut(Segment)) {
        let Some((a, b)) = self.resumed.take() else { return };
        let n = self.samples.len();
        let tail_frames = (n - b).div_ceil(FRAME);
        let mask = (1_u128 << tail_frames) - 1;
        let voice = self.recent_voice & mask;
        let detected = self.recent_detected & mask;
        if voice.count_ones() < 4 { return; }
        let Some(engine) = self.engine.as_mut() else { return };
        let pcm = if self.far_field.is_some() { &self.enhanced } else { &self.samples };
        if a >= self.first_voice + RATE && n - b - self.quiet >= 30 * FRAME {
            let left = engine.embedding(&pcm[a.saturating_sub(75 * FRAME)..a]);
            let right = engine.embedding(&pcm[b..]);
            if let (Some(x), Some(y)) = (left, right) {
                if super::cosine_similarity(&x, &y) >= 0.58 { return; }
            }
        }
        let cut = b - PRE_ROLL;
        self.split_buffer(cut, b - cut, cut - a, voice, detected, emit);
    }

    // Split both signals at exactly the same sample, without feeding the
    // retained suffix through VAD a second time. A mixed draft is discarded.
    fn split_buffer(&mut self, cut: usize, first: usize, head_quiet: usize,
        voice: u128, detected: u128, emit: &mut impl FnMut(Segment)) {
        let n = self.samples.len();
        if self.decoded > cut {
            if let Some(engine) = &mut self.engine { let _ = engine.decode(&[], true); }
            self.decoded = 0;
        }
        let samples = self.samples.split_off(cut);
        let enhanced = if self.far_field.is_some() {
            self.enhanced.split_off(cut)
        } else { Vec::new() };
        let trailing_quiet = self.quiet;
        let trailing_voiced = voice.count_ones() as usize * FRAME;
        self.quiet = head_quiet;
        self.voiced = self.voiced.saturating_sub(trailing_voiced).max(MIN_VOICE);
        self.flush(&mut |mut head| {
            head.offset_from_end_ms += (n - cut) as i64 / 16;
            emit(head);
        });
        self.samples = samples;
        self.enhanced = enhanced;
        self.recent_voice = voice;
        self.first_voice = first;
        self.voiced = trailing_voiced;
        self.quiet = trailing_quiet;
        self.recent_detected = detected;
        self.neural_voice = detected != 0;
    }

    // Called on stop and before replacing an input device. Never join the
    // previous microphone's final syllable to audio from the new device.
    pub fn finish(&mut self, emit: &mut impl FnMut(Segment)) {
        if !self.pending.is_empty() {
            self.process_frame(emit);
        }
        self.resolve_pause(emit);
        self.flush(emit);
        self.noise_cursor = 0;
        if let Some(filter) = self.far_field.as_mut() { **filter = Default::default(); }
        if let Some(engine) = &mut self.engine { engine.reset_vad(); }
    }

    fn flush(&mut self, emit: &mut impl FnMut(Segment)) {
        let mut old = std::mem::take(self);
        self.noise = old.noise;
        self.noise_cursor = old.noise_cursor;
        self.engine = old.engine.take();
        self.far_field = old.far_field.take();
        if old.voiced < MIN_VOICE && !(old.forced_continuation && old.voiced > 0) { return; }
        let span = old.samples.len() - old.first_voice - old.quiet;
        let offset = old.samples.len();
        let mut segment = Segment {
            samples: old.samples,
            enhanced: self.far_field.is_some().then_some(old.enhanced),
            short: span < RATE,
            detected_speech: old.neural_voice,
            forced_continuation: old.forced_continuation,
            draft: String::new(),
            review: None,
            offset_from_end_ms: offset as i64 / 16,
        };
        let Some(engine) = &mut self.engine else {
            emit(segment);
            return;
        };
        segment.draft = engine.decode(&segment.recognition_audio()[old.decoded..], true);
        if !engine.has_speakers() || segment.short {
            if !engine.has_speakers() { segment.review = Some("未启用多人分段"); }
            emit(segment);
            return;
        }
        let prepared = turns::prepare(segment.recognition_audio(), 0);
        let speech = prepared.as_deref().unwrap_or_else(|| segment.recognition_audio());
        let found = engine.turns(speech);
        let parts = super::overlap::split(speech, &found)
            .unwrap_or_else(|| boundary::split_checked(speech, &found, |pcm| engine.embedding(pcm)));
        if parts.len() <= 1 {
            if let Some(part) = parts.first() {
                segment.review = part.review;
                segment.short |= part.short;
            } else {
                segment.review = Some("发言人待核");
            }
            segment.detected_speech |= !found.is_empty();
            if !old.neural_voice && segment.draft.is_empty() && found.is_empty() {
                segment.review = Some("人声不清");
            }
            // Short questions after a rapid handoff sometimes start with
            // too little pre-roll. Re-decode that same isolated utterance
            // with a new stream, never borrowing the previous voice. Only
            // a minor change is eligible as the streaming candidate. The
            // independent second pass remains authoritative on conflict.
            if segment.review.is_none() && !segment.short && span<=RATE*5/2 &&
                old.first_voice < PRE_ROLL && super::reconcile::brief_question(&segment.draft) {
                let pcm=segment.recognition_audio();
                let mut isolated=Vec::with_capacity(PRE_ROLL+pcm.len());
                isolated.resize(PRE_ROLL,0.);
                isolated.extend_from_slice(pcm);
                let isolated_text=engine.decode(&isolated,true);
                if super::reconcile::safe_question_read(&segment.draft,&isolated_text) {
                    segment.draft=isolated_text;
                }
            }
            emit(segment);
            return;
        }
        // Never use the previous mixed transcript as a candidate for either speaker.
        for part in parts {
            let samples = segment.samples[part.start..part.end].to_vec();
            let enhanced = segment.enhanced.as_ref().map(|a| a[part.start..part.end].to_vec());
            let draft = engine.decode(enhanced.as_deref().unwrap_or(&samples), true);
            emit(Segment {
                samples, enhanced, short: part.short, draft, review: part.review, detected_speech: true,
                forced_continuation: part.start == 0 && segment.forced_continuation,
                offset_from_end_ms: (segment.samples.len() - part.start) as i64 / 16,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(input: &[f32], block: usize) -> Vec<Segment> {
        let mut detector = Segmenter::default();
        let mut out = Vec::new();
        let mut emit = |s| out.push(s);
        for part in input.chunks(block) {
            detector.push(part, &mut emit);
        }
        detector.finish(&mut emit);
        detector.finish(&mut emit);
        out
    }

    #[test]
    fn early_probe_requires_a_recent_pause_and_never_repeats_a_rejected_gap() {
        let mut pcm = vec![0.1; 94 * FRAME];
        pcm.extend(vec![0.; 6 * FRAME]);
        pcm.extend(vec![0.1; 45 * FRAME]);
        let mut probe = EarlySplit::default();
        assert_eq!(probe.pause(&pcm, 0), Some((94 * FRAME, 100 * FRAME)));
        assert!(probe.pause(&pcm[..144 * FRAME], 0).is_none());
        assert!(probe.pause(&pcm, 10 * FRAME).is_none());
        probe.last_gap = 100 * FRAME;
        assert!(probe.pause(&pcm, 0).is_none());
        probe.last_gap = 0;
        probe.spent = PROBE_BUDGET;
        assert!(probe.pause(&pcm, 0).is_none());
        probe.spent = Duration::ZERO;
        probe.attempts = 2;
        assert!(probe.pause(&pcm, 0).is_none());
    }

    #[test]
    fn early_cut_retains_raw_enhanced_and_pending_audio_and_resets_only_the_draft() {
        let raw: Vec<_> = (0..145 * FRAME).map(|i| i as f32 / 100000.).collect();
        let enhanced: Vec<_> = raw.iter().map(|x| x * 2.).collect();
        let mut d = Segmenter {
            samples: raw.clone(), enhanced: enhanced.clone(), pending: vec![0.; FRAME / 2],
            far_field: Some(Box::default()), decoded: raw.len(), partial: "mixed".into(),
            ..Segmenter::default()
        };
        let head = d.detach_head(97 * FRAME, (1u64 << 45) - 1, "first".into());
        assert_eq!(head.offset_from_end_ms, 2910);
        assert_eq!(head.draft, "first");
        assert!(head.detected_speech && d.neural_voice);
        assert!(d.partial.is_empty() && d.decoded == 0 && d.first_voice == 3 * FRAME);
        assert!(d.pending.len() == FRAME / 2 && d.far_field.is_some());
        assert!([&head.samples[..], &d.samples[..]].concat() == raw);
        assert!([head.recognition_audio(), &d.enhanced[..]].concat() == enhanced);
        let mut tail = vec![];
        d.push(&vec![0.; PAUSE + 2 * FRAME + FRAME / 2], &mut |s| tail.push(s));
        assert_eq!(tail.len(), 1);
        assert_eq!(tail[0].offset_from_end_ms, (48 + 22 + 3) * 20);
    }

    #[test]
    fn weak_voice_requires_a_quiet_background_and_recalibrates_after_switch() {
        let mut detector = Segmenter::default();
        let mut out = Vec::new();
        let mut emit = |s| out.push(s);
        detector.push(&vec![0.0001; RATE], &mut emit);
        detector.push(&vec![0.001; RATE / 2], &mut emit);
        detector.finish(&mut emit);
        detector.push(&vec![0.001; RATE * 2], &mut emit);
        detector.finish(&mut emit);
        assert_eq!(out.len(), 1);
        assert!(out[0].short);
    }

    #[test]
    fn quiet_reply_after_long_silence_flushes_at_pause() {
        let mut detector = Segmenter::default();
        let mut out = Vec::new();
        let mut emit = |s| out.push(s);
        detector.push(&vec![0.001; RATE * 30], &mut emit);
        detector.push(&vec![0.006; FRAME * 15], &mut emit);
        detector.push(&[0.; PAUSE], &mut emit);
        assert_eq!(out.len(), 1);
        assert!(out[0].short);
        assert_eq!(out[0].samples.len(), PRE_ROLL + FRAME * 15 + PAUSE);
        assert_eq!(out[0].whisper_input().len(), RATE);
    }

    #[test]
    fn stop_preserves_short_tail_and_only_pads_whisper() {
        let input = vec![0.1; 6585];
        for block in [77, 2400, RATE] {
            let out = collect(&input, block);
            assert_eq!(out.len(), 1);
            assert_eq!(out[0].samples, input);
            assert!(out[0].short);
            let padded = out[0].whisper_input();
            assert!(padded[..PRE_ROLL].iter().all(|&s| s == 0.0));
            assert_eq!(&padded[PRE_ROLL..PRE_ROLL + input.len()], input);
            assert!(padded[PRE_ROLL + input.len()..].iter().all(|&s| s == 0.0));
        }
    }

    #[test]
    fn keeps_internal_pauses_and_separates_replies_in_one_callback() {
        let input = [
            vec![0.2; RATE],
            vec![0.; FRAME * 9],
            vec![0.1; RATE],
            vec![0.; PAUSE],
            vec![0.3; FRAME * 12],
        ].concat();
        for block in [317, 2400, input.len()] {
            let out = collect(&input, block);
            assert_eq!(out.len(), 2);
            assert!(!out[0].short && out[1].short);
            assert_eq!([&out[0].samples[..], &out[1].samples[..]].concat(), input);
        }
    }

    #[test]
    fn hard_limit_uses_an_earlier_trough_without_losing_the_last_syllable() {
        let mut pcm = vec![0.05; MAX_SEGMENT + 10 * FRAME];
        let cut = MAX_SEGMENT - 85 * FRAME;
        pcm[cut - FRAME / 2..cut + FRAME / 2].fill(0.0002);
        for block in [77, 2400, pcm.len()] {
            let out = collect(&pcm, block);
            assert_eq!(out.len(), 2);
            assert_eq!(out[0].samples.len(), cut);
            assert!(out[1].forced_continuation && !out[1].short);
            assert!([out[0].samples.as_slice(), out[1].samples.as_slice()].concat() == pcm);
            assert_eq!(out[1].offset_from_end_ms, (pcm.len() - cut) as i64 / 16);
        }
    }

    #[test]
    fn confirmed_speech_can_finish_just_past_the_cap_but_real_pauses_still_win() {
        let mut d = Segmenter { neural_voice: true, ..Segmenter::default() };
        let mut out = vec![];
        let speech = vec![0.1; MAX_SEGMENT + 15 * FRAME];
        d.push(&speech, &mut |s| out.push(s));
        assert!(out.is_empty());
        d.push(&[0.; PAUSE], &mut |s| out.push(s));
        d.finish(&mut |s| out.push(s));
        assert_eq!(out.len(), 1);
        assert!(!out[0].short && !out[0].forced_continuation);
        assert!(out[0].samples.starts_with(&speech));

        let mut d = Segmenter { neural_voice: true, ..Segmenter::default() };
        let mut lengths = vec![];
        d.push(&vec![0.1; MAX_SEGMENT + SPEECH_GRACE], &mut |s| lengths.push(s.samples.len()));
        assert_eq!(lengths, vec![MAX_SEGMENT + SPEECH_GRACE]);
    }

    #[test]
    fn soft_limit_cannot_commit_a_turn_before_the_pending_pause_is_resolved() {
        let b = SOFT_LIMIT - 24 * FRAME;
        let a = b - 30 * FRAME;
        let mut d = Segmenter {
            samples: vec![0.05; SOFT_LIMIT - FRAME],
            resumed: Some((a, b)),
            voiced: a + 13 * FRAME,
            quiet: 10 * FRAME,
            ..Segmenter::default()
        };
        d.push(&[0.; FRAME], &mut |_| panic!("premature mixed output"));
        assert_eq!(d.resumed, Some((a, b)));
        assert_eq!(d.samples.len(), SOFT_LIMIT);
    }

    #[test]
    fn continuous_audio_prefers_a_breath_and_marks_only_a_forced_tail() {
        let first = vec![0.045; 9 * RATE];
        let input = [first.clone(), vec![0.; 45 * FRAME], vec![0.04; 2 * RATE]].concat();
        let natural = collect(&input, 2400);
        assert_eq!(natural.len(), 2);
        assert_eq!(natural[0].samples.len(), first.len() + 10 * FRAME);
        assert!(natural.iter().all(|s| !s.forced_continuation));
        assert!([&natural[0].samples[..], &natural[1].samples[..]].concat() == input);

        for block in [77, 2400, MAX_SEGMENT + 123] {
            let forced = collect(&vec![0.02; MAX_SEGMENT + 123], block);
            assert_eq!(forced.len(), 2);
            assert!(!forced[0].forced_continuation && forced[1].forced_continuation);
            assert_eq!(forced[1].samples.len(), 123);
        }
        let restarted = collect(&[vec![0.02; MAX_SEGMENT], vec![0.; RATE], vec![0.02; RATE]].concat(), 2400);
        assert_eq!(restarted.len(), 2);
        assert!(!restarted[1].forced_continuation);
    }

    #[test]
    fn timestamps_include_preroll_and_the_remaining_callback() {
        let input = [vec![0.; PRE_ROLL], vec![0.03; RATE], vec![0.; PAUSE], vec![0.05; RATE]].concat();
        let mut d = Segmenter::default();
        let mut out = vec![];
        d.push(&input, &mut |s| out.push(s));
        d.finish(&mut |s| out.push(s));
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].offset_from_end_ms, input.len() as i64 / 16);
        assert_eq!(out[1].offset_from_end_ms, 1000);
    }

    #[test]
    fn ignores_silence_and_clicks_but_caps_continuous_speech() {
        let mut noise = vec![0.001; 10 * RATE];
        noise[5000] = 0.9;
        assert!(collect(&noise, 2400).is_empty());
        let speech = vec![0.1; 2 * MAX_SEGMENT + RATE / 2];
        let out = collect(&speech, 2400);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].samples.len(), MAX_SEGMENT);
        assert_eq!(out.iter().map(|s| s.samples.len()).sum::<usize>(), speech.len());
    }
}

#[cfg(test)]
mod far_field_tests {
    use super::*;

    fn fan(n: usize) -> Vec<f32> {
        let mut seed = 83_u32;
        (0..n).map(|i| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let white = seed as i32 as f32 / i32::MAX as f32;
            let phase = i as f32 * std::f32::consts::TAU / RATE as f32;
            0.006 * (phase * 65.).sin() + 0.0009 * (phase * 130.).sin() + 0.00045 * white
        }).collect()
    }

    fn capture(d: &mut Segmenter, pcm: &[f32], block: usize) -> Vec<Segment> {
        let mut out = vec![];
        for chunk in pcm.chunks(block) {
            d.push(chunk, &mut |s| out.push(s));
        }
        d.finish(&mut |s| out.push(s));
        out
    }

    #[test]
    fn steady_or_new_fan_does_not_create_transcripts() {
        let mut d = Segmenter::default();
        d.set_far_field(true);
        for lead in [0, RATE, RATE + FRAME / 3] {
            let mut pcm = vec![0.; lead];
            pcm.extend(fan(2 * MAX_SEGMENT));
            let out = capture(&mut d, &pcm, 2400);
            assert!(out.is_empty(), "lead={lead} generated {} noise segments", out.len());
        }
    }

    #[test]
    fn far_field_preserves_a_weak_reply_and_keeps_replay_unmodified() {
        let mut pcm = fan(3 * RATE);
        let onset = RATE;
        let duration = RATE / 2;
        for i in 0..duration {
            let phase = i as f32 * std::f32::consts::TAU / RATE as f32;
            let syllable = 0.5 + 0.5 * (phase * 5.).sin();
            let speech = 0.0014 * syllable * ((phase * 315.).sin() + (phase * 945.).sin());
            pcm[onset + i] += speech;
            pcm[onset + i + 600] += 0.25 * speech;
            pcm[onset + i + 1450] += 0.15 * speech;
        }
        let mut d = Segmenter::default();
        d.set_far_field(true);
        for block in [77, 2400, pcm.len()] {
            let out = capture(&mut d, &pcm, block);
            assert_eq!(out.len(), 1);
            let s = &out[0];
            assert!(s.short);
            let start = pcm.windows(s.samples.len()).position(|p| p == s.samples).unwrap();
            assert!(start + PRE_ROLL <= onset && start + s.samples.len() >= onset + duration);
            let enhanced = s.recognition_audio();
            assert_eq!(enhanced.len(), s.samples.len());
            let at = onset - start;
            let contrast = |x: &[f32]| rms_energy(&x[at..at + duration]) / rms_energy(&x[..at]);
            assert!(contrast(enhanced) > 2. * contrast(&s.samples));
        }
        // A new input can start straight on the first syllable, without
        // a preceding noise-only calibration interval.
        let immediate = capture(&mut d, &pcm[onset..], 733);
        assert_eq!(immediate.len(), 1);
        assert!(immediate[0].samples.starts_with(&pcm[onset..onset + duration]));

        d.set_far_field(false);
        let plain = capture(&mut d, &vec![0.02; RATE / 2], 377);
        assert_eq!(plain.len(), 1);
        assert!(plain[0].enhanced.is_none());
    }
}
