#!/usr/bin/env python3
"""Folion Beta Standard 4-Column Word (.docx) Evidence List Generator (zero external deps).
Standard Chinese litigation evidence list specification:
- A4 portrait, centered title
- 4-column table: 序号 (800) | 证据名称 (2240) | 证明内容与证明目的 (4882) | 页码 (940)
- Light-gray header row (#E5E7EB) with cross-page repeat (<w:tblHeader/>)
- Light-orange merged group title row (#FDE6D2): 「第一组：……」
- Bold inline sub-labels 「证明内容：」「证明目的：」 inside the 3rd column
"""

import json
import os
import sys
import zipfile
from xml.sax.saxutils import escape

COL_WIDTHS = (800, 2240, 4882, 940)
TOTAL_WIDTH = sum(COL_WIDTHS)
HEADERS = ["序号", "证据名称", "证明内容与证明目的", "页码"]


def cn_num(n: int) -> str:
    digits = "零一二三四五六七八九"
    if n < 10:
        return digits[n]
    if n < 20:
        return "十" + (digits[n % 10] if n % 10 else "")
    if n < 100:
        return digits[n // 10] + "十" + (digits[n % 10] if n % 10 else "")
    return str(n)


def run_xml(text: str, bold: bool = False, size_half_pt: int = 21, font: str = "仿宋_GB2312") -> str:
    b = "<w:b/>" if bold else ""
    import re
    clean = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", text)
    safe = '</w:t><w:br/><w:t xml:space="preserve">'.join(escape(line) for line in clean.split("\n"))
    return (
        f'<w:r><w:rPr>'
        f'<w:rFonts w:ascii="{font}" w:eastAsia="{font}" w:hAnsi="{font}"/>'
        f'{b}<w:sz w:val="{size_half_pt}"/><w:szCs w:val="{size_half_pt}"/>'
        f'</w:rPr><w:t xml:space="preserve">{safe}</w:t></w:r>'
    )


def cell_xml(
    paragraphs_xml: str,
    width: int,
    fill: str = "",
    grid_span: int = 1,
    center: bool = False,
) -> str:
    shd = f'<w:shd w:val="clear" w:color="auto" w:fill="{fill}"/>' if fill else ""
    span = f'<w:gridSpan w:val="{grid_span}"/>' if grid_span > 1 else ""
    v_align = '<w:vAlign w:val="center"/>'
    return (
        f'<w:tc><w:tcPr>'
        f'<w:tcW w:w="{width}" w:type="dxa"/>'
        f'{span}{shd}{v_align}'
        f'<w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/>'
        f'<w:left w:w="110" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tcMar>'
        f'</w:tcPr>{paragraphs_xml}</w:tc>'
    )


def para_xml(runs: str, center: bool = False, line: int = 320, space_after: int = 40) -> str:
    jc = '<w:jc w:val="center"/>' if center else '<w:jc w:val="left"/>'
    return (
        f'<w:p><w:pPr>{jc}'
        f'<w:spacing w:line="{line}" w:lineRule="auto" w:after="{space_after}"/>'
        f'</w:pPr>{runs}</w:p>'
    )


def build_document_xml(title: str, subtitle: str, groups: list) -> str:
    title_p = para_xml(run_xml(title, bold=True, size_half_pt=32, font="黑体"), center=True, line=360, space_after=100)
    sub_p = (
        para_xml(run_xml(subtitle, bold=False, size_half_pt=21, font="仿宋_GB2312"), center=True, line=300, space_after=160)
        if subtitle
        else ""
    )

    grid_cols = "".join(f'<w:gridCol w:w="{w}"/>' for w in COL_WIDTHS)

    # Header row (light gray #E5E7EB, repeating across pages)
    head_cells = "".join(
        cell_xml(
            para_xml(run_xml(h, bold=True, size_half_pt=21, font="黑体"), center=True, space_after=0),
            COL_WIDTHS[i],
            fill="E5E7EB",
            center=True,
        )
        for i, h in enumerate(HEADERS)
    )
    rows_xml = [f'<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>{head_cells}</w:tr>']

    serial = 0
    for gi, grp in enumerate(groups, 1):
        g_title = str(grp.get("title") or "案件证据材料").strip()
        label = f"第{cn_num(gi)}组：{g_title}"
        g_cell = cell_xml(
            para_xml(run_xml(label, bold=True, size_half_pt=21, font="黑体"), center=False, space_after=0),
            TOTAL_WIDTH,
            fill="FDE6D2",
            grid_span=4,
        )
        rows_xml.append(f'<w:tr><w:trPr><w:cantSplit/></w:trPr>{g_cell}</w:tr>')

        for item in grp.get("items", []):
            serial += 1
            name = str(item.get("name") or "").strip()
            content = str(item.get("content") or "载明该证据原件直接记载的客观事实（请核对原件补充）。").strip()
            purpose = str(item.get("purpose") or "证明本组对应待证事实。").strip()
            page_str = str(item.get("pageRange") or "").strip()

            c1 = cell_xml(para_xml(run_xml(str(serial)), center=True, space_after=0), COL_WIDTHS[0], center=True)
            c2 = cell_xml(para_xml(run_xml(name), center=False, space_after=0), COL_WIDTHS[1])
            p_content = para_xml(
                run_xml("证明内容：", bold=True) + run_xml(content, bold=False),
                center=False,
                space_after=60,
            )
            p_purpose = para_xml(
                run_xml("证明目的：", bold=True) + run_xml(purpose, bold=False),
                center=False,
                space_after=0,
            )
            c3 = cell_xml(p_content + p_purpose, COL_WIDTHS[2])
            c4 = cell_xml(para_xml(run_xml(page_str), center=True, space_after=0), COL_WIDTHS[3], center=True)
            rows_xml.append(f'<w:tr><w:trPr><w:cantSplit/></w:trPr>{c1}{c2}{c3}{c4}</w:tr>')

    tbl = (
        '<w:tbl>'
        '<w:tblPr>'
        f'<w:tblW w:w="{TOTAL_WIDTH}" w:type="dxa"/>'
        '<w:tblLayout w:type="fixed"/>'
        '<w:tblBorders>'
        '<w:top w:val="single" w:sz="6" w:space="0" w:color="4B5563"/>'
        '<w:left w:val="single" w:sz="6" w:space="0" w:color="4B5563"/>'
        '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="4B5563"/>'
        '<w:right w:val="single" w:sz="6" w:space="0" w:color="4B5563"/>'
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="9CA3AF"/>'
        '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="9CA3AF"/>'
        '</w:tblBorders>'
        '</w:tblPr>'
        f'<w:tblGrid>{grid_cols}</w:tblGrid>'
        + "".join(rows_xml)
        + '</w:tbl>'
    )

    sect = (
        '<w:sectPr>'
        '<w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>'
        '</w:sectPr>'
    )

    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f'<w:body>{title_p}{sub_p}{tbl}{sect}</w:body>'
        '</w:document>'
    )


def write_docx(output_path: str, doc_xml: str):
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '</Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '</Relationships>'
    )
    with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("word/document.xml", doc_xml.encode("utf-8"))


def main():
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    output_path = payload.get("outputPath", "")
    title = payload.get("title", "证据清单")
    subtitle = payload.get("subtitle", "")
    groups = payload.get("groups", [])
    if not output_path:
        print(json.dumps({"ok": False, "error": "缺少输出路径"}, ensure_ascii=False))
        sys.exit(1)
    doc_xml = build_document_xml(title, subtitle, groups)
    write_docx(output_path, doc_xml)
    item_count = sum(len(g.get("items", [])) for g in groups)
    print(json.dumps({"ok": True, "outputPath": output_path, "itemCount": item_count}, ensure_ascii=False))


if __name__ == "__main__":
    main()
