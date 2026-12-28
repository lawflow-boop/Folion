import json
import os
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPTS_DIR = os.path.join(ROOT, "scripts")
W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def run_script(script_name, args=None, stdin_data=None):
    cmd = [sys.executable, os.path.join(SCRIPTS_DIR, script_name)] + (args or [])
    proc = subprocess.run(
        cmd,
        input=stdin_data,
        text=True,
        capture_output=True,
        check=False,
    )
    return proc


class TestPythonToolScripts(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="folion_py_test_")

    def tearDown(self):
        self.tmp.cleanup()

    def test_evidence_list_docx_structure(self):
        out_path = os.path.join(self.tmp.name, "测试证据清单.docx")
        payload = {
            "outputPath": out_path,
            "title": "原告证据清单",
            "subtitle": "案号：（2026）沪0101民初0001号",
            "groups": [
                {
                    "title": "合同成立与履约事实",
                    "items": [
                        {
                            "name": "采购框架协议（2025年3月1日）",
                            "content": "双方加盖公章，约定货款总额128万元。",
                            "purpose": "证明双方买卖合同关系依法成立并生效。",
                            "pageRange": "1-6",
                        }
                    ],
                }
            ],
        }
        proc = run_script("evidence_list_docx.py", stdin_data=json.dumps(payload, ensure_ascii=False))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertTrue(res["ok"])
        self.assertEqual(res["itemCount"], 1)
        self.assertTrue(os.path.exists(out_path))

        with zipfile.ZipFile(out_path, "r") as zf:
            xml_text = zf.read("word/document.xml").decode("utf-8")
        self.assertIn("<w:tblHeader/>", xml_text)
        self.assertIn('w:fill="E5E7EB"', xml_text)
        self.assertIn('w:fill="FDE6D2"', xml_text)
        self.assertIn("第一组：合同成立与履约事实", xml_text)
        self.assertIn("证明内容：", xml_text)
        self.assertIn("证明目的：", xml_text)

    def test_docx_redline_author_and_default_author(self):
        # Generate a minimal valid docx via manual zip
        base_doc = os.path.join(self.tmp.name, "代理词草稿.docx")
        default_doc = os.path.join(self.tmp.name, "代理词终稿.docx")
        doc_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            "<w:body>"
            "<w:p><w:r><w:t>被告应当支付违约金10万元。</w:t></w:r></w:p>"
            "<w:p><w:r><w:t>特此代理。</w:t></w:r></w:p>"
            "</w:body></w:document>"
        )
        settings_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'
        )
        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
            "</Types>"
        )
        for target in (base_doc, default_doc):
            with zipfile.ZipFile(target, "w") as zf:
                zf.writestr("[Content_Types].xml", content_types)
                zf.writestr("word/document.xml", doc_xml)
                zf.writestr("word/settings.xml", settings_xml)

        # 1. Read paragraphs
        p_read = run_script("docx_redline.py", ["read", base_doc])
        self.assertEqual(p_read.returncode, 0, p_read.stderr)
        read_res = json.loads(p_read.stdout)
        self.assertEqual(len(read_res["paragraphs"]), 2)
        self.assertEqual(read_res["paragraphs"][0]["text"], "被告应当支付违约金10万元。")

        # 2. Apply tracked redline with custom author
        edits = json.dumps([{"index": 0, "newText": "被告应当支付违约金15万元。"}], ensure_ascii=False)
        p_apply = run_script("docx_redline.py", ["apply", base_doc, edits, "张律师"])
        self.assertEqual(p_apply.returncode, 0, p_apply.stdout + p_apply.stderr)
        apply_res = json.loads(p_apply.stdout)
        self.assertEqual(apply_res["status"], "ok")
        self.assertEqual(apply_res["changedCount"], 1)
        self.assertEqual(apply_res["author"], "张律师")

        with zipfile.ZipFile(base_doc, "r") as zf:
            root = ET.fromstring(zf.read("word/document.xml"))
            settings = zf.read("word/settings.xml").decode("utf-8")
        ins_nodes = list(root.iter(f"{W_NS}ins"))
        del_nodes = list(root.iter(f"{W_NS}del"))
        self.assertTrue(len(ins_nodes) >= 1 and len(del_nodes) >= 1)
        self.assertEqual(ins_nodes[0].attrib.get(f"{W_NS}author"), "张律师")
        self.assertIn("trackRevisions", settings)

        # 3. Apply with omitted author -> defaults to generic "律师"
        p_def = run_script("docx_redline.py", ["apply", default_doc, edits])
        self.assertEqual(p_def.returncode, 0, p_def.stderr)
        def_res = json.loads(p_def.stdout)
        self.assertEqual(def_res["status"], "ok")
        self.assertEqual(def_res["author"], "律师")
        self.assertEqual(def_res["savedPath"], default_doc)

    def test_pdf_toolkit_merge_redact_and_annotate(self):
        import fitz

        pdf1 = os.path.join(self.tmp.name, "doc1.pdf")
        pdf2 = os.path.join(self.tmp.name, "doc2.pdf")

        d1 = fitz.open()
        p1 = d1.new_page()
        p1.insert_text((72, 100), "Phone: 13812345678  ID: 310101199001011234")
        p1.insert_text((72, 140), "Amount: 13800000000")
        d1.save(pdf1)
        d1.close()

        d2 = fitz.open()
        p2 = d2.new_page()
        p2.insert_text((72, 100), "Exhibit Page Two Content")
        d2.save(pdf2)
        d2.close()

        # 1. merge_bates
        merged = os.path.join(self.tmp.name, "merged.pdf")
        merge_payload = {
            "files": [
                {"path": pdf1, "fileName": "doc1.pdf", "relPath": "doc1.pdf"},
                {"path": pdf2, "fileName": "doc2.pdf", "relPath": "doc2.pdf"},
            ],
            "outputPath": merged,
            "prefix": "EV",
            "startNumber": 1,
            "stampEnabled": True,
        }
        p_merge = run_script("pdf_toolkit.py", ["merge_bates"], stdin_data=json.dumps(merge_payload))
        self.assertEqual(p_merge.returncode, 0, p_merge.stderr)
        m_res = json.loads(p_merge.stdout)
        self.assertTrue(m_res["ok"])
        self.assertEqual(m_res["totalPages"], 2)
        self.assertEqual(m_res["pageRanges"][1]["startPage"], 2)

        # 2. redact phone & ID irreversibly
        redacted = os.path.join(self.tmp.name, "redacted.pdf")
        redact_payload = {
            "sourcePath": pdf1,
            "outputPath": redacted,
            "redactPhone": True,
            "redactIdCard": True,
            "redactBank": False,
            "customTerms": [],
        }
        p_red = run_script("pdf_toolkit.py", ["redact"], stdin_data=json.dumps(redact_payload))
        self.assertEqual(p_red.returncode, 0, p_red.stderr)
        r_res = json.loads(p_red.stdout)
        self.assertTrue(r_res["ok"])
        self.assertGreaterEqual(r_res["redactedCount"], 2)
        check_doc = fitz.open(redacted)
        extracted = check_doc[0].get_text()
        check_doc.close()
        self.assertNotIn("13812345678", extracted)
        self.assertNotIn("310101199001011234", extracted)

        # 3. export_annotated
        annotated = os.path.join(self.tmp.name, "annotated.pdf")
        ann_payload = {
            "sourcePath": pdf2,
            "outputPath": annotated,
            "annotations": [
                {
                    "page": 1,
                    "color": "hl-yellow",
                    "kind": "text",
                    "quote": "Exhibit Page Two",
                    "note": "核心事实标注",
                    "rects": [{"x": 10, "y": 10, "w": 30, "h": 5}],
                }
            ],
        }
        p_ann = run_script("pdf_toolkit.py", ["export_annotated"], stdin_data=json.dumps(ann_payload))
        self.assertEqual(p_ann.returncode, 0, p_ann.stderr)
        a_res = json.loads(p_ann.stdout)
        self.assertTrue(a_res["ok"])
        self.assertEqual(a_res["writtenCount"], 1)

    def test_pdf_redact_p0_5_and_p0_7_matrix(self):
        import fitz

        cjk_font = None
        for cand in [
            "/System/Library/Fonts/STHeiti Light.ttc",
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/Hiragino Sans GB.ttc",
        ]:
            if os.path.exists(cand):
                cjk_font = cand
                break
        if not cjk_font:
            self.skipTest("No macOS CJK font available for matrix test")

        src_pdf = os.path.join(self.tmp.name, "matrix_in.pdf")
        out_pdf = os.path.join(self.tmp.name, "matrix_out.pdf")
        doc = fitz.open()

        def put(p, x, y, text):
            p.insert_text((x, y), text, fontsize=12, fontname="cjk", fontfile=cjk_font)

        # Page 1: split phone across 2 lines with trailing zeros (P0-5)
        p1 = doc.new_page()
        put(p1, 54, 120, "联系电话")
        put(p1, 54, 155, "13")
        put(p1, 54, 178, "800000000")

        # Page 2: phone with 2 spaces, 5 spaces, and 3-3-3-2 grouping (P0-5)
        p2 = doc.new_page()
        put(p2, 54, 120, "联系电话")
        put(p2, 54, 155, "138  00000000")
        put(p2, 54, 210, "138     0000     0000")
        put(p2, 54, 265, "138 000 000 00")
        put(p2, 54, 320, "138-000-000-00")

        # Page 3: borderless price table (首期款 138 / 尾款 50000001) MUST NOT redact (P0-7)
        p3 = doc.new_page()
        put(p3, 54, 120, "款项名称")
        put(p3, 262, 120, "合同价款（元）")
        put(p3, 54, 155, "首期款")
        put(p3, 262, 155, "138")
        put(p3, 54, 190, "尾款")
        put(p3, 262, 190, "50000001")

        # Page 4: bordered price column with integer 13800000000 MUST NOT redact & MUST warn (P0-7)
        p4 = doc.new_page()
        p4.draw_rect(fitz.Rect(50, 105, 420, 210))
        p4.draw_line((50, 140), (420, 140))
        p4.draw_line((240, 105), (240, 210))
        put(p4, 72, 128, "款项名称")
        put(p4, 272, 128, "合同价款（元）")
        put(p4, 72, 170, "总价")
        put(p4, 272, 170, "13800000000")

        doc.save(src_pdf)
        doc.close()

        payload = {
            "sourcePath": src_pdf,
            "outputPath": out_pdf,
            "redactIdCard": True,
            "redactBankCard": True,
            "redactPhone": True,
            "customTerms": [],
        }
        proc = run_script("pdf_toolkit.py", ["redact"], stdin_data=json.dumps(payload))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertTrue(res["ok"])
        self.assertEqual(res["affectedPages"], [1, 2])
        self.assertIn(4, res["unverifiedPages"])

        out_doc = fitz.open(out_pdf)
        t1 = out_doc[0].get_text()
        t2 = out_doc[1].get_text()
        t3 = out_doc[2].get_text()
        t4 = out_doc[3].get_text()
        out_doc.close()

        self.assertNotIn("800000000", t1)
        self.assertNotIn("138", t2)
        self.assertIn("138", t3)
        self.assertIn("50000001", t3)
        self.assertIn("13800000000", t4)

    def test_pdf_redact_f1_all_carriers_and_f5_dot_phone(self):
        import fitz

        phone = "13800000000"
        modes = ["dot", "meta", "annot", "link", "field", "clean", "amount_decimal"]
        for mode in modes:
            src = os.path.join(self.tmp.name, f"{mode}.pdf")
            out = os.path.join(self.tmp.name, f"{mode}_out.pdf")
            doc = fitz.open()
            p = doc.new_page()
            if mode == "amount_decimal":
                p.insert_text((60, 80), "Contract amount: 138000000.00 RMB")
            else:
                display = "138.000.000.00" if mode == "dot" else phone
                p.insert_text((60, 80), f"QA Contact phone: {display}")
            if mode == "meta":
                doc.set_metadata({"subject": f"Tel: {phone}"})
            elif mode == "annot":
                p.add_text_annot((60, 140), f"Contact phone: {phone}")
            elif mode == "link":
                p.insert_link(
                    {
                        "kind": fitz.LINK_URI,
                        "from": fitz.Rect(70, 145, 300, 180),
                        "uri": f"tel:{phone}",
                    }
                )
            elif mode == "field":
                w = fitz.Widget()
                w.field_name = "phone"
                w.field_value = phone
                w.rect = fitz.Rect(70, 110, 300, 132)
                w.field_type = fitz.PDF_WIDGET_TYPE_TEXT
                p.add_widget(w)
            doc.save(src)
            doc.close()

            proc = run_script(
                "pdf_toolkit.py",
                ["redact"],
                stdin_data=json.dumps(
                    {
                        "sourcePath": src,
                        "outputPath": out,
                        "redactIdCard": True,
                        "redactBankCard": True,
                        "redactPhone": True,
                        "customTerms": [],
                    }
                ),
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertTrue(res["ok"], f"{mode}: {res}")

            chk = fitz.open(out)
            cp = chk[0]
            body = cp.get_text()
            meta_subj = (chk.metadata or {}).get("subject", "")
            annots = [a.info.get("content", "") for a in (cp.annots() or [])]
            links = [l.get("uri", "") for l in (cp.get_links() or [])]
            widgets = [str(w.field_value or "") for w in (cp.widgets() or [])]

            if mode == "amount_decimal":
                self.assertEqual(res["redactedCount"], 0)
                self.assertIn("138000000.00", body)
            else:
                self.assertGreaterEqual(res["redactedCount"], 1, f"{mode}: expected redaction hit")
                self.assertEqual(res["unverifiedPages"], [], f"{mode}: unexpected unverified pages {res}")
                self.assertEqual(res["residualLocations"], [], f"{mode}: unexpected residuals {res}")
                self.assertNotIn(phone, body, f"{mode}: body leaked")
                self.assertNotIn("138.000.000.00", body, f"{mode}: dot phone leaked")
                self.assertNotIn(phone, meta_subj, f"{mode}: metadata leaked")
                for a_txt in annots:
                    self.assertNotIn(phone, a_txt, f"{mode}: annot leaked")
                for u in links:
                    self.assertNotIn(phone, u, f"{mode}: link leaked")
                for wv in widgets:
                    self.assertNotIn(phone, wv, f"{mode}: widget leaked")
            chk.close()

    def test_pdf_merge_bates_f4_rotated_pages(self):
        import fitz

        for position in ("bottom-right", "bottom-center"):
            files = []
            orig_digests = []
            for rot in (0, 90, 180, 270):
                sp = os.path.join(self.tmp.name, f"rot_{position}_{rot}.pdf")
                d = fitz.open()
                p = d.new_page()
                p.insert_text((60, 80), f"Body rot {rot}")
                p.set_rotation(rot)
                d.save(sp)
                d.close()
                f_orig = fitz.open(sp)
                orig_digests.append(f_orig[0].get_pixmap().digest)
                f_orig.close()
                files.append({"path": sp, "fileName": f"rot_{rot}.pdf", "relPath": f"rot_{rot}.pdf"})

            out_pdf = os.path.join(self.tmp.name, f"merged_{position}.pdf")
            proc = run_script(
                "pdf_toolkit.py",
                ["merge_bates"],
                stdin_data=json.dumps(
                    {
                        "files": files,
                        "outputPath": out_pdf,
                        "prefix": "EV",
                        "startNumber": 1,
                        "position": position,
                        "stampEnabled": True,
                    }
                ),
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["totalPages"], 4)

            merged = fitz.open(out_pdf)
            for idx, page in enumerate(merged):
                txt = page.get_text()
                self.assertIn(f"EV-{idx + 1:03d}", txt, f"pos={position} page={idx + 1} rot={page.rotation}")
                self.assertNotEqual(
                    page.get_pixmap().digest,
                    orig_digests[idx],
                    f"pos={position} page={idx + 1} rot={page.rotation} stamp must visibly render",
                )
            merged.close()

    def test_local_ocr_f2_pages_arg_and_single_page_render(self):
        import fitz
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "local_ocr_mod", os.path.join(SCRIPTS_DIR, "local_ocr.py")
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        self.assertEqual(mod._parse_pages_arg("2, 5, 2, 0, abc, 1"), [1, 2, 5])
        is_worker, fp, pages = mod._parse_cli_args(["/tmp/a.pdf", "--pages", "2,4"])
        self.assertFalse(is_worker)
        self.assertEqual(fp, "/tmp/a.pdf")
        self.assertEqual(pages, [2, 4])
        is_worker2, fp2, pages2 = mod._parse_cli_args(["--worker"])
        self.assertTrue(is_worker2)
        self.assertIsNone(fp2)
        self.assertIsNone(pages2)

        pdf_path = os.path.join(self.tmp.name, "hybrid_src.pdf")
        doc = fitz.open()
        p1 = doc.new_page()
        p1.insert_text((60, 80), "Native Page One 5280")
        p2 = doc.new_page()
        p2.insert_text((60, 80), "Target Page Two 5280")
        doc.save(pdf_path)
        doc.close()

        out_png = os.path.join(self.tmp.name, "page2.png")
        self.assertTrue(mod._render_pdf_page_to_png(pdf_path, 2, out_png))
        self.assertTrue(os.path.exists(out_png))
        self.assertFalse(mod._render_pdf_page_to_png(pdf_path, 3, out_png))

    def test_pdf_redact_r2_a_field_name_nested_bookmarks_and_composite(self):
        import fitz

        phone = "13800000000"
        dot_phone = "138.000.000.00"

        def assert_no_raw_leaks(pdf_path):
            d = fitz.open(pdf_path)
            try:
                for xref in range(1, d.xref_length()):
                    raw = d.xref_object(xref).encode() + (d.xref_stream(xref) or b"")
                    for needle in (phone, dot_phone):
                        for enc in ("ascii", "utf-16-be"):
                            self.assertNotIn(
                                needle.encode(enc),
                                raw,
                                f"{pdf_path}: raw xref {xref} leaked {needle} ({enc})",
                            )
                    self.assertNotIn(b"3133383030303030303030", raw)
            finally:
                d.close()

        # 1. formname.pdf: ONLY field_name (/T) has phone, field_value is normal 'QA no value'
        form_src = os.path.join(self.tmp.name, "formname.pdf")
        form_out = os.path.join(self.tmp.name, "formname_out.pdf")
        d = fitz.open()
        p = d.new_page()
        p.insert_text((60, 40), "QA Control text - Preserve 5830 - formname")
        w = fitz.Widget()
        w.field_name = f"Contact {phone}"
        w.field_value = "QA no value"
        w.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        w.rect = fitz.Rect(80, 110, 330, 140)
        p.add_widget(w)
        d.save(form_src)
        d.close()

        proc = run_script(
            "pdf_toolkit.py",
            ["redact"],
            stdin_data=json.dumps({"sourcePath": form_src, "outputPath": form_out, "redactPhone": True}),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertTrue(res["ok"])
        self.assertEqual(res["redactedCount"], 1)
        self.assertEqual(res["residualLocations"], [])
        chk = fitz.open(form_out)
        self.assertIn("Preserve 5830", chk[0].get_text())
        widgets = list(chk[0].widgets() or [])
        self.assertEqual(len(widgets), 1)
        self.assertEqual(widgets[0].field_value, "QA no value")
        self.assertNotIn(phone, widgets[0].field_name)
        chk.close()
        assert_no_raw_leaks(form_out)

        # 2. outline.pdf: nested bookmarks with normal title, phone, dot-phone, and decimal amount
        toc_src = os.path.join(self.tmp.name, "outline.pdf")
        toc_out = os.path.join(self.tmp.name, "outline_out.pdf")
        d = fitz.open()
        p1 = d.new_page()
        p1.insert_text((60, 40), "QA Control text - Preserve 5830 - outline")
        p2 = d.new_page()
        p2.insert_text((60, 40), "Page 2 normal")
        d.set_toc(
            [
                [1, "Chapter 1 Normal", 1],
                [2, f"Contact {phone}", 1],
                [3, f"Deep {dot_phone}", 2],
                [1, "Amount 138000000.00 RMB", 2],
            ]
        )
        d.save(toc_src)
        d.close()

        proc = run_script(
            "pdf_toolkit.py",
            ["redact"],
            stdin_data=json.dumps({"sourcePath": toc_src, "outputPath": toc_out, "redactPhone": True}),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertTrue(res["ok"])
        self.assertEqual(res["redactedCount"], 2)
        self.assertEqual(res["residualLocations"], [])
        chk = fitz.open(toc_out)
        toc = chk.get_toc()
        self.assertEqual(len(toc), 4)
        self.assertEqual(toc[0][1], "Chapter 1 Normal")
        self.assertNotIn(phone, toc[1][1])
        self.assertEqual(toc[1][0], 2)
        self.assertNotIn(dot_phone, toc[2][1])
        self.assertEqual(toc[2][0], 3)
        self.assertEqual(toc[3][1], "Amount 138000000.00 RMB")
        chk.close()
        assert_no_raw_leaks(toc_out)

        # 3. composite.pdf: combined carriers + decimal amount + normal widget value preserved
        comp_src = os.path.join(self.tmp.name, "composite.pdf")
        comp_out = os.path.join(self.tmp.name, "composite_out.pdf")
        d = fitz.open()
        p = d.new_page()
        p.insert_text((60, 40), "QA Control text - Preserve 5830 - composite")
        p.add_freetext_annot(fitz.Rect(60, 60, 390, 100), f"QA PHONE {phone}", fontsize=16)
        w1 = fitz.Widget()
        w1.field_name = f"Contact {phone}"
        w1.field_value = "QA no value"
        w1.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        w1.rect = fitz.Rect(80, 110, 330, 140)
        p.add_widget(w1)
        p.insert_text((60, 180), f"Phone: {dot_phone}")
        p.insert_text((60, 212), "Amount: 138000000.00 RMB")
        p.add_text_annot((65, 240), f"Tel {phone}")
        p.insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(60, 265, 270, 285), "uri": f"tel:{phone}"})
        d.set_metadata({"subject": f"Tel {phone}"})
        d.set_xml_metadata(f"<meta>Tel {phone}</meta>")
        w2 = fitz.Widget()
        w2.field_name = "phone"
        w2.field_value = phone
        w2.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        w2.rect = fitz.Rect(70, 330, 340, 358)
        p.add_widget(w2)
        d.save(comp_src)
        d.close()

        proc = run_script(
            "pdf_toolkit.py",
            ["redact"],
            stdin_data=json.dumps({"sourcePath": comp_src, "outputPath": comp_out, "redactPhone": True}),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertTrue(res["ok"])
        self.assertEqual(res["residualLocations"], [])
        chk = fitz.open(comp_out)
        txt = chk[0].get_text()
        self.assertIn("Preserve 5830", txt)
        self.assertIn("138000000.00", txt)
        self.assertIn("QA no value", txt)
        chk.close()
        assert_no_raw_leaks(comp_out)

    def test_pdf_redact_r3_1_widget_dv_and_2_attachments(self):
        import fitz

        phone = "13800000000"

        def assert_no_raw_phone(pdf_path):
            d = fitz.open(pdf_path)
            try:
                for xref in range(1, d.xref_length()):
                    raw = d.xref_object(xref).encode() + (d.xref_stream(xref) or b"")
                    for enc in ("ascii", "utf-16-be"):
                        self.assertNotIn(phone.encode(enc), raw, f"{pdf_path} xref {xref} leaked phone")
            finally:
                d.close()

        # 1a. default.pdf: 0 body hits + sensitive /DV + normal field_value 'QA control'
        for name, add_body_phone in (("default", False), ("extra_default", True)):
            src = os.path.join(self.tmp.name, f"{name}.pdf")
            out = os.path.join(self.tmp.name, f"{name}_out.pdf")
            d = fitz.open()
            p = d.new_page()
            p.insert_text((65, 60), f"QA Control 5830 - {name}")
            if add_body_phone:
                p.insert_text((65, 85), f"Phone: {phone}")
            w = fitz.Widget()
            w.field_type = fitz.PDF_WIDGET_TYPE_TEXT
            w.field_name = "Tel"
            w.field_value = "QA control"
            w.rect = fitz.Rect(60, 100, 360, 150)
            p.add_widget(w)
            d.xref_set_key(next(p.widgets()).xref, "DV", f"({phone})")
            d.save(src)
            d.close()

            proc = run_script(
                "pdf_toolkit.py",
                ["redact"],
                stdin_data=json.dumps({"sourcePath": src, "outputPath": out, "redactPhone": True}),
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertTrue(res["ok"])
            self.assertEqual(res["redactedCount"], 2 if add_body_phone else 1)
            self.assertEqual(res["residualLocations"], [])
            chk = fitz.open(out)
            w_out = next(chk[0].widgets())
            self.assertEqual(w_out.field_value, "QA control")
            self.assertEqual(chk.xref_get_key(w_out.xref, "DV")[0], "null")
            self.assertIn("QA Control 5830", chk[0].get_text())
            chk.close()
            assert_no_raw_phone(out)

        # 2. Embedded & page-level attachments:
        #    - Risky or uninspectable binary attachments MUST be blocked BEFORE publishing outputPath
        #      (no file created, pre-existing output NOT overwritten/deleted, source untouched).
        #    - Normal clean plain-text attachments (doc-level & page-level) MUST still succeed and preserve attachment.
        doc_att_cases = [
            ("attach", "QA-note.txt", f"Phone {phone}", f"Phone: {phone}".encode(), False, True),
            ("attname", f"QA-{phone}.txt", "QA safe", b"QA control", False, True),
            ("extra_payload", "QA.txt", "QA", f"Phone: {phone}".encode(), False, True),
            ("extra_desc", "QA.txt", f"Phone: {phone}", b"QA safe", False, True),
            ("extra_dual", "QA.txt", "QA", f"Phone: {phone}".encode(), True, True),
            ("utf16_att", "sample.txt", "QA", f"Phone {phone}".encode("utf-16"), False, True),
            ("binary_att", "scan.png", "Scan image", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", False, True),
            ("opaque_att", "data.bin", "Opaque", bytes(range(256)), False, True),
            ("safe_att", "QA-safe.txt", "Normal memo", b"QA safe memo 5830", False, False),
        ]
        for cname, fname, desc, payload_bytes, with_body, expect_blocked in doc_att_cases:
            src = os.path.join(self.tmp.name, f"{cname}.pdf")
            out = os.path.join(self.tmp.name, f"{cname}_out.pdf")
            d = fitz.open()
            p = d.new_page()
            p.insert_text((55, 60), f"Synthetic QA 5830 {cname}")
            if with_body:
                p.insert_text((55, 90), f"Phone: {phone}")
            d.embfile_add(fname, payload_bytes, filename=fname, desc=desc)
            d.save(src)
            d.close()
            src_bytes_before = Path(src).read_bytes()

            proc = run_script(
                "pdf_toolkit.py",
                ["redact"],
                stdin_data=json.dumps({"sourcePath": src, "outputPath": out, "redactPhone": True}),
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertTrue(res["ok"])
            self.assertEqual(Path(src).read_bytes(), src_bytes_before, f"{cname}: source must stay untouched")
            if expect_blocked:
                self.assertTrue(res.get("blocked"), f"{cname}: expected blocked=True, got {res}")
                self.assertEqual(res.get("outputPath"), "", f"{cname}: blocked must return empty outputPath")
                self.assertFalse(os.path.exists(out), f"{cname}: blocked must NOT create unsafe output file")
                self.assertTrue(len(res["residualLocations"]) >= 1, f"{cname}: expected residual location {res}")
                self.assertTrue(bool(res["warning"]), f"{cname}: expected warning {res}")
            else:
                self.assertFalse(res.get("blocked"), f"{cname}: safe attachment must not be blocked {res}")
                self.assertTrue(os.path.exists(out), f"{cname}: safe output must be written")
                self.assertEqual(res["residualLocations"], [], f"{cname}: unexpected residual {res}")
                self.assertEqual(res["warning"], "", f"{cname}: unexpected warning {res}")
                chk = fitz.open(out)
                self.assertEqual(chk.embfile_names(), [fname], f"{cname}: safe attachment must be preserved")
                chk.close()

        # 2b. Page-level FileAttachment annotations (sensitive text, nested PDF binary, and safe text)
        inner_pdf = fitz.open()
        ip = inner_pdf.new_page()
        ip.insert_text((60, 80), f"Inner phone: {phone}")
        inner_pdf_bytes = inner_pdf.tobytes()
        inner_pdf.close()

        page_att_cases = [
            ("pagefile", "QA-item.txt", b"Contact phone 13800000000", "QA sample", True),
            ("pagebin", "QA-item.pdf", inner_pdf_bytes, "QA sample", True),
            ("pagegood", "QA-item.txt", b"QA safe 5830", "QA sample", False),
        ]
        for cname, fname, payload_bytes, desc, expect_blocked in page_att_cases:
            src = os.path.join(self.tmp.name, f"{cname}.pdf")
            out = os.path.join(self.tmp.name, f"{cname}_out.pdf")
            d = fitz.open()
            p = d.new_page()
            p.insert_text((60, 120), f"QA Control 5830 preserve {cname}")
            p.add_file_annot((60, 150), payload_bytes, fname, desc=desc)
            d.save(src)
            d.close()

            proc = run_script(
                "pdf_toolkit.py",
                ["redact"],
                stdin_data=json.dumps({"sourcePath": src, "outputPath": out, "redactPhone": True}),
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            res = json.loads(proc.stdout)
            self.assertTrue(res["ok"])
            if expect_blocked:
                self.assertTrue(res.get("blocked"), f"{cname}: expected blocked=True")
                self.assertFalse(os.path.exists(out), f"{cname}: blocked must NOT create unsafe output")
            else:
                self.assertFalse(res.get("blocked"), f"{cname}: safe page attachment must not be blocked")
                self.assertTrue(os.path.exists(out))

        # 2c. Pre-existing file at outputPath MUST NOT be deleted or overwritten when blocked!
        pre_src = os.path.join(self.tmp.name, "attach.pdf")
        pre_out = os.path.join(self.tmp.name, "preexisting_out.pdf")
        sentinel = b"%PDF-1.4 PREEXISTING-SENTINEL-DO-NOT-OVERWRITE"
        with open(pre_out, "wb") as fh:
            fh.write(sentinel)
        proc = run_script(
            "pdf_toolkit.py",
            ["redact"],
            stdin_data=json.dumps({"sourcePath": pre_src, "outputPath": pre_out, "redactPhone": True}),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertTrue(res.get("blocked"))
        self.assertEqual(Path(pre_out).read_bytes(), sentinel, "Pre-existing file must stay intact when blocked")

    def test_pdf_export_annotated_r3_3_rotated_pages(self):
        import fitz

        src = os.path.join(self.tmp.name, "angles.pdf")
        out = os.path.join(self.tmp.name, "angles_annotated.pdf")
        d = fitz.open()
        for rot in (0, 90, 180, 270):
            p = d.new_page()
            p.insert_text((60, 90), f"QA control page {rot}")
            p.set_rotation(rot)
        d.save(src)
        d.close()

        d = fitz.open(src)
        annots_req = []
        expected_vis = []
        for p in d:
            r_vis = p.search_for("QA control page")[0] * p.rotation_matrix
            expected_vis.append(r_vis)
            rect_pct = {
                "x": r_vis.x0 / p.rect.width * 100.0,
                "y": r_vis.y0 / p.rect.height * 100.0,
                "w": r_vis.width / p.rect.width * 100.0,
                "h": r_vis.height / p.rect.height * 100.0,
            }
            annots_req.append(
                {
                    "page": p.number + 1,
                    "kind": "text",
                    "color": "hl-yellow",
                    "rects": [rect_pct],
                    "note": f"HL-{p.rotation}",
                }
            )
            annots_req.append(
                {
                    "page": p.number + 1,
                    "kind": "area",
                    "color": "hl-blue",
                    "rects": [rect_pct],
                    "note": f"AREA-{p.rotation}",
                }
            )
        d.close()

        proc = run_script(
            "pdf_toolkit.py",
            ["export_annotated"],
            stdin_data=json.dumps({"sourcePath": src, "outputPath": out, "annotations": annots_req}),
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        res = json.loads(proc.stdout)
        self.assertTrue(res["ok"])
        self.assertEqual(res["writtenCount"], 8)

        chk = fitz.open(out)
        for p, exp_r in zip(chk, expected_vis):
            page_annots = list(p.annots() or [])
            self.assertEqual(len(page_annots), 2)
            for a in page_annots:
                act_vis = a.rect * p.rotation_matrix
                self.assertTrue(
                    exp_r.intersects(act_vis),
                    f"rot={p.rotation} type={a.type[1]} exp={exp_r} act={act_vis} must overlap target",
                )
                self.assertTrue(
                    p.rect.contains(act_vis),
                    f"rot={p.rotation} type={a.type[1]} act={act_vis} must lie inside page {p.rect}",
                )
        chk.close()

    def test_docx_export_client_interview_style_and_embedded_png(self):
        import base64
        import struct
        import zlib

        # Generate a valid minimal 4x4 RGBA PNG in pure stdlib
        def make_tiny_png():
            w, h = 4, 4
            raw = b"".join(b"\x00" + b"\x1e\x3a\x5f\xff" * w for _ in range(h))

            def chunk(ctype, data):
                return (
                    struct.pack(">I", len(data))
                    + ctype
                    + data
                    + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF)
                )

            ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
            return (
                b"\x89PNG\r\n\x1a\n"
                + chunk(b"IHDR", ihdr)
                + chunk(b"IDAT", zlib.compress(raw))
                + chunk(b"IEND", b"")
            )

        png_b64 = base64.b64encode(make_tiny_png()).decode("ascii")

        # 1. REQ-013: client_interview docStyle (Kaiti 12pt, 2.54cm margins, real PAGE footer, bold Q + regular 答：)
        ci_payload = os.path.join(self.tmp.name, "ci_payload.json")
        ci_out = os.path.join(self.tmp.name, "客户询问笔录.docx")
        with open(ci_payload, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "title": "客户询问笔录（股权转让纠纷）",
                    "docStyle": "client_interview",
                    "content": (
                        "一、基本情况与核心诉求\n"
                        "1、您本次提起诉讼最核心想要实现的目标是什么？\n"
                        "答：\n"
                        "二、关键事实与履约过程\n"
                        "2、协议签署后对方是否支付过任何款项？\n"
                        "答：\n"
                    ),
                },
                f,
                ensure_ascii=False,
            )
        p_ci = run_script("docx_export.py", [ci_payload, ci_out])
        self.assertEqual(p_ci.returncode, 0, p_ci.stderr)
        ci_res = json.loads(p_ci.stdout)
        self.assertEqual(ci_res["status"], "ok")
        self.assertEqual(ci_res["mode"], "client_interview")

        with zipfile.ZipFile(ci_out, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("word/footer1.xml", names)
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            footer_xml = zf.read("word/footer1.xml").decode("utf-8")
            ct_xml = zf.read("[Content_Types].xml").decode("utf-8")
        self.assertIn("楷体", doc_xml)
        self.assertIn('w:top="1440"', doc_xml)
        self.assertIn("PAGE", footer_xml)
        self.assertIn("footer+xml", ct_xml)
        self.assertIn("客户询问笔录（股权转让纠纷）", doc_xml)

        # 2. REQ-007 & REQ-010: embedded PNG image in default Word export
        img_payload = os.path.join(self.tmp.name, "img_payload.json")
        img_out = os.path.join(self.tmp.name, "法律关系图.docx")
        with open(img_payload, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "title": "案件法律关系图",
                    "content": "# 案件法律关系图\n\n## 一、核心主体说明\n\n示例甲公司与示例乙公司存在买卖合同关系。\n",
                    "embeddedImages": [
                        {
                            "pngBase64": png_b64,
                            "caption": "图1：案件法律关系拓扑图",
                        }
                    ],
                },
                f,
                ensure_ascii=False,
            )
        p_img = run_script("docx_export.py", [img_payload, img_out])
        self.assertEqual(p_img.returncode, 0, p_img.stderr)
        img_res = json.loads(p_img.stdout)
        self.assertEqual(img_res["status"], "ok")
        self.assertEqual(img_res["imageCount"], 1)

        with zipfile.ZipFile(img_out, "r") as zf:
            names = set(zf.namelist())
            self.assertIn("word/media/image1.png", names)
            doc_xml = zf.read("word/document.xml").decode("utf-8")
            ct_xml = zf.read("[Content_Types].xml").decode("utf-8")
            rels_xml = zf.read("word/_rels/document.xml.rels").decode("utf-8")
        self.assertIn("<w:drawing>", doc_xml)
        self.assertIn("图1：案件法律关系拓扑图", doc_xml)
        self.assertIn('ContentType="image/png"', ct_xml)
        self.assertIn("media/image1.png", rels_xml)

    def test_local_ocr_req005_worker_constants_and_downscale_cap(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "local_ocr_mod_req005", os.path.join(SCRIPTS_DIR, "local_ocr.py")
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        self.assertLessEqual(mod.MAX_LONG_EDGE_PX, 2600)
        self.assertEqual(mod.MAX_LONG_EDGE_PX, 2200)
        self.assertTrue(hasattr(mod, "run_worker_loop"))
        self.assertTrue(hasattr(mod, "run_ocr_with_engine"))

    def test_local_ocr_statuses_empty_ok_error_and_heic_in_jpg(self):
        import subprocess

        ocr_py = os.environ.get("FOLION_TEST_OCR_PYTHON", os.path.expanduser("~/.local/paddleocr-venv/bin/python"))
        runner_py = ocr_py if os.path.exists(ocr_py) else sys.executable
        check_code = r"""
import importlib.util, json, os, subprocess, sys
from PIL import Image

script_path, tmp_dir = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location("local_ocr_mod_status", script_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class FakeOcr:
    def __init__(self, lines_to_return, raise_err=None):
        self.lines_to_return = lines_to_return
        self.raise_err = raise_err
        self.seen_sizes = []

    def predict(self, img_path):
        with Image.open(img_path) as im:
            self.seen_sizes.append(im.size)
        if self.raise_err is not None:
            raise self.raise_err
        return [{"rec_texts": self.lines_to_return}]

# 1. Synthetic PNG with text -> status == "ok"
text_png = os.path.join(tmp_dir, "synth_text.png")
Image.new("RGB", (600, 300), (255, 255, 255)).save(text_png)
ok_res = mod.run_ocr_with_engine(FakeOcr(["合同编号 2026-001", "金额 50000 元"]), text_png)
assert ok_res["status"] == "ok", ok_res
assert ok_res["lineCount"] == 2, ok_res
assert "合同编号 2026-001" in ok_res["text"], ok_res

# 2. Synthetic blank PNG returning 0 lines -> status == "empty" (NOT "ok")
blank_png = os.path.join(tmp_dir, "synth_blank.png")
Image.new("RGB", (400, 400), (255, 255, 255)).save(blank_png)
empty_res = mod.run_ocr_with_engine(FakeOcr([]), blank_png)
assert empty_res["status"] == "empty", empty_res
assert empty_res["lineCount"] == 0, empty_res
assert empty_res["text"] == "", empty_res

# 3. Corrupt image -> status == "error"
corrupt_jpg = os.path.join(tmp_dir, "synth_corrupt.jpg")
with open(corrupt_jpg, "wb") as f:
    f.write(b"not-a-valid-image-bytes")
err_res = mod.run_ocr_with_engine(FakeOcr(["ignored"]), corrupt_jpg)
assert err_res["status"] == "error", err_res
assert bool(err_res.get("error")), err_res

# 4. Synthetic HEIC disguised with .jpg extension + EXIF Orientation=6
src_rot = os.path.join(tmp_dir, "src_rot.jpg")
im = Image.new("RGB", (2800, 1400), (255, 255, 255))
exif = im.getexif()
exif[274] = 6
im.save(src_rot, exif=exif)
heic_as_jpg = os.path.join(tmp_dir, "iphone_chat_heic.jpg")
sips_proc = subprocess.run(
    ["sips", "-s", "format", "heic", src_rot, "--out", heic_as_jpg],
    capture_output=True,
    text=True,
)
if sips_proc.returncode == 0:
    fake_heic = FakeOcr(["聊天记录测试"])
    heic_res = mod.run_ocr_with_engine(fake_heic, heic_as_jpg)
    assert heic_res["status"] == "ok", heic_res
    assert heic_res["lineCount"] == 1, heic_res
    w, h = fake_heic.seen_sizes[0]
    assert w < h, (w, h)
    assert max(w, h) <= mod.MAX_LONG_EDGE_PX, (w, h)
    assert not os.path.exists(f"{heic_as_jpg}.cf_ds.png")
print("OK")
"""
        proc = subprocess.run(
            [runner_py, "-c", check_code, os.path.join(SCRIPTS_DIR, "local_ocr.py"), self.tmp.name],
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")
        self.assertIn("OK", proc.stdout)

    def test_docx_export_python39_and_gui_path_compatibility(self):
        import base64

        # Minimal valid 1x1 PNG (IHDR + IDAT + IEND)
        tiny_png_b64 = base64.b64encode(
            bytes.fromhex(
                "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
                "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082"
            )
        ).decode("ascii")

        interpreters = [sys.executable]
        if os.path.exists("/usr/bin/python3") and os.path.realpath("/usr/bin/python3") != os.path.realpath(sys.executable):
            interpreters.append("/usr/bin/python3")

        for idx, py_bin in enumerate(interpreters):
            # 1. Default style with embedded PNG image under macOS GUI default PATH
            payload_default = os.path.join(self.tmp.name, f"payload_def_{idx}.json")
            out_default = os.path.join(self.tmp.name, f"out_def_{idx}.docx")
            with open(payload_default, "w", encoding="utf-8") as fh:
                json.dump(
                    {
                        "title": "虚构测试案_案件时间轴",
                        "content": "一、核心阶段综述\n2026-05-12 签署采购框架协议。",
                        "docStyle": "standard",
                        "referenceDocx": "",
                        "embeddedImages": [
                            {
                                "caption": "虚构测试案 · 案件事实时间轴",
                                "pngBase64": tiny_png_b64,
                                "widthPx": 1,
                                "heightPx": 1,
                            }
                        ],
                    },
                    fh,
                    ensure_ascii=False,
                )
            gui_env = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": os.environ.get("HOME", "")}
            p_def = subprocess.run(
                [py_bin, os.path.join(SCRIPTS_DIR, "docx_export.py"), payload_default, out_default],
                env=gui_env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(p_def.returncode, 0, f"{py_bin} default failed: {p_def.stderr}")
            res_def = json.loads(p_def.stdout)
            self.assertEqual(res_def["status"], "ok")
            self.assertEqual(res_def["imageCount"], 1)
            self.assertTrue(os.path.exists(out_default))
            with zipfile.ZipFile(out_default, "r") as zf:
                names = zf.namelist()
                self.assertIn("word/document.xml", names)
                self.assertIn("word/media/image1.png", names)

            # 2. Client interview style (uses footer_rid parameter that previously crashed Python 3.9!)
            payload_iv = os.path.join(self.tmp.name, f"payload_iv_{idx}.json")
            out_iv = os.path.join(self.tmp.name, f"out_iv_{idx}.docx")
            with open(payload_iv, "w", encoding="utf-8") as fh:
                json.dump(
                    {
                        "title": "关于：虚构测试案之询问笔录",
                        "content": "关于：虚构测试案之询问笔录\n一、基本事实核实\n1、合同何时签署？\n答：",
                        "docStyle": "client_interview",
                        "referenceDocx": "",
                        "embeddedImages": [],
                    },
                    fh,
                    ensure_ascii=False,
                )
            p_iv = subprocess.run(
                [py_bin, os.path.join(SCRIPTS_DIR, "docx_export.py"), payload_iv, out_iv],
                env=gui_env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(p_iv.returncode, 0, f"{py_bin} interview failed: {p_iv.stderr}")
            res_iv = json.loads(p_iv.stdout)
            self.assertEqual(res_iv["mode"], "client_interview")
            with zipfile.ZipFile(out_iv, "r") as zf:
                self.assertIn("word/footer1.xml", zf.namelist())
                self.assertIn("合同何时签署？", zf.read("word/document.xml").decode("utf-8"))

            # 3. Timeline style: embeds paginated PNG diagrams + native editable Word timeline table
            payload_tl = os.path.join(self.tmp.name, f"payload_tl_{idx}.json")
            out_tl = os.path.join(self.tmp.name, f"out_tl_{idx}.docx")
            with open(payload_tl, "w", encoding="utf-8") as fh:
                json.dump(
                    {
                        "title": "虚构测试案_案件时间轴",
                        "content": "2026-03-01 签约",
                        "docStyle": "timeline",
                        "referenceDocx": "",
                        "embeddedImages": [
                            {
                                "caption": "虚构测试案 · 案件事实时间轴（第 1/2 页）",
                                "pngBase64": tiny_png_b64,
                                "widthPx": 940,
                                "heightPx": 700,
                            },
                            {
                                "caption": "虚构测试案 · 案件事实时间轴（第 2/2 页）",
                                "pngBase64": tiny_png_b64,
                                "widthPx": 940,
                                "heightPx": 680,
                            },
                        ],
                        "timelineEvents": [
                            {
                                "date": "2026-03-01",
                                "title": "签署采购框架协议",
                                "detail": "约定总价款 120 万元",
                                "relPath": "3.我方证据/0.原始材料/采购协议.pdf",
                                "page": 2,
                            },
                            {
                                "date": "2026-05-10",
                                "title": "对方逾期付款，发函催告",
                                "detail": "催告 7 日内付清尾款",
                                "relPath": "3.我方证据/0.原始材料/催告函.pdf",
                                "page": 1,
                            },
                        ],
                    },
                    fh,
                    ensure_ascii=False,
                )
            p_tl = subprocess.run(
                [py_bin, os.path.join(SCRIPTS_DIR, "docx_export.py"), payload_tl, out_tl],
                env=gui_env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(p_tl.returncode, 0, f"{py_bin} timeline failed: {p_tl.stderr}")
            res_tl = json.loads(p_tl.stdout)
            self.assertEqual(res_tl["mode"], "timeline")
            self.assertEqual(res_tl["imageCount"], 2)
            self.assertEqual(res_tl["eventCount"], 2)
            with zipfile.ZipFile(out_tl, "r") as zf:
                names = zf.namelist()
                self.assertIn("word/media/image1.png", names)
                self.assertIn("word/media/image2.png", names)
                self.assertIn("word/footer1.xml", names)
                xml_text = zf.read("word/document.xml").decode("utf-8")
                ET.fromstring(xml_text)  # Must be 100% well-formed XML
                self.assertIn("<w:tbl>", xml_text)
                self.assertIn("<w:tblHeader/>", xml_text)
                self.assertIn("<w:pageBreakBefore/>", xml_text)
                self.assertIn("签署采购框架协议", xml_text)
                self.assertIn("【争议/主张】", xml_text)


if __name__ == "__main__":
    unittest.main()
