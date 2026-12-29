// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Copyright (c) 2026 lyra XE1POC (changes)
// The Channels tab's mode tabs: All (the order of every channel: number, name, mode, frequencies, network) and one tab
// per mode, each the channels of that mode with the mode's own columns (a mode module's fields, codeplug/mode_*.js).
// Channels are reordered on All only: a mode tab shows a subset, so a move there would reorder channels it hides.

import { columns } from "./views.js";
import { channelNetworkColumns } from "./networksview.js";
import { parseSpec, formatSpec, label } from "./modefields.js";
import { kindRow, radioRuns } from "../codeplug/modes.js";
import { setKind } from "../codeplug/channelmodes.js";
import { newChannel } from "../codeplug/model.js";

// kinds: the channel kinds a tab holds (channel-modes.md 2), the first the one a new channel of the tab gets;
// plain: a plain record's mode (kind 0)
export const CHANNEL_TABS = [
	{ id: "all" },
	{ id: "dmr", plain: "dmr" },
	{ id: "p25", kinds: [2, 3] },
	{ id: "nxdn", kinds: [4, 8] },
	{ id: "ysf", kinds: [6] },
	{ id: "m17", kinds: [7] },
	{ id: "dstar", kinds: [9] },
	{ id: "tetra", kinds: [12, 13] },
	{ id: "fm", plain: "fm" },
	{ id: "other", other: true },	// AM, DMR Tier III, dPMR: every column on All, the rest in the channel's form
];
const NAMED = new Set(CHANNEL_TABS.flatMap((x) => x.kinds ?? []));

export function inTab(tab, c) {
	if (!tab || tab.id === "all") return true;
	if (tab.plain) return !c.kind && c.mode === tab.plain;
	if (tab.kinds) return tab.kinds.includes(c.kind);
	return !!c.kind && !NAMED.has(c.kind);
}

export const tabById = (id) => CHANNEL_TABS.find((x) => x.id === id) ?? CHANNEL_TABS[0];

// The tabs to offer: All and every mode tab, Other only when a channel is there
export function shownTabs(m, features = null) {
	return CHANNEL_TABS.filter((x) => {
		if (x.id === "tetra" && (m.rt950 || !radioRuns(features, x.kinds[0])))
			return m.channels.some((c) => inTab(x, c));
		return !x.other || m.channels.some((c) => inTab(x, c));
	});
}

// P25's "send my name" (Soft ID, p25.md 4.2): the text bit of the record's talker alias for timeslot 1
// (CODEPLUG_ALIAS_TS1_TEXT), the APRS bit kept
export const SOFT_ID = 2;
export function softIdColumn(t) {
	const on = (r) => r.kind === 2;
	return {
		key: "softId", label: t("editor.ctab.soft_id"), type: "bool",
		get: (r) => on(r) && (r.aliasTs1 & SOFT_ID) !== 0,
		set: (r, v) => { if (on(r)) r.aliasTs1 = v ? r.aliasTs1 | SOFT_ID : r.aliasTs1 & ~SOFT_ID; },
		readOnly: (r) => !on(r),
		format: (v, r) => (on(r) ? (v ? "✓" : "") : ""),
	};
}

// A column for a mode module's field (spec), on the channels of the kinds that declare it
function specColumn(spec, kinds, t) {
	const on = (r) => kinds.has(r.kind) && kindRow(r.kind)?.module.fields().some((f) => f.key === spec.key);
	const put = (r, v) => (r.params = { ...r.params, [spec.key]: v });
	const col = {
		key: `p.${spec.key}`, label: label(t, spec.label),
		get: (r) => (on(r) ? r.params?.[spec.key] : undefined),
		readOnly: (r) => !on(r),
	};
	if (spec.type === "bool") return { ...col, type: "bool", set: (r, v) => on(r) && put(r, !!v), format: (v, r) => (on(r) && v ? "✓" : "") };
	if (spec.type === "select") {
		const opts = () => spec.options().map(([v, l]) => [v, label(t, l)]);
		return { ...col, type: "select", options: opts, set: (r, v) => on(r) && put(r, v), format: (v, r) => (on(r) ? opts().find(([k]) => k === v)?.[1] ?? "" : "") };
	}
	return {
		...col, type: "text", numeric: spec.type === "int" || spec.type === "hex",
		set: (r, raw) => {
			if (!on(r)) return;
			const res = parseSpec(spec, raw, t, r.params ?? {});
			if (res.error) return res.error;
			put(r, res.value);
		},
		format: (v, r) => (on(r) ? formatSpec(spec, v, t) : ""),
		editValue: (v, r) => (on(r) ? formatSpec(spec, v, t) : ""),
	};
}

// The mode fields a tab shows: the first kind's simple fields (a cipher choice and the key list stay in the form)
function modeColumns(tab, t) {
	const mod = kindRow(tab.kinds[0])?.module;
	if (!mod) return [];
	const kinds = new Set(tab.kinds);
	return mod.fields().filter((f) => !f.ciphers && ["int", "hex", "select", "bool", "text"].includes(f.type)).map((f) => specColumn(f, kinds, t));
}

// The columns of a tab, from the channel table's own (views.js columns) and the mode's fields
export function tabColumns(tabId, m, t, opts = {}) {
	const base = columns("channels", m, t, opts);
	const pick = (...keys) => keys.map((k) => base.find((c) => c.key === k)).filter(Boolean);
	// the network a repeater or hotspot is on (its talkgroup list): always, networks defined or not
	const net = channelNetworkColumns(m, t);
	const tab = tabById(tabId);
	const netOnly = net.filter((c) => c.key === "netNetwork")
		.map((c) => (tab.id === "dstar" ? { ...c, label: t("editor.net.col.reflectors") } : c));
	const common = pick("number", "name", "rxHz", "txHz", "power");
	switch (tab.id) {
	case "all": return [...pick("number", "name", "mode", "rxHz", "txHz"), ...netOnly];
	case "tetra": return pick("number", "name", "mode", "rxHz", "rxOnly");
	case "dmr": return [...common, ...pick("colorCode", "timeslot", "contact", "rxList", "rxOnly"), ...net];
	case "fm": return [...common, ...pick("bw", "rxTone", "txTone"), ...boolCols(t, [["vox", "editor.col.vox"], ["toneBurst", "editor.col.tone_burst"]]), ...pick("rxOnly")];
	case "other": return [...pick("number", "name", "mode", "rxHz", "txHz", "power", "rxOnly")];
	}
	const talk = tab.id === "p25" || tab.id === "nxdn" ? pick("contact") : [];
	const extra = tab.id === "p25" ? [softIdColumn(t)] : [];
	const onNet = tab.id === "p25" || tab.id === "nxdn" || tab.id === "dstar" ? netOnly : [];
	return [...common, ...modeColumns(tab, t), ...talk, ...extra, ...onNet, ...pick("rxOnly")];
}

function boolCols(t, list) {
	return list.map(([key, lab]) => ({ key, label: t(lab), type: "bool", get: (r) => !!r[key], set: (r, v) => { r[key] = !!v; } }));
}

// A new channel of a tab's mode (All: the editor's usual new channel)
export function newChannelOfTab(m, tabId, fields) {
	const tab = tabById(tabId);
	if (tab.plain) return newChannel({ ...fields, mode: tab.plain });
	const c = newChannel(fields);
	if (tab.kinds) setKind(m, c, tab.kinds[0], "dmr");
	return c;
}
