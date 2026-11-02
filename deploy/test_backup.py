"""Offline regression tests; no production connection or credentials used."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import backup

class BackupTests(unittest.TestCase):
    def fixture(self, root):
        (root / "data.txt").write_text("known-good")
        manifest = {"format": 1, "files": {"data.txt": backup.digest(root / "data.txt")}}
        (root / "manifest.json").write_text(json.dumps(manifest))
        return manifest

    def test_integrity_passes_and_detects_corruption(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.fixture(root)
            self.assertEqual(backup.verify_directory(root)["format"], 1)
            (root / "data.txt").write_text("corrupt")
            with self.assertRaisesRegex(ValueError, "checksum"):
                backup.verify_directory(root)

    def test_rejects_missing_and_extra_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.fixture(root)
            (root / "extra").write_text("not allowed")
            with self.assertRaises(ValueError):
                backup.verify_directory(root)
            (root / "extra").unlink()
            (root / "data.txt").unlink()
            with self.assertRaises(ValueError):
                backup.verify_directory(root)

    def test_symlinks_and_path_traversal_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "actual").write_text("content")
            (root / "linked").symlink_to(root / "actual")
            for name in ("linked", "../actual", "/etc/passwd"):
                with self.assertRaises(ValueError):
                    backup.safe_object_path(root, name)

    def test_archive_roundtrip_and_unsafe_entries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            payload = root / "payload"
            payload.mkdir()
            self.fixture(payload)
            archive = root / "backup.tar.gz"
            with tarfile.open(archive, "w:gz") as out:
                for file in payload.iterdir():
                    out.add(file, arcname=file.name)
            self.assertEqual(backup.verify_archive(archive)["format"], 1)
            with tarfile.open(archive, "w:gz") as out:
                out.add(payload / "data.txt", arcname="../escape")
            with self.assertRaisesRegex(ValueError, "Unsafe"):
                backup.verify_archive(archive)

    def test_duplicate_entries_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.fixture(root)
            archive = root / "bad.tar.gz"
            with tarfile.open(archive, "w:gz") as out:
                out.add(root / "data.txt", arcname="data.txt")
                out.add(root / "data.txt", arcname="data.txt")
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                backup.verify_archive(archive)

    def test_requires_self_hosted_and_paused_writes_without_touching_old_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old = root / "known-good.age"
            old.write_bytes(b"retain me")
            with patch.dict(os.environ, {}, clear=True), self.assertRaises(ValueError):
                backup.backup(root, root, "age1public")
            self.assertEqual(old.read_bytes(), b"retain me")

    def test_private_credentials_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            credentials = root / "pgpass"
            credentials.write_text("fixture-not-a-real-secret")
            credentials.chmod(0o644)
            with patch.dict(os.environ, {"BACKUP_SELF_HOSTED": "1", "BACKUP_WRITES_PAUSED": "1", "PGPASSFILE": str(credentials)}, clear=True):
                with self.assertRaisesRegex(ValueError, "private"):
                    backup.backup(root, root, "age1public")

    def test_subprocess_failure_returns_nonzero_without_leaking_stderr(self):
        with patch.object(backup, "backup", side_effect=subprocess.CalledProcessError(1, "pg_dump", stderr="secret-fixture")), \
             patch("sys.argv", ["backup.py", "--image-root", "/fixture"]), patch("sys.stderr") as stderr:
            self.assertEqual(backup.main(), 1)
            self.assertNotIn("secret-fixture", str(stderr.write.call_args_list))

    def test_restore_preflight_missing_docker_returns_nonzero(self):
        script = Path(__file__).with_name("restore-test.sh")
        with tempfile.TemporaryDirectory() as tmp:
            bash = subprocess.run(["/bin/bash", str(script), "fixture.tar.gz"], env={"PATH": tmp}, capture_output=True, text=True)
            self.assertNotEqual(bash.returncode, 0)
            self.assertIn("Missing Docker", bash.stderr)

if __name__ == "__main__":
    unittest.main()