//! Per-capture acoustic continuity. An uncertain boundary is not evidence of a
//! speaker change. Test it against a real preceding voice before unbinding it.
use super::{assign_speaker_for_chunk, clusters_map, cosine_similarity, extract_voiceprint_embedding,
    is_judge_utterance, segmenter::Segment, turns, voiceprint};
use std::time::{Duration, Instant};

type Assignment = (String, String, String, String, Option<(String, String, String)>);
const RATE: usize = 16000;
const UNCERTAIN: &str = "发言人待核";

struct Anchor {
    id: String,
    vector: Vec<f32>,
    end: Instant,
    last: Instant,
}

#[derive(Default)]
pub(super) struct Tracker {
    anchor: Option<Anchor>,
    // Never persist an adaptive profile. Only direct registration matches
    // from the current recording are eligible; a recovered turn cannot train.
    references: Vec<(Instant, Vec<f32>, Option<super::voice_pitch::Range>)>,
    pub voice_conflict: bool,
    waiting: Vec<Pending>,
    pub unresolved_id: Option<String>,
    pub backfill: Vec<String>,
}

// No PCM or transcript is retained for retroactive comparison. Vectors are
// scoped to one capture epoch. A confirmed change consumes the entire queue.
struct Pending {
    id: String,
    start: Instant,
    end: Instant,
    vector: Vec<f32>,
    windows: Vec<Vec<f32>>,
}

impl Pending {
    fn new(v: &[f32], speech: &[f32], start: Instant, end: Instant,
        encode: &mut impl FnMut(&[f32]) -> Option<Vec<f32>>) -> Option<Self> {
        if !clean(v) || speech.len() < 2 * RATE { return None; }
        let count = if speech.len() >= 4 * RATE { 3 } else { 2 };
        let mut windows = vec![];
        for i in 0..count {
            let region = &speech[i * speech.len() / count..(i + 1) * speech.len() / count];
            let width = region.len().min(RATE * 2);
            // Prefer actual speech to a breath or a trailing noise floor.
            let at = (0..=region.len()-width).step_by(RATE/5)
                .max_by(|a,b| super::rms_energy(&region[*a..*a+width])
                    .total_cmp(&super::rms_energy(&region[*b..*b+width])))?;
            let probe = encode(&region[at..at+width])?;
            if !clean(&probe) || cosine_similarity(v, &probe) < 0.38 { return None; }
            windows.push(probe);
        }
        Some(Self { id: format!("unbound-{}", uuid::Uuid::new_v4()), start, end, vector:v.to_vec(), windows })
    }

    fn aligns(&self, other: &[f32], threshold: f32) -> bool {
        if !clean(other) || cosine_similarity(&self.vector, other) < threshold { return false; }
        let mut strong = 0;
        for window in &self.windows {
            let score = cosine_similarity(window, other);
            if score < 0.32 { return false; }
            if score >= 0.49 { strong += 1; }
        }
        strong >= 2
    }

    fn competing(&self, session: &str, id: &str, score: f32) -> bool {
        let Ok(map) = clusters_map().lock() else { return true };
        map.get(session).is_some_and(|list| list.iter().any(|c|
            c.cluster_id != id && c.embedding.len() == self.vector.len()
                && cosine_similarity(&self.vector, &c.embedding) + 0.10 >= score))
    }
}

pub(super) struct Context<'a> {
    pub session: &'a str,
    pub opposing: &'a str,
    pub ours: &'a str,
    pub previous_role: &'a str,
    pub previous_text: &'a str,
}

fn clean(v: &[f32]) -> bool {
    v.len() >= 128 && (0.98..=1.02).contains(&cosine_similarity(v, v))
}

// Guard against a mixture whose mean happens to resemble the previous speaker.
// Recheck independent parts of an uncertain utterance, including both ends.
fn consistent(audio: &[f32], anchor: &[f32], encode: &mut impl FnMut(&[f32]) -> Option<Vec<f32>>) -> bool {
    let n = audio.len();
    if n < RATE * 2 { return true; }
    let width = (n / 2).min(RATE * 2);
    let count = if n > 4 * RATE { 3 } else { 2 };
    (0..count).all(|i| {
        let offset = (n - width) * i / (count - 1);
        let slice = &audio[offset..offset + width];
        encode(slice).is_some_and(|v| clean(&v) && cosine_similarity(anchor, &v) >= 0.37)
    })
}

// The normal identity trim is relative to the loudest speech. Check whether
// it excluded a separate, substantially quieter voice after a pause.
fn different_tail(tail: &[f32], v: &[f32],
    encode: &mut impl FnMut(&[f32]) -> Option<Vec<f32>>) -> bool {
    const FRAME: usize = 320;
    if tail.len() < RATE * 4 / 5 { return false; }
    let levels: Vec<_> = tail.chunks_exact(FRAME).map(super::rms_energy).collect();
    let mut sorted = levels.clone();
    let gate = (sorted.select_nth_unstable_by(levels.len()/8, f32::total_cmp).1.to_owned() * 1.65).max(0.0006);
    let active: Vec<_> = levels.iter().enumerate().filter_map(|(i,x)| (*x > gate).then_some(i)).collect();
    if active.len() < 10 { return false; }
    let first = active[0];
    let last = active[active.len()-1];
    if first < 6 || last - first < 20 { return false; }
    let slice = &tail[(first-3)*FRAME..((last+4)*FRAME).min(tail.len())];
    !encode(slice).is_some_and(|probe| clean(&probe) && cosine_similarity(v,&probe) >= 0.36)
}

impl Anchor {
    fn compare(&self, session: &str, text: &str, v: &[f32], short: bool, speech: &[f32],
        uncertain: bool, encode: &mut impl FnMut(&[f32]) -> Option<Vec<f32>>) -> Option<(Assignment, bool)> {
        let score = cosine_similarity(v, &self.vector);
        // A very short reply can sound similar to several known speakers.
        // A pause alone never supplies evidence, even in a single-speaker session.
        let minimum = if short { 0.85 } else if uncertain { 0.64 } else { 0.58 };
        let margin = if short { 0.20 } else { 0.10 };
        if !clean(v) || score < minimum || speech.len() < RATE * 6 / 10 { return None; }
        if uncertain && !consistent(speech, &self.vector, encode) { return None; }
        // Do not use a stale registration after it has been removed or replaced.
        // A short utterance is never used to train an existing identity.
        let _guard = voiceprint::WRITE.lock().ok()?;
        let profile = voiceprint::load().ok()?.0;
        let registered = profile.as_ref().map(|vp| cosine_similarity(v, &vp.embedding));
        if self.id == "ours-vp" {
            let vp = profile.as_ref()?;
            let verified = if vp.embedding.len() == 32 {
                !short && cosine_similarity(&extract_voiceprint_embedding(speech, RATE as u32), &vp.embedding) >= 0.87
            } else {
                cosine_similarity(&self.vector, &vp.embedding) >= 0.58
            };
            if !verified || is_judge_utterance(text) {
                return None;
            }
        } else if registered.is_some_and(|s| s >= 0.58 || s + margin >= score) {
            return None;
        }
        let map = clusters_map().lock().ok()?;
        let list = map.get(session)?;
        let active = list.iter().find(|c| c.cluster_id == self.id)?;
        if active.role != "judge" && is_judge_utterance(text) { return None; }
        if list.iter().any(|c| c.cluster_id != self.id && c.embedding.len() == v.len()
            && cosine_similarity(&c.embedding, v) + margin >= score) { return None; }
        let reason = if active.manually_labeled { "人工更正".into() }
            else { format!("CAM++ 声纹续接 · 相似度 {:.2}", score) };
        let label = if self.id == "ours-vp" && !active.manually_labeled {
            profile?.label
        } else { active.label.clone() };
        Some(((self.id.clone(), label, active.role.clone(), reason, None), registered.is_some_and(|s| s >= 0.58)))
    }
}

// A brief change in room acoustics can split one anonymous voice in two.
// Require competition from other active voices, plus independent evidence
// in both halves. Never use this relaxed path to assign a role, attach
// a manual name, or update any stored voice centroid.
fn anonymous_match(session: &str, audio: &[f32], v: &[f32],
    encode: &mut impl FnMut(&[f32]) -> Option<Vec<f32>>) -> Option<Assignment> {
    if !clean(v) || audio.len() < RATE * 2 { return None; }
    let snapshots = {
        let map = clusters_map().lock().ok()?;
        let current = map.get(session)?;
        if current.iter().any(|c| c.cluster_id == "ours-vp") { return None; }
        current.iter().filter(|c| c.embedding.len()==v.len() && c.heard.elapsed()<Duration::from_secs(90))
            .cloned().collect::<Vec<_>>()
    };
    if snapshots.len()<3 { return None; }
    let mut ranked:Vec<_> = snapshots.iter().map(|c| (cosine_similarity(v,&c.embedding),c)).collect();
    ranked.sort_by(|a,b| b.0.total_cmp(&a.0));
    let (best, target) = ranked[0];
    if !(0.45..0.50).contains(&best) || best-ranked[1].0<0.20 || target.manually_labeled
        || target.role!="other" || !target.label.starts_with("说话人 ") { return None; }
    let mut strong = false;
    let (first, second)=audio.split_at(audio.len()/2);
    for part in [first,second] {
        let voice=encode(part)?;
        let score=cosine_similarity(&target.embedding,&voice);
        if !clean(&voice) || score<0.30 || ranked[1..].iter().any(|(_,c)| cosine_similarity(&voice,&c.embedding)+0.12>score) {
            return None;
        }
        strong |= score>=0.45;
    }
    if !strong { return None; }
    let _guard=voiceprint::WRITE.lock().ok()?;
    if voiceprint::load().ok()?.0.is_some() { return None; }
    let map=clusters_map().lock().ok()?;
    let current=map.get(session)?.iter().find(|c|c.cluster_id==target.cluster_id)?;
    if current.manually_labeled || current.role!="other" || current.embedding!=target.embedding { return None; }
    Some((current.cluster_id.clone(),current.label.clone(),current.role.clone(),"本场匿名声纹分段复核".into(),None))
}

impl Tracker {
    fn remember_match(&mut self, end: Instant, vector: &[f32], pitch: Option<super::voice_pitch::Range>) {
        self.references.retain(|(time,_,_)| end.saturating_duration_since(*time) < Duration::from_secs(90));
        if self.references.len() >= 6 { self.references.remove(0); }
        self.references.push((end, vector.to_vec(), pitch));
    }

    fn recover_enrolled(&self, session: &str, speech: &[f32], v: &[f32], now: Instant,
        encode: &mut impl FnMut(&[f32]) -> Option<Vec<f32>>) -> Option<Assignment> {
        if self.references.len() < 2 || speech.len() < RATE * 2 || !clean(v) { return None; }
        let profile = {
            let _guard = voiceprint::WRITE.lock().ok()?;
            voiceprint::load().ok()?.0?
        };
        let baseline = cosine_similarity(v, &profile.embedding);
        if !(0.43..0.58).contains(&baseline) { return None; }
        let mut votes: Vec<_> = self.references.iter()
            .filter(|(t,x,_)| now.saturating_duration_since(*t)<Duration::from_secs(90)
                && cosine_similarity(x, &profile.embedding)>=0.58)
            .map(|(_,x,_)| (cosine_similarity(v,x), x)).collect();
        votes.sort_by(|a,b| b.0.total_cmp(&a.0));
        if votes.len() < 2 || votes[0].0 < 0.72 || votes[1].0 < 0.46 { return None; }
        let probe = Pending::new(v, speech, now, now, encode)?;
        if !probe.aligns(votes[0].1,0.72) || probe.competing(session,"ours-vp",votes[0].0) {
            return None;
        }
        let _guard = voiceprint::WRITE.lock().ok()?;
        let current = voiceprint::load().ok()?.0?;
        if profile.created_at != current.created_at || profile.embedding != current.embedding { return None; }
        let mut result = super::label_enrolled_speaker(session,current,None,baseline,true);
        if result.3 != "人工更正" { result.3 = "本场多段声纹复核".into(); }
        Some(result)
    }

    fn backfill_from(&mut self, session: &str, id: &str, reference: &[f32], start: Instant) {
        if self.waiting.is_empty() { return; }
        let pending = std::mem::take(&mut self.waiting);
        let Ok(_guard) = voiceprint::WRITE.lock() else { return };
        let Ok((profile,_)) = voiceprint::load() else { return };
        if id == "ours-vp" && profile.is_none() { return; }
        let mut next = start;
        let mut neighbor = reference;
        for item in pending.iter().rev() {
            let score = cosine_similarity(&item.vector, reference);
            if next > item.end + Duration::from_secs(3) || next < item.start
                || start.saturating_duration_since(item.start) > Duration::from_secs(36)
                || !item.aligns(reference, 0.65) || cosine_similarity(&item.vector, neighbor) < 0.55
                || item.competing(session, id, score) { break; }
            if let Some(vp) = &profile {
                let enrolled = cosine_similarity(&item.vector, &vp.embedding);
                // Do not transfer a registration or reassign a competing voice.
                if (id == "ours-vp" && (cosine_similarity(reference, &vp.embedding) < 0.58 || enrolled < 0.45))
                    || (id != "ours-vp" && enrolled >= 0.58) { break; }
            }
            self.backfill.push(item.id.clone());
            next = item.start;
            neighbor = &item.vector;
        }
        self.backfill.reverse();
    }

    // Capture time, never decoder completion time, bounds the acoustic history.
    pub fn identify(&mut self, ctx: Context<'_>, segment: &Segment, start: Instant,
        text: &str, pending_text: bool, mut encode: impl FnMut(&[f32]) -> Option<Vec<f32>>)
        -> Option<(Assignment, bool)> {
        self.voice_conflict = false;
        self.unresolved_id = None;
        self.backfill.clear();
        let anchor = self.anchor.take();
        let uncertain = segment.review == Some(UNCERTAIN);
        if text.is_empty() || (segment.review.is_some() && !uncertain) {
            self.waiting.clear();
            return None;
        }
        let audio = segment.recognition_audio();
        let range = turns::voice_range(audio);
        let speech = &audio[range.clone()];
        let embedding = encode(audio);
        let end = start + Duration::from_secs_f64(audio.len() as f64 / RATE as f64);
        if uncertain && speech.len() >= RATE * 3
            && embedding.as_ref().is_some_and(|v| different_tail(&audio[range.end..], v, &mut encode)) {
            self.waiting.clear();
            return None;
        }
        let mut pitch = None;
        if !segment.short && speech.len() >= RATE*2 {
            if let Some(v) = embedding.as_ref().filter(|v| clean(v)) {
                pitch = super::voice_pitch::measure(speech);
                if let Some(current) = pitch.filter(|_| self.references.len() >= 2) {
                    let mut support = 0;
                    let mut conflict = 0;
                    for (at, sample, band) in &self.references {
                        if start.saturating_duration_since(*at) > Duration::from_secs(90) { continue; }
                        let Some(band) = band else { continue };
                        let sim = cosine_similarity(v,sample);
                        if sim < 0.58 { continue; }
                        if current.conflicts(*band) { conflict += 1; }
                        else { support += 1; }
                    }
                    if conflict >= 2 && support == 0 && !segment.forced_continuation {
                        let registered = voiceprint::WRITE.lock().ok().and_then(|_guard| voiceprint::load().ok()?.0);
                        if let Some(vp) = registered {
                            let score = cosine_similarity(&vp.embedding,v);
                            if (0.43..0.85).contains(&score) {
                                self.voice_conflict = true;
                                self.waiting.clear();
                                return None;
                            }
                        }
                    }
                }
            }
        }
        if let (Some(mut last), Some(v)) = (anchor, embedding.as_ref()) {
            if start <= last.last + Duration::from_secs(3) && start <= last.end + Duration::from_secs(25)
                && end >= last.last && (uncertain || segment.short || last.id == "ours-vp")
            {
                if let Some((assignment, enrolled)) = last.compare(ctx.session, text, v, segment.short,
                    speech, uncertain, &mut encode) {
                    last.last = end;
                    if !segment.short && enrolled && last.id == "ours-vp" {
                        if speech.len() >= 2*RATE { self.remember_match(end, v, pitch); }
                        last.vector = v.clone();
                        last.end = end;
                    }
                    self.anchor = Some(last);
                    return Some((assignment, true));
                }
            }
        }
        if segment.short {
            self.waiting.clear();
            return None;
        }
        if !is_judge_utterance(text) && !text.starts_with("我代表") && !text.starts_with("我是") {
            if let Some(v) = embedding.as_ref() {
                if let Some(assigned) = self.recover_enrolled(ctx.session, speech, v, start, &mut encode) {
                    self.waiting.clear();
                    return Some((assigned, false));
                }
            }
        }
        // A weak, ambiguous return from the registered speaker must not
        // create a new identity or train a different speaker's centroid.
        let borderline = !uncertain && !is_judge_utterance(text) && turns::level(audio) < 0.004
            && embedding.as_ref().is_some_and(|v| {
                self.references.iter().filter(|(time,x,_)| {
                    start.saturating_duration_since(*time) < Duration::from_secs(90)
                        && cosine_similarity(v,x) >= 0.55
                }).take(2).count() == 2
            });
        let mut direct = None;
        if uncertain || borderline {
            let probe = embedding.as_ref().and_then(|v| Pending::new(v, speech, start, end, &mut encode));
            let Some(probe) = probe else { self.waiting.clear(); return None; };
            if is_judge_utterance(text) { self.waiting.clear(); return None; }
            let mut no_profile = false;
            // A local boundary estimate must never veto a positive enrollment
            // check simply because this was the first utterance on the mic.
            if let Ok(_guard) = voiceprint::WRITE.lock() {
                if let Ok((profile,_)) = voiceprint::load() {
                    no_profile = profile.is_none();
                    if let Some(vp) = profile {
                        let score = cosine_similarity(&probe.vector, &vp.embedding);
                        if probe.aligns(&vp.embedding, 0.60) && !probe.competing(ctx.session, "ours-vp", score) {
                            let level = turns::level(&segment.samples);
                            direct = Some(super::label_enrolled_speaker(ctx.session, vp,
                                (level > 0.).then(|| 20. * level.log10()), score, true));
                        }
                    }
                }
            }
            // Two independently consistent long clips can establish an anonymous
            // voice without using their words to infer a courtroom role.
            let pair = no_profile && self.waiting.last().is_some_and(|prior| {
                start <= prior.end + Duration::from_secs(3) && start >= prior.start
                    && prior.aligns(&probe.vector, 0.70) && probe.aligns(&prior.vector, 0.70)
            });
            if direct.is_none() && !pair {
                self.unresolved_id = Some(probe.id.clone());
                self.waiting.retain(|item| start.saturating_duration_since(item.start) <= Duration::from_secs(36));
                if self.waiting.len() == 4 { self.waiting.remove(0); }
                self.waiting.push(probe);
                return None;
            }
        }
        let (s, r, p) = if pending_text || uncertain { ("", "", "") }
            else { (text, ctx.previous_role, ctx.previous_text) };
        let v = embedding.unwrap_or_else(|| extract_voiceprint_embedding(audio, RATE as u32));
        if direct.is_none() && !uncertain && self.waiting.is_empty() && !is_judge_utterance(text)
            && !text.starts_with('我') && !text.starts_with("本人") && !text.starts_with('受') {
            if let Some(anonymous) = anonymous_match(ctx.session, audio, &v, &mut encode) {
                return Some((anonymous,false));
            }
        }
        let assigned = direct.unwrap_or_else(|| assign_speaker_for_chunk(ctx.session, v.clone(),
            (&segment.samples, RATE as u32), s, r, p, ctx.opposing, ctx.ours));
        if clean(&v) && speech.len() >= RATE && !assigned.0.starts_with("unbound-") {
            if assigned.0 == "ours-vp" && speech.len() >= 2*RATE {
                self.remember_match(end, &v, pitch);
            }
            self.backfill_from(ctx.session, &assigned.0, &v, start);
            self.anchor = Some(Anchor { id: assigned.0.clone(), vector: v, end, last: end });
        } else {
            self.waiting.clear();
        }
        Some((assigned, !self.backfill.is_empty()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vector(score: f32) -> Vec<f32> {
        let mut v = vec![0.; 192];
        v[0] = score;
        v[1] = (1. - score * score).sqrt();
        v
    }

    fn trial(tracker: &mut Tracker, session: &str, start: Instant, ms: usize, short: bool,
        review: Option<&'static str>, score: f32) -> Option<(String, bool)> {
        let seg = Segment {
            samples: vec![0.08; ms * 16], enhanced: None, short, detected_speech: true,
            forced_continuation: false, draft: String::new(), review, offset_from_end_ms: 0,
        };
        tracker.identify(Context { session, opposing: "", ours: "", previous_role: "", previous_text: "" },
            &seg, start, "测试", true, |_| Some(vector(score))).map(|(a, b)| (a.0, b))
    }

    #[test]
    fn two_uncertain_boundaries_and_a_short_reply_do_not_retrain_the_anchor() {
        let mut tracker = Tracker::default();
        let session = uuid::Uuid::new_v4().to_string();
        let mut now = Instant::now();
        let (id, _) = trial(&mut tracker, &session, now, 6800, false, None, 1.).unwrap();
        for (ms, short, review) in [(9000, false, Some(UNCERTAIN)), (11000, false, Some(UNCERTAIN)),
                                     (830, true, None)] {
            now = tracker.anchor.as_ref().unwrap().last + Duration::from_millis(200);
            assert_eq!(trial(&mut tracker,&session,now,ms,short,review,0.90), Some((id.clone(),true)));
            assert_eq!(tracker.anchor.as_ref().unwrap().vector, vector(1.));
        }
        let map = clusters_map().lock().unwrap();
        assert_eq!(map[&session].len(), 1);
        assert_eq!(map[&session][0].sample_count, 1);
    }

    #[test]
    fn overlap_another_voice_noise_and_pauses_break_continuity() {
        for (ms, short, review, gap, score) in [
            (340, true, None, 0, 0.95), (790, true, None, 0, 0.78),
            (4500, false, Some("多人同时发言"), 0, 1.),
            (4500, false, Some("持续噪声，请核对原话"), 0, 1.),
            (4500, false, Some(UNCERTAIN), 0, 0.21),
            (4500, false, Some(UNCERTAIN), 4, 1.),
        ] {
            let mut tracker = Tracker::default();
            let session = uuid::Uuid::new_v4().to_string();
            let now = Instant::now();
            assert!(trial(&mut tracker, &session, now, 2000, false, None, 1.).is_some());
            let next = now + Duration::from_secs(2 + gap);
            assert!(trial(&mut tracker,&session,next,ms,short,review,score).is_none());
            assert!(tracker.anchor.is_none());
        }
    }

    #[test]
    fn pending_opening_rechecks_each_adjacent_voice_without_training() {
        let mut tracker = Tracker::default();
        let session = uuid::Uuid::new_v4().to_string();
        let now = Instant::now();
        let mut ids = vec![];
        for i in 0..2 {
            let seg = Segment { samples: vec![0.06; RATE*9], enhanced: None, short: false,
                detected_speech: true, forced_continuation: false, draft: String::new(),
                review: Some(UNCERTAIN), offset_from_end_ms: 0 };
            let mut sample = vector(0.90);
            if i == 1 { sample[1] *= -1.; }
            let result = tracker.identify(Context { session: &session, opposing: "", ours: "",
                previous_role: "", previous_text: "" }, &seg, now + Duration::from_secs(i*10),
                "模拟陈述", i == 0, |_| Some(sample.clone()));
            assert!(result.is_none());
            ids.push(tracker.unresolved_id.take().unwrap());
        }
        assert!(trial(&mut tracker,&session,now+Duration::from_secs(20),8000,false,None,1.).unwrap().1);
        assert_eq!(ids,tracker.backfill);
        assert!(tracker.waiting.is_empty());
        assert!(trial(&mut tracker,&session,now+Duration::from_secs(29),3000,false,None,1.).is_some());
        assert!(tracker.backfill.is_empty());
    }

    #[test]
    fn do_not_rewrite_after_a_gap_new_speaker_or_overlap() {
        for (gap, other, overlap) in [(8,false,false), (0,true,false), (0,false,true)] {
            let session = uuid::Uuid::new_v4().to_string();
            let mut tracker = Tracker::default();
            let start = Instant::now();
            assert!(trial(&mut tracker,&session,start,8500,false,Some(UNCERTAIN),1.).is_none());
            assert!(tracker.unresolved_id.is_some());
            let next = start + Duration::from_secs(9 + gap);
            if overlap {
                assert!(trial(&mut tracker,&session,next,1200,false,Some("多人同时发言"),1.).is_none());
            }
            trial(&mut tracker,&session,next+Duration::from_secs(1),5200,false,None,if other {0.1} else {1.});
            assert!(tracker.backfill.is_empty() && tracker.waiting.is_empty());
        }
    }

    #[test]
    fn conflicting_middle_window_and_ambiguous_competitor_block_attribution() {
        let mut i = 0;
        assert!(!consistent(&vec![0.08; RATE * 6], &vector(1.), &mut |_| {
            i += 1;
            Some(vector(if i == 2 {0.1} else {1.}))
        }));
        let mut tracker = Tracker::default();
        let session = uuid::Uuid::new_v4().to_string();
        let now = Instant::now();
        trial(&mut tracker, &session, now, 2000, false, None, 1.).unwrap();
        {
            let mut map = clusters_map().lock().unwrap();
            let list = map.get_mut(&session).unwrap();
            let mut competitor = list[0].clone();
            competitor.cluster_id = "competing".into();
            competitor.embedding = vector(0.91);
            list.push(competitor);
        }
        assert!(trial(&mut tracker, &session, now+Duration::from_secs(2), 820, true, None, 0.93).is_none());
    }
}
