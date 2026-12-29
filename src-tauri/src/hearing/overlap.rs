//! Preserve the independent ends of a single, unambiguous A → A+B → B turn.
//! All ranges are half-open offsets into the original mono 16 kHz buffer.
use super::boundary::Part;

const MS: usize = 16;
const FRAME: usize = 20 * MS;
const GUARD: usize = 240 * MS;

// Exclude DC and steady padding when measuring usable speaker material.
fn level(frame: &[f32]) -> f32 {
    let mean = frame.iter().sum::<f32>() / frame.len() as f32;
    let power = frame.iter().map(|x| (x - mean).powi(2)).sum::<f32>();
    (power / frame.len() as f32).sqrt()
}

fn independent_level(audio: &[f32]) -> Option<f32> {
    if audio.len() < 1200 * MS { return None; }
    let mut levels: Vec<_> = audio.chunks_exact(FRAME).map(level).collect();
    let index = levels.len() * 9 / 10;
    let high = *levels.select_nth_unstable_by(index, f32::total_cmp).1;
    let gate = (high * 0.1).max(0.0006);
    let active = levels.iter().filter(|&&x| x >= gate).count();
    (high.is_finite() && high >= gate && active >= 40).then_some(high)
}

pub(super) fn split(samples: &[f32], turns: &[(usize, usize, i32)]) -> Option<Vec<Part>> {
    if turns.len() < 2 || samples.len() < 2 * (1200 * MS + GUARD) + 120 * MS {
        return None;
    }
    // The worker sorts on start time. A short gap can fragment either voice,
    // but a third speaker, a return to A, or two nested runs are ambiguous.
    let switch = turns.iter().position(|t| t.2 != turns[0].2)?;
    let (left, right) = turns.split_at(switch);
    let n = samples.len();
    for run in [left, right] {
        if run.iter().any(|&(a, b, id)| id < 0 || id != run[0].2 || a >= b || b > n)
            || run.windows(2).any(|w| w[0].1 > w[1].0 || w[1].0 - w[0].1 > 240 * MS)
        {
            return None;
        }
    }
    let &(a, end, _) = left.last()?;
    let &(begin, b, _) = right.first()?;
    // Require the *actual* neighboring runs to cross, not just their hulls.
    if a >= begin || end >= b || !(120 * MS..=1300 * MS).contains(&end.saturating_sub(begin)) {
        return None;
    }
    // Pyannote can put the endpoint inside a syllable. Leave uncertain
    // boundaries with the unassigned middle, never in a speaker reference.
    let cut1 = begin.checked_sub(GUARD)?;
    let cut2 = end.checked_add(GUARD)?;
    let l = independent_level(samples.get(left[0].0..cut1)?)?;
    let r = independent_level(samples.get(cut2..right.last()?.1)?)?;
    // A much quieter voice can be hidden well outside the estimated overlap.
    if l.max(r) > 3.0 * l.min(r) { return None; }
    let gate = (0.1 * l.min(r)).max(0.0006);
    if samples[begin..end].chunks_exact(FRAME).filter(|f| level(f) >= gate).count() < 3 {
        return None;
    }
    Some(vec![
        Part { start: 0, end: cut1, short: false, review: None },
        Part { start: cut1, end: cut2, short: cut2 - cut1 < 1000 * MS, review: Some("多人同时发言") },
        Part { start: cut2, end: n, short: false, review: None },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn speech() -> Vec<f32> {
        (0..6000 * MS).map(|i| (i as f32 * 0.093).sin() * 0.08).collect()
    }

    #[test]
    fn a_single_crossing_covers_original_samples_exactly_once() {
        let pcm = speech();
        let turns = [(101, 22001, 8), (24000, 51002, 8), (42303, 66000, 0), (67000, 91111, 0)];
        let parts = split(&pcm, &turns).unwrap();
        assert_eq!(parts.len(), 3);
        assert!(parts[0].review.is_none() && parts[2].review.is_none());
        assert_eq!(parts[1].review, Some("多人同时发言"));
        assert!(parts[1].start <= 42303 && parts[1].end >= 51002);
        assert_eq!(parts[0].end, parts[1].start);
        assert_eq!(parts[1].end, parts[2].start);
        let rebuilt: Vec<_> = parts.iter().flat_map(|p| &pcm[p.start..p.end]).copied().collect();
        assert_eq!(rebuilt, pcm);
    }

    #[test]
    fn invalid_or_uncertain_diarization_keeps_existing_behavior() {
        let pcm = speech();
        for turns in [
            vec![], vec![(0, 80000, 1)], vec![(0, 80000, 1), (0, 80000, 2)],
            vec![(0, 80000, 1), (40000, 50000, 2)],
            vec![(0, 45000, 1), (45000, 90000, 2)],
            vec![(0, 45000, 1), (44000, 90000, 2)],
            vec![(0, 64000, 1), (38000, 90000, 2)],
            vec![(0, 45000, -1), (40000, 90000, 2)],
            vec![(0, 45000, 1), (40000, 90000, 1)],
            vec![(0, 45000, 1), (40000, 90000, 2), (91000, 92000, 1)],
            vec![(0, 45000, 1), (40000, 90000, 2), (91000, 92000, 3)],
            vec![(0, 45000, 1), (40000, usize::MAX, 2)],
            vec![(0, 45000, 1), (40000, 48000, 2)],
            vec![(0, 15000, 1), (9000, 90000, 2)],
        ] {
            assert!(split(&pcm, &turns).is_none(), "{turns:?}");
        }
    }

    #[test]
    fn silence_or_unbalanced_energy_is_not_independent_speech() {
        let turns = [(0, 51000, 0), (41000, 96000, 1)];
        let mut pcm = speech();
        assert!(split(&pcm, &turns).is_some());
        pcm[41000..51000].fill(0.);
        assert!(split(&pcm, &turns).is_none());
        for gain in [0., 0.08] {
            let mut pcm = speech();
            for v in &mut pcm[51000..] { *v *= gain; }
            assert!(split(&pcm, &turns).is_none());
        }
        assert!(split(&vec![0.2; pcm.len()], &turns).is_none());
    }
}
