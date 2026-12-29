# SPDX-License-Identifier: MIT
"""The standalone BLE offline page and the offline bundle stay in step."""
from pathlib import Path
import sys
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import offline_zip  # noqa: E402


class OfflineBundle(unittest.TestCase):
    def test_en_ble_page_is_the_bundled_english_editor(self):
        with ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            names = set(archive.namelist())
            bundled = archive.read("codeplug-editor-en.html")
            readme = archive.read("LEEME-README.txt").decode("utf-8")
        self.assertEqual(names, {"LEEME-README.txt", "codeplug-editor-en.html"})
        self.assertEqual((ROOT / "downloads/codeplug-editor-en-ble.html").read_bytes(), bundled)
        self.assertIn(b"BleStream", bundled)
        self.assertNotIn(b"BluetoothStream", bundled)
        self.assertIn("https://osagem.github.io/dm32-web-cps-flasher/", readme)
        self.assertNotIn("donttellmeimcute.github.io", readme)
        self.assertNotIn("Espa", readme)

    def test_publish_check_runs_the_fork_tests(self):
        workflow = (ROOT / ".github/workflows/publish-flasher.yml").read_text(encoding="utf-8")
        for pattern in ("test_serve_flasher_tle.py", "test_offline_bundle.py", "test_pwa_precache.py",
                        "test_editor_overlay.py"):
            self.assertIn(f"-p {pattern}", workflow)

    def test_publish_deploy_verifies_the_ble_editor(self):
        workflow = (ROOT / ".github/workflows/publish-flasher.yml").read_text(encoding="utf-8")
        for text in ("Verify published BLE editor pages", "editor_digest", "EDITOR_SHA",
                     "downloads/codeplug-editor-en-ble.html", "downloads/dm32-codeplug-editor-offline.zip",
                     "for page in en/codeplug/index.html", "class BleStream",
                     "editor.connection.ble"):
            self.assertIn(text, workflow)
        self.assertNotIn("codeplug-editor-es.html", workflow)
        self.assertNotIn("codeplug/index.html en/codeplug", workflow)

    def test_offline_copy_advertises_offline_bluetooth(self):
        with ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            readme = archive.read("LEEME-README.txt").decode("utf-8")
            html = archive.read("codeplug-editor-en.html").decode("utf-8")
        self.assertIn("Bluetooth (BLE)", readme)
        self.assertIn("osagem.github.io/dm32-web-cps-flasher/", readme)
        self.assertNotIn("For USB or Bluetooth transfers use the site", readme)
        self.assertIn("Bluetooth (BLE)", html)
        self.assertIn("editor.connection.ble", html)
        self.assertNotIn("For radio transfers over USB or Bluetooth use the site", html)

    def test_bundle_matches_a_fresh_render(self):
        # Merging a new editor without rebuilding the bundle leaves it stale; render it from the checked-in site
        # and compare, so the offline copy always carries the current English DM32 editor.
        with ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            entries = {name: archive.read(name).decode("utf-8") for name in archive.namelist()}
        self.assertEqual(entries["LEEME-README.txt"], offline_zip.README)
        fresh = offline_zip.page("en")
        self.assertEqual(entries["codeplug-editor-en.html"], fresh)
        self.assertIn("class BleStream", fresh)
        self.assertIn("editor.connection.ble", fresh)
        self.assertIn("editor.dm32.options", fresh)
        with self.assertRaises(ValueError):
            offline_zip.page("es")

    def test_publish_runs_all_site_tests(self):
        # A hand-maintained test list drifts: run every tests/*.test.mjs and keep the generator suites explicit.
        workflow = (ROOT / ".github/workflows/publish-flasher.yml").read_text(encoding="utf-8")
        self.assertIn("tests/*.test.mjs", workflow)
        self.assertIn("generator/*.test.mjs", workflow)
        for name in ("-p test_radio_locale.py", "-p test_dm32_languages.py", "generator/test_p25_data.py"):
            self.assertIn(name, workflow)

    def test_sync_firmware_commits_the_standalone_page(self):
        script = (ROOT / "tools/offline_zip.py").read_text(encoding="utf-8")
        self.assertIn("downloads/codeplug-editor-en-ble.html", script)
        workflow = (ROOT / ".github/workflows/sync-firmware.yml").read_text(encoding="utf-8")
        self.assertIn("downloads/codeplug-editor-en-ble.html", workflow)
        for pattern in ("test_offline_bundle.py", "test_pwa_precache.py"):
            self.assertIn(f"-p {pattern}", workflow)

    def test_bundle_entries_have_fixed_timestamps(self):
        with ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            for info in archive.infolist():
                with self.subTest(entry=info.filename):
                    self.assertEqual(info.date_time, (2026, 1, 1, 0, 0, 0))


if __name__ == "__main__":
    unittest.main()
