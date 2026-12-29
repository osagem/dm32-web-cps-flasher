// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// The codeplug editor's channel networks (DM32-nxdn-p25 docs/spec/dmr-networks.md): the Networks tab's columns and
// form, a channel's Network, Prefix, Width, Default TG and Sends, and the imports of a definitions file and of a
// Pi-Star DMRGateway file.

import { KINDS, MODES, FAV_MAX, NAME_MAX, NUM_MAX, ID_MAX, DEFAULT_WIDTH, OWN_ID_MAX, newNetwork, fits, netMode, numberOut, sends, tagValid } from "../codeplug/networks.js";
import { definitionsFrom, fromDmrGateway, ImportError } from "../codeplug/netimport.js";

const MODE_NAMES = { dmr: "DMR", p25: "P25", nxdn: "NXDN", dstar: "D-STAR" };

export const networksShown = (m) => (m.networks?.length ?? 0) > 0 || m.channels.some((c) => c.netNetwork != null);

const num = (t, lo = 0, hi = NUM_MAX) => (r, k, v) => {
	const s = String(v ?? "").trim();
	const n = s === "" ? 0 : Number(s);
	if (!Number.isInteger(n) || n < lo || n > hi) return t("editor.err.range", { min: lo, max: hi });
	r[k] = n;
};
const netName = (t) => (r, k, v) => {
	v = String(v ?? "").trim();
	if (!v) return t("editor.err.no_name");
	if (v.length > NAME_MAX) return t("editor.err.too_long", { max: NAME_MAX });
	r[k] = v;
};
const tag = (t) => (r, k, v) => {
	v = String(v ?? "").trim().toUpperCase();
	if (v && !tagValid(v)) return t("editor.net.err_tag");
	r[k] = v;
};
const favorites = (t) => (r, k, v) => {
	const parts = String(v ?? "").split(/[\s,;]+/).filter(Boolean);
	if (parts.length > FAV_MAX) return t("editor.net.err_favorites", { max: FAV_MAX });
	const out = parts.map(Number);
	if (!out.every((n) => Number.isInteger(n) && n > 0 && n <= NUM_MAX)) return t("editor.err.range", { min: 1, max: NUM_MAX });
	r[k] = out;
};
const modesText = (v, t) => (v ? Object.entries(MODES).filter(([, b]) => v & b).map(([k]) => MODE_NAMES[k]).join(", ") : t("editor.net.modes_any"));
const modesParse = (t) => (r, k, v) => {
	const parts = String(v ?? "").toLowerCase().replace(/d-star/g, "dstar").split(/[\s,;]+/).filter(Boolean);
	let bits = 0;
	for (const p of parts) {
		if (p === t("editor.net.modes_any").toLowerCase()) continue;
		if (!(p in MODES)) return t("editor.net.err_modes");
		bits |= MODES[p];
	}
	r[k] = bits;
};
const kindOptions = (t) => KINDS.map((k, i) => [i, t(`editor.net.kind.${k}`)]);
const commandText = (n, priv, t) => (n ? `${n}${priv ? ` (${t("editor.call.private")})` : ""}` : "");

// The Networks tab's columns, in views.js columns() terms
export function networkColumns(m, t) {
	const col = (key, label, type, parse, extra = {}) => ({ key, label: t(label), type, get: (r) => r[key], set: parse ? (r, v) => parse(r, key, v) : undefined, readOnly: !parse, ...extra });
	return [
		{ key: "number", label: "#", type: "number", get: (r) => r.number, readOnly: true, width: "3.5rem", format: (v) => v ?? "–" },
		col("name", "editor.col.name", "text", netName(t)),
		col("tag", "editor.net.col.tag", "text", tag(t), { format: (v) => v || t("editor.none") , editValue: (v) => v }),
		col("kind", "editor.net.col.kind", "select", (r, k, v) => { r[k] = v; }, { options: () => kindOptions(t) }),
		col("dialed", "editor.net.col.select", "select", (r, k, v) => { r[k] = v; }, { options: () => [[false, t("editor.net.direct")], [true, t("editor.net.dialed")]] }),
		col("gateway", "editor.net.col.gateway", "text", num(t), { numeric: true, format: (v) => v || "" }),
		{ ...col("disconnect", "editor.net.col.disconnect", "text", num(t), { numeric: true }), format: (v, r) => commandText(v, r.disconnectPrivate, t) , editValue: (v) => v || "" },
		{ ...col("status", "editor.net.col.status", "text", num(t), { numeric: true }), format: (v, r) => commandText(v, r.statusPrivate, t), editValue: (v) => v || "" },
		{ ...col("echo", "editor.net.col.echo", "text", num(t), { numeric: true }), format: (v, r) => commandText(v, r.echoPrivate, t), editValue: (v) => v || "" },
		col("modes", "editor.net.col.modes", "text", modesParse(t), { format: (v) => modesText(v, t), editValue: (v) => modesText(v, t) }),
		col("favorites", "editor.net.col.favorites", "text", favorites(t), { format: (v) => v.join(", "), editValue: (v) => v.join(", ") }),
		col("slotLocked", "editor.net.col.slot_locked", "bool", (r, k, v) => { r[k] = !!v; }),
		col("listenOnly", "editor.net.col.listen_only", "bool", (r, k, v) => { r[k] = !!v; }),
	];
}

// The full form of a network, in views.js formDialog() terms
export function networkForm(m, t) {
	const txt = (key, label, parse, format, extra = {}) => ({ key, label: t(label), type: "text", parse, format, ...extra });
	const chk = (key, label, extra = {}) => ({ key, label: t(label), type: "bool", ...extra });
	const sel = (key, label, options, extra = {}) => ({ key, label: t(label), type: "select", options, ...extra });
	const cmd = (key, label) => [txt(key, label, num(t), (v) => v || ""), chk(`${key}Private`, "editor.net.private_call")];
	return [
		txt("name", "editor.col.name", netName(t)),
		txt("tag", "editor.net.col.tag", tag(t), (v) => v, { help: t("editor.net.tag_help") }),
		sel("kind", "editor.net.col.kind", () => kindOptions(t)),
		sel("dialed", "editor.net.col.select", () => [[false, t("editor.net.direct")], [true, t("editor.net.dialed")]], { help: t("editor.net.select_help") }),
		txt("gateway", "editor.net.col.gateway", num(t), (v) => v || "", { help: t("editor.net.gateway_help") }),
		chk("connectPrivate", "editor.net.connect_private"),
		...cmd("disconnect", "editor.net.col.disconnect"),
		...cmd("status", "editor.net.col.status"),
		...cmd("echo", "editor.net.col.echo"),
		txt("moduleBase", "editor.net.module_base", num(t), (v) => v || "", { show: (r) => r.kind === 2 }),
		txt("keyTime", "editor.net.key_time", (r, k, v) => {
			const s = String(v ?? "").trim();
			const n = s === "" ? 0 : Number(s);
			if (!(n >= 0 && n <= 25.5)) return t("editor.err.range", { min: 0, max: 25.5 });
			r[k] = Math.round(n * 10);
		}, (v) => (v ? String(v / 10) : ""), { help: t("editor.net.key_time_help") }),
		txt("modes", "editor.net.col.modes", modesParse(t), (v) => modesText(v, t), { help: t("editor.net.modes_help") }),
		txt("favorites", "editor.net.col.favorites", favorites(t), (v) => v.join(", "), { help: t("editor.net.favorites_help", { max: FAV_MAX }) }),
		chk("slotLocked", "editor.net.col.slot_locked"),
		chk("listenOnly", "editor.net.col.listen_only"),
		txt("ownId", "editor.net.own_id", num(t, 0, OWN_ID_MAX), (v) => v || "", { help: t("editor.net.own_id_help") }),
	];
}

export function blankNetwork(m, t) {
	const names = new Set(m.networks.map((n) => n.name));
	let i = m.networks.length + 1;
	while (names.has(t("editor.net.new", { n: i }))) i++;
	return newNetwork({ name: t("editor.net.new", { n: i }).slice(0, NAME_MAX) });
}

// --- A channel's network ---

const unbind = (r) => Object.assign(r, { netNetwork: null, netPrefix: null, netWidth: DEFAULT_WIDTH, netDefault: 0 });
const netLabel = (v, t) => (v == null ? t("editor.none") : typeof v === "number" ? t("editor.missing", { n: v }) : v.name);

// The networks offered on a channel: those that fit its mode, and the one it is on
export function networkOptions(m, t, r) {
	const md = netMode(r);
	const fit = md ? m.networks.filter((n) => fits(n, md)) : [];
	// None says where networks come from while there is none to pick
	const opts = [[null, fit.length ? t("editor.none") : t(md === "dstar" ? "editor.net.none_reflectors" : "editor.net.none_defined")], ...fit.map((n) => [n, n.name])];
	if (r.netNetwork != null && !opts.some(([v]) => v === r.netNetwork)) opts.push([r.netNetwork, netLabel(r.netNetwork, t)]);
	return opts;
}

// Picking another network starts the prefix, width and default talkgroup again: they were the other network's (10)
export function setNetwork(r, v) {
	if (v === r.netNetwork) return;
	if (v == null) return void unbind(r);
	Object.assign(r, { netNetwork: v, netPrefix: null, netWidth: DEFAULT_WIDTH, netDefault: 0 });
}

// A new prefix that can't send the default talkgroup makes it the contact (10, Default TG and the prefix)
export function setPrefix(r, v) {
	r.netPrefix = v;
	r.netWidth ??= DEFAULT_WIDTH;
	if (r.netDefault && numberOut(r.netPrefix, r.netWidth, r.netDefault) == null) r.netDefault = 0;
}

export function sendsText(r, t) {
	const s = sends(r);
	if (!s) return "";
	if (s.dialed) return t("editor.net.sends_dialed", { n: r.netNetwork.gateway });
	if (s.none) return t("editor.none");
	if (s.tooLong) return t("editor.net.too_long");
	return String(s.id);
}

const defaultParse = (t) => (r, k, v) => {
	const s = String(v ?? "").trim();
	const n = s === "" ? 0 : Number(s);
	if (!Number.isInteger(n) || n < 0 || n > NUM_MAX) return t("editor.err.range", { min: 0, max: NUM_MAX });
	if (n && r.netPrefix != null && numberOut(r.netPrefix, r.netWidth, n) == null) return t("editor.net.too_long_prefix");
	r[k] = n;
};

const dmrBound = (r) => r.netNetwork != null && netMode(r) === "dmr";

// The channel table's network columns
export function channelNetworkColumns(m, t) {
	const off = (r) => !dmrBound(r);
	return [
		{ key: "netNetwork", label: t("editor.net.col.network"), type: "select", get: (r) => r.netNetwork,
			options: (r) => networkOptions(m, t, r), set: (r, v) => setNetwork(r, v), readOnly: (r) => !netMode(r) && r.netNetwork == null,
			format: (v) => (v == null ? "" : netLabel(v, t)), sortValue: (r) => (r.netNetwork == null ? "" : netLabel(r.netNetwork, t)) },
		{ key: "netPrefix", label: t("editor.net.col.prefix"), type: "select", get: (r) => r.netPrefix,
			options: () => [[null, t("editor.none")], ...[...Array(10).keys()].map((n) => [n, String(n)])], set: setPrefix, readOnly: off,
			format: (v, r) => (off(r) ? "" : v == null ? t("editor.none") : String(v)) },
		{ key: "netWidth", label: t("editor.net.col.width"), type: "select", get: (r) => r.netWidth ?? DEFAULT_WIDTH,
			options: () => [1, 2, 3, 4, 5, 6, 7].map((n) => [n, String(n)]), set: (r, v) => { r.netWidth = v; }, readOnly: (r) => off(r) || r.netPrefix == null,
			format: (v, r) => (off(r) || r.netPrefix == null ? "" : String(v)) },
		{ key: "netDefault", label: t("editor.net.col.default"), type: "text", get: (r) => r.netDefault, numeric: true,
			set: (r, v) => defaultParse(t)(r, "netDefault", v), readOnly: off,
			format: (v, r) => (off(r) ? "" : v ? String(v) : t("editor.net.contact")), editValue: (v) => (v ? String(v) : "") },
		{ key: "netSends", label: t("editor.net.col.sends"), type: "text", get: (r) => sendsText(r, t), readOnly: true,
			format: (v, r) => (off(r) ? "" : v) },
	];
}

// The channel form's Network group
export function channelNetworkFields(m, t) {
	// on every channel of a mode a network can serve (DMR, conventional P25 and NXDN, D-STAR), networks or not
	const shown = (r) => netMode(r) != null || r.netNetwork != null;
	const dmr = (r) => netMode(r) === "dmr";
	const dstar = (r) => netMode(r) === "dstar";
	return [
		{ group: t("editor.net.group"), show: shown },
		{ key: "netNetwork", label: (r) => t(dstar(r) ? "editor.net.col.reflectors" : "editor.net.col.network"), type: "select",
			options: (r) => networkOptions(m, t, r),
			optionsKey: (r) => `${netMode(r)}`, get: (r) => r.netNetwork, set: (r, v) => setNetwork(r, v), show: shown,
			help: t("editor.net.network_help") },
		{ key: "netPrefix", label: t("editor.net.col.prefix"), type: "select", options: () => [[null, t("editor.none")], ...[...Array(10).keys()].map((n) => [n, String(n)])],
			get: (r) => r.netPrefix, set: setPrefix, show: dmr, disabled: (r) => !dmrBound(r), help: t("editor.net.prefix_help") },
		{ key: "netWidth", label: t("editor.net.col.width"), type: "select", options: () => [1, 2, 3, 4, 5, 6, 7].map((n) => [n, String(n)]),
			get: (r) => r.netWidth ?? DEFAULT_WIDTH, set: (r, v) => { if (dmrBound(r) && r.netPrefix != null) r.netWidth = v; }, show: dmr,
			disabled: (r) => !dmrBound(r) || r.netPrefix == null, help: t("editor.net.width_help") },
		{ key: "netDefault", label: t("editor.net.col.default"), type: "text", parse: defaultParse(t), format: (v) => (v ? String(v) : ""),
			show: dmr, disabled: (r) => !dmrBound(r), help: t("editor.net.default_help") },
		{ key: "netSends", type: "note", text: (value, r) => {
			if (!dmrBound(r)) return "";
			const typed = String(value("netDefault") ?? "").trim();
			const w = { ...r, netDefault: /^\d+$/.test(typed) ? Number(typed) : r.netDefault };
			return `${t("editor.net.col.sends")}: ${sendsText(w, t)}`;
		} },
	];
}

// --- Imports ---

function pickFile(accept, then) {
	const input = document.createElement("input");
	input.type = "file";
	input.accept = accept;
	input.addEventListener("change", async () => {
		const f = input.files?.[0];
		if (f) then(f.name, await f.text());
	});
	input.click();
}

// A definitions file (TOML): its networks replace those of the same name or are added; its repeaters bind the
// channels of their names
export function importDefinitions(api) {
	const { t, h, dialog, change, model: m } = api;
	pickFile(".toml,.txt", (fileName, text) => {
		let defs;
		try {
			defs = definitionsFrom(text);
		} catch (e) {
			if (!(e instanceof ImportError)) throw e;
			return dialog(t("editor.net.import_title"), [h("p", { class: "notice bad" }, `${fileName}: ${e.message}`)], t("editor.close"), (close) => close());
		}
		const byName = new Map();
		for (const c of m.channels) byName.set(c.name, [...(byName.get(c.name) ?? []), c]);
		const missing = defs.repeaters.filter((r) => (byName.get(r.channel) ?? []).length !== 1);
		const room = 32 - m.networks.filter((n) => !defs.networks.some((d) => d.name === n.name)).length;
		const lines = [
			h("p", {}, t("editor.net.import_summary", { networks: defs.networks.length, repeaters: defs.repeaters.length - missing.length })),
			defs.lists ? h("p", { class: "small muted" }, t("editor.net.import_lists")) : null,
			missing.length ? h("p", { class: "notice warn" }, t("editor.net.import_missing", { names: missing.map((r) => r.channel).join(", ") })) : null,
			defs.networks.length > room ? h("p", { class: "notice bad" }, t("editor.net.import_full")) : null,
		];
		dialog(t("editor.net.import_title"), lines, t("editor.net.import"), (close) => {
			if (defs.networks.length > room) return;
			close();
			change(t("editor.net.import"), () => {
				for (const d of defs.networks) {
					const have = m.networks.find((n) => n.name === d.name);
					if (have) Object.assign(have, { ...d, number: have.number, raw: have.raw });
					else m.networks.push(d);
				}
				api.numberAll(m);
				for (const r of defs.repeaters) {
					const cs = byName.get(r.channel) ?? [];
					if (cs.length !== 1) continue;
					Object.assign(cs[0], { netNetwork: m.networks.find((n) => n.name === r.network), netPrefix: r.prefix, netWidth: r.width, netDefault: r.default });
				}
			});
			api.show("networks");
		});
	});
}

// A Pi-Star DMRGateway file: each enabled network's prefix and width, put on the channels picked for it
export function importDmrGateway(api) {
	const { t, h, dialog, change, model: m } = api;
	pickFile(".ini,.conf,.txt,*", (fileName, text) => {
		const rows = fromDmrGateway(text, m.networks.map((n) => n.name));
		if (!rows.length) return dialog(t("editor.net.gateway_title"), [h("p", { class: "notice warn" }, t("editor.net.gateway_none", { file: fileName }))], t("editor.close"), (close) => close());
		const dmr = [...m.channels].filter((c) => netMode(c) === "dmr").sort((a, b) => a.number - b.number);
		const picks = rows.map((row) => {
			const netSel = h("select", {}, h("option", { value: "" }, t("editor.none")),
				...m.networks.map((n, i) => h("option", { value: String(i), selected: n.name === row.network }, n.name)));
			const chanSel = h("select", { multiple: true, size: Math.min(6, Math.max(2, dmr.length)) },
				...dmr.map((c, i) => h("option", { value: String(i) }, `${c.number} · ${c.name}`)));
			return { row, netSel, chanSel };
		});
		const prefixText = (row) => (row.prefix == null ? t("editor.none") : t("editor.net.prefix_width", { p: row.prefix, w: row.width }));
		const table = h("table", { class: "data" },
			h("thead", {}, h("tr", {}, ...["editor.net.gw.section", "editor.net.col.prefix", "editor.net.col.network", "editor.net.gw.channels"].map((k) => h("th", {}, t(k))))),
			h("tbody", {}, ...picks.map(({ row, netSel, chanSel }) => h("tr", {},
				h("td", {}, `${row.label}`, h("br"), h("span", { class: "small muted" }, row.address || row.section)),
				h("td", {}, prefixText(row), ...row.notes.map((n) => h("div", { class: `small ${row.usable ? "muted" : "ed-err"}` }, t(`editor.net.gw.${n}`)))),
				h("td", {}, row.usable ? netSel : t("editor.net.gw.skipped")),
				h("td", {}, row.usable ? chanSel : "")))));
		dialog(t("editor.net.gateway_title"), [h("p", {}, t("editor.net.gw.help")), h("div", { class: "table-wrap" }, table),
			m.networks.length ? null : h("p", { class: "notice warn" }, t("editor.net.gateway_no_networks"))], t("editor.apply"), (close) => {
			close();
			change(t("editor.net.gateway_title"), () => {
				for (const { row, netSel, chanSel } of picks) {
					if (!row.usable || netSel.value === "") continue;
					const net = m.networks[Number(netSel.value)];
					for (const o of chanSel.selectedOptions) {
						const c = dmr[Number(o.value)];
						if (c.netNetwork !== net) Object.assign(c, { netNetwork: net, netDefault: 0 });
						c.netPrefix = row.prefix;
						c.netWidth = row.width;
						if (c.netDefault && numberOut(c.netPrefix, c.netWidth, c.netDefault) == null) c.netDefault = 0;
					}
				}
			});
			api.show("channels");
		});
	});
}
