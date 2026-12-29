# SPDX-License-Identifier: MIT
"""Rebuild the current published editor from the pre-RT950 source and reapply the overlay."""
import importlib.util
import json
import base64
import hashlib
import re
import zipfile
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("cps_overlays", ROOT / "tools/bluetooth_cps.py")
overlays = importlib.util.module_from_spec(spec)
spec.loader.exec_module(overlays)


class Rt950OverlayTest(unittest.TestCase):
    def test_current_bundle_is_reproducible_and_overlay_is_idempotent(self):
        state = json.loads((ROOT / "data/cps-release.json").read_text())
        digest = state["editor_digest"].split(":")[1]
        self.assertIn("rt950-native-cps-v1", state["overlays"])
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory)
            shutil.copytree(ROOT / "static/cps" / digest / "js", stage / "static/js")
            self.assertEqual(overlays.apply(stage), digest)
            # BLE adapter changes sit inside RFKV's continuation branches, so undo it first.
            if "import { BleStream, bleSupported }" in (stage / "static/js/editor/app.js").read_text():
                subprocess.run(["git", "apply", "--reverse", "-C1", "-"], cwd=stage, check=True,
                               input=overlays.overlay_bytes(stage, overlays.BLE_PATCH))
            subprocess.run(["git", "apply", "--reverse", "-C1", str(ROOT / "generator/advanced950.patch")], cwd=stage, check=True)
            # RFKV changes the same transport methods. Undo it first, then
            # rebuild both overlays in publication order and compare all bytes.
            self.assertIn("rfkv-channel-continuation", state["overlays"])
            subprocess.run(["git", "apply", "--reverse", "-C1", str(overlays.RFKV_PATCH)], cwd=stage, check=True)
            subprocess.run(["git", "apply", "--reverse", "-C1", "-"], cwd=stage, check=True,
                           input=overlays.overlay_bytes(stage, overlays.RT950_PATCH))
            for filename in ("rt950-format.js", "rt950-transport.js"):
                (stage / "static/js/codeplug" / filename).unlink()
            self.assertEqual(overlays.apply(stage), digest)
            self.assertEqual(overlays.apply(stage), digest)
            self.assertEqual(state["digest"], json.loads((ROOT / "data/cps-release.json").read_text())["digest"])


    def test_release_record_matches_the_site_release_and_builder(self):
        state = json.loads((ROOT / "data/cps-release.json").read_text())
        release = json.loads((ROOT / "data/releases.json").read_text())["releases"][0]
        self.assertEqual(state["version"], release["version"])
        self.assertRegex(state["digest"], r"^sha256:[0-9a-f]{64}$")
        self.assertEqual(state["overlays"], list(overlays.OVERLAYS))
        self.assertEqual(state["overlays"][-1], "ble-adapter")
        digest = state["editor_digest"].split(":")[1]
        self.assertEqual([p.name for p in (ROOT / "static/cps").iterdir() if p.is_dir()], [digest])

    def test_precache_only_names_existing_current_files(self):
        digest = json.loads((ROOT / "data/cps-release.json").read_text())["editor_digest"].split(":")[1]
        worker = (ROOT / "sw.js").read_text()
        entries = json.loads(re.search(r"const PRECACHE = (\[.*?\]);", worker, re.S)[1])
        self.assertTrue(entries)
        for entry in entries:
            path, _, query = entry.partition("?")
            file = ROOT / path
            self.assertTrue(file.is_file(), entry)
            if path.startswith("static/cps/"):
                self.assertTrue(path.startswith(f"static/cps/{digest}/"), entry)
            if query.startswith("v="):
                self.assertEqual(query[2:], hashlib.sha256(file.read_bytes()).hexdigest()[:10], entry)
        for filename in ("rt950-format.js", "rt950-transport.js"):
            self.assertIn(f"static/cps/{digest}/js/codeplug/{filename}", entries)

    def test_offline_zip_executes_the_actual_native_codec_and_file_roundtrip(self):
        spec = importlib.util.spec_from_file_location("offline_editor", ROOT / "tools/offline_zip.py")
        offline = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(offline)
        digest = json.loads((ROOT / "data/cps-release.json").read_text())["editor_digest"].split(":")[1]
        prefix = f"static/cps/{digest}/js/"
        model_key, format_key, files_key = [prefix + p for p in
            ("codeplug/model.js", "codeplug/rt950-format.js", "editor/files.js")]
        keys = [row[0] for row in offline.graph([ROOT / model_key, ROOT / files_key])]
        fixture = base64.b64encode((ROOT / "tests/fixtures/rt950-native-default.bin").read_bytes()).decode()
        with zipfile.ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(set(archive.namelist()), {"LEEME-README.txt", "codeplug-editor-es.html", "codeplug-editor-en.html"})
            for language in ("es", "en"):
                html = archive.read(f"codeplug-editor-{language}.html").decode()
                script = next(s for s in re.findall(r"<script>(.*?)</script>", html, re.S) if "window.__modules" in s)
                starts = list(re.finditer(r"^\{ // (static/[^\n]+)\n", script, re.M))
                blocks = {m[1]: script[m.start():starts[i + 1].start() if i + 1 < len(starts) else len(script)]
                          for i, m in enumerate(starts)}
                self.assertTrue(set(keys).issubset(blocks), language)
                self.assertIn(format_key, blocks)
                self.assertFalse(re.search(r'<script type="module" src="[^"<>]*/(?:editor/app|site)\.js', html), language)
                startup_guard = re.search(r"function rt950Context\(\) \{[^}]+\}", script)[0]
                source = '"use strict"; const $m = window.__modules = {};\n' + "\n".join(blocks[k] for k in keys)
                # Execute code taken from the generated HTML, not imported source modules.
                program = r"""
const assert = require('node:assert/strict'), vm = require('node:vm');
for(const [S, expected] of [[{model:null,conn:null},false],[{model:{rt950:{}},conn:null},true],[{model:{},conn:{radio:{id:'rt950'}}},true]])
 assert.equal(vm.runInNewContext(STARTUP + '\nrt950Context();', {S}), expected);
const context = {window:{}, TextEncoder, TextDecoder, console, setTimeout, clearTimeout, DOMException};
vm.runInNewContext(SOURCE, context);
const model = context.window.__modules[MODEL], format = context.window.__modules[FORMAT], files = context.window.__modules[FILES];
const modes = context.window.__modules[PREFIX + 'codeplug/channelmodes.js'];
const raw = Uint8Array.from(Buffer.from(FIXTURE, 'base64'));
(async()=>{
 const m = model.decode(format.imageFromNative(raw));
 assert.equal(m.vfo.length, 3);
 assert.deepEqual(Buffer.from(format.nativeBytes(model.encode(m))), Buffer.from(raw));
 m.general.radioName = 'XE1POC'; m.modeSettings[6].src = 'XE1POC';
 const c = model.newChannel({number:1,name:'Offline YSF VW',rxHz:446000000,txHz:446000000,power:3});
 modes.setKind(m,c,6); Object.assign(c.params,{dt:3,txDgid:42,rxDgid:21});m.channels.push(c);
 const edited = model.encode(m), saved = files.saveBytes(edited);
 const reopened = await files.openFile('rt950-offline.bin', saved), decoded = model.decode(reopened.image);
 assert.equal(decoded.channels[0].rt950NativeMode,10);assert.equal(decoded.channels[0].params.rxDgid,21);
 assert.equal(decoded.channels[0].params.txDgid,42);assert.equal(decoded.vfo.length,3);
 assert.deepEqual(Buffer.from(format.nativeBytes(reopened.image)),Buffer.from(format.nativeBytes(edited)));
 assert.equal(model.decode(model.encode(model.empty())).channels.length,0);
})().catch(e=>{console.error(e);process.exitCode=1;});
"""
                values = {"SOURCE": source, "MODEL": model_key, "FORMAT": format_key,
                          "FILES": files_key, "PREFIX": prefix, "FIXTURE": fixture, "STARTUP": startup_guard}
                bindings = "\n".join(f"const {key} = {json.dumps(value)};" for key, value in values.items())
                result = subprocess.run(["node"], input=bindings + program, cwd=ROOT, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, f"{language}: {result.stdout} {result.stderr}")


if __name__ == "__main__":
    unittest.main()
