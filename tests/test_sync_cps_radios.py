# SPDX-License-Identifier: MIT
"""Board definitions and site dependencies used when installing the packaged editor."""
import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import sync_cps  # noqa: E402


def site(phase2):
    dm32 = {"id": "dm32", "name": "Baofeng DM-32UV", "config": {"full": ["DMR", "P25"], "amateur": ["DMR"]},
            "support": "FM, DMR and P25 voice both ways. Open: an outdoor GPS fix."}
    dm36 = {"id": "dm36", "name": "Baofeng DM-36", "codeplug": "dm36", "config": {"full": ["DMR"]}}
    if phase2:
        dm32["config"]["p25-phase2"] = ["DMR", "P25", "P25_PHASE2"]
        dm32["support"] += sync_cps.PHASE2_NOTE
        dm36["config"]["p25-phase2"] = ["DMR", "P25_PHASE2"]
    return {"planned": [], "radios": [dm32, dm36]}


class EditorStaging(unittest.TestCase):
    def test_flasher_asset_checks_run_on_the_assembled_site(self):
        # The standalone editor archive has no flash/ directory, release record or fork-only BLE flasher module, and
        # its staged codeplug page has no static/cps/<digest> tree for tests that follow the site's snapshot entry.
        for test in (ROOT / "tests").glob("*.test.mjs"):
            text = test.read_text(encoding="utf-8")
            snapshot = "codeplug/index.html" in text and ("static\\/cps" in text or "static/cps" in text)
            if snapshot or any(ref in text for ref in ("../flash/", "../data/cps-release.json", "../static/js/flasher/ble.js")):
                with self.subTest(test=test.name):
                    self.assertIn(test.name, sync_cps.SITE_ONLY_TESTS)


class EditorRadios(unittest.TestCase):
    def test_phase2_is_left_out_of_the_site_side(self):
        # The release's editor has no Phase 2 preset: what the check compares is the site without it
        self.assertEqual(sync_cps.editor_radios(site(True)), site(False))

    def test_a_site_without_phase2_is_unchanged(self):
        self.assertEqual(sync_cps.editor_radios(site(False)), site(False))

    def test_the_input_is_not_modified(self):
        data = site(True)
        before = copy.deepcopy(data)
        sync_cps.editor_radios(data)
        self.assertEqual(data, before)

    def test_another_difference_is_still_a_difference(self):
        other = site(True)
        other["radios"][0]["config"]["full"].append("M17")
        self.assertNotEqual(sync_cps.editor_radios(other), site(False))
        other = site(True)
        other["radios"][0]["support"] = "Something else." + sync_cps.PHASE2_NOTE
        self.assertNotEqual(sync_cps.editor_radios(other), site(False))

    def test_the_note_is_the_one_p25_data_writes(self):
        generator = (ROOT / "generator/p25_data.py").read_text(encoding="utf-8")
        self.assertIn(sync_cps.PHASE2_NOTE.strip(), generator)


if __name__ == "__main__":
    unittest.main()
