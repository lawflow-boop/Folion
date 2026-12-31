#!/usr/bin/env python3
"""Folion Beta local PDF toolkit:
1) merge_bates: Merge multiple PDFs into a continuous evidence bundle with Bates/page stamps and exact page-range table.
2) redact: True irreversible PDF redaction (removes underlying text & pixels) for Chinese ID/Bank/Phone patterns and custom terms.
Strictly offline local execution via PyMuPDF (fitz). Never modifies source files.
"""

import json
import os
import re
import shutil
import sys
import tempfile

try:
    import fitz  # PyMuPDF
except Exception as e:
    print(json.dumps({"ok": False, "error": f"本机缺少 PyMuPDF (fitz) 依赖：{e}"}, ensure_ascii=False))
    sys.exit(1)


def pick_cjk_font():
    candidates = [
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/Supplemental/Songti.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
    ]
    for p in candidates:
        if os.path.exists(p):
            return p
    return None


def cmd_merge_bates(payload):
    files = payload.get("files", [])
    output_path = payload.get("outputPath", "")
    prefix = payload.get("prefix", "").strip()
    start_num = payload.get("startNumber", 1)
    position = payload.get("position", "bottom-right")
    stamp_enabled = bool(payload.get("stampEnabled", True))

    if not files:
        return {"ok": False, "error": "未提供需要合并的 PDF 文件"}
    if type(start_num) is not int or not 1 <= start_num <= 0xFFFFFFFF:
        return {"ok": False, "error": "起始页码须为有效正整数"}
    if not output_path:
        return {"ok": False, "error": "未指定输出路径"}

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    out_doc = fitz.open()
    page_ranges = []
    cursor = start_num

    for item in files:
        src_path = item.get("path", "")
        file_name = item.get("fileName", os.path.basename(src_path))
        rel_path = item.get("relPath", file_name)
        if not os.path.exists(src_path):
            out_doc.close()
            return {"ok": False, "error": f"源文件不存在：{file_name}"}
        src = fitz.open(src_path)
        if src.needs_pass:
            src.close()
            out_doc.close()
            return {"ok": False, "error": f"PDF 受密码保护：{file_name}"}
        count = len(src)
        if count == 0:
            src.close()
            out_doc.close()
            return {"ok": False, "error": f"PDF 不含任何页面，无法汇编：{file_name}"}
        if cursor + count - 1 > 0xFFFFFFFF:
            src.close()
            out_doc.close()
            return {"ok": False, "error": "末页页码超出可用范围，请调低起始页码"}
        out_doc.insert_pdf(src)
        src.close()
        page_ranges.append({
            "fileName": file_name,
            "relPath": rel_path,
            "startPage": cursor,
            "endPage": cursor + count - 1,
            "pageCount": count,
        })
        cursor += count

    total_pages = len(out_doc)
    font_path = pick_cjk_font()

    if stamp_enabled and total_pages > 0:
        for idx in range(total_pages):
            page = out_doc[idx]
            page.wrap_contents()
            pno = start_num + idx
            count_label = "共" if start_num == 1 else "本册共"
            label = f"第 {pno} 页 / {count_label} {total_pages} 页"
            if prefix:
                label = f"{prefix}-{pno:03d}  ({label})"
            rect = page.rect
            rot = page.rotation % 360
            derot = page.derotation_matrix
            align = 1 if position == "bottom-center" else 2

            stamped = False
            for fs_size, box_h, bottom_pad in ((9.5, 20.0, 28.0), (8.5, 24.0, 32.0), (7.5, 28.0, 34.0)):
                box_w = min(260.0, max(60.0, rect.width - 24.0))
                margin_x = min(24.0, max(8.0, (rect.width - box_w) / 2.0))
                if position == "bottom-center":
                    x0 = rect.x0 + (rect.width - box_w) / 2.0
                else:
                    x0 = rect.x1 - box_w - margin_x
                y0 = max(rect.y0 + 2.0, rect.y1 - bottom_pad)
                y1 = min(rect.y1 - 2.0, y0 + box_h)
                tb_vis = fitz.Rect(x0, y0, x0 + box_w, y1)
                tb_draw = tb_vis * derot
                rc = page.insert_textbox(
                    tb_draw, label, fontsize=fs_size,
                    fontname="cjk_bates" if font_path else "china-s",
                    fontfile=font_path, color=(0.15, 0.15, 0.18),
                    align=align, rotate=rot,
                )
                if rc >= 0:
                    stamped = True
                    break

            if not stamped:
                out_doc.close()
                return {
                    "ok": False,
                    "error": f"第 {idx + 1} 页（旋转 {rot}°）页码盖印空间不足，写入失败",
                }

    if payload.get("stampEnabled", True):
        out_doc.subset_fonts()
    out_doc.save(output_path, garbage=3, deflate=True)
    out_doc.close()
    return {
        "ok": True,
        "outputPath": output_path,
        "totalPages": total_pages,
        "pageRanges": page_ranges,
    }


# Keep one character per glyph so offsets still map to the original boxes.
# Do not use \s: it also matches our hard table boundary (\x1f).
_NUMBER_SPACES = " \t\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u202f\u205f\u3000\ufeff"
_NUMBER_TRANSLATION = str.maketrans({
    **dict(zip("０１２３４５６７８９Ｘｘ．", "0123456789Xx.")),
    **dict.fromkeys(_NUMBER_SPACES, " "),
    **dict.fromkeys("－—–‐‑‒−\xad", "-"),
})


def _normalize_digits(s: str) -> str:
    return s.translate(_NUMBER_TRANSLATION)


def _is_currency_context(text: str, start: int, end: int) -> bool:
    """Protect RMB/currency amounts like '人民币13800000000元整' from being misidentified as phone numbers,
    while NOT misclassifying '13800000000元旦' as a currency amount."""
    before = text[max(0, start - 8) : start]
    after = text[end : min(len(text), end + 6)]
    if re.search(r"(人民币|金额|合计|总计|价款|货款|工程款|¥|￥)\s*$", before):
        return True
    if re.match(r"^\s*(万元|亿元|美元|港币|元整|元(?![旦宵帅首老气素年朝代勋音件器]))", after):
        return True
    return False


def _collect_table_cells_and_rules(page):
    """Collect drawn table cell boxes and horizontal divider lines so numbers in
    different table cells/rows are NEVER stitched together into a fake phone number (#P0-7)."""
    import contextlib, io
    cell_rects = []
    try:
        # Redirect stdout so PyMuPDF's `pymupdf_layout` tip NEVER pollutes CLI JSON stdout!
        with contextlib.redirect_stdout(io.StringIO()):
            tabs = page.find_tables()
        for t in getattr(tabs, "tables", []):
            for c in getattr(t, "cells", []):
                if c:
                    cell_rects.append(fitz.Rect(c))
    except Exception:
        pass
    h_rules = []
    try:
        for d in page.get_drawings():
            r = d.get("rect")
            if not r or r.width < 24:
                continue
            if r.height <= 3.0:
                h_rules.append(fitz.Rect(r))
            else:
                # Rectangle table cells have horizontal borders at y0 and y1
                h_rules.append(fitz.Rect(r.x0, r.y0, r.x1, r.y0))
                h_rules.append(fitz.Rect(r.x0, r.y1, r.x1, r.y1))
    except Exception:
        pass
    return cell_rects, h_rules


def _cell_index_of(rect, cell_rects):
    if rect is None or not cell_rects:
        return -1
    cx = (rect.x0 + rect.x1) / 2.0
    cy = (rect.y0 + rect.y1) / 2.0
    for idx, cr in enumerate(cell_rects):
        if cr.x0 - 1.0 <= cx <= cr.x1 + 1.0 and cr.y0 - 1.0 <= cy <= cr.y1 + 1.0:
            return idx
    return -1


def _has_horizontal_rule_between(prev_rect, cur_rect, h_rules):
    if prev_rect is None or cur_rect is None or not h_rules:
        return False
    y_top = min(prev_rect.y1, cur_rect.y0) - 2.0
    y_bot = max(prev_rect.y1, cur_rect.y0) + 2.0
    x_min = min(prev_rect.x0, cur_rect.x0)
    x_max = max(prev_rect.x1, cur_rect.x1)
    for hr in h_rules:
        if y_top <= (hr.y0 + hr.y1) / 2.0 <= y_bot and hr.x0 <= x_max and hr.x1 >= x_min:
            return True
    return False


PHONE_FIELD_RE = re.compile(
    r"(?:电话|手机|联络|联系|传真|固话|号码|Tel|Phone|Mobile|Cell)",
    re.IGNORECASE,
)

AMOUNT_QTY_FIELD_RE = re.compile(
    r"(?:价款|金额|总价|单价|首期款|尾款|款项|费用|货款|工程款|违约金|利息|本金|合计|总计|小计|人民币|万元|亿元|元[）)整]?|数量|笔数|件数|面积|重量|转账笔数|结算明细|收付款明细)",
    re.IGNORECASE,
)


def _is_pure_numeric_line(text: str) -> bool:
    s = _normalize_digits(text).strip()
    if not s:
        return False
    return bool(re.fullmatch(r"[\+\d\s\-\.,，、¥￥元万元整/]+", s))


def _line_context_flags(lines_info, idx: int):
    """Determine (is_phone_ctx, is_amount_ctx, row_label_text, col_header_text) for line `idx`
    using strict 2D geometry: same-row left label + same-column nearest header above."""
    cur = lines_info[idx]
    cur_rect = cur["rect"]
    if cur_rect is None:
        return False, False, "", ""

    cur_h = max(cur_rect.height, 8.0)
    cur_cy = (cur_rect.y0 + cur_rect.y1) / 2.0

    # 1. Same-row left non-numeric label (e.g., "首期款", "尾款", "总价", "联系电话：")
    row_label = ""
    best_row_x1 = -1e9
    for j, other in enumerate(lines_info):
        if j == idx or other["rect"] is None or other["is_numeric"]:
            continue
        orect = other["rect"]
        ocy = (orect.y0 + orect.y1) / 2.0
        oh = max(orect.height, 8.0)
        if abs(ocy - cur_cy) <= max(cur_h, oh) * 0.85 and orect.x1 <= cur_rect.x0 + 4.0:
            if orect.x1 > best_row_x1:
                best_row_x1 = orect.x1
                row_label = other["text"].strip()

    # 2. Nearest non-numeric header above in overlapping horizontal column (e.g., "联系电话", "合同价款（元）", "笔数  合同价款（元）")
    col_header = ""
    best_hdr_y1 = -1e9
    for j, other in enumerate(lines_info):
        if j == idx or other["rect"] is None or other["is_numeric"]:
            continue
        orect = other["rect"]
        if orect.y1 <= cur_rect.y0 + 3.0 and (cur_rect.y0 - orect.y1) <= 220.0:
            # Horizontal overlap or left-alignment proximity
            x_overlap = orect.x0 <= cur_rect.x1 + 16.0 and orect.x1 >= cur_rect.x0 - 16.0
            if x_overlap and orect.y1 > best_hdr_y1:
                best_hdr_y1 = orect.y1
                col_header = other["text"].strip()

    # 3. Also check immediate below explanatory caption (e.g., "上方数字依次为转账笔数、合计转账金额（元）")
    below_note = ""
    for j, other in enumerate(lines_info):
        if j == idx or other["rect"] is None or other["is_numeric"]:
            continue
        orect = other["rect"]
        if 0.0 <= (orect.y0 - cur_rect.y1) <= 120.0:
            txt = other["text"].strip()
            if "上方数字" in txt or "以上金额" in txt or "合计转账金额" in txt:
                below_note = txt
                break

    # Extract non-numeric prefix inside the same line itself (e.g., "联系电话：138 0000 0000")
    cur_text = cur["text"]
    inline_non_num = re.sub(r"[\d\s\-\.,\+]+", "", cur_text)

    combined_ctx = f"{row_label} {col_header} {inline_non_num} {below_note}"
    has_phone_kw = bool(PHONE_FIELD_RE.search(combined_ctx))
    has_amount_kw = bool(AMOUNT_QTY_FIELD_RE.search(combined_ctx))

    is_phone_ctx = has_phone_kw and not has_amount_kw
    is_amount_ctx = has_amount_kw and not has_phone_kw
    return is_phone_ctx, is_amount_ctx, row_label, col_header


def _extract_page_char_map(page):
    """Return (page_text, char_rects, char_ctx) where all 3 lists have identical length.
    `char_ctx[i]` is a tuple (is_phone_ctx, is_amount_ctx) derived from 2D table/field geometry.
    Separates different table cells, horizontal rules, distinct row-labeled rows, amount columns,
    and wide non-phone column gaps with a hard barrier (\x1f)."""
    raw = page.get_text("rawdict")
    cell_rects, h_rules = _collect_table_cells_and_rules(page)

    # Pass 1: collect all raw lines with exact bboxes & char lists
    lines_info = []
    for block in raw.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            raw_chars = []
            for span in line.get("spans", []):
                span_size = float(span.get("size") or 10.0)
                for ch in span.get("chars", []):
                    c = ch.get("c", "")
                    if not c:
                        continue
                    bbox = ch.get("bbox")
                    r = fitz.Rect(bbox) if bbox else None
                    raw_chars.append((c, r, span_size))
            if not raw_chars:
                continue
            line_text = "".join(c for c, _, _ in raw_chars)
            cur_rect = fitz.Rect(line["bbox"]) if line.get("bbox") else None
            cur_cell_idx = _cell_index_of(cur_rect, cell_rects)
            lines_info.append(
                {
                    "raw_chars": raw_chars,
                    "text": line_text,
                    "rect": cur_rect,
                    "cell_idx": cur_cell_idx,
                    "is_numeric": _is_pure_numeric_line(line_text),
                }
            )

    # Pass 2: compute 2D geometric field context for every line
    for i in range(len(lines_info)):
        is_phone_ctx, is_amount_ctx, row_label, col_header = _line_context_flags(lines_info, i)
        lines_info[i]["is_phone_ctx"] = is_phone_ctx
        lines_info[i]["is_amount_ctx"] = is_amount_ctx
        lines_info[i]["row_label"] = row_label
        lines_info[i]["col_header"] = col_header

    # Pass 3: assemble character stream with semantic barriers
    chars = []
    rects = []
    ctxs = []
    prev_info = None

    for info in lines_info:
        is_phone_ctx = info["is_phone_ctx"]
        is_amount_ctx = info["is_amount_ctx"]
        cur_ctx = (is_phone_ctx, is_amount_ctx)

        line_chars = []
        line_rects = []
        line_ctxs = []
        prev_ch_rect = None
        consec_spaces = 0

        for c, r, span_size in info["raw_chars"]:
            if c in _NUMBER_SPACES:
                consec_spaces += 1
                # In explicit phone fields allow wide grouping spaces (e.g., "138     0000     0000");
                # outside phone fields, >=4 spaces indicate separate table columns!
                if not is_phone_ctx and consec_spaces >= 4:
                    line_chars.append("\x1f")
                    line_rects.append(None)
                    line_ctxs.append((False, is_amount_ctx))
                    prev_ch_rect = r
                    continue
            else:
                # Wide horizontal x-gap splits columns outside explicit phone fields
                gap_limit = max(span_size * 5.5, 48.0) if is_phone_ctx else max(span_size * 3.0, 24.0)
                if prev_ch_rect is not None and r is not None and (r.x0 - prev_ch_rect.x1) > gap_limit:
                    line_chars.append("\x1f")
                    line_rects.append(None)
                    line_ctxs.append((False, is_amount_ctx))
                consec_spaces = 0
            line_chars.append(c)
            line_rects.append(r)
            line_ctxs.append(cur_ctx)
            if r is not None:
                prev_ch_rect = r

        if not line_chars:
            continue

        cur_rect = info["rect"]
        if prev_info is not None and prev_info["rect"] is not None and cur_rect is not None:
            prev_rect = prev_info["rect"]
            line_h = max(prev_rect.height, cur_rect.height, 8.0)
            different_cells = (
                (prev_info["cell_idx"] != -1 or info["cell_idx"] != -1)
                and prev_info["cell_idx"] != info["cell_idx"]
            )
            has_rule = _has_horizontal_rule_between(prev_rect, cur_rect, h_rules)
            is_below = (
                cur_rect.y0 >= prev_rect.y0 + line_h * 0.45
                and cur_rect.y0 <= prev_rect.y1 + line_h * 4.5
            )
            same_column = (
                cur_rect.x0 <= prev_rect.x1 + line_h * 2.5
                and cur_rect.x1 >= prev_rect.x0 - line_h * 2.5
            )

            # Two rows with DIFFERENT same-row left labels (e.g., "首期款" vs "尾款") are ALWAYS distinct table rows!
            distinct_row_labels = bool(
                prev_info["row_label"]
                and info["row_label"]
                and prev_info["row_label"] != info["row_label"]
            )
            # Never stitch across lines inside an amount/quantity column!
            either_amount_ctx = prev_info["is_amount_ctx"] or is_amount_ctx
            # Separate explicit decimal/comma/currency standalone numbers
            prev_str = prev_info["text"].strip()
            cur_str = info["text"].strip()
            has_decimal_or_currency = (
                prev_info["is_numeric"]
                and info["is_numeric"]
                and (
                    "," in prev_str
                    or "." in prev_str
                    or "元" in prev_str
                    or "," in cur_str
                    or "." in cur_str
                    or "元" in cur_str
                )
            )

            can_join = (
                is_below
                and same_column
                and not different_cells
                and not has_rule
                and not distinct_row_labels
                and not either_amount_ctx
                and not has_decimal_or_currency
            )
            if can_join:
                chars.append("\n")
                rects.append(None)
                ctxs.append((prev_info["is_phone_ctx"] or is_phone_ctx, False))
            else:
                chars.append("\x1f")
                rects.append(None)
                ctxs.append((False, either_amount_ctx))
        elif prev_info is not None:
            chars.append("\x1f")
            rects.append(None)
            ctxs.append((False, False))

        chars.extend(line_chars)
        rects.extend(line_rects)
        ctxs.extend(line_ctxs)
        prev_info = info

    return "".join(chars), rects, ctxs


def _merge_line_rects(rects_slice):
    """Merge contiguous character boxes on the same horizontal line into clean redaction rects."""
    valid = [r for r in rects_slice if r is not None and not r.is_empty]
    if not valid:
        return []
    merged = [fitz.Rect(valid[0])]
    for r in valid[1:]:
        prev = merged[-1]
        # Same line if vertical centers are close
        prev_cy = (prev.y0 + prev.y1) / 2.0
        cur_cy = (r.y0 + r.y1) / 2.0
        line_h = max(prev.height, r.height, 4.0)
        if abs(prev_cy - cur_cy) <= line_h * 0.65 and r.x0 <= prev.x1 + line_h * 2.5:
            prev.include_rect(r)
        else:
            merged.append(fitz.Rect(r))
    return merged


def _span_ctx(char_ctx, s_idx: int, e_idx: int):
    in_phone = any(c[0] for c in char_ctx[s_idx:e_idx])
    in_amount = any(c[1] for c in char_ctx[s_idx:e_idx])
    return in_phone, in_amount


def _is_single_dot_decimal(phone_body: str) -> bool:
    """Reject genuine decimal amounts like '138000000.00' or '1380000000.0',
    while allowing multi-dot grouped phones like '138.000.000.00' or '138.0000.0000'."""
    return phone_body.count(".") == 1 and bool(re.fullmatch(r"\d+\.\d{1,2}", phone_body))


_SEP = r"[ \t\r\n-]{0,5}"
ID_CARD_PAT = re.compile(
    r"(?<![\dA-Za-z])" + _SEP.join(
        [r"[1-9]"] + [r"\d"] * 5 + [rf"(?:1{_SEP}9|2{_SEP}0)", r"\d", r"\d",
         rf"(?:0{_SEP}[1-9]|1{_SEP}[0-2])", rf"(?:0{_SEP}[1-9]|[12]{_SEP}\d|3{_SEP}[01])"]
        + [r"\d"] * 3 + [r"[\dXx]"]
    ) + r"(?![\dA-Za-z])"
)
BANK_CARD_PAT = re.compile(rf"(?<!\d)\d(?:{_SEP}\d){{15,18}}(?!\d)")
_NEXT_NUMBER_GROUP = re.compile(rf"{_SEP}\d")
PHONE_PAT = re.compile(
    r"(?:(?<!\d)(?:\+|00)?86[ \t\-\r\n]{0,4}|(?<!\d))("
    r"1(?:[ \t\-\.\r\n]{0,6}[3-9])(?:[ \t\-\.\r\n]{0,6}\d){9}"
    r")(?!\d|\.\d)"
)


_STANDALONE_MOBILE = re.compile(r"1[3-9]\d{9}(?!\d)")


def _bank_card_matches(text):
    """Check overlapping starts too: a preceding year or phone may otherwise
    consume the first groups of a card and leave its last digits visible.
    Prefer disjoint hits when two complete numbers are side by side.
    """
    # A card candidate may start *inside* the first grouped mobile.
    # Separate adjacent phones before searching, not just at match.start().
    # Keep offsets unchanged and never cross a table boundary.
    previous = None
    masked = None
    for phone in PHONE_PAT.finditer(text):
        if previous and re.fullmatch(_SEP, text[previous.end():phone.start()]):
            if masked is None:
                masked = list(text)
            masked[previous.start():phone.end()] = ["\x1f"] * (phone.end() - previous.start())
        previous = phone
    if masked is not None:
        text = "".join(masked)
    pos = 0
    while (match := BANK_CARD_PAT.search(text, pos)) is not None:
        # Keep a separate 11-digit mobile out of a neighboring card.
        mobile = _STANDALONE_MOBILE.match(text, match.start())
        if mobile:
            group = _NEXT_NUMBER_GROUP.match(text, mobile.end())
            if group and BANK_CARD_PAT.match(text, group.end() - 1):
                pos = group.end() - 1
                continue
        yield match
        pos = match.end()
        following = _NEXT_NUMBER_GROUP.match(text, pos)
        if not following:
            continue
        next_start = following.end() - 1
        if BANK_CARD_PAT.match(text, next_start) or _STANDALONE_MOBILE.match(text, next_start):
            continue
        # The next group cannot start a complete card. Retry from the
        # next group inside this hit, keeping the same original offsets.
        pos = match.start() + 1


def _find_phone_matches(page_text: str, norm_text: str, char_ctx):
    """Unified 11-digit PRC mobile matcher supporting arbitrary groupings (2/3/4-part, 1-6 spaces,
    hyphens, dots, +86/0086, cross-line splits) while strictly respecting 2D table/amount context."""
    hits = []
    conflicts = []
    for m in PHONE_PAT.finditer(norm_text):
        s_idx, e_idx = m.start(1), m.end(1)
        phone_body = m.group(1)
        digits_only = re.sub(r"\D", "", phone_body)
        if len(digits_only) != 11:
            continue
        if _is_single_dot_decimal(phone_body):
            continue

        in_phone_ctx, in_amount_ctx = _span_ctx(char_ctx, s_idx, e_idx)
        # Local prefix overrides mixed-line ambiguity (e.g., "电话：138  00000000，合同价款：50000元")
        local_before = page_text[max(0, s_idx - 12) : s_idx]
        if PHONE_FIELD_RE.search(local_before) and not AMOUNT_QTY_FIELD_RE.search(local_before):
            in_phone_ctx = True
            in_amount_ctx = False

        # Protect currency / quantity columns & inline currency contexts (e.g. bordered 13800000000 元)
        if in_amount_ctx or _is_currency_context(page_text, s_idx, e_idx):
            conflicts.append((s_idx, e_idx))
            continue

        # Outside explicit phone fields, a horizontal 2-part split with >=2 spaces (e.g. "138  50000000")
        # may be two unlabeled table columns; hold back and mark for manual review instead of mis-redacting!
        if (
            not in_phone_ctx
            and "\n" not in phone_body
            and "\r" not in phone_body
            and re.search(r"[ \t]{2,}", phone_body)
        ):
            groups = [g for g in re.split(r"[ \t\-\.]+", phone_body) if g]
            if len(groups) < 3:
                conflicts.append((s_idx, e_idx))
                continue

        hits.append((s_idx, e_idx))
    return hits, conflicts


def _find_sensitive_spans_in_string(
    raw_text: str,
    redact_id_card: bool,
    redact_bank_card: bool,
    redact_phone: bool,
    custom_terms,
):
    """Detect sensitive spans in plain strings (annotations, links, metadata, form widgets)."""
    if not raw_text:
        return []
    norm = _normalize_digits(raw_text)
    spans = []

    if redact_id_card:
        for m in ID_CARD_PAT.finditer(norm):
            spans.append((m.start(), m.end()))

    if redact_bank_card:
        for m in _bank_card_matches(norm):
            digits_only = re.sub(r"\D", "", norm[m.start() : m.end()])
            if 16 <= len(digits_only) and not _is_currency_context(raw_text, m.start(), m.end()):
                spans.append((m.start(), m.end()))

    if redact_phone:
        for m in PHONE_PAT.finditer(norm):
            s_idx, e_idx = m.start(1), m.end(1)
            phone_body = m.group(1)
            digits_only = re.sub(r"\D", "", phone_body)
            if len(digits_only) != 11 or _is_single_dot_decimal(phone_body):
                continue
            local_before = raw_text[max(0, s_idx - 12) : s_idx]
            in_phone_ctx = bool(PHONE_FIELD_RE.search(local_before))
            if not in_phone_ctx and _is_currency_context(raw_text, s_idx, e_idx):
                continue
            spans.append((s_idx, e_idx))

    for term in custom_terms:
        if not term:
            continue
        for m in re.finditer(re.escape(term), raw_text, flags=re.IGNORECASE):
            spans.append((m.start(), m.end()))

    return _merge_spans(spans)


def _merge_spans(spans):
    if not spans:
        return []
    spans.sort()
    merged = [spans[0]]
    for s, e in spans[1:]:
        ps, pe = merged[-1]
        if s <= pe:
            merged[-1] = (ps, max(pe, e))
        else:
            merged.append((s, e))
    return merged


def _redact_plain_string(
    raw_text: str,
    redact_id_card: bool,
    redact_bank_card: bool,
    redact_phone: bool,
    custom_terms,
    replacement: str = "[已脱敏]",
):
    spans = _find_sensitive_spans_in_string(
        raw_text, redact_id_card, redact_bank_card, redact_phone, custom_terms
    )
    if not spans:
        return raw_text, 0
    parts = []
    pos = 0
    for s, e in spans:
        parts.append(raw_text[pos:s])
        parts.append(replacement)
        pos = e
    parts.append(raw_text[pos:])
    return "".join(parts), len(spans)


def _has_broad_phone_residual(raw_text: str) -> bool:
    """Independent fallback check for residual 11-digit PRC phone patterns (including dot/space/hyphen groupings),
    excluding single-dot decimals and explicit currency contexts."""
    if not raw_text:
        return False
    norm = _normalize_digits(raw_text)
    for m in PHONE_PAT.finditer(norm):
        s_idx, e_idx = m.start(1), m.end(1)
        body = m.group(1)
        if len(re.sub(r"\D", "", body)) != 11 or _is_single_dot_decimal(body):
            continue
        local_before = raw_text[max(0, s_idx - 12) : s_idx]
        if not PHONE_FIELD_RE.search(local_before) and _is_currency_context(raw_text, s_idx, e_idx):
            continue
        return True
    return False


def _get_xref_string(doc, xref: int, key: str) -> str:
    if not xref or xref <= 0:
        return ""
    try:
        ktype, kval = doc.xref_get_key(xref, key)
    except Exception:
        return ""
    if ktype == "string" and kval:
        return str(kval)
    return ""


def _get_parent_xref(doc, xref: int) -> int:
    if not xref or xref <= 0:
        return 0
    try:
        ktype, kval = doc.xref_get_key(xref, "Parent")
    except Exception:
        return 0
    if ktype == "xref" and kval:
        m = re.match(r"^\s*(\d+)\s+\d+\s+R\s*$", str(kval))
        if m:
            return int(m.group(1))
    return 0


def _inspect_attachment_payload(
    raw_bytes: bytes,
    redact_id_card: bool,
    redact_bank_card: bool,
    redact_phone: bool,
    custom_terms,
) -> str:
    """Inspect embedded attachment bytes safely without modifying or dropping the attachment.
    Returns: 'clean' | 'sensitive' | 'uninspectable'."""
    if not raw_bytes:
        return "clean"

    binary_magics = (
        b"%PDF-",
        b"PK\x03\x04",
        b"\x89PNG\r\n\x1a\n",
        b"\xff\xd8\xff",
        b"GIF8",
        b"\xd0\xcf\x11\xe0",
        b"Rar!",
        b"\x1f\x8b",
    )
    if any(raw_bytes.startswith(sig) for sig in binary_magics):
        return "uninspectable"

    decoded = None
    if raw_bytes.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            decoded = raw_bytes.decode("utf-16")
        except Exception:
            decoded = None
    elif b"\x00" in raw_bytes:
        return "uninspectable"
    else:
        for enc in ("utf-8", "gb18030"):
            try:
                decoded = raw_bytes.decode(enc)
                break
            except Exception:
                continue

    if decoded is None:
        return "uninspectable"

    # Reject binary streams with excessive non-whitespace control characters
    ctrl_count = sum(1 for ch in decoded if ord(ch) < 32 and ch not in ("\r", "\n", "\t", "\f"))
    if ctrl_count > max(4, len(decoded) // 50):
        return "uninspectable"

    if _find_sensitive_spans_in_string(
        decoded, redact_id_card, redact_bank_card, redact_phone, custom_terms
    ) or (redact_phone and _has_broad_phone_residual(decoded)):
        return "sensitive"
    return "clean"


def _string_has_sensitive(
    val: str,
    redact_id_card: bool,
    redact_bank_card: bool,
    redact_phone: bool,
    custom_terms,
) -> bool:
    if not val:
        return False
    return bool(
        _find_sensitive_spans_in_string(
            val, redact_id_card, redact_bank_card, redact_phone, custom_terms
        )
        or (redact_phone and _has_broad_phone_residual(val))
    )


def _wrapped_spans(text, term):
    # Only join soft line breaks. The character map keeps table cells,
    # separators and unrelated columns apart with a hard barrier.
    if "\n" not in text:
        return
    offsets = [i for i, c in enumerate(text) if c != "\n"]
    for match in re.finditer(re.escape(term), text.replace("\n", ""), re.IGNORECASE):
        start, end = offsets[match.start()], offsets[match.end() - 1] + 1
        if "\n" in text[start:end]:
            yield start, end


def cmd_redact(payload):
    src_path = payload.get("sourcePath", "")
    output_path = payload.get("outputPath", "")
    redact_id_card = bool(payload.get("redactIdCard", True))
    redact_bank_card = bool(payload.get("redactBankCard", True))
    redact_phone = bool(payload.get("redactPhone", True))
    custom_terms = list(dict.fromkeys(t.strip() for t in payload.get("customTerms", []) if t.strip()))
    unmatched = set(custom_terms)
    if not (redact_id_card or redact_bank_card or redact_phone or custom_terms):
        return {"ok": False, "error": "请选择脱敏类型或输入自定义关键词"}

    if not src_path or not os.path.exists(src_path):
        return {"ok": False, "error": "源 PDF 文件不存在"}
    if not output_path:
        return {"ok": False, "error": "未指定脱敏输出路径"}

    doc = fitz.open(src_path)
    if doc.needs_pass:
        doc.close()
        return {"ok": False, "error": "PDF 受密码保护，请先提供可读取的副本"}

    total_hits = 0
    affected_pages = []
    unverified_pages = []
    conflict_pages = []
    residual_pages = []
    residual_details = []
    attachment_residuals = []

    for p_idx in range(len(doc)):
        page = doc[p_idx]
        # apply_redactions consumes every pending mark on a page, even
        # ones created in another application for an unrelated purpose.
        if any(a.type[0] == fitz.PDF_ANNOT_REDACT for a in page.annots() or []):
            doc.close()
            return {"ok": False, "error": f"第 {p_idx + 1} 页已有待执行的涂黑标记，请先在副本中核对处理"}
        page_text, char_rects, char_ctx = _extract_page_char_map(page)
        norm_text = _normalize_digits(page_text)
        has_images = len(page.get_images(full=False)) > 0
        if len(page_text.strip()) < 15 or has_images:
            unverified_pages.append(p_idx + 1)

        page_hits = 0
        needs_apply = False

        # 1. Exact coordinate-level redaction for structured sensitive numbers
        marked_boxes = set()

        def redact_boxes(boxes):
            # search_for and the character map can return the same location.
            nonlocal page_hits, needs_apply
            added = False
            for box in boxes:
                key = tuple(box)
                if key in marked_boxes:
                    continue
                page.add_redact_annot(box, fill=(0, 0, 0))
                marked_boxes.add(key)
                added = True
            if added:
                page_hits += 1
                needs_apply = True

        def redact_span(s_idx: int, e_idx: int):
            redact_boxes(_merge_line_rects(char_rects[s_idx:e_idx]))

        # A single ID can also match the card rule, including just its
        # numeric prefix when the final character is X.
        number_spans = []
        if redact_id_card:
            for m in ID_CARD_PAT.finditer(norm_text):
                number_spans.append(m.span())

        if redact_bank_card:
            for m in _bank_card_matches(norm_text):
                digits_only = re.sub(r"\D", "", norm_text[m.start() : m.end()])
                if 16 <= len(digits_only):
                    _, in_amount_ctx = _span_ctx(char_ctx, m.start(), m.end())
                    if in_amount_ctx or _is_currency_context(page_text, m.start(), m.end()):
                        if (p_idx + 1) not in conflict_pages:
                            conflict_pages.append(p_idx + 1)
                    else:
                        number_spans.append(m.span())

        if redact_phone:
            phone_hits, phone_conflicts = _find_phone_matches(page_text, norm_text, char_ctx)
            for s_idx, e_idx in phone_conflicts:
                if (p_idx + 1) not in conflict_pages:
                    conflict_pages.append(p_idx + 1)
            number_spans.extend(phone_hits)

        for start, end in _merge_spans(number_spans):
            redact_span(start, end)

        # 2. Explicit user-specified custom terms
        for term in custom_terms:
            for r in page.search_for(term):
                redact_boxes([r])
                unmatched.discard(term)
            for start, end in _wrapped_spans(page_text, term):
                redact_span(start, end)
                unmatched.discard(term)

        # 3. Form widgets (AcroForm fields):
        # - If field_value itself is sensitive -> remove widget & blacken its rect so /V cannot leak.
        # - If ONLY field_name (/T), field_label (/TU), or default value (/DV) is sensitive ->
        #   sanitize them in place (and clear sensitive /DV) so normal visible field_value (e.g. 'QA control') is NOT lost!
        widget_boxes_to_blacken = []
        for w in list(page.widgets() or []):
            w_xref = int(getattr(w, "xref", 0) or 0)
            p_xref = _get_parent_xref(doc, w_xref)
            w_name = str(getattr(w, "field_name", "") or "")
            w_val = str(getattr(w, "field_value", "") or "")
            w_lbl = str(getattr(w, "field_label", "") or "")
            w_dv = _get_xref_string(doc, w_xref, "DV")
            p_dv = _get_xref_string(doc, p_xref, "DV") if p_xref else ""

            sanitized_name, name_cnt = _redact_plain_string(
                w_name, redact_id_card, redact_bank_card, redact_phone, custom_terms
            )
            val_spans = _find_sensitive_spans_in_string(
                w_val, redact_id_card, redact_bank_card, redact_phone, custom_terms
            )
            sanitized_lbl, lbl_cnt = _redact_plain_string(
                w_lbl, redact_id_card, redact_bank_card, redact_phone, custom_terms
            )
            dv_spans = _find_sensitive_spans_in_string(
                w_dv, redact_id_card, redact_bank_card, redact_phone, custom_terms
            )
            p_dv_spans = _find_sensitive_spans_in_string(
                p_dv, redact_id_card, redact_bank_card, redact_phone, custom_terms
            )

            if val_spans:
                w_rect = fitz.Rect(w.rect) if getattr(w, "rect", None) else None
                try:
                    page.delete_widget(w)
                except Exception:
                    pass
                if p_xref and p_dv_spans:
                    try:
                        doc.xref_set_key(p_xref, "DV", "null")
                    except Exception:
                        pass
                if w_rect and not w_rect.is_empty:
                    widget_boxes_to_blacken.append(w_rect)
                page_hits += len(val_spans) + name_cnt + lbl_cnt + len(dv_spans) + len(p_dv_spans)
            elif name_cnt > 0 or lbl_cnt > 0 or dv_spans or p_dv_spans:
                if name_cnt > 0 or lbl_cnt > 0:
                    try:
                        if name_cnt > 0:
                            w.field_name = sanitized_name
                        if lbl_cnt > 0:
                            w.field_label = sanitized_lbl
                        w.update()
                    except Exception:
                        pass
                # Clear sensitive /DV AFTER w.update() so w.update() never restores it,
                # while keeping normal visible field_value completely intact!
                if w_xref and dv_spans:
                    try:
                        doc.xref_set_key(w_xref, "DV", "null")
                    except Exception:
                        pass
                if p_xref and p_dv_spans:
                    try:
                        doc.xref_set_key(p_xref, "DV", "null")
                    except Exception:
                        pass
                page_hits += name_cnt + lbl_cnt + len(dv_spans) + len(p_dv_spans)

        for wb in widget_boxes_to_blacken:
            page.add_redact_annot(wb, fill=(0, 0, 0))
            needs_apply = True

        if needs_apply and not page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_PIXELS):
            residual_pages.append(p_idx + 1)
            residual_details.append(f"第 {p_idx + 1} 页正文")

        # 4. Page annotations (comments / notes / popups / markup)
        for annot in list(page.annots() or []):
            info = annot.info or {}
            updated_info = {}
            annot_hit_count = 0
            for field in ("content", "title", "subject"):
                raw_val = str(info.get(field) or "")
                if not raw_val:
                    continue
                sanitized, cnt = _redact_plain_string(
                    raw_val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                )
                if cnt > 0:
                    updated_info[field] = sanitized
                    annot_hit_count += cnt
            if annot_hit_count > 0:
                try:
                    annot.set_info(**updated_info)
                    annot.update()
                except Exception:
                    pass
                page_hits += annot_hit_count

        # 5. Hyperlinks / URI actions (e.g. tel:13800000000)
        for lnk in list(page.get_links() or []):
            uri = str(lnk.get("uri") or "")
            f_ref = str(lnk.get("file") or "")
            uri_spans = _find_sensitive_spans_in_string(
                uri, redact_id_card, redact_bank_card, redact_phone, custom_terms
            )
            f_spans = _find_sensitive_spans_in_string(
                f_ref, redact_id_card, redact_bank_card, redact_phone, custom_terms
            )
            if uri_spans or f_spans:
                try:
                    page.delete_link(lnk)
                except Exception:
                    pass
                page_hits += len(uri_spans) + len(f_spans)

        if page_hits > 0:
            total_hits += page_hits
            affected_pages.append(p_idx + 1)

    # 6. Document metadata & XMP XML metadata
    meta = dict(doc.metadata or {})
    meta_changed = False
    for k in ("title", "author", "subject", "keywords", "creator", "producer"):
        raw_val = str(meta.get(k) or "")
        if not raw_val:
            continue
        sanitized, cnt = _redact_plain_string(
            raw_val, redact_id_card, redact_bank_card, redact_phone, custom_terms
        )
        if cnt > 0:
            meta[k] = sanitized
            meta_changed = True
            total_hits += cnt
    if meta_changed:
        doc.set_metadata(meta)
        try:
            doc.del_xml_metadata()
        except Exception:
            pass
    else:
        try:
            xml_meta = doc.get_xml_metadata() or ""
        except Exception:
            xml_meta = ""
        if xml_meta and _find_sensitive_spans_in_string(
            xml_meta, redact_id_card, redact_bank_card, redact_phone, custom_terms
        ):
            try:
                doc.del_xml_metadata()
                total_hits += 1
            except Exception:
                pass

    # 6b. PDF Bookmarks / Outlines (TOC — supports nested hierarchy & URI actions)
    try:
        toc = doc.get_toc(simple=False) or []
    except Exception:
        toc = []
    if toc:
        toc_changed = False
        new_toc = []
        for entry in toc:
            entry_copy = list(entry)
            if len(entry_copy) >= 2:
                raw_title = str(entry_copy[1] or "")
                sanitized_title, t_cnt = _redact_plain_string(
                    raw_title, redact_id_card, redact_bank_card, redact_phone, custom_terms
                )
                if t_cnt > 0:
                    entry_copy[1] = sanitized_title
                    toc_changed = True
                    total_hits += t_cnt
            if len(entry_copy) >= 4 and isinstance(entry_copy[3], dict):
                dest = dict(entry_copy[3])
                uri_val = str(dest.get("uri") or "")
                if uri_val and _find_sensitive_spans_in_string(
                    uri_val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                ):
                    dest["uri"] = ""
                    entry_copy[3] = dest
                    toc_changed = True
                    total_hits += 1
            new_toc.append(entry_copy)
        if toc_changed:
            try:
                doc.set_toc(new_toc)
            except Exception:
                pass

    # Drop unreachable field ancestors and non-page forms. Preserve simple widgets.
    catalog = doc.pdf_catalog()
    flatten = any(doc.xref_get_key(catalog, k)[0] != "null" for k in ("AcroForm/XFA", "AcroForm/CO"))
    field_refs = []
    for page in doc:
        doc.xref_set_key(page.xref, "Thumb", "null")
        for widget in page.widgets() or []:
            field_refs.append(f"{widget.xref} 0 R")
            if any(doc.xref_get_key(widget.xref, k)[0] != "null"
                   for k in ("Parent", "Kids", "Opt", "RV")):
                flatten = True
    if flatten:
        doc.bake(annots=False, widgets=True)
        field_refs.clear()
    if not field_refs:
        doc.xref_set_key(catalog, "AcroForm", "null")
    else:
        form_type, form_ref = doc.xref_get_key(catalog, "AcroForm")
        fields = "[" + " ".join(field_refs) + "]"
        if form_type == "xref":
            doc.xref_set_key(int(form_ref.split()[0]), "Fields", fields)
        else:
            doc.xref_set_key(catalog, "AcroForm/Fields", fields)
    for key in ("StructTreeRoot", "MarkInfo", "Metadata"):
        doc.xref_set_key(catalog, key, "null")
    doc.xref_set_key(-1, "Info", "null")

    # Stage redacted candidate into an isolated temp directory FIRST so risky/uninspectable
    # attachments are intercepted BEFORE any file is created or overwritten at `output_path`!
    with tempfile.TemporaryDirectory(prefix="clearfolio_redact_stage_") as stage_dir:
        staged_path = os.path.join(stage_dir, "staged.pdf")
        doc.save(staged_path, garbage=4, deflate=True)
        doc.close()

        # 7. Independent post-save audit across ALL carriers (body text, annotations, links, widgets, /DV, metadata/XMP, bookmarks, attachments)
        verify_doc = fitz.open(staged_path)
        try:
            for key in ("StructTreeRoot", "AcroForm/XFA", "Metadata"):
                if verify_doc.xref_get_key(verify_doc.pdf_catalog(), key)[0] != "null":
                    residual_details.append(key)
            if verify_doc.xref_get_key(-1, "Info")[0] != "null":
                residual_details.append("文档属性")
            for page in verify_doc:
                if verify_doc.xref_get_key(page.xref, "Thumb")[0] != "null":
                    residual_details.append(f"第 {page.number + 1} 页缩略图")
                for widget in page.widgets() or []:
                    if any(verify_doc.xref_get_key(widget.xref, k)[0] != "null"
                           for k in ("Parent", "Kids", "Opt", "RV")):
                        residual_details.append(f"第 {page.number + 1} 页复杂表单")
            # 7a. Metadata & XMP check
            v_meta = verify_doc.metadata or {}
            meta_leaked_keys = []
            for k in ("title", "author", "subject", "keywords", "creator", "producer"):
                val = str(v_meta.get(k) or "")
                if val and (
                    _find_sensitive_spans_in_string(
                        val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                    )
                    or (redact_phone and _has_broad_phone_residual(val))
                ):
                    meta_leaked_keys.append(k)
            try:
                v_xml = verify_doc.get_xml_metadata() or ""
            except Exception:
                v_xml = ""
            if v_xml and (
                _find_sensitive_spans_in_string(
                    v_xml, redact_id_card, redact_bank_card, redact_phone, custom_terms
                )
                or (redact_phone and _has_broad_phone_residual(v_xml))
            ):
                meta_leaked_keys.append("XMP")
            if meta_leaked_keys:
                residual_details.append(f"文档属性（{', '.join(meta_leaked_keys)}）")

            # 7b. Bookmarks / TOC check
            try:
                v_toc = verify_doc.get_toc(simple=False) or []
            except Exception:
                v_toc = []
            toc_leaked = False
            for entry in v_toc:
                title_val = str(entry[1] or "") if len(entry) >= 2 else ""
                dest_uri = (
                    str(entry[3].get("uri") or "")
                    if len(entry) >= 4 and isinstance(entry[3], dict)
                    else ""
                )
                for val in (title_val, dest_uri):
                    if val and (
                        _find_sensitive_spans_in_string(
                            val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                        )
                        or (redact_phone and _has_broad_phone_residual(val))
                    ):
                        toc_leaked = True
                        break
                if toc_leaked:
                    break
            if toc_leaked:
                residual_details.append("文档书签/目录")

            # 7c. Embedded files audit (name, filename, description, and payload bytes — never silently drop attachments!)
            try:
                emb_names = list(verify_doc.embfile_names() or [])
            except Exception:
                emb_names = []
            for ename in emb_names:
                reasons = []
                try:
                    einfo = verify_doc.embfile_info(ename) or {}
                except Exception:
                    einfo = {}
                fname = str(einfo.get("filename") or "")
                desc = str(einfo.get("description") or "")
                if _string_has_sensitive(
                    str(ename or ""), redact_id_card, redact_bank_card, redact_phone, custom_terms
                ) or _string_has_sensitive(
                    fname, redact_id_card, redact_bank_card, redact_phone, custom_terms
                ):
                    reasons.append("名称")
                if _string_has_sensitive(
                    desc, redact_id_card, redact_bank_card, redact_phone, custom_terms
                ):
                    reasons.append("描述")
                try:
                    ebytes = verify_doc.embfile_get(ename)
                    payload_status = _inspect_attachment_payload(
                        ebytes, redact_id_card, redact_bank_card, redact_phone, custom_terms
                    )
                except Exception:
                    payload_status = "uninspectable"
                if payload_status == "sensitive":
                    reasons.append("内容含疑似敏感信息")
                elif payload_status == "uninspectable":
                    reasons.append("非纯文本附件无法自动核查")
                if reasons:
                    att_msg = f"嵌入附件「{ename}」（{'、'.join(reasons)}，未修改原附件）"
                    residual_details.append(att_msg)
                    attachment_residuals.append(att_msg)

            # 7d. Per-page body, annotations, links, and widgets check
            for p_idx in range(len(verify_doc)):
                page = verify_doc[p_idx]
                pno = p_idx + 1
                page_residual_carriers = []

                post_text, _, post_ctx = _extract_page_char_map(page)
                post_norm = _normalize_digits(post_text)
                # A pending mark can resemble a table rule and split the
                # extracted text. Inspect its annotation type independently.
                body_residual = any(a.type[0] == fitz.PDF_ANNOT_REDACT for a in page.annots() or [])
                # Missing glyphs are ambiguous. Do not guess their content or
                # silently approve a number split by a broken font mapping.
                if "\x00" in post_norm or "\ufffd" in post_norm:
                    probe = post_norm.replace("\x00", " ").replace("\ufffd", " ")
                    if any(probe[a:b] != post_norm[a:b] for a, b in
                           _find_sensitive_spans_in_string(probe, redact_id_card,
                                                           redact_bank_card, redact_phone, [])):
                        page_residual_carriers.append("疑似号码中有无法识别的字符")
                if redact_id_card and ID_CARD_PAT.search(post_norm):
                    body_residual = True
                if redact_bank_card:
                    for m in _bank_card_matches(post_norm):
                        digits_only = re.sub(r"\D", "", post_norm[m.start() : m.end()])
                        if 16 <= len(digits_only):
                            _, in_amt = _span_ctx(post_ctx, m.start(), m.end())
                            if not in_amt and not _is_currency_context(post_text, m.start(), m.end()):
                                body_residual = True
                                break
                if redact_phone:
                    rem_hits, _ = _find_phone_matches(post_text, post_norm, post_ctx)
                    if rem_hits:
                        body_residual = True
                for term in custom_terms:
                    if re.search(re.escape(term), post_text, re.IGNORECASE) or any(_wrapped_spans(post_text, term)):
                        body_residual = True
                        break
                if body_residual:
                    page_residual_carriers.append("正文")

                annot_residual = False
                file_annot_residuals = []
                for annot in (page.annots() or []):
                    info = annot.info or {}
                    is_file_att = getattr(annot, "type", (None,))[0] == fitz.PDF_ANNOT_FILE_ATTACHMENT
                    if is_file_att:
                        finfo = getattr(annot, "file_info", None) or {}
                        fa_name = str(finfo.get("filename") or "页面附件")
                        fa_reasons = []
                        if _string_has_sensitive(
                            fa_name, redact_id_card, redact_bank_card, redact_phone, custom_terms
                        ):
                            fa_reasons.append("名称")
                        fa_desc_vals = (
                            str(finfo.get("description") or ""),
                            str(info.get("content") or ""),
                            str(info.get("title") or ""),
                            str(info.get("subject") or ""),
                        )
                        if any(
                            _string_has_sensitive(
                                v, redact_id_card, redact_bank_card, redact_phone, custom_terms
                            )
                            for v in fa_desc_vals
                        ):
                            fa_reasons.append("描述")
                        try:
                            fa_status = _inspect_attachment_payload(
                                annot.get_file(),
                                redact_id_card,
                                redact_bank_card,
                                redact_phone,
                                custom_terms,
                            )
                        except Exception:
                            fa_status = "uninspectable"
                        if fa_status == "sensitive":
                            fa_reasons.append("内容含疑似敏感信息")
                        elif fa_status == "uninspectable":
                            fa_reasons.append("非纯文本附件无法自动核查")
                        if fa_reasons:
                            fa_msg = f"第 {pno} 页附件批注「{fa_name}」（{'、'.join(fa_reasons)}）"
                            file_annot_residuals.append(f"附件批注「{fa_name}」（{'、'.join(fa_reasons)}）")
                            attachment_residuals.append(fa_msg)
                    else:
                        for field in ("content", "title", "subject"):
                            val = str(info.get(field) or "")
                            if _string_has_sensitive(
                                val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                            ):
                                annot_residual = True
                                break
                if annot_residual:
                    page_residual_carriers.append("批注")
                for far in file_annot_residuals:
                    page_residual_carriers.append(far)

                link_residual = False
                for lnk in (page.get_links() or []):
                    for field in ("uri", "file"):
                        val = str(lnk.get(field) or "")
                        if val and (
                            _find_sensitive_spans_in_string(
                                val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                            )
                            or (redact_phone and _has_broad_phone_residual(val))
                        ):
                            link_residual = True
                            break
                    if link_residual:
                        break
                if link_residual:
                    page_residual_carriers.append("链接 URI")

                widget_name_residual = False
                widget_val_residual = False
                widget_dv_residual = False
                for w in (page.widgets() or []):
                    w_xref = int(getattr(w, "xref", 0) or 0)
                    p_xref = _get_parent_xref(verify_doc, w_xref)
                    w_name = str(getattr(w, "field_name", "") or "")
                    if _string_has_sensitive(
                        w_name, redact_id_card, redact_bank_card, redact_phone, custom_terms
                    ):
                        widget_name_residual = True
                    for val in (
                        str(getattr(w, "field_value", "") or ""),
                        str(getattr(w, "field_label", "") or ""),
                    ):
                        if _string_has_sensitive(
                            val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                        ):
                            widget_val_residual = True
                            break
                    for dv_val in (
                        _get_xref_string(verify_doc, w_xref, "DV"),
                        _get_xref_string(verify_doc, p_xref, "DV") if p_xref else "",
                    ):
                        if _string_has_sensitive(
                            dv_val, redact_id_card, redact_bank_card, redact_phone, custom_terms
                        ):
                            widget_dv_residual = True
                            break
                if widget_name_residual:
                    page_residual_carriers.append("表单字段名")
                if widget_val_residual:
                    page_residual_carriers.append("表单字段")
                if widget_dv_residual:
                    page_residual_carriers.append("表单默认值")

                if page_residual_carriers:
                    if pno not in residual_pages:
                        residual_pages.append(pno)
                    detail = f"第 {pno} 页{'/'.join(page_residual_carriers)}"
                    if detail not in residual_details:
                        residual_details.append(detail)
        finally:
            verify_doc.close()

        blocked = bool(attachment_residuals or residual_details)
        published_path = ""
        if not blocked:
            out_dir = os.path.dirname(output_path)
            if out_dir:
                os.makedirs(out_dir, exist_ok=True)
            tmp_dest = os.path.join(
                out_dir or ".",
                f".{os.path.basename(output_path)}.tmp.{os.getpid()}",
            )
            shutil.copyfile(staged_path, tmp_dest)
            os.replace(tmp_dest, output_path)
            published_path = output_path

    all_unverified = sorted(set(unverified_pages) | set(conflict_pages) | set(residual_pages))
    warnings = []
    if unmatched:
        warnings.append(f"有 {len(unmatched)} 个自定义关键词未在正文中匹配，请核对原件和脱敏副本。")
    if flatten:
        warnings.append("复杂表单已转为静态页面，请复核显示内容。")
    if blocked:
        warnings.append(f"复核未通过，已拦截输出（{'、'.join(residual_details)}）。")
        if attachment_residuals:
            warnings.append("请人工核查内嵌附件后再重新脱敏。")
    if unverified_pages:
        warnings.append(
            f"第 {', '.join(str(p) for p in unverified_pages)} 页为扫描页或含图片，自动文本脱敏无法检测图片像素内的敏感信息，请逐页人工核验后方可对外发送。"
        )
    if conflict_pages:
        warnings.append(
            f"第 {', '.join(str(p) for p in conflict_pages)} 页存在疑似金额/表格列数字与号码格式冲突，已保留原数字未自动涂黑，请人工复核。"
        )
    if residual_details and not blocked:
        warnings.append(
            f"脱敏后复核仍检测到疑似目标敏感信息残留（{'、'.join(residual_details)}），请人工逐项检查后方可外发。"
        )
    return {
        "ok": True,
        "blocked": blocked,
        "outputPath": published_path,
        "redactedCount": total_hits,
        "affectedPages": affected_pages,
        "unverifiedPages": all_unverified,
        "residualLocations": residual_details,
        "warning": " ".join(warnings),
    }


def _annotation_target(doc, item):
    number, boxes = item.get("page"), item.get("rects")
    if number is not None and (type(number) is not int or not 1 <= number <= len(doc)):
        raise ValueError("页码无效")
    if not boxes and item.get("kind", "text") == "text":
        # Text-mirror annotations have a paragraph index, not a physical
        # page. A repeated or missing quote is not a safe coordinate.
        quote = str(item.get("quote") or "").strip()
        if not quote:
            raise ValueError("缺少定位文字")
        target = None
        for idx in ([number - 1] if number else range(len(doc))):
            page = doc[idx]
            hits = page.search_for(quote)
            if not hits:
                continue
            text = page.get_text()
            if target or len(hits) != 1 or quote not in text or text.find(quote) != text.rfind(quote):
                raise ValueError("摘录无法唯一定位")
            target = page, hits
        if target is None:
            raise ValueError("原件中未找到摘录")
        return target

    if not number or not isinstance(boxes, list) or not boxes:
        raise ValueError("缺少页码或选区")
    page = doc[number - 1]
    rect = page.rect
    targets = []
    for box in boxes:
        x, y, w, h = (box.get(key) for key in ("x", "y", "w", "h"))
        if not (all(type(v) in (float, int) for v in (x, y, w, h))
                and 0 <= x < x + w <= 100.000001 and 0 <= y < y + h <= 100.000001):
            raise ValueError("选区为空或越出页面")
        visible = fitz.Rect(x * rect.width / 100, y * rect.height / 100,
                            (x + w) * rect.width / 100, (y + h) * rect.height / 100)
        targets.append((visible & rect) * page.derotation_matrix)
    return page, targets


def cmd_export_annotated(payload):
    src_path = payload.get("sourcePath", "")
    output_path = payload.get("outputPath", "")
    annotations = payload.get("annotations", [])
    author = str(payload.get("author") or "").strip() or "律师"
    if not src_path or not os.path.exists(src_path):
        return {"ok": False, "error": "源 PDF 文件不存在"}
    if not output_path or not annotations:
        return {"ok": False, "error": "缺少输出路径或批注"}
    color_map = {
        "hl-yellow": (0.98, 0.85, 0.25), "hl-green": (0.45, 0.88, 0.56),
        "hl-blue": (0.48, 0.74, 0.98), "hl-rose": (0.96, 0.55, 0.62),
    }
    written = 0
    with fitz.open(src_path) as doc:
        if doc.needs_pass:
            return {"ok": False, "error": "PDF 受密码保护，请先提供可读取的副本"}
        for index, item in enumerate(annotations, 1):
            try:
                page, rects = _annotation_target(doc, item)
            except (ValueError, AttributeError) as exc:
                return {"ok": False, "error": f"第 {index} 条批注定位失败（{exc}），请在原件重新标记"}
            rgb = color_map.get(item.get("color"), color_map["hl-yellow"])
            note = str(item.get("note") or "").strip()
            if item.get("kind") == "area":
                for rect in rects:
                    annot = page.add_rect_annot(rect)
                    annot.set_colors(stroke=rgb)
                    annot.set_border(width=1.5, dashes=[4, 2])
                    annot.set_info(title=author, content=note or str(item.get("quote") or ""))
                    annot.update()
                    written += 1
            else:
                annot = page.add_highlight_annot([rect.quad for rect in rects])
                annot.set_colors(stroke=rgb)
                annot.set_info(title=author, content=note)
                annot.update()
                written += 1
        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        doc.save(output_path, garbage=3, deflate=True)
    return {"ok": True, "outputPath": output_path, "writtenCount": written}


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "缺少子命令"}, ensure_ascii=False))
        sys.exit(1)
    cmd = sys.argv[1]
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    if cmd == "merge_bates":
        res = cmd_merge_bates(payload)
    elif cmd == "redact":
        res = cmd_redact(payload)
    elif cmd == "export_annotated":
        res = cmd_export_annotated(payload)
    else:
        res = {"ok": False, "error": f"未知子命令：{cmd}"}
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
