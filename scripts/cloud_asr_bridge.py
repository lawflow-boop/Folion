#!/usr/bin/env python3
"""Folion Beta Cloud Real-Time Streaming ASR Bridge (100% Python 3 stdlib, zero external deps).
Supports:
  1) xfyun  : iFlytek Real-Time ASR (RTASR) with speaker role separation (roleType=2)
  2) tingwu : Alibaba Cloud Tongyi Tingwu OpenAPI v2 real-time streaming with speaker diarization

Credentials are passed strictly via environment variables (never CLI args).
Input (stream mode): raw 16kHz 16-bit mono little-endian PCM on stdin.
Output: NDJSON lines on stdout:
  {"type":"ready","engine":"xfyun"|"tingwu"}
  {"type":"utterance","text":"...","speakerId":"...","engine":"..."}
  {"type":"error"|"warning","message":"..."}
"""

import base64
import datetime
import hashlib
import hmac
import json
import os
import select
import socket
import ssl
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid


class SimpleWssClient:
    """Minimal RFC 6455 TLS WebSocket client using only Python stdlib."""

    def __init__(self, url: str, timeout: float = 10.0):
        parsed = urllib.parse.urlparse(url)
        self.scheme = parsed.scheme
        self.host = parsed.hostname or ""
        self.port = parsed.port or (443 if self.scheme == "wss" else 80)
        self.path = parsed.path or "/"
        if parsed.query:
            self.path += "?" + parsed.query
        self.timeout = timeout
        self.sock = None
        self.closed = False
        self.streaming = False
        self._leftover = b""
        self._io_lock = threading.RLock()

    def connect(self):
        raw = socket.create_connection((self.host, self.port), timeout=self.timeout)
        if self.scheme == "wss":
            ctx = ssl.create_default_context()
            self.sock = ctx.wrap_socket(raw, server_hostname=self.host)
        else:
            self.sock = raw
        self.sock.settimeout(self.timeout)

        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        host_hdr = self.host if self.port in (80, 443) else f"{self.host}:{self.port}"
        req = (
            f"GET {self.path} HTTP/1.1\r\n"
            f"Host: {host_hdr}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {ws_key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("utf-8"))

        resp = b""
        while b"\r\n\r\n" not in resp:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("WebSocket 握手中断")
            resp += chunk
            if len(resp) > 32768:
                raise ConnectionError("WebSocket 握手响应头过长")
        header_line = resp.split(b"\r\n", 1)[0].decode("utf-8", errors="replace")
        if header_line.split()[1:2] != ["101"]:
            raise ConnectionError(f"WebSocket 握手失败：{header_line}")
        self._leftover = resp.split(b"\r\n\r\n", 1)[1]
        accept = base64.b64encode(hashlib.sha1(
            (ws_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")
        ).digest())
        headers = dict((line.split(b":", 1)[0].lower(), line.split(b":", 1)[1]) for line in resp.split(b"\r\n\r\n")[0].split(b"\r\n") if b":" in line)
        if headers.get(b"sec-websocket-accept", b"").strip() != accept:
            raise ConnectionError("WebSocket 握手确认值无效")
        # Keep connection/handshake and writes bounded. Only idle reads can wait
        # through long periods without transcribed speech.

    def _read_chunk(self, size):
        if not self.streaming:
            return self.sock.recv(size)
        # Do not hold the TLS lock while waiting for speech. Read first so
        # OpenSSL's already-decrypted bytes don't depend on fd readiness.
        sock = self.sock
        while True:
            with self._io_lock:
                if self.closed:
                    raise EOFError("WebSocket 连接已关闭")
                timeout = sock.gettimeout()
                sock.setblocking(False)
                try:
                    return sock.recv(size)
                except (ssl.SSLWantReadError, BlockingIOError):
                    read, write = [sock], []
                except ssl.SSLWantWriteError:
                    read, write = [], [sock]
                finally:
                    sock.settimeout(timeout)
            select.select(read, write, [], 0.25)

    def _recv_exact(self, n: int) -> bytes:
        out = bytearray()
        if self._leftover:
            take = min(n, len(self._leftover))
            out.extend(self._leftover[:take])
            self._leftover = self._leftover[take:]
        while len(out) < n:
            try:
                chunk = self._read_chunk(n - len(out))
            except socket.timeout:
                if self.streaming and not self.closed:
                    continue
                raise
            if not chunk:
                raise EOFError("WebSocket 连接已关闭")
            out.extend(chunk)
        return bytes(out)

    def send_frame(self, opcode: int, payload: bytes):
        if self.closed or self.sock is None:
            return
        mask = os.urandom(4)
        length = len(payload)
        header = bytearray([0x80 | opcode])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        with self._io_lock:
            if self.closed:
                return
            self.sock.sendall(bytes(header) + masked)

    def send_text(self, text: str):
        self.send_frame(0x1, text.encode("utf-8"))

    def send_binary(self, data: bytes):
        self.send_frame(0x2, data)

    def recv_message(self):
        fragments = bytearray()
        message_type = None
        while not self.closed:
            b1, b2 = self._recv_exact(2)
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._recv_exact(8))[0]
            if length + len(fragments) > 8 * 1024 * 1024:
                raise ConnectionError("WebSocket 消息过大")
            mask_key = self._recv_exact(4) if masked else None
            payload = self._recv_exact(length) if length > 0 else b""
            if mask_key:
                payload = bytes(b ^ mask_key[i & 3] for i, b in enumerate(payload))
            if opcode == 0x8:  # close
                self.close()
                return None
            if opcode == 0x9:  # ping -> pong
                self.send_frame(0xA, payload)
                continue
            if opcode == 0xA:  # pong
                continue
            if opcode in (1, 2) and message_type is None:
                message_type = opcode
            elif opcode != 0 or message_type is None:
                raise ConnectionError("WebSocket 分片顺序异常")
            fragments.extend(payload)
            if b1 & 0x80:
                return fragments.decode("utf-8") if message_type == 1 else bytes(fragments)
        return None

    def close(self):
        with self._io_lock:
            if self.closed:
                return
            try:
                self.send_frame(0x8, b"")
            except Exception:
                pass
            self.closed = True
            try:
                if self.sock:
                    self.sock.close()
            except Exception:
                pass


def emit(obj: dict):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


# ==================== 1. iFlytek RTASR ====================

def build_xfyun_ws_url(app_id: str, api_key: str) -> str:
    ts = str(int(time.time()))
    base_str = hashlib.md5((app_id + ts).encode("utf-8")).hexdigest()
    signa = base64.b64encode(
        hmac.new(api_key.encode("utf-8"), base_str.encode("utf-8"), hashlib.sha1).digest()
    ).decode("ascii")
    params = urllib.parse.urlencode({
        "appid": app_id,
        "ts": ts,
        "signa": signa,
        "roleType": "2",  # Enable speaker role separation
    })
    return f"wss://rtasr.xfyun.cn/v1/ws?{params}"


def _millis(value):
    if isinstance(value, bool) or not str(value).isascii() or not str(value).isdigit():
        return None
    return int(value) if len(str(value)) <= 12 else None


def _timed(text, speaker, engine, start, end, words):
    event = {"type": "utterance", "text": text, "speakerId": speaker, "engine": engine}
    if start is not None and end is not None and start < end:
        event.update(startMs=start, endMs=end)
        if words and "".join(w[0] for w in words).strip() == text:
            event["words"] = words
    return event


def parse_xfyun_result(data_str, previous=None):
    """rl=0 continues the last speaker, including across final sentences."""
    st = json.loads(data_str).get("cn", {}).get("st", {})
    if str(st.get("type")) != "0":
        return [], previous
    start, end = _millis(st.get("bg")), _millis(st.get("ed"))
    speaker = previous
    groups = []
    for rt in st.get("rt", []):
        for token in rt.get("ws", []):
            choices = token.get("cw") or []
            if not choices:
                continue
            word = choices[0]
            role = _millis(word.get("rl", token.get("rl")))
            if role:
                speaker = "xf-rl-" + str(role)
            value = word.get("w") or ""
            if not value:
                continue
            frame = _millis(token.get("wb"))
            offset = start + frame * 10 if start is not None and frame is not None else None
            if not groups or groups[-1][0] != speaker:
                groups.append((speaker, []))
            groups[-1][1].append([value, offset])
    events = []
    for i, (role, words) in enumerate(groups):
        left = words[0][1] if i else start
        right = groups[i+1][1][0][1] if i+1 < len(groups) else end
        text = "".join(w[0] for w in words).strip()
        if text:
            events.append(_timed(text, role, "xfyun", left, right, words))
    return events, speaker


def tingwu_sentence(payload, begin=None):
    text = str(payload.get("result") or "").strip()
    speaker = payload.get("speaker_id")
    if speaker is None:
        speaker = payload.get("speakerId")
    speaker = str(speaker).strip() if speaker is not None else ""
    words = [[str(w.get("text") or ""), _millis(w.get("startTime"))]
             for w in (payload.get("words") or []) if isinstance(w, dict)]
    start = _millis(payload.get("begin_time", payload.get("beginTime")))
    if start is None:
        start = begin if begin is not None else (words[0][1] if words else None)
    return _timed(text, "tw-spk-" + speaker if speaker else None, "tingwu",
                  start, _millis(payload.get("time")), words)


def _xfyun_started(result):
    return (isinstance(result, dict) and result.get("action") == "started"
            and str(result.get("code", "0")) == "0")


def test_xfyun():
    app_id = os.environ.get("CF_XFYUN_APP_ID", "").strip()
    api_key = os.environ.get("CF_XFYUN_API_KEY", "").strip()
    if not app_id or not api_key:
        return {"ok": False, "message": "请先填写讯飞 AppID 与 APIKey", "latencyMs": 0}
    t0 = time.time()
    ws = SimpleWssClient(build_xfyun_ws_url(app_id, api_key), timeout=8.0)
    try:
        ws.connect()
        ws.sock.settimeout(6.0)
        first = ws.recv_message()
        ws.close()
        ms = int((time.time() - t0) * 1000)
        if not first or not isinstance(first, str):
            return {"ok": False, "message": "讯飞服务器未返回握手确认", "latencyMs": ms}
        j = json.loads(first)
        if _xfyun_started(j):
            return {
                "ok": True,
                "message": "讯飞已确认连接，未测试识别和角色分离效果",
                "latencyMs": ms,
            }
        return {
            "ok": False,
            "message": f"讯飞鉴权失败：{j.get('desc') or j.get('code') or first[:120]}",
            "latencyMs": ms,
        }
    except Exception as e:
        ws.close()
        return {"ok": False, "message": f"连接讯飞 RTASR 失败：{e}", "latencyMs": int((time.time() - t0) * 1000)}


def stream_xfyun():
    app_id = os.environ.get("CF_XFYUN_APP_ID", "").strip()
    api_key = os.environ.get("CF_XFYUN_API_KEY", "").strip()
    if not app_id or not api_key:
        emit({"type": "error", "message": "未配置讯飞 AppID / APIKey"})
        sys.exit(2)

    ws = SimpleWssClient(build_xfyun_ws_url(app_id, api_key), timeout=8.0)
    try:
        ws.connect()
        ws.sock.settimeout(8.0)
        first = ws.recv_message()
        if not first or not isinstance(first, str):
            raise RuntimeError("讯飞服务未返回 started 响应")
        j = json.loads(first)
        if not _xfyun_started(j):
            raise RuntimeError(f"讯飞鉴权或配额异常：{j.get('desc') or j.get('code')}")
        ws.streaming = True
        emit({"type": "ready", "engine": "xfyun"})
    except Exception as e:
        ws.close()
        emit({"type": "error", "message": str(e)})
        sys.exit(1)

    stop_evt = threading.Event()
    finishing = threading.Event()

    def reader():
        previous = None
        try:
            while not stop_evt.is_set():
                msg = ws.recv_message()
                if msg is None:
                    break
                if not isinstance(msg, str):
                    continue
                obj = json.loads(msg)
                action = obj.get("action")
                if action == "result":
                    events, previous = parse_xfyun_result(obj.get("data", "{}"), previous)
                    for event in events:
                        emit(event)
                elif action == "error":
                    emit({"type": "error", "message": f"讯飞转写异常：{obj.get('desc') or obj.get('code')}"})
                    stop_evt.set()
                    break
        except Exception as e:
            if not stop_evt.is_set() and not (finishing.is_set() and _closed_at_stop(e)):
                emit({"type": "error", "message": f"讯飞连接中断：{e}"})
        finally:
            stop_evt.set()

    t = threading.Thread(target=reader, daemon=True)
    t.start()

    try:
        stdin = sys.stdin.buffer
        while not stop_evt.is_set():
            chunk = stdin.read(1280)
            if not chunk:
                break
            ws.send_binary(chunk)
        if not stop_evt.is_set():
            finishing.set()
            _finish_stream(lambda: ws.send_text('{"end": true}'), t)
    except Exception as e:
        if not stop_evt.is_set():
            emit({"type": "error", "message": f"推流中断：{e}"})
    finally:
        stop_evt.set()
        ws.close()


# ==================== 2. Alibaba Cloud Tongyi Tingwu (ACS3-HMAC-SHA256) ====================

TINGWU_HOST = "tingwu.cn-beijing.aliyuncs.com"
TINGWU_VERSION = "2023-09-30"


def tingwu_request(method: str, path: str, query_params: dict, body_obj, ak_id: str, ak_secret: str):
    body_bytes = b"" if body_obj is None else json.dumps(body_obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    body_hash = hashlib.sha256(body_bytes).hexdigest()
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    nonce = base64.b16encode(os.urandom(12)).decode("ascii").lower()

    sorted_q = "&".join(
        f"{urllib.parse.quote(str(k), safe='~')}={urllib.parse.quote(str(v), safe='~')}"
        for k, v in sorted(query_params.items())
    )
    headers_to_sign = {
        "host": TINGWU_HOST,
        "x-acs-action": "CreateTask" if method == "PUT" else "GetTaskInfo",
        "x-acs-content-sha256": body_hash,
        "x-acs-date": now_iso,
        "x-acs-signature-nonce": nonce,
        "x-acs-version": TINGWU_VERSION,
    }
    signed_keys = sorted(headers_to_sign.keys())
    canonical_headers = "".join(f"{k}:{headers_to_sign[k]}\n" for k in signed_keys)
    signed_headers_str = ";".join(signed_keys)
    canonical_request = f"{method}\n{path}\n{sorted_q}\n{canonical_headers}\n{signed_headers_str}\n{body_hash}"
    string_to_sign = "ACS3-HMAC-SHA256\n" + hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()
    signature = hmac.new(ak_secret.encode("utf-8"), string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    auth_header = (
        f"ACS3-HMAC-SHA256 Credential={ak_id},"
        f"SignedHeaders={signed_headers_str},Signature={signature}"
    )
    url = f"https://{TINGWU_HOST}{path}" + (f"?{sorted_q}" if sorted_q else "")
    req_headers = {
        "Host": TINGWU_HOST,
        "x-acs-action": headers_to_sign["x-acs-action"],
        "x-acs-content-sha256": body_hash,
        "x-acs-date": now_iso,
        "x-acs-signature-nonce": nonce,
        "x-acs-version": TINGWU_VERSION,
        "Authorization": auth_header,
    }
    if body_obj is not None:
        req_headers["Content-Type"] = "application/json; charset=utf-8"

    req = urllib.request.Request(url, data=body_bytes if body_obj is not None else None, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"Message": raw[:240]}


def _tingwu_ready(status, result):
    if not 200 <= status < 300 or not isinstance(result, dict):
        return False
    data = result.get("Data")
    if not isinstance(data, dict) or str(result.get("Code", "0")) not in ("0", "Success"):
        return False
    url = data.get("MeetingJoinUrl")
    if not isinstance(url, str) or not str(data.get("TaskId") or "").strip():
        return False
    try:
        address = urllib.parse.urlsplit(url)
        return address.scheme == "wss" and bool(address.hostname)
    except ValueError:
        return False


def test_tingwu():
    ak_id = os.environ.get("CF_TINGWU_AK_ID", "").strip()
    ak_secret = os.environ.get("CF_TINGWU_AK_SECRET", "").strip()
    app_key = os.environ.get("CF_TINGWU_APP_KEY", "").strip()
    if not ak_id or not ak_secret or not app_key:
        return {"ok": False, "message": "请完整填写阿里云 AccessKey ID、AccessKey Secret 与通义听悟 AppKey", "latencyMs": 0}
    t0 = time.monotonic()
    task_id = ""
    ok = False
    try:
        status, result = tingwu_request("PUT", "/openapi/tingwu/v2/tasks", {"type": "realtime"},
                                        _tingwu_body(app_key), ak_id, ak_secret)
        data = result.get("Data") or {}
        task_id = data.get("TaskId") if isinstance(data, dict) else None
        code = result.get("Code")
        if not _tingwu_ready(status, result):
            message = f"听悟项目验证未通过（HTTP {status}，{str(code)[:80]}），请核对访问密钥、AppKey 和项目权限。"
        else:
            ok = True
            message = "已验证听悟项目可创建并结束实时任务。本次未上传音频，未测试语音识别效果。"
    except Exception:
        message = "听悟项目请求异常，请检查网络并在控制台核对任务状态。"
    finally:
        if task_id:
            try:
                _stop_tingwu(task_id, ak_id, ak_secret)
            except Exception:
                ok = False
                message = "未确认听悟测试任务已结束，请立即在控制台核对任务状态。"
    return {"ok": ok, "message": message, "latencyMs": int((time.monotonic() - t0) * 1000)}


def _stop_tingwu(task_id, ak_id, ak_secret):
    status, result = tingwu_request(
        "PUT", "/openapi/tingwu/v2/tasks", {"type": "realtime", "operation": "stop"},
        {"Input": {"TaskId": task_id}}, ak_id, ak_secret,
    )
    if not (200 <= status < 300 and result.get("Code") in ("0", 0, "Success")):
        raise RuntimeError("结束请求未获确认")


def _tingwu_body(app_key):
    return {
        "AppKey": app_key,
        "Input": {
            "Format": "pcm",
            "SampleRate": 16000,
            "SourceLanguage": "cn",
        },
        "Parameters": {
            "Transcription": {
                "DiarizationEnabled": True,
                "Diarization": {"SpeakerCount": 0},
            }
        },
    }


def stream_tingwu():
    ak_id = os.environ.get("CF_TINGWU_AK_ID", "").strip()
    ak_secret = os.environ.get("CF_TINGWU_AK_SECRET", "").strip()
    app_key = os.environ.get("CF_TINGWU_APP_KEY", "").strip()
    if not ak_id or not ak_secret or not app_key:
        emit({"type": "error", "message": "未配置阿里云通义听悟凭据"})
        sys.exit(2)

    body = _tingwu_body(app_key)
    status, data = tingwu_request("PUT", "/openapi/tingwu/v2/tasks", {"type": "realtime"}, body, ak_id, ak_secret)
    if not isinstance(data, dict) or not isinstance(data.get("Data"), dict):
        emit({"type": "error", "message": f"创建通义听悟实时任务失败（HTTP {status}），请核对项目权限"})
        sys.exit(1)

    task_id = data["Data"].get("TaskId", "")
    join_url = data["Data"].get("MeetingJoinUrl", "")
    ws = None
    try:
        if not _tingwu_ready(status, data):
            raise RuntimeError("听悟未确认创建任务或未返回有效的推流地址")
        ws = SimpleWssClient(join_url, timeout=10.0)
        ws.connect()
        _push_tingwu(ws)
    except Exception as e:
        emit({"type": "error", "message": f"通义听悟推流失败：{e}"})
        sys.exit(1)
    finally:
        if ws:
            ws.close()
        if task_id:
            try:
                _stop_tingwu(task_id, ak_id, ak_secret)
            except Exception:
                emit({"type": "warning", "message": "结束听悟任务失败，请在控制台核对任务状态"})


def _closed_at_stop(error):
    import errno
    return (isinstance(error, (ConnectionError, ssl.SSLError, EOFError, socket.timeout, TimeoutError))
            or (isinstance(error, OSError) and error.errno in (errno.ENOTCONN, errno.ESHUTDOWN)))


def _finish_stream(send_stop, reader):
    try:
        send_stop()
    except (OSError, EOFError) as error:
        if not _closed_at_stop(error):
            raise
    finally:
        reader.join(timeout=3)


def _push_tingwu(ws):
    stream_id = uuid.uuid4().hex

    def control(name, payload):
        header = {"name": name, "namespace": "SpeechTranscriber",
                  "message_id": uuid.uuid4().hex, "task_id": stream_id}
        ws.send_text(json.dumps({"header": header, "payload": payload}))

    control("StartTranscription", {"format": "pcm"})
    first = ws.recv_message()
    if not isinstance(first, str):
        raise ConnectionError("听悟未确认开始识别")
    header = json.loads(first).get("header", {})
    if header.get("name") != "TranscriptionStarted" or str(header.get("status", 20000000)) != "20000000":
        raise ConnectionError(f"听悟未确认开始识别：{header.get('status_text') or header.get('name')}")
    ws.streaming = True
    emit({"type": "ready", "engine": "tingwu"})
    stop_evt = threading.Event()
    finishing = threading.Event()

    def reader():
        begins = {}
        try:
            while not stop_evt.is_set():
                msg = ws.recv_message()
                if msg is None:
                    break
                if not isinstance(msg, str):
                    continue
                obj = json.loads(msg)
                hdr = obj.get("header", {})
                name = hdr.get("name", "")
                if name == "TranscriptionCompleted":
                    stop_evt.set()
                    break
                payload = obj.get("payload") or {}
                index = payload.get("index")
                if name == "SentenceBegin":
                    if len(begins) >= 64:
                        begins.clear()
                    begins[index] = _millis(payload.get("time"))
                elif name == "SentenceEnd":
                    event = tingwu_sentence(payload, begins.pop(index, None))
                    if event["text"]:
                        emit(event)
                elif name == "TaskFailed":
                    emit({"type": "error", "message": f"通义听悟转写失败：{hdr.get('status_text') or hdr.get('status')}"})
                    stop_evt.set()
                    break
        except Exception as e:
            if not stop_evt.is_set() and not (finishing.is_set() and _closed_at_stop(e)):
                emit({"type": "error", "message": f"通义听悟连接中断：{e}"})
        finally:
            stop_evt.set()

    t = threading.Thread(target=reader, daemon=True)
    t.start()

    try:
        stdin = sys.stdin.buffer
        while not stop_evt.is_set():
            chunk = stdin.read(3200)
            if not chunk:
                break
            ws.send_binary(chunk)
    except Exception as e:
        if not stop_evt.is_set():
            emit({"type": "error", "message": f"推流中断：{e}"})
        stop_evt.set()
    else:
        if not stop_evt.is_set():
            finishing.set()
            _finish_stream(lambda: control("StopTranscription", {}), t)
    finally:
        stop_evt.set()


def main():
    if len(sys.argv) < 3:
        emit({"ok": False, "message": "用法: cloud_asr_bridge.py <test|stream> <xfyun|tingwu>"})
        sys.exit(1)
    mode = sys.argv[1]
    provider = sys.argv[2]
    if mode == "test":
        res = test_xfyun() if provider == "xfyun" else test_tingwu()
        emit(res)
    elif mode == "stream":
        if provider == "xfyun":
            stream_xfyun()
        else:
            stream_tingwu()
    else:
        emit({"ok": False, "message": f"未知模式：{mode}"})
        sys.exit(1)


if __name__ == "__main__":
    main()
