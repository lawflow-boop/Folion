//! One isolated decoder per recording, owned by the transcription thread.
use std::io::{self, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

const MAX_TEXT: usize = 65_536;
const MAX_SAMPLES: usize = 30 * 16_000;

fn pcm16(sample: f32) -> i16 {
    (sample.clamp(-1., 1.) * 32767.) as i16
}

/// Only a completely silent transport frame. A single nonzero PCM unit counts.
pub(super) fn pcm16_silent(pcm: &[f32]) -> bool {
    pcm.iter().all(|&x| x.is_finite() && pcm16(x) == 0)
}

/// Conservative diagnostic for sustained, nearly white noise at 16 kHz.
/// This is not a voice detector. Never discard speech on this signal alone.
pub(super) fn stationary_noise(pcm: &[f32]) -> bool {
    const FRAME: usize = 320;
    if pcm.len() < FRAME * 25 { return false; }
    let mut min_power = f32::INFINITY;
    let mut max_power = 0.0_f32;
    for frame in pcm.chunks(FRAME) {
        // A small fragment at the end still contributes to the power check.
        let mut power = 0.0;
        let mut lag_one = 0.0;
        let mut crossings = 0;
        let mut prev = 0.0;
        for &x in frame {
            power += x * x;
            lag_one += x * prev;
            crossings += usize::from(x * prev < 0.0);
            prev = x;
        }
        if !power.is_finite() || power <= 0.0 { return false; }
        if frame.len() >= FRAME / 2 {
            let zcr = crossings as f32 / (frame.len() - 1) as f32;
            if !(0.34..=0.66).contains(&zcr) || lag_one.abs() > power * 0.25 {
                return false;
            }
        }
        let mean = power / frame.len() as f32;
        min_power = min_power.min(mean);
        max_power = max_power.max(mean);
    }
    max_power <= min_power * 2.25
}

pub(super) struct WhisperWorker {
    pub mean_probability: Option<f32>,
    child: Child,
    socket: UnixStream,
}

impl Drop for WhisperWorker {
    fn drop(&mut self) {
        let _ = self.socket.shutdown(std::net::Shutdown::Both);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl WhisperWorker {
    pub fn open(binary: &Path, model: &Path) -> Result<Self, String> {
        Self::launch(binary, model).map_err(|_| "本机常驻转写程序启动失败".to_owned())
    }

    fn launch(binary: &Path, model: &Path) -> io::Result<Self> {
        let dir = binary.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let (socket, remote) = UnixStream::pair()?;
        socket.set_write_timeout(Some(Duration::from_secs(3)))?;
        socket.set_read_timeout(Some(Duration::from_secs(25)))?;
        let child = Command::new(binary)
            .arg(model)
            .env("GGML_BACKEND_SEARCH_PATH", dir)
            .env_remove("GGML_BACKEND_PATH")
            .env_remove("DYLD_LIBRARY_PATH")
            .stdin(Stdio::from(OwnedFd::from(remote.try_clone()?)))
            .stdout(Stdio::from(OwnedFd::from(remote)))
            .stderr(Stdio::null())
            .spawn()?;
        let mut worker = Self { child, socket, mean_probability:None };
        let mut hello = [0u8; 4];
        worker.socket.read_exact(&mut hello)?;
        if &hello != b"FW02" {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(worker)
    }

    pub fn decode(&mut self, pcm: &[f32], prompt: &str) -> Result<String, String> {
        self.mean_probability = None;
        if pcm.is_empty() || pcm.len() > MAX_SAMPLES || prompt.len() > MAX_TEXT
            || prompt.as_bytes().contains(&0) || pcm.iter().any(|x| !x.is_finite())
        {
            return Err("无效的本机转写输入".into());
        }
        // Silence can otherwise produce a transcript derived entirely from the prompt.
        if pcm16_silent(pcm) { return Ok(String::new()); }
        let mut request = Vec::with_capacity(8 + prompt.len() + 2 * pcm.len());
        request.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
        request.extend_from_slice(&(prompt.len() as u32).to_le_bytes());
        request.extend_from_slice(prompt.as_bytes());
        for sample in pcm {
            // Match pcm16_wav, including truncation rather than rounding.
            let v = pcm16(*sample);
            request.extend_from_slice(&v.to_le_bytes());
        }
        self.exchange(&request).map_err(|_| {
            // Discard a broken frame. Never return its late answer on the next turn.
            let _ = self.socket.shutdown(std::net::Shutdown::Both);
            let _ = self.child.kill();
            "本机常驻转写超时或中断".to_owned()
        })
    }

    fn exchange(&mut self, data: &[u8]) -> io::Result<String> {
        self.socket.write_all(data)?;
        let mut header = [0; 4];
        self.socket.read_exact(&mut header)?;
        let n = u32::from_le_bytes(header) as usize;
        if n > MAX_TEXT {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut probability = [0u8;4];
        self.socket.read_exact(&mut probability)?;
        let score = f32::from_le_bytes(probability);
        self.mean_probability = (0.0..=1.0).contains(&score).then_some(score);
        let mut bytes = vec![0; n];
        self.socket.read_exact(&mut bytes)?;
        let raw = std::str::from_utf8(&bytes).map_err(|_| io::ErrorKind::InvalidData)?;
        Ok(raw.lines().map(str::trim).filter(|line| {
            !matches!(*line, "" | "[音乐]" | "(音乐)" | "[空白]" | "(空白)" | "[静音]"
                | "[BLANK_AUDIO]" | "[MUSIC]" | "谢谢观看" | "请不吝点赞")
        }).collect::<Vec<_>>().join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_is_exactly_the_pcm16_transport_boundary() {
        assert!(pcm16_silent(&[0., 0.5 / 32767., -0.5 / 32767.]));
        for x in [1. / 32767., -1. / 32767., f32::NAN, f32::INFINITY] {
            assert!(!pcm16_silent(&[0., x, 0.]));
        }
    }

    #[test]
    fn stationary_noise_is_not_a_quiet_speech_gate() {
        let mut seed = 726u32;
        let noise: Vec<_> = (0..16000).map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed as i32 as f32) * 1e-12
        }).collect();
        assert!(stationary_noise(&noise));
        assert!(!stationary_noise(&noise[..7999]));
        assert!(!stationary_noise(&vec![0.; 16000]));
        let mut speech = noise;
        for (i, x) in speech.iter_mut().enumerate().take(7800).skip(3200) {
            *x += 0.002 * (i as f32 * 0.065).sin();
        }
        assert!(!stationary_noise(&speech));
    }
}
