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
BLE_PATCH = ROOT / "generator/ble-adapter.patch"
P25_KEY_ID_PATCH = ROOT / "generator/p25-key-id.patch"
RFKV_PATCH = ROOT / "generator/rfkv.patch"
OVERLAYS = ("auto-digital", "p25-key-id-format", "rfkv-channel-continuation", "flash-sums-retry", "nxdn-scrambler", "startup-tone", "radio-options", "ble-adapter")
PAGES = ("en/codeplug/index.html",)
CATALOG = re.compile(r'(<script type="application/json" id="i18n">)(.*?)(</script>)', re.S)
ENTRY = re.compile(r'(<script type="module" src="(?:\.\./)+)static/(?:cps/[a-f0-9]{64}/)?js/editor/app\.js(?:\?v=[^"]+)?("></script>)')
MODULE_VERSION = re.compile(r'((?:\.\.?/)[^"\'\n?]+)\?v=[a-f0-9]+')


RETIRED_KEY = re.compile(
    r"^(?:editor\.(?:rt950|rt10|bluetooth)\..*|editor\.connection\.bluetooth|editor\.dm32\.lock(?:Help)?|"
    r"editor\.format\.tyt-.*|editor\.err\.foreign_rdt|"
    r"editor\.problem\.rt950|flash\.(?:rt950pro|md9600|uv390|db25d|phase2|dm36)\..*)$"
)
STRING_UPDATES = {
    "editor.err.unknown_file": "{name} is not a file the codeplug editor can open. It opens DM-32UV codeplug "
                              "files and radio backups, YAML, CSV and the editor's own export formats.",
    "report.describe_hint": "For example: wrote the codeplug to a DM-32UV over the programming cable; it stopped at 40%.",
}


def prune_strings(values):
    """Drop translations of retired models and keep DM32-only wording."""
    out = {key: value for key, value in values.items() if not RETIRED_KEY.match(key)}
    for key, value in STRING_UPDATES.items():
        if key in out:
            out[key] = value
    return out


def strings(language):
    values = json.loads((ROOT / f"generator/i18n/{language}.json").read_text())
    values["editor.sig.startup"] = "Power on" if language == "en" else "Tono de encendido"
    values["editor.mode_name.DSTAR"] = "D-STAR"
    values.update(json.loads((ROOT / "generator/strings-radio-options.json").read_text())[language])
    overlay_labels = {"editor.sig.startup", "editor.mode_name.DSTAR", "editor.connection", "editor.keys.p25_id_format", "editor.keys.id_hex", "editor.keys.id_decimal"}
    return {key: value for key, value in values.items() if key in overlay_labels or
            key.startswith(("editor.dm32.", "editor.connection.", "editor.ble.", "editor.radio_err.no_bluetooth",
                            "editor.radio_err.no_answer_ble"))}


def translated(html, language):
    matches = CATALOG.findall(html)
    if len(matches) != 1:
        raise ValueError("Expected one editor translation catalog")
    values = json.loads(matches[0][1])
    values.update(strings(language))
    values = prune_strings(values)
    encoded = json.dumps(values, ensure_ascii=False).replace("<", r"\u003c")
    return CATALOG.sub(lambda m: m[1] + encoded + m[3], html)


def overlay_bytes(stage, patch_path):
    return MODULE_VERSION.sub(r"\1", patch_path.read_text()).encode()


RETIRED_FILES = (
    "static/js/codeplug/rt950-format.js",
    "static/js/codeplug/rt950-transport.js",
    "static/js/codeplug/stock_tyt.js",
    "static/js/codeplug/bluetooth.js",
)
IMPORT = re.compile(r'(?:\bfrom\s+|\bimport\s*\(?\s*)["\'](\.{1,2}/[^"\']+\.js)(?:\?[^"\']*)?["\']')


def replace_once(text, pairs, where):
    for old, new in pairs:
        if old not in text:
            raise ValueError(f"DM32-only editor sanitizer: unexpected {where} source; missing {old[:90]!r}")
        text = text.replace(old, new, 1)
    return text


def _rewrite(stage, name, marker, transform):
    path = stage / name
    if not path.is_file():
        raise ValueError(f"DM32-only editor sanitizer: missing {name}")
    text = path.read_text(encoding="utf-8")
    if marker in text:
        text = transform(text)
        path.write_text(text, newline="\n")


def _sanitize_detect(text):
    # Newer upstream packages no longer carry the RT-950 import: drop either form.
    text = text.replace('import { isRt950Image } from "./rt950-format.js";\n', "")
    text = text.replace('import { STOCK, stockBytes, stockEvidence, stockDmrId, RDT_MD380, RDT_UV380 } from "./stock_tyt.js";\n', "")
    text = re.sub(r"// What layout a codeplug image or SPI flash dump holds \(docs/spec/codeplug-stock-tyt\.md 2\): the open-firmware layout\n"
                  r"// \(open-firmware-cps\.md 7\), a stock TYT-family codeplug, a stock DM-32UV one \(dm32-stock-codeplug\.md 3\), nothing\n",
                  "// What layout a codeplug image or SPI flash dump holds: the open-firmware layout (open-firmware-cps.md 7),\n"
                  "// a stock DM-32UV one (dm32-stock-codeplug.md 3), nothing\n", text, count=1)
    text = re.sub(r"const NAMES = \{.*?\n\};",
                  'const NAMES = {\n\t[DM32_STOCK]: "Stock Baofeng DM-32UV codeplug",\n\tunknown: "Unknown codeplug layout",\n};',
                  text, count=1, flags=re.S)
    start = text.index("// {layout:")
    text = text[:start] + '''// {layout: "openfw" | DM32_STOCK | "unknown", good, bad}
export function classify(bytes) {
\tconst ev = openfwEvidence(bytes);
\tconst st = dm32Evidence(bytes);
\tconst stock = st.good && st.bad * 4 <= st.good ? { layout: DM32_STOCK, ...st } : null;
\tif (ev.good && ev.bad * 4 <= ev.good) return { layout: "openfw", ...ev };
\treturn stock || { layout: ev.good || ev.bad ? "unknown" : "blank", ...ev };
}
'''
    if re.search(r"rt950|stock_tyt|RDT_|tyt-", text, re.I):
        raise ValueError("detect.js still mentions a retired model")
    return text

def _sanitize_model(text):
    text = replace_once(text, [
        ('import { isRt950Image, decodeRt950Image, encodeRt950Model, rt950Problems, configureRt950Model } from "./rt950-format.js";\n', ""),
        ("configureRt950Model({ empty, newChannel, newContact, numberAll, refNumber, encode, decode });\n\n", ""),
        ('\tif (isRt950Image(image.bytes)) return decodeRt950Image(image);\n', ""),
        ("\tif (m.rt950) return encodeRt950Model(m);\n", ""),
        ("(m.rt950 ? 10 : LIMITS.radioName)", "LIMITS.radioName"),
        ('\tif (m.rt950 || String(features || "").split(",").includes("RT950_CPS")) {\n'
         "\t\tout.push(...rt950Problems(m));\n"
         "\t\treturn out; // Native records have their own capacity, not the common KV area.\n"
         "\t}\n", ""),
    ], "model.js")
    if re.search(r"rt950|Rt950|RT950", text):
        raise ValueError("model.js still mentions RT-950")
    return text


def _sanitize_transport(text):
    text = replace_once(text, [
        ('import { Rt950Protocol, RT950_RADIO } from "./rt950-transport.js";\n', ""),
        ('import { isRt950Image, keepRt950Identity } from "./rt950-format.js";\n', ""),
        ("\tif (isRt950Image(want.bytes)) return keepRt950Identity(want, have);\n", ""),
        ('const radio = (p.board === "RT950" && String(p.features || "").split(",").includes("RT950_CPS") ? RT950_RADIO : null) || radios.find(',
         "const radio = radios.find("),
        ('\t\tif (radio.id === "rt950" && features.includes("RT950_CPS")) {\n'
         '\t\t\tthis.rt950 ??= new Rt950Protocol(this.link, features.includes("RT950_ADV_RX"), features.includes("RT950_ADV_TX"));\n'
         "\t\t\tawait this.rt950.info();\n"
         "\t\t\tthis.fast = null; this.flash = null; this.compact = false; this.colorSplash = false;\n"
         "\t\t\treturn { radio, probe: p };\n"
         "\t\t}\n"
         "\t\tthis.rt950 = null;\n", ""),
        ('\t\tif (this.rt950) {\n'
         "\t\t\tconst before = this.rt950.moved;\n"
         "\t\t\tconst image = await this.rt950.read({ progress, signal });\n"
         "\t\t\tthis.moved += this.rt950.moved - before;\n"
         "\t\t\treturn image;\n"
         "\t\t}\n", ""),
        ("\t\tif (this.rt950) return CodeplugImage.blank();\n", ""),
        ('\t\tif (!this.rt950 && isRt950Image(want.bytes)) throw new Error("RT-950 Pro files can only be written to compatible RT-950 Pro firmware.");\n'
         "\t\tif (this.rt950) {\n"
         '\t\t\tif (iddb) throw new Error("RT-950 Pro: downloadable ID databases are not supported.");\n'
         "\t\t\treturn this.rt950.plan(want, have);\n"
         "\t\t}\n", ""),
        ("if (!this.fast?.kvTags || this.rt950 || this.fl?.readPin)", "if (!this.fast?.kvTags || this.fl?.readPin)"),
        ("if (!this.fast?.kvTags || this.rt950 || this.fl?.readPin)", "if (!this.fast?.kvTags || this.fl?.readPin)"),
        ('\t\tif (this.rt950) return { region: "ours", pending: false };\n', ""),
        ("\t\tif (this.rt950) return true;\n", ""),
        ('\t\tif (!this.rt950 && isRt950Image(want.bytes)) throw new Error("RT-950 Pro files can only be written to compatible RT-950 Pro firmware.");\n'
         "\t\tif (this.rt950) return this.rt950.write(want, have, { iddb, progress, signal });\n", ""),
        ("\t\tif (this.rt950) return this.rt950.verify(want, plan, { progress });\n", ""),
        ("\t\tif (this.rt950) return this.rt950.finish();\n", ""),
    ], "transport.js")
    text = text.replace('if (this.bluetooth && radio.id !== "dm36" && !this.stream?.isBleAdapter)',
                        "if (this.bluetooth && !this.stream?.isBleAdapter)")
    if re.search(r"rt950|Rt950|RT950", text):
        raise ValueError("transport.js still mentions RT-950")
    return text


def _sanitize_files(text):
    text = text.replace('import { isRt950Image, imageFromNative } from "../codeplug/rt950-format.js";\n', "")
    text = text.replace('import { importStock, STOCK, RDT_MD380 } from "../codeplug/stock_tyt.js";\n', "")
    text = text.replace("// stock TYT-family codeplug, docs/spec/codeplug-stock-tyt.md, or a stock DM-32UV one, dm32-stock-codeplug.md) is\n"
                        "// converted, or reported as foreign.\n",
                        "// stock DM-32UV codeplug, dm32-stock-codeplug.md) is converted, or reported as foreign.\n")
    text = text.replace('//   {kind: "foreign", format, board}: a layout the editor can\'t read ("tyt-uv380-rdt" or "unknown")',
                        '//   {kind: "foreign", format, board}: a layout the editor can\'t read ("unknown")')
    text = text.replace('if ((!board || board === "dm32" || board === "dm36") && bytes.length === 0x1000000 && firmwareKind !== "stock" && !offerStockAes) {',
                        'if ((!board || board === "dm32") && bytes.length === 0x1000000 && firmwareKind !== "stock" && !offerStockAes) {')
    text = text.replace('bytes.subarray(0x700000, board === "dm36" ? 0xE00000 : 0xF00000)',
                        'bytes.subarray(0x700000, 0xF00000)')
    text = text.replace('\tif (board === "dm36" && firmwareKind === "stock") return { kind: "foreign", format: "unknown", board };\n', "")
    old_stock = ('\tif (STOCK[layout] || layout === DM32_STOCK) {\n'
                 '\t\tconst model = empty();\n'
                 '\t\tconst { counts, notes, stockAes } = STOCK[layout] ? importStock(model, bytes, layout) : importDm32(model, bytes, { offerStockAes });\n'
                 '\t\treturn { kind: "converted", from: layout, model, image: encode(model), counts, notes, stockAes, board };\n'
                 '\t}\n')
    new_stock = ('\tif (layout === DM32_STOCK) {\n'
                 '\t\tconst model = empty();\n'
                 '\t\tconst { counts, notes, stockAes } = importDm32(model, bytes, { offerStockAes });\n'
                 '\t\treturn { kind: "converted", from: layout, model, image: encode(model), counts, notes, stockAes, board };\n'
                 '\t}\n')
    text = text.replace(old_stock, new_stock)
    text = text.replace('(board === "dm32" || board === "dm36") && data.addr === 0 && data.data.length === 0x1000000',
                        'board === "dm32" && data.addr === 0 && data.data.length === 0x1000000')
    text = text.replace("\t// a codeplug image (0x120000), the USB network codeplug.bin (0xAEE60), a whole data flash dump, or a TYT MD-380\n"
                        "\t// CPS file or memory image\n",
                        "\t// a codeplug image (0x120000), the USB network codeplug.bin (0xAEE60) or a whole data flash dump\n")
    text = text.replace('\tif (bytes.length === RDT_MD380 || bytes.length === 0x40000) {\n'
                        '\t\tconst f = fromBytes(bytes);\n'
                        '\t\tif (f.kind === "converted") return f;\n'
                        '\t}\n', "")
    # Keep the DM32 side-key/quick-key preservation in write planning (older packages carried it in files.js).
    if "quickStart" not in text:
        anchor = "export function settingsForWrite(file, radio, model, { fromRadio, stockAes }) {\n"
        if anchor not in text:
            raise ValueError("editor/files.js: unexpected settingsForWrite layout")
        block = (anchor +
                 "\t// Side keys live outside RFKV. Preserve the connected radio's recognized\n"
                 "\t// assignment unless the editor explicitly changed these slots.\n"
                 "\tconst quickStart = 0x7524, quickEnd = quickStart + 20;\n"
                 "\tconst layout = radio[quickStart] | (radio[quickStart + 1] << 8);\n"
                 "\tconst original = model.base?.bytes;\n"
                 "\tif (radio.length >= quickEnd && file.length >= quickEnd &&\n"
                 "\t    (layout === 0x4b01 || layout === 0x4b02) &&\n"
                 "\t    (!original || file.subarray(quickStart, quickEnd).every((x, i) => x === original[quickStart + i])))\n"
                 "\t\tfile.set(radio.subarray(quickStart, quickEnd), quickStart);\n")
        text = text.replace(anchor, block, 1)
    # Keep the DM32 side-key/quick-key preservation in write planning (older packages carried it in files.js).
    if "quickStart" not in text:
        anchor = "export function settingsForWrite(file, radio, model, { fromRadio, stockAes }) {\n"
        if anchor not in text:
            raise ValueError("editor/files.js: unexpected settingsForWrite layout")
        block = (anchor +
                 "\t// Side keys live outside RFKV. Preserve the connected radio's recognized\n"
                 "\t// assignment unless the editor explicitly changed these slots.\n"
                 "\tconst quickStart = 0x7524, quickEnd = quickStart + 20;\n"
                 "\tconst layout = radio[quickStart] | (radio[quickStart + 1] << 8);\n"
                 "\tconst original = model.base?.bytes;\n"
                 "\tif (radio.length >= quickEnd && file.length >= quickEnd &&\n"
                 "\t    (layout === 0x4b01 || layout === 0x4b02) &&\n"
                 "\t    (!original || file.subarray(quickStart, quickEnd).every((x, i) => x === original[quickStart + i])))\n"
                 "\t\tfile.set(radio.subarray(quickStart, quickEnd), quickStart);\n")
        text = text.replace(anchor, block, 1)
    # Older packages also carried RT-950 helpers in files.js
    if "function rt950Context()" in text:
        text = replace_once(text, [
            ("function rt950Context() { return !!S.model?.rt950 || S.conn?.radio?.id === \"rt950\"; }\n"
             "function tableMax(tab) { return rt950Context() ? ({channels:990,contacts:990,zones:10}[tab] ?? TABLE_MAX[tab]) : TABLE_MAX[tab]; }\n\n", ""),
            ('load(rt950Context() ? decode(imageFromNative(blankNative())) : empty(), rt950Context() ? "rt950-codeplug" : "codeplug");',
             'load(empty(), "codeplug");'),
        ], "editor/files.js")
    if re.search(r"rt950|Rt950|RT950|dm36|DM-36|stock_tyt|RDT_|tyt-|STOCK\[", text):
        raise ValueError("editor/files.js still mentions a retired model")
    return text

def _sanitize_app(text):
    text = replace_once(text, [
        ('import { blankNative, imageFromNative } from "../codeplug/rt950-format.js";\n', ""),
        ("function rt950Context() { return !!S.model?.rt950 || S.conn?.radio?.id === \"rt950\"; }\n"
         "function tableMax(tab) { return rt950Context() ? ({channels:990,contacts:990,zones:10}[tab] ?? TABLE_MAX[tab]) : TABLE_MAX[tab]; }\n\n"
         "function features() {\n"
         "\treturn S.conn ? S.conn.probe?.features ?? \"\" : S.model.rt950 ? \"RT950_CPS,FM,DMR,M17,P25,YSF,DSTAR,AM_RX,RT950_ADV_RX,RT950_ADV_TX\" : null;\n"
         "}\n",
         "function features() {\n\treturn S.conn ? S.conn.probe?.features ?? \"\" : null;\n}\n"),
        ('\ttabs.replaceChildren(...TABS.filter((k) => (!rt950Context() || !["rxLists", "dtmfContacts", "aprs", "systems", "iddb"].includes(k) || S.model[k]?.length) && (k !== "systems" || systemsShown(S.model, features()))).map((k) => {',
         '\ttabs.replaceChildren(...TABS.filter((k) => k !== "systems" || systemsShown(S.model, features())).map((k) => {'),
    ], "editor/app.js")
    # The toolbar Save menu was RT-950 aware.
    text = replace_once(text, [
        ('\t\t\t...(!rt950Context() ? [button(t("clone.export"), () => cloneDialog(false)), button(t("clone.import"), () => cloneDialog(true)), button(t("editor.save.tftp"), () => saveFile("tftp"))] : []),\n',
         '\t\t\tbutton(t("clone.export"), () => cloneDialog(false)), button(t("clone.import"), () => cloneDialog(true)), button(t("editor.save.tftp"), () => saveFile("tftp")),\n'),
    ], "editor/app.js toolbar")
    text = text.replace("tableMax(tab)", "TABLE_MAX[tab]")
    # Remove the RT-950 radio form branch.
    start = text.index("\tif (rt950Context()) {")
    end = text.index("\t// the boot screen as the radio shows it", start)
    text = text[:start] + text[end:]
    # Remove the RT-10 side-key settings.
    start = text.index('\tconst rt10Keys = S.conn?.radio?.id === "rt10"')
    end = text.index("\t\t}) : [];\n", start) + len("\t\t}) : [];\n")
    text = text[:start] + text[end:]
    text = replace_once(text, [
        ('\t\t\t...(rt10Keys.length ? [section(t("editor.rt10.talkaround"), ...rt10Keys)] : []),\n', ""),
        ("\tif (kind !== \"tftp\" && !S.model.rt950) {", "\tif (kind !== \"tftp\") {"),
        ('load(rt950Context() ? decode(imageFromNative(blankNative())) : empty(), rt950Context() ? "rt950-codeplug" : "codeplug");',
         'load(empty(), "codeplug");'),
        ('load(rt950Context() ? decode(imageFromNative(blankNative())) : empty(), rt950Context() ? "rt950-codeplug" : "codeplug");',
         'load(empty(), "codeplug");'),
    ], "editor/app.js tail")
    if re.search(r"rt950|Rt950|RT950|rt10|RT10|tableMax|blankNative", text):
        raise ValueError("editor/app.js still mentions a retired model")
    return text


def _sanitize_views(text):
    text = replace_once(text, [
        ('if (!err && !m.rt950 && ownFreqs(r) && listenBand(r.rxHz)) {',
         "if (!err && ownFreqs(r) && listenBand(r.rxHz)) {"),
        ('const monitors = {11:"NXDN48",12:"NXDN96",13:"P25T P1/P2",14:"DMR Tier III",15:"TETRA TMO",16:"TETRA DMO"};\n'
         'const advancedTx = features => features == null || String(features).split(",").includes("RT950_ADV_TX");\n'
         "const monitor = (r) => !r?.kind && r?.mode === \"dmr\" && Object.hasOwn(monitors, r.rt950NativeMode);\n"
         "const modeText = (r, t) => {\n"
         "\tif (monitor(r)) return monitors[r.rt950NativeMode];\n"
         "\tconst band = listenBand(r.rxHz);\n"
         '\tif (isLowFm(r)) return "FM";\n'
         "\tif (r.kind === 5 && [2,3].includes(r.rt950NativeMode)) return r.rt950NativeMode === 2 ? \"USB\" : \"LSB\";\n"
         "\tif (r.kind === 6 && r.rt950NativeMode != null) return r.params?.dt === 3 ? \"YSF VW\" : \"YSF DN\";\n"
         "\tif (r.kind) return kindText(r.kind, t);\n"
         '\tif (r.mode === "dmr") return "DMR";\n'
         '\treturn band ? t(`editor.mode.${band}`) : "FM";\n'
         "};\n",
         "const modeText = (r, t) => {\n"
         "\tconst band = listenBand(r.rxHz);\n"
         '\tif (isLowFm(r)) return "FM";\n'
         "\tif (r.kind) return kindText(r.kind, t);\n"
         '\tif (r.mode === "dmr") return "DMR";\n'
         '\treturn band ? t(`editor.mode.${band}`) : "FM";\n'
         "};\n"),
    ], "editor/views.js header")
    # Replace the RT-950 aware mode column with the DM32 column.
    start = text.index("function modeColumn(m, t, features) {")
    end = text.index("\nconst kindMod =", start)
    text = text[:start] + '''function modeColumn(m, t, features) {
\tconst kinds = offeredKinds(m, features);
\treturn {
\t\toptions: (r) => {
\t\t\tconst out = [["fm", "FM"], ["dmr", "DMR"], ...kinds.map((k) => [`k${k.id}`, kindText(k.id, t)])];
\t\t\tif (r?.kind && !kinds.some((k) => k.id === r.kind)) out.push([`k${r.kind}`, kindText(r.kind, t)]);
\t\t\treturn out;
\t\t},
\t\tget: (r) => r.kind ? `k${r.kind}` : r.mode,
\t\tset: (r, v) => {
\t\t\tif (v === (r.kind ? `k${r.kind}` : r.mode)) return;
\t\t\tif (v.startsWith("k")) setKind(m, r, Number(v.slice(1)));
\t\t\telse setKind(m, r, 0, v);
\t\t},
\t};
}''' + text[end:]
    text = replace_once(text, [
        ('const recordField = (r, key) => monitor(r) ? (key === "dmrId" || (r.rt950NativeMode === 14 && key === "colorCode")) : !r.kind || !!kindMod(r)?.recordFields?.includes(key);',
         "const recordField = (r, key) => !r.kind || !!kindMod(r)?.recordFields?.includes(key);"),
        ("\tif (monitor(r) && (r.rt950NativeMode>=15 || !advancedTx(features))) return;\n", ""),
    ], "editor/views.js monitor")
    # Remove the RT-950 power options helper.
    start = text.index("function rt950PowerOptions(t, r) {")
    end = text.index("\nfunction refOptions(", start)
    text = text[:start] + text[end:]
    text = replace_once(text, [
        ('\tif (table !== "channels" || rows.length === 0 || m.rt950 || String(opts.features || "").includes("RT950_CPS")) return out;',
         '\tif (table !== "channels" || rows.length === 0) return out;'),
        ('\tconst rt950 = !!m.rt950 || String(features || "").includes("RT950_CPS");\n', ""),
        ('\t\t\tcol("power", "editor.col.power", "select", pick, { options: (r) => rt950 ? rt950PowerOptions(t, r) : powerOptions(t), ...(rt950 ? { get:r=>r.power>=9?9:r.power>=6?6:3 } : {}) }),',
         '\t\t\tcol("power", "editor.col.power", "select", pick, { options: () => powerOptions(t) }),'),
        ('\t\t\t...(rt950 ? [] : [only("dmr", col("rxList", "editor.col.rx_list", "select", pick, { options: () => refOptions(m.rxLists, t), format: (v) => refLabel(v, t), sortValue: (r) => refLabel(r.rxList, t) }))]),',
         '\t\t\tonly("dmr", col("rxList", "editor.col.rx_list", "select", pick, { options: () => refOptions(m.rxLists, t), format: (v) => refLabel(v, t), sortValue: (r) => refLabel(r.rxList, t) })),'),
        ('\t\t\t\t...col("rxOnly", "editor.col.rx_only", "bool", bool), get: rxOnlyGet, readOnly: (r) => isLowFm(r) || receiveOnly(r) || (monitor(r) && (r.rt950NativeMode>=15 || !advancedTx(features))),',
         '\t\t\t\t...col("rxOnly", "editor.col.rx_only", "bool", bool), get: rxOnlyGet, readOnly: (r) => isLowFm(r) || receiveOnly(r),'),
        ('\t\t\trt950 ? col("allSkip", "editor.rt950.skip", "bool", (r,k,v)=>{r.allSkip=r.zoneSkip=!!v;}) : col("zoneSkip", "editor.col.zone_skip", "bool", bool),',
         '\t\t\tcol("zoneSkip", "editor.col.zone_skip", "bool", bool),'),
        ('\t\t\tcol("type", "editor.col.call_type", "select", pick, { options: () => [["group", t("editor.call.group")], ["private", t("editor.call.private")], ...(rt950 ? [] : [["all", t("editor.call.all")]])] }),',
         '\t\t\tcol("type", "editor.col.call_type", "select", pick, { options: () => [["group", t("editor.call.group")], ["private", t("editor.call.private")], ["all", t("editor.call.all")]] }),'),
    ], "editor/views.js columns")
    # Channel form: drop RT-950 branches and native fields.
    text = replace_once(text, [
        ('\tconst rt950 = !!m.rt950 || String(features || "").split(",").includes("RT950_CPS");\n', ""),
        ('\t\t\tif (rt950 && (spec.ciphers || ["aes", "keyId", "narrow", "dest", "rpt1", "rpt2"].includes(spec.key) && k.id !== 7)) continue;\n'
         '\t\t\tif (rt950 && ((k.id === 2 && spec.key === "squelch") || (k.id === 9 && spec.key === "ur"))) continue;\n'
         '\t\t\tif (rt950 && k.id === 6 && ["rxDgid","txDgid"].includes(spec.key)) spec = { ...spec, max: 99 };\n'
         '\t\t\tif (rt950 && k.id === 6 && spec.key === "dt") spec = { ...spec, options: () => [[2, "editor.ysf.dt_dn"], [3, "editor.ysf.dt_vw"]] };\n', ""),
        ('\t\tsel("power", "editor.col.power", (r) => rt950 ? rt950PowerOptions(t, r) : powerOptions(t), rt950 ? {get:r=>r.power>=9?9:r.power>=6?6:3,help:t("editor.rt950.power_help")} : {}),',
         '\t\tsel("power", "editor.col.power", () => powerOptions(t)),'),
        ('\t\t{ type: "pair", key: "freqs", show: ownFreqs, disabled: (w, value) => !rt950 && listening(value),',
         '\t\t{ type: "pair", key: "freqs", show: ownFreqs, disabled: (w, value) => listening(value),'),
        ('disabled: (w, value) => receiveOnly(w) || (!rt950 && listening(value)), follows: "rxHz"',
         'disabled: (w, value) => receiveOnly(w) || listening(value), follows: "rxHz"'),
        ('\t\t{ ...chk("rxOnly", "editor.col.rx_only"), implied: rt950 ? () => false : listening, disabled: (r) => receiveOnly(r) || keyedRxOnly(r) || (monitor(r) && (r.rt950NativeMode>=15 || !advancedTx(features))), get: rxOnlyGet, set: (r,v) => rxOnlySet(r,v,features) },',
         '\t\t{ ...chk("rxOnly", "editor.col.rx_only"), implied: listening, disabled: (r) => receiveOnly(r) || keyedRxOnly(r), get: rxOnlyGet, set: (r,v) => rxOnlySet(r,v,features) },'),
    ], "editor/views.js form")
    start = text.index("\tif (!rt950) return fields;")
    end = text.index("\n}\n\nconst aliasOptions", start)
    text = text[:start] + "\treturn fields;" + text[end:]
    if re.search(r"rt950|Rt950|RT950|monitor\(|advancedTx|rt10|RT10", text):
        raise ValueError("editor/views.js still mentions a retired model")
    return text


def _sanitize_channeltabs(text):
    text = replace_once(text, [
        ('\t{ id: "tetra", kinds: [12, 13] },\n', ""),
        ('\t{ id: "other", other: true },\t// AM, DMR Tier III, dPMR: every column on All, the rest in the channel\'s form',
         '\t{ id: "other", other: true },\t// AM, DMR Tier III, dPMR: every column on All, the rest in the channel\'s form'),
        ("\t\tif (x.id === \"tetra\" && (m.rt950 || !radioRuns(features, x.kinds[0])))\n"
         "\t\t\treturn m.channels.some((c) => inTab(x, c));\n", ""),
        ('\tcase "tetra": return pick("number", "name", "mode", "rxHz", "rxOnly");\n', ""),
    ], "editor/channeltabs.js")
    if re.search(r"tetra|rt950", text, re.I):
        raise ValueError("editor/channeltabs.js still mentions a retired model")
    return text


def _sanitize_modesview(text):
    text = replace_once(text, [
        ('\t\tconst rows = st.fields.filter((spec) => !(m.rt950 || String(features || "").includes("RT950_CPS")) || k.id !== 6 || spec.key === "src").map((spec) => {',
         "\t\tconst rows = st.fields.map((spec) => {"),
    ], "editor/modesview.js")
    if re.search(r"rt950|Rt950|RT950", text):
        raise ValueError("editor/modesview.js still mentions RT-950")
    return text


def _sanitize_channelmodes(text):
    text = replace_once(text, [
        ("\tif (m.rt950 && kind === 6) c.params.dt = 2;\n", ""),
    ], "codeplug/channelmodes.js")
    return text


def _sanitize_bluetooth_app(text):
    """Drop the retired DM36 classic Bluetooth transport from an upstream editor with the BLE patch applied."""
    text = replace_once(text, [
        ('import { BluetoothStream, bluetoothSupported } from "../codeplug/bluetooth.js";\n', ""),
        ('\t\t\tif (value === "bluetooth") say(t(bluetoothSupported() ? "editor.bluetooth.help" : "editor.radio_err.no_bluetooth"), "info");\n', ""),
        ('\t\th("option", { value: "bluetooth", selected: S.connection === "bluetooth" }, t("editor.connection.bluetooth")),\n', ""),
        ('\t} else if (S.connection === "bluetooth") {\n'
         "\t\tif (!bluetoothSupported()) throw new TransportError(\"no_bluetooth\");\n"
         "\t\tstream = await BluetoothStream.request();\n"
         "\t\tbluetooth = true;\n", ""),
        ('\t\t(S.conn.transport?.stream?.isBleAdapter ? " · BLE" : S.conn.bluetooth ? " · Bluetooth" : "") : "";',
         '\t\t(S.conn.transport?.stream?.isBleAdapter ? " · BLE" : "") : "";'),
        ('\t\t\tS.conn?.bluetooth ? button(t(S.conn.transport?.stream?.isBleAdapter ? "editor.ble.disconnect" : "editor.bluetooth.disconnect"), () => exclusive(dropConnection), { quiet: true }) : null),',
         '\t\t\tS.conn?.transport?.stream?.isBleAdapter ? button(t("editor.ble.disconnect"), () => exclusive(dropConnection), { quiet: true }) : null),'),
        ("\t\treturn t(S.connection === \"ble\" ? \"editor.radio_err.no_answer_ble\"\n"
         "\t\t\t: S.connection === \"bluetooth\" ? \"editor.radio_err.no_answer_bluetooth\" : \"editor.radio_err.no_answer\");\n",
         "\t\treturn t(S.connection === \"ble\" ? \"editor.radio_err.no_answer_ble\" : \"editor.radio_err.no_answer\");\n"),
        ("\tif (S.connection === \"bluetooth\" && [\"NetworkError\", \"InvalidStateError\"].includes(e?.name)) {\n"
         "\t\treturn `${t(\"editor.bluetooth.lost\")} (${e.message})`;\n"
         "\t}\n"
         "\tif (S.connection === \"bluetooth\" && [\"NotAllowedError\", \"SecurityError\"].includes(e?.name)) {\n"
         "\t\treturn `${t(\"editor.bluetooth.denied\")} (${e.message})`;\n"
         "\t}\n", ""),
        ('\tif (c.bluetooth) body.push(h("p", {}, t(S.connection === "ble" ? "editor.ble.firmware" : "editor.bluetooth.firmware_cable")));',
         '\tif (c.bluetooth) body.push(h("p", {}, t("editor.ble.firmware")));'),
        ('transport: c.transport.stream?.isBleAdapter ? "ble" : c.bluetooth ? "bluetooth" : c.cable ? "cable" : "usb",',
         'transport: c.transport.stream?.isBleAdapter ? "ble" : c.cable ? "cable" : "usb",'),
        ("\tif (!serialSupported() && !bluetoothSupported() && !bleSupported() && !S.sim) say(t(\"editor.no_serial\"), \"info\");",
         "\tif (!serialSupported() && !bleSupported() && !S.sim) say(t(\"editor.no_serial\"), \"info\");"),
    ], "editor/app.js Bluetooth")
    if re.search(r"BluetoothStream|bluetoothSupported|editor\.bluetooth\.", text):
        raise ValueError("editor/app.js still mentions the retired classic Bluetooth transport")
    return text


def _sanitize_bluetooth_transport(text):
    text = text.replace("// ET25 replies use small notifications. Bound legacy replies below the radio's decoded-stream queue.",
                        "// BLE adapter replies use small notifications. Bound replies below the radio's decoded-stream queue.")
    return text


def _sanitize_modes(text):
    """Drop the TETRA kinds from the DM32-only channel mode registry; keep dPMR (kind 10)."""
    text = re.sub(r"// id, the C token, the short name the radio shows, the feature that runs it, its module\n"
                  r"const tetraKind = \(id, token, short\) => \(\{.*?\n\}\);\n\n", "", text, count=1, flags=re.S)
    text = text.replace("\ttetraKind(12, \"TETRA_TMO\", \"TETRA TMO\"),\n", "")
    text = text.replace("\ttetraKind(13, \"TETRA_DMO\", \"TETRA DMO\"),\n", "")
    if re.search(r"TETRA|tetra", text):
        raise ValueError("codeplug/modes.js still mentions a retired mode")
    if 'token: "DPMR"' not in text:
        raise ValueError("codeplug/modes.js lost the DM32 dPMR mode")
    return text


def _sanitize_csv(text):
    # Keep the DM32's dPMR mode (kind 10); drop only the TETRA entries.
    old_words = 'const MODE_WORDS = { fm: 0, dmr: 0, analog: 0, digital: 0, nxdn: 4, ysf: 6, c4fm: 6, fusion: 6, "system fusion": 6, "yaesu system fusion": 6, dpmr: 10, tetra: 12, "tetra tmo": 12, "tetra dmo": 13, tmo: 12, dmo: 13, p25: 2, p25t: 3, t3: 1, am: 5, m17: 7, "d-star": 9, dstar: 9 };'
    new_words = 'const MODE_WORDS = { fm: 0, dmr: 0, analog: 0, digital: 0, nxdn: 4, ysf: 6, c4fm: 6, fusion: 6, "system fusion": 6, "yaesu system fusion": 6, dpmr: 10, p25: 2, p25t: 3, t3: 1, am: 5, m17: 7, "d-star": 9, dstar: 9 };'
    old_allowed = 'const MODE_ALLOWED = "FM, DMR, NXDN, NXDN Scrambler, dPMR, YSF, P25, P25T, T3, AM, M17, D-STAR, TETRA TMO, TETRA DMO";'
    new_allowed = 'const MODE_ALLOWED = "FM, DMR, NXDN, NXDN Scrambler, dPMR, YSF, P25, P25T, T3, AM, M17, D-STAR";'
    if old_words in text:
        text = text.replace(old_words, new_words, 1)
    elif new_words not in text:
        raise ValueError("DM32-only editor sanitizer: unexpected codeplug/csv.js mode table")
    if old_allowed in text:
        text = text.replace(old_allowed, new_allowed, 1)
    elif new_allowed not in text:
        raise ValueError("DM32-only editor sanitizer: unexpected codeplug/csv.js allowed modes")
    if re.search(r"tetra|TETRA", text):
        raise ValueError("codeplug/csv.js still mentions a retired mode")
    return text


def _sanitize_records(text):
    start = text.index("const QUICK_KEYS = EE + 0x7524;")
    end = text.index("export function decodeGeneral", start)
    text = text[:start] + text[end:]
    text = replace_once(text, [
        ("\t\trt10TalkaroundKeys: rt10TalkaroundKeys(b),\n", ""),
        ("\tencodeRt10TalkaroundKeys(b, was.rt10TalkaroundKeys, s.rt10TalkaroundKeys);\n", ""),
    ], "codeplug/records.js")
    if re.search(r"rt10|Rt10|RT10|QUICK_KEYS|KEYFN_TALKAROUND", text):
        raise ValueError("codeplug/records.js still mentions a retired model")
    return text


def _sanitize_stock_baofeng(text):
    text = text.replace("as stock_tyt.js does", "as the DM32 stock importer does")
    text = text.replace("as stock_tyt.js importStock fills it", "as importDm32 fills it")
    if "stock_tyt" in text:
        raise ValueError("codeplug/stock_baofeng.js still mentions a retired module")
    return text


def _sanitize_flasher(text):
    text = text.replace("(the factory calibration on the DM-1701); not in a", "(the factory calibration); not in a")
    text = text.replace("always .zip (DM1801Pro_Backup_2026-10-16.zip).", "always .zip (DM32UV_Backup_2026-10-16.zip).")
    text = text.replace("(MD9600_Original_1a2b3c4d_2026-11-02.zip)", "(DM32UV_Original_1a2b3c4d_2026-11-02.zip)")
    text = text.replace("// The C7 stub over WebSerial: flash access for the HR_C7000 radios (DM-32UV, DM-1801 Pro, DB25-D) through the RAM",
                        "// The C7 stub over WebSerial: flash access for the DM-32UV through the RAM")
    text = text.replace("// per-radio memory sizes where they differ from MEM (the DB25-D's program flash is 2 MB)",
                        "// per-radio memory sizes where they differ from MEM")
    text = re.sub(r"// the APB clock, measured \(24 MHz under the boot ROM, 36 MHz on the DB25-D, 84 MHz under RadioFoundry on the DM-32UV and\n\s*// DM-1801 Pro\). An older stub has no CONFIG\.",
                  "// the APB clock, measured (24 MHz under the boot ROM, 84 MHz under RadioFoundry on the DM-32UV). An older stub has no CONFIG.", text)
    text = text.replace("\t// already configured with exactly this record is left as it is. A stub before protocol 4 has no CONFIG: its wiring is the\n"
                        "\t// DM-1701's and MD-380's, built in, so it serves only a radio with that wiring (v2_wiring).\n",
                        "\t// already configured with exactly this record is left as it is. A stub before protocol 4 has no CONFIG: its wiring is\n"
                        "\t// built in, so it serves only a radio with that wiring (v2_wiring).\n")
    return text


def _sanitize_fakecps(text):
    text = text.replace('constructor({ board = "DM-1701", base = 0, end = 0xE00000,',
                        'constructor({ board = "DM-32UV", base = 0, end = 0xE00000,')
    if "DM-1701" in text:
        raise ValueError("codeplug/fakecps.js still mentions a retired model")
    return text


def _prune_js(stage):
    """Keep only the modules reachable from the editor entry in the installed snapshot."""
    root = stage / "static/js"
    entry = root / "editor/app.js"
    keep = set()
    todo = [entry]
    while todo:
        path = todo.pop()
        if path in keep:
            continue
        if not path.is_file():
            raise ValueError(f"DM32-only editor sanitizer: missing imported module {path.relative_to(root)}")
        keep.add(path)
        for spec in IMPORT.findall(path.read_text(encoding="utf-8")):
            todo.append((path.parent / spec).resolve())
    for path in sorted(root.rglob("*"), reverse=True):
        if path.is_file() and path not in keep:
            path.unlink()
        elif path.is_dir() and not any(path.iterdir()):
            path.rmdir()


def sanitize(stage):
    """Remove support for every radio except the DM-32UV from the editor overlay."""
    for name in RETIRED_FILES:
        (stage / name).unlink(missing_ok=True)
    _rewrite(stage, "static/js/codeplug/detect.js", "stock_tyt.js", _sanitize_detect)
    _rewrite(stage, "static/js/codeplug/model.js", "rt950-format.js", _sanitize_model)
    _rewrite(stage, "static/js/codeplug/transport.js", "rt950-transport.js", _sanitize_transport)
    _rewrite(stage, "static/js/codeplug/channelmodes.js", "m.rt950 && kind === 6", _sanitize_channelmodes)
    _rewrite(stage, "static/js/editor/files.js", "stock_tyt.js", _sanitize_files)
    _rewrite(stage, "static/js/editor/app.js", "rt950-format.js", _sanitize_app)
    _rewrite(stage, "static/js/editor/views.js", "rt950PowerOptions", _sanitize_views)
    _rewrite(stage, "static/js/editor/channeltabs.js", 'id: "tetra"', _sanitize_channeltabs)
    _rewrite(stage, "static/js/codeplug/modes.js", "tetraKind", _sanitize_modes)
    _rewrite(stage, "static/js/editor/modesview.js", "RT950_CPS", _sanitize_modesview)
    _rewrite(stage, "static/js/codeplug/csv.js", "dpmr: 10", _sanitize_csv)
    _rewrite(stage, "static/js/codeplug/records.js", "rt10TalkaroundKeys", _sanitize_records)
    _rewrite(stage, "static/js/codeplug/stock_baofeng.js", "stock_tyt.js", _sanitize_stock_baofeng)
    _rewrite(stage, "static/js/codeplug/fakecps.js", 'board = "DM-1701"', _sanitize_fakecps)
    for name in ("static/js/flasher/backup.js", "static/js/flasher/stub.js", "static/js/flasher/f4stub.js"):
        path = stage / name
        if path.is_file():
            path.write_text(_sanitize_flasher(path.read_text(encoding="utf-8")), newline="\n")
    files_js = stage / "static/js/editor/files.js"
    files_text = files_js.read_text(encoding="utf-8")
    files_js.write_text(files_text.replace(
        "// assignment unless the editor explicitly changed these slots (RT-10).\n",
        "// assignment unless the editor explicitly changed these slots.\n"), newline="\n")
    for name, marker, fn in (
        ("static/js/editor/app.js", "BluetoothStream", _sanitize_bluetooth_app),
        ("static/js/codeplug/transport.js", "ET25 replies", _sanitize_bluetooth_transport),
    ):
        path = stage / name
        text = path.read_text(encoding="utf-8")
        if marker in text:
            path.write_text(fn(text), newline="\n")
    app = stage / "static/js/editor/app.js"
    text = app.read_text(encoding="utf-8")
    text = text.replace('if (kind !== "tftp" && !S.model.rt950) {', 'if (kind !== "tftp") {')
    text = text.replace(
        'say(f.format === "tyt-uv380-rdt" ? t("editor.err.foreign_rdt") : t("editor.err.foreign", { format: t(`editor.format.${f.format}`) }), "bad");',
        'say(t("editor.err.foreign", { format: t(`editor.format.${f.format}`) }), "bad");')
    text = text.replace(
        '\t\t\t\tonOff("fmBusy", t("editor.dm32.busy"), t("editor.dm32.busyHelp")),\n'
        '\t\t\t\tonOff("tmoLock", t("editor.dm32.lock"), t("editor.dm32.lockHelp"))),\n',
        '\t\t\t\tonOff("fmBusy", t("editor.dm32.busy"), t("editor.dm32.busyHelp"))),\n')
    app.write_text(text, newline="\n")
    if "dm36" in app.read_text(encoding="utf-8").lower():
        raise ValueError("editor/app.js still mentions DM36")
    _prune_js(stage)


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
    if '"p25-kid-format"' not in (stage / "static/js/editor/modesview.js").read_text():
        patches.append(P25_KEY_ID_PATCH)
    if "export function kvTail(" not in (stage / "static/js/codeplug/kv.js").read_text():
        patches.append(RFKV_PATCH)
    if "SUMS only reports a batch failure" not in (stage / "static/js/codeplug/transport.js").read_text():
        patches.append(ROOT / "generator/sums-retry.patch")
    if "c.kind === nxdnKind.id && kind === SCRAMBLER_KIND" not in (stage / "static/js/codeplug/channelmodes.js").read_text():
        patches.append(ROOT / "generator/nxdn-scrambler.patch")
    if 'import { BleStream, bleSupported }' not in app.read_text():
        patches.append(BLE_PATCH)
    else:
        # A package already carrying the BLE overlay: verify it is the current overlay rather than silently keeping
        # a stale one from an earlier generator/ble-adapter.patch when refreshing an existing snapshot.
        current = app.read_text()
        if "isBleAdapter" not in current or "editor.connection.ble" not in current:
            raise ValueError("The CPS package's BLE overlay is incomplete; rebuild from an unoverlaid package")
    for patch_path in patches:
        # Do not let git discover the enclosing site's repository and reinterpret relative paths.
        env = dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent))
        patch = overlay_bytes(stage, patch_path)
        # Hash the same LF module bytes on Windows and on the Pages runner.
        command = ["git", "-c", "core.autocrlf=false", "apply", "-C1"]
        subprocess.run([*command, "--check", "-"], input=patch, cwd=stage, env=env, check=True)
        subprocess.run([*command, "-"], input=patch, cwd=stage, env=env, check=True)
    shutil.copy(ROOT / "static/js/codeplug/ble.js", stage / "static/js/codeplug/ble.js")
    # Use the same paced macOS Web Serial transport as the flasher. Packaged imports use plain paths.
    link = (ROOT / "static/js/flasher/link.js").read_text()
    (stage / "static/js/flasher/link.js").write_text(MODULE_VERSION.sub(r"\1", link), newline="\n")
    shutil.copy(ROOT / "static/js/flasher/adapter.js", stage / "static/js/flasher/adapter.js")
    modes = stage / "static/js/codeplug/modes.js"
    registry = modes.read_text()
    if 'token: "AUTO"' not in registry:
        anchor = '\t{ id: 1, token: "DMR_TRUNK",'
        if anchor not in registry or 'id: 11,' in registry:
            raise ValueError("Unexpected channel mode registry")
        modes.write_text(registry.replace(anchor, '\t{ id: 11, token: "AUTO", short: "AUTO", feature: "AUTO_DIGITAL", module: { ...amKind, id: 11, feature: "AUTO_DIGITAL" } },\n' + anchor, 1), newline="\n")
    if "sigStartup" not in (stage / "static/js/codeplug/kv.js").read_text():
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "-C1", "-"],
                       input=(ROOT / "generator/startup-tone.patch").read_bytes(), cwd=stage,
                       env=dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent)), check=True)
    if "splashSeconds" not in (stage / "static/js/codeplug/kv.js").read_text():
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "-C1", "-"],
                       input=(ROOT / "generator/radio-options.patch").read_bytes(), cwd=stage,
                       env=dict(os.environ, GIT_CEILING_DIRECTORIES=str(stage.parent)), check=True)
    sanitize(stage)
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
        html = translated(target.read_text(), "en")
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
