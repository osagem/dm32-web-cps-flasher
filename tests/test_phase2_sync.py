# SPDX-License-Identifier: MIT
"""The DM32-only firmware sync accepts only the Full release and keeps its catalog in step."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("set_firmware", ROOT / "tools/set_firmware.py")
set_firmware = importlib.util.module_from_spec(spec)
spec.loader.exec_module(set_firmware)

STAMP = '<p class="build-stamp"><a href="x">Changelog</a> · old · <time datetime="2020-01-01T00:00Z">old</time></p>'


def manifest(version="2027.01.02-abcdef12", variant="full"):
    return {
        "format": "rfoundry-release/1", "board": "dm32", "variant": variant, "version": version,
        "git": "abcdef12", "git_full": "abcdef1234567890", "git_time": 1800000000,
        "features": "FM,DMR", "off": "",
        "image": {"file": f"rfoundry-dm32-{version}.bin", "size": 4,
                  "sha256": hashlib.sha256(b"ABCD").hexdigest()},
        "ranges": [{"addr": "0x08000000"}],
        "codec": {"included": False, "windows": [{"addr": "0x20000000"}]},
    }


class FirmwareSync(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.dir = self.root / "firmware/dm32"
        self.dir.mkdir(parents=True)
        (self.root / "data").mkdir()
        (self.root / "data/releases.json").write_text(json.dumps({"releases": []}))
        for page in set_firmware.PAGES:
            path = self.root / page
            path.parent.mkdir(parents=True, exist_ok=True)
            text = "<html><body>" + STAMP
            if page == "en/index.html":
                text += ('<span id="fw-version"></span><span id="fw-size"></span><span id="fw-sha256"></span>'
                         '<a id="fw-image" href=""></a><a id="fw-manifest" href=""></a><a id="fw-notes" href=""></a>')
            path.write_text(text + "</body></html>", encoding="utf-8")
        self._old = (set_firmware.ROOT, set_firmware.DIR)
        set_firmware.ROOT = str(self.root)
        set_firmware.DIR = str(self.dir)

    def tearDown(self):
        set_firmware.ROOT, set_firmware.DIR = self._old

    def incoming(self, data, name):
        folder = self.root / "incoming"
        folder.mkdir(exist_ok=True)
        path = folder / name
        path.write_text(json.dumps(data), encoding="utf-8")
        (folder / data["image"]["file"]).write_bytes(b"ABCD")
        return path

    def test_full_manifest_replaces_catalog_and_pages(self):
        data = manifest()
        set_firmware.main([str(self.incoming(data, "manifest.json"))])
        catalog = json.loads((self.root / "data/releases.json").read_text())["releases"]
        self.assertEqual(len(catalog), 1)
        self.assertEqual((catalog[0]["variant"], catalog[0]["version"]), ("full", data["version"]))
        self.assertTrue((self.dir / data["image"]["file"]).is_file())
        self.assertTrue((self.dir / f"rfoundry-dm32-{data['version']}.json").is_file())
        sums = (self.dir / "SHA256SUMS").read_text()
        self.assertIn(data["image"]["sha256"], sums)
        self.assertEqual(sums.count("  "), 2)
        home = (self.root / "en/index.html").read_text()
        self.assertIn(f'id="fw-version">{data["version"]}<', home)
        self.assertIn(f'id="fw-image" href="../firmware/dm32/{data["image"]["file"]}"', home)
        self.assertIn("NXDN-P25-DM32", home)
        flash = (self.root / "en/flash/index.html").read_text()
        self.assertIn(f"NXDN-P25-DM32 {data['version']}", flash)

    def test_only_full_variant_is_accepted(self):
        with self.assertRaises(SystemExit):
            set_firmware.main([str(self.incoming(manifest(variant="p25-phase2"), "manifest.json"))])
        self.assertEqual(json.loads((self.root / "data/releases.json").read_text())["releases"], [])

    def test_sync_workflow_carries_no_phase2_logic(self):
        workflow = (ROOT / ".github/workflows/sync-firmware.yml").read_text(encoding="utf-8")
        self.assertNotIn("PHASE2", workflow)
        self.assertNotIn("p25p2", workflow)
        self.assertIn("rfoundry-dm32-$VERSION.json", workflow)


if __name__ == "__main__":
    unittest.main()
