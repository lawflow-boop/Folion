import io
from pathlib import Path
import tarfile
import tempfile
import unittest

from scripts.vault_archive import pack, restore


class VaultArchiveTests(unittest.TestCase):
    def test_round_trip_settings_skills_and_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source, output = root / "source", root / "output"
            source.mkdir()
            output.mkdir()
            archive = root / "payload.tar.gz"
            snapshot = b'{"clearfolio_hearing_chat_fake_proc-1":"[]"}'
            data = ["case_identity_conflicts.json", "hidden_cases.json", "mcp.json",
                    "mcp_servers.json", "skills_disabled.json", "skills/example/SKILL.md",
                    "pi-sandbox/demo/history.json"]
            for name in data + ["pi-sandbox/_isolated_runs/temporary"]:
                path = source / name
                path.parent.mkdir(exist_ok=True, parents=True)
                path.write_text(name)
            pack(source, archive, snapshot)
            self.assertEqual(restore(output, archive), snapshot)
            for name in data:
                self.assertEqual((output / name).read_text(), name)
            self.assertFalse((output / "pi-sandbox/_isolated_runs").exists())

    def test_invalid_entry_leaves_previous_data_untouched(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "output"
            output.mkdir()
            config = output / "config.json"
            config.write_text("original")
            archive = root / "payload.tar.gz"
            (output / "skills").symlink_to(root, target_is_directory=True)
            for name, kind in [("skills/demo", tarfile.REGTYPE),
                               ("state/../extra", tarfile.REGTYPE),
                               ("state/link", tarfile.SYMTYPE),
                               ("state/copy", tarfile.LNKTYPE),
                               ("scripts/extra", tarfile.REGTYPE)]:
                with self.subTest(name=name):
                    with tarfile.open(archive, "w:gz") as tar:
                        for valid in ("config.json", "frontend_state_snapshot.json"):
                            entry = tarfile.TarInfo(valid)
                            entry.size = 2
                            tar.addfile(entry, io.BytesIO(b"{}"))
                        entry = tarfile.TarInfo(name)
                        entry.type = kind
                        tar.addfile(entry)
                    with self.assertRaises(ValueError):
                        restore(output, archive)
                    self.assertEqual(config.read_text(), "original")
