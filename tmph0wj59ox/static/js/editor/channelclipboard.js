// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC

import { LIMITS } from "../codeplug/records.js";

const byNumber = (a, b) => a.number - b.number;
const LINKS = { contact: "contacts", rxList: "rxLists", aprs: "aprs", system: "systems", fallback: "channels", netNetwork: "networks" };

function copyChannel(channel) {
	const copy = { ...channel };
	for (const [key, value] of Object.entries(copy)) {
		if (!(key in LINKS) && value && typeof value === "object") copy[key] = structuredClone(value);
	}
	return copy;
}

export function holdChannels(rows, cut) {
	return { cut, rows: [...rows].sort(byNumber).map(cut ? (row) => row : copyChannel) };
}

export function canPasteChannels(model, clipboard) {
	if (!clipboard?.rows.length) return false;
	if (clipboard.cut) return clipboard.rows.every((row) => model.channels.includes(row));
	return model.channels.length + clipboard.rows.length <= LIMITS.channels;
}

// Plan before recording history, so pasting in place leaves undo and redo intact. A cut keeps the original records
// until the paste succeeds, allowing zones and fallback channels to keep referring to them.
export function planChannelPaste(model, clipboard, before, after = false) {
	if (!canPasteChannels(model, clipboard)) return null;
	const original = [...model.channels].sort(byNumber);
	if (before && !original.includes(before)) return null;
	const slots = original.map((row) => row.number);
	let pasted, order;
	if (clipboard.cut) {
		const moving = new Set(clipboard.rows);
		if (moving.has(before)) return null;
		pasted = clipboard.rows;
		order = original.filter((row) => !moving.has(row));
	} else {
		pasted = clipboard.rows.map((row) => {
			const copy = copyChannel(row);
			for (const [key, table] of Object.entries(LINKS)) {
				const ref = copy[key];
				if (ref && typeof ref === "object" && !model[table].includes(ref)) copy[key] = null;
			}
			return copy;
		});
		order = original.slice();
		const taken = new Set(slots);
		// Use free slots at or after the insertion when possible, so earlier channels keep their numbers.
		const start = before ? before.number + Number(after) : (slots.at(-1) ?? 0) + 1;
		const required = original.length + pasted.length;
		for (let n = start; n <= LIMITS.channels && slots.length < required; n++)
			if (!taken.has(n)) slots.push(n);
		for (let n = start - 1; n >= 1 && slots.length < required; n--)
			if (!taken.has(n)) slots.push(n);
		slots.sort((a, b) => a - b);
	}
	const index = order.indexOf(before);
	order.splice(index < 0 ? order.length : index + Number(after), 0, ...pasted);
	if (clipboard.cut && order.every((row, i) => row === original[i])) return null;
	return () => {
		order.forEach((row, i) => { row.number = slots[i]; });
		model.channels = order;
		return pasted[0];
	};
}
