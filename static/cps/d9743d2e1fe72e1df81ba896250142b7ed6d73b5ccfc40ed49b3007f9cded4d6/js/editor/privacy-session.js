// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
// Work only with the editor's authorized snapshots. No radio access here.
import { CH_SIZE, DMR_PRIV, LIMITS, channelAddr, bankBitmap, decodeChannel } from "../codeplug/records.js";
import { KEY_BASE, KEY_MAX, withoutSecrets } from "../codeplug/channelmodes.js";
import { decodeArea, dedupe, getValue, putArea } from "../codeplug/kv.js";
import { equal } from "../flasher/bytes.js";

const isRing = ({ key }) => key >= KEY_BASE && key < KEY_BASE + KEY_MAX;
const arc4 = (v) => v?.length >= 10 && v[0] === 0xff && v[1] === 0x21;
const id = (v) => v[2] | (v[3] << 8);
const used = (bytes, n) => {
	const i = n - 1;
	return Boolean(bytes[bankBitmap(i >> 7) + ((i & 127) >> 3)] & (1 << (i & 7)));
};
function basic(bytes, n) {
	if (!used(bytes, n)) return null;
	const offset = channelAddr(n);
	const record = bytes.subarray(offset, offset + CH_SIZE);
	if (record.length !== CH_SIZE) return null;
	const ch = decodeChannel(record, true);
	return ch?.dmrPrivacy === DMR_PRIV.basic ? ch.dmrPrivacyKey : null;
}

// Ordinary user-requested BIN exports carry the active channel assignments.
// Drafts, support files, portable clones and deleted slots stay redacted.
export function publicCodeplug(image) {
	const out = image.clone();
	const state = decodeArea(out.bytes).state;
	if (state !== "valid" && state !== "empty")
		throw new RangeError("Cannot verify the settings area for export");
	withoutSecrets(out.bytes);
	for (let n = 1; n <= LIMITS.channels; n++) {
		const index = basic(image.bytes, n);
		if (index) out.bytes[channelAddr(n) + 0x36] = index;
	}
	return out;
}

export function checkCompanion(backup, bin) {
	if (bin && !equal(publicCodeplug(backup).bytes, bin.bytes))
		throw new RangeError("companion");
}

export function missingReference(channels, bytes) {
	const keys = new Set(dedupe(decodeArea(bytes).entries).filter(isRing)
		.map((e) => e.value).filter(arc4).map(id));
	return channels.find((c) => c.mode === "dmr" && !c.kind &&
		((c.dmrPrivacy === DMR_PRIV.enhanced && (!c.dmrPrivacyKey || !keys.has(c.dmrPrivacyKey))) ||
		(c.dmrPrivacy === DMR_PRIV.basic && !basic(bytes, c.number))));
}

// A restored model's keys are unchanged from its own base, so a three-way
// settings merge alone would omit them. Never overwrite an unrelated slot.
function restoreRing(file, radio, entries) {
	const target = decodeArea(radio);
	if (!["valid", "empty"].includes(target.state)) throw new RangeError("Check the radio settings before restoring");
	const merged = dedupe(decodeArea(file).entries).filter((e) => !isRing(e));
	const installed = dedupe(target.entries).filter(isRing);
	for (const { key, value } of entries) {
		if (value.length < 5 || value[0] !== 0xff) throw new RangeError("Unsupported key record");
		const same = installed.find((e) => e.value[0] === 0xff && e.value[1] === value[1] && id(e.value) === id(value));
		if (same) {
			if (!equal(same.value, value)) throw new RangeError("Conflicting installed key ID " + id(value));
			continue;
		}
		let slot = key;
		if (getValue(installed, slot)) {
			slot = KEY_BASE;
			while (slot < KEY_BASE + KEY_MAX && getValue(installed, slot)) slot++;
			if (slot >= KEY_BASE + KEY_MAX) throw new RangeError("No free key slots");
		}
		installed.push({ key: slot, value: value.slice() });
	}
	if (!putArea(file, [...merged, ...installed])) throw new RangeError("Cannot restore the keyring");
}

// The file is a temporary write plan. Never copy radio-only values to the
// visible model, its undo history or the browser draft.
export function finishPrivacyWrite(file, radio, model, { restricted, restore, incoming }) {
	if (restore) restoreRing(file, radio, incoming.filter(isRing));
	if (restricted) {
		const before = decodeArea(radio), after = decodeArea(file);
		if (![before, after].every((a) => ["valid", "empty"].includes(a.state)))
			throw new RangeError("Unlock programming and read the radio again");
		for (const { key, value } of dedupe(before.entries).filter(isRing))
			if (!equal(value, getValue(after.entries, key) ?? []))
				throw new RangeError("Protected key changed. Unlock programming and read again");
	}
	for (const c of model.channels) {
		if (c.mode !== "dmr" || c.kind || c.dmrPrivacy !== DMR_PRIV.basic || c.dmrPrivacyKey) continue;
		const index = basic(radio, c.number);
		if (basic(model.base.bytes, c.number) !== 0 || !index)
			throw new RangeError("Missing Basic Privacy assignment on channel " + c.number);
		file[channelAddr(c.number) + 0x36] = index;
	}
	const missing = missingReference(model.channels, file);
	if (missing) throw new RangeError("Missing DMR privacy reference on channel " + missing.number);
}
