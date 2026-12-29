//! Private, unprompted Mandarin candidate. The recording owns the worker.
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const MAX_SAMPLES: usize = 30 * 16_000;
const MAX_REPLY: usize = 65_536;

pub(super) struct SenseWorker {
    child: Child,
    socket: UnixStream,
}

impl Drop for SenseWorker {
    fn drop(&mut self) {
        let _ = self.socket.shutdown(std::net::Shutdown::Both);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    deadline.checked_duration_since(Instant::now())
        .filter(|t| !t.is_zero()).ok_or_else(|| ErrorKind::TimedOut.into())
}

fn receive(socket: &mut UnixStream, mut buf: &mut [u8], deadline: Instant) -> io::Result<()> {
    while !buf.is_empty() {
        socket.set_read_timeout(Some(remaining(deadline)?))?;
        let n = socket.read(buf)?;
        if n == 0 { return Err(ErrorKind::UnexpectedEof.into()); }
        buf = &mut buf[n..];
    }
    Ok(())
}

impl SenseWorker {
    pub fn open(binary: &Path, model: &Path, tokens: &Path) -> Result<Self, String> {
        Self::launch(binary, model, tokens).map_err(|_| "本机中文复核程序启动失败".into())
    }

    fn launch(binary: &Path, model: &Path, tokens: &Path) -> io::Result<Self> {
        let (socket, remote) = UnixStream::pair()?;
        let child = Command::new(binary)
            .arg(model)
            .arg(tokens)
            .env_remove("DYLD_LIBRARY_PATH")
            .stdin(Stdio::from(OwnedFd::from(remote.try_clone()?)))
            .stdout(Stdio::from(OwnedFd::from(remote)))
            .stderr(Stdio::null())
            .spawn()?;
        let mut worker = Self { child, socket };
        let mut hello = [0; 4];
        receive(&mut worker.socket, &mut hello, Instant::now() + Duration::from_secs(15))?;
        if &hello != b"FS01" { return Err(ErrorKind::InvalidData.into()); }
        Ok(worker)
    }

    pub fn decode(&mut self, pcm: &[f32]) -> Result<String, String> {
        if pcm.is_empty() || pcm.len() > MAX_SAMPLES || pcm.iter().any(|x| !x.is_finite()) {
            return Err("无效的中文复核音频".into());
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut request = Vec::with_capacity(4 + pcm.len() * 4);
        request.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
        for x in pcm { request.extend_from_slice(&x.to_le_bytes()); }
        self.exchange(&request, deadline).map_err(|_| {
            // A partial reply must never be attributed to another utterance.
            let _ = self.socket.shutdown(std::net::Shutdown::Both);
            let _ = self.child.kill();
            "本机中文复核超时或中断".to_owned()
        })
    }

    fn exchange(&mut self, mut bytes: &[u8], deadline: Instant) -> io::Result<String> {
        while !bytes.is_empty() {
            self.socket.set_write_timeout(Some(remaining(deadline)?))?;
            let n = self.socket.write(bytes)?;
            if n == 0 { return Err(ErrorKind::WriteZero.into()); }
            bytes = &bytes[n..];
        }
        let mut header = [0; 4];
        receive(&mut self.socket, &mut header, deadline)?;
        let len = u32::from_le_bytes(header) as usize;
        if len > MAX_REPLY { return Err(ErrorKind::InvalidData.into()); }
        let mut payload = vec![0; len];
        receive(&mut self.socket, &mut payload, deadline)?;
        let text = std::str::from_utf8(&payload).map_err(|_| ErrorKind::InvalidData)?;
        Ok(text.trim().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replies_cannot_outlive_a_turn_or_end_mid_frame() {
        let (mut socket, mut other) = UnixStream::pair().unwrap();
        let mut out = [0; 4];
        assert_eq!(receive(&mut socket, &mut out, Instant::now()).unwrap_err().kind(), ErrorKind::TimedOut);
        other.write_all(b"FS").unwrap();
        // A fully closed macOS socket can reject SO_RCVTIMEO with EINVAL.
        // Half-close to test a truncated reply independently of that error.
        other.shutdown(std::net::Shutdown::Write).unwrap();
        assert_eq!(receive(&mut socket, &mut out, Instant::now() + Duration::from_secs(1))
            .unwrap_err().kind(), ErrorKind::UnexpectedEof);
    }
}
