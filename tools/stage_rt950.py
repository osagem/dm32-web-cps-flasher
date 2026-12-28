# SPDX-License-Identifier: MIT
"""Stage verified RT-950 files in the Pages copy. Never edit the checkout."""
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.request import Request, urlopen

REPO = "donttellmeimcute/dm32-web-cps-flasher"
UPSTREAM_SITE = "https://donttellmeimcute.github.io/dm32-web-cps-flasher"


def download(asset_id, name, version):
    # The workflow token stays with gh. No token or API response headers go to Pages.
    try:
        return subprocess.check_output([
            "gh", "api", "-H", "Accept: application/octet-stream",
            f"repos/{REPO}/releases/assets/{asset_id}",
        ], timeout=60, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.CalledProcessError) as exc:
        # A fork's token cannot read the upstream release assets through the API. The
        # upstream Pages site publishes the same staged files, and the SHA-256 check
        # below still gates every byte against edition.json and rosa.js.
        url = f"{UPSTREAM_SITE}/flash/rt950/rosa/{version}/{name}"
        print(f"Release asset {asset_id} is not readable here ({exc}); fetching {url}")
        request = Request(url, headers={"User-Agent": "dm32-web-cps-flasher"})
        with urlopen(request, timeout=180) as response:
            return response.read()


def stage(site, fetch=None):
    app = site / "flash/rt950"
    spec = json.loads((app / "edition.json").read_text(encoding="utf8"))
    version = spec["version"]
    if not re.fullmatch(r"[0-9]+[.][0-9]+[a-z]?", version):
        raise ValueError("Invalid RT-950 version")
    names = {f"RT950-Pro-Rosa-{version}.btf", f"en/RT950-Pro-Rosa-{version}-en.btf",
             "rosa.ssb-layout", "en/rosa.ssb-layout"}
    if set(spec["assets"]) != names:
        raise ValueError("Unexpected RT-950 asset list")
    source = app / "rosa" / f"Fuentes-Rosa-{version}.zip"
    dest = source.parent / version
    if dest.exists():
        raise ValueError("Keep this edition out of the public git tree")
    source_ready = source.is_file() and sha256(source.read_bytes()).hexdigest() == spec["sourceSHA256"]
    if source.exists() and not source_ready:
        print("::warning::RT-950 source ZIP does not match this build")
    adapter = (app / "rosa.js").read_text(encoding="utf8")
    assets = {}
    for name, item in spec["assets"].items():
        if not isinstance(item["id"], int) or item["id"] <= 0:
            raise ValueError("Invalid asset ID")
        data = fetch(item["id"]) if fetch is not None else download(item["id"], name, version)
        digest = sha256(data).hexdigest()
        if digest != item["sha256"] or digest not in adapter:
            raise ValueError(f"RT-950 checksum mismatch: {name}")
        assets[name] = data
    html = app / "index.html"
    text = html.read_text(encoding="utf8")
    flag = 'data-rosa="pending"'
    if text.count(flag) != 1 or source.name not in text:
        raise ValueError("RT-950 page and release do not match")
    for name, data in assets.items():
        path = dest / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    if source_ready:
        text = text.replace('data-source="pending"', 'data-source="ready"')
    html.write_text(text.replace(flag, 'data-rosa="ready"'), encoding="utf8")
    print("Source archive verified" if source_ready else "Source archive pending")
    print(f"RT-950 {version} verified. Both languages and SSB layouts staged.")
    return True


if __name__ == "__main__":
    stage(Path(sys.argv[1]))
