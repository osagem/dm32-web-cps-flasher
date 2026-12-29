# SPDX-License-Identifier: MIT
"""sw.js matches tools/make_pwa.py: every precached asset and VERSION stay current."""
import hashlib
import importlib.util
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("make_pwa", ROOT / "tools/make_pwa.py")
make_pwa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(make_pwa)


class PwaPrecache(unittest.TestCase):
    def test_worker_lists_exactly_the_current_assets(self):
        worker = (ROOT / "sw.js").read_text(encoding="utf-8")
        entries = json.loads(re.search(r"const PRECACHE = (\[.*?\]);", worker, re.S)[1])
        expected = make_pwa.precache_list()
        self.assertEqual(entries, expected, "run python3 tools/make_pwa.py --worker-only")
        self.assertEqual(len(entries), len(set(entries)))
        version = hashlib.sha256("\n".join(expected).encode()).hexdigest()[:10]
        self.assertEqual(re.search(r'const VERSION = "([0-9a-f]+)"', worker)[1], version)


if __name__ == "__main__":
    unittest.main()
