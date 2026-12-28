#!/usr/bin/env python3
"""
Folion Beta Word (.docx) 真修订引擎（零外部依赖，纯 Python 3 标准库）
- 读取 .docx 段落（含已有修订合成文本）供展示区就地编辑
- 保存时仅对修改过的段落做段内最小差异（difflib），生成标准 OOXML <w:ins> / <w:del> 真修订
- 作者默认为「律师」（可在应用设置中自定义），保留段落及文字样式，无法安全定位的修改停止写入。
"""

import copy
import errno
import hashlib
import re
import shutil
import datetime
import difflib
import json
import os
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML_NS = "http://www.w3.org/XML/1998/namespace"
W = f"{{{W_NS}}}"
XML_SPACE = f"{{{XML_NS}}}space"

# Register common OOXML namespaces so ElementTree preserves clean prefixes
for prefix, uri in [
    ("w", W_NS),
    ("r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"),
    ("wp", "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"),
    ("a", "http://schemas.openxmlformats.org/drawingml/2006/main"),
    ("pic", "http://schemas.openxmlformats.org/drawingml/2006/picture"),
    ("mc", "http://schemas.openxmlformats.org/markup-compatibility/2006"),
    ("w14", "http://schemas.microsoft.com/office/word/2010/wordml"),
    ("w15", "http://schemas.microsoft.com/office/word/2012/wordml"),
]:
    ET.register_namespace(prefix, uri)



def _serialize_part(root, original):
    """ElementTree omits prefixes referenced only in mc:Ignorable / Requires."""
    from io import BytesIO
    namespaces = {}
    for _, (prefix, uri) in ET.iterparse(BytesIO(original), events=("start-ns",)):
        if not prefix or prefix == "xml":
            continue
        if namespaces.setdefault(prefix, uri) != uri:
            raise ValueError("文档存在同名异义命名空间，请使用 Word 处理")
        if not re.fullmatch(r"ns\d+", prefix):
            ET.register_namespace(prefix, uri)
    data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    emitted = dict(pair for _, pair in ET.iterparse(BytesIO(data), events=("start-ns",)))
    for prefix, uri in namespaces.items():
        if prefix not in emitted:
            root.set("xmlns:" + prefix, uri)
        elif emitted[prefix] != uri:
            raise ValueError("文档命名空间冲突")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def _xml_text(text):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", text)


def _visible_runs(parent):
    # Descend only through inline wrappers, never through deleted text,
    # drawings or a nested paragraph (it has its own paragraph index).
    for child in parent:
        if child.tag == W+"r":
            yield child
        elif child.tag in (W+"ins", W+"hyperlink", W+"smartTag", W+"sdt",
                            W+"sdtContent", W+"customXml", W+"moveTo", W+"fldSimple"):
            yield from _visible_runs(child)


def _run_text(run):
    controls = {W+"tab": "\t", W+"br": "\n", W+"cr": "\n", W+"noBreakHyphen": "‑"}
    return "".join((n.text or "") if n.tag == W+"t" else controls.get(n.tag, "") for n in run)


def _para_effective_text(p_elem: ET.Element) -> str:
    return "".join(_run_text(r) for r in _visible_runs(p_elem))


def _version(stream):
    stream.seek(0)
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(block)
    return digest.hexdigest()


def _first_rpr(p_elem: ET.Element):
    for r in p_elem.iter(f"{W}r"):
        rpr = r.find(f"{W}rPr")
        if rpr is not None:
            return copy.deepcopy(rpr)
    return None


def _max_rev_id(root: ET.Element) -> int:
    mx = 100
    for elem in root.iter():
        v = elem.get(f"{W}id")
        if v and v.isdigit():
            mx = max(mx, int(v))
    return mx


def read_docx_paragraphs(docx_path: str) -> dict:
    with open(docx_path, "rb") as stream, zipfile.ZipFile(stream) as zf:
        version = _version(stream)
        xml_bytes = zf.read("word/document.xml")
    root = ET.fromstring(xml_bytes)
    body = root.find(f"{W}body")
    paragraphs = []
    if body is not None:
        all_p = body.findall(f".//{W}p")
        for idx, p in enumerate(all_p):
            text = _para_effective_text(p)
            paragraphs.append({"index": idx, "text": text, "sourceVersion": version})
    return {"status": "ok", "paragraphs": paragraphs}


def _make_run(text: str, rpr, is_del: bool = False) -> ET.Element:
    r = ET.Element(f"{W}r")
    if rpr is not None:
        r.append(copy.deepcopy(rpr))
    for segment in re.split(r"([\t\n])", text):
        if segment in ("\t", "\n"):
            ET.SubElement(r, W + ("tab" if segment == "\t" else "br"))
        elif segment:
            t = ET.SubElement(r, W + ("delText" if is_del else "t"))
            if segment.startswith(" ") or segment.endswith(" ") or "  " in segment:
                t.set(XML_SPACE, "preserve")
            t.text = segment
    return r


def _changes(old, new):
    # Isolate the changed region first. Frequent characters in long clauses
    # otherwise cause SequenceMatcher to rewrite the entire unchanged tail.
    start = 0
    while start < min(len(old), len(new)) and old[start] == new[start]:
        start += 1
    left, right = len(old), len(new)
    while min(left, right) > start and old[left - 1] == new[right - 1]:
        left -= 1
        right -= 1
    if start:
        yield "equal", 0, start, 0, start
    matcher = difflib.SequenceMatcher(None, old[start:left], new[start:right], autojunk=False)
    for tag, a, b, c, d in matcher.get_opcodes():
        yield tag, a + start, b + start, c + start, d + start
    if left < len(old):
        yield "equal", left, len(old), right, len(new)


def _rpr_key(rpr) -> bytes:
    return b"" if rpr is None else ET.tostring(rpr, encoding="utf-8")


def _append_styled_runs(parent: ET.Element, text: str, rprs: list, is_del: bool = False):
    if not text:
        return
    start = 0
    cur_key = _rpr_key(rprs[0]) if rprs else b""
    for i in range(1, len(text)):
        k = _rpr_key(rprs[i]) if i < len(rprs) else b""
        if k != cur_key:
            parent.append(_make_run(text[start:i], rprs[start] if start < len(rprs) else None, is_del=is_del))
            start = i
            cur_key = k
    parent.append(_make_run(text[start:], rprs[start] if start < len(rprs) else None, is_del=is_del))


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


def _has_complex_structure(p: ET.Element) -> bool:
    # Only plain text runs can safely be reconstructed from per-character formatting.
    return any(
        child.tag != f"{W}pPr" and (
            child.tag != f"{W}r" or
            any(sub.tag not in (W+"rPr", W+"t", W+"tab", W+"br") or
                (sub.tag == W+"br" and sub.attrib) for sub in child)
        ) for child in p
    )


def _try_surgical_inplace_edit(
    p: ET.Element, old_text: str, new_text: str, author: str, now_iso: str, next_id: int
) -> tuple[bool, int]:
    """Map edits to plain text nodes. Keep range markers and protected content in place."""
    runs = []
    cursor = 0
    for child in p:
        if child.tag == W+"r" and all(
            n.tag in (W+"rPr", W+"t", W+"lastRenderedPageBreak") for n in child
        ):
            for node in child:
                if node.tag == W+"t" and node.text:
                    end = cursor + len(node.text)
                    runs.append((cursor, end, child, node))
                    cursor = end
        else:
            wrapper = ET.Element(W+"p")
            wrapper.append(child)
            cursor += len(_para_effective_text(wrapper))

    changes = {}
    for tag, start, end, j1, j2 in _changes(old_text, new_text):
        if tag == "equal":
            continue
        covered = 0
        for left, right, run, node in runs:
            lo, hi = max(start, left), min(end, right)
            if lo > hi or (lo == hi and start != end):
                continue
            # Insert replacement text once, using the first affected run's style.
            replacement = new_text[j1:j2] if covered == 0 else ""
            changes.setdefault(node, []).append((lo-left, hi-left, replacement))
            covered += hi-lo
            if start == end:
                break
        else:
            if start == end:
                return False, next_id
        if covered != end-start:  # e.g. changes inside an existing insertion or hyperlink
            return False, next_id

    result = []
    for child in p:
        if child.tag != W+"r" or not any(n in changes for n in child):
            result.append(child)
            continue
        rpr = child.find(W+"rPr")
        for node in child:
            if node.tag == W+"rPr":
                continue
            if node not in changes:
                fragment = ET.Element(W+"r", child.attrib)
                if rpr is not None:
                    fragment.append(copy.deepcopy(rpr))
                fragment.append(node)
                result.append(fragment)
                continue
            offset = 0
            for lo, hi, replacement in changes[node]:
                if lo > offset:
                    result.append(_make_run(node.text[offset:lo], rpr))
                for kind, text in (("del", node.text[lo:hi]), ("ins", replacement)):
                    if text:
                        rev = ET.Element(W+kind, {W+"id": str(next_id), W+"author": author, W+"date": now_iso})
                        next_id += 1
                        rev.append(_make_run(text, rpr, is_del=kind == "del"))
                        result.append(rev)
                offset = hi
            if offset < len(node.text):
                result.append(_make_run(node.text[offset:], rpr))
    p[:] = result
    return True, next_id


def apply_docx_redlines(docx_path: str, edits: list, author: str = "律师", expected_version=None, *, in_place=False) -> dict:
    # Serialize writers using the opened original. A waiting writer must
    # also check that the path still identifies that same version.
    import fcntl
    with open(docx_path, "rb") as source:
        try:
            fcntl.flock(source, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {"status": "error", "error": "其他窗口正在写入 Word 文件，请稍后重试"}
        version = _version(source)
        if expected_version is not None and version != expected_version:
            return _conflict()
        return _apply_locked(docx_path, edits, author, source, version, in_place)


def _conflict():
    return {"status": "error", "error": "Word 文件已变更，未写入修订。请保留当前修改并重新打开最新文件。"}


def _apply_locked(docx_path, edits, author, source, version, in_place):
    """
    edits: list of {"index": int, "newText": str}
    Modifies ONLY paragraphs whose text actually changed, inserting minimal inline w:ins / w:del
    while preserving run-level character styles, bookmarks, comments, and historical w:del.
    """
    edit_map = {}
    if not isinstance(edits, list):
        return {"status": "error", "error": "修订数据应为段落列表"}
    for edit in edits:
        if not isinstance(edit, dict) or type(edit.get("index")) is not int or not isinstance(edit.get("newText"), str):
            return {"status": "error", "error": "段落编号或修订文本无效，未写入任何修改"}
        idx = edit["index"]
        if idx in edit_map:
            return {"status": "error", "error": "段落编号重复，未写入任何修改"}
        edit_map[idx] = _xml_text(edit["newText"]).replace("\r\n", "\n").replace("\r", "\n")
    author = _xml_text(author)
    if not edit_map:
        return {"status": "ok", "changedCount": 0, "author": author, "savedPath": docx_path}

    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    with zipfile.ZipFile(source) as zf:
        xml_bytes = zf.read("word/document.xml")

    root = ET.fromstring(xml_bytes)
    body = root.find(f"{W}body")
    if body is None:
        return {"status": "error", "error": "Invalid docx body"}

    next_id = _max_rev_id(root) + 1
    changed_count = 0
    all_p = body.findall(f".//{W}p")

    if any(idx < 0 or idx >= len(all_p) for idx in edit_map):
        return {"status": "error", "error": "段落编号超出文档范围，未写入任何修改"}

    for idx, new_text in edit_map.items():
        p = all_p[idx]
        old_text = _para_effective_text(p)
        if old_text == new_text:
            continue

        # #15 Preserve historical w:ins, w:hyperlink, w:tab by surgical in-place run patching!
        if _has_complex_structure(p):
            ok_surgical, next_id = _try_surgical_inplace_edit(
                p, old_text, new_text, author, now_iso, next_id
            )
            if ok_surgical and _para_effective_text(p) == new_text:
                changed_count += 1
                continue
            return {
                "status": "error",
                "error": f"第 {idx + 1} 段包含既有修订记录、超链接或制表符且本次修改跨越多处复杂节点，为防止损坏原文档结构已中止自动改写，请使用 Word 手动修改该段。",
            }

        changed_count += 1
        char_rprs = [run.find(W+"rPr") for run in _visible_runs(p) for _ in _run_text(run)]
        fallback_rpr = _first_rpr(p)
        ppr = p.find(f"{W}pPr")
        ppr_copy = copy.deepcopy(ppr) if ppr is not None else None

        for child in list(p):
            p.remove(child)
        if ppr_copy is not None:
            p.append(ppr_copy)

        for tag, i1, i2, j1, j2 in _changes(old_text, new_text):
            neighbor_rpr = (
                char_rprs[i1]
                if i1 < len(char_rprs)
                else (char_rprs[i1 - 1] if i1 > 0 and i1 - 1 < len(char_rprs) else fallback_rpr)
            )
            if tag == "equal":
                seg = old_text[i1:i2]
                if seg:
                    _append_styled_runs(p, seg, char_rprs[i1:i2], is_del=False)
            elif tag == "delete":
                seg = old_text[i1:i2]
                if seg:
                    del_el = ET.Element(
                        f"{W}del",
                        {f"{W}id": str(next_id), f"{W}author": author, f"{W}date": now_iso},
                    )
                    next_id += 1
                    _append_styled_runs(del_el, seg, char_rprs[i1:i2], is_del=True)
                    p.append(del_el)
            elif tag == "insert":
                seg = new_text[j1:j2]
                if seg:
                    ins_el = ET.Element(
                        f"{W}ins",
                        {f"{W}id": str(next_id), f"{W}author": author, f"{W}date": now_iso},
                    )
                    next_id += 1
                    ins_el.append(_make_run(seg, neighbor_rpr, is_del=False))
                    p.append(ins_el)
            elif tag == "replace":
                old_seg = old_text[i1:i2]
                new_seg = new_text[j1:j2]
                if old_seg:
                    del_el = ET.Element(
                        f"{W}del",
                        {f"{W}id": str(next_id), f"{W}author": author, f"{W}date": now_iso},
                    )
                    next_id += 1
                    _append_styled_runs(del_el, old_seg, char_rprs[i1:i2], is_del=True)
                    p.append(del_el)
                if new_seg:
                    ins_el = ET.Element(
                        f"{W}ins",
                        {f"{W}id": str(next_id), f"{W}author": author, f"{W}date": now_iso},
                    )
                    next_id += 1
                    ins_el.append(_make_run(new_seg, neighbor_rpr, is_del=False))
                    p.append(ins_el)

    if any(_para_effective_text(all_p[i]) != text for i, text in edit_map.items()):
        return {"status": "error", "error": "修订回读不一致，已停止保存"}
    if changed_count == 0:
        return {"status": "ok", "changedCount": 0, "author": author, "savedPath": docx_path}

    target_out = docx_path

    new_xml = _serialize_part(root, xml_bytes)

    # Atomic write back to docx preserving all other zip entries untouched
    fd, tmp_zip = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(docx_path)), prefix=".folion-", suffix=".docx")
    os.close(fd)
    try:
        with zipfile.ZipFile(source) as zin, zipfile.ZipFile(
            tmp_zip, "w", compression=zipfile.ZIP_DEFLATED
        ) as zout:
            for item in zin.infolist():
                if item.filename == "word/document.xml":
                    zout.writestr(item, new_xml)
                elif item.filename == "word/settings.xml":
                    settings_bytes = zin.read(item.filename)
                    s_root = ET.fromstring(settings_bytes)
                    tracking = s_root.find(W+"trackRevisions")
                    if tracking is None:
                        tracking = ET.SubElement(s_root, W+"trackRevisions")
                    tracking.attrib.pop(W+"val", None)
                    zout.writestr(item, _serialize_part(s_root, settings_bytes))
                else:
                    zout.writestr(item, zin.read(item.filename))
        with open(docx_path, "rb") as current:
            if not os.path.samestat(os.fstat(source.fileno()), os.fstat(current.fileno())) or _version(current) != version:
                return _conflict()
        shutil.copymode(docx_path, tmp_zip)
        os.replace(tmp_zip, target_out)
    finally:
        if os.path.exists(tmp_zip):
            try:
                os.remove(tmp_zip)
            except OSError:
                pass

    return {
        "status": "ok",
        "changedCount": changed_count,
        "author": author,
        "savedPath": target_out,
    }


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({"status": "error", "error": "usage: read|apply <docx> [edits_json]"}))
        sys.exit(2)
    cmd = sys.argv[1]
    target = sys.argv[2]
    try:
        if cmd == "read":
            print(json.dumps(read_docx_paragraphs(target), ensure_ascii=False))
        elif cmd == "apply":
            edits_raw = sys.stdin.read() if len(sys.argv) < 4 else sys.argv[3]
            if edits_raw.startswith("@"):
                with open(edits_raw[1:], "r", encoding="utf-8") as ef:
                    edits = json.load(ef)
            else:
                edits = json.loads(edits_raw)
            author = sys.argv[4] if len(sys.argv) >= 5 and sys.argv[4].strip() else "律师"
            expected = sys.argv[5] if len(sys.argv) >= 6 else None
            print(json.dumps(apply_docx_redlines(target, edits, author, expected, in_place=sys.argv[6:] == ["--in-place"]), ensure_ascii=False))
        else:
            print(json.dumps({"status": "error", "error": f"unknown command: {cmd}"}))
            sys.exit(2)
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
