# SPDX-License-Identifier: MIT
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class FeatureDataTest(unittest.TestCase):
    def test_dm32_full_catalog_keeps_its_own_features(self):
        base = {"FM", "DMR", "P25", "P25_TRUNK", "NXDN", "M17", "DMR_REPLAY"}
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "data"
            data.mkdir()
            files = {
                "features": {"features": [], "reported": ["P25"]},
                "releases": {"releases": [
                    {"board": "dm32", "variant": "full", "features": ",".join(sorted(base))},
                ]},
                "radios": {"radios": [
                    {"id": "dm32", "config": {"full": sorted(base)}},
                ]},
            }
            for name, value in files.items():
                (data / (name + ".json")).write_text(json.dumps(value), encoding="utf-8")
            for _ in range(2):
                subprocess.run([sys.executable, str(Path(__file__).with_name("p25_data.py")), tmp],
                               check=True, capture_output=True)
            radios = json.loads((data / "radios.json").read_text())["radios"]
            self.assertEqual([r["id"] for r in radios], ["dm32"])
            self.assertEqual(set(radios[0]["config"]), {"full"})
            self.assertEqual(set(radios[0]["config"]["full"]), base)
            features = json.loads((data / "features.json").read_text())
            self.assertEqual([f for f in features["features"] if f["name"] == "P25_PHASE2"], [])
            self.assertEqual(features["reported"], ["P25"])

    def test_board_presets_besides_full_are_kept_and_gated(self):
        base = {"FM", "DMR", "P25", "P25_TRUNK", "NXDN"}
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "data"
            data.mkdir()
            files = {
                "features": {"features": [], "reported": ["P25"]},
                "releases": {"releases": [
                    {"board": "dm32", "variant": "full", "features": ",".join(sorted(base))},
                ]},
                "radios": {"radios": [
                    {"id": "dm32", "config": {
                        "full": ["DMR", "DV_AES", "AIR_AES"],
                        "amateur": ["FM", "DV_AES", "AIR_AES", "APRS"],
                        "commercial": ["FM", "AIR_AES"],
                    }},
                ]},
            }
            for name, value in files.items():
                (data / (name + ".json")).write_text(json.dumps(value), encoding="utf-8")
            subprocess.run([sys.executable, str(Path(__file__).with_name("p25_data.py")), tmp],
                           check=True, capture_output=True)
            radio = json.loads((data / "radios.json").read_text(encoding="utf-8"))["radios"][0]
            self.assertEqual(set(radio["config"]), {"full", "amateur", "commercial"})
            gate = {"P25", "P25_TRUNK", "NXDN"}
            for preset, entries in radio["config"].items():
                with self.subTest(preset=preset):
                    self.assertTrue(gate <= set(entries))
                    self.assertNotIn("DV_AES", entries)
                    self.assertNotIn("AIR_AES", entries)
            self.assertEqual(set(radio["config"]["commercial"]), gate | {"FM"})
            self.assertEqual(set(radio["config"]["amateur"]), gate | {"FM", "APRS"})
            self.assertIn("DMR", radio["config"]["full"])

    def test_optional_features_follow_the_image(self):
        base = {"P25", "NXDN", "P25_TRUNK"}
        # the patch-series images, then the current base's
        for optional in (set(), {"DV_AES", "P25_TRUNK_TX", "P25_NATIVE"}, {"AIR_AES"}):
            with self.subTest(optional=optional), tempfile.TemporaryDirectory() as tmp:
                data = Path(tmp) / "data"
                data.mkdir()
                files = {
                    "features": {"features": []},
                    "releases": {"releases": [{"board": "dm32", "variant": "full",
                                               "features": ",".join(sorted(base | optional))}]},
                    "radios": {"radios": [{"id": "dm32", "config": {
                        "full": ["DMR", "DV_AES", "P25_TRUNK_TX", "AIR_AES"]}}]},
                }
                for name, value in files.items():
                    (data / (name + ".json")).write_text(json.dumps(value), encoding="utf-8")
                subprocess.run([sys.executable, str(Path(__file__).with_name("p25_data.py")), tmp],
                               check=True, capture_output=True)
                radio = json.loads((data / "radios.json").read_text(encoding="utf-8"))["radios"][0]
                self.assertEqual(set(radio["config"]["full"]), base | optional | {"DMR"})
                self.assertEqual("Trunk TX is experimental" in radio["support"], "P25_TRUNK_TX" in optional)
                self.assertEqual("AES-256 on DMR" in radio["support"], "AIR_AES" in optional)
                self.assertNotIn("Phase 2", radio["support"])


if __name__ == "__main__":
    unittest.main()
