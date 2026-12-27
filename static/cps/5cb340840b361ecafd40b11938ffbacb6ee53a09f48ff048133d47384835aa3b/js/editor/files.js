import { isRt950Image, imageFromNative } from "../codeplug/rt950-format.js";
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Copyright (c) 2026 lyra XE1POC (changes)
// Codeplug files for the editor: what a file holds and the image in it (a codeplug image, a radio backup bundle, the
// USB network codeplug.bin), and the draft the page keeps in the browser between visits. A file in another layout (a
// stock TYT-family codeplug, docs/spec/codeplug-stock-tyt.md, or a stock DM-32UV one, dm32-stock-codeplug.md) is
// converted, or reported as foreign.

import { networksForWrite } from "../codeplug/networks.js";
import { CodeplugImage, CODEPLUG_SPAN, TFTP_SIZE } from "../codeplug/image.js";
import { recordSize, extent, convert, readHeader } from "../codeplug/iddb.js";
import { openBundle, bundleFolder } from "../flasher/backup.js";
import { unzip } from "../flasher/zip.js";
import { equal, startsWith, toHex } from "../flasher/bytes.js";
import { classify } from "../codeplug/detect.js";
import { importStock, STOCK, RDT_MD380 } from "../codeplug/stock_tyt.js";
import { DM32_STOCK, importStock as importDm32 } from "../codeplug/stock_baofeng.js";
import { empty, encode } from "../codeplug/model.js";
import { KEY_BASE, KEY_MAX, MODE_KEY, MODE_LIMITS, P25_LIST_BASE, withoutSecrets } from "../codeplug/channelmodes.js";
import { LIMITS } from "../codeplug/records.js";
import { isProtectedBackup } from "../codeplug/protected-backup.js";
import { kvTail, areaForWrite, decodeArea, dedupe, getValue, putArea, KV_ADDR, KV_SIZE } from "../codeplug/kv.js";

// code: the editor.err.* text; params: what the file was, for the error report (never its contents)
export class FileError extends Error {
	constructor(code, params = undefined) {
		super(code);
		this.name = "FileError";
		this.code = code;
		if (params) this.params = params;
	}
}

// What an unknown file was, for the report: its type by extension, size and first 8 bytes (a format's signature),
// never its name
const extOf = (name) => (/\.([^./]{1,8})$/.exec(name || "")?.[1] || "").toLowerCase();
const fileFacts = (name, bytes, more = {}) => ({ ext: extOf(name), size: bytes.length, head: toHex(bytes.subarray(0, 8)), ...more });

// How far a dump must be kept so the DMR ID database in it stays whole
const idDbTop = extent;

export function imageFrom(bytes) {
	if (isRt950Image(bytes)) return imageFromNative(bytes);
	const keep = Math.max(CODEPLUG_SPAN, Math.min(bytes.length, idDbTop(bytes)));
	return CodeplugImage.from(bytes.subarray(0, Math.min(bytes.length, keep)));
}

// What a codeplug image or SPI flash dump holds, as openFile returns it:
//   {kind: "image", image, board}: the open-firmware layout, or blank
//   {kind: "converted", from, model, image, counts, notes, board}: a stock codeplug, converted. model is the editing
//     model (on a blank image), image its encoding; notes are {code, n} with qdmr.js's note codes
//   {kind: "foreign", format, board}: a layout the editor can't read ("tyt-uv380-rdt" or "unknown")
export function fromBytes(bytes, board = null, { offerStockAes = false, firmwareKind } = {}) {
	// A DM-32 full data-flash dump retains its factory codeplug below the RadioFoundry image.
	// A raw dump has no firmware metadata. Select the upper window only with positive layout evidence.
	if ((!board || board === "dm32" || board === "dm36") && bytes.length === 0x1000000 && firmwareKind !== "stock" && !offerStockAes) {
		const window = bytes.subarray(0x700000, board === "dm36" ? 0xE00000 : 0xF00000);
		const { layout } = classify(window);
		if (layout === "openfw" || (layout === "blank" && firmwareKind === "rfoundry"))
			return { kind: "image", image: imageFrom(window), board };
		if (firmwareKind === "rfoundry") return { kind: "foreign", format: "unknown", board };
	}
	if (board === "dm36" && firmwareKind === "stock") return { kind: "foreign", format: "unknown", board };
	const { layout } = classify(bytes);
	if (layout === "openfw" || layout === "blank") return { kind: "image", image: imageFrom(bytes), board };
	if (STOCK[layout] || layout === DM32_STOCK) {
		const model = empty();
		const { counts, notes, stockAes } = STOCK[layout] ? importStock(model, bytes, layout) : importDm32(model, bytes, { offerStockAes });
		return { kind: "converted", from: layout, model, image: encode(model), counts, notes, stockAes, board };
	}
	return { kind: "foreign", format: layout, board };
}

// {kind: "image" | "converted" | "foreign" | "yaml" | "csv" | "csv-set" | "protected", ...} from a file the user picked (fromBytes
// for the first three)
export async function openFile(name, bytes) {
	if (isRt950Image(bytes)) return { kind: "image", image: imageFromNative(bytes), board: "rt950" };
	if (isProtectedBackup(bytes)) return { kind: "protected", bytes };
	if (/\.rfcps$/i.test(name)) throw new FileError("unknown_file", { ext: "rfcps", size: bytes.length });
	if (startsWith(bytes, "PK\u0003\u0004")) {
		// a radio backup, or the editor's own .zip of CSV tables
		const entries = await unzip(bytes);
		if (bundleFolder(entries) === null) {
			const binaries = [...entries].filter(([n]) => !n.startsWith("__MACOSX/") && /\.(bin|data)$/i.test(n));
			if (binaries.length === 1 && ![...entries.keys()].some((n) => /\.csv$/i.test(n))) {
				const [n, data] = binaries[0];
				if (data.length >= TFTP_SIZE && !startsWith(data, "OutSecurityBin") && !startsWith(data, "PK\u0003\u0004"))
					return fromBytes(data, null, { offerStockAes: /\.data$/i.test(n) });
			}
			const dec = new TextDecoder();
			const files = [...entries].filter(([n]) => /\.csv$/i.test(n)).map(([n, d]) => ({ name: n.replace(/^.*\//, ""), text: dec.decode(d) }));
			if (!files.length) throw new FileError("unknown_file", fileFacts(name, bytes, { entries: entries.size, types: [...new Set([...entries.keys()].map(extOf))].slice(0, 10) }));
			return { kind: "csv-set", files };
		}
		const { meta, parts } = await openBundle(bytes);
		const spi = parts.get("spi-flash");
		// an HR_C7000 radio's backup taken on its stock firmware: its data flash holds the stock codeplug
		const data = parts.get("c7000-data") || parts.get("c7000-data-start");
		if (!spi && data) {
			const kind = meta.firmware_now?.kind;
			const board = meta.radio?.board || null;
			if ((board === "dm32" || board === "dm36") && data.addr === 0 && data.data.length === 0x1000000)
				return fromBytes(data.data, board, { firmwareKind: kind });
			if (kind !== "rfoundry") {
				const f = fromBytes(data.data, board, { firmwareKind: kind });
				if (f.kind === "converted") return f;
			}
		}
		// a firmware or calibration backup, or one whose radio keeps its channels elsewhere: the report names its parts
		if (!spi || spi.data.length < TFTP_SIZE) {
			throw new FileError("backup_no_codeplug", { board: meta?.radio?.board || null, parts: [...parts.keys()].slice(0, 10), spi: spi?.data.length ?? 0 });
		}
		return fromBytes(spi.data, meta?.radio?.board || null, { firmwareKind: meta.firmware_now?.kind });
	}
	if (/\.ya?ml$/i.test(name)) return { kind: "yaml", text: new TextDecoder().decode(bytes) };
	if (/\.(csv|txt)$/i.test(name)) return { kind: "csv", text: new TextDecoder().decode(bytes) };
	if (startsWith(bytes, "OutSecurityBin")) throw new FileError("firmware_not_codeplug");
	if (/\.data$/i.test(name)) {
		const f = fromBytes(bytes, null, { offerStockAes: true });
		if (f.kind === "converted" && f.from === DM32_STOCK) return f;
	}
	// a codeplug image (0x120000), the USB network codeplug.bin (0xAEE60), a whole data flash dump, or a TYT MD-380
	// CPS file or memory image
	if (bytes.length >= TFTP_SIZE) return fromBytes(bytes);
	if (bytes.length === RDT_MD380 || bytes.length === 0x40000) {
		const f = fromBytes(bytes);
		if (f.kind === "converted") return f;
	}
	throw new FileError("unknown_file", fileFacts(name, bytes));
}

// The bytes Save writes: the image up to the end of its ID database
export function saveBytes(image) {
	if (isRt950Image(image.bytes)) return image.bytes.slice();
	return image.bytes.subarray(0, Math.max(CODEPLUG_SPAN, idDbTop(image.bytes)));
}

// Browser drafts and support attachments omit secrets; the live model still has them for the radio write.
export function secretFreeBytes(image) {
	const copy = image.clone();
	withoutSecrets(copy.bytes);
	return saveBytes(copy);
}

// Imported keys need to follow their on-air IDs, not the ring slots a fresh file happened to use. Preserve the
// destination's unrelated keys and reject a conflicting ID before any write. The file isn't changed on a failure.
export function stockAesAreaForWrite(file, radio, base) {
	if (kvTail(file) || kvTail(radio) || kvTail(base))
		throw new RangeError("Import stock keys separately before expanding the codeplug");
	const entries = decodeArea(file).entries;
	const isAes = ({ key, value }) => key >= KEY_BASE && key < KEY_BASE + KEY_MAX &&
		value.length >= 5 && value[0] === 0xFF && value[1] === 0x25;
	const incoming = entries.filter(isAes);
	if (!incoming.length) {
		areaForWrite(file, radio, base);
		return null;
	}
	const existing = decodeArea(radio);
	if (existing.state === "newer") return { code: "radio_area" };
	const idOf = (e) => e.value[2] | (e.value[3] << 8);
	const current = existing.entries.filter(isAes);
	const add = [];
	for (const e of incoming) {
		const id = idOf(e);
		const matches = current.filter((k) => idOf(k) === id);
		if (matches.length > 1 || (matches.length && !equal(matches[0].value.subarray(5), e.value.subarray(5))))
			return { code: "radio_conflict", id };
		if (!matches.length) add.push(e);
	}
	const staged = file.slice(0, KV_ADDR + KV_SIZE);
	putArea(staged, entries.filter((e) => !isAes(e)));
	const prior = base?.slice(0, KV_ADDR + KV_SIZE);
	const priorArea = prior && decodeArea(prior);
	if (priorArea?.state === "valid") putArea(prior, priorArea.entries.filter((e) => !isAes(e)));
	areaForWrite(staged, radio, prior);
	const merged = decodeArea(staged).entries;
	for (const e of current) {
		const kept = merged.find((k) => k.key === e.key);
		if (!kept || !equal(kept.value, e.value)) return { code: "radio_conflict", id: idOf(e) };
	}
	const used = new Set(merged.map((e) => e.key));
	let slot = KEY_BASE;
	for (const e of add) {
		while (used.has(slot)) slot++;
		if (slot >= KEY_BASE + KEY_MAX) return { code: "radio_area" };
		merged.push({ ...e, key: slot++ });
	}
	putArea(staged, merged);
	file.set(staged.subarray(KV_ADDR), KV_ADDR);
	return null;
}

function restoreP25Systems(file, source, systemSlots) {
	if (!systemSlots.size) return;
	const entry = (key) => key >= MODE_KEY.entry && key < MODE_KEY.entry + MODE_LIMITS.entries;
	const forSystem = ({ key, value }) => entry(key) && systemSlots.has(value[0]);
	const merged = dedupe(decodeArea(file).entries).filter((e) => !forSystem(e));
	const used = new Set(merged.map((e) => e.key));
	let next = MODE_KEY.entry;
	for (const item of source.filter(forSystem)) {
		let key = item.key;
		if (used.has(key)) {
			while (used.has(next)) next++;
			if (!entry(next)) throw new RangeError("No room for the imported P25 system entries");
			key = next++;
		}
		used.add(key);
		merged.push({ key, value: item.value });
	}
	putArea(file, merged);
}

// A Read PIN snapshot is useful for editing, not a baseline for writing. Always
// obtain the target's actual settings after its normal local programming unlock.
export function isRestrictedSnapshot(bytes) {
	return bytes?.[KV_ADDR + 12] === 0x50 && bytes[KV_ADDR + 13] === 0x55 &&
		bytes[KV_ADDR + 14] === 0x42 && bytes[KV_ADDR + 15] === 0x31 &&
		decodeArea(bytes).state === "valid";
}

export async function writeBaseline(conn, read, restrictedModel = false) {
	if (!conn.image || conn.imageRestricted || restrictedModel || isRestrictedSnapshot(conn.image.bytes)) {
		const image = await read();
		if (!image?.bytes || isRestrictedSnapshot(image.bytes))
			throw new RangeError("Unlock programming on the radio and perform a full read");
		conn.image = image;
		conn.imageRestricted = false;
	}
	return conn.image;
}

// Fixed list records travel with the file. Their P25 overflow must follow, even when the file was
// reopened without edits. All other settings keep the normal three-way merge and AES conflict checks.
export function settingsForWrite(file, radio, model, { fromRadio, stockAes }) {
	// Side keys live outside RFKV. Preserve the connected radio's recognized
	// assignment unless the editor explicitly changed these slots (RT-10).
	const quickStart = 0x7524, quickEnd = quickStart + 20;
	const layout = radio[quickStart] | (radio[quickStart + 1] << 8);
	const original = model.base?.bytes;
	if (radio.length >= quickEnd && file.length >= quickEnd &&
	    (layout === 0x4b01 || layout === 0x4b02) &&
	    (!original || file.subarray(quickStart, quickEnd).every((x, i) => x === original[quickStart + i])))
		file.set(radio.subarray(quickStart, quickEnd), quickStart);
	const source = fromRadio ? null : decodeArea(file);
	const isList = ({ key }) => key >= P25_LIST_BASE && key < P25_LIST_BASE + LIMITS.rxLists;
	const lists = source && ["empty", "valid"].includes(source.state)
		? dedupe(source.entries).filter(isList).map(({ key, value }) => ({ key, value: value.slice() })) : null;
	if (lists?.length && decodeArea(radio).state === "newer")
		throw new RangeError("Newer codeplug settings area; cannot restore P25 RX list members");
	if (stockAes) {
		const problem = stockAesAreaForWrite(file, radio, model.base?.bytes);
		if (problem) return problem;
	} else {
		const forceKeys = [];
		const p25 = new Set();
		if (source?.state === "valid") {
			for (const ch of model.channels) {
				if (!ch.kind || !ch.number) continue;
				if (ch.system == null || ch.kind === 3)
					forceKeys.push(MODE_KEY.tag + ch.number - 1);
				if (ch.kind === 3 && ch.system?.type === 3) {
					const slot = ch.system.number - 1;
					p25.add(slot);
					forceKeys.push(MODE_KEY.system + slot);
				}
			}
			// A retained system-specific secret must never become bound to an unrelated replacement system.
			const target = decodeArea(radio).entries;
			for (const slot of p25) {
				const key = MODE_KEY.system + slot;
				if (getValue(target, MODE_KEY.secret + slot) &&
				    !equal(getValue(target, key) ?? [], getValue(source.entries, key) ?? []))
					throw new RangeError("A protected system on the radio occupies this P25 system slot");
			}
		}
		const before = decodeArea(file);
		areaForWrite(file, radio, model.base?.bytes, { forceKeys });
		// the network keys go as a family when the radio's network numbers mean other networks (networks.js)
		if (before.state === "valid") networksForWrite(before.entries, file, radio, model.base?.bytes);
		if (p25.size) restoreP25Systems(file, dedupe(source.entries), p25);
	}
	if (!lists) return null;
	const merged = decodeArea(file);
	if (merged.state === "newer") return null;
	const have = dedupe(merged.entries).filter(isList);
	if (lists.length === have.length && lists.every(({ key, value }) => {
		const previous = getValue(have, key);
		return previous && equal(previous, value);
	})) return null;
	putArea(file, [...merged.entries.filter((e) => !isList(e)), ...lists]);
	return null;
}

// A saved file's name without its extension: the codeplug's name and the local date and time, name-YYYY-MM-DD-HHMM, so
// saves taken over time sort and never collide. A name that already ends in one (a dated file, loaded again) gets
// the new one in its place
const DATED = /-\d{4}-\d{2}-\d{2}-\d{4}$/;
export function datedName(name, when = new Date()) {
	const p = (n) => String(n).padStart(2, "0");
	const stamp = `${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())}-${p(when.getHours())}${p(when.getMinutes())}`;
	return `${(name || "codeplug").replace(DATED, "") || "codeplug"}-${stamp}`;
}

// codeplug.bin for the radio's TFTP server (USB network mode, docs/spec/tftp.md 5.2): the codeplug, and the ID database
// in its image layout when there is one, so one file carries both. The radio takes the database part only when the
// client announces the file's size, and only format N below the radio's openfw_end: a format C database goes in the
// file as format N, cut to end (an image address, iddbEnd) as a write to the radio would be
export function tftpBytes(image, end = Infinity) {
	if (isRt950Image(image.bytes)) throw new Error("RT-950 Pro uses the programming cable; TFTP export is not supported.");
	let img = image;
	if (readHeader(img.bytes)?.format === "C") {
		img = image.clone();
		convert(img, "N", { end });
	}
	return img.bytes.slice(0, Math.max(TFTP_SIZE, idDbTop(img.bytes)));
}

export { recordSize };

// --- The draft: the working codeplug kept in this browser (IndexedDB), so a reload doesn't lose edits ---

const DB = "rfoundry-codeplug-editor", STORE = "draft";

function db() {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB, 1);
		req.onupgradeneeded = () => req.result.createObjectStore(STORE);
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

async function tx(mode, fn) {
	const d = await db();
	return new Promise((resolve, reject) => {
		const t = d.transaction(STORE, mode);
		const req = fn(t.objectStore(STORE));
		t.oncomplete = () => resolve(req?.result);
		t.onerror = () => reject(t.error);
	});
}

export async function saveDraft(draft) {
	try {
		await tx("readwrite", (s) => s.put(draft, "current"));
	} catch {
		// private window or storage blocked: the page works without a draft
	}
}

export async function loadDraft() {
	try {
		return (await tx("readonly", (s) => s.get("current"))) || null;
	} catch {
		return null;
	}
}

export async function clearDraft() {
	try {
		await tx("readwrite", (s) => s.delete("current"));
	} catch {
		// nothing kept
	}
}
