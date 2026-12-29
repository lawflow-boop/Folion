"""Replay synthetic Mandarin speech through the native Folion hearing pipeline.

Run with python3 scripts/check_live_asr.py on a Mac with the optional models.
No capture device is opened. No test audio or recognized text enters the case store.
"""
import argparse
import array
import os
import json
import random
from pathlib import Path
from datetime import datetime
import subprocess
import tempfile
import wave


def silence(seconds):
    return array.array("h", [0]) * int(seconds * 16000)


def save(path, pcm):
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(pcm.tobytes())


def speech(root, i, words):
    voice = "Tingting" if i % 2 == 0 else "Eddy (中文（中国大陆）)"
    aiff = root / f"{i}.aiff"
    wav = root / f"{i}.wav"
    subprocess.run(["say", "-v", voice, "-r", "205", "-o", aiff, words], check=True)
    subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav], check=True)
    with wave.open(str(wav)) as inp:
        pcm = array.array("h", inp.readframes(inp.getnframes()))
    indices = [n for n, x in enumerate(pcm) if abs(x) > 160]
    if not indices:
        raise SystemExit(f"语音合成未产生有效采样，检查本机的 {voice} 语音。")
    return pcm[max(0, indices[0] - 320):indices[-1] + 321]


def fixtures(root):
    phrases = [
        "没有。", "不认可。", "请被告说明，是否收到三十万元货款？",
        "没有收到三十万元，只收到十三万元。", "请问原告，是否认可这份证据？",
        "不认可，这份合同没有签字。",
    ]
    xs = [speech(root, i, text) for i, text in enumerate(phrases)]
    for i, pcm in enumerate(xs):
        save(root / f"pad{i}.wav", pcm + silence(max(0, 1 - len(pcm) / 16000)))
    save(root / "test0.wav", xs[0])
    save(root / "test1.wav", silence(2) + xs[1] + silence(6))
    save(root / "test2.wav", silence(.3) + xs[2] + silence(.75) + xs[3] +
         silence(.75) + xs[4] + silence(.75) + xs[5] + silence(.8))
    for gain in [.01, .02]:
        weak = array.array("h", (int(x * gain) for x in xs[3]))
        save(root / f"low{gain}.wav", silence(1) + weak + silence(1))
    save(root / "mixed6.wav", xs[2] + silence(.15) + xs[3] + silence(.5))
    save(root / "mixed7.wav", xs[3] + silence(.15) + xs[4] + silence(.5))
    overlap = array.array("h", ((x + y) // 2 for x, y in zip(xs[2], xs[3])))
    save(root / "mixed8.wav", overlap + silence(.5))
    save(root / "mixed9.wav", xs[2] + xs[3] + silence(.5))


def benchmark_audio(root):
    # A reference is retained only by the scorer. Never pass text to the recognizer.
    refs = []
    cache = {}

    def clip(kind, lines, gap=.8, condition="clean", far=False):
        track = silence(.6)
        turns = []
        for voice, words in lines:
            if (voice, words) not in cache:
                cache[voice, words] = speech(root, 100 + 2 * len(cache) + voice, words)
            pcm = cache[voice, words]
            if kind == "重叠":
                start = 9600
                if not turns:
                    track.extend([0] * len(pcm))
                if start + len(pcm) > len(track):
                    track.extend([0] * (start + len(pcm) - len(track)))
                for j, x in enumerate(pcm):
                    track[start + j] += x // 2
            else:
                if turns:
                    track += silence(gap)
                start = len(track)
                track += pcm
            turns.append(dict(start=start, end=start + len(pcm), voice=voice, text=words))
        track += silence(.85)
        if condition != "clean":
            rng = random.Random(726)
            raw = track
            track = array.array("h")
            for j, x in enumerate(raw):
                if condition == "far":
                    x = .024 * (x + (.44 * raw[j-600] if j >= 600 else 0)
                                + (.23 * raw[j-1440] if j >= 1440 else 0))
                y = x + rng.gauss(0, 24 if condition == "far" else 90)
                track.append(max(-32768, min(32767, round(y))))
        save(root / f"bench{len(refs)}.wav", track)
        refs.append(dict(kind=kind, turns=turns, far=far))

    for i, text in enumerate(["没有。", "不认可。", "认可。", "有异议。", "无异议。", "不同意。"]):
        clip("短答", [(i % 2, text)])
    money = [(0, "请被告说明，是否收到三十万元货款？"), (1, "没有收到三十万元，只收到十三万元。")]
    date = [(0, "付款日期是二〇二五年三月十五日。"), (1, "不是三月十五日，是三月十七日。")]
    clip("金额与否定", money)
    clip("日期与否定", date)
    clip("交替", money + [(0, "请问原告，是否认可这份证据？"), (1, "不认可，这份合同没有签字。")])
    clip("快速换人", money, gap=.12)
    clip("重叠", money)
    clip("背景噪声", money, condition="noise")
    clip("远场原声", money, condition="far")
    clip("远场增强", money, condition="far", far=True)
    return refs


def run_replay(models_dir=None, soak=False, bundle_dir=None, benchmark=False, queue_sim=False, advice=False):
    repo = Path(__file__).resolve().parents[1]
    support = Path.home() / "Library/Application Support"
    default_models = support / "Folion Beta/models/asr"
    models = (models_dir or default_models).expanduser().resolve()
    if (not models_dir or support.resolve() in models.parents) and models != default_models:
        raise SystemExit("应用数据只允许使用 Folion Beta 独立模型目录。")
    names = [
        "ggml-large-v3-turbo-q5_0.bin",
        "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
        *[f"live-zh-v1/{name}" for name in (
            "encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx",
            "tokens.txt", "seg.onnx", "vad.onnx",
        )],
    ]
    for name in names:
        path = models / name
        if path.resolve() != path or not path.is_file():
            raise SystemExit(f"缺少有效的 Beta 本机语音模型文件 {path}")
    env = os.environ.copy()
    if bundle_dir is not None:
        env["FOLION_LIVE_BUNDLE_DIR"] = str(bundle_dir)
    binaries = Path(env.get("FOLION_LIVE_BUNDLE_DIR", repo / "src-tauri/resources/asr")).resolve()
    workers = ["folion-live", "folion-speaker", "folion-whisper", "whisper-cli"]
    if (models / "sensevoice-zh-v1").exists():
        workers.append("folion-sense")
    for name in workers:
        worker = binaries / name
        if worker.is_symlink() or not worker.is_file() or not os.access(worker, os.X_OK):
            raise SystemExit(f"缺少可执行的本机语音程序 {worker}")
    print(f"从 {binaries} 运行合成语音回放", flush=True)
    # Keep fixtures, test HOME and Rust's disposable application support isolated.
    scratch = repo / "tmp"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="folion-live-", dir=scratch) as tmp:
        root = Path(tmp)
        fixtures(root)
        env.update(FOLION_LIVE_FIXTURES=str(root), FOLION_LIVE_MODELS=str(models),
                   FOLION_LIVE_BUNDLE_DIR=str(binaries), TMPDIR=str(root))
        tests = ["local_mic_readback_replay", "local_clip_retry_replay", "live_hearing_replay", "native_models_on_synthetic_pcm", "resident_whisper_isolates_turns"]
        if (models / "overlap-2-v1").exists():
            tests.append("double_speech_replay")
        if advice:
            model = support / "Folion Beta/models/assistant/gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"
            if not model.is_file() or model.is_symlink():
                raise SystemExit("请先在 Folion Beta 的庭审与语音设置中完成 Gemma 模型下载。")
            env["FOLION_GEMMA_TEST_MODEL"] = str(model)
            tests = ["hearing_joint_local_replay"]
        if benchmark:
            references = benchmark_audio(root)
            env["FOLION_BENCH_MODES"] = "".join("1" if r["far"] else "0" for r in references)
            tests.append("live_paced_benchmark")
        if soak:
            tests.append("live_front_soak")
        subprocess.run(["npm", "run", "test:rust", "--", "--", *tests, "--nocapture", "--test-threads=1"],
                       cwd=repo, check=True, env=env)
        for test in tests:
            if not (root / f"{test}.ok").is_file():
                raise SystemExit(f"未执行完整回放测试 {test}")
        if soak:
            summary = json.loads((root / "soak.json").read_text())
            if summary["audio_minutes"] != 120 or summary["all"]["turns"] != 240:
                raise SystemExit("两小时合成回放未完成")
            summary["runtime"] = str(binaries)
            out = scratch / ("hearing-soak-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f") + ".json")
            out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
            print(f"两小时加速回放与按时序推算的排队量已写入 {out}")
        if benchmark:
            from score_hearing import report
            data = dict(references=references, observed=json.loads((root / "observed.json").read_text()),
                        runtime=str(binaries))
            report(data, scratch, queue_sim)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--soak", action="store_true", help="Include accelerated two-hour streaming and resident Whisper replay")
    parser.add_argument("--models-dir", type=Path, help="Use an isolated test model directory")
    parser.add_argument("--benchmark", action="store_true", help="Add paced synthetic Mandarin accuracy and timing measurements")
    parser.add_argument("--queue-sim", action="store_true", help="Simulate dense arrivals from measured service times")
    parser.add_argument("--advice", action="store_true", help="Run one local Gemma suggestion while transcribing four synthetic turns")
    args = parser.parse_args()
    if args.queue_sim and not args.benchmark:
        parser.error("use --queue-sim with --benchmark or rerun score_hearing.py on saved measurements")
    run_replay(args.models_dir, args.soak, benchmark=args.benchmark, queue_sim=args.queue_sim, advice=args.advice)


if __name__ == "__main__":
    main()
