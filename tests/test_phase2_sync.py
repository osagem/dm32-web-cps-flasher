# SPDX-License-Identifier: MIT
"""The DM32 firmware sync accepts every DM32 preset and keeps its catalog in step."""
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


def manifest(version="2027.01.02-abcdef12", variant="full", board="dm32", payload=b"ABCD"):
    return {
        "format": "rfoundry-release/1", "board": board, "variant": variant, "version": version,
        "git": "abcdef12", "git_full": "abcdef1234567890", "git_time": 1800000000,
        "features": "FM,DMR", "off": "",
        "image": {"file": f"rfoundry-dm32-{version}.bin", "size": len(payload),
                  "sha256": hashlib.sha256(payload).hexdigest()},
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

    def incoming(self, data, name, payload=b"ABCD"):
        folder = self.root / "incoming"
        if not folder.is_dir():
            folder.mkdir()
        path = folder / name
        path.write_text(json.dumps(data), encoding="utf-8")
        (folder / data["image"]["file"]).write_bytes(payload)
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

    def test_multiple_dm32_presets_are_installed_together(self):
        full = manifest()
        phase2 = manifest(version="db37f35e-p25p2", variant="p25-phase2", payload=b"EFGH")
        set_firmware.main([
            str(self.incoming(phase2, "phase2.json", b"EFGH")),
            str(self.incoming(full, "full.json")),
        ])
        catalog = json.loads((self.root / "data/releases.json").read_text())["releases"]
        self.assertEqual([r["variant"] for r in catalog], ["full", "p25-phase2"])
        self.assertEqual(len({r["sha256"] for r in catalog}), 2)
        self.assertTrue((self.dir / full["image"]["file"]).is_file())
        self.assertTrue((self.dir / phase2["image"]["file"]).is_file())
        sums = (self.dir / "SHA256SUMS").read_text()
        self.assertIn(full["image"]["sha256"], sums)
        self.assertIn(phase2["image"]["sha256"], sums)
        self.assertEqual(sums.count("  "), 4)

    def test_modes_presets_are_not_published(self):
        full = manifest()
        reduced = manifest(version="2027.01.02-abcdef12-modes-cw", variant="modes-cw")
        set_firmware.main([str(self.incoming(reduced, "modes.json")), str(self.incoming(full, "full.json"))])
        catalog = json.loads((self.root / "data/releases.json").read_text())["releases"]
        self.assertEqual([r["variant"] for r in catalog], ["full"])
        self.assertFalse((self.dir / reduced["image"]["file"]).exists())

    def test_any_dm32_variant_is_accepted_but_other_boards_are_refused(self):
        data = manifest(variant="p25-phase2", version="db37f35e-p25p2")
        set_firmware.main([str(self.incoming(data, "manifest.json"))])
        catalog = json.loads((self.root / "data/releases.json").read_text())["releases"]
        self.assertEqual((catalog[0]["variant"], catalog[0]["version"]), ("p25-phase2", data["version"]))
        with self.assertRaises(SystemExit):
            set_firmware.main([str(self.incoming(manifest(board="dm36"), "other.json"))])

    def test_sync_workflow_installs_all_dm32_presets(self):
        workflow = (ROOT / ".github/workflows/sync-firmware.yml").read_text(encoding="utf-8")
        self.assertIn("rfoundry-dm32-$VERSION.json", workflow)
        self.assertIn('rfoundry-dm32-*.json', workflow)


if __name__ == "__main__":
    unittest.main()
