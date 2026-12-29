import { blankNative, imageFromNative } from "../codeplug/rt950-format.js";
import { CABLES } from "../flasher/adapter.js";
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Copyright (c) 2026 lyra XE1POC (changes)
// The Codeplug Editor page: a codeplug from a file or a radio, edited in tables and forms, saved to a file or
// written back to the radio. Everything runs in the page; the codeplug never leaves it unless the user puts it in a
// bug report (report.js). The working codeplug is kept in this browser (IndexedDB) so a reload doesn't lose edits.

import { supportAfterSuccess } from "../support.js";
import { h, t, ROOT, HOME, button, notice, download, progressBar, num as fmtNum, date as fmtDate } from "../flasher/dom.js";
import { cloneFile, readClone, readPrefs, applyPrefs } from "./dm32clone.js";
import { equal } from "../flasher/bytes.js";
import { SerialStream, serialSupported, serialApi, RFOUNDRY_USB, browserErrorKey, knownRadioPort } from "../flasher/link.js";
import { BluetoothStream, bluetoothSupported } from "../codeplug/bluetooth.js";
import { BleStream, bleSupported } from "../codeplug/ble.js";
import { CodeplugImage, IDDB_HEADER, EDITOR_REGIONS } from "../codeplug/image.js";
import { decode, encode, empty, remove, validate, newChannel, newContact, numberAll, assignNumbers } from "../codeplug/model.js";
import { LIMITS, decodeGeneral } from "../codeplug/records.js";
import { BOOT_IMAGE_EDGE, packBootImage, BOOT_COLOR_EDGE, packBootColor, bootColorForWrite } from "../codeplug/bootimage.js";
import { CpsSerial, TransportError, estimate, keepIdentity, IDENTITY, iddbRanges } from "../codeplug/transport.js";
import { FastError } from "../codeplug/fastlink.js";
import { kvEnd, kvTail, KEYS, RECORD_KEYS, SIG_STEPS, SIG_HZ_MAX, SIG_HZ_UNIT, SIG_MS_MAX, recordValid, sameRecord } from "../codeplug/kv.js";
import { convert as convertDb, readHeader as dbHeader } from "../codeplug/iddb.js";
import { convertIddb, iddbEnd } from "../codeplug/sources/output.js";
import { FakeCpsRadio } from "../codeplug/fakecps.js";
import { Grid } from "./grid.js";
import { holdChannels, canPasteChannels, planChannelPaste } from "./channelclipboard.js";
import { History } from "./undo.js";
import { bulkColumns, columns, channelForm, formDialog, membersDialog, refLabel, parseAreaKey } from "./views.js";
import { systemsTab, systemsShown, modeSettingsPart, keyringPart } from "./modesview.js";
import { networkForm, blankNetwork, importDefinitions, importDmrGateway } from "./networksview.js";
import { NET_MAX } from "../codeplug/networks.js";
import { CHANNEL_TABS, shownTabs, inTab, tabById, tabColumns, newChannelOfTab } from "./channeltabs.js";
import { drawBootPreview, BOOT_PREVIEW_WIDTH, BOOT_PREVIEW_HEIGHT } from "./bootpreview.js";
import { syncModes, withoutSecrets } from "../codeplug/channelmodes.js";
import { openFile, saveBytes, secretFreeBytes, settingsForWrite, isRestrictedSnapshot, writeBaseline, tftpBytes, datedName, FileError, imageFrom, saveDraft, loadDraft, clearDraft } from "./files.js";
import { extensions } from "./extensions.js";
import "./parts.js";
import * as diag from "../diag.js";
import { initReporting, reportedLine } from "../report.js";
import { updateFor } from "../flasher/version.js";
import { publicCodeplug, finishPrivacyWrite, missingReference } from "./privacy-session.js";
import { decodeArea as privacyArea } from "../codeplug/kv.js";

// Keep common adapters for reconnect, and let the user select any vendor on first connection.
const TABS = ["radio", "channels", "zones", "contacts", "rxLists", "dtmfContacts", "aprs", "systems", "networks", "iddb", "problems"];
const TABLE_MAX = { channels: LIMITS.channels, zones: LIMITS.zones, contacts: LIMITS.contacts, rxLists: LIMITS.rxLists, dtmfContacts: LIMITS.dtmfContacts, aprs: LIMITS.aprs, networks: NET_MAX };

const S = {
	chanTab: "all",	// the Channels tab's mode tab (channeltabs.js)
	model: null,
	history: new History(),
	fileName: "codeplug",
	dirty: false,
	tab: location.hash === "#startup-image" ? "radio" : "channels",
	grid: null,
	channelClipboard: null,
	radios: [],
	conn: null,		// {transport, radio, image: the radio's bytes as last read or written, cable}
	connection: "cable",	// explicit choice for this page; Bluetooth is never selected automatically
	lastRadioImage: null,	// the last connection's image, for a bug report after it closed
	iddbChanged: false,
	sim: location.hash.startsWith("#sim"),		// #sim-foreign: a radio still holding stock data in its settings area
	filter: {},
};

const root = document.getElementById("editor");
const toolbar = h("div", { class: "ed-toolbar" });
const status = h("div", { class: "ed-status small muted", "aria-live": "polite" });
const tabs = h("nav", { class: "ed-tabs", role: "tablist", "aria-label": t("editor.tabs") });
const view = h("div", { class: "ed-view" });
const messages = h("div", { class: "ed-messages", "aria-live": "polite" });

// --- Model changes ---

function load(model, name, { fromRadio = false, stockAes = false, restricted = false, companion = null, restore = false } = {}) {
	S.companion = companion;
	S.restoreKeys = restore;
	S.model = model;
	S.restrictedModel = restricted || isRestrictedSnapshot(model.base?.bytes) ||
		Boolean(companion && missingReference(model.channels, companion.bytes));
	S.channelClipboard = null;
	S.stockAes = stockAes;
	S.areaSource = fromRadio ? S.conn : null;
	S.fileName = name;
	S.history.reset();
	S.dirty = false;
	S.iddbChanged = false;
	S.iddbSkipped = null;
	if (!fromRadio && S.conn) S.conn.dbKnown = false;
	refresh();
	draftSoon();
}

// Run fn as one undoable change
function change(label, fn) {
	S.history.record(S.model, label);
	const r = fn();
	if (r === false) {
		S.history.cancel();
		return false;
	}
	S.dirty = true;
	refresh();
	draftSoon();
	return true;
}

let draftTimer = null;
function draftSoon() {
	clearTimeout(draftTimer);
	draftTimer = setTimeout(() => {
		try {
			saveDraft({ bytes: secretFreeBytes(encode(S.model)), name: S.fileName, dirty: S.dirty, at: new Date().toISOString() });
		} catch {
			// an invalid model can't be encoded yet; the next change saves it
		}
	}, 800);
}

// report: a failure worth a bug report gets the way to make one
// report: the record of the error shown (diag.error's return): under the message, that it was sent automatically, or
// how to report it
function say(text, kind = "info", { report = null, offerSupport = false } = {}) {
	if (kind === "bad") diag.note(`shown: ${text}`);
	const n = h("div", { class: `notice ${kind}` }, h("p", {}, text));
	const line = report ? reportedLine(report) : null;
	if (line) n.append(line);
	if (offerSupport) supportAfterSuccess(n);
	const close = button("×", () => n.remove(), { quiet: true });
	close.setAttribute("aria-label", t("editor.dismiss"));
	n.prepend(close);
	close.classList.add("ed-dismiss");
	messages.replaceChildren(n);
}

// --- Rendering ---

function problems() {
	return validate(S.model, { bands: S.conn?.radio?.bands_hz || null, features: features() });
}

// The connected radio's firmware features (its probe), which say the channel modes it runs; null without a radio
function rt950Context() { return !!S.model?.rt950 || S.conn?.radio?.id === "rt950"; }
function tableMax(tab) { return rt950Context() ? ({channels:990,contacts:990,zones:10}[tab] ?? TABLE_MAX[tab]) : TABLE_MAX[tab]; }

function features() {
	return S.conn ? S.conn.probe?.features ?? "" : S.model.rt950 ? "RT950_CPS,FM,DMR,M17,P25,YSF,DSTAR,AM_RX,RT950_ADV_RX,RT950_ADV_TX" : null;
}

function refresh() {
	const p = problems();
	const errors = p.filter((x) => x.level === "error").length;
	renderToolbar(errors);
	const counts = {
		channels: S.model.channels.length, zones: S.model.zones.length, contacts: S.model.contacts.length,
		rxLists: S.model.rxLists.length, dtmfContacts: S.model.dtmfContacts.length, aprs: S.model.aprs.length,
		systems: S.model.systems?.length || 0, networks: S.model.networks?.length || 0, iddb: S.model.iddb?.count || 0, problems: p.length,
	};
	// the Systems tab only where a mode that has systems is offered, or the codeplug has systems
	tabs.replaceChildren(...TABS.filter((k) => (!rt950Context() || !["rxLists", "dtmfContacts", "aprs", "systems", "iddb"].includes(k) || S.model[k]?.length) && (k !== "systems" || systemsShown(S.model, features()))).map((k) => {
		const b = h("button", { type: "button", role: "tab", "aria-selected": String(S.tab === k), class: k === "problems" && errors ? "has-errors" : "",
			onclick: () => show(k) }, t(`editor.tab.${k}`), k in counts && k !== "radio" ? h("span", { class: "ed-count" }, String(counts[k])) : null);
		return b;
	}));
	const conn = S.conn ? t("editor.status.connected", { radio: S.conn.radio.name }) +
		(S.conn.transport?.stream?.isBleAdapter ? " · BLE" : S.conn.bluetooth ? " · Bluetooth" : "") : "";
	status.textContent = [S.fileName, S.dirty ? t("editor.status.unsaved") : t("editor.status.saved"), conn].filter(Boolean).join(" · ");
	if (S.restrictedModel) status.textContent += " · " + t("editor.privacy.hidden");
	renderView(p);
}

function show(tab) {
	S.tab = tab;
	S.grid = null;
	refresh();
}

function renderToolbar(errors) {
	const connection = h("select", { "aria-label": t("editor.connection"), onchange: async (event) => {
		const value = event.target.value;
		if (radioBusy) { event.target.value = S.connection; return; }
		await exclusive(async () => {
			await dropConnection();
			S.connection = value;
			refresh();
			if (value === "bluetooth") say(t(bluetoothSupported() ? "editor.bluetooth.help" : "editor.radio_err.no_bluetooth"), "info");
			if (value === "ble") say(t(bleSupported() ? "editor.ble.help" : "editor.radio_err.no_bluetooth"), "info");
		});
	} }, h("option", { value: "cable", selected: S.connection === "cable" }, t("editor.connection.cable")),
		h("option", { value: "bluetooth", selected: S.connection === "bluetooth" }, t("editor.connection.bluetooth")),
		h("option", { value: "ble", selected: S.connection === "ble" }, t("editor.connection.ble")));
	const save = h("details", { class: "ed-menu" }, h("summary", { class: "btn" }, t("editor.save")),
		h("div", { class: "ed-menu-list" },
			button(t("editor.save.bin"), () => saveFile("bin")),
			...(!rt950Context() ? [button(t("clone.export"), () => cloneDialog(false)), button(t("clone.import"), () => cloneDialog(true)), button(t("editor.save.tftp"), () => saveFile("tftp"))] : []),
			...extensions.saveItems(api()).map(([label, fn]) => button(label, fn))));
	save.addEventListener("click", (e) => {
		if (e.target.closest(".ed-menu-list button")) save.open = false;
	});
	const input = h("input", { type: "file", accept: ".bin,.data,.zip,.yaml,.yml,.csv,.txt,.rfcps", hidden: true, onchange: async () => {
		const f = input.files?.[0];
		input.value = "";
		if (f) await openPicked(f.name, new Uint8Array(await f.arrayBuffer()));
	} });
	toolbar.replaceChildren(
		h("div", { class: "ed-group" },
			button(t("editor.new"), newCodeplug),
			button(t("editor.open"), () => input.click()), input,
			save),
		h("div", { class: "ed-group" },
			connection,
			button(t("editor.read"), readRadio),
			button(t("editor.write"), writeRadio, { primary: true }),
			S.conn?.bluetooth ? button(t(S.conn.transport?.stream?.isBleAdapter ? "editor.ble.disconnect" : "editor.bluetooth.disconnect"), () => exclusive(dropConnection), { quiet: true }) : null),
		h("div", { class: "ed-group" },
			button(t("editor.undo"), undo, { disabled: !S.history.canUndo, quiet: true }),
			button(t("editor.redo"), redo, { disabled: !S.history.canRedo, quiet: true })),
	);
}

function renderView(p) {
	const tab = S.tab;
	if (tab === "radio") return view.replaceChildren(radioTab());
	if (tab === "iddb") return view.replaceChildren(extensions.iddbTab(api()));
	if (tab === "systems") return view.replaceChildren(systemsTab(api(), features()));
	if (tab === "problems") return view.replaceChildren(problemsTab(p));
	// the Channels tab: All, or one mode's channels with its own columns (channeltabs.js)
	const sub = tab === "channels" ? tabById(S.chanTab) : null;
	const key = sub ? `channels/${sub.id}` : tab;
	const rowsOf = () => (sub ? S.model.channels.filter((c) => inTab(sub, c)) : S.model[tab]);
	// a table: keep the grid (focus, sort, selection) when only its rows changed
	if (S.grid && S.grid.table === key) {
		S.grid.modes?.replaceChildren(...channelTabButtons());
		S.grid.g.setRows(rowsOf());
		S.grid.update();
		return;
	}
	const g = new Grid({
		columns: sub ? tabColumns(sub.id, S.model, t, { features: features() }) : columns(tab, S.model, t, { features: features() }),
		rows: rowsOf(), t, empty: sub && sub.id !== "all" ? t("editor.ctab.empty", { mode: t(`editor.ctab.${sub.id}`) }) : t(`editor.empty.${tab}`),
		onChange: (row, col, value) => {
			let err = null;
			change(t("editor.undo.edit"), () => {
				err = col.set(row, value);
				return err ? false : undefined;
			});
			return err;
		},
		onSelect: () => S.grid?.update(),
		onOpen: tab === "channels" || tab === "zones" || tab === "rxLists" || tab === "networks" ? (r) => openRecord(tab, r) : null,
		onShortcut: tab === "channels" && sub.id === "all" ? (key) => {
			if (key === "x" || key === "c") return stageChannels(g, key === "x");
			if (key === "v") return pasteChannels(g);
			return false;
		} : null,
	});
	g.filter = S.filter[key] || "";
	g.render();
	const filter = h("input", { type: "search", class: "ed-filter", placeholder: t("editor.filter"), "aria-label": t("editor.filter"), value: g.filter,
		oninput: (e) => {
			S.filter[key] = e.target.value;
			g.setFilter(e.target.value);
		} });
	const actions = h("div", { class: "ed-actions" });
	const update = () => actions.replaceChildren(...tableActions(tab, g));
	const modes = sub ? h("div", { class: "ed-subtabs ctab-bar", role: "tablist", "aria-label": t("editor.ctab.label") }, ...channelTabButtons()) : null;
	S.grid = { table: key, g, update, modes };
	update();
	view.replaceChildren(...(modes ? [modes] : []), h("div", { class: "ed-bar" }, actions, filter), g.el);
}

// The Channels tab's mode tabs, each with its count
function channelTabButtons() {
	return shownTabs(S.model, features()).map((x) => h("button", {
		type: "button", role: "tab", "aria-selected": String(S.chanTab === x.id), class: "ctab",
		onclick: () => { S.chanTab = x.id; S.grid = null; refresh(); },
	}, t(`editor.ctab.${x.id}`), h("span", { class: "ed-count" }, String(S.model.channels.filter((c) => inTab(x, c)).length))));
}

function tableActions(tab, g) {
	const sel = g.selection();
	const hasTarget = g.targets().length > 0;
	const full = S.model[tab].length >= tableMax(tab);
	const numbered = tab !== "zones";
	// a mode tab shows some channels only: no reordering there (moves, inserts, paste, renumber are on All)
	const modeTab = tab === "channels" && S.chanTab !== "all";
	const bulkCols = modeTab ? { cols: tabColumns(S.chanTab, S.model, t, { features: features() }) } : {};
	const out = [
		// first, so it sits above the row checkboxes it acts on; not on a table with nothing it can set (zones, RX lists)
		bulkColumns(tab, S.model, t, { features: features(), ...bulkCols }).length ? button(sel.length ? t("editor.bulk_edit_n", { n: sel.length }) : t("editor.bulk_edit"), () => bulkSet(tab, g), { disabled: sel.length < 2 }) : null,
		button(t("editor.add"), () => addRecord(tab, g), { disabled: full }),
		button(t("editor.duplicate"), () => duplicate(tab, g), { disabled: full || !hasTarget }),
		...(tab === "channels" && !modeTab ? [
			...["above", "below"].map((side) => button(t("editor.channels.insert_" + side), () => insertChannel(g, side),
				{ disabled: full || !g.view[g.focus.row], quiet: true })),
			button(t("editor.channels.cut"), () => stageChannels(g, true), { disabled: !hasTarget, quiet: true }),
			button(t("editor.channels.copy"), () => stageChannels(g, false), { disabled: !hasTarget, quiet: true }),
			button(t("editor.channels.paste_before"), () => pasteChannels(g), { disabled: !canPasteChannels(S.model, S.channelClipboard), quiet: true }),
		] : []),
		button(t("editor.delete"), () => del(tab, g), { disabled: !hasTarget, danger: true }),
		...(modeTab ? [button(t("editor.ctab.show_all"), () => showInAll(g.targets()[0]), { disabled: !hasTarget, quiet: true })] : [
			button(t("editor.move_up"), () => move(tab, g, -1), { disabled: !hasTarget, quiet: true }),
			button(t("editor.move_down"), () => move(tab, g, 1), { disabled: !hasTarget, quiet: true })]),
	].filter(Boolean);
	if (numbered && !modeTab) out.push(button(t("editor.renumber"), () => renumber(tab), { quiet: true }));
	if (tab === "networks") out.push(button(t("editor.net.import_toml"), () => importDefinitions(api())), button(t("editor.net.import_gateway"), () => importDmrGateway(api())));
	out.push(...extensions.tableActions(tab, api()));
	return out;
}

// --- Table actions ---

// A channel of a mode tab, found on All (where its place in the order shows)
function showInAll(row) {
	S.chanTab = "all";
	S.grid = null;
	refresh();
	if (row) S.grid?.g.focusRow(row);
}

function stageChannels(g, cut) {
	const rows = g.targets();
	if (!rows.length) return false;
	S.channelClipboard = holdChannels(rows, cut);
	S.grid.update();
	say(t(cut ? "editor.channels.cut_ready" : "editor.channels.copy_ready", { n: rows.length }));
	return true;
}

function insertChannel(g, side) {
	const target = g.view[g.focus.row];
	if (!target) return false;
	const row = blank("channels");
	return placeChannels(g, holdChannels([row], false), target, side === "below", "editor.channels.insert_" + side);
}

function pasteChannels(g) {
	const clipboard = S.channelClipboard;
	if (!clipboard) return false;
	return placeChannels(g, clipboard, g.view[g.focus.row] ?? null, false,
		clipboard.cut ? "editor.undo.move" : "editor.channels.paste_before");
}

function placeChannels(g, clipboard, before, after, label) {
	const apply = planChannelPaste(S.model, clipboard, before, after);
	if (!apply) return false;
	let first;
	change(t(label), () => {
		first = apply();
		if (clipboard.cut) S.channelClipboard = null;
		g.sort = null;
		g.selected.clear();
	});
	g.focusRow(first);
	return true;
}

function blank(tab) {
	const n = (base) => {
		const names = new Set(S.model[tab].map((x) => x.name));
		let i = S.model[tab].length + 1;
		while (names.has(`${base} ${i}`)) i++;
		return `${base} ${i}`;
	};
	switch (tab) {
	case "channels": return newChannelOfTab(S.model, S.chanTab, { name: n(t("editor.new.channel")) });
	case "contacts": return newContact({ name: n(t("editor.new.contact")), id: 9 });
	case "zones": return { name: n(t("editor.new.zone")), channels: [] };
	case "rxLists": return { number: null, name: n(t("editor.new.rx_list")), contacts: [] };
	case "dtmfContacts": return { number: null, name: n(t("editor.new.dtmf")), code: "0" };
	case "networks": return blankNetwork(S.model, t);
	case "aprs": return { number: null, name: "APRS", ssid: 7, lat: 0, lon: 0, path1: "WIDE1-1", path2: "", symTable: "/", symCode: ">", comment: "", txHz: 0, baud300: false, useFixed: false, qsy: false, silent: false, ambiguity: 0 };
	}
}

function addRecord(tab, g) {
	const r = blank(tab);
	change(t("editor.undo.add"), () => {
		S.model[tab].push(r);
		if (tab !== "zones") assignNumbers(S.model[tab], tableMax(tab));
	});
	g.focusRow(r);
	if (tab === "zones" || tab === "rxLists") openRecord(tab, r);
}

function duplicate(tab, g) {
	const src = g.targets();
	const room = tableMax(tab) - S.model[tab].length;
	change(t("editor.undo.duplicate"), () => {
		for (const r of src.slice(0, room)) {
			const c = { ...r, number: null, name: (r.name + " +").slice(0, tab === "aprs" ? LIMITS.aprsName : LIMITS.name) };
			for (const k of Object.keys(c)) if (Array.isArray(c[k])) c[k] = c[k].slice();
			S.model[tab].push(c);
		}
		if (tab !== "zones") assignNumbers(S.model[tab], tableMax(tab));
	});
}

function del(tab, g) {
	const items = g.targets();
	if (!items.length) return;
	const go = () => change(t("editor.undo.delete"), () => remove(S.model, tab, items));
	if (items.length === 1) return go();
	confirmDialog(t("editor.delete_confirm", { n: items.length }), t("editor.delete"), go);
}

function move(tab, g, d) {
	const items = g.targets();
	change(t("editor.undo.move"), () => {
		if (tab === "zones") {
			const list = S.model.zones;
			const idx = items.map((x) => list.indexOf(x)).sort((a, b) => (d < 0 ? a - b : b - a));
			for (const i of idx) {
				const j = i + d;
				if (j < 0 || j >= list.length || items.includes(list[j])) continue;
				[list[i], list[j]] = [list[j], list[i]];
			}
			return;
		}
		// numbered records swap numbers with their neighbor in number order
		const list = [...S.model[tab]].sort((a, b) => a.number - b.number);
		const idx = items.map((x) => list.indexOf(x)).sort((a, b) => (d < 0 ? a - b : b - a));
		for (const i of idx) {
			const j = i + d;
			if (j < 0 || j >= list.length || items.includes(list[j])) continue;
			[list[i].number, list[j].number] = [list[j].number, list[i].number];
			[list[i], list[j]] = [list[j], list[i]];
		}
		S.model[tab].sort((a, b) => a.number - b.number);
	});
	g.sort = null;
	g.render();
}

function renumber(tab) {
	change(t("editor.undo.renumber"), () => {
		const list = [...S.model[tab]].sort((a, b) => a.number - b.number);
		list.forEach((r, i) => (r.number = i + 1));
		S.model[tab] = list;
	});
}

function bulkSet(tab, g) {
	const rows = g.selection();
	const modeTab = tab === "channels" && S.chanTab !== "all";
	const cols = bulkColumns(tab, S.model, t, { features: features(), rows, ...(modeTab ? { cols: tabColumns(S.chanTab, S.model, t, { features: features() }) } : {}) });
	if (!cols.length) return;
	const pickCol = h("select", { id: "bulk-field" }, ...cols.map((c, i) => h("option", { value: String(i) }, c.label)));
	const slot = h("div", { class: "form-row" });
	const errs = h("p", { class: "notice bad", hidden: true });
	let input;
	const fill = () => {
		const c = cols[pickCol.selectedIndex];
		if (c.type === "select") {
			const opts = c.options(rows[0]);
			input = h("select", {}, ...opts.map(([, label], i) => h("option", { value: String(i) }, label)));
			input._opts = opts;
			if (c.currentBulk) {
				const current = c.currentBulk(rows[0]);
				const mixed = rows.some((r) => c.currentBulk(r) !== current);
				const selected = mixed ? -1 : opts.findIndex(([value]) => value === current);
				if (selected < 0) {
					input.prepend(h("option", { value: "", disabled: true }, t(mixed ? "editor.bulk_mixed_privacy" : "editor.bulk_choose_privacy")));
					input.value = "";
				} else input.value = String(selected);
			}
		} else if (c.type === "bool") {
			input = h("select", {}, h("option", { value: "1" }, t("editor.yes")), h("option", { value: "0" }, t("editor.no")));
		} else input = h("input", { type: "text" });
		input.id = "bulk-value";
		slot.replaceChildren(h("label", { for: "bulk-value" }, t("editor.value")), input);
	};
	pickCol.addEventListener("change", fill);
	fill();
	const fields = h("div", { class: "form-grid form-list" },
		h("div", { class: "form-row" }, h("label", { for: "bulk-field" }, t("editor.field")), pickCol), slot);
	dialog(t("editor.bulk_edit_n", { n: rows.length }), [fields, errs], t("editor.apply"), (close) => {
		const c = cols[pickCol.selectedIndex];
		if (c.type === "select" && input.value === "") return;
		const v = c.type === "select" ? input._opts[Number(input.value)][0] : c.type === "bool" ? input.value === "1" : input.value;
		let err = null;
		change(t("editor.undo.edit"), () => {
			for (const r of rows) {
				err = c.set(r, v);
				if (err) return false;
			}
		});
		if (err) {
			errs.hidden = false;
			errs.textContent = err;
			return;
		}
		close();
	});
}

function openRecord(tab, r) {
	if (tab === "channels") {
		// a channel of a kind keeps its stand-in record (channelmodes.js syncModes), whatever the form's hidden fields hold
		formDialog(t("editor.channel_title", { name: r.name }), channelForm(S.model, t, { features: features() }), r, t, (work) => change(t("editor.undo.edit"), () => {
			Object.assign(r, work);
			syncModes(S.model);
		}));
	} else if (tab === "zones") {
		membersDialog(t("editor.zone_title", { name: r.name }), r.channels, [...S.model.channels].sort((a, b) => a.number - b.number), LIMITS.zoneChannels, t,
			(c) => `${c.number} · ${c.name}`, (list) => change(t("editor.undo.edit"), () => (r.channels = list)));
	} else if (tab === "networks") {
		formDialog(t("editor.net.title", { name: r.name }), networkForm(S.model, t), r, t, (work) => change(t("editor.undo.edit"), () => Object.assign(r, work)));
	} else if (tab === "rxLists") {
		membersDialog(t("editor.rx_list_title", { name: r.name }) + " · " + t("editor.p25.list_scope"), r.contacts, S.model.contacts.filter((c) => c.type === "group"), LIMITS.rxListContacts, t,
			(c) => `${c.name} (${c.id})`, (list) => change(t("editor.undo.edit"), () => (r.contacts = list)));
	}
}

// --- Radio tab: the radio-wide settings, in sections ---

function bootImageField(g) {
	const current = S.model;
	const err = h("span", { class: "small ed-err", "aria-live": "polite" });
	const setImage = (bootImage, bootColor) => change(t("editor.undo.edit"), () => {
		S.model.general = { ...S.model.general, bootImage, bootColor };
	});
	const input = h("input", { id: "g-boot-image", type: "file", accept: "image/png,image/jpeg,image/webp" });
	input.addEventListener("change", async () => {
		const file = input.files[0];
		if (!file) return;
		try {
			const image = await createImageBitmap(file);
			try {
				const fit = (edge) => {
					const canvas = h("canvas", { width: edge, height: edge });
					const ctx = canvas.getContext("2d");
					const scale = edge / Math.max(image.width, image.height);
					const w = Math.max(1, Math.round(image.width * scale));
					const hgt = Math.max(1, Math.round(image.height * scale));
					ctx.drawImage(image, Math.floor((edge - w) / 2), Math.floor((edge - hgt) / 2), w, hgt);
					return ctx.getImageData(0, 0, edge, edge).data;
				};
				if (S.model === current && input.files[0] === file)
					setImage(packBootImage(fit(BOOT_IMAGE_EDGE)), packBootColor(fit(BOOT_COLOR_EDGE)));
			} finally {
				image.close();
			}
		} catch {
			err.textContent = t("editor.general.boot_image_error");
			input.value = "";
		}
	});
	return h("div", { class: "form-row" }, h("label", { for: "g-boot-image" }, t("editor.general.boot_image")),
		input, g.bootImage ? button(t("editor.general.boot_image_reset"), () => setImage(null, null), { quiet: true }) : null,
		h("span", { class: "small muted" }, t("editor.general.boot_image_help")), err);
}

function radioTab() {
	const g = S.model.general;
	const field = (key, label, max, help, parse) => {
		const input = h("input", { type: "text", value: g[key] ?? "", maxlength: max, id: "g-" + key, spellcheck: "false" });
		const err = h("span", { class: "small ed-err" });
		input.addEventListener("change", () => {
			const res = parse(input.value);
			if (res.error) {
				err.textContent = res.error;
				return;
			}
			err.textContent = "";
			change(t("editor.undo.edit"), () => (S.model.general = { ...S.model.general, [key]: res.value }));
		});
		return h("div", { class: "form-row" }, h("label", { for: "g-" + key }, label), input, help ? h("span", { class: "small muted" }, help) : null, err);
	};
	const text = (max) => (v) => (v.length > max ? { error: t("editor.err.too_long", { max }) } : { value: v });
	const num = (lo, hi) => (v) => {
		const n = Number(v.trim() || 0);
		return Number.isInteger(n) && n >= lo && n <= hi ? { value: n } : { error: t("editor.err.range", { min: lo, max: hi }) };
	};
	// a number kept as a key of the settings area (kv.js KEYS): the row gives its range, empty is an absent key
	const areaKey = (name) => (v) => parseAreaKey(KEYS.find((row) => row.name === name), v, t);
	// a bool kept as a key of the settings area: Not set (an absent key, the radio keeps its own), On or Off
	const onOff = (key, label, help = t("editor.general.tone_help")) => {
		const sel = h("select", { id: "g-" + key },
			h("option", { value: "" }, t("editor.general.not_set")),
			h("option", { value: "1" }, t("editor.general.on")),
			h("option", { value: "0" }, t("editor.general.off")));
		sel.value = g[key] == null ? "" : g[key] ? "1" : "0";
		sel.addEventListener("change", () => change(t("editor.undo.edit"),
			() => (S.model.general = { ...S.model.general, [key]: sel.value === "" ? null : sel.value === "1" })));
		return h("div", { class: "form-row" }, h("label", { for: "g-" + key }, label), sel,
			h("span", { class: "small muted" }, help));
	};
	// one section: a heading and its fields in a grid
	const section = (title, ...children) => h("div", {},
		h("h3", {}, title), h("div", { class: "form-grid" }, ...children));
	if (rt950Context()) {
		const enabled = h("input", { type: "checkbox", id: "g-rt950-tx", checked: g.rt950TxEnable !== false });
		enabled.addEventListener("change", () => change(t("editor.undo.edit"), () => (S.model.general = { ...S.model.general, rt950TxEnable: enabled.checked })));
		const assignments = ["A", "B", "C"].map((letter) => field(`rt950Channel${letter}`, t("editor.rt950.start_channel", { vfo: letter }), 3,
			t("editor.rt950.start_channel_help"), num(0, 990)));
		return h("div", { class: "ed-radio-form" },
			h("p", { class: "form-note" }, t("editor.rt950.help")),
			section(t("editor.general.section_identity"),
				field("dmrId", t("editor.general.dmr_id"), 8, t("editor.general.dmr_id_help"), num(0, 0xFFFFFF)),
				field("radioName", t("editor.general.radio_name"), 10, t("editor.rt950.callsign_help"), text(10)),
				field("rt950DstarCall", t("editor.rt950.dstar_call"), 8, null, text(8))),
			section(t("editor.general.section_modes"), ...modeSettingsPart(api(), features()),
				h("label", { for: "g-rt950-tx" }, enabled, " ", t("editor.rt950.tx_enable"))),
			section(t("editor.rt950.startup"), ...assignments,
				field("rt950VfoCount",t("editor.rt950.vfo_count"),1,null,num(2,3)),
				field("rt950ActiveVfo",t("editor.rt950.active_vfo"),1,t("editor.rt950.active_vfo_help"),num(0,2))),
			section(t("editor.rt950.vfos"), ...S.model.vfo.map((v,i)=>v ? button(`VFO ${"ABC"[i]} · ${v.name}`,()=>
				formDialog(`VFO ${"ABC"[i]}`,channelForm(S.model,t,{features:features()}),v,t,(work)=>change(t("editor.undo.edit"),()=>Object.assign(v,work)))) : null)));

	}
	// the boot screen as the radio shows it, drawn from the model on every render: refresh() rebuilds the tab
	// after each change, so an edited boot line shows in the preview at once
	const preview = h("canvas", { width: BOOT_PREVIEW_WIDTH, height: BOOT_PREVIEW_HEIGHT,
		style: "display: block; width: 100%; max-width: 220px; height: auto;",
		role: "img", "aria-label": t("editor.general.boot_preview") }, t("editor.general.boot_preview"));
	const pctx = preview.getContext("2d");
	if (pctx) {
		drawBootPreview(pctx, { line1: g.bootLine1 ?? "", line2: g.bootLine2 ?? "",
			model: S.conn?.radio?.name ?? "DM-32UV", version: S.conn?.probe?.git ?? "",
			photoLabel: t("editor.general.boot_preview_photo"), bootImage: g.bootImage, bootColor: g.bootColor });
	}
	const modeRows = modeSettingsPart(api(), features());
	const keyRows = keyringPart(api(), features());
	const rt10Keys = S.conn?.radio?.id === "rt10" && features().split(",").includes("TALKAROUND")
		? g.rt10TalkaroundKeys.map((enabled, index) => {
			const key = index < 2 ? "SK1" : "SK2";
			const label = t(index % 2 ? "editor.rt10.key_hold" : "editor.rt10.key_press", { key });
			const checkbox = h("input", { type: "checkbox", checked: enabled });
			checkbox.addEventListener("change", () => change(t("editor.undo.edit"), () => {
				const current = S.model.general;
				const assignments = current.rt10TalkaroundKeys.slice();
				assignments[index] = checkbox.checked;
				S.model.general = { ...current, rt10TalkaroundKeys: assignments };
			}));
			return h("label", {}, checkbox, " ", label);
		}) : [];
	const parts = [
		h("div", { class: "ed-radio-form" },
			section(t("editor.general.section_identity"),
				field("dmrId", t("editor.general.dmr_id"), 8, t("editor.general.dmr_id_help"), num(0, 0xFFFFFF)),
				field("radioName", t("editor.general.radio_name"), LIMITS.radioName, t("editor.general.radio_name_help"), text(LIMITS.radioName))),
			...(rt10Keys.length ? [section(t("editor.rt10.talkaround"), ...rt10Keys)] : []),
			section(t("editor.general.section_boot"),
				field("bootLine1", t("editor.general.boot1"), LIMITS.bootText, null, text(LIMITS.bootText)),
				field("bootLine2", t("editor.general.boot2"), LIMITS.bootText, null, text(LIMITS.bootText)),
				bootImageField(g),
				h("div", { class: "form-note" },
					h("p", { class: "small muted" }, t("editor.general.boot_preview")),
					preview,
					g.bootImage ? null : h("p", { class: "small muted" }, t("editor.general.boot_preview_note")))),
			section(t("editor.general.section_times"),
				field("groupHang", t("editor.general.group_hang"), 3, t("editor.general.hang_help"), num(0, 255)),
				field("privateHang", t("editor.general.private_hang"), 3, t("editor.general.hang_help"), num(0, 255))),
			h("p", { class: "small muted" }, t("editor.general.on_radio_display_help")),
			section(t("editor.general.section_audio"),
				onOff("callEndTone", t("editor.general.call_end_tone")),
				onOff("totWarnTone", t("editor.general.tot_warn_tone")),
				onOff("batteryTone", t("editor.general.battery_tone")),
				onOff("txDenyTone", t("editor.general.tx_deny_tone"))),
			section(t("editor.dm32.options"),
				field("splashSeconds", t("editor.dm32.splash"), 2, null, areaKey("splashSeconds")),
				onOff("hideClock", t("editor.dm32.clock"), ""),
				onOff("fmBusy", t("editor.dm32.busy"), t("editor.dm32.busyHelp")),
				onOff("tmoLock", t("editor.dm32.lock"), t("editor.dm32.lockHelp"))),
			section(t("editor.dm32.messages"),
				...Array.from({ length: 4 }, (_, i) => field("quickMsg" + i, "DMR " + (i + 1), 32,
					t("editor.dm32.messageHelp"), (v) => /^[ -~]{0,32}$/.test(v) ?
						{ value: v || null } : { error: t("editor.dm32.messageHelp") }))),
			signalingTones(g),
			section(t("editor.general.section_network"),
				field("arsServer", t("editor.general.ars_server"), 8, t("editor.general.ars_server_help"), areaKey("arsServer")),
				field("ipGateway", t("editor.general.ip_gateway"), 8, t("editor.general.ip_gateway_help"), areaKey("ipGateway"))),
			...(modeRows.length ? [section(t("editor.general.section_modes"), ...modeRows)] : []),
			...(keyRows.length ? [h("div", {}, ...keyRows)] : [])),
	];
	if (S.conn) {
		const p = S.conn.probe;
		parts.push(h("h3", {}, t("editor.connected_radio")), h("dl", { class: "specs" },
			h("dt", {}, t("editor.radio_model")), h("dd", {}, S.conn.radio.name),
			h("dt", {}, t("editor.firmware")), h("dd", {}, p?.git || "?")));
	}
	return h("div", {}, ...parts);
}

// --- Signaling tone roll and preview ---

// The chain as a pitch against time: a bar a step, as wide as it lasts on a fixed axis of SIG_MS_MAX and as high as its
// frequency (0 to SIG_HZ_MAX). A pause is a tick on the baseline. Steps after the first of 0 ms are not drawn; what is
// past the limit is marked. Numbers only, so it is safe to set as markup
function signalingTones(general) {
	const cards = RECORD_KEYS.map((row) => {
		const current = general[row.name];
		const tone = structuredClone(current ?? { dmr: 0, fm: 0,
			hz: Array(SIG_STEPS).fill(0), ms: Array(SIG_STEPS).fill(0) });
		const put = (value) => change(t("editor.undo.edit"), () => {
			S.model.general = { ...S.model.general, [row.name]: value };
		});
		const startup = row.name === "sigStartup";
		const title = t(`editor.sig.${row.name.slice(3).toLowerCase()}`);
		if (startup) tone.dmr = tone.fm = 2; // internal speaker only
		const summary = h("span", { class: "small muted sig-summary" });
		const graphic = h("div", { class: "sig-track", "aria-hidden": "true" });
		const help = h("p", { class: "small", "aria-live": "polite" });
		const apply = button(t("editor.sig.apply"), () => put(tone));
		const preview = button(t("editor.sig.play"), () => playSignalingTone(tone, row), { quiet: true });
		const reset = button(t("editor.sig.reset"), () => put(null), { quiet: true });
		reset.disabled = current == null;
		const outputs = (startup ? [] : ["dmr", "fm"]).map((key) => {
			const id = `g-${row.name}-${key}`;
			const air = key === "dmr" ? row.air : row.fmAir;
			const field = h("select", { id }, ...Array.from({ length: air ? 5 : 3 }, (_, value) =>
				h("option", { value: String(value) }, t(`editor.sig.out.${value}`))));
			field.value = String(tone[key]);
			field.addEventListener("change", () => { tone[key] = Number(field.value); update(); });
			return h("div", { class: "form-row" }, h("label", { for: id }, t(`editor.sig.${key}`)), field);
		});
		const steps = Array.from({ length: SIG_STEPS }, (_, i) => {
			const input = (key, max, increment) => {
				const field = h("input", { type: "number", min: 0, max, step: increment, required: true,
					value: tone[key][i], inputmode: "numeric",
					"aria-label": `${t("editor.sig.step", { n: i + 1 })} · ${t(`editor.sig.${key}`)}` });
				field.addEventListener("input", () => {
					tone[key][i] = field.valueAsNumber;
					field.setAttribute("aria-invalid", String(!field.validity.valid));
					update();
				});
				return h("td", {}, field);
			};
			return h("tr", {}, h("th", { scope: "row" }, String(i + 1)),
				input("hz", SIG_HZ_MAX, SIG_HZ_UNIT), input("ms", SIG_MS_MAX, 10));
		});
		function update() {
			const end = tone.ms.indexOf(0);
			const active = end < 0 ? SIG_STEPS : end;
			const total = tone.ms.slice(0, active).reduce((sum, n) => sum + n, 0);
			const valid = recordValid(row, tone) && total <= SIG_MS_MAX;
			apply.disabled = !valid || (startup && !total) || sameRecord(current, tone) ||
				(current == null && tone.dmr === 0 && tone.fm === 0 && !tone.hz.some(Boolean) && !tone.ms.some(Boolean));
			preview.disabled = !valid || (startup && !total);
			steps.forEach((tr, i) => tr.classList.toggle("sig-dim", i > active));
			help.classList.toggle("ed-err", !valid);
			help.textContent = !valid ? t("editor.problem.sig_range") :
				total === 0 ? t("editor.sig.empty") : t("editor.sig.total", { ms: total, max: SIG_MS_MAX });
			graphic.replaceChildren(...tone.ms.slice(0, active).map((ms, i) =>
				h("span", { class: tone.hz[i] === 0 ? "sig-pause" : "", style:
					`width:${ms / SIG_MS_MAX * 100}%;height:${Math.max(8, tone.hz[i] / SIG_HZ_MAX * 100)}%` })));
		}
		summary.textContent = t(current == null ? "editor.general.not_set" : "editor.sig.saved");
		update();
		return h("details", { class: "sig-card", open: current != null },
			h("summary", {}, h("strong", {}, title), summary),
			h("div", { class: "sig-body" }, h("div", { class: "sig-controls" }, ...outputs, graphic, help,
				h("div", { class: "sig-actions" }, preview, reset, apply)),
				h("table", { class: "sig-steps" },
					h("thead", {}, h("tr", {}, ...["step_col", "hz", "ms"].map((key) =>
						h("th", { scope: "col" }, t(`editor.sig.${key}`))))),
					h("tbody", {}, ...steps))));
	});
	return h("section", { class: "sig-section" }, h("h3", {}, t("editor.sig.title")),
		h("p", { class: "small muted" }, t("editor.sig.help")),
		S.conn && !features().split(",").includes("SIG_TONES") ?
			h("p", { class: "small muted" }, t("editor.sig.firmware")) : null,
		...cards);
}

let signalingAudio;
async function playSignalingTone(tone, row) {
	const Audio = window.AudioContext || window.webkitAudioContext;
	if (!Audio) return say(t("editor.sig.no_audio"), "bad");
	try {
		signalingAudio ??= new Audio();
		const ctx = signalingAudio;
		await ctx.resume();
		let at = ctx.currentTime + 0.025;
		const fallback = row.name === "sigBegin" ? [[1600, 50], [0, 40], [1600, 50]] :
			[[1200, 50], [0, 30], [900, 70]];
		const sequence = tone.ms[0] === 0 ? fallback : tone.ms.map((ms, i) => [tone.hz[i], ms]);
		for (const [hz, ms] of sequence) {
			if (ms === 0) break;
			const end = at + ms / 1000;
			if (hz !== 0) {
				const oscillator = ctx.createOscillator();
				const gain = ctx.createGain();
				oscillator.frequency.value = hz;
				gain.gain.setValueAtTime(0, at);
				gain.gain.linearRampToValueAtTime(0.18, at + 0.002);
				gain.gain.setValueAtTime(0.18, end - 0.002);
				gain.gain.linearRampToValueAtTime(0, end);
				oscillator.connect(gain).connect(ctx.destination);
				oscillator.start(at);
				oscillator.stop(end);
			}
			at = end;
		}
	} catch {
		say(t("editor.sig.no_audio"), "bad");
	}
}

// --- Problems tab ---

function problemsTab(p) {
	if (!p.length) return notice(t("editor.problems.none"), "ok");
	const rows = p.map((x) => {
		const what = x.item ? (x.item.number ? `${t(`editor.tab.${x.table}`)} ${x.item.number} · ${x.item.name}` : `${t(`editor.tab.${x.table}`)} · ${x.item.name}`) : t(`editor.tab.${x.table === "general" ? "radio" : x.table}`);
		const go = x.item ? button(t("editor.problems.show"), () => {
			if (x.table === "channels") S.chanTab = "all";	// every channel is on All
			show(x.table);
			S.grid?.g.focusRow(x.item);
		}, { quiet: true }) : button(t("editor.problems.show"), () => show(x.table === "general" ? "radio" : x.table), { quiet: true });
		const actions = [go];
		if (x.table === "channels" && x.code === "duplicate") {
			const label = t("editor.problems.unique");
			actions.push(button(label, () => change(label, () => {
				const names = new Set(S.model.channels.map((c) => c.name));
				let candidate, n = 2;
				do {
					const suffix = " " + n++;
					candidate = x.item.name.slice(0, LIMITS.name - suffix.length) + suffix;
				} while (names.has(candidate));
				x.item.name = candidate;
			}), { quiet: true }));
		}
		return h("tr", {}, h("td", {}, h("span", { class: `badge ${x.level === "error" ? "badge-bad" : "badge-testing"}` }, t(`editor.level.${x.level}`))),
			h("td", {}, what), h("td", {}, t(`editor.problem.${x.code}`, { ...x.params, field: x.field ? t(`editor.field.${x.field}`) : "" })), h("td", {}, ...actions));
	});
	return h("div", { class: "table-wrap" }, h("table", { class: "data" }, h("tbody", {}, ...rows)));
}

// --- Files ---

function chooseStockAes(plan) {
	return new Promise((done) => {
		let result = null;
		const inputs = plan.rows.map(({ slot, name, channels }) => {
			const id = `stock-aes-${slot}`;
			const entry = h("input", { id, type: "text", inputmode: "numeric", maxlength: "3", autocomplete: "off",
				"aria-label": t("editor.stock_aes.id", { slot }) });
			const row = h("div", { class: "form-row" }, h("label", { for: id }, t("editor.stock_aes.row", { slot, name, channels })), entry);
			return { slot, entry, row };
		});
		const error = h("p", { class: "ed-err", "aria-live": "polite" });
		dialog(t("editor.stock_aes.title"), [h("p", {}, t("editor.stock_aes.help")), ...inputs.map((x) => x.row), error],
			t("editor.stock_aes.apply"), (close) => {
				const chosen = plan.apply(new Map(inputs.map(({ slot, entry }) => [slot, entry.value])));
				if (chosen.error || !chosen.keys) {
					error.textContent = t(`editor.stock_aes.${chosen.error || "none"}`);
					return;
				}
				result = chosen;
				close();
			}, () => done(result), { cancel: t("editor.stock_aes.skip") });
	});
}

async function openPicked(name, bytes) {
	try {
		const f = await openFile(name, bytes);
		if (f.kind === "image") {
			load(decode(f.image), name.replace(/\.[^.]+$/, ""), { companion: /\.bin$/i.test(name) ? f.image : null });
			say(t("editor.opened", { name }), "ok");
		} else if (f.kind === "converted") {
			// another firmware's codeplug (a stock radio's backup, say): converted, never shown as raw bytes
			const migrated = f.stockAes ? await chooseStockAes(f.stockAes) : null;
			if (migrated) {
				const locked = f.notes.find((x) => x.code === "stock_aes_rx_only");
				if (locked) locked.n -= migrated.channels;
				f.notes = f.notes.filter((x) => x.n > 0);
			}
			load(migrated ? f.model : decode(f.image), name.replace(/\.[^.]+$/, ""), { stockAes: migrated !== null });
			const c = f.counts;
			diag.note("codeplug converted", { from: f.from, ...c, notes: f.notes });
			const summary = t("editor.converted", { name, format: t(`editor.format.${f.from}`), channels: c.channels, zones: c.zones,
				contacts: c.contacts, rxLists: c.rxLists });
			say(migrated ? `${summary} ${t("editor.stock_aes.imported", { n: migrated.keys })}` : summary, f.notes.length ? "warn" : "ok");
			if (f.notes.length) {
				dialog(t("editor.converted_left_out"), [h("ul", {}, ...f.notes.map((x) => h("li", {}, t(`editor.qdmr.note.${x.code}`, { n: x.n }))))],
					null, null, () => {}, { cancel: t("editor.close") });
			}
		} else if (f.kind === "foreign") {
			diag.note("codeplug not readable", { format: f.format, size: bytes.length });
			say(f.format === "tyt-uv380-rdt" ? t("editor.err.foreign_rdt") : t("editor.err.foreign", { format: t(`editor.format.${f.format}`) }), "bad");
		} else {
			const handled = await extensions.openText(f, name, api());
			if (!handled) say(t("editor.err.unknown_file", { name }), "bad");
		}
	} catch (e) {
		const rec = diag.error("open file", e, { name, size: bytes?.length });
		say(e instanceof FileError ? t(`editor.err.${e.code}`, { name }) : t("editor.err.open_failed", { error: e.message }), "bad", { report: rec });
	}
}

function cloneDialog(restore) {
	const prefs = h("input", { type: "checkbox", checked: true });
	const codeplug = h("input", { type: "checkbox", checked: true });
	const file = h("input", { type: "file", accept: ".zip" });
	const title = t(restore ? "clone.import" : "clone.export");
	const body = [h("p", {}, t(restore ? "clone.import_help" : "clone.export_help")),
		h("label", {}, prefs, " ", t("clone.settings")), h("label", {}, codeplug, " ", t("clone.codeplug"))];
	if (restore) body.push(file);
	dialog(title, body, title, (close) => {
		const selected = file.files?.[0];
		if ((!prefs.checked && !codeplug.checked) || (restore && !selected)) return;
		close();
		const go = () => exclusive(async () => {
			try {
				const data = restore ? await readClone(new Uint8Array(await selected.arrayBuffer())) : null;
				if (restore && ((prefs.checked && !data.prefs) || (codeplug.checked && !data.image)))
					throw new Error(t("clone.missing"));
				let values = null;
				if (prefs.checked) {
					const c = await connect();
					if (!c) return;
					await onLine(c);
					if (restore) await applyPrefs(c.transport.link, data.prefs);
					else values = await readPrefs(c.transport.link);
				}
				if (!restore) download("dm32-portable.zip", await cloneFile(values, codeplug.checked ? encode(S.model) : null), "application/zip");
				else if (codeplug.checked) load(decode(data.image), "dm32-portable", { restricted: true });
				say(t(restore && codeplug.checked ? "clone.review" : "clone.done"), "ok");
			} catch (e) { say(e.message, "bad"); }
		});
		if (restore && codeplug.checked && S.dirty) confirmDialog(t("editor.new_confirm"), title, go);
		else go();
	});
}

function saveFile(kind) {
	const errors = problems().filter((p) => p.level === "error");
	if (errors.length) return say(t("editor.err.fix_first", { n: errors.length }), "bad");
	const img = encode(S.model);
	if (kind !== "tftp" && !S.model.rt950) {
		try {
			return saveImage(kind, publicCodeplug(img));
		} catch {
			return say(t("editor.protected.save_error"), "bad");
		}
	}
	withoutSecrets(img.bytes);
	saveImage(kind, img);
}

function saveImage(kind, img) {
	if (kind === "tftp") {
		download("codeplug.bin", tftpBytes(img, iddbEnd(S.conn?.radio)));
		say(t("editor.saved_tftp"), "info", { offerSupport: true });
		return;
	}
	download(`${datedName(S.fileName)}.bin`, saveBytes(img));
	say(t("support.saved"), "ok", { offerSupport: true });
	S.dirty = false;
	refresh();
	draftSoon();
}

function newCodeplug() {
	const go = () => {
		load(rt950Context() ? decode(imageFromNative(blankNative())) : empty(), rt950Context() ? "rt950-codeplug" : "codeplug");
		clearDraft();
	};
	if (S.dirty) confirmDialog(t("editor.new_confirm"), t("editor.new"), go);
	else go();
}

// --- Radio ---

async function connect() {
	// a connection whose port went away (a radio unplugged, or restarted after a write) is made again: kept, every
	// later read or write went to nothing and failed with no answer
	if (S.conn?.transport.lost) {
		diag.note("radio connection lost: connecting again");
		await dropConnection();
	}
	if (S.conn) return S.conn;
	let stream, cable = false, bluetooth = false;
	if (S.sim) {
		// #sim-compact: firmware that reads a format C ID database; &release=vYY.M: a radio that runs that release;
		// &git_time=N: a build of a commit from that time (Unix seconds)
		const hash = location.hash;
		S.fake = S.fake || new FakeCpsRadio({ board: "DM-32UV", image: CodeplugImage.blank().bytes, foreign: hash === "#sim-foreign",
			// #sim-modes: firmware that runs every channel mode the editor knows (modes.js)
			features: hash.startsWith("#sim-compact") ? "FM,DMR,SPLASH_COLOR,IDDB_COMPACT,SIG_TONES" : hash.startsWith("#sim-modes") ? "FM,DMR,SPLASH_COLOR,DMR_TRUNK,P25,P25_TRUNK,NXDN,SIG_TONES" : "FM,DMR,SPLASH_COLOR,SIG_TONES", release: hash.match(/[#&]release=([\w.]+)/)?.[1],
			gitTime: Number(hash.match(/[#&]git_time=(\d+)/)?.[1]) || 0 });
		stream = S.fake.stream();
	} else if (S.connection === "bluetooth") {
		if (!bluetoothSupported()) throw new TransportError("no_bluetooth");
		stream = await BluetoothStream.request();
		bluetooth = true;
	} else if (S.connection === "ble") {
		if (!bleSupported()) throw new TransportError("no_bluetooth");
		stream = await BleStream.request();
		bluetooth = true;
	} else {
		if (!serialSupported()) throw new TransportError("no_serial");
		const known = await knownRadioPort([RFOUNDRY_USB, ...CABLES]);
		let port = known?.port;
		if (!port) {
			try {
				port = await serialApi().requestPort({});
			} catch (e) {
				if (e?.name !== "NotFoundError") throw e;
				say(t("editor.connect.none"), "warn");
				return null;
			}
		}
		const info = port.getInfo?.() || {};
		cable = !(info.usbVendorId === RFOUNDRY_USB.usbVendorId && info.usbProductId === RFOUNDRY_USB.usbProductId);
		diag.note(known ? "port known" : "port chosen", { cable, ...info });
		stream = known?.stream || await SerialStream.open(port);
	}
	const tr = new CpsSerial(stream, { cable, bluetooth });
	const tc0 = performance.now();
	try {
		const { radio, probe } = await tr.identify(S.radios);
		const connectMs = Math.round(performance.now() - tc0);
		diag.note("radio found", { radio: radio.id, board: probe.board, git: probe.git, features: probe.features });
		if (tr.stream?.isBleAdapter) {
			const feats = String(probe.features || "").split(",");
			console.info("[BLE] connected", { ms: connectMs, board: probe.board, git: probe.git, fast: !!tr.fast, compact: !!tr.compact,
				staging: tr.fast?.stageMax || 0, flash: tr.flash,
				features: ["CPS_FAST", "IDDB_COMPACT", "SPLASH_COLOR", "DEBUGLINK", "HOSTLINK"].filter((f) => feats.includes(f)) });
		}
		// dbKnown: the radio's ID database is the model's (read or written since the model was loaded)
		S.conn = { transport: tr, radio: sizedRadio(tr), probe, image: null, uid: null, cable, bluetooth, dbKnown: false };
		return S.conn;
	} catch (e) {
		await tr.close();
		throw e;
	}
}

// The radio as radios.json has it, its codeplug's room cut to what this one says it has (transport.js end), so the ID
// database is sized for it
function sizedRadio(tr) {
	const r = tr.radio, cp = r.codeplug;
	return tr.end < cp.end - cp.base ? { ...r, codeplug: { ...cp, end: cp.base + tr.end } } : r;
}

function radioError(e) {
	if (e instanceof RangeError && e.message === "codeplug settings area full" && Number.isInteger(e.max))
		return t("editor.problem.settings_area_full", { used: e.used, max: e.max });
	if (e instanceof TransportError) {
		const p = { ...e.params };
		if (typeof p.addr === "number") p.addr = `0x${p.addr.toString(16).toUpperCase()}`;
		// identify() throws no_answer_bluetooth for every Bluetooth stream; show the BLE adapter wording
		if (e.code === "no_answer_bluetooth" && S.connection === "ble") return t("editor.radio_err.no_answer_ble");
		return t(`editor.radio_err.${e.code}`, p);
	}
	if (e instanceof FastError && e.status === "no answer") {
		return t(S.connection === "ble" ? "editor.radio_err.no_answer_ble"
			: S.connection === "bluetooth" ? "editor.radio_err.no_answer_bluetooth" : "editor.radio_err.no_answer");
	}
	if (e?.name === "NotFoundError" && !/disconnect/i.test(e.message || "")) return null;	// the user closed the port chooser
	if (S.connection === "ble" && ["NetworkError", "InvalidStateError"].includes(e?.name)) {
		return `${t("editor.ble.lost")} (${e.message})`;
	}
	// A blocked site permission or a chooser opened without a click: the serial browser errors below have no texts in
	// the editor's catalog (flash.err.*), so give the BLE adapter its own wording.
	if (S.connection === "ble" && ["NotAllowedError", "SecurityError"].includes(e?.name)) {
		return `${t("editor.ble.denied")} (${e.message})`;
	}
	if (S.connection === "bluetooth" && ["NetworkError", "InvalidStateError"].includes(e?.name)) {
		return `${t("editor.bluetooth.lost")} (${e.message})`;
	}
	// the browser's own serial errors (a port another program holds, a radio unplugged): what to do, then its words
	const key = browserErrorKey(e);
	if (key) return `${t(key)} (${e.message})`;
	return t("editor.radio_err.other", { error: e?.message || String(e) });
}

// A failure with a radio: into the log and the console with what was being done, then shown with the way to report it
async function fail(stage, e) {
	const rec = diag.error(stage, e);
	await dropConnection();
	const msg = radioError(e);
	if (msg) say(msg, "bad", { report: rec });
}

// A radio fresh from its original firmware may still hold that firmware's data where RadioFoundry keeps its settings: it then
// refuses every write (settings-store.md 5). Offer to prepare it; true when the radio can take the write
async function ensureStorage(c) {
	if (c.storage?.region === "ours") return true;
	c.storage = await c.transport.storage();
	diag.note("storage region", c.storage);
	if (c.storage?.region !== "foreign") return true;
	const go = await new Promise((resolve) => {
		let ok = false;
		dialog(t("editor.storage.title"), [h("p", {}, t("editor.storage.text", { radio: c.radio.name })), h("p", {}, t("editor.storage.text2"))],
			t("editor.storage.prepare"), (close) => { ok = true; close(); }, () => resolve(ok));
	});
	if (!go) return false;
	const done = await withProgress(t("editor.storage.preparing", { radio: c.radio.name }), async (bar) => {
		bar.set(0, 1);
		return c.transport.claimStorage();
	});
	diag.note("storage claim", { done });
	if (!done) throw new TransportError("storage_claim_failed");
	c.storage = { region: "ours" };
	say(t("editor.storage.done", { radio: c.radio.name }), "ok");
	c.prepared = true;	// said again with the write's outcome, which replaces this message
	return true;
}

async function withProgress(title, fn) {
	const bar = progressBar();
	const ctrl = new AbortController();
	const d = dialog(title, [bar.el], null, null, () => ctrl.abort(), { cancel: t("editor.stop") });
	try {
		return await fn(bar, ctrl.signal);
	} finally {
		d.close();
	}
}

// One radio operation at a time. Connecting shows no dialog while it probes (up to 2 s), so a second click on Read
// started a second connection to the same port: it failed with "The port is already open", and its failure dropped
// the first connection too
let radioBusy = false;
async function exclusive(fn) {
	if (radioBusy) return diag.note("radio busy: click ignored");
	radioBusy = true;
	try {
		return await fn();
	} finally {
		radioBusy = false;
	}
}

// The radio on the line now. A write sends only the bytes that differ from c.image, so c.image must be this radio's:
// a programming cable stays open while one radio is swapped for the next, and the bytes the last one had are not the
// new one's. A different chip UID, or none (firmware that doesn't say), drops c.image and the write reads first
async function onLine(c) {
	const uid = await c.transport.who(S.radios);
	c.radio = sizedRadio(c.transport);
	if (c.image && (!uid || uid !== c.uid)) {
		diag.note("radio changed: read before write", { was: c.uid, now: uid });
		S.areaSource = null;
		c.image = null;
		c.dbKnown = false;
	}
	c.uid = uid;
}

// The offer to convert a format N database to C, after a read: at most once in 12 hours for each radio model,
// whatever the answer (a converted database isn't offered again anyway)
const CONVERT_QUIET = 12 * 3600 * 1000;

function convertDue(radio) {
	const key = `rfoundry-editor-iddb-convert:${radio}`;
	try {
		if (Date.now() - Number(localStorage.getItem(key) || 0) < CONVERT_QUIET) return false;
		localStorage.setItem(key, String(Date.now()));
	} catch { /* without storage the offer comes after every read */ }
	return true;
}

// A read of the ID database expected to take this long or longer (seconds) is offered, not made
const IDDB_ASK = 20;

function askIddb(c, db, bytes, seconds) {
	return new Promise((done) => {
		let yes = false;
		dialog(t("editor.iddb_read.title"), [h("p", {}, t("editor.iddb_read.text", { radio: c.radio.name, n: db.count,
			size: kb(bytes), time: duration(seconds) })), h("p", {}, t("editor.iddb_read.skip_help"))],
		t("editor.iddb_read.read"), (close) => {
			yes = true;
			close();
		}, () => done(yes), { cancel: t("editor.iddb_read.skip") });
	});
}

const kb = (n) => n >= 1e6 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;

function duration(s) {
	return s < 90 ? t("editor.about_seconds", { n: Math.ceil(s / 5) * 5 }) : t("editor.about_minutes", { n: Math.round(s / 60) });
}

// The ID database a read skipped, read now into the codeplug (the DMR ID Database tab's button)
// The radio on the line holds the codeplug last read from it (img): its regions read again and compared
async function sameCodeplug(c, img) {
	const now = await withProgress(t("editor.reading", { radio: c.radio.name }), (bar, signal) =>
		c.transport.read({ iddb: false, signal, cache: img, progress: (n, total) => bar.set(n, total) }));
	const at = (x, a, b) => x.bytes.subarray(a, Math.min(b, x.bytes.length));
	const offset = kvTail(img.bytes);
	if (offset && !equal(at(now, offset, kvEnd(offset)), at(img, offset, kvEnd(offset)))) return false;
	return EDITOR_REGIONS.every(([a, b]) => equal(at(now, a, b), at(img, a, b)));
}

async function authorizeRead(c) {
	if (!c.transport.needsReadPin) return true;
	const pin = await new Promise((resolve) => {
		let digits = null;
		const input = h("input", { id: "read-pin", type: "password", inputmode: "numeric", maxlength: "6",
			autocomplete: "off", pattern: "[0-9]{6}", required: true });
		const d = dialog(t("editor.pin.title"), [h("label", { for: "read-pin" }, t("editor.pin.label")), input],
			t("editor.read"), (close) => {
				if (!input.reportValidity()) return;
				digits = new TextEncoder().encode(input.value);
				input.value = "";
				close();
			}, () => { input.value = ""; resolve(digits); });
		input.addEventListener("keydown", (e) => {
			if (e.key === "Enter") { e.preventDefault(); d.querySelector(".confirm-actions button:last-child").click(); }
		});
		input.focus();
	});
	if (!pin) return false;
	try { await c.transport.beginProtectedRead(pin); }
	catch (e) { pin.fill(0); throw e; }
	return true;
}

function readSkippedIddb() {
	return exclusive(async () => {
		const c = S.conn;
		try {
			if (!c?.image || !S.iddbSkipped || S.iddbChanged) return;
			const [was, known] = [c.image, c.dbKnown];
			await onLine(c);
			if (!await authorizeRead(c)) return;
			// firmware that doesn't give its chip UID: the codeplug read again (with the fast protocol only the blocks that
			// changed move) and unchanged is the same radio
			if (!c.image && !c.uid && await sameCodeplug(c, was)) {
				c.image = was;
				c.dbKnown = known;
			}
			if (!c.image) return say(t("editor.iddb_read.swapped"), "warn");
			// the header from the radio, not from c.image: a write since the read left the model's erased header there
			const img = await withProgress(t("editor.reading_iddb", { radio: c.radio.name }), async (bar, signal) =>
				c.transport.readIddb(await c.transport.readIddbHeader({ signal }), { signal, cache: c.image,
					progress: (n, total) => bar.set(n, total) }));
			// the database's bytes into the codeplug being edited (its other edits kept) and into the radio's as last read
			if (dbHeader(img.bytes)) {
				for (const [a, b] of iddbRanges(img)) {
					for (const dst of [S.model.base, c.image]) {
						dst.ensure(b);
						dst.bytes.set(img.bytes.subarray(a, b), a);
					}
				}
			}
			S.model.iddb = dbHeader(S.model.base.bytes);
			c.dbKnown = true;
			S.iddbSkipped = null;
			diag.note("iddb read", { bytes: img.bytes.length });
			refresh();
			draftSoon();
		} catch (e) {
			await fail("read ID database", e);
		} finally {
			S.conn?.transport.endProtectedRead();
		}
	});
}

async function readRadio() {
	const go = () => exclusive(async () => {
		try {
			const c = await connect();
			if (!c) return;
			await onLine(c);
			const restricted = c.transport.needsReadPin;
			if (!await authorizeRead(c)) return;
			// the ID database can be megabytes: its header first, and a long read of it offered, not made. Then one read
			// (one progress bar) of the codeplug and, when wanted, the database
			const cached = !!c.image && c.dbKnown;
			const headT0 = performance.now();
			const head = await c.transport.readIddbHeader();
			const headMs = Math.round(performance.now() - headT0);
			const db = dbHeader(head.bytes);
			const dbBytes = c.transport.iddbBytes(head);
			const bleLink = !!(c.transport.stream && c.transport.stream.isBleAdapter);
			// BLE adapter: c.rate counts uncompressed block bytes over a compressed fast read, which overstates the
			// ID database's speed; cap the estimate and always offer the choice while the database is not yet read
			// in this session (skipped once, the next Read asks again)
			const rate = bleLink ? Math.min(c.rate || 10000, 10240) : (c.rate || (c.bluetooth ? 1000 : c.cable ? 9000 : 30000));
			const seconds = cached ? 0 : Math.ceil(dbBytes / rate);
			let readDb = false;
			if (dbBytes > 0) readDb = cached || (bleLink ? await askIddb(c, db, dbBytes, seconds) : seconds < IDDB_ASK || await askIddb(c, db, dbBytes, seconds));
			const t0 = performance.now(), moved = c.transport.moved;
			if (bleLink) console.info("[BLE] read start", { fast: !!c.transport.fast, iddb: readDb, dbBytes, seconds, cached, headMs });
			// the header just read serves as the cache for its own block on a first read
			const img = await withProgress(t("editor.reading", { radio: c.radio.name }), (bar, signal) =>
				c.transport.read({ iddb: readDb, signal, cache: c.image || head, progress: (n, total) => bar.set(n, total) }));
			// how fast this radio and cable read, for the next estimate (a read from the cache says nothing): by the bytes
			// that crossed the link, not the progress, which also counts blank blocks the fast protocol skips. A read of a
			// few blocks is mostly round trips: too few to tell
			const took = c.transport.moved - moved;
			if (!c.image && took >= 65536) c.rate = took / Math.max(0.25, (performance.now() - t0) / 1000);
			const rms = Math.round(performance.now() - t0);
			diag.note("read done", { bytes: img.bytes.length, moved: took, ms: rms, kbps: took && rms ? +(took / 1024 / (rms / 1000)).toFixed(2) : 0, iddb: readDb, dbBytes, seconds });
			if (bleLink) {
				console.info("[BLE] read done", { ms: rms, headMs, moved: took, kbps: took && rms ? +(took / 1024 / (rms / 1000)).toFixed(2) : 0,
					fast: !!c.transport.fast, iddb: readDb, iddbBytes: readDb ? dbBytes : 0, dbBytes, bytes: img.bytes.length });
			}
			c.image = img.clone();
			c.imageRestricted = restricted;
			if (db && !readDb) {
				// the model without the database (its header erased): a write leaves the radio's as it is
				img.bytes.fill(0xFF, IDDB_HEADER[0], IDDB_HEADER[1]);
			}
			load(decode(img), `${c.radio.id}-codeplug`, { fromRadio: true, restricted });
			c.dbKnown = !db || readDb;
			S.iddbSkipped = db && !readDb ? { count: db.count, bytes: dbBytes, seconds } : null;
			if (S.iddbSkipped) refresh();
			say(t("editor.read_done", { radio: c.radio.name, channels: S.model.channels.length, contacts: S.model.contacts.length }), "ok", { offerSupport: true });
			// the database's format against what this radio's firmware reads (iddb-compact.md 6)
			const fmt = S.model.iddb?.format;
			if (fmt === "C" && !c.transport.compact) {
				S.iddbChanged = true;
				say(t("editor.iddb.old_radio_reads_none"), "warn");
			} else if (fmt === "N" && c.transport.compact && convertDue(c.radio.id)) {
				confirmDialog(t("editor.iddb.upgrade", { radio: c.radio.name }), t("editor.iddb.convert"), upgradeIddb,
					{ onClose: () => offerUpdate(c) });
				return;
			}
			offerUpdate(c);
		} catch (e) {
			await fail("read codeplug", e);
		} finally {
			S.conn?.transport.endProtectedRead();
		}
	});
	if (S.dirty) confirmDialog(t("editor.read_confirm"), t("editor.read"), go);
	else go();
}

// Features a newer release may add that change what the editor can do with the radio, with what each gains
const UPDATE_GAINS = ["CPS_FAST", "IDDB_COMPACT", "DMR_TRUNK", "P25", "P25_TRUNK", "NXDN", "YSF"];
let releaseList = null;

// After a read: a newer release for this radio (releases.json, updateFor), offered once per tab for each radio, running
// build and release
async function offerUpdate(c) {
	const v = c.transport.probe?.version || {};
	const gitTime = Number(v.git_time) || 0;
	if (!v.release && !gitTime) return;
	if (!releaseList) {
		try {
			releaseList = (await (await fetch(`${ROOT}data/releases.json`)).json()).releases || [];
		} catch {
			return;
		}
	}
	const rel = updateFor(releaseList, c.radio.id, v.release, gitTime);
	if (!rel) return;
	// a release by its name, any other build by its commit and that commit's date
	const running = v.release || t("editor.update.build", { git: v.git, date: fmtDate(new Date(gitTime * 1000), { dateStyle: "medium" }) });
	const key = `rfoundry-editor-update:${c.radio.id}:${v.release || v.git}:${rel.version}`;
	try {
		if (sessionStorage.getItem(key)) return;
		sessionStorage.setItem(key, "1");
	} catch { /* without storage the offer comes after every read */ }
	const has = String(c.transport.probe.features || "").split(",");
	const gains = UPDATE_GAINS.filter((f) => String(rel.features || "").split(",").includes(f) && !has.includes(f));
	diag.note("update offered", { running: v.release || v.git, release: rel.version, gains });
	const body = [h("p", {}, t("editor.update.text", { radio: c.radio.name, version: rel.version, running }))];
	if (c.bluetooth) body.push(h("p", {}, t(S.connection === "ble" ? "editor.ble.firmware" : "editor.bluetooth.firmware_cable")));
	if (gains.length) body.push(h("p", {}, t("editor.update.gains")), h("ul", {}, ...gains.map((f) => h("li", {}, t(`editor.update.gain.${f}`)))));
	dialog(t("editor.update.title"), body, t("editor.update.go"), async (close) => {
		// the flasher's tab needs the port: this one lets go of it (opened first, in the click, so no popup blocker stops it)
		window.open(`${HOME}flash/index.html#update`, "_blank", "noopener");
		close();
		if (S.conn === c) await dropConnection();
	}, () => {}, { cancel: t("editor.update.later") });
}

function writeRadio() {
	return exclusive(planWrite);
}

async function planWrite() {
	const errors = problems().filter((p) => p.level === "error");
	if (errors.length) {
		say(t("editor.err.fix_first", { n: errors.length }), "bad");
		return show("problems");
	}
	let stage = "connect";
	try {
		const c = await connect();
		if (!c) return;
		await c.transport.identify(S.radios);
		if (c.transport.probe.version?.programming_locked === "1") throw new TransportError("programming_locked");
		stage = "prepare radio";
		if (!await ensureStorage(c)) return;
		stage = "encode codeplug";
		const file = encode(S.model);
		// The visible model still has no keys after a restricted read. Do not make
		// a private write image its edit baseline: the next encode would remove them.
		// A reopened .bin can also lack the radio's keys. Keep the editor
		// snapshot separate on every write, including the second one.
		const editBase = file.clone();
		stage = "check radio";
		await onLine(c);
		if (c.transport.probe.version?.programming_locked === "1") throw new TransportError("programming_locked");
		stage = "read before write";
		await writeBaseline(c, () => withProgress(t("editor.comparing", { radio: c.radio.name }), (bar, signal) =>
			c.transport.read({ iddb: false, signal, progress: (n, total) => bar.set(n, total) })), S.restrictedModel || S.restoreKeys || !!S.companion);
		// the ID database goes when it was edited, or when this radio's may differ: a file or draft opened since, or
		// another radio on the cable. The fast protocol then sends only its blocks that differ
		const iddb = S.iddbChanged || (!!dbHeader(file.bytes) && !c.dbKnown);
		// a compact database to a radio that reads only format N goes as format N (iddb-compact.md 6)
		let older = null;
		if (iddb && dbHeader(file.bytes)?.format === "C" && !c.transport.compact) older = convertDb(file, "N", { end: c.transport.end });
		stage = "plan write";
		// the same codeplug with this radio's own name, ID and boot text kept, and what each would send
		// (compared byte for byte: two plans can send the same number of bytes. The second is planned only when there
		// is something to keep: each plan is a pass over every block's CRC)
		const problem = settingsForWrite(file.bytes, c.image.bytes, S.model, { fromRadio: S.areaSource === c, stockAes: S.stockAes });
		if (problem) return say(t(`editor.stock_aes.${problem.code}`, { id: problem.id }), "bad");
		finishPrivacyWrite(file.bytes, c.image.bytes, S.model, {
			restricted: S.restrictedModel || !!S.companion, restore: S.restoreKeys,
			incoming: S.restoreKeys ? privacyArea(editBase.bytes).entries : [],
		});
		if (c.transport.colorSplash) bootColorForWrite(file.bytes, c.image.bytes, S.model.base?.bytes, S.model.general, S.areaSource !== c);
		const kept = keepIdentity(file, c.image);
		const differs = IDENTITY.some(([a, b]) => kept.bytes.subarray(a, b).some((x, i) => x !== file.bytes[a + i]));
		const plans = { file: await c.transport.plan(file, c.image, { iddb }) };
		plans.kept = differs ? await c.transport.plan(kept, c.image, { iddb }) : plans.file;
		let keep = keepPref() && differs;
		const choice = () => (keep ? { want: kept, ...plans.kept } : { want: file, ...plans.file });
		diag.note("write plan", { bytes: choice().bytes, sectors: choice().plan.length, iddb, keep });
		const prepared = c.prepared ? `${t("editor.storage.done", { radio: c.radio.name })} ` : "";
		c.prepared = false;
		// by the plan, not its bytes: a block written blank counts no bytes
		if (!choice().plan.length) return say(prepared + t("editor.write_nothing", { radio: c.radio.name }), "ok");
		const summary = h("p", {});
		const summarize = () => {
			const { bytes } = choice();
			const text = [t("editor.write_summary", { radio: c.radio.name, bytes: fmtNum(bytes), seconds: estimate(bytes, c.cable, choice().blocks, c.bluetooth) })];
			if (iddb) text.push(t(c.transport.fast ? "editor.write_iddb_fast" : "editor.write_iddb", { n: dbHeader(file.bytes)?.count ?? 0 }));
			if (older) text.push(t("editor.write_iddb_older"));
			if (older?.dropped) text.push(t("editor.write_iddb_cut", { dropped: fmtNum(older.dropped) }));
			summary.textContent = text.join(" ");
		};
		summarize();
		const body = [summary];
		// offered only when the radio's identity differs from the file's: otherwise there's nothing to keep
		if (differs) {
			const g = decodeGeneral(c.image.bytes), none = t("editor.keep_identity_none");
			const box = h("input", { type: "checkbox", checked: keep, onchange: () => {
				keep = box.checked;
				keepPref(keep);
				summarize();
			} });
			body.push(h("label", {}, box, " ", t("editor.keep_identity")),
				h("p", { class: "small muted" }, t("editor.keep_identity_help", { name: g.radioName || none, id: g.dmrId || none })));
		}
		dialog(t("editor.write"), body, t("editor.write"), (close) => {
			close();
			writeChosen(c, choice(), iddb, prepared, editBase);
		});
	} catch (e) {
		await fail(stage, e);
	}
}

// The ID database rewritten in format C for a radio that reads it, as one undoable change; Write to Radio sends it
function upgradeIddb() {
	let r = null;
	change(t("editor.iddb.convert"), () => {
		r = convertIddb(S.model, "C", iddbEnd(S.conn?.radio));
		return r ? undefined : false;
	});
	if (!r) return;
	S.iddbChanged = true;
	say(t("editor.iddb.converted", { n: r.count }), "ok");
}

// Whether the last write kept the radio's own identity: remembered in this browser for the next radio
function keepPref(v) {
	const k = "rfoundry-editor-keep-identity";
	try {
		if (v === undefined) return localStorage.getItem(k) === "1";
		localStorage.setItem(k, v ? "1" : "0");
	} catch {
		// private mode: not remembered
	}
	return !!v;
}

function writeChosen(c, { want }, iddb, prepared, editBase) {
	return exclusive(async () => {
		let step = "write codeplug";
		const wt0 = performance.now();
		const isBle = !!(c.transport.stream && c.transport.stream.isBleAdapter);
		try {
			if (isBle) console.info("[BLE] write start", { fast: !!c.transport.fast, iddb: !!iddb });
			const res = await withProgress(t("editor.writing", { radio: c.radio.name }), async (bar, signal) => {
				// the CPS rewrites the whole codeplug with a database; the fast protocol checks every block's CRC itself
				const r = await c.transport.write(want, iddb && !c.transport.fast ? null : c.image, { iddb, signal, progress: (n, total) => bar.set(n, total, t("editor.progress.write")) });
				step = "verify codeplug";
				await c.transport.verify(want, r.plan, { progress: (n, total) => bar.set(n, total, t("editor.progress.verify")) });
				step = "finish write";
				await c.transport.finish();
				return r;
			});
			const wms = Math.round(performance.now() - wt0);
			diag.note("write done", { bytes: res.bytes, sectors: res.sectors, ms: wms });
			if (isBle) console.info("[BLE] write done", { ms: wms, bytes: res.bytes, sectors: res.sectors, fast: !!c.transport.fast, iddb: !!iddb });
			c.image = want.clone();
			if (iddb) c.dbKnown = true;
			S.iddbChanged = false;
			S.model.base = editBase ?? want;
			S.areaSource = c;
			S.model.iddb = dbHeader(want.bytes);	// format N when it went to a radio that reads only that
			S.dirty = false;
			refresh();
			say(prepared + t("editor.write_done", { radio: c.radio.name, bytes: fmtNum(res.bytes) }), "ok", { offerSupport: true });
		} catch (e) {
			await fail(step, e);
		}
	});
}

async function dropConnection() {
	if (!S.conn) return;
	S.lastRadioImage = S.conn.image || S.lastRadioImage;	// a bug report can still offer it
	await S.conn.transport.close();
	S.conn = null;
	S.areaSource = null;
	refresh();
}

// --- Undo ---

function undo() {
	if (S.history.undo(S.model) !== null) {
		S.dirty = true;
		refresh();
		draftSoon();
	}
}

function redo() {
	if (S.history.redo(S.model) !== null) {
		S.dirty = true;
		refresh();
		draftSoon();
	}
}

document.addEventListener("keydown", (e) => {
	if (!(e.ctrlKey || e.metaKey) || e.target.closest("input, select, textarea, dialog")) return;
	const k = e.key.toLowerCase();
	if (k === "z" && !e.shiftKey) {
		e.preventDefault();
		undo();
	} else if ((k === "z" && e.shiftKey) || k === "y") {
		e.preventDefault();
		redo();
	}
});

// --- Dialogs ---

function dialog(title, body, okLabel, onOk, onClose = () => {}, { cancel = t("editor.cancel"), primary = true } = {}) {
	const d = h("dialog", { class: "confirm editor-dialog" });
	const close = () => d.close();
	const acts = h("div", { class: "confirm-actions" }, button(cancel, close));
	if (okLabel) acts.append(button(okLabel, () => onOk(close), { primary }));
	d.append(h("h2", {}, title), ...body, acts);
	d.addEventListener("close", () => {
		d.remove();
		onClose();
	});
	document.body.append(d);
	d.showModal();
	return d;
}

function confirmDialog(text, okLabel, onOk, { onClose = () => {}, ...opts } = {}) {
	return dialog(okLabel, [h("p", {}, text)], okLabel, (close) => {
		close();
		onOk();
	}, onClose, opts);
}

// --- What other modules (CSV, YAML, contacts) get from the page ---

function api() {
	return {
		get model() { return S.model; },
		t, h, button, notice, say, change, load, refresh, download, dialog, confirmDialog,
		get fileName() { return S.fileName; },
		get restricted() { return S.restrictedModel; },
		get companion() { return S.companion; },
		get tab() { return S.tab; },
		show,
		get radio() { return S.conn?.radio || null; },
		// whether the connected radio reads a format C ID database; null without a radio
		get compact() { return S.conn ? S.conn.transport.compact : null; },
		upgradeIddb,
		get radios() { return S.radios; },
		root: ROOT,
		markIddb() {
			S.iddbChanged = true;
			S.iddbSkipped = null;
		},
		// the radio's ID database when a read skipped it ({count, bytes, seconds}), and reading it now
		get iddbSkipped() { return S.iddbSkipped; },
		readSkippedIddb,
		encode: () => encode(S.model),
		decode, numberAll,
	};
}

// --- Start ---

// What a bug report says about the editor: no names, callsigns or IDs (automatic error reports carry it too)
function reportContext() {
	const c = S.conn, m = S.model;
	return {
		sim: S.sim,
		radio: c ? { id: c.radio?.id, board: c.probe?.board, git: c.probe?.git, features: c.probe?.features, codec: c.probe?.codec,
			cable: c.cable, transport: c.transport.stream?.isBleAdapter ? "ble" : c.bluetooth ? "bluetooth" : c.cable ? "cable" : "usb",
			storage: c.storage?.region } : null,
		codeplug: m ? { channels: m.channels.length, zones: m.zones.length, contacts: m.contacts.length, iddb: m.iddb?.count || 0,
			dirty: S.dirty, iddbChanged: S.iddbChanged, errors: problems().filter((p) => p.level === "error").length } : null,
		tab: S.tab,
	};
}

// What the user may add to a report: the codeplug being edited and the one last read from the radio
function reportFiles() {
	const out = [];
	if (S.model) out.push({ name: "codeplug-edited.bin", label: t("report.attach_codeplug"), data: () => secretFreeBytes(encode(S.model)) });
	const radio = S.conn?.image || S.lastRadioImage;
	if (radio) out.push({ name: "codeplug-radio.bin", label: t("report.attach_radio"), data: () => secretFreeBytes(radio) });
	return out;
}

async function start() {
	initReporting({ tool: "editor", context: reportContext, attachments: reportFiles });
	root.replaceChildren(h("div", { class: "ed-head" }, toolbar, status), messages, tabs, view);
	try {
		const r = await fetch(`${ROOT}data/radios.json`);
		S.radios = (await r.json()).radios || [];
	} catch {
		S.radios = [];
	}
	const draft = await loadDraft();
	if (draft?.bytes) {
		load(decode(imageFrom(draft.bytes)), draft.name || "codeplug");
		S.dirty = !!draft.dirty;
		refresh();
		say(t("editor.draft_restored", { time: fmtDate(new Date(draft.at), { dateStyle: "medium", timeStyle: "short" }) }), "info");
	} else load(rt950Context() ? decode(imageFromNative(blankNative())) : empty(), rt950Context() ? "rt950-codeplug" : "codeplug");
	if (!serialSupported() && !bluetoothSupported() && !bleSupported() && !S.sim) say(t("editor.no_serial"), "info");
	if (S.sim) say(t("editor.sim"), "info");
	if (location.hash === "#dm32-clone") cloneDialog(false);
}

start();

export { S, refLabel };
