//! Local streaming recognizer. Only helper processes link to the native
//! libraries. The GUI sends bounded PCM frames over a private socket pair.
use std::cell::{Cell, RefCell};
use std::io::{self, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

const RATE: usize = 16_000;
const SPEECH: u32 = 1;
const RESET: u32 = 2;
const DECODE: u32 = 3;
const FINISH: u32 = 4;
const TURNS: u32 = 5;

struct Worker {
    child: Child,
    pipe: UnixStream,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.pipe.shutdown(std::net::Shutdown::Both);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Worker {
    fn launch(binary: &Path, pack: &Path, speaker: Option<&Path>) -> io::Result<(Self, bool)> {
        let (pipe, remote) = UnixStream::pair()?;
        pipe.set_write_timeout(Some(Duration::from_secs(3)))?;
        // Cold initialization can exceed 10s under load. Capture continues on
        // another thread with a 30s bound. Reserve time to drain that queue.
        pipe.set_read_timeout(Some(Duration::from_secs(20)))?;
        let mut cmd = Command::new(binary);
        for file in ["encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx", "tokens.txt", "vad.onnx"] {
            cmd.arg(pack.join(file));
        }
        if let Some(model) = speaker {
            cmd.arg(pack.join("seg.onnx")).arg(model);
        }
        let child = cmd
            .env_remove("DYLD_LIBRARY_PATH")
            .stdin(Stdio::from(OwnedFd::from(remote.try_clone()?)))
            .stdout(Stdio::from(OwnedFd::from(remote)))
            .stderr(Stdio::null())
            .spawn()?;
        // Release the parent's copies of the child's socket before the first read.
        drop(cmd);
        let mut worker = Self { child, pipe };
        let mut hello = [0; 5];
        worker.pipe.read_exact(&mut hello)?;
        if &hello[..4] != b"FLV1" || hello[4] > 1 || (hello[4] == 1 && speaker.is_none()) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        worker.pipe.set_read_timeout(Some(Duration::from_secs(3)))?;
        Ok((worker, hello[4] == 1))
    }

    fn exchange(&mut self, op: u32, samples: &[f32]) -> io::Result<Vec<u8>> {
        if samples.len() > RATE * 30 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut request = Vec::with_capacity(8 + 4 * samples.len());
        request.extend_from_slice(&op.to_le_bytes());
        request.extend_from_slice(&(samples.len() as u32).to_le_bytes());
        for sample in samples {
            request.extend_from_slice(&sample.to_le_bytes());
        }
        self.pipe.write_all(&request)?;
        let mut header = [0; 8];
        self.pipe.read_exact(&mut header)?;
        let len = u32::from_le_bytes(header[4..].try_into().unwrap()) as usize;
        if header[..4] != op.to_le_bytes() || len > 65536
            || (op == SPEECH && len != 1)
            || (op == RESET && len != 0)
            || (op == TURNS && len % 16 != 0)
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut data = vec![0; len];
        self.pipe.read_exact(&mut data)?;
        if (op == SPEECH && data[0] > 1)
            || (matches!(op, DECODE | FINISH) && std::str::from_utf8(&data).is_err())
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(data)
    }
}

pub(super) struct Engine {
    worker: RefCell<Option<Worker>>,
    diarization: bool,
    binary: PathBuf,
    pack: PathBuf,
    // Replay only the unfinished Zipformer turn after a failed exchange.
    prefix: Vec<f32>,
    restarted: Cell<bool>,
    retry_after: Cell<Option<std::time::Instant>>,
    speaker_source: Option<(PathBuf, PathBuf)>,
}

impl Engine {
    pub fn open(lib: &Path, pack: &Path, speaker: Option<&Path>) -> Result<Self, String> {
        super::pack::verify(pack)?;
        let (worker, diarization) = Worker::launch(lib, pack, speaker)
            .map_err(|e| match e.kind() {
                io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => "实时语音模型加载超时",
                io::ErrorKind::NotFound => "未找到本机实时语音程序",
                io::ErrorKind::InvalidData => "实时语音程序版本不匹配",
                _ => "实时语音程序启动失败，请检查本机语音包与程序版本",
            })?;
        let speaker_source = speaker
            .map(|model| (model.to_owned(), lib.with_file_name("folion-speaker")));
        Ok(Self {
            worker: RefCell::new(Some(worker)), diarization, speaker_source,
            binary: lib.to_owned(), pack: pack.to_owned(), prefix: Vec::new(),
            restarted: Cell::new(false), retry_after: Cell::new(None),
        })
    }

    // Failed operations have no side effects outside their child process.
    // A fresh decoder receives the full, as yet uncommitted prefix exactly once.
    fn recover(&self, op: u32, samples: &[f32]) -> io::Result<(Worker, Vec<u8>)> {
        let now = std::time::Instant::now();
        if self.retry_after.get().is_some_and(|end| now < end) {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        self.retry_after.set(Some(now + Duration::from_secs(60)));
        super::pack::verify(&self.pack).map_err(|_| io::ErrorKind::InvalidData)?;
        let speaker = self.speaker_source.as_ref().map(|v| v.0.as_path());
        let (mut worker, diarization) = Worker::launch(&self.binary, &self.pack, speaker)?;
        if diarization != self.diarization { return Err(io::ErrorKind::InvalidData.into()); }
        if !self.prefix.is_empty() && op != RESET {
            worker.exchange(DECODE, &self.prefix)?;
        }
        let reply = worker.exchange(op, samples)?;
        Ok((worker, reply))
    }

    fn request(&self, op: u32, samples: &[f32]) -> Vec<u8> {
        let mut state = self.worker.borrow_mut();
        let Some(worker) = state.as_mut() else { return Vec::new() };
        match worker.exchange(op, samples) {
            Ok(reply) => return reply,
            Err(e) => eprintln!("Local speech worker: op={op}, error={:?}", e.kind()),
        }
        *state = None;
        match self.recover(op, samples) {
            Ok((worker, reply)) => {
                *state = Some(worker);
                self.restarted.set(true);
                reply
            }
            Err(e) => {
                eprintln!("Local speech recovery failed: {:?}", e.kind());
                Vec::new()
            }
        }
    }

    pub fn take_restart(&self) -> bool { self.restarted.replace(false) }

    pub fn healthy(&self) -> bool {
        // An EOF or failed write on the next request is recoverable. Only a
        // failed retry permanently disables this engine for the current session.
        self.worker.borrow().is_some()
    }

    #[cfg(test)]
    pub fn interrupt_for_test(&self) {
        let mut state = self.worker.borrow_mut();
        let child = &mut state.as_mut().unwrap().child;
        child.kill().unwrap();
        child.wait().unwrap();
    }

    pub fn has_speakers(&self) -> bool {
        self.diarization && self.healthy()
    }

    pub fn embedding(&self, pcm: &[f32]) -> Option<Vec<f32>> {
        let (model, binary) = self.speaker_source.as_ref()?;
        if pcm.len() < RATE / 3 { return None; }
        super::neural_embedding(model, binary, pcm, RATE as u32)
    }

    pub fn speech(&mut self, frame: &[f32]) -> bool {
        !frame.is_empty() && self.request(SPEECH, frame) == [1]
    }

    pub fn reset_vad(&mut self) {
        self.request(RESET, &[]);
    }

    pub fn decode(&mut self, samples: &[f32], finish: bool) -> String {
        let data = self.request(if finish { FINISH } else { DECODE }, samples);
        if finish || !self.healthy() {
            self.prefix = Vec::new();
        } else {
            self.prefix.extend_from_slice(samples);
        }
        String::from_utf8(data).unwrap_or_default().trim().to_owned()
    }

    pub fn turns(&self, samples: &[f32]) -> Vec<(usize, usize, i32)> {
        if !self.has_speakers() || samples.len() < RATE {
            return Vec::new();
        }
        // SherpaOnnxOfflineSpeakerDiarizationSegment: seconds, seconds,
        // local speaker index, confidence. Never treat the index as a role.
        self.request(TURNS, samples).chunks_exact(16).filter_map(|row| {
            let start = f32::from_le_bytes(row[0..4].try_into().unwrap());
            let end = f32::from_le_bytes(row[4..8].try_into().unwrap());
            let id = i32::from_le_bytes(row[8..12].try_into().unwrap());
            if !start.is_finite() || !end.is_finite() || start < 0.0 { return None; }
            let a = (start * RATE as f32) as usize;
            let b = ((end * RATE as f32) as usize).min(samples.len());
            (a < b).then_some((a, b, id))
        }).collect()
    }
}
