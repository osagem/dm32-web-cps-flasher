#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 lyra XE1POC
"""Keep site editor changes across verified CPS package updates."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BLUETOOTH_PATCH = ROOT / "generator/bluetooth-cps.patch"
BLE_PATCH = ROOT / "generator/ble-adapter.patch"
P25_KEY_ID_PATCH = ROOT / "generator/p25-key-id.patch"
RT950_PATCH = ROOT / "generator/rt950-cps.patch"
RFKV_PATCH = ROOT / "generator/rfkv.patch"
RT10_KEY_PATCH = ROOT / "generator/rt10-keys.patch"
OVERLAYS = ("dm36-bluetooth", "auto-digital", "serial-cable-filters", "p25-key-id-format", "rt950-native-cps-v1", "rt10-talkaround", "rfkv-channel-continuation", "flash-sums-retry", "nxdn-scrambler", "tetra-channels", "keep-radio-quick-keys", "startup-tone", "radio-options", "ble-adapter")
PAGES = ("codeplug/index.html", "en/codeplug/index.html")
CATALOG = re.compile(r'(<script type="application/json" id="i18n">)(.*?)(</script>)', re.S)
ENTRY = re.compile(r'(<script type="module" src="(?:\.\./)+)static/(?:cps/[a-f0-9]{64}/)?js/editor/app\.js(?:\?v=[^"]+)?("></script>)')
MODULE_VERSION = re.compile(r'((?:\.\.?/)[^"\'\n?]+)\?v=[a-f0-9]+')


def strings(language):
    values = json.loads((ROOT / f"generator/i18n/{language}.json").read_text())
    values["editor.ctab.tetra"] = "TETRA"
    values["editor.sig.startup"] = "Power on" if language == "en" else "Tono de encendido"
    values["editor.mode_name.DSTAR"] = "D-STAR"
    values.update(json.loads((ROOT / "generator/strings-radio-options.json").read_text())[language])
    overlay_labels = {"editor.sig.startup", "editor.mode_name.DSTAR", "editor.ctab.tetra", "editor.connection", "editor.keys.p25_id_format", "editor.keys.id_hex", "editor.keys.id_decimal"}
    return {key: value for key, value in values.items() if key in overlay_labels or
            key.startswith(("editor.dm32.", "editor.connection.", "editor.bluetooth.", "editor.ble.", "editor.rt950.", "editor.rt10.", "editor.problem.rt950", "editor.radio_err.no_bluetooth",
                            "editor.radio_err.no_answer_bluetooth", "editor.radio_err.no_answer_ble", "editor.radio_err.bluetooth_radio"))}


def translated(html, language):
    matches = CATALOG.findall(html)
    if len(matches) != 1:
        raise ValueError("Expected one editor translation catalog")
    values = json.loads(matches[0][1])
    values.update(strings(language))
    encoded = json.dumps(values, ensure_ascii=False).replace("<", r"\u003c")
    return CATALOG.sub(lambda m: m[1] + encoded + m[3], html)


def overlay_bytes(stage, patch_path):
    patch = MODULE_VERSION.sub(r"\1", patch_path.read_text())
    if patch_path == RT950_PATCH:
        # Newer editors insert optional DMR network columns after zoneSkip.
        # Match their exact context in either direction without changing the editor.
        views = (stage / "static/js/editor/views.js").read_text()
        if "const receiveOnly = (r)" in views:
            # Preserve the TETRA locks in editors which already include native TMO and DMO.
            patch = (patch.replace("if (!isLowFm(r)) return freq(t)", "if (!isLowFm(r) && !receiveOnly(r)) return freq(t)")
                     .replace("!ownFreqs(r) || isLowFm(r)", "receiveOnly(r) || !ownFreqs(r) || isLowFm(r)")
                     .replace("rxOnlyGet, readOnly: isLowFm", "rxOnlyGet, readOnly: (r) => isLowFm(r) || receiveOnly(r)")
                     .replace("disabled: (r) => keyedRxOnly(r)", "disabled: (r) => receiveOnly(r) || keyedRxOnly(r)")
                     .replace("=> listening(value), follows:", "=> receiveOnly(w) || (listening(value)), follows:")
                     .replace("=> !rt950 && listening(value), follows:", "=> receiveOnly(w) || (!rt950 && listening(value)), follows:"))
        if "channelNetworkColumns(m, t)" in views:
            legacy = " \t\t];\n \t}\n \tcase \"zones\":"
            network = (" \t\t\t// a channel's network, prefix and default talkgroup: only in a codeplug with networks (dmr-networks.md 10)\n"
                       " \t\t\t...(networksShown(m) ? channelNetworkColumns(m, t) : []),\n \t\t];")
            if patch.count(legacy) != 1:
                raise ValueError("Unexpected RT950 channel column context")
            patch = patch.replace(legacy, network)
    return patch.encode()


def apply(stage):
    """Apply to a disposable extracted editor. Refuse upstream drift instead of silently losing behavior."""
    # The enclosing directory is content-addressed. Relative imports need no independently generated query hash,
    # and removing those hashes lets an identical source patch apply to a freshly stamped upstream package.
    for path in (stage / "static/js").rglob("*.js"):
        path.write_text(MODULE_VERSION.sub(r"\1", path.read_text()), newline="\n")
    app = stage / "static/js/editor/app.js"
    # The overlay patches are written against an editor that imports CABLES from the adapter, as the first line, so a package
    # that still defines the list itself gets that import first
    editor = app.read_text()
    if 'import { CABLES }' not in editor:
        cable_list = 'const CABLES = [0x0403, 0x1A86, 0x10C4, 0x067B].map((usbVendorId) => ({ usbVendorId }));'
        if editor.count(cable_list) != 1:
            raise ValueError("Unexpected CPS cable list")
        editor = editor.replace(cable_list + "\n", "")
        editor = 'import { CABLES } from "../flasher/adapter.js";\n' + editor
        app.write_text(editor, newline="\n")
    patches = []
    if 'import { BluetoothStream, bluetoothSupported }' not in app.read_text():
        patches.append(BLUETOOTH_PATCH)
    if '"p25-kid-format"' not in (stage / "static/js/editor/modesview.js").read_text():
        patches.append(P25_KEY_ID_PATCH)
    if 'import { blankNative, imageFromNative }' not in app.read_text():
        patches.append(RT950_PATCH)
    if 'editor.rt10.talkaround' not in app.read_text():
        patches.append(RT10_KEY_PATCH)
    if "export function kvTail(" not in (stage / "static/js/codeplug/kv.js").read_text():
        patches.append(RFKV_PATCH)
    if "SUMS only reports a batch failure" not in (stage / "static/js/codeplug/transport.js").read_text():
        patches.append(ROOT / "generator/sums-retry.patch")
    if "c.kind === nxdnKind.id && kind === SCRAMBLER_KIND" not in (stage / "static/js/codeplug/channelmodes.js").read_text():
        patches.append(ROOT / "generator/nxdn-scrambler.patch")
    if '"TETRA_TMO"' not in (stage / "static/js/codeplug/modes.js").read_text():
        patches.append(ROOT / "generator/tetra-channels.patch")
    if 'import { BleStream, bleSupported }' not in app.read_text():
        patches.append(BLE_PATCH)
    else:
        # A package already carrying the BLE overlay: verify it is the current patch rather than silently keeping
        # a stale one from an earlier generator/ble-adapter.patch when refreshing an existing snapshot.
        env = dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent))
        check = subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--reverse", "--check", "-C1", "-"],
                               input=overlay_bytes(stage, BLE_PATCH), cwd=stage, env=env, capture_output=True)
        if check.returncode:
            raise ValueError("The CPS package's BLE overlay does not match generator/ble-adapter.patch; rebuild from an unoverlaid package")
    for patch_path in patches:
        # Do not let git discover the enclosing site's repository and reinterpret relative paths.
        env = dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent))
        patch = overlay_bytes(stage, patch_path)
        # Hash the same LF module bytes on Windows and on the Pages runner.
        command = ["git", "-c", "core.autocrlf=false", "apply", "-C1"]
        subprocess.run([*command, "--check", "-"], input=patch, cwd=stage, env=env, check=True)
        subprocess.run([*command, "-"], input=patch, cwd=stage, env=env, check=True)
    files = stage / "static/js/editor/files.js"
    js = files.read_text()
    if "const quickStart = 0x7524" not in js:
        anchor = "export function settingsForWrite(file, radio, model, { fromRadio, stockAes }) {"
        if js.count(anchor) != 1:
            raise ValueError("Unexpected CPS settings write path")
        js = js.replace(anchor, anchor + """
	// Side keys live outside RFKV. Preserve the connected radio's recognized
	// assignment unless the editor explicitly changed these slots (RT-10).
	const quickStart = 0x7524, quickEnd = quickStart + 20;
	const layout = radio[quickStart] | (radio[quickStart + 1] << 8);
	const original = model.base?.bytes;
	if (radio.length >= quickEnd && file.length >= quickEnd &&
	    (layout === 0x4b01 || layout === 0x4b02) &&
	    (!original || file.subarray(quickStart, quickEnd).every((x, i) => x === original[quickStart + i])))
		file.set(radio.subarray(quickStart, quickEnd), quickStart);""")
        files.write_text(js, newline="\n")
    shutil.copy(ROOT / "static/js/codeplug/bluetooth.js", stage / "static/js/codeplug/bluetooth.js")
    shutil.copy(ROOT / "static/js/codeplug/ble.js", stage / "static/js/codeplug/ble.js")
    # Use the same paced macOS Web Serial transport as the flasher. Packaged imports use plain paths.
    link = (ROOT / "static/js/flasher/link.js").read_text()
    (stage / "static/js/flasher/link.js").write_text(MODULE_VERSION.sub(r"\1", link), newline="\n")
    shutil.copy(ROOT / "static/js/flasher/adapter.js", stage / "static/js/flasher/adapter.js")
    for module in ("rt950-format.js", "rt950-transport.js"):
        shutil.copy(ROOT / "static/js/codeplug" / module, stage / "static/js/codeplug" / module)
    modes = stage / "static/js/codeplug/modes.js"
    registry = modes.read_text()
    if 'token: "AUTO"' not in registry:
        anchor = '\t{ id: 1, token: "DMR_TRUNK",'
        if anchor not in registry or 'id: 11,' in registry:
            raise ValueError("Unexpected channel mode registry")
        modes.write_text(registry.replace(anchor, '\t{ id: 11, token: "AUTO", short: "AUTO", feature: "AUTO_DIGITAL", module: { ...amKind, id: 11, feature: "AUTO_DIGITAL" } },\n' + anchor, 1), newline="\n")
    if "RT950_ADV_TX" not in (stage / "static/js/codeplug/transport.js").read_text():
        subprocess.run(["git","-c","core.autocrlf=false","apply","-C1","-"],
                       input=(ROOT / "generator/advanced950.patch").read_bytes(), cwd=stage,
                       env=dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent)), check=True)
    if "sigStartup" not in (stage / "static/js/codeplug/kv.js").read_text():
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "-C1", "-"],
                       input=(ROOT / "generator/startup-tone.patch").read_bytes(), cwd=stage,
                       env=dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent)), check=True)
    if "splashSeconds" not in (stage / "static/js/codeplug/kv.js").read_text():
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "-C1", "-"],
                       input=(ROOT / "generator/radio-options.patch").read_bytes(), cwd=stage,
                       env=dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent)), check=True)
    for module in (stage / "static/js").rglob("*.js"):
        module.write_bytes(module.read_bytes().replace(b"\r\n", b"\n"))
    return module_digest(stage / "static/js")


def module_digest(directory):
    digest = hashlib.sha256()
    for path in sorted(directory.rglob("*"), key=lambda p: p.relative_to(directory).parts):
        if path.is_file():
            digest.update(path.relative_to(directory).as_posix().encode() + b"\0")
            digest.update(path.read_bytes() + b"\0")
    return digest.hexdigest()


def refresh_current():
    """Repackage the current editor under its own content digest; preserve the verified source archive digest."""
    page = ROOT / PAGES[0]
    match = ENTRY.search(page.read_text())
    if not match:
        raise ValueError("Missing editor entry")
    old_entry = re.search(r'src="([^"]+)"', match[0])[1].split("?")[0]
    old_modules = (page.parent / old_entry).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="cps-bluetooth-", dir=ROOT) as temporary:
        stage = Path(temporary)
        shutil.copytree(old_modules, stage / "static/js")
        digest = apply(stage)
        destination = ROOT / "static/cps" / digest
        shutil.copytree(stage / "static/js", destination / "js", dirs_exist_ok=True)
    for path in PAGES:
        target = ROOT / path
        html = translated(target.read_text(), "en" if path.startswith("en/") else "es")
        html, count = ENTRY.subn(lambda m: f"{m[1]}static/cps/{digest}/js/editor/app.js?v={digest[:10]}{m[2]}", html)
        if count != 1:
            raise ValueError(f"Missing editor entry in {path}")
        target.write_text(html)
    state_path = ROOT / "data/cps-release.json"
    state = json.loads(state_path.read_text())
    state["editor_digest"] = f"sha256:{digest}"
    state["overlays"] = OVERLAYS
    state_path.write_text(json.dumps(state, indent=2) + "\n")
    for previous in destination.parent.iterdir():
        if previous != destination and previous.is_dir() and re.fullmatch("[0-9a-f]{64}", previous.name):
            shutil.rmtree(previous)
    print(f"Codeplug editor: {digest}")


if __name__ == "__main__":
    refresh_current()
