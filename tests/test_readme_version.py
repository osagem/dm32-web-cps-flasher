# SPDX-License-Identifier: MIT
"""The fork README tracks the firmware version currently synced to the site."""
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class ReadmeVersion(unittest.TestCase):
    def test_readme_names_the_current_firmware_version(self):
        version = json.loads((ROOT / "data/releases.json").read_text(encoding="utf-8"))["releases"][0]["version"]
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn(version, readme)

    def test_sync_firmware_refreshes_the_readme(self):
        workflow = (ROOT / ".github/workflows/sync-firmware.yml").read_text(encoding="utf-8")
        self.assertIn("python3 tools/update_readme_version.py", workflow)
        self.assertIn("README.md", workflow)
        self.assertTrue((ROOT / "tools/update_readme_version.py").is_file())


if __name__ == "__main__":
    unittest.main()
