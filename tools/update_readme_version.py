#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Keep the fork README's tracked upstream firmware version in step with data/releases.json."""
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def main():
    version = json.loads((ROOT / "data/releases.json").read_text(encoding="utf-8"))["releases"][0]["version"]
    readme = ROOT / "README.md"
    text = readme.read_text(encoding="utf-8")
    updated, count = re.subn(r"\d{4}\.\d{2}\.\d{2}-[0-9a-f]{8}", version, text)
    if count != 1:
        raise SystemExit(f"expected one tracked firmware version in README.md, found {count}")
    if updated != text:
        readme.write_text(updated, encoding="utf-8")
    print(f"README firmware version: {version}")


if __name__ == "__main__":
    main()
