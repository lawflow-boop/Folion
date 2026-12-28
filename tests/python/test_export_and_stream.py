import base64
import errno
import io
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

from scripts import cloud_asr_bridge as bridge, docx_export, docx_redline, vault_archive


class ExportAndStreamTests(unittest.TestCase):
    def test_real_template_render_with_and_without_relationships(self):
        png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
        images = [dict(idx=1, filename="graph.png", w_px=50, h_px=50, caption="附图", bytes=png)]
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            ref = root / "template.docx"
            bare = root / "bare.docx"
            rels = "word/_rels/document.xml.rels"
            docx_export.build_default_docx("示例", "示例正文", ref, [])
            with ZipFile(ref) as src, ZipFile(bare, "w") as dst:
                for name in src.namelist():
                    if name != rels:
                        dst.writestr(name, src.read(name))
            outputs = []
            for template in (ref, bare):
                out = root / ("export-" + template.name)
                docx_export.build_from_reference("附图", "RenderCheck5830", template, out, images)
                outputs.append(out)
                with ZipFile(out) as package:
                    self.assertIsNone(package.testzip())
                    self.assertIn(b"<Types xmlns=", package.read("[Content_Types].xml"))
                    self.assertIn(b"<Relationships xmlns=", package.read(rels))
                    self.assertEqual(package.read("word/media/folion_graph.png"), png)
            if not shutil.which("soffice"):
                self.skipTest("LibreOffice unavailable for native rendering")
            result = subprocess.run(["soffice", "--headless", "-env:UserInstallation=" + (root / "profile").as_uri(),
                                     "--convert-to", "pdf", "--outdir", root, *outputs],
                                    capture_output=True, timeout=50, check=True)
            for out in outputs:
                pdf = out.with_suffix(".pdf")
                self.assertTrue(pdf.exists(), result.stderr)
                self.assertTrue(pdf.read_bytes().startswith(b"%PDF-"))
                if shutil.which("pdftotext"):
                    self.assertIn(b"RenderCheck5830", subprocess.check_output(["pdftotext", pdf, "-"]))
                if shutil.which("pdfimages"):
                    self.assertIn(b" image ", subprocess.check_output(["pdfimages", "-list", pdf]))

    def test_inline_diagrams_render_at_full_height_with_fixed_body_spacing(self):
        # A 2:1 red test rectangle at the default width should cover about
        # 215 rows at 72 dpi. A PDF image object can exist but be clipped.
        import struct
        import zlib
        def chunk(tag, data):
            return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
        png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 100, 50, 8, 2, 0, 0, 0))
               + chunk(b"IDAT", zlib.compress((b"\x00" + b"\xff\x00\x00" * 100) * 50))
               + chunk(b"IEND", b""))
        images = [dict(idx=1, filename="test.png", w_px=100, h_px=50, caption="Test", bytes=png)]
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            ref = root / "template.docx"
            docx_export.build_default_docx("Test", "Body", ref, [])
            outputs = [root / name for name in ("graph.docx", "timeline.docx", "reference.docx")]
            docx_export.build_default_docx("Test", "Body", outputs[0], images)
            docx_export.build_timeline_docx("Test", "Body", outputs[1], images)
            docx_export.build_from_reference("Test", "Body", ref, outputs[2], images)
            if not (shutil.which("soffice") and shutil.which("pdftoppm")):
                self.skipTest("LibreOffice and pdftoppm required for visible image check")
            subprocess.run(["soffice", "--headless", "-env:UserInstallation=" + (root / "profile").as_uri(),
                            "--convert-to", "pdf", "--outdir", root, *outputs],
                           capture_output=True, timeout=50, check=True)
            for doc in outputs:
                with self.subTest(doc=doc.name):
                    ppm = subprocess.check_output(["pdftoppm", "-singlefile", "-r", "72", doc.with_suffix(".pdf")])
                    magic, dimensions, maximum, pixels = ppm.split(b"\n", 3)
                    self.assertEqual((magic, maximum), (b"P6", b"255"))
                    width, height = map(int, dimensions.split())
                    middle = 3 * (width // 2)
                    red_rows = sum(pixels[i] > 200 and pixels[i+1] < 60 and pixels[i+2] < 60
                                   for i in range(middle, width * height * 3, width * 3))
                    self.assertGreater(red_rows, 180, "Inline drawing is clipped by paragraph spacing")

    def test_permission_fallback_is_exclusive_and_preserves_original_exception(self):
        for module in (docx_redline, vault_archive):
            with tempfile.TemporaryDirectory() as temp, patch("os.link", side_effect=PermissionError(errno.EACCES, "no link")):
                src, dst = Path(temp) / "source", Path(temp) / "published"
                src.write_bytes(b"example")
                module._publish_new(src, dst)
                self.assertEqual(dst.read_bytes(), b"example")
                with self.assertRaises(FileExistsError):
                    module._publish_new(src, dst)
                with patch("shutil.copyfileobj", side_effect=OSError("original failure")), patch("os.stat", side_effect=FileNotFoundError):
                    with self.assertRaisesRegex(OSError, "original failure"):
                        module._publish_new(src, Path(temp) / "partial")

    def test_stream_idle_read_does_not_block_send_or_lose_partial_frame(self):
        client = bridge.SimpleWssClient("wss://example.invalid")
        client.sock, peer = socket.socketpair()
        with peer, client.sock:
            client.streaming = True
            client.sock.settimeout(2)
            peer.settimeout(1)
            peer.sendall(b"\x81\x02a")
            result = []
            thread = threading.Thread(target=lambda: result.append(client.recv_message()), daemon=True)
            thread.start()
            client.send_binary(b"pcm")
            self.assertEqual(peer.recv(1), b"\x82")
            peer.sendall(b"b")
            thread.join(2)
            self.assertEqual(result, ["ab"])
            self.assertEqual(client.sock.gettimeout(), 2)

    def test_tingwu_close_at_eof_keeps_last_sentence(self):
        ws = Mock()
        stopped = threading.Event()

        def finish(_):
            stopped.set()
            raise BrokenPipeError()

        ws.send_text.side_effect = lambda msg: finish(msg) if "StopTranscription" in msg else None
        ws.recv_message.side_effect = lambda: (
            '{"header":{"name":"TranscriptionStarted"}}' if ws.recv_message.call_count == 1 else
            stopped.wait(2) and '{"header":{"name":"SentenceEnd"},"payload":{"result":"末句"}}'
            if ws.recv_message.call_count == 2 else None)
        with patch.object(bridge, "emit") as emit, patch.object(bridge.sys, "stdin") as stdin:
            stdin.buffer = io.BytesIO()
            bridge._push_tingwu(ws)
            self.assertEqual([call.args[0]["type"] for call in emit.call_args_list], ["ready", "utterance"])
            self.assertEqual(emit.call_args.args[0]["text"], "末句")

    def test_stop_socket_errors_still_drain_the_reader(self):
        for error in [OSError(errno.ENOTCONN, "closed"), socket.timeout("timeout")]:
            with self.subTest(error=error):
                reader = Mock()
                bridge._finish_stream(Mock(side_effect=error), reader)
                reader.join.assert_called_once_with(timeout=3)
        with self.assertRaisesRegex(ValueError, "invalid frame"):
            bridge._finish_stream(Mock(side_effect=ValueError("invalid frame")), Mock())
