"""Small synthetic download and repair tests. No network or model is used."""
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import prepare_hearing_model as model


class HearingModelTest(unittest.TestCase):
    data = b"synthetic input data for the hearing model installer"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.dest = root / "Library/Application Support/Folion Beta/models/assistant"
        self.dest.mkdir(parents=True)
        self.final = self.dest / model.NAME
        self.partial = self.dest / (model.NAME + ".partial")
        self.blocks = self.dest / (model.NAME + ".blocks")
        for mock in [
            patch.object(Path, "home", return_value=root),
            patch.multiple(model, BLOCK=8, SIZE=len(self.data), SHA=hashlib.sha256(self.data).hexdigest()),
            patch.object(model, "read_part", side_effect=lambda a, b: self.data[a:b + 1]),
        ]:
            self.fetch = mock.start()
            self.addCleanup(mock.stop)

    def test_truncated_file_does_not_trust_completion_marks(self):
        self.partial.write_bytes(self.data[:8])
        self.blocks.write_text("0\n1\n2\ninvalid\n3\n")
        model.install()
        self.assertEqual(self.final.read_bytes(), self.data)
        self.assertNotIn(0, {args[0][0] for args in self.fetch.call_args_list})
        self.assertIn(8, {args[0][0] for args in self.fetch.call_args_list})

    def test_corrupt_full_download_can_be_retried(self):
        self.partial.write_bytes(b"x" * len(self.data))
        self.blocks.write_text("".join(f"{i}\n" for i in range(7)))
        with self.assertRaisesRegex(RuntimeError, "SHA-256"):
            model.install()
        self.assertFalse(self.final.exists())
        self.assertFalse(self.blocks.read_text())
        model.install()
        self.assertEqual(self.final.read_bytes(), self.data)

    def test_bad_existing_file_is_retained_after_verified_repair(self):
        self.final.write_bytes(b"y" * len(self.data))
        model.install()
        self.assertEqual(self.final.read_bytes(), self.data)
        self.assertEqual([p.read_bytes() for p in self.dest.glob("*.damaged-*")], [b"y"*len(self.data)])
        self.fetch.reset_mock()
        model.install()
        self.fetch.assert_not_called()

    def test_symlink_rejected_before_any_request(self):
        neighbor = self.dest.parent / "sibling"
        neighbor.write_text("original")
        self.partial.symlink_to(neighbor)
        with self.assertRaisesRegex(RuntimeError, "符号链接"):
            model.install()
        self.assertEqual(neighbor.read_text(), "original")
        self.fetch.assert_not_called()
