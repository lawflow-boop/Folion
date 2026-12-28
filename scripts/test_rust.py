"""Run Cargo tests with a disposable home and temporary directory per invocation."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    env = os.environ.copy()
    # with-rust.sh has already located the toolchain. Preserve its normal caches.
    env.setdefault("CARGO_HOME", str(Path.home() / ".cargo"))
    env.setdefault("RUSTUP_HOME", str(Path.home() / ".rustup"))
    with tempfile.TemporaryDirectory(prefix="folion-rust-") as sandbox:
        home = Path(sandbox) / "home"
        home.mkdir()
        env.update(HOME=str(home), TMPDIR=sandbox, TMP=sandbox, TEMP=sandbox)
        command = ["cargo", "test", "--manifest-path", "src-tauri/Cargo.toml"]
        return subprocess.run(command + sys.argv[1:], env=env).returncode


if __name__ == "__main__":
    sys.exit(main())
