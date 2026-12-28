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


class HearingRegressionTests(unittest.TestCase):
    def test_tingwu_missing_speaker_is_not_speaker_one(self):
        event = bridge.tingwu_sentence({"result":"模拟问题", "time": 2050}, 125)
        self.assertIsNone(event["speakerId"])
        self.assertEqual((event["startMs"], event["endMs"]), (125, 2050))
        for value in (0, "0", 1, "2"):
            event = bridge.tingwu_sentence({"result":"发言", "speaker_id":value})
            self.assertEqual(event["speakerId"], "tw-spk-" + str(value))

    def test_tingwu_word_alignment_uses_absolute_timestamps(self):
        event = bridge.tingwu_sentence({"result":"问答", "time":2800,
            "words":[{"text":"问", "startTime":400},{"text":"答", "startTime":1600}]})
        self.assertEqual(event["words"], [["问",400],["答",1600]])
        self.assertEqual((event["startMs"],event["endMs"]), (400,2800))

    def test_xfyun_role_changes_and_continuation(self):
        def send(roles, previous=None):
            words = [{"wb":i*50,"cw":[{"w":letter, "rl":role}]} for i,(letter,role) in enumerate(roles)]
            return bridge.parse_xfyun_result(bridge.json.dumps({"cn":{"st":{
                "bg":"200","ed":"2000","type":"0","rt":[{"ws":words}]}}}),previous)
        events, last = send([("问",1),("？",0),("答",2)])
        self.assertEqual([(x["text"],x["speakerId"]) for x in events],[("问？","xf-rl-1"),("答","xf-rl-2")])
        self.assertEqual(events[0]["endMs"],1200)
        self.assertEqual(events[1]["startMs"],1200)
        self.assertEqual(send([("继续",0)],last)[0][0]["speakerId"],"xf-rl-2")
        self.assertIsNone(send([("待核",0)])[0][0]["speakerId"])


    def test_old_backups_do_not_replace_local_voice_or_restore_raw_audio(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "vault").mkdir()
            marker = root / "vault/my_voiceprint.json"
            marker.write_bytes(b'{"keychain":"fixture"}')
            backup = root / "old.tar.gz"
            with tarfile.open(backup, "w:gz") as tar:
                for name, data in [(vault.SNAPSHOT, b"{}"), ("vault/my_voiceprint.json", b"obsolete"),
                                   ("vault/_asr_tmp/old.wav", b"audio"), ("vault/keep", b"valid")]:
                    member = tarfile.TarInfo(name)
                    member.size = len(data)
                    tar.addfile(member, io.BytesIO(data))
            vault.restore(root, backup)
            self.assertEqual(marker.read_bytes(), b'{"keychain":"fixture"}')
            self.assertFalse((root / "vault/_asr_tmp").exists())
            self.assertEqual((root / "vault/keep").read_bytes(), b"valid")

    def test_unconfirmed_xfyun_handshake_never_reports_success(self):
        env = {"CF_XFYUN_APP_ID": "test", "CF_XFYUN_API_KEY": "test"}
        with patch.dict(bridge.os.environ, env), patch.object(bridge, "SimpleWssClient") as client:
            for payload, ok in [('{"action":"started","code":0}', True), ('{"action":"error","code":0}', False),
                                ('{"action":"started","code":1}', False), ('{"code":"0"}', False)]:
                client.return_value.recv_message.return_value = payload
                self.assertEqual(bridge.test_xfyun()["ok"], ok, payload)

    def test_tingwu_does_not_stream_after_error_with_task_data(self):
        env = {"CF_TINGWU_AK_ID": "fixture", "CF_TINGWU_AK_SECRET": "fixture", "CF_TINGWU_APP_KEY": "fixture"}
        created = {"Code":"InvalidProject","Data":{"TaskId":"fixture","MeetingJoinUrl":"wss://test.invalid"}}
        with patch.dict(bridge.os.environ, env), patch.object(bridge, "emit"), patch.object(
                bridge, "tingwu_request", side_effect=[(200, created), (200, {"Code": "0"})]) as api, patch.object(
                bridge, "SimpleWssClient") as client:
            client.return_value.connect.side_effect = ConnectionError("unexpected connection")
            with self.assertRaises(SystemExit):
                bridge.stream_tingwu()
            client.assert_not_called()
            self.assertEqual(api.call_args.args[2]["operation"], "stop")

    def test_tingwu_cleanup_failure_remains_visible_after_stream_ends(self):
        env = {"CF_TINGWU_AK_ID": "fixture", "CF_TINGWU_AK_SECRET": "fixture", "CF_TINGWU_APP_KEY": "fixture"}
        created = {"Code":"0","Data":{"TaskId":"fixture","MeetingJoinUrl":"wss://test.invalid"}}
        with patch.dict(bridge.os.environ, env), patch.object(bridge, "emit") as notify, patch.object(
                bridge, "tingwu_request", side_effect=[(200, created), TimeoutError()]), patch.object(
                bridge, "SimpleWssClient"), patch.object(bridge, "_push_tingwu"):
            bridge.stream_tingwu()
            self.assertEqual(notify.call_args.args[0]["type"], "warning")

    def run_probe(self, responses):
        env = {"CF_TINGWU_AK_ID": "fixture", "CF_TINGWU_AK_SECRET": "fixture",
               "CF_TINGWU_APP_KEY": "fictional-project"}
        with patch.dict(bridge.os.environ, env), patch.object(bridge, "tingwu_request", side_effect=responses) as api:
            result = bridge.test_tingwu()
        self.assertEqual(api.call_args_list[0].args[3]["AppKey"], env["CF_TINGWU_APP_KEY"])
        return result, api

    def test_missing_key_or_project_never_passes_probe(self):
        for response in [(403, {"Code": "InvalidAccessKeyId.NotFound"}), (404, {}), (200, {"Data": {}})]:
            result, api = self.run_probe([response])
            self.assertFalse(result["ok"])
            self.assertEqual(api.call_count, 1)

    def test_probe_must_confirm_cleanup(self):
        created = (200, {"Code": "0", "Data": {"TaskId": "test", "MeetingJoinUrl": "wss://test.invalid"}})
        for stop, ok in [((200, {"Code": "0"}), True), ((403, {}), False), (TimeoutError(), False)]:
            result, api = self.run_probe([created, stop])
            self.assertEqual(result["ok"], ok)
            self.assertEqual(api.call_args.args[2]["operation"], "stop")
            self.assertEqual(api.call_args.args[3], {"Input": {"TaskId": "test"}})

    def test_voice_and_temporary_audio_excluded_from_backup(self):
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            folder = root / "vault"
            (folder / "_asr_tmp").mkdir(parents=True)
            (folder / "_asr_tmp" / "live.wav").write_bytes(b"test")
            (folder / "my_voiceprint.json").write_text("{}")
            (folder / "keep.txt").write_text("fixture")
            archive = root / "example.tar.gz"
            vault.pack(root, archive, b"{}")
            with tarfile.open(archive) as f:
                self.assertEqual([n for n in f.getnames() if n.startswith("vault/")], ["vault/keep.txt"])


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
