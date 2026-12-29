//! A secondary veto for a previously registered voice. Pitch is never an
//! identity, is never persisted, and cannot authorize a match by itself.
const RATE: usize = 16_000;
const FRAME: usize = 720;
const STEP: usize = 240;

#[derive(Clone, Copy, Debug)]
pub(super) struct Range {
    middle: f32,
    upper: f32,
    peak: f32,
}

fn period(chunk: &[f32]) -> Option<usize> {
    // 45 ms of speech, decimated to 8 kHz. Ignore DC and weakly periodic frames.
    let mut x = [0.; FRAME / 2];
    let mean = chunk.iter().sum::<f32>() / FRAME as f32;
    for (y,pair) in x.iter_mut().zip(chunk.chunks_exact(2)) {
        *y = (pair[0] + pair[1]) * 0.5 - mean;
    }
    let power = x.iter().map(|v| v*v).sum::<f32>();
    let mut corr = [0.;122];
    let mut cutoff = power * 0.42;
    for lag in 17..corr.len() {
        let value = x.iter().zip(&x[lag..]).map(|(a,b)| a*b).sum::<f32>();
        corr[lag] = value;
        if (18..=120).contains(&lag) { cutoff = cutoff.max(value * 0.91); }
    }
    (18..=120).find(|&k| corr[k]>=cutoff && corr[k]>corr[k-1] && corr[k]>corr[k+1])
}

pub(super) fn measure(audio: &[f32]) -> Option<Range> {
    if audio.len() < RATE*2 { return None; }
    let gate = super::turns::level(audio) * 0.23;
    let count = (audio.len()-FRAME)/STEP+1;
    let mut pitches = Vec::new();
    let mut tested = 0;
    for frame in audio.windows(FRAME).step_by(STEP * count.div_ceil(96)) {
        tested += 1;
        if super::rms_energy(frame) <= gate { continue; }
        if let Some(k) = period(frame) { pitches.push(8000. / k as f32); }
    }
    if pitches.len() < 20 || pitches.len()*3 < tested { return None; }
    pitches.sort_unstable_by(f32::total_cmp);
    let at = |q:usize| pitches[(pitches.len()-1)*q/100];
    Some(Range { middle:at(50), upper:at(75), peak:at(90) })
}

impl Range {
    // Require a shift across the distribution, not an isolated high syllable.
    pub fn conflicts(self, other: Self) -> bool {
        // Upper voiced quantiles vary less with consonants and weak endings
        // than the median. A single extreme value is insufficient.
        let mid = self.middle/other.middle;
        let upper = self.upper/other.upper;
        let peak = self.peak/other.peak;
        (upper < 0.95 && peak < 0.93 && upper*peak < 0.82 && mid < 1.05) ||
        (upper > 1./0.95 && peak > 1./0.93 && upper*peak > 1./0.82 && mid > 1./1.05)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tone(hz:f32, volume:f32)->Vec<f32> {
        (0..3*RATE).map(|i| (std::f32::consts::TAU * (i as f32*hz/RATE as f32)).sin()*volume).collect()
    }

    #[test]
    fn quiet_speech_and_pitch_are_independent_and_weak_evidence_abstains() {
        let ref_voice = measure(&tone(140.,0.1)).unwrap();
        assert!(!ref_voice.conflicts(measure(&tone(145.,0.001)).unwrap()));
        assert!(ref_voice.conflicts(measure(&tone(195.,0.1)).unwrap()));
        assert!(measure(&tone(140.,0.1)[..4000]).is_none());
        assert!(measure(&vec![0.;RATE*3]).is_none());
        assert!(!ref_voice.conflicts(Range {peak:280.,..ref_voice}));
    }
}
