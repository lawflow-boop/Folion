//! A separate, on-demand local decode. No access to arbitrary files, no text
//! from the case or prior turns and no speaker assignment. Results require manual review.
use super::*;

pub(super) static BUSY: Mutex<()> = Mutex::new(());
const EXPIRED: &str = "片段已过期或已停录，请按原笔录核对。";

pub(super) fn run(app: &AppHandle, owner: capture::Owner, id: &str) -> Result<String,String> {
    let _busy = BUSY.try_lock().map_err(|_| "正在重新识别另一段发言，请稍后再试。")?;
    let task = live::current(&owner.task_id)?.ok_or(EXPIRED)?;
    let capture = task.capture.get().ok_or(EXPIRED)?;
    capture.with_clip(&owner,id, |_| ()).ok_or(EXPIRED)?;
    let models = models_asr_dir()?;
    let _lease = model_lease(&models, false)?;
    let (_, model) = pick_active_model(&models).ok_or("未安装本机转写模型")?;
    let (bin, _) = find_asr_binary(app).ok_or("找不到本机转写程序")?;
    let mut worker = whisper_worker::WhisperWorker::open(&bin.with_file_name("folion-whisper"), &model)?;
    retry(capture, &owner, id, |pcm,prompt| worker.decode(pcm,prompt))
}

pub(super) fn retry(capture: &capture::Capture, owner: &capture::Owner, id: &str,
    mut decode: impl FnMut(&[f32], &str) -> Result<String,String>) -> Result<String,String> {
    let pcm = capture.with_clip(owner, id, |s| s.to_vec()).ok_or(EXPIRED)?;
    if whisper_worker::pcm16_silent(&pcm) || whisper_worker::stationary_noise(&pcm) {
        return Err("这段录音没有清晰人声，请回听核对。".into());
    }
    let enhanced = segmenter::enhance_copy(&pcm);
    let signal = turns::prepare(&enhanced,0).ok_or("未检测到人声，请回听核对。")?;
    let input = if signal.len() < 16000 { reconcile::short_input(&signal) } else { signal.into_owned() };
    let mut result = decode(&input, "")?;
    let suspicious = |value: &str| !value.chars().any(char::is_alphanumeric)
        || reconcile::reconcile("",value).review.is_some();
    if suspicious(&result) {
        capture.with_clip(owner,id, |_| ()).ok_or(EXPIRED)?;
        let original = live_recognizer_input(&pcm).ok_or("原声不清，请回听核对。")?;
        let raw = decode(&original,&build_legal_whisper_prompt("","","",""))?;
        if !suspicious(&raw) { result = raw; }
        else { return Err("不同处理方式仍无法确定原话，请回听核对。".into()); }
    }
    if capture.with_clip(owner, id, |_| ()).is_none() { return Err(EXPIRED.into()); }
    if !result.chars().any(char::is_alphanumeric) { return Err("重识别未得到文字，请回听核对。".into()); }
    Ok(result.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn fake_owner() -> capture::Owner {
        capture::Owner {window:"main".into(), task_id:"task".into(), case_id:Some("test".into()),
            proceeding_id:Some("p".into()),session_id:"s".into()}
    }

    #[test]
    fn retry_keeps_the_original_and_discards_late_or_foreign_responses() {
        let owner = fake_owner();
        let c = capture::Capture::new(owner.clone());
        let pcm = (0..7103).map(|i| (i as f32 * 0.13).sin()*0.1).collect::<Vec<_>>();
        let id = c.remember(Instant::now(),pcm.clone()).unwrap();
        let other = capture::Owner { session_id:"other".into(), ..owner.clone() };
        assert!(retry(&c,&other,&id, |_,_|panic!("wrong session")).is_err());
        assert!(retry(&c,&owner,"wrong", |_,_|panic!("wrong clip")).is_err());
        assert_eq!(retry(&c,&owner,&id, |s,_| { assert_eq!(s.len(),16000); Ok("测试".into()) }).unwrap(),"测试");
        assert_eq!(c.with_clip(&owner,&id, |s| s.to_vec()),Some(pcm));
        assert!(retry(&c,&owner,&id, |_,_| { c.close(); Ok("过期".into()) }).is_err());
        assert!(retry(&c,&owner,&id, |_,_|panic!("stopped")).is_err());
    }
}
