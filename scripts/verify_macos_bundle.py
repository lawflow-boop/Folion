"""Verify the signed macOS application before packaging or distributing a release."""
from pathlib import Path
import json
import math
import struct
import plistlib
import subprocess
import argparse


def verify(app: Path, speaker_model=None, *, live=False, models_dir=None, soak=False, benchmark=False, queue_sim=False):
    config = json.loads((Path(__file__).resolve().parents[1] / "src-tauri/tauri.conf.json").read_text())
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if not info.get("NSMicrophoneUsageDescription", "").strip():
        raise SystemExit("Missing microphone purpose string")
    signed = subprocess.check_output(["codesign", "-d", "--entitlements", "-", "--xml", str(app)])
    if not signed or plistlib.loads(signed).get("com.apple.security.device.audio-input") is not True:
        raise SystemExit("Missing signed Audio Input entitlement")
    if (info["CFBundleIdentifier"], info["CFBundleShortVersionString"]) != (config["identifier"], config["version"]):
        raise SystemExit("Bundle identifier or version does not match the release")
    worker = app / "Contents/Resources/resources/asr/folion-speaker"
    if not worker.is_file():
        raise SystemExit("Missing local speaker encoder")
    runtime = worker.parent.resolve()
    if app.resolve() not in runtime.parents:
        raise SystemExit("ASR runtime is outside the signed bundle")
    for binary in ("folion-live", "folion-speaker", "folion-sense", "folion-separate", "folion-whisper", "whisper-cli"):
        if not (runtime / binary).is_file():
            raise SystemExit(f"Missing bundled ASR worker {binary}")
        if str(Path.home()).encode() in (runtime / binary).read_bytes():
            raise SystemExit(f"Local home directory present in {binary}")
    for item in sorted(runtime.iterdir()):
        if not item.is_file():
            continue
        subprocess.run(["codesign", "--verify", "--strict", str(item)], check=True)
        links = subprocess.check_output(["otool", "-L", str(item)], text=True)
        entries = [line.split(" (compatibility")[0].strip() for line in links.splitlines()[1:]]
        for entry in entries:
            if entry.startswith(("/opt/homebrew/", "/usr/local/")):
                raise SystemExit(f"Unbundled host dependency {entry} in {item.name}")
            if entry.startswith("@loader_path/"):
                dep = runtime / entry.removeprefix("@loader_path/")
                if not dep.is_file():
                    raise SystemExit(f"Missing bundled @loader_path dependency {dep.name} for {item.name}")
    if speaker_model:
        # Exercise the shipped executable and its packaged libraries without mic access.
        samples = [0.15 * math.sin(i*0.13) for i in range(16000)]
        frame = struct.pack("<II16000f", 16000, len(samples), *samples)
        result = subprocess.run([str(worker), str(speaker_model)], input=frame*2,
                                capture_output=True, check=True, timeout=15)
        dim, = struct.unpack_from("<I", result.stdout)
        if not 128 <= dim <= 4096 or len(result.stdout) != 8*(dim+1):
            raise SystemExit("Invalid speaker encoder output")
        for pos in (0, 4*(dim+1)):
            vector = struct.unpack_from(f"<{dim}f", result.stdout, pos+4)
            if not all(math.isfinite(x) for x in vector) or not any(vector):
                raise SystemExit("Invalid speaker embedding")
        print("Bundled speaker model inference verified", dim)
    elif subprocess.run([str(worker)], capture_output=True, timeout=10).returncode != 2:
        raise SystemExit("Speaker worker could not start")
    if live:
        # Load only workers and dynamic libraries from the signed application.
        from check_live_asr import run_replay
        sense_links = subprocess.check_output(["otool", "-L", str(runtime / "folion-sense")], text=True)
        if "@loader_path/libsherpa-onnx-c-api.dylib" not in sense_links:
            raise SystemExit("SenseVoice worker must load the bundled sherpa-onnx library")
        links = subprocess.check_output(["otool", "-L", str(runtime / "folion-whisper")], text=True)
        linked = {line.split(" (compatibility")[0].strip() for line in links.splitlines()[1:]}
        required = {"@loader_path/libwhisper.1.dylib", "@loader_path/libggml.1.dylib"}
        if not required <= linked or any(name.startswith("/opt/homebrew/") for name in linked):
            raise SystemExit("Whisper worker must load the bundled libraries")
        run_replay(models_dir, soak, runtime, benchmark=benchmark, queue_sim=queue_sim)
        print("Bundled local speech and speaker inference verified")
    print(info["CFBundleIdentifier"], info["CFBundleShortVersionString"], "signature and audio input verified")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("speaker_model", nargs="?", type=Path)
    parser.add_argument("--live", action="store_true", help="Run synthetic speech through the signed ASR workers")
    parser.add_argument("--models-dir", type=Path, help="Use an isolated test model directory for --live")
    parser.add_argument("--soak", action="store_true", help="Include accelerated two-hour replay with --live")
    parser.add_argument("--benchmark", action="store_true", help="Include paced measurements using signed workers")
    parser.add_argument("--queue-sim", action="store_true", help="Simulate dense arrivals from the paced measurements")
    args = parser.parse_args()
    if (args.models_dir or args.soak or args.benchmark) and not args.live:
        parser.error("--models-dir, --benchmark and --soak require --live")
    if args.queue_sim and not args.benchmark:
        parser.error("--queue-sim requires --benchmark")
    verify(args.app, args.speaker_model, live=args.live, models_dir=args.models_dir, soak=args.soak,
           benchmark=args.benchmark, queue_sim=args.queue_sim)
