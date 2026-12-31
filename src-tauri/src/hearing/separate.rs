//! On-demand local replay only. Neither output is an identified speaker.
//! Keep the original mixture available even when the checks pass.
use std::io::{self, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const RATE: usize = 16_000;
const UNCLEAR: &str = "两路声音无法可靠区分，请回听原始录音";

pub(super) fn separate(binary: &Path, model: &Path, pcm: &[f32]) -> Result<[Vec<f32>; 2], String> {
    if !(6400..=13 * RATE).contains(&pcm.len()) || pcm.iter().any(|x| !x.is_finite()) {
        return Err("请使用 0.4 至 13 秒的有效重叠语音片段".into());
    }
    if energy(pcm) < pcm.len() as f64 * 0.0001_f64.powi(2) {
        return Err(UNCLEAR.into());
    }
    let peak = pcm.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
    if !peak.is_finite() || peak == 0.0 {
        return Err(UNCLEAR.into());
    }
    let normalized: std::borrow::Cow<'_, [f32]> = if peak > 1.0 {
        std::borrow::Cow::Owned(pcm.iter().map(|&v| v / peak).collect())
    } else {
        std::borrow::Cow::Borrowed(pcm)
    };
    let tracks = decode(binary, model, &normalized)
        .map_err(|_| "本机语音分离失败或超时，请回听原始录音".to_owned())?;
    validate(&normalized, tracks).ok_or_else(|| UNCLEAR.to_owned())
}

struct Worker(Child);

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn remaining(until: Instant) -> io::Result<Duration> {
    until.checked_duration_since(Instant::now())
        .filter(|t| !t.is_zero()).ok_or_else(|| io::ErrorKind::TimedOut.into())
}

fn decode(binary: &Path, model: &Path, pcm: &[f32]) -> io::Result<[Vec<f32>; 2]> {
    let (mut socket, remote) = UnixStream::pair()?;
    let mut worker = Worker(Command::new(binary).arg(model)
        .env_remove("DYLD_LIBRARY_PATH")
        .stdin(Stdio::from(OwnedFd::from(remote.try_clone()?)))
        .stdout(Stdio::from(OwnedFd::from(remote)))
        .stderr(Stdio::null())
        .spawn()?);
    let until = Instant::now() + Duration::from_secs(12);
    let mut request = Vec::with_capacity(4 + pcm.len() * 4);
    request.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    for sample in pcm { request.extend_from_slice(&sample.to_le_bytes()); }
    socket.set_write_timeout(Some(Duration::from_secs(3)))?;
    socket.write_all(&request)?;
    // Read an exact, input-bounded size. Never allocate from a worker-supplied length.
    let mut response = vec![0u8; 4 + pcm.len() * 8];
    socket.set_read_timeout(Some(remaining(until)?))?;
    socket.read_exact(&mut response)?;
    if response[..4] != request[..4] { return Err(io::ErrorKind::InvalidData.into()); }
    loop {
        if let Some(status) = worker.0.try_wait()? {
            if !status.success() { return Err(io::ErrorKind::InvalidData.into()); }
            break;
        }
        std::thread::sleep(remaining(until)?.min(Duration::from_millis(5)));
    }
    let track = |bytes: &[u8]| bytes.chunks_exact(4)
        .map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect::<Vec<_>>();
    let (a, b) = response[4..].split_at(pcm.len() * 4);
    Ok([track(a), track(b)])
}

fn dot(a: &[f32], b: &[f32]) -> f64 {
    a.iter().zip(b).map(|(&x, &y)| f64::from(x) * f64::from(y)).sum()
}
fn energy(x: &[f32]) -> f64 { dot(x, x) }

fn validate(mix: &[f32], [mut a, mut b]: [Vec<f32>; 2]) -> Option<[Vec<f32>; 2]> {
    if a.len() != mix.len() || b.len() != mix.len() || mix.is_empty()
        || a.iter().chain(&b).chain(mix).any(|x| !x.is_finite()) { return None; }
    let (xx, aa, bb) = (energy(mix), energy(&a), energy(&b));
    let (ab, xa, xb) = (dot(&a, &b), dot(mix, &a), dot(mix, &b));
    if xx <= 0. || aa <= 0. || bb <= 0. || ab.abs() > 0.08 * (aa * bb).sqrt() { return None; }

    // Conv-TasNet is scale invariant: outputs can have arbitrarily large
    // amplitude and opposite polarity. Project both together onto the input.
    let det = aa * bb - ab * ab;
    let ga = (xa * bb - xb * ab) / det;
    let gb = (xb * aa - xa * ab) / det;
    let (pa, pb) = (aa * ga * ga, bb * gb * gb);
    if ga * xa + gb * xb < 0.85 * xx || pa.min(pb) < 0.15_f64.powi(2) * pa.max(pb) {
        return None;
    }
    for v in &mut a { *v = (f64::from(*v) * ga) as f32; }
    for v in &mut b { *v = (f64::from(*v) * gb) as f32; }

    // Require sustained simultaneous activity and reject local copies even
    // when opposing phases cancel over the entire recording.
    const FRAME: usize = RATE / 50;
    let threshold = xx / mix.len() as f64 * FRAME as f64 * 0.08_f64.powi(2);
    let mut correlations = vec![];
    for (x, y) in a.chunks_exact(FRAME).zip(b.chunks_exact(FRAME)) {
        let (u, v) = (energy(x), energy(y));
        if u.min(v) > threshold {
            correlations.push(dot(x, y).abs() / (u * v).sqrt());
        }
    }
    let mid = correlations.len() / 2;
    if correlations.len() < 10 || *correlations.select_nth_unstable_by(mid, f64::total_cmp).1 > 0.20 {
        return None;
    }
    let peak = a.iter().chain(&b).fold(0.0_f32, |m, v| m.max(v.abs()));
    if !peak.is_finite() || peak == 0. { return None; }
    if peak > 0.95 {
        for v in a.iter_mut().chain(&mut b) { *v *= 0.95 / peak; }
    }
    Some([a, b])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tones() -> [Vec<f32>; 2] {
        [250., 600.].map(|frequency| (0..RATE).map(|i|
            (std::f32::consts::TAU * frequency * i as f32 / RATE as f32).sin() * 0.2
        ).collect())
    }

    #[test]
    fn corrects_scale_and_polarity_without_padding_or_clipping() {
        let [a,b] = tones();
        let mix = a.iter().zip(&b).map(|(x,y)| x+y).collect::<Vec<_>>();
        let [left,right] = validate(&mix, [
            a.iter().map(|v| -450000. * v).collect(), b.iter().map(|v| 210000. * v).collect()
        ]).unwrap();
        assert_eq!((left.len(),right.len()),(mix.len(),mix.len()));
        assert!(left.iter().zip(a).all(|(x,y)| (x-y).abs()<1e-5));
        assert!(right.iter().zip(b).all(|(x,y)| (x-y).abs()<1e-5));
    }

    #[test]
    fn rejects_collapsed_inactive_and_corrupt_tracks() {
        let [a,b] = tones();
        assert!(validate(&a,[a.clone(),a.clone()]).is_none());
        assert!(validate(&a,[a.clone(),vec![0.;RATE]]).is_none());
        assert!(validate(&a,[a.clone(),vec![f32::NAN;RATE]]).is_none());
        assert!(validate(&a,[a.clone(),b[..100].to_vec()]).is_none());
        let weak = b.iter().map(|x| x * 0.01).collect::<Vec<_>>();
        let mix = a.iter().zip(&weak).map(|(x,y)| x+y).collect::<Vec<_>>();
        assert!(validate(&mix,[a,weak]).is_none());
    }

    #[test]
    fn invalid_length_and_silence_never_launch_a_worker() {
        let bad = Path::new("/unavailable");
        for pcm in [vec![0.; RATE], vec![0.1; 13 * RATE + 1], vec![f32::NAN; RATE]] {
            assert!(separate(bad,bad,&pcm).is_err());
        }
        // Over-unity finite CoreAudio F32 peaks (> 1.0) must be normalized rather than rejected as invalid length.
        let over_unity: Vec<f32> = (0..RATE)
            .map(|i| (std::f32::consts::TAU * 300. * i as f32 / RATE as f32).sin() * 1.15)
            .collect();
        let err = separate(bad, bad, &over_unity).unwrap_err();
        assert!(
            !err.contains("0.4 至 13 秒"),
            "valid-duration over-unity signal must not be rejected by amplitude gate: {err}"
        );

        let [a, b] = tones();
        let hot_mix: Vec<f32> = a.iter().zip(&b).map(|(x, y)| (x + y) * 3.2).collect();
        let peak = hot_mix.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
        assert!(peak > 1.0);
        let norm_mix: Vec<f32> = hot_mix.iter().map(|v| v / peak).collect();
        let separated = validate(&norm_mix, [a, b]).expect("scaled over-unity mixture should validate");
        assert!(separated.iter().flatten().all(|v| v.abs() <= 0.9501));
    }
}
