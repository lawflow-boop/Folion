//! Optional unprompted Mandarin recognition for each recording. The two
//! primary recognizers remain usable if this model is absent or unresponsive.
use super::{turns, pack, reconcile, segmenter::Segment, sense_worker::SenseWorker, whisper_worker};
use std::path::Path;

#[derive(Default)]
pub(super) struct Check(Option<SenseWorker>);

impl Check {
    pub fn open(bin_dir: &Path, models: &Path) -> Result<Self, String> {
        let path = models.join(pack::CHECK_ID);
        if !path.exists() { return Ok(Self::default()); }
        pack::verify_check(&path)?;
        SenseWorker::open(&bin_dir.join("folion-sense"), &path.join("model.int8.onnx"),
            &path.join("tokens.txt")).map(|w| Self(Some(w)))
    }

    pub fn enabled(&self) -> bool { self.0.is_some() }

    pub fn evaluate(&mut self, segment: &Segment, text: &str, score: Option<f32>) -> reconcile::Decision {
        let mut result = reconcile::reconcile(&segment.draft, text);
        if self.0.is_none() || segment.samples.is_empty() || matches!(segment.review, Some(reason) if reason != "发言人待核")
            || (result.text.is_empty() && !segment.detected_speech) || whisper_worker::stationary_noise(segment.recognition_audio())
            || whisper_worker::pcm16_silent(segment.recognition_audio()) {
            return result;
        }
        let short = segment.short || reconcile::check_short_position(text, segment.samples.len());
        // No third pass for two matching full sentences. Punctuation alone
        // should not cost another inference or produce another candidate.
        if !short && result.review.is_none() && reconcile::equivalent(&segment.draft, text) { return result; }
        let Some(worker) = self.0.as_mut() else { return result };
        let audio = segment.whisper_input();
        match worker.decode(&audio) {
            Ok(candidate) => {
                if result.text.is_empty() {
                    // Voice detected but both original decoders returned nothing.
                    // Show a manual option only, never treat it as a transcript.
                    if candidate.chars().any(char::is_alphanumeric) {
                        result.alternative = Some(candidate);
                        result.sources[1] = "SenseVoice".into();
                        result.review = Some("请补录原话");
                    }
                    return result;
                }
                result = reconcile::with_mandarin(&segment.draft, text, &candidate, short);
                if !short && result.review.is_some() {
                    result.rank_uncertain(&segment.draft,text,&candidate,score);
                }
                let stability = !short && result.needs_stability_check(score);
                if result.needs_edge_check() || stability {
                    // Keep an 80 ms margin around the voiced span. Only this
                    // optional recheck sees the narrower audio, never playback.
                    let range = turns::voice_range(&audio);
                    let narrowed = &audio[range.start.saturating_sub(320)..(range.end + 320).min(audio.len())];
                    if narrowed.len() >= 3200 && narrowed.len() < audio.len() {
                        match worker.decode(narrowed) {
                            Ok(repeated) if stability => result.check_stability(&repeated, score),
                            Ok(repeated) => result.check_edges(&repeated),
                            Err(_) => { self.0 = None; }
                        }
                    }
                }
            }
            Err(_) => { self.0 = None; }
        }
        result
    }
}
