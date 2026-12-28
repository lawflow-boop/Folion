#!/usr/bin/env python3
"""
Folion 原生 Word (.docx) 文档生成与格式克隆引擎（纯 Python 标准库，零外部依赖，100% 离线）

支持三种输出模式与可选高清内嵌图片（如法律关系图 / 案件时间轴 PNG）：
1. docStyle == "client_interview"：标准律师客户询问笔录排版规范
   - A4 纵向、四边距 2.54cm（1440 twips）、全黑字、楷体小四 12pt（sz=24）
   - 主标题：楷体三号 16pt（sz=32）加粗、单下划线、居中、1.5倍行距
   - 一级分组：楷体 12pt 加粗、与下段同页
   - 问题：楷体 12pt 整题加粗、首行缩进 24pt（2字符）、两端对齐、与下段同页
   - 回答（答：）：楷体 12pt 常规字重、首行缩进 24pt、左对齐、段后 4pt
   - 默认页脚真实 PAGE 域（居中、9pt 楷体），修正旧模板偶页页脚不显示页码的问题
2. referenceDocx：完整克隆指定参考文档/自定义模板的样式、页眉页脚与边距
3. 默认法律文书排版：A4、仿宋_GB2312/黑体/楷体、28磅行距、首行缩进 2 字符
4. embeddedImages（可选）：支持将前端渲染的高清 SVG->PNG（base64）按 A4 版心宽度自动嵌入正文顶部
"""

from __future__ import annotations

import base64
import calendar
import copy
import json
import os
import re
import struct
import sys
import zipfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
PIC_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture"
XML_NS = "http://www.w3.org/XML/1998/namespace"

ET.register_namespace("w", W_NS)
ET.register_namespace("r", R_NS)
ET.register_namespace("wp", WP_NS)
ET.register_namespace("a", A_NS)
ET.register_namespace("pic", PIC_NS)


def _content_types_xml(has_png: bool = False, has_footer: bool = False) -> str:
    extra = []
    if has_png:
        extra.append('  <Default Extension="png" ContentType="image/png"/>')
    if has_footer:
        extra.append(
            '  <Override PartName="/word/footer1.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
        )
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
        '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
        '  <Default Extension="xml" ContentType="application/xml"/>\n'
        '  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>\n'
        '  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>\n'
        + ("\n".join(extra) + "\n" if extra else "")
        + "</Types>"
    )


RELS_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""


def _doc_rels_xml(image_rels: list[tuple[str, str]], footer_rid: str | None = None) -> str:
    items = [
        '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    ]
    if footer_rid:
        items.append(
            f'  <Relationship Id="{footer_rid}" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" '
            'Target="footer1.xml"/>'
        )
    for rid, target in image_rels:
        items.append(
            f'  <Relationship Id="{rid}" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
            f'Target="{target}"/>'
        )
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
        + "\n".join(items)
        + "\n</Relationships>"
    )


STYLES_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Times New Roman" w:eastAsia="仿宋_GB2312" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>
        <w:sz w:val="32"/>
        <w:szCs w:val="32"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr>
      <w:spacing w:line="560" w:lineRule="exact"/>
      <w:jc w:val="both"/>
    </w:pPr>
  </w:style>
</w:styles>"""

CLIENT_INTERVIEW_STYLES_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Kaiti SC" w:eastAsia="楷体" w:hAnsi="Kaiti SC" w:cs="楷体"/>
        <w:color w:val="000000"/>
        <w:sz w:val="24"/>
        <w:szCs w:val="24"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr>
      <w:spacing w:line="360" w:lineRule="auto"/>
      <w:jc w:val="left"/>
    </w:pPr>
  </w:style>
</w:styles>"""

CLIENT_INTERVIEW_FOOTER_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r>
      <w:rPr><w:rFonts w:ascii="Kaiti SC" w:eastAsia="楷体" w:hAnsi="Kaiti SC"/><w:color w:val="000000"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>
      <w:fldChar w:fldCharType="begin"/>
    </w:r>
    <w:r>
      <w:rPr><w:rFonts w:ascii="Kaiti SC" w:eastAsia="楷体" w:hAnsi="Kaiti SC"/><w:color w:val="000000"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>
      <w:instrText xml:space="preserve"> PAGE </w:instrText>
    </w:r>
    <w:r>
      <w:rPr><w:rFonts w:ascii="Kaiti SC" w:eastAsia="楷体" w:hAnsi="Kaiti SC"/><w:color w:val="000000"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>
      <w:fldChar w:fldCharType="separate"/>
    </w:r>
    <w:r>
      <w:rPr><w:rFonts w:ascii="Kaiti SC" w:eastAsia="楷体" w:hAnsi="Kaiti SC"/><w:color w:val="000000"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>
      <w:t>1</w:t>
    </w:r>
    <w:r>
      <w:rPr><w:rFonts w:ascii="Kaiti SC" w:eastAsia="楷体" w:hAnsi="Kaiti SC"/><w:color w:val="000000"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>
      <w:fldChar w:fldCharType="end"/>
    </w:r>
  </w:p>
</w:ftr>"""


def _decode_embedded_images(raw_list: list | None) -> list[dict]:
    """Decode validated PNG base64 images and detect exact pixel dimensions from PNG IHDR."""
    decoded = []
    if not isinstance(raw_list, list):
        return decoded
    for idx, item in enumerate(raw_list):
        if not isinstance(item, dict):
            continue
        b64 = str(item.get("pngBase64") or item.get("dataUrl") or "").strip()
        if not b64:
            continue
        if "," in b64:
            b64 = b64.split(",", 1)[1]
        try:
            png_bytes = base64.b64decode(b64)
        except Exception:
            continue
        if len(png_bytes) < 24 or png_bytes[:8] != b"\x89PNG\r\n\x1a\n":
            continue
        w_px, h_px = struct.unpack(">II", png_bytes[16:24])
        if w_px <= 0 or h_px <= 0:
            w_px = int(item.get("widthPx") or 1200)
            h_px = int(item.get("heightPx") or 600)
        decoded.append(
            {
                "idx": idx + 1,
                "bytes": png_bytes,
                "w_px": w_px,
                "h_px": h_px,
                "caption": str(item.get("caption") or "").strip(),
                "filename": f"image{idx + 1}.png",
            }
        )
    return decoded


def _make_image_para_xml(
    rid: str,
    doc_pr_id: int,
    w_px: int,
    h_px: int,
    caption: str = "",
    max_cx: int = 5472000,
    max_cy: int = 7560000,
    page_break_before: bool = False,
) -> str:
    # Fit neatly to A4 content width (~15.2 cm = 5,472,000 EMU), cap height to ~21 cm (7,560,000 EMU)
    cx = max_cx
    cy = int(cx * (float(h_px) / max(1.0, float(w_px))))
    if cy > max_cy:
        cy = max_cy
        cx = int(cy * (float(w_px) / max(1.0, float(h_px))))

    pb_xml = "<w:pageBreakBefore/>" if page_break_before else ""
    keep_next = "<w:keepNext/>" if caption else ""
    drawing_p = (
        '<w:p>'
        # A fixed body line height clips inline drawings, even when the PNG
        # and its full dimensions survive in the DOCX and PDF.
        f'<w:pPr>{keep_next}{pb_xml}<w:spacing w:before="120" w:after="100" '
        'w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>'
        '<w:r><w:drawing>'
        '<wp:inline distT="0" distB="0" distL="0" distR="0" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
        f'<wp:extent cx="{cx}" cy="{cy}"/>'
        f'<wp:docPr id="{doc_pr_id}" name="Diagram {doc_pr_id}"/>'
        '<wp:cNvGraphicFramePr>'
        '<a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>'
        '</wp:cNvGraphicFramePr>'
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        '<pic:nvPicPr>'
        f'<pic:cNvPr id="{doc_pr_id}" name="image{doc_pr_id}.png"/>'
        '<pic:cNvPicPr/>'
        '</pic:nvPicPr>'
        '<pic:blipFill>'
        f'<a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="{rid}"/>'
        '<a:stretch><a:fillRect/></a:stretch>'
        '</pic:blipFill>'
        '<pic:spPr>'
        f'<a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        '</pic:spPr>'
        '</pic:pic>'
        '</a:graphicData>'
        '</a:graphic>'
        '</wp:inline>'
        '</w:drawing></w:r>'
        '</w:p>'
    )
    if caption:
        drawing_p += (
            '<w:p>'
            '<w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="180"/></w:pPr>'
            '<w:r><w:rPr>'
            '<w:rFonts w:ascii="Times New Roman" w:eastAsia="楷体_GB2312" w:hAnsi="Times New Roman"/>'
            '<w:color w:val="475569"/>'
            '<w:sz w:val="21"/><w:szCs w:val="21"/>'
            f'</w:rPr><w:t xml:space="preserve">{escape(caption)}</w:t></w:r>'
            '</w:p>'
        )
    return drawing_p



def _serialize_part(root, original):
    """ElementTree omits prefixes referenced only in mc:Ignorable / Requires."""
    from io import BytesIO
    import re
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
    import re
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", text)


def clean_md(text: str) -> str:
    t = _xml_text(text).replace("\r\n", "\n")
    t = re.sub(r"^#{1,6}\s+", "", t, flags=re.MULTILINE)
    t = re.sub(r"\*\*(.+?)\*\*", r"\1", t)
    t = re.sub(r"(?<!\w)__([^_\n]+)__(?!\w)", r"\1", t)
    t = re.sub(r"`([^`]+)`", r"\1", t)
    t = re.sub(r"^\s*[-*]\s+", "• ", t, flags=re.MULTILINE)
    t = re.sub(r"^\s*>\s?", "", t, flags=re.MULTILINE)
    t = re.sub(r"^[-*]{3,}\s*$", "", t, flags=re.MULTILINE)
    return t.strip()


def classify_line(line: str, is_first: bool) -> str:
    s = line.strip()
    if re.match(r"^[一二三四五六七八九十]+、", s):
        return "h1"
    if re.match(r"^（[一二三四五六七八九十]+）", s) or re.match(r"^\([一二三四五六七八九十]+\)", s):
        return "h2"
    if is_first and len(s) <= 44 and not s.endswith("。") and not s.endswith("："):
        return "title"
    if re.match(r"^(具状人|申请人|起诉人|答辩人|上诉人|被上诉人|委托诉讼代理人|代理人|落款)[：:]", s):
        return "right"
    if re.match(r"^20\d{2}\s*年\s*\d{1,2}\s*月", s) and len(s) <= 20:
        return "right"
    if s in {"此致", "敬礼", "此致敬礼"} or s.endswith("人民法院：") or s.endswith("仲裁委员会："):
        return "noindent"
    return "body"


def _para_text(p_el: ET.Element) -> str:
    return "".join(t.text or "" for t in p_el.findall(f".//{{{W_NS}}}t")).strip()


def _extract_sample_styles(body_el: ET.Element) -> dict:
    samples = {}
    paras = body_el.findall(f"{{{W_NS}}}p")
    first_seen = False
    for p in paras:
        txt = _para_text(p)
        if not txt:
            continue
        pPr = p.find(f"{{{W_NS}}}pPr")
        first_r = p.find(f"{{{W_NS}}}r")
        rPr = first_r.find(f"{{{W_NS}}}rPr") if first_r is not None else None
        pair = (
            copy.deepcopy(pPr) if pPr is not None else None,
            copy.deepcopy(rPr) if rPr is not None else None,
        )
        if not first_seen:
            first_seen = True
            samples["title"] = pair
            continue
        kind = classify_line(txt, False)
        if kind not in samples:
            samples[kind] = pair
        if "body" not in samples and len(txt) >= 18:
            samples["body"] = pair
    return samples


def build_client_interview_docx(
    title: str, content: str, output_path: str, images: list[dict]
) -> None:
    """Standard lawyer client-interview record Word typography (#REQ-013)."""
    cleaned = clean_md(content)
    raw_lines = [ln.strip() for ln in cleaned.split("\n") if ln.strip()]
    if not raw_lines:
        raw_lines = [title or "客户询问笔录"]

    kaiti_rpr = '<w:rFonts w:ascii="Kaiti SC" w:eastAsia="楷体" w:hAnsi="Kaiti SC" w:cs="楷体"/><w:color w:val="000000"/>'

    def p_title(text: str) -> str:
        return (
            "<w:p>"
            '<w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="200" w:line="360" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{kaiti_rpr}<w:b/><w:u w:val="single"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
        )

    def p_h1(text: str) -> str:
        return (
            "<w:p>"
            '<w:pPr><w:keepNext/><w:spacing w:before="180" w:after="40" w:line="360" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{kaiti_rpr}<w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
        )

    def p_meta(text: str) -> str:
        # Bold label before first colon, regular value after colon
        m = re.match(r"^([^：:]{2,16}[：:])(.*)$", text)
        if m:
            lbl, val = m.group(1), m.group(2)
            return (
                "<w:p>"
                '<w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="auto"/></w:pPr>'
                f'<w:r><w:rPr>{kaiti_rpr}<w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
                f'<w:t xml:space="preserve">{escape(lbl)}</w:t></w:r>'
                f'<w:r><w:rPr>{kaiti_rpr}<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
                f'<w:t xml:space="preserve">{escape(val)}</w:t></w:r></w:p>'
            )
        return (
            "<w:p>"
            '<w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{kaiti_rpr}<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
        )

    def p_question(text: str) -> str:
        return (
            "<w:p>"
            '<w:pPr><w:jc w:val="both"/><w:keepNext/><w:ind w:firstLine="480" w:firstLineChars="200"/>'
            '<w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{kaiti_rpr}<w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
        )

    def p_answer(text: str) -> str:
        return (
            "<w:p>"
            '<w:pPr><w:jc w:val="left"/><w:ind w:firstLine="480" w:firstLineChars="200"/>'
            '<w:spacing w:before="0" w:after="80" w:line="360" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{kaiti_rpr}<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
        )

    def p_sign(text: str) -> str:
        return (
            "<w:p>"
            '<w:pPr><w:keepNext/><w:spacing w:before="160" w:after="40" w:line="360" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{kaiti_rpr}<w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
        )

    paras_xml = []
    first_is_title = raw_lines[0].startswith("关于") or "询问笔录" in raw_lines[0]
    start_idx = 0
    if first_is_title:
        paras_xml.append(p_title(raw_lines[0]))
        start_idx = 1
    else:
        paras_xml.append(p_title(title.strip() or "客户询问笔录"))

    image_rels: list[tuple[str, str]] = []
    for img in images:
        rid = f"rIdImg{img['idx']}"
        image_rels.append((rid, f"media/{img['filename']}"))
        paras_xml.append(_make_image_para_xml(rid, img["idx"], img["w_px"], img["h_px"], img["caption"]))

    seen_first_h1 = False
    for ln in raw_lines[start_idx:]:
        if re.match(r"^[一二三四五六七八九十]+、", ln):
            seen_first_h1 = True
            paras_xml.append(p_h1(ln))
        elif re.match(r"^\d+[、\.．]\s*", ln):
            paras_xml.append(p_question(ln))
        elif ln.startswith("答：") or ln.startswith("答:"):
            paras_xml.append(p_answer(ln))
        elif re.match(r"^(被询问人|询问人|记录人|核阅人|签字|签名|日期)[（(]?.*[:：]", ln):
            paras_xml.append(p_sign(ln))
        elif not seen_first_h1 and re.match(r"^[^：:]{2,14}[：:]", ln):
            paras_xml.append(p_meta(ln))
        else:
            paras_xml.append(p_answer(ln))

    footer_rid = "rIdFooter1"
    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        "<w:body>"
        + "".join(paras_xml)
        + "<w:sectPr>"
        f'<w:footerReference w:type="default" r:id="{footer_rid}"/>'
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="709" w:footer="709" w:gutter="0"/>'
        "</w:sectPr>"
        "</w:body></w:document>"
    )

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", _content_types_xml(has_png=bool(images), has_footer=True))
        zf.writestr("_rels/.rels", RELS_XML)
        zf.writestr("word/_rels/document.xml.rels", _doc_rels_xml(image_rels, footer_rid=footer_rid))
        zf.writestr("word/styles.xml", CLIENT_INTERVIEW_STYLES_XML)
        zf.writestr("word/footer1.xml", CLIENT_INTERVIEW_FOOTER_XML)
        zf.writestr("word/document.xml", document_xml)
        for img in images:
            zf.writestr(f"word/media/{img['filename']}", img["bytes"])


def _serialize_package_part(root):
    """Use a default OPC namespace while keeping Id, Target, etc. unqualified."""
    # ET's default_namespace option rejects unqualified attributes. These
    # trees are private to this export, so no global prefix registration.
    namespace, sep, _ = root.tag.partition("}")
    if sep:
        root.set("xmlns", namespace[1:])
        for element in root.iter():
            element.tag = element.tag.removeprefix(namespace + "}")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def build_from_reference(
    title: str, content: str, reference_docx: str, output_path: str, images: list[dict]
) -> None:
    cleaned = clean_md(content)
    raw_lines = [ln.strip() for ln in cleaned.split("\n") if ln.strip()]
    if not raw_lines:
        raw_lines = [title or "工作稿"]

    first_is_title = classify_line(raw_lines[0], True) == "title"
    ordered_lines = []
    if not first_is_title and title.strip():
        ordered_lines.append((title.strip(), "title"))
        for ln in raw_lines:
            ordered_lines.append((ln, classify_line(ln, False)))
    else:
        for i, ln in enumerate(raw_lines):
            ordered_lines.append((ln, classify_line(ln, i == 0)))

    with zipfile.ZipFile(reference_docx, "r") as zin:
        doc_bytes = zin.read("word/document.xml")
        root = ET.fromstring(doc_bytes)
        body = root.find(f"{{{W_NS}}}body")
        if body is None:
            raise RuntimeError("参考文档缺少 word/document.xml body")

        samples = _extract_sample_styles(body)
        sect_pr = body.find(f"{{{W_NS}}}sectPr")
        sect_copy = copy.deepcopy(sect_pr) if sect_pr is not None else None

        for child in list(body):
            body.remove(child)

        fallback_body = samples.get("body") or samples.get("title") or (None, None)

        # Write title first, then embedded diagrams, then remaining lines
        inserted_images = False
        for idx_line, (text, kind) in enumerate(ordered_lines):
            p_el = ET.Element(f"{{{W_NS}}}p")
            pPr_tpl, rPr_tpl = samples.get(kind) or fallback_body
            if pPr_tpl is not None:
                p_el.append(copy.deepcopy(pPr_tpl))
            elif kind == "right":
                pPr = ET.SubElement(p_el, f"{{{W_NS}}}pPr")
                jc = ET.SubElement(pPr, f"{{{W_NS}}}jc")
                jc.set(f"{{{W_NS}}}val", "right")

            r_el = ET.SubElement(p_el, f"{{{W_NS}}}r")
            if rPr_tpl is not None:
                r_el.append(copy.deepcopy(rPr_tpl))
            t_el = ET.SubElement(r_el, f"{{{W_NS}}}t")
            t_el.set(f"{{{XML_NS}}}space", "preserve")
            t_el.text = text
            body.append(p_el)

            if idx_line == 0 and images and not inserted_images:
                inserted_images = True
                for img in images:
                    rid = f"rIdFolionImg{img['idx']}"
                    frag = _make_image_para_xml(rid, 900 + img["idx"], img["w_px"], img["h_px"], img["caption"])
                    wrap = ET.fromstring(f'<root xmlns:w="{W_NS}" xmlns:r="{R_NS}" xmlns:wp="{WP_NS}" xmlns:a="{A_NS}" xmlns:pic="{PIC_NS}">{frag}</root>')
                    for child_p in list(wrap):
                        body.append(child_p)

        if sect_copy is not None:
            body.append(sect_copy)

        new_doc_bytes = _serialize_part(root, doc_bytes)

        # Patch [Content_Types].xml and word/_rels/document.xml.rels if images were embedded
        ct_bytes = zin.read("[Content_Types].xml")
        rels_name = "word/_rels/document.xml.rels"
        has_rels = rels_name in zin.namelist()
        rels_bytes = (zin.read(rels_name) if has_rels else
                      b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>')
        if images:
            types = ET.fromstring(ct_bytes)
            rels = ET.fromstring(rels_bytes)
            if not any(el.get("Extension", "").lower() == "rels" for el in types):
                types.insert(0, ET.Element(types.tag.replace("}Types", "}Default"),
                                           Extension="rels", ContentType="application/vnd.openxmlformats-package.relationships+xml"))
            if not any(el.get("Extension", "").lower() == "png" for el in types):
                types.insert(0, ET.Element(types.tag.replace("}Types", "}Default"),
                                           Extension="png", ContentType="image/png"))
            for img in images:
                rid = f'rIdFolionImg{img["idx"]}'
                target = f'media/folion_{img["filename"]}'
                if any(el.get("Id") == rid for el in rels) or "word/" + target in zin.namelist():
                    raise ValueError("参考文档已含同名图片或关系编号")
                ET.SubElement(rels, rels.tag.replace("}Relationships", "}Relationship"),
                              Id=rid, Type=R_NS + "/image", Target=target)
            ct_bytes = _serialize_package_part(types)
            rels_bytes = _serialize_package_part(rels)

        os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
        with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zout:
            if images and not has_rels:
                zout.writestr(rels_name, rels_bytes)
            for item in zin.infolist():
                if item.filename == "word/document.xml":
                    zout.writestr(item, new_doc_bytes)
                elif item.filename == "[Content_Types].xml":
                    zout.writestr(item, ct_bytes)
                elif item.filename == "word/_rels/document.xml.rels":
                    zout.writestr(item, rels_bytes)
                else:
                    zout.writestr(item, zin.read(item.filename))
            for img in images:
                zout.writestr(f"word/media/folion_{img['filename']}", img["bytes"])


def make_para(text: str, kind: str) -> str:
    safe = escape(text)
    if kind == "title":
        return (
            "<w:p>"
            '<w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="240" w:line="640" w:lineRule="exact"/></w:pPr>'
            "<w:r><w:rPr>"
            '<w:rFonts w:ascii="Times New Roman" w:eastAsia="方正小标宋简体" w:hAnsi="Times New Roman"/>'
            '<w:b/><w:sz w:val="44"/><w:szCs w:val="44"/>'
            '</w:rPr><w:t xml:space="preserve">' + safe + "</w:t></w:r>"
            "</w:p>"
        )
    if kind == "h1":
        return (
            "<w:p>"
            '<w:pPr><w:ind w:firstLineChars="200" w:firstLine="640"/><w:spacing w:before="120" w:after="60" w:line="560" w:lineRule="exact"/></w:pPr>'
            "<w:r><w:rPr>"
            '<w:rFonts w:ascii="Times New Roman" w:eastAsia="黑体" w:hAnsi="Times New Roman"/>'
            '<w:sz w:val="32"/><w:szCs w:val="32"/>'
            '</w:rPr><w:t xml:space="preserve">' + safe + "</w:t></w:r>"
            "</w:p>"
        )
    if kind == "h2":
        return (
            "<w:p>"
            '<w:pPr><w:ind w:firstLineChars="200" w:firstLine="640"/><w:spacing w:line="560" w:lineRule="exact"/></w:pPr>'
            "<w:r><w:rPr>"
            '<w:rFonts w:ascii="Times New Roman" w:eastAsia="楷体_GB2312" w:hAnsi="Times New Roman"/>'
            '<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/>'
            '</w:rPr><w:t xml:space="preserve">' + safe + "</w:t></w:r>"
            "</w:p>"
        )
    if kind == "right":
        return (
            "<w:p>"
            '<w:pPr><w:jc w:val="right"/><w:spacing w:line="560" w:lineRule="exact"/></w:pPr>'
            "<w:r><w:rPr>"
            '<w:rFonts w:ascii="Times New Roman" w:eastAsia="仿宋_GB2312" w:hAnsi="Times New Roman"/>'
            '<w:sz w:val="32"/><w:szCs w:val="32"/>'
            '</w:rPr><w:t xml:space="preserve">' + safe + "</w:t></w:r>"
            "</w:p>"
        )
    if kind == "noindent":
        return (
            "<w:p>"
            '<w:pPr><w:jc w:val="both"/><w:spacing w:line="560" w:lineRule="exact"/></w:pPr>'
            "<w:r><w:rPr>"
            '<w:rFonts w:ascii="Times New Roman" w:eastAsia="仿宋_GB2312" w:hAnsi="Times New Roman"/>'
            '<w:sz w:val="32"/><w:szCs w:val="32"/>'
            '</w:rPr><w:t xml:space="preserve">' + safe + "</w:t></w:r>"
            "</w:p>"
        )
    return (
        "<w:p>"
        '<w:pPr><w:jc w:val="both"/><w:ind w:firstLineChars="200" w:firstLine="640"/><w:spacing w:line="560" w:lineRule="exact"/></w:pPr>'
        "<w:r><w:rPr>"
        '<w:rFonts w:ascii="Times New Roman" w:eastAsia="仿宋_GB2312" w:hAnsi="Times New Roman"/>'
        '<w:sz w:val="32"/><w:szCs w:val="32"/>'
        '</w:rPr><w:t xml:space="preserve">' + safe + "</w:t></w:r>"
        "</w:p>"
    )


def _infer_timeline_tone(title: str, detail: str) -> tuple[str, str]:
    txt = f"{title} {detail}"
    if re.search(r"(违约|逾期|异议|催告|解约|拒绝|起诉|诉状|查封|保全|争议|纠纷|发函|回函)", txt):
        return ("争议/主张", "DC2626")
    if re.search(r"(法院|开庭|立案|受理|判决|裁定|调解|仲裁|送达|执行|批复|证明|复议)", txt):
        return ("程序/权源", "0F766E")
    if re.search(r"(付款|支付|转账|定金|尾款|发票|金额|万元|元|租金|管理费|结算|退款|补偿)", txt):
        return ("资金/履约", "B45309")
    return ("合同/事实", "1D4ED8")


# Legacy rows and direct exports may bypass the interactive date checker.
# Parse a date prefix first, then consume a clock and a range endpoint only
# when present. Never infer a day from the hour of the second clock.
_DATE_ASCII = str.maketrans("．－／０１２３４５６７８９", ".-/0123456789")
_NUMBER_TITLE = re.compile(r"\d[\d,.]*\s*(?:[百千万亿]?元|圆|人民币|%|％|份|人|笔|件|年度)")
_DATE = re.compile(
    r"((?:19|20)\d{2})\s*[年./-]\s*(\d+)"
    r"(?:\s*[月./-]\s*(?!" + _NUMBER_TITLE.pattern + r")(\d+)[日号]?|月)?"
)
_CLOCK = re.compile(
    r"\s*(?:(?:次日|翌日)\s*)?(?:(?:上午|下午|凌晨|晚上|中午|早上|傍晚)\s*)?(\d+)\s*"
    r"(?:[:：]\s*(\d+)(?:\s*[:：]\s*(\d+))?|(?:时|点)(?!间)"
    r"(?:\s*(?:(半)|(?!" + _NUMBER_TITLE.pattern + r")(\d+)(?:\s*分(?:\s*(\d+)\s*秒)?)?))?)"
)
_RANGE = re.compile(r"\s*起?\s*[-至到—–~～]\s*")
_NOTE = re.compile(r"\s*[（(](?:(?:含|不含|含当日|含当月)[）)]|[^（）()\n]+[）)](?=\s*(?:起?\s*[-至到—–~～]|\d+\s*[时点:：])))")
_RELATIVE = re.compile(r"(次年|翌年|当年|同年|次月|下个?月|翌月|当月|同月)\s*")
_SHORT_END = re.compile(r"(?:(\d+)\s*[月./-]\s*)?(\d+)(?:\s*([月日号]))?")
_DURATION = re.compile(r"\d+\s*(?:个?\s*(?:工作日|自然日|交易日|星期|小时|天|周)|个月|日\s*(?:后|内|以前|之后))")



def _date_prefix(value: str) -> tuple[int, bool]:
    def valid(year, month, day):
        return (len(month) <= 2 and 1 <= int(month) <= 12 and
                (not day or (len(day) <= 2 and 1 <= int(day) <= calendar.monthrange(int(year), int(month))[1])))

    def suffix(pos):
        note = _NOTE.match(value, pos)
        if note:
            pos = note.end()
        clock = _CLOCK.match(value, pos)
        ok = True
        if clock:
            h, m, s, half, minute, second = clock.groups()
            if any(len(n) > 2 for n in clock.groups() if n):
                return clock.end(), False, True
            h, m, s = int(h), int(m or minute or (30 if half else 0)), int(s or second or 0)
            ok = h <= 24 and m < 60 and s < 60 and (h < 24 or m == s == 0)
            pos = clock.end()
        note = _NOTE.match(value, pos)
        return (note.end() if note else pos), ok, bool(clock)

    start = _DATE.match(value)
    if not start:
        year_only = re.match(r"(?:19|20)\d{2}[年.]", value)
        return (year_only.end() if year_only else 0), True
    year, month, day = start.groups()
    pos, ok, _ = suffix(start.end())
    ok = ok and valid(year, month, day)
    sep = _RANGE.match(value, pos)
    if not sep:
        return pos, ok
    # In prose the separator may introduce an amount, count or duration.
    # Never consume a prefix of that token as an abbreviated date.
    if _DURATION.match(value, sep.end()) or _NUMBER_TITLE.match(value, sep.end()):
        return pos, ok
    end, time_ok, clock = suffix(sep.end())
    if clock:
        if value[end:].lstrip().startswith(("后", "内")):
            return pos, ok
        return end, ok and time_ok
    full = _DATE.match(value, sep.end())
    relative = _RELATIVE.match(value, sep.end())
    short = _SHORT_END.match(value, relative.end() if relative else sep.end())
    if full:
        ok = ok and valid(*full.groups())
        pos = full.end()
    elif short:
        m, n, unit = short.groups()
        if not unit and not relative and not m and "至" not in sep[0] and "到" not in sep[0]:
            # A bare number after a dash is not enough to move it to the date column.
            if value[short.end():].strip() and not value[short.end():].lstrip().startswith(("止", "（含", "(含")):
                return pos, ok
        if relative and ok:
            label = relative.group(1)
            if label in ("次年", "翌年"):
                year = str(int(year) + 1)
            elif label in ("次月", "翌月", "下月", "下个月"):
                year = str(int(year) + int(int(month) == 12))
                month = str(int(month) % 12 + 1)
        if unit == "月" or (not day and not unit and not m and not relative):
            ok = ok and valid(year, n, None)
        else:
            ok = ok and valid(year, m or month, n)
        pos = short.end()
    else:
        return pos, ok
    end, time_ok, _ = suffix(pos)
    return end, ok and time_ok


def _timeline_date(raw: str, detail: str) -> tuple[str, str]:
    value = raw.translate(_DATE_ASCII)
    for match in _DATE.finditer(value):
        if not _date_prefix(value[match.start():])[1]:
            return "日期待核", f"原日期「{raw}」 {detail}".rstrip()
    return raw, detail


def _normalize_timeline_events(raw_events: list | None, fallback_content: str) -> list[dict]:
    normalized: list[dict] = []
    if isinstance(raw_events, list):
        for item in raw_events:
            if not isinstance(item, dict):
                continue
            date_val = str(item.get("date") or "").strip() or "日期待核"
            title_val = str(item.get("title") or "").strip()
            detail_val = str(item.get("detail") or "").strip()
            if not title_val and not detail_val:
                continue
            if not title_val:
                title_val = detail_val[:40]
            if detail_val == title_val:
                detail_val = ""
            # The interface already applied its checker (ADR-005). A second,
            # separately maintained grammar here caused divergent results.
            if item.get("dateChecked") is not True:
                date_val, detail_val = _timeline_date(date_val, detail_val)
            rel_path = str(item.get("relPath") or item.get("rel_path") or "").strip()
            source_file = str(item.get("sourceFile") or item.get("source_file") or "").strip()
            page_val = item.get("page")
            page_int = int(page_val) if isinstance(page_val, (int, float)) and int(page_val) > 0 else None
            src_label = ""
            if rel_path:
                base_name = rel_path.split("/")[-1]
                src_label = f"《{base_name}》" + (f" 第 {page_int} 页" if page_int else "")
            elif source_file:
                src_label = source_file + (f" 第 {page_int} 页" if page_int else "")
            normalized.append(
                {
                    "date": date_val,
                    "title": title_val,
                    "detail": detail_val if detail_val != title_val else "",
                    "source": src_label or "—",
                }
            )
    if normalized:
        return normalized

    # Fallback: parse date-prefixed lines from prose when structured events were not persisted
    cleaned = clean_md(fallback_content)
    for ln in cleaned.split("\n"):
        s = re.sub(r"^(?:•\s*|[\d一二三四五六七八九十]+[、.．)]\s*)", "", ln.strip())
        # A dotted year can look like a numbered list item.
        if re.match(r"^(?:19|20)\d{2}[.．]\d", ln.strip()):
            s = ln.strip()
        end, _ = _date_prefix(s.translate(_DATE_ASCII))
        rest = s[end:].lstrip(" \t：:—–|｜")
        # An attached minus sign belongs to the event, including refunds.
        if rest.startswith("-") and not re.match(r"-(?:\d|[¥￥]|人民币|RMB|CNY)", rest, re.I):
            rest = rest[1:].lstrip()
        if not end or not rest:
            continue
        d_str = s[:end]
        d_str, detail = _timeline_date(d_str, rest if len(rest) > 50 else "")
        cites = re.findall(r"《[^《》]{2,80}》", rest)
        src = "；".join(dict.fromkeys(cites)) if cites else "—"
        normalized.append(
            {
                "date": d_str,
                "title": rest[:50] + ("…" if len(rest) > 50 else ""),
                "detail": detail,
                "source": src,
            }
        )
    return normalized


def _make_timeline_table_xml(events: list[dict]) -> str:
    # A4 portrait with 2.4cm left/right margins => 9186 twips content width
    col_widths = [640, 1580, 4926, 2040]
    headers = ["序号", "时间节点", "事件类型与核心事实", "原件出处"]
    sans_rpr = '<w:rFonts w:ascii="PingFang SC" w:eastAsia="微软雅黑" w:hAnsi="PingFang SC" w:cs="微软雅黑"/>'
    body_rpr = '<w:rFonts w:ascii="Times New Roman" w:eastAsia="仿宋_GB2312" w:hAnsi="Times New Roman" w:cs="仿宋_GB2312"/>'

    def tc_mar() -> str:
        return '<w:tcMar><w:top w:w="100" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>'

    header_cells = []
    for idx, label in enumerate(headers):
        align = "center" if idx in (0, 1) else "left"
        header_cells.append(
            "<w:tc>"
            f'<w:tcPr><w:tcW w:w="{col_widths[idx]}" w:type="dxa"/>'
            '<w:shd w:val="clear" w:color="auto" w:fill="ECEFF3"/>'
            f'{tc_mar()}<w:vAlign w:val="center"/></w:tcPr>'
            "<w:p>"
            f'<w:pPr><w:jc w:val="{align}"/><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{sans_rpr}<w:b/><w:color w:val="1E293B"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(label)}</w:t></w:r>'
            "</w:p>"
            "</w:tc>"
        )
    rows_xml = [
        '<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>' + "".join(header_cells) + "</w:tr>"
    ]

    for idx, ev in enumerate(events, start=1):
        tone_label, tone_hex = _infer_timeline_tone(ev["title"], ev["detail"])
        row_bg = "FFFFFF" if idx % 2 == 1 else "FAFBFD"

        c1 = (
            "<w:tc>"
            f'<w:tcPr><w:tcW w:w="{col_widths[0]}" w:type="dxa"/>'
            f'<w:shd w:val="clear" w:color="auto" w:fill="{row_bg}"/>'
            f'{tc_mar()}<w:vAlign w:val="center"/></w:tcPr>'
            '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{sans_rpr}<w:b/><w:color w:val="{tone_hex}"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>'
            f'<w:t xml:space="preserve">{idx}</w:t></w:r></w:p></w:tc>'
        )

        c2 = (
            "<w:tc>"
            f'<w:tcPr><w:tcW w:w="{col_widths[1]}" w:type="dxa"/>'
            '<w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/>'
            f'{tc_mar()}<w:vAlign w:val="center"/></w:tcPr>'
            '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{sans_rpr}<w:b/><w:color w:val="0F172A"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(ev["date"])}</w:t></w:r></w:p></w:tc>'
        )

        fact_paras = [
            '<w:p><w:pPr><w:jc w:val="left"/><w:spacing w:before="0" w:after="40" w:line="300" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{sans_rpr}<w:b/><w:color w:val="{tone_hex}"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>'
            f'<w:t xml:space="preserve">【{escape(tone_label)}】</w:t></w:r>'
            f'<w:r><w:rPr>{sans_rpr}<w:b/><w:color w:val="0F172A"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(ev["title"])}</w:t></w:r></w:p>'
        ]
        if ev["detail"]:
            fact_paras.append(
                '<w:p><w:pPr><w:jc w:val="both"/><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="auto"/></w:pPr>'
                f'<w:r><w:rPr>{body_rpr}<w:color w:val="334155"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>'
                f'<w:t xml:space="preserve">{escape(ev["detail"])}</w:t></w:r></w:p>'
            )

        c3 = (
            "<w:tc>"
            f'<w:tcPr><w:tcW w:w="{col_widths[2]}" w:type="dxa"/>'
            f'<w:shd w:val="clear" w:color="auto" w:fill="{row_bg}"/>'
            f'{tc_mar()}<w:vAlign w:val="top"/></w:tcPr>'
            + "".join(fact_paras)
            + "</w:tc>"
        )

        c4 = (
            "<w:tc>"
            f'<w:tcPr><w:tcW w:w="{col_widths[3]}" w:type="dxa"/>'
            f'<w:shd w:val="clear" w:color="auto" w:fill="{row_bg}"/>'
            f'{tc_mar()}<w:vAlign w:val="top"/></w:tcPr>'
            '<w:p><w:pPr><w:jc w:val="left"/><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{body_rpr}<w:color w:val="475569"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(ev["source"])}</w:t></w:r></w:p></w:tc>'
        )

        rows_xml.append(
            '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + c1 + c2 + c3 + c4 + "</w:tr>"
        )

    tbl_grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in col_widths)
    return (
        "<w:tbl>"
        "<w:tblPr>"
        '<w:tblW w:w="9186" w:type="dxa"/>'
        '<w:jc w:val="center"/>'
        "<w:tblBorders>"
        '<w:top w:val="single" w:sz="8" w:space="0" w:color="94A3B8"/>'
        '<w:bottom w:val="single" w:sz="8" w:space="0" w:color="94A3B8"/>'
        '<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
        '<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>'
        '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>'
        "</w:tblBorders>"
        '<w:tblLayout w:type="fixed"/>'
        "</w:tblPr>"
        f"<w:tblGrid>{tbl_grid}</w:tblGrid>"
        + "".join(rows_xml)
        + "</w:tbl>"
    )


def _timeline_span(events: list[dict]) -> str:
    # Preserve the author's row order. Only summarize comparable point dates.
    dates = [ev["date"] for ev in events if ev.get("date") and ev["date"] != "日期待核"]
    if len(dates) == 1:
        return f" · 节点日期：{dates[0]}"
    points = []
    for label in dates:
        match = _DATE.fullmatch(label.translate(_DATE_ASCII))
        if not match:
            return ""
        key = tuple(int(part) for part in match.groups() if part)
        if points and len(points[0][0]) != len(key):
            return ""
        points.append((key, label))
    if not points:
        return ""
    start, end = min(points), max(points)
    if start[0] == end[0]:
        return f" · 节点日期：{start[1]}"
    return f" · 时间跨度：{start[1]} 至 {end[1]}"


def build_timeline_docx(
    title: str,
    content: str,
    output_path: str,
    images: list[dict],
    raw_timeline_events: list | None = None,
) -> None:
    """
    Court-ready Visual Case Timeline Word Document:
    1. Clean Title + Node Count / Date Span Header
    2. Section 1: Paginated High-DPI Visual Timeline Diagrams (full A4 content width, crisp legible type)
    3. Section 2: Editable Native Word Timeline Table (repeating header, cantSplit rows, semantic tags)
    4. Fallback: Only emits prose paragraphs if neither images nor structured timeline rows exist
    """
    events = _normalize_timeline_events(raw_timeline_events, content)
    sans_rpr = '<w:rFonts w:ascii="PingFang SC" w:eastAsia="微软雅黑" w:hAnsi="PingFang SC" w:cs="微软雅黑"/>'
    display_title = (title or "案件事实时间轴").strip()
    if display_title.endswith("_工作稿"):
        display_title = display_title[:-4].strip()

    date_span = _timeline_span(events)
    subtitle_text = (
        f"共 {len(events)} 个关键时间节点{date_span}"
        if events
        else "案件事实可视化时间轴与要点整理"
    )

    body_parts: list[str] = [
        "<w:p>"
        '<w:pPr><w:jc w:val="center"/><w:spacing w:before="60" w:after="80" w:line="420" w:lineRule="auto"/></w:pPr>'
        f'<w:r><w:rPr>{sans_rpr}<w:b/><w:color w:val="0F172A"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr>'
        f'<w:t xml:space="preserve">{escape(display_title)}</w:t></w:r></w:p>',
        "<w:p>"
        '<w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="200" w:line="280" w:lineRule="auto"/></w:pPr>'
        f'<w:r><w:rPr>{sans_rpr}<w:color w:val="64748B"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>'
        f'<w:t xml:space="preserve">{escape(subtitle_text)}</w:t></w:r></w:p>',
    ]

    def section_heading(text: str, page_break: bool = False) -> str:
        pb = "<w:pageBreakBefore/>" if page_break else ""
        return (
            "<w:p>"
            f'<w:pPr>{pb}<w:keepNext/><w:spacing w:before="140" w:after="120" w:line="320" w:lineRule="auto"/></w:pPr>'
            f'<w:r><w:rPr>{sans_rpr}<w:b/><w:color w:val="1E293B"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>'
            f'<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'
        )

    image_rels: list[tuple[str, str]] = []
    if images:
        body_parts.append(section_heading("一、可视化案件事实时间轴", page_break=False))
        for idx, img in enumerate(images):
            rid = f"rIdImg{img['idx']}"
            image_rels.append((rid, f"media/{img['filename']}"))
            body_parts.append(
                _make_image_para_xml(
                    rid,
                    img["idx"],
                    img["w_px"],
                    img["h_px"],
                    img["caption"],
                    max_cx=5760000,  # ~16.0 cm full content width
                    max_cy=8280000,  # ~23.0 cm full usable height
                    page_break_before=(idx > 0),
                )
            )

    if events:
        sec_num = "二" if images else "一"
        body_parts.append(
            section_heading(
                f"{sec_num}、案件事实时间轴对照表（可编辑）",
                page_break=bool(images),
            )
        )
        body_parts.append(_make_timeline_table_xml(events))

    # Only fall back to raw paragraphs if we have neither visual diagrams nor structured timeline events
    if not images and not events:
        cleaned = clean_md(content)
        for ln in cleaned.split("\n"):
            s = ln.strip()
            if s:
                body_parts.append(make_para(s, classify_line(s, False)))

    footer_rid = "rIdFooter1"
    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        "<w:body>"
        + "".join(body_parts)
        + "<w:sectPr>"
        f'<w:footerReference w:type="default" r:id="{footer_rid}"/>'
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1360" w:right="1360" w:bottom="1360" w:left="1360" w:header="709" w:footer="709" w:gutter="0"/>'
        "</w:sectPr>"
        "</w:body></w:document>"
    )

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", _content_types_xml(has_png=bool(images), has_footer=True))
        zf.writestr("_rels/.rels", RELS_XML)
        zf.writestr("word/_rels/document.xml.rels", _doc_rels_xml(image_rels, footer_rid=footer_rid))
        zf.writestr("word/styles.xml", STYLES_XML)
        zf.writestr("word/footer1.xml", CLIENT_INTERVIEW_FOOTER_XML)
        zf.writestr("word/document.xml", document_xml)
        for img in images:
            zf.writestr(f"word/media/{img['filename']}", img["bytes"])


def build_default_docx(title: str, content: str, output_path: str, images: list[dict]) -> None:
    cleaned = clean_md(content)
    raw_lines = [ln.strip() for ln in cleaned.split("\n") if ln.strip()]
    if not raw_lines:
        raw_lines = [title or "法律文书工作稿"]

    paras_xml = []
    image_rels: list[tuple[str, str]] = []
    first_is_title = classify_line(raw_lines[0], True) == "title"

    if not first_is_title and title.strip():
        paras_xml.append(make_para(title.strip(), "title"))
        for img in images:
            rid = f"rIdImg{img['idx']}"
            image_rels.append((rid, f"media/{img['filename']}"))
            paras_xml.append(_make_image_para_xml(rid, img["idx"], img["w_px"], img["h_px"], img["caption"]))
        for ln in raw_lines:
            paras_xml.append(make_para(ln, classify_line(ln, False)))
    else:
        for i, ln in enumerate(raw_lines):
            paras_xml.append(make_para(ln, classify_line(ln, i == 0)))
            if i == 0 and images:
                for img in images:
                    rid = f"rIdImg{img['idx']}"
                    image_rels.append((rid, f"media/{img['filename']}"))
                    paras_xml.append(_make_image_para_xml(rid, img["idx"], img["w_px"], img["h_px"], img["caption"]))

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        "<w:body>"
        + "".join(paras_xml)
        + "<w:sectPr>"
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="2098" w:right="1474" w:bottom="1984" w:left="1587" w:header="851" w:footer="992" w:gutter="0"/>'
        "</w:sectPr>"
        "</w:body></w:document>"
    )

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", _content_types_xml(has_png=bool(images), has_footer=False))
        zf.writestr("_rels/.rels", RELS_XML)
        zf.writestr("word/_rels/document.xml.rels", _doc_rels_xml(image_rels))
        zf.writestr("word/styles.xml", STYLES_XML)
        zf.writestr("word/document.xml", document_xml)
        for img in images:
            zf.writestr(f"word/media/{img['filename']}", img["bytes"])


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({"status": "error", "error": "usage: docx_export.py <payload.json> <output.docx>"}))
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        data = json.load(f)
    title = data.get("title", "")
    content = data.get("content", "")
    doc_style = (data.get("docStyle") or "").strip().lower()
    def clean_values(value):
        if isinstance(value, str):
            return _xml_text(value)
        if isinstance(value, dict):
            return {k: clean_values(v) for k, v in value.items()}
        if isinstance(value, list):
            return [clean_values(v) for v in value]
        return value

    data = clean_values(data)
    title, content = _xml_text(title), _xml_text(content)
    ref_docx = (data.get("referenceDocx") or "").strip()
    images = _decode_embedded_images(data.get("embeddedImages"))
    timeline_events = data.get("timelineEvents")

    if doc_style == "client_interview":
        build_client_interview_docx(title, content, sys.argv[2], images)
        print(json.dumps({"status": "ok", "path": sys.argv[2], "mode": "client_interview", "imageCount": len(images)}, ensure_ascii=False))
        sys.exit(0)

    if doc_style == "timeline":
        build_timeline_docx(title, content, sys.argv[2], images, timeline_events)
        print(
            json.dumps(
                {
                    "status": "ok",
                    "path": sys.argv[2],
                    "mode": "timeline",
                    "imageCount": len(images),
                    "eventCount": len(timeline_events) if isinstance(timeline_events, list) else 0,
                },
                ensure_ascii=False,
            )
        )
        sys.exit(0)

    if ref_docx and os.path.exists(ref_docx) and ref_docx.lower().endswith(".docx"):
        try:
            build_from_reference(title, content, ref_docx, sys.argv[2], images)
            print(json.dumps({"status": "ok", "path": sys.argv[2], "mode": "reference", "imageCount": len(images)}, ensure_ascii=False))
            sys.exit(0)
        except Exception as exc:
            sys.exit(f"参考模板导出失败：{exc}")
    build_default_docx(title, content, sys.argv[2], images)
    print(json.dumps({"status": "ok", "path": sys.argv[2], "mode": "default", "imageCount": len(images)}, ensure_ascii=False))
