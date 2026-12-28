import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
import xml.etree.ElementTree as ET
from zipfile import ZipFile

import fitz
from scripts import cloud_asr_bridge as bridge
from scripts import docx_export, docx_redline, pdf_toolkit, vault_archive


class AuditRegressions(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_restore_rolls_back_files_on_publish_error(self):
        source = self.root / "source"
        target = self.root / "target"
        source.mkdir()
        target.mkdir()
        archive = self.root / "backup"
        names = ["config.json", "hidden_cases.json"]
        for name in names:
            (source / name).write_text("new")
            (target / name).write_text("original")
        vault_archive.pack(source, archive, b'{"folion_post_hearing_v1_demo":"[]"}')
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        replace = os.replace

        def publish(src, dst):
            if dst == target / names[1]:
                raise OSError("test publication failure")
            return replace(src, dst)

        with patch.object(vault_archive.os, "replace", side_effect=publish):
            with self.assertRaisesRegex(OSError, "publication failure"):
                vault_archive.restore(target, archive)
        for name in names:
            self.assertEqual((target / name).read_text(), "original")

    def test_restore_rejects_intermediate_symlink(self):
        source, target = self.root / "source", self.root / "target"
        (source / "state" / "folder").mkdir(parents=True)
        (source / "state" / "folder" / "test").write_text("new")
        (target / "state").mkdir(parents=True)
        (target / "state" / "folder").symlink_to(self.root, target_is_directory=True)
        archive = self.root / "backup"
        vault_archive.pack(source, archive, b"{}")
        with self.assertRaises(ValueError):
            vault_archive.restore(target, archive)
        self.assertFalse((self.root / "test").exists())

    def test_corrupt_backup_never_publishes_output(self):
        src, archive, dst = (self.root / n for n in ("payload", "sealed", "result"))
        src.write_bytes(b"demo")
        with patch.object(vault_archive.sys, "stdin") as stdin:
            stdin.buffer.read.return_value = b"demo-test-input"
            vault_archive.crypt("seal", src, archive)
            damaged = bytearray(archive.read_bytes())
            damaged[-1] ^= 1
            archive.write_bytes(damaged)
            with self.assertRaises(ValueError):
                vault_archive.crypt("open", archive, dst)
        self.assertFalse(dst.exists())

    def test_redline_preserves_note_and_ignorable_prefix(self):
        doc = self.root / "demo.docx"
        ns = docx_redline.W_NS
        xml = f'''<w:document xmlns:w="{ns}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
            xmlns:w16cid="urn:demo:cid" mc:Ignorable="w16cid"><w:body><w:p>
            <w:r><w:t>原文</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r>
            </w:p></w:body></w:document>'''
        with ZipFile(doc, "w") as z:
            z.writestr("word/document.xml", xml)
        result = docx_redline.apply_docx_redlines(str(doc), [{"index": 0, "newText": "新\x01文"}])
        self.assertEqual(result["status"], "ok", result)
        with ZipFile(doc) as z:
            data = z.read("word/document.xml")
        self.assertIn(b'xmlns:w16cid="urn:demo:cid"', data)
        root = ET.fromstring(data)
        self.assertEqual(len(root.findall(f".//{{{ns}}}footnoteReference")), 1)
        self.assertEqual(docx_redline._para_effective_text(root.find(f".//{{{ns}}}p")), "新文")
        self.assertEqual(docx_export.clean_md("____年__月__日"), "____年__月__日")

    def test_hidden_pdf_objects_are_absent_after_save(self):
        src, out = self.root / "source.pdf", self.root / "result.pdf"
        with fitz.open() as d:
            p = d.new_page()
            p.insert_text((60, 60), "control")
            hidden = d.get_new_xref()
            d.update_object(hidden, "<< /Alt (demo-hidden) /V (demo-hidden) >>")
            ref = f"{hidden} 0 R"
            d.xref_set_key(d.pdf_catalog(), "StructTreeRoot", ref)
            d.xref_set_key(d.pdf_catalog(), "AcroForm", f"<< /Fields [{ref}] /XFA (demo-hidden) >>")
            d.xref_set_key(p.xref, "Thumb", ref)
            d.xref_set_key(-1, "Info", ref)
            d.save(src)
        result = pdf_toolkit.cmd_redact({"sourcePath": str(src), "outputPath": str(out),
                                        "customTerms": ["demo-hidden"]})
        self.assertTrue(result.get("ok"), result)
        with fitz.open(out) as doc:
            self.assertIn("control", doc[0].get_text())
            for i in range(1, doc.xref_length()):
                self.assertNotIn("demo-hidden", doc.xref_object(i))

    def test_grouped_numbers(self):
        spans = pdf_toolkit._find_sensitive_spans_in_string
        self.assertTrue(spans("110101 19900101\n123X", True, False, False, []))
        self.assertTrue(spans("6222 0000\n0000 0000", False, True, False, []))

    def test_fragmented_message_with_ping(self):
        ws = bridge.SimpleWssClient("wss://example.invalid")
        ws._recv_exact = io.BytesIO(b"\x01\x01a\x89\x01p\x80\x01b").read
        ws.send_frame = Mock()
        self.assertEqual(ws.recv_message(), "ab")
        ws.send_frame.assert_called_once_with(10, b"p")

    def test_tingwu_start_pcm_stop_order(self):
        ws, end = Mock(), threading.Event()
        events = []

        def control(raw):
            events.append(json.loads(raw)["header"]["name"])
            if events[-1] == "StopTranscription":
                end.set()

        ws.send_text.side_effect = control
        ws.send_binary.side_effect = events.append
        started = json.dumps({"header": {"name": "TranscriptionStarted", "status": 20000000}})
        ws.recv_message.side_effect = lambda: started if ws.recv_message.call_count == 1 else end.wait(1) and None
        with patch.object(bridge, "emit"), patch.object(bridge.sys, "stdin") as stdin:
            stdin.buffer = io.BytesIO(b"pcm")
            bridge._push_tingwu(ws)
        self.assertEqual(events, ["StartTranscription", b"pcm", "StopTranscription"])
        start, stop = [json.loads(c.args[0])["header"] for c in ws.send_text.call_args_list]
        self.assertEqual(len(start["task_id"]), 32)
        self.assertEqual(start["task_id"], stop["task_id"])
        self.assertNotEqual(start["message_id"], stop["message_id"])

    def test_three_frame_tiff_keeps_page_numbers(self):
        python = Path(os.environ.get("FOLION_TEST_OCR_PYTHON", Path.home() / ".local/paddleocr-venv/bin/python"))
        code = """
from pathlib import Path
import json, sys
from unittest.mock import Mock
from PIL import Image
from scripts.local_ocr import run_ocr_with_engine
sample = Path(sys.argv[1]) / "pages.tiff"
frames = [Image.new("RGB", (80, 60), color) for color in ("red", "black", "blue")]
frames[0].save(sample, save_all=True, append_images=frames[1:])
engine = Mock()
engine.predict.side_effect = [[{"rec_texts": [s]}] for s in ("one", "two", "three")]
print(json.dumps(run_ocr_with_engine(engine, str(sample))))
"""
        output = subprocess.check_output([python if python.exists() else sys.executable, "-c", code, self.root])
        self.assertEqual(json.loads(output)["pages"], {"1": "one", "2": "two", "3": "three"})

    def test_failed_connection_stops_created_tingwu_task(self):
        credentials = {k: "demo" for k in ("CF_TINGWU_AK_ID", "CF_TINGWU_AK_SECRET", "CF_TINGWU_APP_KEY")}
        task = {"TaskId": "sample", "MeetingJoinUrl": "wss://example.invalid"}
        with patch.object(bridge.os, "environ", credentials), patch.object(bridge, "emit"), \
                patch.object(bridge, "tingwu_request") as request, patch.object(bridge, "SimpleWssClient") as client:
            request.side_effect = [(200, {"Data": task}), (200, {"Code": "0"})]
            client.return_value.connect.side_effect = ConnectionError("test failure")
            with self.assertRaises(SystemExit):
                bridge.stream_tingwu()
            self.assertEqual(request.call_count, 2)
            self.assertEqual(request.call_args.args[2]["operation"], "stop")
            self.assertEqual(request.call_args.args[3]["Input"]["TaskId"], "sample")
