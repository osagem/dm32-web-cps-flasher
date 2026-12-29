#!/usr/bin/env python3
"""Build a local-only iOS editor from the exact CPS source in the checkout."""
from pathlib import Path
import json
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from offline_zip import page

DEST = ROOT / "ios" / "Resources"
DEST.mkdir(parents=True, exist_ok=True)
for stale in DEST.glob("codeplug-editor-*.html"):
    stale.unlink()
html = page("en")
# The app ships the English DM32 editor only: omit the language-specific labels.
note = "iPhone/iPad: offline file editing and file export. Use Android or desktop for USB radio connections."
html = re.sub(r'<p class="notice ed-offline-note">.*?</p>',
              lambda _: '<p class="notice ed-offline-note">' + note + '</p>', html, count=1, flags=re.S)
# The supporters widget needs the website and does not belong in the offline editor.
html = re.sub(r'<script type="module" src="(?:\.\./)+static/js/kofi-supporters\.js\?v=[^"]+"></script>', '', html)
# A native bridge may only be invoked by the shipped, local editor. No remote scripts or iframe content.
html = re.sub(r'<script\b[^>]*\bsrc=["\']https?://[^"\']+["\'][^>]*>\s*</script>', '', html, flags=re.I)
if re.search(r'<script\b[^>]*\bsrc=', html, flags=re.I):
    raise RuntimeError("Unbundled editor script remains; review offline bundler before shipping")
if "class BleStream" not in html or "editor.connection.ble" not in html:
    raise RuntimeError("The bundled CPS has no DM32 BLE support")
(DEST / "codeplug-editor-en.html").write_text(html, encoding="utf-8")

shutil.copy2(ROOT / "mobile" / "ios-export.js", DEST / "native-export.js")
# Keep the original editor's license and notices in the distributed bundle.
for name in ("LICENSE", "NOTICE"):
    if (ROOT / name).is_file():
        shutil.copy2(ROOT / name, DEST / name)

# The existing project artwork; make an opaque 1024x1024 App Store icon on the macOS runner.
catalog = DEST / "Assets.xcassets"
iconset = catalog / "AppIcon.appiconset"
iconset.mkdir(parents=True, exist_ok=True)
(catalog / "Contents.json").write_text(json.dumps({"info":{"author":"xcode","version":1}}))
(iconset / "Contents.json").write_text(json.dumps({"images":[{"filename":"AppIcon.png","idiom":"universal",
    "platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}))
source = ROOT / "static" / "img" / "favicon-lyra.png"
tmp = DEST / "opaque-icon.jpg"
subprocess.run(["sips", "-s", "format", "jpeg", "-z", "1024", "1024", str(source), "--out", str(tmp)], check=True)
subprocess.run(["sips", "-s", "format", "png", str(tmp), "--out", str(iconset / "AppIcon.png")], check=True)
tmp.unlink()
print("iOS editor assets generated from the current CPS checkout.")
