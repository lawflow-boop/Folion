//! Temporary audio and ordered completion events for one microphone owner.
use super::*;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

const TTL: Duration = Duration::from_secs(30);
const MAX_SAMPLES: usize = 30 * 16_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Owner {
    #[serde(skip)]
    pub window: String,
    pub task_id: String,
    pub case_id: Option<String>,
    pub proceeding_id: Option<String>,
    pub session_id: String,
}

struct Clip {
    overlap: bool,
    id: String,
    start: Instant,
    pcm: Vec<f32>,
}

#[derive(Default)]
struct Recent {
    clips: VecDeque<Clip>,
    samples: usize,
}

impl Recent {
    fn evict(&mut self, now: Instant, additional: usize) {
        while self.clips.front().is_some_and(|c|
            now.saturating_duration_since(c.start) >= TTL || self.samples + additional > MAX_SAMPLES
        ) {
            if let Some(c) = self.clips.pop_front() {
                self.samples -= c.pcm.len();
            }
        }
    }
}

pub(super) struct Capture {
    pub owner: Owner,
    pub stop: Arc<AtomicBool>,
    recent: Mutex<Recent>,
    pending: Mutex<usize>,
}

impl Capture {
    pub fn new(owner: Owner) -> Self {
        Self { owner, stop: Arc::default(), recent: Mutex::default(), pending: Mutex::default() }
    }

    pub fn close(&self) {
        self.stop.store(true, Ordering::SeqCst);
        *self.recent.lock().unwrap_or_else(|e| e.into_inner()) = Recent::default();
    }

    pub fn expire(&self) {
        if let Ok(mut recent) = self.recent.lock() {
            recent.evict(Instant::now(), 0);
        }
    }

    #[cfg(test)]
    pub fn remember(&self, start: Instant, pcm: Vec<f32>) -> Option<String> {
        self.keep_clip(start,pcm,false)
    }

    pub fn keep_clip(&self, start: Instant, pcm: Vec<f32>, overlap: bool) -> Option<String> {
        let mut recent = self.recent.lock().ok()?;
        let now = Instant::now();
        if self.stop.load(Ordering::SeqCst) || now.saturating_duration_since(start) >= TTL
            || pcm.is_empty() || pcm.len() > MAX_SAMPLES {
            return None;
        }
        recent.evict(now, pcm.len());
        let id = Uuid::new_v4().to_string();
        recent.samples += pcm.len();
        recent.clips.push_back(Clip { id: id.clone(), start, pcm, overlap });
        Some(id)
    }

    // Audio never crosses IPC for a retry. Check ownership and expiry again
    // after inference, since capture can end or the clip can be evicted.
    pub fn with_clip<T>(&self, owner: &Owner, id: &str, read: impl FnOnce(&[f32]) -> T) -> Option<T> {
        if owner != &self.owner || self.stop.load(Ordering::SeqCst) { return None; }
        let mut recent = self.recent.lock().ok()?;
        recent.evict(Instant::now(), 0);
        let clip = recent.clips.iter().find(|clip| clip.id == id)?;
        Some(read(&clip.pcm))
    }

    pub fn mixed(&self, owner: &Owner, id: &str) -> Option<Vec<f32>> {
        if owner != &self.owner || self.stop.load(Ordering::SeqCst) { return None; }
        let mut recent = self.recent.lock().ok()?;
        recent.evict(Instant::now(), 0);
        recent.clips.iter().find(|clip| clip.id == id && clip.overlap).map(|clip|clip.pcm.clone())
    }

    pub fn audio(&self, owner: &Owner, id: &str) -> Option<String> {
        if owner != &self.owner || self.stop.load(Ordering::SeqCst) { return None; }
        let wav = self.with_clip(owner, id, |pcm| pcm16_wav(pcm, 16_000))?;
        let data = crate::m3::encode_base64(&wav);
        (!self.stop.load(Ordering::SeqCst)).then_some(data)
    }

    // Serialize counter changes and emission together. Otherwise a slow
    // producer can overwrite a newer zero with a stale positive count.
    pub fn progress(&self, app: &AppHandle, delta: isize, finished: bool) {
        #[derive(Clone, Serialize)]
        struct Progress<'a> {
            #[serde(flatten)]
            owner: &'a Owner,
            pending: usize,
            finished: bool,
        }
        let mut n = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        *n = if finished { 0 } else { n.saturating_add_signed(delta) };
        let _ = app.emit_to(self.owner.window.as_str(), "clearfolio://hearing-progress",
            Progress { owner: &self.owner, pending: *n, finished });
    }
}

pub(super) struct Completion<'a>(pub &'a Capture, pub &'a AppHandle);

impl Drop for Completion<'_> {
    fn drop(&mut self) { self.0.progress(self.1, -1, false); }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owner() -> Owner {
        Owner {
            window: "main".into(), task_id: "mock-task".into(),
            case_id: Some("demo".into()), proceeding_id: Some("p".into()), session_id: "s".into(),
        }
    }

    #[test]
    fn clips_are_private_to_every_dimension_and_stop_erases_even_late_results() {
        let c = Capture::new(owner());
        let id = c.remember(Instant::now(), vec![0.2; 4000]).unwrap();
        for other in [
            Owner { window: "popout".into(), ..owner() },
            Owner { task_id: "other".into(), ..owner() },
            Owner { case_id: None, ..owner() },
            Owner { proceeding_id: None, ..owner() },
            Owner { session_id: "other".into(), ..owner() },
        ] {
            assert!(c.audio(&other, &id).is_none());
        }
        let data = decode_base64(&c.audio(&owner(), &id).unwrap()).unwrap();
        let (samples, rate) = parse_wav_pcm16(&data).unwrap();
        assert_eq!((samples.len(), rate), (4000, 16000));
        assert!((samples[0] - 0.2).abs() < 0.0001);
        assert!(c.audio(&owner(), "nonexistent").is_none());
        c.close();
        assert!(c.audio(&owner(), &id).is_none());
        assert!(c.remember(Instant::now(), vec![1.]).is_none());
        assert_eq!(c.recent.lock().unwrap().samples, 0);
    }

    #[test]
    fn expiry_uses_capture_time_and_memory_is_bounded_even_on_a_burst() {
        let c = Capture::new(owner());
        let now = Instant::now();
        assert!(c.remember(now - TTL, vec![0.1; 32]).is_none());
        let first = c.remember(now, vec![0.1; 16000]).unwrap();
        for _ in 0..30 { c.remember(now, vec![0.1; 16000]).unwrap(); }
        assert!(c.audio(&owner(), &first).is_none());
        let mut recent = c.recent.lock().unwrap();
        assert_eq!(recent.samples, MAX_SAMPLES);
        recent.evict(now + TTL, 0);
        assert!(recent.clips.is_empty());
    }
}

#[test]
fn only_live_mixed_pcm_can_be_separated() {
    let owner=Owner {window:"main".into(),task_id:"test".into(),case_id:None,proceeding_id:None,session_id:"s".into()};
    let c=Capture::new(owner.clone());
    let regular=c.keep_clip(Instant::now(),vec![0.1;4000],false).unwrap();
    let mixed=c.keep_clip(Instant::now(),vec![0.2;4000],true).unwrap();
    assert!(c.mixed(&owner,&regular).is_none());
    assert!(c.mixed(&Owner{task_id:"other".into(),..owner.clone()},&mixed).is_none());
    assert_eq!(c.mixed(&owner,&mixed).unwrap().len(),4000);
    c.close();
    assert!(c.mixed(&owner,&mixed).is_none());
}
