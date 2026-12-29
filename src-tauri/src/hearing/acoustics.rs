//! Causal 16 kHz speech enhancement for the optional far-field path.
//! Preserve sample indices: no resampling, look-ahead or removed frames.
use super::FRAME;

const BANDS: usize = 4;
const HISTORY: usize = 32; // 640 ms
type Bands = [f32; BANDS];

#[derive(Default)]
pub(super) struct FarField {
    hp: [[f32; 2]; 2],
    lp: [f32; 3],
    history: [[f32; HISTORY]; BANDS],
    frames: usize,
    recent_mid: [f32; 4],
    gains: Bands,
    envelope: f32,
    baseline: Bands,
}

pub(super) struct Evidence {
    strong: bool,
    audible: bool,
}

impl Evidence {
    pub fn speech(self, detected: bool) -> bool {
        self.strong || (detected && self.audible)
    }
}

impl FarField {
    fn bands(&mut self, x: f32) -> Bands {
        // Two 145 Hz Butterworth sections reject motor vibration. Keep the
        // filter state across callbacks and reset it on device changes.
        let mut y = x;
        for state in &mut self.hp {
            let scaled = y * 0.9605359;
            y = scaled + state[0];
            state[0] = -2. * scaled + 1.9195137 * y + state[1];
            state[1] = scaled - 0.9226298 * y;
        }
        // Complementary differences sum exactly to the high-passed signal.
        for (lp, k) in self.lp.iter_mut().zip([0.145364, 0.375772, 0.7470205]) {
            *lp += k * (y - *lp); // 400, 1200, 3500 Hz
        }
        let [low, mid, high] = self.lp;
        [low, mid - low, high - mid, y - high]
    }

    pub fn process(&mut self, pcm: &[f32], output: &mut Vec<f32>) -> Evidence {
        let mut frames = [[0.; BANDS]; FRAME];
        let mut energy = [0.; BANDS];
        for (bands, &x) in frames.iter_mut().zip(pcm) {
            *bands = self.bands(x);
            for i in 0..BANDS {
                energy[i] += bands[i] * bands[i];
            }
        }
        let count = (self.frames + 1).min(HISTORY);
        let mut target = [0.; BANDS];
        let mut contrasts = [0.; BANDS];
        for i in 0..BANDS {
            let level = (energy[i] / pcm.len() as f32).sqrt();
            self.history[i][self.frames % HISTORY] = level;
            // A short transient cannot raise this floor. Adapts continuously
            // even during a long turn or a changing fan speed.
            let mut history = self.history[i];
            let floor = history[..count].select_nth_unstable_by(count / 5, f32::total_cmp).1;
            let ratio = level / floor.max(0.000035);
            contrasts[i] = ratio;
            // Use a slower upward noise estimate for attenuation so a long
            // vowel cannot become the reference floor for the next syllable.
            let old = self.baseline[i];
            let noise = if self.frames < 6 { *floor } else { floor.min(old * 1.02 + 0.000001) };
            self.baseline[i] = noise;
            let fraction = noise / level.max(0.000001);
            target[i] = (1. - 1.25 * fraction * fraction).clamp(0.035, 1.).sqrt();
        }
        // A fan switching on raises the whole noise floor in one step.
        // Require modulation over the last 80 ms. A confirmed Silero
        // detection can use a smaller change, but still needs local contrast.
        self.recent_mid[self.frames % 4] = self.history[1][self.frames % HISTORY];
        let low_mid = self.recent_mid.iter().copied().fold(f32::INFINITY, f32::min);
        let high_mid = self.recent_mid.iter().copied().fold(0.0, f32::max);
        let modulated = high_mid > low_mid * 1.5;
        self.frames += 1;
        // Gain follows the recent peak, never individual syllable troughs.
        let rms = (energy.iter().sum::<f32>() / pcm.len() as f32).sqrt();
        self.envelope = rms.max(self.envelope * 0.97);
        let boost = (0.022 / self.envelope.max(0.0001)).clamp(1., 24.);
        for bands in &frames[..pcm.len()] {
            let mut y = 0.;
            for i in 0..BANDS {
                self.gains[i] += 0.04 * (boost * target[i] - self.gains[i]);
                y += bands[i] * self.gains[i];
            }
            output.push(y.clamp(-0.98, 0.98));
        }
        // Demand movement in speech bands. A persistent hum or hiss cannot
        // keep an utterance open merely because it exceeds a fixed RMS value.
        let [low, mid, upper, _] = contrasts;
        Evidence {
            strong: modulated && ((mid > 1.65 && (low > 1.55 || upper > 1.45)) || mid > 2.6),
            audible: high_mid > low_mid * 1.25 && (mid > 1.23 || low > 1.45 || upper > 1.35),
        }
    }
}
