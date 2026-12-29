# SPDX-License-Identifier: MIT
"""The standalone BLE offline page and the offline bundle stay in step."""
from pathlib import Path
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


class OfflineBundle(unittest.TestCase):
    def test_en_ble_page_is_the_bundled_english_editor(self):
        with ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            bundled = archive.read("codeplug-editor-en.html")
            readme = archive.read("LEEME-README.txt").decode("utf-8")
        self.assertEqual((ROOT / "downloads/codeplug-editor-en-ble.html").read_bytes(), bundled)
        self.assertIn(b"BleStream", bundled)
        self.assertIn("https://osagem.github.io/dm32-web-cps-flasher/", readme)
        self.assertNotIn("donttellmeimcute.github.io", readme)

    def test_publish_check_runs_the_fork_tests(self):
        workflow = (ROOT / ".github/workflows/publish-flasher.yml").read_text(encoding="utf-8")
        for pattern in ("test_serve_flasher_tle.py", "test_offline_bundle.py"):
            self.assertIn(f"-p {pattern}", workflow)

    def test_publish_runs_the_editor_and_ble_tests(self):
        workflow = (ROOT / ".github/workflows/publish-flasher.yml").read_text(encoding="utf-8")
        for name in ("tests/radio-options.test.mjs", "tests/codeplug-ble.test.mjs",
                     "tests/bluetooth-flasher.test.mjs", "tests/serial-cable-filters.test.mjs"):
            self.assertIn(name, workflow)

    def test_sync_firmware_commits_the_standalone_page(self):
        script = (ROOT / "tools/offline_zip.py").read_text(encoding="utf-8")
        self.assertIn("downloads/codeplug-editor-en-ble.html", script)
        workflow = (ROOT / ".github/workflows/sync-firmware.yml").read_text(encoding="utf-8")
        self.assertIn("downloads/codeplug-editor-en-ble.html", workflow)

    def test_bundle_entries_have_fixed_timestamps(self):
        with ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            for info in archive.infolist():
                with self.subTest(entry=info.filename):
                    self.assertEqual(info.date_time, (2026, 1, 1, 0, 0, 0))


if __name__ == "__main__":
    unittest.main()
