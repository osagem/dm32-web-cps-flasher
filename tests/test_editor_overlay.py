# SPDX-License-Identifier: MIT
"""The published DM32 editor snapshot reproduces from its own modules and carries no other radio."""
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import bluetooth_cps  # noqa: E402


class EditorOverlay(unittest.TestCase):
    def setUp(self):
        self.state = json.loads((ROOT / "data/cps-release.json").read_text())
        self.digest = self.state["editor_digest"].split(":")[1]
        self.snapshot = ROOT / "static/cps" / self.digest / "js"

    def test_snapshot_reproduces_from_its_own_modules(self):
        self.assertTrue(self.snapshot.is_dir())
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            stage = Path(tmp)
            shutil.copytree(self.snapshot, stage / "static/js")
            self.assertEqual(bluetooth_cps.apply(stage), self.digest)

    def test_overlays_are_only_the_dm32_set(self):
        self.assertEqual(tuple(self.state["overlays"]), bluetooth_cps.OVERLAYS)
        for retired in ("dm36-bluetooth", "rt950-native-cps-v1", "rt10-talkaround", "tetra-channels"):
            self.assertNotIn(retired, self.state["overlays"])

    def test_snapshot_has_no_retired_transports_or_unsupported_modes(self):
        self.assertFalse((self.snapshot / "codeplug/bluetooth.js").exists())
        app = (self.snapshot / "editor/app.js").read_text()
        self.assertNotIn("BluetoothStream", app)
        self.assertNotIn("bluetoothSupported", app)
        self.assertNotIn("editor.bluetooth.", app)
        modes = (self.snapshot / "codeplug/modes.js").read_text()
        self.assertNotIn("TETRA", modes)
        self.assertIn('token: "DPMR", short: "dPMR"', modes)
        self.assertNotIn("dm36", (self.snapshot / "editor/app.js").read_text().lower())
        ble = (self.snapshot / "codeplug/ble.js").read_text()
        self.assertIn('"DPMR"', ble)
        # Writing a codeplug over a BLE adapter must keep the single DATA request window in FastLink.
        fastlink = (self.snapshot / "codeplug/fastlink.js").read_text()
        self.assertIn("for (let window = this.s.isBleAdapter ? 1 : WINDOW; ; window = 1)", fastlink)
        # Writing a codeplug over a BLE adapter must keep the single DATA request window in FastLink.
        fastlink = (self.snapshot / "codeplug/fastlink.js").read_text()
        self.assertIn("for (let window = this.s.isBleAdapter ? 1 : WINDOW; ; window = 1)", fastlink)


if __name__ == "__main__":
    unittest.main()
