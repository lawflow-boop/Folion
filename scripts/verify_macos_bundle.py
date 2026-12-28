"""Verify the signed macOS application before packaging or distributing a release."""
from pathlib import Path
import json
import plistlib
import subprocess
import sys


def verify(app: Path):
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
    print(info["CFBundleIdentifier"], info["CFBundleShortVersionString"], "signature and audio input verified")


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
