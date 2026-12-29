//! Local diarization IDs only describe changes within a single PCM buffer.
use super::{cosine_similarity, rms_energy};

const MS: usize = 16; // 16 kHz mono
const SECOND: usize = 1000 * MS;
const UNKNOWN: &str = "发言人待核";
const OVERLAP: &str = "多人同时发言";

#[derive(Debug)]
pub(super) struct Part {
    pub start: usize,
    pub end: usize,
    pub short: bool,
    pub review: Option<&'static str>,
}

// Estimate the span independently of leading/trailing capture silence. A
// short model span also vetoes using a padded reply for speaker recognition.
fn span(samples: &[f32]) -> (usize, usize) {
    let mut frames = samples
        .chunks(10 * MS)
        .enumerate()
        .filter(|(_, frame)| rms_energy(frame) >= 0.0006);
    match (frames.next(), frames.next_back()) {
        (Some((i, _)), Some((j, frame))) => (i * 10 * MS, j * 10 * MS + frame.len()),
        _ => (0, 0),
    }
}

fn short(samples: &[f32]) -> bool {
    let (start, end) = span(samples);
    end - start < SECOND
}

// Count speech-bearing frames, not the duration of an unvoiced tail.
// A constant level or DC offset is not a usable voiceprint reference.
fn voiced_frames(samples: &[f32]) -> Vec<usize> {
    const FRAME: usize = 20 * MS;
    let gate = (rms_energy(samples) * 0.18).max(0.0006);
    samples.chunks_exact(FRAME).enumerate().filter_map(|(index, frame)| {
        let mean = frame.iter().sum::<f32>() / FRAME as f32;
        let power = frame.iter().map(|x| (x - mean).powi(2)).sum::<f32>();
        (power >= gate * gate * FRAME as f32).then_some(index * FRAME)
    }).collect()
}

// Resolve an otherwise uncertain single turn only with independent speech
// from both ends and the interior. Never bridge an overlap or a short
// interruption, even if the original speaker resumes afterwards.
fn consistent_voice(
    samples: &[f32],
    turns: &[(usize, usize, i32)],
    get: &mut dyn FnMut(&[f32]) -> Option<Vec<f32>>,
) -> bool {
    const FRAME: usize = 20 * MS;
    let mut regions: Vec<(usize, usize, i32)> = Vec::new();
    for &(a, b, id) in turns {
        let b = b.min(samples.len());
        if let Some((_, end, prior)) = regions.last_mut() {
            if a < *end { return false; }
            if *prior == id {
                *end = b;
                continue;
            }
        }
        if regions.len() == 2 { return false; }
        regions.push((a, b, id));
    }
    let mut vectors: Vec<Vec<f32>> = Vec::new();
    for &(a, b, _) in &regions {
        if b - a < SECOND { return false; }
        let active = voiced_frames(&samples[a..b]);
        // For two proposed speakers, require at least one independent
        // reference from each and an additional window on a longer side.
        let count = if regions.len() == 1 { 3 }
            else if b - a >= 1800 * MS && active.len() >= 80 { 2 }
            else { 1 };
        if active.len() < 30 * count { return false; }
        for i in 0..count {
            let frames = &active[i * active.len() / count..(i + 1) * active.len() / count];
            let start = a + frames[0];
            let end = a + frames[frames.len() - 1] + FRAME;
            if end - start < 800 * MS { return false; }
            let Some(vector) = get(&samples[start..end]) else { return false };
            if vectors.iter().any(|other| other.len() != vector.len()
                || cosine_similarity(other, &vector) < 0.58) {
                return false;
            }
            vectors.push(vector);
        }
    }
    vectors.len() >= 3
}

pub(super) fn split_checked(
    samples: &[f32],
    turns: &[(usize, usize, i32)],
    mut embedding: impl FnMut(&[f32]) -> Option<Vec<f32>>,
) -> Vec<Part> {
    let parts = initial_split(samples, turns, &mut embedding);
    if parts.len() != 1 || parts[0].review.is_none() || parts[0].short || turns.is_empty()
        || turns.len() > 12 || turns.iter().any(|&(a, b, id)| a >= b || b > samples.len() || id < 0)
    {
        return parts;
    }
    recover_pause(samples, turns, &mut embedding).unwrap_or(parts)
}

// Some clips contain a clearly audible second turn but only one reliable
// diarizer interval. Search just one interior gap when the ordinary split
// was inconclusive. Four additional probes at most. Keep genuine
// overlap warnings on the affected side.
fn recover_pause(
    samples: &[f32],
    turns: &[(usize, usize, i32)],
    mut embedding: impl FnMut(&[f32]) -> Option<Vec<f32>>,
) -> Option<Vec<Part>> {
    const STEP: usize = 10 * MS;
    const NEAR: usize = 900 * MS;
    let n = samples.len();
    if n < 2500 * MS { return None; }
    let gate = (rms_energy(samples) * 0.055).clamp(0.0003, 0.0025);
    let mut quiet = 0;
    let mut best = None;
    let mut contrast = 0.12;
    for (index, frame) in samples.chunks_exact(STEP).enumerate() {
        if rms_energy(frame) < gate {
            quiet += STEP;
            continue;
        }
        let b = index * STEP;
        let a = b - std::mem::take(&mut quiet);
        if !(100 * MS..=420 * MS).contains(&(b - a)) || a < 1200 * MS || n - b < 1200 * MS {
            continue;
        }
        let flank = rms_energy(&samples[a - NEAR..a]).min(rms_energy(&samples[b..b + NEAR]));
        let trough = rms_energy(&samples[a..b]);
        if flank < 0.0006 || trough >= flank * contrast { continue; }
        // Support from an interval endpoint or a later overlap is required.
        // A breath inside an ordinary one-speaker interval is insufficient.
        let edge = turns.iter().any(|&(start, end, _)| {
            end.abs_diff(a) <= 160 * MS || start.abs_diff(b) <= 160 * MS
        });
        let mut left = false;
        let mut right = false;
        let mut crosses = false;
        for (i, &(start, end, id)) in turns.iter().enumerate() {
            for &(s, e, other) in &turns[..i] {
                if id == other || end.min(e) <= start.max(s) { continue; }
                // Do not upgrade boundary jitter to a simultaneous-speaker label.
                if end.min(e) - start.max(s) < 120 * MS { crosses = true; continue; }
                if end.min(e) <= a { left = true; }
                else if start.max(s) >= b { right = true; }
                else { crosses = true; }
            }
        }
        if crosses || (left && right) || !(edge || left || right) { continue; }
        if !left && !right && turns.windows(2).filter(|w| w[0].2 != w[1].2).count() > 1 {
            continue;
        }
        best = Some((a, b, left, right));
        contrast = trough / flank;
    }
    let (a, b, overlap_left, overlap_right) = best?;
    // The original 600 ms windows could consist mostly of silence. Compare
    // outside the pause with a second window farther into each turn.
    let regions = [
        &samples[a - NEAR..a],
        &samples[b..b + NEAR],
        &samples[a.saturating_sub(2600 * MS)..a - 600 * MS],
        &samples[b + 600 * MS..n.min(b + 2600 * MS)],
    ];
    let mut probes = Vec::new();
    for region in regions {
        if voiced_frames(region).len() < 18 { return None; }
        let v = embedding(region)?;
        if !(0.98..=1.02).contains(&cosine_similarity(&v, &v)) { return None; }
        probes.push(v);
    }
    let same = cosine_similarity(&probes[0], &probes[2])
        .min(cosine_similarity(&probes[1], &probes[3]));
    let mut different = 0.0_f32;
    for i in [0, 2] {
        for j in [1, 3] {
            if probes[i].len() != probes[j].len() { return None; }
            different = different.max(cosine_similarity(&probes[i], &probes[j]));
        }
    }
    if same < 0.50 || different > 0.38 || same - different < 0.20 { return None; }
    let cut = (a + b) / 2;
    Some(vec![
        Part { start: 0, end: cut, short: short(&samples[..cut]), review: overlap_left.then_some(OVERLAP) },
        Part { start: cut, end: n, short: short(&samples[cut..]), review: overlap_right.then_some(OVERLAP) },
    ])
}

// Recheck long turns locally. Never infer a person's identity from these
// comparisons or use a short reply to train either reference.
fn initial_split(
    samples: &[f32],
    turns: &[(usize, usize, i32)],
    mut embedding: impl FnMut(&[f32]) -> Option<Vec<f32>>,
) -> Vec<Part> {
    let parts = split(samples, turns);
    let (start, end) = span(samples);
    const WINDOW: usize = 1400 * MS;
    if end - start < 2 * WINDOW || turns.is_empty() || parts.len() > 2
        || turns.iter().any(|&(a, b, id)| a >= b.min(samples.len()) || id < 0)
        || parts.iter().any(|p| p.short || p.review == Some(OVERLAP))
    {
        return parts;
    }
    // Only compare normalized vectors from the same model. Two calls for
    // an ordinary monologue, four for a clear change, at most nine in all.
    let mut remaining = 9;
    let mut probe = |audio: &[f32]| {
        if remaining == 0 { return None; }
        remaining -= 1;
        embedding(audio).filter(|v| (0.98..=1.02).contains(&cosine_similarity(v, v)))
    };
    let Some(first) = probe(&samples[start..start + WINDOW]) else { return parts };
    let Some(last) = probe(&samples[end - WINDOW..end]) else { return parts };
    if first.len() != last.len() {
        return parts;
    }
    let similarity = cosine_similarity(&first, &last);
    let whole = |review| vec![Part { start: 0, end: samples.len(), short: false, review }];
    if similarity > 0.35 {
        if parts.len() == 1 && parts[0].review.is_none() { return parts; }
        return whole((!consistent_voice(samples, turns, &mut probe)).then_some(UNKNOWN));
    }
    // A poor endpoint may reflect a pause or very quiet trailing syllable.
    // Never discard a clear two-person cut on the strength of this fallback.
    if parts.len() == 1
        && (voiced_frames(&samples[start..start + WINDOW]).len() < 35
            || voiced_frames(&samples[end - WINDOW..end]).len() < 35)
        && consistent_voice(samples, turns, &mut probe)
    {
        return whole(None);
    }

    // Both immediate neighbors must favor the corresponding endpoint.
    // This rejects a long pause inside the first speaker's sentence.
    let favors = |v: &[f32], a: &[f32], b: &[f32]| {
        let matched = cosine_similarity(v, a);
        matched >= 0.50 && matched - cosine_similarity(v, b) >= 0.25
    };
    let confirms = |cut: usize, get: &mut dyn FnMut(&[f32]) -> Option<Vec<f32>>| {
        // A longer window can mask a misassigned first syllable.
        let near = 600 * MS;
        cut >= start + SECOND && cut + SECOND <= end
            && get(&samples[cut - near..cut]).is_some_and(|v| favors(&v, &first, &last))
            && get(&samples[cut..cut + near]).is_some_and(|v| favors(&v, &last, &first))
    };
    if parts.len() == 2 && confirms(parts[0].end, &mut probe) {
        return parts;
    }

    // Bound the transition with three sliding one-second windows. If the
    // middle sounds like neither endpoint it may contain a third speaker.
    let mut left = start + WINDOW / 2;
    let mut right = end - WINDOW / 2;
    for _ in 0..3 {
        let mid = (left + right) / 2;
        let Some(v) = probe(&samples[mid - SECOND / 2..mid + SECOND / 2]) else {
            return whole(Some(UNKNOWN));
        };
        let a = cosine_similarity(&v, &first);
        let b = cosine_similarity(&v, &last);
        if a.max(b) < 0.32 {
            return whole(Some(UNKNOWN));
        }
        if a >= b {
            left = mid;
        } else {
            right = mid;
        }
    }
    let lo = (left - 100 * MS).max(start + SECOND);
    let hi = (right + 100 * MS).min(end - SECOND);
    // Even without an intervening pause, a word boundary can have a
    // brief, deep dip. Never cut at a model timestamp alone.
    let mut best = None;
    let mut ratio = 0.06;
    for cut in (lo..=hi).step_by(2 * MS) {
        let trough = rms_energy(&samples[cut - 10 * MS..cut + 10 * MS]);
        if trough > 0.004 {
            continue;
        }
        let side = rms_energy(&samples[cut - 150 * MS..cut])
            .min(rms_energy(&samples[cut..cut + 150 * MS]));
        if side >= 0.0006 && trough < ratio * side {
            ratio = trough / side;
            best = Some(cut);
        }
    }
    let Some(cut) = best.filter(|&cut| confirms(cut, &mut probe)) else {
        return whole(Some(UNKNOWN));
    };
    vec![
        Part { start: 0, end: cut, short: short(&samples[..cut]), review: None },
        Part { start: cut, end: samples.len(), short: short(&samples[cut..]), review: None },
    ]
}

// Model boundaries can drift into either word. Look for a 30 ms trough
// relative to the quieter speaker, preferring the nominal cut on ties.
fn pause(samples: &[f32], at: usize, left: usize, right: usize) -> Option<usize> {
    let half = 15 * MS;
    let level = rms_energy(&samples[left.max(at.saturating_sub(300 * MS))..at])
        .min(rms_energy(&samples[at..right.min(at + 300 * MS)]));
    if level < 0.0001 {
        return None;
    }
    let threshold = (level * 0.16).min(0.004);
    let mut best = None;
    let mut lowest = threshold;
    for step in 0..=20 {
        let offset = step * 5 * MS;
        for cut in [at.saturating_sub(offset), at + offset] {
            if cut < left + half || cut + half > right {
                continue;
            }
            let energy = rms_energy(&samples[cut - half..cut + half]);
            if energy < lowest {
                lowest = energy;
                best = Some(cut);
            }
        }
    }
    best
}

pub(super) fn split(samples: &[f32], turns: &[(usize, usize, i32)]) -> Vec<Part> {
    let n = samples.len();
    if n == 0 {
        return Vec::new();
    }
    let review = |reason| {
        vec![Part {
            start: 0,
            end: n,
            short: short(samples),
            review: Some(reason),
        }]
    };
    let mut ordered = turns.to_vec();
    ordered.sort_unstable();
    let mut runs: Vec<(usize, usize, i32)> = Vec::new();
    let mut uncertain = false;
    for (start, end, id) in ordered {
        let end = end.min(n);
        if start >= end || id < 0 {
            uncertain = true;
            continue;
        }
        if let Some((_, last_end, last_id)) = runs.last_mut() {
            if *last_id == id {
                *last_end = (*last_end).max(end);
                continue;
            }
            let overlap = end.min(*last_end).saturating_sub(start);
            if overlap >= 120 * MS {
                return review(OVERLAP);
            }
            // Keep the outer turn active: a nested blip must not hide
            // a subsequent, longer overlap with the original speaker.
            if end <= *last_end {
                uncertain = true;
                continue;
            }
        }
        runs.push((start, end, id));
    }
    if uncertain || runs.is_empty() || runs.iter().any(|&(a, b, _)| b - a < 100 * MS) {
        return review(UNKNOWN);
    }

    // A cut belongs to both adjacent ranges as an exclusive end and an
    // inclusive start. Never drop audio in a gap or duplicate any syllable.
    let mut parts = Vec::with_capacity(runs.len());
    let mut start = 0;
    for (i, &(a, b, _)) in runs.iter().enumerate() {
        let end = if let Some(&(c, d, _)) = runs.get(i + 1) {
            let Some(cut) = pause(samples, (b + c) / 2, (a + b) / 2, (c + d) / 2) else {
                return review(UNKNOWN);
            };
            cut
        } else {
            n
        };
        parts.push(Part {
            start,
            end,
            short: b - a < SECOND || short(&samples[start..end]),
            review: None,
        });
        start = end;
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varied_voice() -> Vec<f32> {
        (0..5 * SECOND).map(|i| 0.07 * (i as f32 * 0.078).sin()).collect()
    }

    #[test]
    fn false_diarizer_change_requires_agreement_across_both_sides() {
        let mut pcm = varied_voice();
        pcm[2100 * MS..2600 * MS].fill(0.);
        let turns = [(0, 2100 * MS, 1), (2600 * MS, pcm.len(), 2)];
        let mut probes = 0;
        let whole = split_checked(&pcm, &turns, |_| {
            probes += 1;
            Some(vec![1., 0.])
        });
        assert!((5..=9).contains(&probes));
        assert_eq!(whole.len(), 1);
        assert_eq!((whole[0].start, whole[0].end, whole[0].review), (0, pcm.len(), None));
        let mut i = 0;
        let conflict = split_checked(&pcm, &turns, |_| {
            i += 1;
            Some(if i == 5 { vec![0., 1.] } else { vec![1., 0.] })
        });
        assert_eq!(conflict[0].review, Some(UNKNOWN));
    }

    #[test]
    fn low_quality_tail_can_be_rechecked_but_never_overrides_a_strong_change() {
        let mut pcm = varied_voice();
        pcm[3900 * MS..].fill(0.00065);
        let mut count = 0;
        let whole = split_checked(&pcm, &[(0, pcm.len(), 1)], |_| {
            count += 1;
            Some(if count == 2 { vec![0., 1.] } else { vec![1., 0.] })
        });
        assert_eq!(whole.len(), 1);
        assert_eq!(whole[0].review, None);
        assert!((5..=9).contains(&count));

        let mut both = varied_voice();
        both[2200 * MS..2500 * MS].fill(0.);
        let turns = [(0, 2200 * MS, 0), (2500 * MS, both.len(), 1)];
        let mut calls = 0;
        let split = split_checked(&both, &turns, |_| {
            calls += 1;
            Some(if calls % 2 == 1 { vec![1., 0.] } else { vec![0., 1.] })
        });
        assert_eq!(split.len(), 2);
        assert_eq!(split[0].end, split[1].start);
        assert_eq!(calls, 4);
    }

    #[test]
    fn short_interruption_or_overlap_cannot_be_erased_by_matching_endpoints() {
        let pcm = varied_voice();
        for turns in [
            vec![(0, 2 * SECOND, 1), (2 * SECOND, 2300 * MS, 2), (2300 * MS, pcm.len(), 1)],
            vec![(0, 2 * SECOND, 1), (1950 * MS, pcm.len(), 2)],
        ] {
            let result = split_checked(&pcm, &turns, |_| Some(vec![1., 0.]));
            assert_eq!(result[0].review, Some(UNKNOWN));
        }
    }

    fn two_voices() -> Vec<f32> {
        let mut pcm = varied_voice();
        pcm[2200 * MS..2450 * MS].fill(0.00001);
        for x in &mut pcm[..2200 * MS] { *x *= 0.08; }
        pcm
    }

    #[test]
    fn recovers_quiet_first_speaker_outside_the_only_model_interval() {
        let pcm = two_voices();
        let mut calls = 0;
        // Deliberately give the quiet speaker an independent test embedding.
        let parts = recover_pause(&pcm, &[(2450 * MS, pcm.len(), 1)], |x| {
            calls += 1;
            Some(if rms_energy(x) < 0.01 { vec![1., 0.] } else { vec![0., 1.] })
        }).unwrap();
        assert_eq!(calls, 4);
        assert_eq!(parts.len(), 2);
        assert!((2200 * MS..2450 * MS).contains(&parts[0].end));
        assert_eq!((parts[0].start, parts[1].end), (0, pcm.len()));
        assert_eq!(parts[0].end, parts[1].start);
        assert!(parts.iter().all(|p| p.review.is_none() && !p.short));
    }

    #[test]
    fn recovery_never_splits_a_breath_or_an_unconfirmed_voice_change() {
        let pcm = two_voices();
        let change = [(0, 2200 * MS, 1), (2450 * MS, pcm.len(), 2)];
        assert!(recover_pause(&pcm, &[(0, pcm.len(), 1)], |_| panic!("no edge")).is_none());
        assert!(recover_pause(&pcm, &change, |_| Some(vec![1., 0.])).is_none());
        assert!(recover_pause(&pcm, &change, |_| None).is_none());
        let mut count = 0;
        assert!(recover_pause(&pcm, &change, |_| {
            count += 1;
            Some(if count == 1 { vec![1., 0.] } else { vec![0., 1.] })
        }).is_none());
    }

    #[test]
    fn only_separates_a_clear_turn_outside_a_localized_overlap() {
        let pcm = two_voices();
        let mut identify = |x: &[f32]| {
            Some(if rms_energy(x) < 0.01 { vec![1., 0.] } else { vec![0., 1.] })
        };
        let crossing = [(0, 3000 * MS, 1), (1900 * MS, pcm.len(), 2)];
        assert!(recover_pause(&pcm, &crossing, &mut identify).is_none());
        let later = [(0, 4300 * MS, 1), (4000 * MS, pcm.len(), 2)];
        let parts = split_checked(&pcm, &later, identify);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].review, None);
        assert_eq!(parts[1].review, Some(OVERLAP));
    }

    #[test]
    fn unavailable_voiceprint_keeps_initial_cut_but_same_voice_flags_it() {
        let mut samples = vec![0.05; 4 * SECOND];
        samples[1900 * MS..2100 * MS].fill(0.);
        let turns = [(0, 1900 * MS, 1), (2100 * MS, samples.len(), 2)];
        let initial = split_checked(&samples, &turns, |_| None);
        assert_eq!(initial.len(), 2);
        assert_eq!(initial[0].end, 2 * SECOND);
        let checked = split_checked(&samples, &turns, |_| Some(vec![1., 0.]));
        assert_eq!(checked.len(), 1);
        assert_eq!(checked[0].review, Some(UNKNOWN));
    }

    #[test]
    fn change_requires_both_voice_confirmation_and_a_trough() {
        let mut samples = vec![0.05; 6 * SECOND];
        let turns = [(0, samples.len(), 1)];
        let boundary = 3400 * MS;
        samples[boundary..].fill(-0.05);
        let mut calls = 0;
        let mut probe = |audio: &[f32]| {
            calls += 1;
            Some(if audio.iter().sum::<f32>() > 0. { vec![1., 0.] } else { vec![0., 1.] })
        };
        let uncertain = split_checked(&samples, &turns, &mut probe);
        assert_eq!(uncertain.len(), 1);
        assert_eq!(uncertain[0].review, Some(UNKNOWN));
        samples[boundary - 15 * MS..boundary + 15 * MS].fill(0.);
        let parts = split_checked(&samples, &turns, &mut probe);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].end, parts[1].start);
        assert!(parts[1].start.abs_diff(boundary) < 15 * MS);
        assert!(calls <= 2 * 9);
    }

    #[test]
    fn overlap_and_brief_replies_bypass_probes() {
        let samples = vec![0.05; 4 * SECOND];
        let overlap = [(0, 3 * SECOND, 1), (SECOND, samples.len(), 2)];
        let parts = split_checked(&samples, &overlap, |_| panic!("overlap"));
        assert_eq!(parts[0].review, Some(OVERLAP));
        let parts = split_checked(&samples[..SECOND], &[(0, 700 * MS, 1)], |_| panic!("short"));
        assert!(parts[0].short);
    }

    #[test]
    fn single_speaker_stays_whole_even_across_a_pause() {
        let samples = vec![0.04; 2 * SECOND];
        let parts = split(&samples, &[(SECOND, 2 * SECOND, 3), (0, 900 * MS, 3)]);
        assert_eq!(parts.len(), 1);
        assert_eq!((parts[0].start, parts[0].end), (0, samples.len()));
        assert!(!parts[0].short);
        assert_eq!(parts[0].review, None);
    }

    #[test]
    fn missing_or_invalid_turns_keep_padded_reply_for_review() {
        let mut samples = vec![0.; 1200 * MS];
        samples[160 * MS..760 * MS].fill(0.05);
        for turns in [
            &[][..],
            &[(800, 10, 0)],
            &[(0, 400, 1)],
            &[(0, usize::MAX, -1)],
        ] {
            let parts = split(&samples, turns);
            assert_eq!(parts.len(), 1);
            assert_eq!(parts[0].review, Some(UNKNOWN));
            assert_eq!((parts[0].start, parts[0].end), (0, samples.len()));
            assert!(parts[0].short);
        }
        assert!(split(&[], &[]).is_empty());
    }

    #[test]
    fn quiet_short_reply_between_two_turns_retains_every_sample() {
        let mut samples = vec![0.1; 3 * SECOND];
        samples[1200 * MS..1800 * MS].fill(0.);
        samples[1300 * MS..1660 * MS].fill(0.002);
        let parts = split(
            &samples,
            &[
                (1720 * MS, samples.len(), 1),
                (0, 1190 * MS, 1),
                (1200 * MS, 1690 * MS, 2),
            ],
        );
        assert_eq!(parts.len(), 3);
        assert!(!parts[0].short && parts[1].short && !parts[2].short);
        assert!((1200 * MS..1300 * MS).contains(&parts[1].start));
        assert!((1660 * MS..1800 * MS).contains(&parts[1].end));
        assert!(parts.iter().all(|p| p.review.is_none()));
        let joined: Vec<_> = parts.iter().flat_map(|p| &samples[p.start..p.end]).copied().collect();
        assert_eq!(joined, samples);
    }

    #[test]
    fn nested_blip_does_not_hide_longer_overlap() {
        let samples = vec![0.05; SECOND];
        let parts = split(
            &samples,
            &[(0, SECOND, 1), (100 * MS, 150 * MS, 2), (400 * MS, 900 * MS, 3)],
        );
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].review, Some(OVERLAP));
    }

    #[test]
    fn overlap_and_uncertain_changes_never_force_a_cut() {
        let samples = vec![0.05; 2 * SECOND];
        for (start, reason) in [(800 * MS, OVERLAP), (995 * MS, UNKNOWN), (SECOND, UNKNOWN)] {
            let parts = split(&samples, &[(0, SECOND, 1), (start, samples.len(), 2)]);
            assert_eq!(parts.len(), 1);
            assert_eq!(parts[0].review, Some(reason));
            assert_eq!((parts[0].start, parts[0].end), (0, samples.len()));
        }
    }
}
