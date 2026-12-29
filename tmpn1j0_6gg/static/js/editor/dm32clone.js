// SPDX-License-Identifier: MIT
import { parseKv } from "../flasher/link.js";
import { zip, unzip } from "../flasher/zip.js";
import { CodeplugImage, EDITOR_REGIONS, CODEPLUG_SPAN } from "../codeplug/image.js";
import { decodeArea, kvEnd, kvTail, putArea, KV_SIZE, KV_ADDR } from "../codeplug/kv.js";
import { withoutSecrets } from "../codeplug/channelmodes.js";

const format = "dm32-portable/1";
// RADIO SETTING wire IDs and bounds. Deliberately omit calibration, PINs and the transmitter's reference trim.
const fields = {
	tot_s: [1, 65535], tot_warn_s: [2, 255], bcl: [3, 2], roger_beep: [4, 2], tx_inhibit: [5, 1],
	scan_resume: [6, 2], scan_hold_s: [7, 255], scan_delay_ms: [8, 65535], scan_dwell_ms: [9, 65535],
	scan_priority: [10, 1], beep_level: [11, 100], key_beep: [12, 1], vox_level: [14, 10],
	vox_tail_ms: [15, 65535], rx_save: [16, 3], rx_save_idle_s: [17, 65535], battery_off_s: [18, 65535],
	reply_s: [20, 255], dual_delay_ms: [30, 10000], vox: [13, 2],
};
const enums = { bcl: ["off", "carrier", "wrong_tone"], scan_resume: ["time", "carrier", "stop"], vox: ["off", "channel", "all"] };

function validate(prefs) {
	if (!prefs || Object.keys(prefs).some(key => !(key in fields) && key !== "theme")) throw new Error("Incomplete DM-32 settings");
	for (const [key, [, max]] of Object.entries(fields)) {
		const v = prefs[key];
		if (!Number.isInteger(v) || v < 0 || v > max || (key === "reply_s" && v > 30 && v !== 255))
			throw new Error("Invalid DM-32 setting: " + key);
	}
	if ("theme" in prefs && (!Number.isInteger(prefs.theme) || prefs.theme < 0 || prefs.theme > 5))
		throw new Error("Invalid DM-32 theme");
	return prefs;
}

export async function readPrefs(link) {
	const version = await link.version();
	if (!["baofeng dm-32uv", "dm-32uv", "dm32"].includes(version.board?.toLowerCase())) throw new Error("DM-32UV required");
	if (version.programming_locked === "1") throw new Error("Unlock CPS on the radio");
	const data = await link.request(9, Uint8Array.of(7)); // GET_VIEW features, after its timestamp and next-section byte
	const view = parseKv(new TextDecoder().decode(data.subarray(5)));
	const prefs = {};
	for (const key of Object.keys(fields)) {
		const v = view["set." + key];
		prefs[key] = enums[key] ? enums[key].indexOf(v) : key === "reply_s" && v === "codeplug" ? 255 : Number(v);
	}
	const storage = await link.request(9, Uint8Array.of(9));
	const theme = parseKv(new TextDecoder().decode(storage.subarray(5)))["settings.theme"];
	if (theme !== undefined) prefs.theme = Number(theme);
	return validate(prefs);
}

export async function applyPrefs(link, prefs) {
	validate(prefs);
	const before = await readPrefs(link);
	// A legacy archive has no theme. Preserve the destination preference in that case.
	if ("theme" in prefs && prefs.theme !== before.theme)
		await link.request(10, Uint8Array.of(24, 39, prefs.theme, 0));
	for (const [key, [id]] of Object.entries(fields)) {
		const v = prefs[key];
		if (before[key] !== v) await link.request(10, Uint8Array.of(24, id, v & 255, v >>> 8));
	}
	const after = await readPrefs(link);
	for (const key of Object.keys(prefs)) if (after[key] !== prefs[key]) throw new Error("Readback mismatch: " + key);
}

function portable(bytes) {
	const result = CodeplugImage.blank();
	for (const [a,b] of EDITOR_REGIONS) result.bytes.set(bytes.subarray(a,b), a);
	const offset = kvTail(bytes);
	if (offset) result.bytes.set(bytes.subarray(offset, kvEnd(offset)), offset);
	const area = decodeArea(result.bytes);
	if (area.state !== "empty" && area.state !== "valid")
		throw new Error("Cannot verify the settings in this codeplug");
	withoutSecrets(result.bytes);
	if (area.state === "valid") {
		// Copy only live settings. Spare bytes can retain values from an older sector.
		const entries = decodeArea(result.bytes).entries;
		result.bytes.fill(0xFF, KV_ADDR, KV_ADDR + KV_SIZE);
		if (offset) result.bytes.fill(0xFF, offset, kvEnd(offset));
		putArea(result.bytes, entries);
	}
	return result;
}

export async function cloneFile(prefs, image) {
	const parts = [{ name: "dm32.json", data: JSON.stringify({ format, prefs: prefs ? validate(prefs) : null }) }];
	if (image) parts.push({ name: "codeplug.bin", data: portable(image.bytes).bytes });
	return zip(parts);
}

export async function readClone(bytes) {
	const parts = await unzip(bytes);
	const meta = JSON.parse(new TextDecoder().decode(parts.get("dm32.json")));
	if (meta.format !== format) throw new Error("Expected a portable DM-32 archive");
	const cp = parts.get("codeplug.bin");
	if (cp && cp.length !== CODEPLUG_SPAN) throw new Error("Invalid DM-32 codeplug size");
	return { prefs: meta.prefs ? validate(meta.prefs) : null, image: cp ? portable(cp) : null };
}
