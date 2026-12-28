#!/usr/bin/env python3
"""
Folion Beta 本机离线 OCR 侧车脚本（严格遵循全局 OCR 统一规则 v1.0）
- 仅本机解析（~/.local/paddleocr-venv + ~/.paddlex 离线缓存），严禁任何远程 OCR / 云端上传
- 进程内看门狗每 1 秒检查 RSS，超过 6 GB 立即 os._exit(137)
- 长边 > 2200px 自动降采样（含纯扫描 PDF 逐页渲染，杜绝 600 DPI 整份 PDF 爆内存与卡慢）
- 支持 `--worker` 批处理常驻 JSONL 模式：整批队列仅冷启动 1 次 Python 与 1 次模型加载，
  RSS 超过 4.2 GB 软阈值时在单份文件完成后优雅退出交由宿主重启回收内存
"""

from __future__ import annotations

import json
import os
import resource
import subprocess
import sys
import tempfile
import threading
import time

RSS_LIMIT_BYTES = 6 * 1024 * 1024 * 1024  # 6 GB hard watchdog threshold
RSS_SOFT_RESTART_BYTES = int(4.2 * 1024 * 1024 * 1024)  # 4.2 GB graceful recycle threshold
MAX_LONG_EDGE_PX = 2200
protocol = sys.stdout


def _rss_bytes() -> int:
    try:
        if sys.platform == "darwin":
            import ctypes
            info = (ctypes.c_uint64 * 16)()
            size = ctypes.sizeof(info)
            if ctypes.CDLL("/usr/lib/libproc.dylib").proc_pidinfo(os.getpid(), 4, 0, info, size) >= 16:
                return info[1]  # proc_taskinfo.pti_resident_size
        else:
            with open("/proc/self/statm") as stats:
                return int(stats.read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, AttributeError):
        pass
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024)


def _start_watchdog() -> None:
    def _loop() -> None:
        while True:
            if _rss_bytes() > RSS_LIMIT_BYTES:
                sys.stderr.write("[Folion Beta-OCR] RSS exceeded 6GB limit, exiting.\n")
                sys.stderr.flush()
                os._exit(137)
            time.sleep(1.0)

    t = threading.Thread(target=_loop, daemon=True)
    t.start()


def _make_temp_png_path() -> str:
    fd, path = tempfile.mkstemp(prefix="clearfolio_ocr_", suffix=".png")
    os.close(fd)
    return path


def _convert_via_sips_to_png(img_path: str) -> str:
    tmp_path = _make_temp_png_path()
    try:
        proc = subprocess.run(
            ["sips", "-s", "format", "png", img_path, "--out", tmp_path],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode != 0 or not os.path.exists(tmp_path) or os.path.getsize(tmp_path) == 0:
            err = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()
            raise RuntimeError(f"sips decode failed: {err}")
        return tmp_path
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def _downsample_if_needed(img_path: str) -> str:
    from PIL import Image, ImageOps, UnidentifiedImageError

    converted_tmp: str | None = None
    open_path = img_path
    try:
        im = Image.open(open_path)
    except UnidentifiedImageError:
        # Handle HEIC/HEIF (including iPhone HEIC photos saved with .jpg extension) via macOS native sips
        converted_tmp = _convert_via_sips_to_png(img_path)
        open_path = converted_tmp
        im = Image.open(open_path)

    try:
        orient = im.getexif().get(274, 1)
        needs_transpose = orient not in (1, None)
        if needs_transpose:
            im = ImageOps.exif_transpose(im)
        w, h = im.size
        longest = max(w, h)
        needs_resize = longest > MAX_LONG_EDGE_PX
        needs_rgb = im.mode not in ("RGB", "L")

        if converted_tmp is None and not needs_transpose and not needs_resize and not needs_rgb:
            return img_path

        if needs_resize:
            ratio = float(MAX_LONG_EDGE_PX) / longest
            im = im.resize(
                (max(1, int(w * ratio)), max(1, int(h * ratio))),
                Image.Resampling.LANCZOS,
            )
        if im.mode != "RGB":
            im = im.convert("RGB")

        out_path = converted_tmp if converted_tmp is not None else _make_temp_png_path()
        im.save(out_path, format="PNG")
        return out_path
    except Exception:
        if converted_tmp and os.path.exists(converted_tmp):
            try:
                os.remove(converted_tmp)
            except OSError:
                pass
        raise
    finally:
        im.close()


def _parse_pages_arg(raw: str) -> list[int]:
    pages: list[int] = []
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            num = int(part)
        except ValueError:
            continue
        if num >= 1 and num not in pages:
            pages.append(num)
    return sorted(pages)


def _get_pdf_page_count(pdf_path: str) -> int:
    try:
        import fitz

        doc = fitz.open(pdf_path)
        try:
            return len(doc)
        finally:
            doc.close()
    except ImportError:
        import pypdfium2 as pdfium

        pdf = pdfium.PdfDocument(pdf_path)
        try:
            return len(pdf)
        finally:
            pdf.close()


def _render_pdf_pages_iter(pdf_path: str, page_nums: list[int], tmp_dir: str):
    """Yield `(page_num_1based, png_path)` rendered with longest edge <= MAX_LONG_EDGE_PX."""
    try:
        import fitz

        doc = fitz.open(pdf_path)
        try:
            total = len(doc)
            for p_num in page_nums:
                if p_num < 1 or p_num > total:
                    continue
                page = doc[p_num - 1]
                rect = page.rect
                longest_pt = max(rect.width, rect.height, 1.0)
                scale = min(2.0, float(MAX_LONG_EDGE_PX) / longest_pt)
                out_png = os.path.join(tmp_dir, f"page_{p_num}.png")
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                pix.save(out_png)
                yield p_num, out_png
        finally:
            doc.close()
    except ImportError:
        import pypdfium2 as pdfium

        pdf = pdfium.PdfDocument(pdf_path)
        try:
            total = len(pdf)
            for p_num in page_nums:
                if p_num < 1 or p_num > total:
                    continue
                page = pdf[p_num - 1]
                w_pt, h_pt = page.get_size()
                longest_pt = max(w_pt, h_pt, 1.0)
                scale = min(2.0, float(MAX_LONG_EDGE_PX) / longest_pt)
                out_png = os.path.join(tmp_dir, f"page_{p_num}.png")
                bitmap = page.render(scale=scale)
                bitmap.to_pil().save(out_png)
                yield p_num, out_png
        finally:
            pdf.close()


def _render_pdf_page_to_png(pdf_path: str, page_num: int, out_png: str) -> bool:
    """Render a single 1-based PDF page to `out_png` capped at MAX_LONG_EDGE_PX."""
    with tempfile.TemporaryDirectory(prefix="clearfolio_ocr_single_") as tmp_dir:
        for _, rendered in _render_pdf_pages_iter(pdf_path, [page_num], tmp_dir):
            import shutil

            shutil.copyfile(rendered, out_png)
            return True
    return False


def _init_ocr_engine():
    os.environ["DISABLE_MODEL_SOURCE_CHECK"] = "True"
    from paddleocr import PaddleOCR

    return PaddleOCR(
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        text_detection_model_name="PP-OCRv5_mobile_det",
        text_recognition_model_name="PP-OCRv5_server_rec",
    )


def _extract_lines_from_predict(res) -> list[str]:
    page_lines: list[str] = []
    for page in res:
        texts = page.get("rec_texts", []) if isinstance(page, dict) else []
        page_lines.extend(str(t).strip() for t in texts if t and str(t).strip())
    return page_lines


def run_ocr_with_engine(
    ocr,
    file_path: str,
    target_pages: list[int] | None = None,
    emit_progress: bool = False,
) -> dict:
    if not os.path.exists(file_path):
        return {"status": "error", "error": "file not found"}

    ext = os.path.splitext(file_path)[1].lower()
    pages_out: list[str] = []
    pages_map: dict[str, str] = {}
    total_lines = 0

    # ALL PDFs (both hybrid and full-scan) now render page-by-page at <= MAX_LONG_EDGE_PX
    # so high-DPI scanned PDFs never blow up RAM or stall without progress!
    if ext == ".pdf":
        try:
            page_count = _get_pdf_page_count(file_path)
        except Exception as e:
            return {"status": "error", "error": f"pdf open failed: {e}"}

        req_pages = target_pages if target_pages else list(range(1, page_count + 1))
        total_req = len(req_pages)
        try:
            with tempfile.TemporaryDirectory(prefix="clearfolio_ocr_pages_") as tmp_dir:
                for done_idx, (p_num, out_png) in enumerate(
                    _render_pdf_pages_iter(file_path, req_pages, tmp_dir), start=1
                ):
                    if emit_progress:
                        protocol.write(
                            json.dumps(
                                {
                                    "type": "page",
                                    "page": p_num,
                                    "donePages": done_idx,
                                    "totalPages": total_req,
                                },
                                ensure_ascii=False,
                            )
                            + "\n"
                        )
                        protocol.flush()
                    try:
                        res = ocr.predict(out_png)
                    finally:
                        try:
                            os.remove(out_png)
                        except OSError:
                            pass
                    page_lines = _extract_lines_from_predict(res)
                    total_lines += len(page_lines)
                    body = "\n".join(page_lines) if page_lines else "（空白或无可识别文字）"
                    pages_map[str(p_num)] = body
                    pages_out.append(f"[第 {p_num} 页]\n{body}")
        except Exception as e:
            rss = _rss_bytes()
            return {
                "status": "error",
                "error": f"pdf ocr failed: {e}",
                "lineCount": total_lines,
                "rssBytes": rss,
                "softRestart": rss > RSS_SOFT_RESTART_BYTES,
            }

        joined = "\n\n".join(pages_out)
        rss = _rss_bytes()
        status = "ok" if total_lines > 0 else "empty"
        return {
            "status": status,
            "text": joined if status == "ok" else "",
            "pages": pages_map,
            "lineCount": total_lines,
            "rssBytes": rss,
            "softRestart": rss > RSS_SOFT_RESTART_BYTES,
        }

    if ext in {".tif", ".tiff"}:
        from PIL import Image, ImageOps
        try:
            with Image.open(file_path) as image, tempfile.TemporaryDirectory() as tmp:
                for index in range(image.n_frames):
                    if target_pages and index + 1 not in target_pages:
                        continue
                    image.seek(index)
                    frame = ImageOps.exif_transpose(image).convert("RGB")
                    frame.thumbnail((MAX_LONG_EDGE_PX, MAX_LONG_EDGE_PX))
                    png = os.path.join(tmp, "frame.png")
                    frame.save(png)
                    lines = _extract_lines_from_predict(ocr.predict(png))
                    total_lines += len(lines)
                    pages_map[str(index + 1)] = "\n".join(lines)
                    pages_out.append(f"[第 {index + 1} 页]\n" + "\n".join(lines))
            rss = _rss_bytes()
            return {"status": "ok" if total_lines else "empty", "pages": pages_map,
                    "lineCount": total_lines, "text": "\n\n".join(pages_out) if total_lines else "",
                    "rssBytes": rss, "softRestart": rss > RSS_SOFT_RESTART_BYTES}
        except Exception as e:
            return {"status": "error", "error": f"TIFF OCR failed: {e}"}

    # Image file path
    target = file_path
    cleanup = None
    try:
        if ext in {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".heic"}:
            target = _downsample_if_needed(file_path)
            if target != file_path:
                cleanup = target

        res = ocr.predict(target)
        page_lines = _extract_lines_from_predict(res)
        total_lines += len(page_lines)
        pages_out.extend(page_lines)
    except Exception as e:
        rss = _rss_bytes()
        return {
            "status": "error",
            "error": f"image ocr failed: {e}",
            "lineCount": 0,
            "rssBytes": rss,
            "softRestart": rss > RSS_SOFT_RESTART_BYTES,
        }
    finally:
        if cleanup and os.path.exists(cleanup):
            try:
                os.remove(cleanup)
            except OSError:
                pass

    joined = "\n".join(pages_out)
    rss = _rss_bytes()
    status = "ok" if total_lines > 0 and joined.strip() else "empty"
    return {
        "status": status,
        "text": joined if status == "ok" else "",
        "lineCount": total_lines,
        "rssBytes": rss,
        "softRestart": rss > RSS_SOFT_RESTART_BYTES,
    }


def run_ocr(file_path: str, target_pages: list[int] | None = None) -> dict:
    if not os.path.exists(file_path):
        return {"status": "error", "error": "file not found"}
    _start_watchdog()
    try:
        ocr = _init_ocr_engine()
    except Exception as e:
        return {"status": "error", "error": f"ocr init failed: {e}"}
    return run_ocr_with_engine(ocr, file_path, target_pages=target_pages, emit_progress=False)


def run_worker_loop() -> None:
    """Persistent single-process JSONL worker: loads PaddleOCR once per queue run."""
    _start_watchdog()
    try:
        ocr = _init_ocr_engine()
    except Exception as e:
        protocol.write(json.dumps({"type": "fatal", "error": str(e)}, ensure_ascii=False) + "\n")
        protocol.flush()
        sys.exit(1)

    protocol.write(json.dumps({"type": "ready"}, ensure_ascii=False) + "\n")
    protocol.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            protocol.write(
                json.dumps({"type": "result", "status": "error", "error": f"bad json: {e}"}, ensure_ascii=False)
                + "\n"
            )
            protocol.flush()
            continue

        if req.get("cmd") == "quit":
            break

        fp = req.get("file")
        pages = req.get("pages")
        if isinstance(pages, list):
            pages = [int(p) for p in pages if isinstance(p, int) and p >= 1]
            if not pages:
                pages = None
        else:
            pages = None

        try:
            out = run_ocr_with_engine(ocr, str(fp or ""), target_pages=pages, emit_progress=True)
        except Exception as e:
            out = {"status": "error", "error": str(e), "softRestart": False}

        out["type"] = "result"
        protocol.write(json.dumps(out, ensure_ascii=False) + "\n")
        protocol.flush()

        if out.get("softRestart"):
            break


def _parse_cli_args(argv: list[str]) -> tuple[bool, str | None, list[int] | None]:
    worker_mode = False
    file_path = None
    pages = None
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--worker":
            worker_mode = True
            i += 1
        elif arg == "--pages" and i + 1 < len(argv):
            pages = _parse_pages_arg(argv[i + 1])
            i += 2
        elif arg.startswith("--pages="):
            pages = _parse_pages_arg(arg.split("=", 1)[1])
            i += 1
        elif file_path is None:
            file_path = arg
            i += 1
        else:
            i += 1
    return worker_mode, file_path, pages


if __name__ == "__main__":
    # Keep the JSON protocol separate from native library logs on fd 1.
    protocol = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    is_worker, fp, req_pages = _parse_cli_args(sys.argv[1:])
    if is_worker:
        run_worker_loop()
        sys.exit(0)
    if not fp:
        print(json.dumps({"status": "error", "error": "missing file path"}, ensure_ascii=False), file=protocol)
        sys.exit(2)
    result = run_ocr(fp, target_pages=req_pages)
    print(json.dumps(result, ensure_ascii=False), file=protocol)
