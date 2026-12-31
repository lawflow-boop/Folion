//! Level-only check and separately requested offline readback. No files,
//! external service, voiceprint enrollment or case transcription events.
use super::*;

fn sample(
    selected: Option<&str>,
    seconds: u64,
    cancel: &ShortMicCancel,
) -> Result<(String, Vec<f32>), String> {
    if cancel.stopped() {
        return Err("已停止麦克风试音".into());
    }
    let _guard = MIC_DEVICE.try_lock().map_err(|_| "麦克风正在使用中，请稍后试音")?;
    let buffer = Arc::new(Mutex::new(Vec::new()));
    let failed = Arc::new(AtomicBool::new(false));
    let (stream, rate, device) = build_cpal_mono_stream_with_watchdog(
        buffer.clone(),
        Arc::default(),
        failed.clone(),
        Arc::default(),
        selected,
    )?;
    let completed = cancel.wait_ms(seconds * 1000);
    drop(stream);
    if !completed {
        return Err("已停止麦克风试音".into());
    }
    let samples = buffer.lock().map_err(|_| "试音数据读取失败")?;
    if failed.load(Ordering::SeqCst) || samples.len() < (seconds as usize - 1) * rate as usize {
        return Err(format!("{device} 采音中断，请检查设备连接并重试。"));
    }
    Ok((device, resample_to_16k(&samples, rate)))
}

pub(super) fn run(selected: Option<&str>, cancel: &ShortMicCancel) -> Result<String, String> {
    let (device, pcm) = sample(selected, 5, cancel)?;
    Ok(format!("{device} · {}", diagnose(&pcm)))
}

pub(super) fn readback(
    app: &AppHandle,
    selected: Option<&str>,
    far: bool,
    cancel: &ShortMicCancel,
) -> Result<String, String> {
    let models = models_asr_dir()?;
    let _lease = model_lease(&models, false)?;
    let model = pick_active_model(&models)
        .ok_or("请先在庭审与语音设置中安装 Whisper")?
        .1;
    let (bin, _) = find_asr_binary(app).ok_or("找不到内置本机转写程序")?;
    let runtime = bin.parent().ok_or("本机转写目录不可用")?;
    let (device, pcm) = sample(selected, 8, cancel)?;
    let summary = diagnose(&pcm);
    let result = transcribe(runtime, &models, &model, pcm, far)?;
    Ok(format!("{device} · {summary}\n{result}"))
}

// The test reference is deliberately absent from the decoder prompt.
pub(super) fn transcribe(runtime:&Path,models:&Path,model:&Path,pcm:Vec<f32>,far:bool)->Result<String,String> {
    use std::time::Instant;
    if pcm.len()<16000 || pcm.len()>160000 || whisper_worker::pcm16_silent(&pcm)
        || whisper_worker::stationary_noise(&pcm) || turns::level(&pcm)<0.0001 {
        return Ok("没有检测到可辨人声，请调整麦克风后重试。".into());
    }
    let began=Instant::now();
    let mut whisper=whisper_worker::WhisperWorker::open(&runtime.join("folion-whisper"),model)?;
    let mut live=sherpa::Engine::open(&runtime.join("folion-live"),&models.join(pack::ID),None).ok();
    let mut check=mandarin::Check::open(runtime,models).unwrap_or_default();
    let loaded=began.elapsed();
    let start=Instant::now();
    let enhanced=far.then(||segmenter::enhance_copy(&pcm));
    let audio=enhanced.as_deref().unwrap_or(&pcm);
    let draft=live.as_mut().map(|engine|engine.decode(audio,true)).unwrap_or_default();
    let seg=segmenter::Segment { samples:pcm, enhanced, short:false, detected_speech:true, forced_continuation:false,
        draft, review:None, offset_from_end_ms:0 };
    let text=whisper.decode(&seg.whisper_input(),&build_legal_whisper_prompt("","","",""))?;
    let result=check.evaluate(&seg,&text,whisper.mean_probability);
    let elapsed=start.elapsed();
    let check_text=if result.text.is_empty() { "未识别出文字" }
        else if reconcile::equivalent(&result.text,"没有收到三十万元，只收到十三万元。") { "主稿与试读句相符" }
        else { "主稿与试读句有差异，请核对否定词和金额" };
    let slow=if elapsed.as_secs_f32()>3.0 {" · 处理较慢，建议关闭高负载应用"} else {""};
    let note=result.review.map(|r|format!(" · {r}")).unwrap_or_default();
    let primary:String=result.text.chars().take(100).collect();
    Ok(format!("试读识别「{primary}」 · {check_text}{note}\n模型准备 {:.1} 秒 · 整段离线处理 {:.1} 秒{slow}",
        loaded.as_secs_f32(),elapsed.as_secs_f32()))
}


fn diagnose(pcm: &[f32]) -> String {
    if pcm.len() < 32_000 { return "采音时间不足，请重新试音。".into(); }
    let percentile = |portion: &[f32], p: usize| {
        let mut rms: Vec<_> = portion.chunks(320).map(rms_energy).collect();
        rms.sort_unstable_by(f32::total_cmp);
        rms[(rms.len() - 1) * p / 100]
    };
    let background = percentile(&pcm[3200..14400], 50).max(0.000001);
    let voice = percentile(&pcm[16000..], 95);
    let difference = 20. * (voice.max(0.000001) / background).log10();
    let hint = if pcm.iter().filter(|s| s.abs() >= 0.995).count() > pcm.len() / 1000 {
        "有削波，声音可能失真，请降低输入音量。"
    } else if voice < 0.0006 {
        "输入声音过小，请检查静音状态或改用更近的麦克风。"
    } else if difference < 8. {
        "说话和背景音量接近，请换一个更安静的位置或靠近麦克风。"
    } else if voice < 0.004 {
        "声音偏小，建议靠近麦克风或适当提高输入音量。"
    } else {
        "输入音量合适。"
    };
    format!("{hint} 说话时段与背景相差约 {difference:.0} dB。")
}

#[test]
fn distinguishes_weak_noisy_and_clipped_input() {
    for (floor, speech, expected) in [
        (0., 0., "过小"), (0.0001, 0.002, "偏小"), (0.012, 0.014, "接近"),
        (0.001, 0.08, "合适"), (0.001, 1., "削波"),
    ] {
        let mut samples = vec![floor; 16000];
        samples.extend(vec![speech; 64000]);
        assert!(diagnose(&samples).contains(expected));
    }
}
