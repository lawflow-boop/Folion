//! Live diarization, shared by on-device recognition and timestamped cloud text.
//! All positions are samples of the same mono 16 kHz stream sent to the bridge.
use super::*;
use std::collections::VecDeque;

const HZ: usize = 16000;
const FRAME: usize = 320;
const KEEP: usize = HZ * 60;

#[derive(Default)]
pub(super) struct Window {
    samples: VecDeque<i16>,
    total: u64,
}

impl Window {
    pub fn append(&mut self, pcm: &[u8]) {
        let n = pcm.len() / 2;
        self.total += n as u64;
        let expired = self.samples.len().saturating_add(n).saturating_sub(KEEP);
        self.samples.drain(..expired.min(self.samples.len()));
        self.samples.extend(pcm.chunks_exact(2).skip(n.saturating_sub(KEEP))
            .map(|b| i16::from_le_bytes([b[0], b[1]])));
    }

    pub fn sentence(&self, start_ms: u64, end_ms: u64) -> Option<Vec<f32>> {
        let start = start_ms.checked_mul(16)?;
        let end = end_ms.checked_mul(16)?;
        let base = self.total - self.samples.len() as u64;
        if start < base || end <= start || end > self.total { return None; }
        Some(self.samples.range((start-base) as usize..(end-base) as usize)
            .map(|v| *v as f32 / 32768.0).collect())
    }
}

// Level only assists speaker matching. It is not a distance in metres.
// Use the upper decile of 20 ms frames so a pause cannot dilute a quiet answer.
pub(super) fn level(samples: &[f32]) -> f32 {
    let mut levels: Vec<_> = samples.chunks(FRAME).map(rms_energy).filter(|v| *v > 0.0).collect();
    if levels.is_empty() { return 0.0; }
    let i = (levels.len() * 9 / 10).min(levels.len() - 1);
    *levels.select_nth_unstable_by(i, f32::total_cmp).1
}

pub(super) fn signal(samples: &[f32]) -> bool {
    samples.iter().any(|v| v.is_finite() && *v != 0.)
}

// Never discard a non-silent segment because its average volume is low.
// Use bounded, peak-safe gain on the recognizer copy only.
pub(super) fn prepare(samples: &[f32], pad: usize) -> Option<std::borrow::Cow<'_, [f32]>> {
    if !signal(samples) { return None; }
    let peak = samples.iter().fold(0.0_f32, |p,x| p.max(x.abs()));
    let gain = (0.025 / level(samples)).min(0.92 / peak).clamp(1., 32.);
    if gain <= 1. && samples.len() >= pad { return Some(std::borrow::Cow::Borrowed(samples)); }
    let mut input: Vec<_> = samples.iter().map(|s| s * gain).collect();
    if input.len() < pad { input.resize(pad, 0.); }
    Some(std::borrow::Cow::Owned(input))
}

// Use the voiced span for identity only. Recognition still receives all samples.
pub(super) fn voice_span(samples: &[f32]) -> &[f32] {
    &samples[voice_range(samples)]
}

pub(super) fn voice_range(samples: &[f32]) -> std::ops::Range<usize> {
    let threshold = level(samples) * 0.12;
    let frames = samples.chunks(FRAME);
    let Some(first) = frames.clone().position(|x| rms_energy(x) > threshold) else { return 0..samples.len() };
    let last = frames.clone().rposition(|x| rms_energy(x) > threshold).unwrap_or(first);
    first.saturating_sub(3)*FRAME..((last+4)*FRAME).min(samples.len())
}

#[test]
fn quiet_reply_among_pauses_survives_and_original_level_is_preserved() {
    let mut samples = vec![0.0; 5 * HZ];
    samples[HZ..HZ+5000].fill(0.001);
    assert!(rms_energy(&samples) < 0.004);
    let boosted = prepare(&samples, HZ).unwrap();
    assert_eq!(boosted.len(),samples.len());
    assert!(boosted[HZ] > 0.02 && samples[HZ] == 0.001);
    assert!(voice_span(&samples).len() < HZ);
    assert!(pause_after_voice(&samples, HZ as u32));
    assert!(prepare(&[0.0;100], HZ).is_none());
    samples[HZ+10] = 0.7;
    assert!(prepare(&samples, HZ).unwrap()[HZ+10] <= 0.921);
}

// Measure actual 20 ms frames, including short answers between UI meter ticks.
pub(super) fn pause_after_voice(samples: &[f32], rate: u32) -> bool {
    let frame = (rate as usize / 50).max(1);
    if samples.len() < 24 * frame { return false; }
    let levels: Vec<_> = samples.rchunks_exact(frame).map(rms_energy).collect();
    let peak = levels.iter().copied().fold(0.0_f32, f32::max);
    peak > 0.0 && levels[..18].iter().all(|v| *v <= peak * 0.15)
        && levels[18..].iter().filter(|v| **v >= peak * 0.22).take(4).count() >= 4
}

#[test]
fn short_answers_and_room_silence_have_different_endpoints() {
    let mut samples = vec![0.; HZ];
    assert!(!pause_after_voice(&samples, 16000));
    samples.extend(vec![0.05; HZ/4]);
    assert!(!pause_after_voice(&samples, 16000));
    samples.extend(vec![0.; HZ/2]);
    assert!(pause_after_voice(&samples, 16000));
}

// Inspect adjacent windows on the recognition worker, never the microphone callback.
// Prefer the quietest nearby boundary. Keep every sample exactly once.
pub(super) fn cuts(samples: &[f32], mut embed: impl FnMut(&[f32]) -> Option<Vec<f32>>) -> Vec<usize> {
    const WIDTH: usize = HZ;
    const STEP: usize = HZ / 4;
    if samples.len() < WIDTH * 2 { return vec![]; }
    let energy: Vec<_> = samples.chunks(FRAME).map(rms_energy).collect();
    let mut candidates = Vec::new();
    let mut features = std::collections::HashMap::new();
    let mut feature = |at: usize| {
        features.entry(at).or_insert_with(|| {
            let window = &samples[at..at + WIDTH];
            if !signal(window) { None } else { embed(window) }
        }).clone()
    };
    for at in (WIDTH..=samples.len()-WIDTH).step_by(STEP) {
        let (Some(left), Some(right)) = (feature(at-WIDTH), feature(at)) else { continue };
        let similarity = cosine_similarity(&left, &right);
        if similarity >= 0.36 { continue; }
        let center = at / FRAME;
        let gap = (center-10..=center+10)
            .min_by(|&i, &j| energy[i].total_cmp(&energy[j])
                .then(i.abs_diff(center).cmp(&j.abs_diff(center)))).unwrap_or(center);
        let point = if energy[gap] < energy[center-10..=center+10].iter().copied().fold(0.0_f32, f32::max) * 0.2 { gap * FRAME } else { at };
        candidates.push((similarity, point));
    }
    candidates.sort_by(|a,b| a.0.total_cmp(&b.0));
    let mut result = Vec::new();
    for (_, at) in candidates {
        if result.iter().all(|&other| at.abs_diff(other) >= WIDTH) { result.push(at); }
    }
    result.sort_unstable();
    result
}

pub(super) fn boundaries(app: &AppHandle, samples: &[f32]) -> Vec<usize> {
    let mut unavailable = false;
    cuts(samples, |slice| {
        if unavailable { return None; }
        let vector = extract_neural_speaker_embedding(app, slice, HZ as u32);
        unavailable = vector.is_none();
        vector
    })
}

// Do not guess which words belong to a different speaker. Only split if
// provider timestamps cover an exact reconstruction of the final sentence.
fn aligned(event: &serde_json::Value, text: &str, cuts: &[usize]) -> Option<Vec<String>> {
    if cuts.is_empty() { return Some(vec![text.into()]); }
    let first = event["startMs"].as_u64()?;
    let last = event["endMs"].as_u64()?;
    let mut previous = first;
    let mut parts = vec![String::new(); cuts.len()+1];
    for word in event["words"].as_array()? {
        let at = word[1].as_u64()?;
        if at < previous || at > last { return None; }
        previous = at;
        let index = cuts.partition_point(|&pos| pos as u64 <= (at-first)*16);
        parts[index].push_str(word[0].as_str()?);
    }
    if parts.concat().trim() != text || parts.iter().any(|s| !s.chars().any(char::is_alphanumeric)) {
        return None;
    }
    Some(parts)
}

pub(super) struct Turn {
    pub text: String,
    pub samples: Vec<f32>,
    pub mixed: bool,
}

pub(super) fn cloud_turns(app: &AppHandle, window: &Mutex<Window>, event: &serde_json::Value, text: &str) -> Vec<Turn> {
    let samples = (|| window.lock().ok()?.sentence(event["startMs"].as_u64()?, event["endMs"].as_u64()?))()
        .unwrap_or_default();
    let mut cuts = boundaries(app, &samples);
    let Some(parts) = aligned(event, text, &cuts) else {
        return vec![Turn { text: text.into(), samples: vec![], mixed: true }];
    };
    cuts.push(samples.len());
    let mut start = 0;
    parts.into_iter().zip(cuts).map(|(text,end)| {
        let audio = samples[start..end].to_vec();
        start = end;
        Turn { text, samples: audio, mixed: false }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn window_drops_expired_audio_and_never_uses_a_later_speaker() {
        let mut window = Window::default();
        window.append(&vec![0; KEEP*2]);
        window.append(&samples_f32_to_pcm16_le(&vec![0.5; HZ]));
        assert!(window.sentence(0,100).is_none());
        assert!(window.sentence(60_000,61_001).is_none());
        assert_eq!(window.sentence(59_000,60_000).unwrap(), vec![0.; HZ]);
        assert!(window.sentence(60_000,61_000).unwrap().iter().all(|x| *x>0.49));
    }
    #[test]
    fn contiguous_question_and_answer_split_without_silence() {
        let mut x = vec![0.1; HZ*3];
        x.extend(vec![-0.1; HZ*3]);
        let points = cuts(&x, |v| Some(vec![v.iter().sum::<f32>().signum()]));
        assert_eq!(points.len(), 1);
        assert!(points[0].abs_diff(HZ*3) <= HZ/2);
        assert!(cuts(&x, |_| Some(vec![1.])).is_empty());
        let event = serde_json::json!({"startMs":100,"endMs":6100,"words":[["请说明。",100],["收到。",3100]]});
        assert_eq!(aligned(&event,"请说明。收到。",&[HZ*3]).unwrap(),["请说明。","收到。"]);
        assert!(aligned(&event,"内容不一致",&[HZ*3]).is_none());
    }
}
