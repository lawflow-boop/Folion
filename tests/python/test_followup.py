import errno
import io
import tarfile
import socket
import threading
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from scripts import cloud_asr_bridge as bridge
import xml.etree.ElementTree as ET
from zipfile import ZipFile

from scripts import docx_export, docx_redline as red, vault_archive as vault


class FollowupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.doc = self.root / "示例定稿.docx"
        with ZipFile(self.doc, "w") as z:
            z.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
            z.writestr("word/document.xml", f'''<w:document xmlns:w="{red.W_NS}"><w:body><w:p>
                <w:bookmarkStart w:name="_GoBack" w:id="1"/><w:r><w:t>甲乙</w:t></w:r>
                <w:proofErr w:type="spellStart"/><w:r><w:rPr><w:b/></w:rPr>
                <w:lastRenderedPageBreak/><w:t>丙丁戊</w:t></w:r>
                <w:proofErr w:type="spellEnd"/><w:bookmarkEnd w:id="1"/>
                </w:p></w:body></w:document>''')

    def test_word_multi_edit_across_runs_preserves_markers_and_both_views(self):
        result = red.apply_docx_redlines(str(self.doc), [{"index": 0, "newText": "甲新丁改"}])
        self.assertEqual(result["status"], "ok", result)
        self.assertEqual(result["savedPath"], str(self.doc))
        with ZipFile(result["savedPath"]) as z:
            self.assertIsNone(z.testzip())
            p = ET.fromstring(z.read("word/document.xml")).find(f".//{red.W}p")
        self.assertEqual(red._para_effective_text(p), "甲新丁改")
        rejected = "".join(t.text or "" for c in p if c.tag != red.W+"ins"
                           for t in c.iter() if t.tag in (red.W+"t", red.W+"delText"))
        self.assertEqual(rejected, "甲乙丙丁戊")
        for tag, n in (("bookmarkStart", 1), ("bookmarkEnd", 1), ("proofErr", 2), ("lastRenderedPageBreak", 1)):
            self.assertEqual(len(list(p.iter(red.W+tag))), n)
        self.assertIsNotNone(p.find(f".//{red.W}del/{red.W}r/{red.W}rPr/{red.W}b"))

    def test_template_without_relationship_part(self):
        for images in ([], [dict(idx=1, filename="a.png", w_px=30, h_px=20, caption="附图", bytes=b"demo")]):
            out = self.root / "out.docx"
            docx_export.build_from_reference("标题", "正文", self.doc, out, images)
            with ZipFile(out) as z:
                self.assertIsNone(z.testzip())
                if images:
                    rels = ET.fromstring(z.read("word/_rels/document.xml.rels"))
                    self.assertEqual([r.get("Target") for r in rels], ["media/folion_a.png"])

    def test_legacy_appledouble_and_no_links(self):
        archive = self.root / "legacy.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            for name in ("._config.json", "config.json", "state/._test", vault.SNAPSHOT):
                member = tarfile.TarInfo(name)
                member.size = 2
                tar.addfile(member, io.BytesIO(b"{}"))
        (self.root / "config.json").write_text("old")
        with patch("os.link", side_effect=OSError(errno.ENOTSUP, "unsupported")):
            self.assertEqual(vault.restore(self.root, archive), b"{}")
        self.assertFalse((self.root / "._config.json").exists())
        self.assertFalse((self.root / "state/._test").exists())
        self.assertEqual((self.root / "config.json").read_text(), "{}")

    def test_idle_read_survives_timeouts_mid_frame_and_handshake_is_bounded(self):
        client = bridge.SimpleWssClient("wss://example.invalid")
        client.sock = Mock()
        client.sock.recv.side_effect = [socket.timeout(), b"\x81", socket.timeout(), b"\x02", b"a",
                                        socket.timeout(), b"b"]
        with self.assertRaises(socket.timeout):
            client.recv_message()
        client.streaming = True
        self.assertEqual(client.recv_message(), "ab")

    def test_tingwu_failed_start_and_broken_send(self):
        ws = Mock()
        ws.recv_message.return_value = '{"header":{"name":"TaskFailed"}}'
        with self.assertRaises(ConnectionError):
            bridge._push_tingwu(ws)
        ws.send_binary.assert_not_called()
        ws = Mock()
        end = threading.Event()
        ws.recv_message.side_effect = lambda: ('{"header":{"name":"TranscriptionStarted"}}'
                                              if ws.recv_message.call_count == 1 else end.wait(1) and None)
        ws.send_binary.side_effect = BrokenPipeError("demo")
        with patch.object(bridge, "emit") as emit, patch.object(bridge.sys, "stdin") as stdin:
            stdin.buffer = io.BytesIO(b"pcm")
            bridge._push_tingwu(ws)
            end.set()
            self.assertIn("demo", emit.call_args.args[0]["message"])
        self.assertEqual(ws.send_text.call_count, 1)

    def test_seal_on_linkless_volume_uses_distinct_name_and_round_trips(self):
        src, archive, restored = (self.root / name for name in ("payload", "backup.cfvault", "restored"))
        src.write_bytes(b"fictional data")
        archive.write_bytes(b"existing backup")
        with patch("os.link", side_effect=OSError(errno.ENOTSUP, "unsupported")), \
                patch.object(vault.sys, "stdin") as stdin:
            stdin.buffer.read.return_value = b"example passphrase"
            published = vault.crypt("seal", src, archive)
            self.assertEqual(archive.read_bytes(), b"existing backup")
            self.assertEqual(published.name, "backup-1.cfvault")
            vault.crypt("open", published, restored)
            self.assertEqual(restored.read_bytes(), src.read_bytes())
