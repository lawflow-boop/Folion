"""Verify the signed macOS application before packaging or distributing a release."""
from pathlib import Path
import json
import math
import struct
import plistlib
import subprocess
import sys


def verify(app: Path, speaker_model=None):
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
    subprocess.run(["codesign", "--verify", "--strict", str(worker)], check=True)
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
    print(info["CFBundleIdentifier"], info["CFBundleShortVersionString"], "signature and audio input verified")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else None)
