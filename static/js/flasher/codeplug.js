// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Codeplug formats and conversions: the framework the Tools page and the flasher share. A format knows how to
// recognize a file; a converter turns one format into another. Converters with status "planned" are listed so users
// see what's coming; only "ready" ones run. Adding a conversion is adding an entry here with a convert() function.

import { openBundle, CODEPLUG_SPAN } from "./backup.js?v=24b1a81d72";
import { startsWith } from "./bytes.js?v=b13dcbcbc9";
import { classify } from "../codeplug/detect.js?v=d688c70087";
import { CodeplugImage, TFTP_SIZE } from "../codeplug/image.js?v=2a70261a72";
import { DM32_STOCK } from "../codeplug/stock_baofeng.js?v=ebfaf4ec07";

// A conversion that can't run: code names its message in the catalog (tools.convert.err.<code>, params filled in);
// the English message stays for tests and reports
const fail = (code, message, params = {}) => Object.assign(new Error(message), { code, params });

// name: the English name; the Tools page shows tools.format.<id> (formats) and tools.conv.<id> (converters)
export const FORMATS = [
	{ id: "rfoundry-backup", name: "RadioFoundry backup bundle (.zip)", detect: (b) => startsWith(b, "PK\u0003\u0004") },
	{ id: "dm32-stock", name: "Stock Baofeng DM-32UV codeplug (data flash read)", detect: (b) => b.length >= 0xC9000 && classify(b).layout === DM32_STOCK },
	{ id: "openfw-image", name: "Codeplug image in the open-firmware layout (SPI flash dump)", detect: (b) => b.length === CODEPLUG_SPAN || b.length === 0x1000000 },
	{ id: "dfuse", name: "DfuSe file (qdmr binary codeplug)", detect: (b) => startsWith(b, "DfuSe") },
	{ id: "yaml", name: "qdmr YAML codeplug", detect: (b, name) => /\.ya?ml$/i.test(name || "") },
	{ id: "stock-firmware", name: "Stock firmware file (not a codeplug)", detect: (b) => startsWith(b, "OutSecurityBin") },
];

export const CONVERTERS = [
	{
		id: "backup-to-image", from: "rfoundry-backup", to: "openfw-image", status: "ready",
		name: "Codeplug image from a backup bundle (the open-firmware layout, 1.1 MB)",
		async convert(bytes) {
			const { meta, parts } = await openBundle(bytes);
			const spi = parts.get("spi-flash");
			// an HR_C7000 radio's backup taken on its stock firmware: its data flash holds the stock codeplug
			const data = parts.get("c7000-data") || parts.get("c7000-data-start");
			if (!spi && data && meta.firmware_now?.kind !== "rfoundry" && classify(data.data).layout === DM32_STOCK) {
				return { name: `codeplug-${meta.radio.board}.bin`, data: await fromDm32(data.data) };
			}
			// a radio with a smaller memory chip gives a shorter read: enough when it covers the codeplug's regions
			if (!spi || spi.data.length < TFTP_SIZE) throw fail("no_spi", "this backup has no SPI flash read covering the codeplug");
			const name = `codeplug-${meta.radio.board}.bin`;
			const { layout } = classify(spi.data);
			if (layout === DM32_STOCK) return { name, data: await fromDm32(spi.data) };
			if (layout === "unknown") throw fail("unknown_layout", "the codeplug in this backup is in a layout this page cannot read");
			return { name, data: CodeplugImage.from(spi.data.subarray(0, CODEPLUG_SPAN)).bytes };
		},
	},
	{
		id: "dm32-stock-to-rfoundry", from: "dm32-stock", to: "openfw-image", status: "ready",
		name: "Stock DM-32UV codeplug to a RadioFoundry codeplug image (open-firmware layout)",
		async convert(bytes, name) {
			return { name: `${base(name)}-rfoundry.bin`, data: await fromDm32(bytes) };
		},
	},
	{
		id: "dm32-stock-to-yaml", from: "dm32-stock", to: "yaml", status: "ready",
		name: "Stock DM-32UV codeplug to qdmr YAML (through the RadioFoundry layout)",
		async convert(bytes, name) {
			const { exportQdmr } = await import("../codeplug/qdmr.js?v=7a9d8f88b4");
			const { decode, CodeplugImage } = await codeplugModules();
			const { text } = exportQdmr(decode(CodeplugImage.from(await fromDm32(bytes))));
			return { name: `${base(name)}.yaml`, data: new TextEncoder().encode(text) };
		},
	},
	{ id: "dfuse-to-rfoundry", from: "dfuse", to: "openfw-image", status: "planned", name: "qdmr binary codeplug to a RadioFoundry codeplug" },
	{
		id: "yaml-to-rfoundry", from: "yaml", to: "openfw-image", status: "ready",
		name: "qdmr YAML to a RadioFoundry codeplug image (open-firmware layout)",
		async convert(bytes, name) {
			// the codeplug modules load only when a conversion runs
			const { importQdmr } = await import("../codeplug/qdmr.js?v=7a9d8f88b4");
			const { empty, encode } = await import("../codeplug/model.js?v=8d76cfdc66");
			const m = empty();
			try {
				importQdmr(m, new TextDecoder().decode(bytes));
			} catch (e) {
				throw e.code === "not_qdmr" ? fail("not_qdmr", "this file is not a qdmr codeplug")
					: fail("bad_yaml", `this file is not valid YAML (${e.params?.error || e.message})`, { error: e.params?.error || e.message });
			}
			return { name: `${base(name)}.bin`, data: encode(m).bytes.slice(0, CODEPLUG_SPAN) };
		},
	},
	{
		id: "rfoundry-to-yaml", from: "openfw-image", to: "yaml", status: "ready",
		name: "RadioFoundry codeplug image to qdmr YAML",
		async convert(bytes, name) {
			const { exportQdmr } = await import("../codeplug/qdmr.js?v=7a9d8f88b4");
			const { decode } = await import("../codeplug/model.js?v=8d76cfdc66");
			const { CodeplugImage } = await import("../codeplug/image.js");
			const { text } = exportQdmr(decode(CodeplugImage.from(bytes.subarray(0, CODEPLUG_SPAN))));
			return { name: `${base(name)}.yaml`, data: new TextEncoder().encode(text) };
		},
	},
];

async function codeplugModules() {
	const { empty, encode, decode } = await import("../codeplug/model.js?v=8d76cfdc66");
	const { CodeplugImage } = await import("../codeplug/image.js");
	return { empty, encode, decode, CodeplugImage };
}

// An open-firmware codeplug image converted from a stock DM-32UV one
async function fromDm32(bytes) {
	const { empty, encode } = await codeplugModules();
	const { detectStock, importStock } = await import("../codeplug/stock_baofeng.js?v=ebfaf4ec07");
	if (detectStock(bytes) !== DM32_STOCK) throw fail("no_stock", "this file holds no stock codeplug this page can read");
	const m = empty();
	importStock(m, bytes);
	return encode(m).bytes.slice(0, CODEPLUG_SPAN);
}

const base = (name) => String(name || "codeplug").replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "") || "codeplug";

export function detect(bytes, name) {
	return FORMATS.find((f) => f.detect(bytes, name)) || null;
}

export function convertersFor(formatId) {
	return CONVERTERS.filter((c) => c.from === formatId);
}
