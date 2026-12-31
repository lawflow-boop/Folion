use super::*;
use std::io::Write;
use std::os::unix::net::UnixStream;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{Duration, Instant};

static LIVE: Mutex<Option<Arc<Control>>> = Mutex::new(None);

pub(super) struct Control {
    pub window: String,
    pub id: String,
    pub capture: OnceLock<Arc<capture::Capture>>,
    pub stop: Arc<AtomicBool>,
    pub offline: AtomicBool,
    pub switched: AtomicBool,
    pub released: AtomicBool,
    pub has_local: bool,
}

impl Control {
    fn new(window: String, id: String, local: bool, has_local: bool) -> Self {
        Self {
            window, id, capture: OnceLock::new(), stop: Arc::new(AtomicBool::new(false)),
            offline: AtomicBool::new(local), switched: AtomicBool::new(local),
            released: AtomicBool::new(false), has_local,
        }
    }

    pub fn claim(window: String, id: String, local: bool, has_local: bool) -> Result<Lease, String> {
        let mut slot = LIVE.lock().map_err(|_| "无法核实麦克风状态")?;
        if slot.is_some() { return Err("已有录音任务正在启动或采音，请先停止".into()); }
        let task = Arc::new(Self::new(window, id, local, has_local));
        *slot = Some(task.clone());
        Ok(Lease(task))
    }

    pub fn report(&self, app: &AppHandle, active: &str, message: impl Into<String>) {
        let _ = app.emit("clearfolio://hearing-engine-fallback", HearingEngineFallbackEvent {
            task_id: self.id.clone(), active_engine: active.to_string(), reason: message.into(),
        });
    }

    fn request_local(&self) {
        self.offline.store(true, Ordering::SeqCst);
        if !self.has_local { self.stop.store(true, Ordering::SeqCst); }
    }

    pub fn wants_local(&self) -> bool { self.offline.load(Ordering::SeqCst) }
}

// The lease is moved to the capture thread before acquiring the input device.
// On every early return the stream and device guard are dropped first (LIFO).
pub(super) struct Lease(pub Arc<Control>);
impl Drop for Lease {
    fn drop(&mut self) {
        let mut slot = LIVE.lock().unwrap_or_else(|e| e.into_inner());
        if slot.as_ref().is_some_and(|t| Arc::ptr_eq(t, &self.0)) { *slot = None; }
        if let Some(capture) = self.0.capture.get() { capture.close(); }
        self.0.released.store(true, Ordering::SeqCst);
    }
}

pub(super) fn current(id: &str) -> Result<Option<Arc<Control>>, String> {
    let slot = LIVE.lock().map_err(|_| "无法确认麦克风状态")?;
    match slot.as_ref() {
        Some(t) if t.id != id => Err("录音任务已变化，请核对当前场次".into()),
        task => Ok(task.cloned()),
    }
}

fn wait_for(task: &Control, switching: bool, timeout: Duration) -> Result<(), String> {
    let end = Instant::now() + timeout;
    loop {
        if task.released.load(Ordering::SeqCst) {
            return if switching { Err("未能接续本机转写，采音已停止。请检查本机模型。".into()) } else { Ok(()) };
        }
        if switching && task.switched.load(Ordering::SeqCst) { return Ok(()); }
        if Instant::now() >= end {
            return Err(if switching { "尚未确认切至本机，请检查转写状态或停止采音" }
                else { "尚未确认麦克风已释放，请重试停止" }.into());
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

pub(super) async fn change(task_id: String, switching: bool) -> Result<(), String> {
    let Some(task) = current(&task_id)? else {
        return if switching { Err("当前没有运行中的录音".into()) } else { Ok(()) };
    };
    if switching { task.request_local(); } else { task.stop.store(true, Ordering::SeqCst); }
    tauri::async_runtime::spawn_blocking(move || wait_for(&task, switching, Duration::from_secs(6)))
        .await.map_err(|e| format!("无法确认采音状态：{e}"))?
}

pub(super) fn in_use() -> bool {
    LIVE.lock().map(|slot| slot.is_some()).unwrap_or(true)
}

pub(super) fn shutdown_window(window_label: &str) {
    let task = LIVE.lock().unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .filter(|t| t.window == window_label)
        .cloned();
    if let Some(task) = task {
        task.stop.store(true, Ordering::SeqCst);
        if let Some(capture) = task.capture.get() {
            capture.close();
        }
    }
}

pub(super) fn shutdown_all() {
    let task = LIVE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(task) = task {
        task.stop.store(true, Ordering::SeqCst);
        if let Some(capture) = task.capture.get() {
            capture.close();
        }
    }
}

pub(super) enum CloudEvent { Ready, Failed(String) }

pub(super) struct Bridge {
    child: Option<std::process::Child>,
    pub input: UnixStream,
    pub events: Receiver<CloudEvent>,
    pub ready: bool,
    pub since: Instant,
    pub audio: Arc<Mutex<turns::Window>>,
}

impl Bridge {
    pub fn spawn(cmd: &mut Command) -> Result<(Self, Sender<CloudEvent>, std::process::ChildStdout), String> {
        use std::os::fd::OwnedFd;
        let (input, reader) = UnixStream::pair().map_err(|e| e.to_string())?;
        input.set_write_timeout(Some(Duration::from_millis(250))).map_err(|e| e.to_string())?;
        let mut child = cmd.stdin(Stdio::from(OwnedFd::from(reader)))
            .stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
        let stdout = child.stdout.take().ok_or("无法读取云端转写结果")?;
        let (tx, events) = channel();
        Ok((Self { child: Some(child), input, events, audio: Arc::default(), ready: false, since: Instant::now() }, tx, stdout))
    }

    pub fn send(&mut self, task: &Control, pcm: &[u8]) -> Result<(), String> {
        if task.wants_local() || !self.ready { return Err("已停止向云端推送音频".into()); }
        // Publish timestamps before any callback can race the write.
        self.audio.lock().map_err(|_| "本机分人缓存异常")?.append(pcm);
        self.input.write_all(pcm).map_err(|_| "云端音频发送失败，请核对切换前后的笔录".into())
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        // EOF lets the provider finish the pending sentence. Never wait on
        // network cleanup on the capture thread.
        let _ = self.input.shutdown(std::net::Shutdown::Write);
        if let Some(mut child) = self.child.take() {
            std::thread::spawn(move || {
                let end = Instant::now() + Duration::from_secs(15);
                while matches!(child.try_wait(), Ok(None)) && Instant::now() < end {
                    std::thread::sleep(Duration::from_millis(100));
                }
                if !matches!(child.try_wait(), Ok(Some(_))) {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn stop_waits_for_release_and_only_matches_current_task() {
        let _serial = MIC_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let lease = Control::claim("main".into(), "a".into(), false, true).unwrap();
        let task = lease.0.clone();
        assert!(Control::claim("main".into(), "b".into(), false, true).is_err());
        assert!(current("b").is_err());
        task.stop.store(true, Ordering::SeqCst);
        assert!(wait_for(&task, false, Duration::ZERO).is_err());
        drop(lease);
        assert!(wait_for(&task, false, Duration::ZERO).is_ok());
        assert!(!in_use());
    }

    #[test]
    fn window_destroy_stops_only_matching_capture_and_wipes_replay_clips() {
        let _serial = MIC_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let lease = Control::claim("main".into(), "win-task".into(), true, true).unwrap();
        let task = lease.0.clone();
        let owner = capture::Owner {
            window: "main".into(),
            task_id: "win-task".into(),
            case_id: Some("demo".into()),
            proceeding_id: Some("proc-1".into()),
            session_id: "s1".into(),
        };
        let cap = Arc::new(capture::Capture::new(owner.clone()));
        let clip_id = cap.remember(Instant::now(), vec![0.1; 1600]).unwrap();
        let _ = task.capture.set(cap.clone());

        // Closing a popout reader window must NOT interrupt main window recording.
        shutdown_window("doc-popout-1");
        assert!(!task.stop.load(Ordering::SeqCst));
        assert!(cap.audio(&owner, &clip_id).is_some());

        // Closing the recording owner window immediately stops capture and wipes buffered audio.
        shutdown_window("main");
        assert!(task.stop.load(Ordering::SeqCst));
        assert!(cap.audio(&owner, &clip_id).is_none());
        drop(lease);
    }

    #[test]
    fn a_live_switch_closes_the_pipe_to_new_audio_without_stopping_input() {
        let task = Control::new("main".into(), "a".into(), false, true);
        let (mut pipe, _, mut output) = Bridge::spawn(&mut Command::new("/bin/cat")).unwrap();
        assert!(pipe.send(&task, b"before-ready").is_err());
        pipe.ready = true;
        pipe.send(&task, b"one").unwrap();
        task.request_local();
        assert!(!task.stop.load(Ordering::SeqCst));
        assert!(pipe.send(&task, b"two").is_err());
        assert!(wait_for(&task, true, Duration::ZERO).is_err());
        drop(pipe);
        task.switched.store(true, Ordering::SeqCst);
        assert!(wait_for(&task, true, Duration::ZERO).is_ok());
        let mut bytes = Vec::new();
        output.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"one");
    }

    #[test]
    fn unavailable_local_model_stops_capture() {
        let task = Control::new("main".into(), "a".into(), false, false);
        task.request_local();
        assert!(task.wants_local() && task.stop.load(Ordering::SeqCst));
        assert!(wait_for(&task, true, Duration::ZERO).is_err());
    }
}
