# SPDX-License-Identifier: MIT
"""The packaged editor install keeps only the DM32 board and English page."""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import sync_cps  # noqa: E402


class EditorStaging(unittest.TestCase):
    def test_flasher_asset_checks_run_on_the_assembled_site(self):
        # Tests that need the site's pages, flasher modules, board catalogs or installed editor digest
        # run against the site after install; the packaged archive stage has none of them.
        for test in (ROOT / "tests").glob("*.test.mjs"):
            text = test.read_text(encoding="utf-8")
            snapshot = "codeplug/index.html" in text and ("static\\/cps" in text or "static/cps" in text)
            if snapshot or any(ref in text for ref in ("../flash/", "../data/cps-release.json",
                                                      "../static/js/flasher/ble.js", "../en/codeplug/index.html")):
                with self.subTest(test=test.name):
                    self.assertIn(test.name, sync_cps.SITE_ONLY_TESTS)

    def test_every_site_only_test_exists(self):
        for name in sync_cps.SITE_ONLY_TESTS:
            with self.subTest(test=name):
                self.assertTrue((ROOT / "tests" / name).is_file(), name)

    def test_only_the_english_editor_page_is_installed(self):
        self.assertEqual(sync_cps.PAGES, ("en/codeplug/index.html",))
        self.assertNotIn("dm36-bluetooth", sync_cps.bluetooth_cps.OVERLAYS)
        self.assertNotIn("rt950-native-cps-v1", sync_cps.bluetooth_cps.OVERLAYS)
        self.assertIn("ble-adapter", sync_cps.bluetooth_cps.OVERLAYS)


if __name__ == "__main__":
    unittest.main()
