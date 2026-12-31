"""Download a pinned Gemma text model for Folion Beta. No case data is accessed."""
import concurrent.futures
import fcntl
import hashlib
import os
from pathlib import Path
import subprocess
import time
import uuid

NAME = "gemma-4-12B-it-qat-UD-Q4_K_XL.gguf"
URL = ("https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/resolve/"
       "980b060c40a8539ac159e0501a3e0f66a6365af3/" + NAME)
SIZE = 6716356800
SHA = "90fd44e29e0d7cffeb0fd00dc73cfdab9ed0b0e95306ecf7821ea634c940c370"
BLOCK = 4 * 1024 * 1024


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for part in iter(lambda: f.read(1024 * 1024), b""):
            h.update(part)
    return h.hexdigest()


def read_part(start, end):
    expected = end - start + 1
    response = subprocess.run([
        "/usr/bin/curl", "-q", "--silent", "--fail", "--location", "--proto", "=https",
        "--connect-timeout", "12", "--max-time", "90", "--speed-limit", "24000",
        "--speed-time", "15", "--range", f"{start}-{end}", "--max-filesize", str(expected),
        "-w", "%{stderr}%{http_code} %header{content-range}", URL,
    ], capture_output=True)
    if response.returncode != 0:
        return b""
    if response.stderr.strip() != f"206 bytes {start}-{end}/{SIZE}".encode():
        return b""
    if len(response.stdout) != expected:
        return b""
    return response.stdout


def install():
    root = Path.home() / "Library/Application Support/Folion Beta/models"
    dest = root / "assistant"
    if root.is_symlink() or dest.is_symlink():
        raise RuntimeError("模型目录不能为符号链接")
    dest.mkdir(parents=True, mode=0o700, exist_ok=True)
    final = dest / NAME
    if final.is_symlink():
        raise RuntimeError("拒绝写入模型链接")
    if final.exists() and not final.is_file():
        raise RuntimeError("同名路径并非普通模型文件")
    damage = None
    if final.exists():
        damage = final.stat()
        if digest(final) == SHA:
            print("本机模型已校验")
            return
    tmp = dest / (NAME + ".partial")
    state = dest / (NAME + ".blocks")
    if tmp.is_symlink() or state.is_symlink() or any(
        path.exists() and (not path.is_file() or path.stat().st_nlink > 1) for path in [tmp, state]
    ):
        raise RuntimeError("下载文件不能为符号链接")
    with tmp.open("a+b") as guard:
        fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        n = (SIZE + BLOCK - 1) // BLOCK
        done = set()
        if state.is_file() and tmp.stat().st_size and state.stat().st_size < 65536:
            done = {int(i) for i in state.read_text(errors="replace").splitlines()
                    if i.isascii() and i.isdigit() and len(i) <= 6 and int(i) < n
                    and min(SIZE, (int(i) + 1) * BLOCK) <= tmp.stat().st_size}
        if tmp.stat().st_size > SIZE:
            raise RuntimeError("续传文件尺寸异常")
        # Preserve only verified block boundaries in the private download state.
        state.write_text("".join(f"{i}\n" for i in sorted(done)))
        with tmp.open("r+b", buffering=0) as data:
            def fetch(i):
                cursor = i * BLOCK
                end = min(SIZE, cursor + BLOCK) - 1
                for attempt in range(9):
                    part = read_part(cursor, end)
                    if part:
                        count = os.pwrite(data.fileno(), part, cursor)
                        if count != len(part):
                            raise IOError("本机模型写入不完整")
                        cursor += count
                        if cursor > end:
                            return i
                    else:
                        time.sleep(min(10, 1 + attempt))
                return None

            with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool, state.open("a") as marks:
                jobs = [pool.submit(fetch, i) for i in range(n) if i not in done]
                consecutive_failures = 0
                for job in concurrent.futures.as_completed(jobs):
                    i = job.result()
                    if i is None:
                        consecutive_failures += 1
                        if consecutive_failures >= 3:
                            for pending in jobs:
                                pending.cancel()
                            raise RuntimeError("模型下载中断，可重新运行本脚本续传")
                        continue
                    consecutive_failures = 0
                    done.add(i)
                    marks.write(str(i) + "\n")
                    marks.flush()
                    if len(done) % 10 == 0:
                        print(f"{len(done)}/{n} blocks", flush=True)
            os.fsync(data.fileno())
        if len(done) != n:
            raise RuntimeError("模型下载中断，可重新运行本脚本续传")
        if tmp.stat().st_size != SIZE or digest(tmp) != SHA:
            # The server provides a whole-file digest, not per-block hashes.
            # Never reuse a block list that produced a corrupt complete file.
            state.write_text("")
            raise RuntimeError("模型文件未通过 SHA-256 校验，请重新下载")
        if damage is not None:
            now = final.lstat()
            if (damage.st_dev, damage.st_ino, damage.st_ctime_ns) != (now.st_dev, now.st_ino, now.st_ctime_ns):
                raise RuntimeError("原文件已变动，已停止修复")
            backup = dest / (NAME + ".damaged-" + uuid.uuid4().hex)
            os.link(final, backup, follow_symlinks=False)
            os.replace(tmp, final)
        else:
            os.link(tmp, final)
            tmp.unlink()
        state.unlink(missing_ok=True)
        print("Gemma 4 12B 已校验并安装到 Folion Beta")


if __name__ == "__main__":
    install()
