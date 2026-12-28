"""Local, allowlisted Folion backup payloads. The seal and open operations use OpenSSL with an authenticated envelope."""
import errno
import hashlib
import hmac
import io
import subprocess
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import sys
import tarfile
import tempfile
import unicodedata

SNAPSHOT = "frontend_state_snapshot.json"
TRANSIENT = {"_isolated_runs", "_prompts", "_http_tmp", "_docx_tmp"}
DIRECTORIES = {"annotations", "sessions", "pi-sandbox",
               "state", "vault", "skills"}
FILES = {"config.json", "linked_cases.json", "case_registry.json", "case_inodes.json",
         "case_identity_conflicts.json", "hidden_cases.json", "mcp.json",
         "mcp_servers.json", "skills_disabled.json"}


def _publish_new(src, dst):
    """No replacement, including on volumes without hard links."""
    try:
        os.link(src, dst)
        return
    except OSError as exc:
        if exc.errno not in (errno.ENOTSUP, errno.EOPNOTSUPP, errno.EPERM, errno.EACCES, errno.EXDEV, errno.ENOSYS):
            raise
    with open(src, "rb") as inp:
        fd = os.open(dst, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        created = os.fstat(fd)
        try:
            with os.fdopen(fd, "wb") as out:
                shutil.copyfileobj(inp, out)
                out.flush()
                os.fsync(out.fileno())
        except BaseException:
            try:
                if os.path.samestat(os.stat(dst, follow_symlinks=False), created):
                    os.unlink(dst)
            except OSError:
                pass  # Preserve the copy error even if the mount disappeared.
            raise


def check_snapshot(data):
    values = json.loads(data)
    if not isinstance(values, dict) or not all(
        isinstance(k, str) and k.startswith(("clearfolio_", "folion_post_hearing_v1_")) and isinstance(v, str)
        for k, v in values.items()
    ):
        raise ValueError("无效的前端状态快照")


def local_only(parts):
    # Older backups can contain plaintext voiceprints or in-flight WAV files.
    # Never overwrite a Keychain reference with another machine's enrollment.
    prefix = tuple(part.casefold() for part in parts[:2])
    return prefix in {("vault", "my_voiceprint.json"), ("vault", "_asr_tmp")}


def pack(root, archive, snapshot):
    check_snapshot(snapshot)

    def include(member):
        parts = PurePosixPath(member.name).parts
        if local_only(parts):
            return None
        if len(parts) > 1 and parts[0] == "pi-sandbox" and parts[1] in TRANSIENT:
            return None
        if not (member.isfile() or member.isdir()):
            raise ValueError("备份中存在链接或特殊文件，请检查数据目录")
        return member

    with os.fdopen(os.open(archive, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as raw, \
            tarfile.open(fileobj=raw, mode="w:gz") as tar:
        for name in sorted(DIRECTORIES | FILES):
            source = root / name
            if source.exists():
                tar.add(source, arcname=name, filter=include)
        info = tarfile.TarInfo(SNAPSHOT)
        info.size = len(snapshot)
        tar.addfile(info, io.BytesIO(snapshot))


def destination(root, member):
    rel = PurePosixPath(member.name)
    if not rel.parts or rel.is_absolute() or ".." in rel.parts or "\\" in member.name:
        raise ValueError("备份中存在非法路径")
    if not (member.isfile() or member.isdir()):
        raise ValueError("备份中存在链接或特殊文件")
    if member.isfile() and rel.name.startswith("._"):
        # macOS tar sidecars contain metadata only. Never extract them.
        return None
    if rel.parts[0] in DIRECTORIES:
        if len(rel.parts) == 1 and not member.isdir():
            raise ValueError("备份目录格式异常")
    elif str(rel) not in FILES | {SNAPSHOT} or not member.isfile():
        raise ValueError("备份包含非应用数据")
    target = root
    for part in rel.parts:
        if target.exists() and not target.is_dir():
            raise ValueError("恢复路径的上级不是目录")
        target = target / part
        if target.is_symlink():
            raise ValueError("恢复目标包含链接")
    if target.exists() and target.is_dir() != member.isdir():
        raise ValueError("恢复目标类型冲突")
    return target


def restore(root, archive):
    # Validate every entry and finish reading the archive before publishing any file.
    with tempfile.TemporaryDirectory(dir=root) as folder:
        staged = Path(folder)
        seen = set()
        entries = []
        with tarfile.open(archive, "r:gz") as tar:
            for member in tar:
                target = destination(root, member)
                if target is None:
                    continue
                parts = target.relative_to(root).parts
                if local_only(parts):
                    continue
                if parts[0] == "pi-sandbox" and len(parts) > 1 and parts[1] in TRANSIENT:
                    continue
                key = unicodedata.normalize("NFC", str(target)).casefold()
                if key in seen:
                    raise ValueError("备份中存在重复路径")
                seen.add(key)
                item = staged / target.relative_to(root)
                if member.isdir():
                    item.mkdir(parents=True, exist_ok=True)
                else:
                    item.parent.mkdir(parents=True, exist_ok=True)
                    with tar.extractfile(member) as src, item.open("xb") as dst:
                        shutil.copyfileobj(src, dst)
                    item.chmod(0o700 if member.mode & 0o100 else 0o600)
                entries.append((member, item))
        snapshot = (staged / SNAPSHOT).read_bytes()
        check_snapshot(snapshot)
        # Keep rollback links on the same volume until every replace succeeds.
        rollback = Path(tempfile.mkdtemp(prefix=".restore-", dir=root))
        changes = []
        created = []
        try:
            for member, item in entries:
                target = destination(root, member)
                if target == root / SNAPSHOT:
                    continue
                directory = target if member.isdir() else target.parent
                missing = []
                while directory != root and not directory.exists():
                    missing.append(directory)
                    directory = directory.parent
                for directory in reversed(missing):
                    directory.mkdir(mode=0o700)
                    created.append(directory)
                if not member.isdir():
                    old = None
                    if target.exists():
                        old = rollback / str(len(changes))
                        _publish_new(target, old)
                    os.replace(item, target)
                    changes.append((target, old))
        except Exception:
            for target, old in reversed(changes):
                if old is None:
                    target.unlink()
                else:
                    os.replace(old, target)
            for directory in reversed(created):
                directory.rmdir()
            shutil.rmtree(rollback)
            raise
        shutil.rmtree(rollback)
        return snapshot


MAGIC = b"FolionVault2"


def transfer(src, dst, mac, remaining=None):
    while remaining is None or remaining > 0:
        block = src.read(1048576 if remaining is None else min(1048576, remaining))
        if not block:
            if remaining:
                raise ValueError("备份不完整")
            break
        mac.update(block)
        dst.write(block)
        if remaining is not None:
            remaining -= len(block)


def crypt(action, src, dst):
    # Version 2 authenticates the header and all ciphertext before decrypting.
    password = sys.stdin.buffer.read()
    if not password or b"\n" in password or b"\r" in password:
        raise ValueError("备份密码不能为空或含换行")
    with tempfile.TemporaryDirectory(dir=dst.parent) as folder:
        cipher = Path(folder) / "cipher"
        output = Path(folder) / "output"
        command = ["/usr/bin/openssl", "enc", "-aes-256-cbc", "-md", "sha256",
                   "-pbkdf2", "-iter", "100000", "-pass", "stdin"]
        if action == "seal":
            salt = os.urandom(16)
            key = hashlib.pbkdf2_hmac("sha256", password, salt, 300000)
            mac = hmac.new(key, MAGIC + salt, "sha256")
            password = hmac.new(password, b"FolionVault2 encryption" + salt, "sha256").hexdigest().encode()
            subprocess.run(command + ["-salt", "-in", src, "-out", cipher], input=password, check=True)
            with cipher.open("rb") as inp, output.open("xb") as out:
                out.write(MAGIC + salt)
                transfer(inp, out, mac)
                out.write(mac.digest())
        else:
            with src.open("rb") as inp:
                header = inp.read(len(MAGIC))
                if header == MAGIC:
                    salt = inp.read(16)
                    key = hashlib.pbkdf2_hmac("sha256", password, salt, 300000)
                    mac = hmac.new(key, MAGIC + salt, "sha256")
                    password = hmac.new(password, b"FolionVault2 encryption" + salt, "sha256").hexdigest().encode()
                    with cipher.open("xb") as out:
                        transfer(inp, out, mac, os.fstat(inp.fileno()).st_size - inp.tell() - 32)
                    if not hmac.compare_digest(mac.digest(), inp.read()):
                        raise ValueError("密码错误或备份完整性校验失败")
                elif header.startswith(b"Salted__"):
                    cipher = src
                    print("legacy")
                else:
                    raise ValueError("备份文件格式错误")
            subprocess.run(command + ["-d", "-in", cipher, "-out", output], input=password, check=True)
        output.chmod(0o600)
        if action == "open":
            _publish_new(output, dst)
            return
        candidate = dst
        counter = 1
        while True:
            try:
                _publish_new(output, candidate)
                return candidate
            except FileExistsError:
                candidate = dst.with_name(f"{dst.stem}-{counter}{dst.suffix}")
                counter += 1


if __name__ == "__main__":
    action, base, path = sys.argv[1:]
    os.umask(0o077)
    if action in ("seal", "open"):
        result = crypt(action, Path(base), Path(path))
        if action == "seal":
            print(json.dumps(str(result)))
    elif action == "pack":
        pack(Path(base), path, sys.stdin.buffer.read())
    elif action == "restore":
        sys.stdout.buffer.write(restore(Path(base), path))
    else:
        raise ValueError("未知备份操作")
