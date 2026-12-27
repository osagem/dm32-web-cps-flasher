// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Channel networks (DM32-nxdn-p25 docs/spec/dmr-networks.md): network definitions and the channels' bindings, keyed
// records of the codeplug settings area (kv.js).
//
// m.networks: {number 1-32 (key 0xD100 + number - 1), name, tag, kind, dialed, slotLocked, listenOnly, modes,
//   connectPrivate, gateway, disconnect, disconnectPrivate, status, statusPrivate, echo, echoPrivate, moduleBase,
//   keyTime (tenths of a second, 0 = 1.5 s), favorites [], ownId, raw}
// A channel's binding (key 0xD400 + channel - 1), flat on the channel so undo copies it: netNetwork (a network, or a
//   number as read when the codeplug has no such definition), netPrefix (null or 0-9), netWidth (1-7), netDefault.
//   Read only when the record's name check is the channel's name's (2.3); any other binding is kept as found.
// The state record (0xD0F0) names networks by their name's check and is kept as found. Directories (talkgroup names)
// are in the radio's data flash, written by net_write.py; a definition's tag names its directory.

import { decodeArea, getValue, setValue, deleteValue, dedupe, putArea, KV_ADDR, KV_SIZE, KV_HDR } from "./kv.js";
import { getName, putName } from "./fields.js";
import { nameCheck } from "./modebytes.js";

export const NET_KEY = { state: 0xD0F0, def: 0xD100, bind: 0xD400 };
export const NET_MAX = 32;
export const BIND_MAX = 1024;
export const FAV_MAX = 8;
export const NAME_MAX = 16;
export const TAG_MAX = 8;
export const ID_MAX = 16776415;	// the largest DMR ID the radio sends (CODEPLUG_DMR_ID_MAX)
export const NUM_MAX = 0xFFFFFF;	// a 3-byte number
export const KINDS = ["talkgroups", "reflectors", "modules"];
export const MODES = { dmr: 1, p25: 2, nxdn: 4, dstar: 8 };	// bits 4-7 of octet 31
export const DEFAULT_WIDTH = 6;
// A directory tag as net_write.py's tag_bytes takes it: 1 to 8 ASCII characters, no space, no lower case
export const tagValid = (s) => /^[\x21-\x7E]{1,8}$/.test(s) && s === s.toUpperCase();
export const OWN_ID_MAX = 0xFFFFFFFF;

const u24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const put24 = (b, o, v) => {
	b[o] = v & 0xFF;
	b[o + 1] = (v >> 8) & 0xFF;
	b[o + 2] = (v >> 16) & 0xFF;
};
const isDef = (k) => k >= NET_KEY.def && k < NET_KEY.def + NET_MAX;
const isBind = (k) => k >= NET_KEY.bind && k < NET_KEY.bind + BIND_MAX;

export function newNetwork(fields = {}) {
	return {
		number: null, name: "", tag: "", kind: 0, dialed: false, slotLocked: false, listenOnly: false, modes: 0,
		connectPrivate: false, gateway: 0, disconnect: 0, disconnectPrivate: false, status: 0, statusPrivate: false,
		echo: 0, echoPrivate: false, moduleBase: 0, keyTime: 0, favorites: [], ownId: 0, raw: null, ...fields,
	};
}

const FIELDS = ["name", "tag", "kind", "dialed", "slotLocked", "listenOnly", "modes", "connectPrivate", "gateway",
	"disconnect", "disconnectPrivate", "status", "statusPrivate", "echo", "echoPrivate", "moduleBase", "keyTime", "ownId"];

// A definition record (2.2) as the model's fields; a shorter record reads the fields it lacks as 0. null for none
export function decodeDef(v) {
	// the firmware's reader (net_cfg.c net_def_get): at least a layout and a name
	if (!v || v.length < 18 || v[0] === 0 || v[0] === 0xFF) return null;
	const b = new Uint8Array(Math.max(v.length, 50));
	b.set(v);
	const known = v[0] === 1;	// another layout: a direct network with its directory and no commands (2.2)
	const tag = String.fromCharCode(...b.subarray(22, 30)).replace(/[\0\xFF]/g, " ").trimEnd();
	const n = known ? Math.min(b[49], FAV_MAX) : 0;
	const favorites = [];
	for (let i = 0; i < n && 50 + 3 * i + 3 <= v.length; i++) favorites.push(u24(b, 50 + 3 * i));
	return newNetwork({
		name: getName(b, 2, NAME_MAX), tag: tag.trim() ? tag : "", kind: known ? b[30] : 0,
		dialed: known && !!(b[31] & 1), slotLocked: known && !!(b[31] & 2), listenOnly: !(b[1] & 1),
		modes: known ? b[31] >> 4 : 0,
		connectPrivate: known && !!(b[32] & 1), disconnectPrivate: known && !!(b[32] & 2),
		statusPrivate: known && !!(b[32] & 4), echoPrivate: known && !!(b[32] & 8),
		gateway: known ? u24(b, 33) : 0, disconnect: known ? u24(b, 36) : 0, status: known ? u24(b, 39) : 0,
		echo: known ? u24(b, 42) : 0, moduleBase: known ? u24(b, 45) : 0, keyTime: known ? b[48] : 0,
		ownId: (b[18] | (b[19] << 8) | (b[20] << 16) | (b[21] << 24)) >>> 0, favorites,
	});
}

export function encodeDef(n) {
	const favs = n.favorites.slice(0, FAV_MAX);
	const b = new Uint8Array(50 + 3 * favs.length);
	b[0] = 1;
	b[1] = n.listenOnly ? 0 : 1;
	putName(b, 2, NAME_MAX, n.name);
	for (let i = 2; i < 2 + NAME_MAX; i++) if (b[i] === 0xFF) b[i] = 0;	// NUL padded, as net_write.py writes it
	for (let i = 0; i < 4; i++) b[18 + i] = Math.floor(n.ownId / 2 ** (8 * i)) & 0xFF;
	const tag = (n.tag || "").padEnd(TAG_MAX, " ");
	for (let i = 0; i < TAG_MAX; i++) b[22 + i] = tag.charCodeAt(i);
	b[30] = n.kind;
	b[31] = (n.dialed ? 1 : 0) | (n.slotLocked ? 2 : 0) | ((n.modes & 0xF) << 4);
	b[32] = (n.connectPrivate ? 1 : 0) | (n.disconnectPrivate ? 2 : 0) | (n.statusPrivate ? 4 : 0) | (n.echoPrivate ? 8 : 0);
	put24(b, 33, n.gateway);
	put24(b, 36, n.disconnect);
	put24(b, 39, n.status);
	put24(b, 42, n.echo);
	put24(b, 45, n.moduleBase);
	b[48] = n.keyTime;
	b[49] = favs.length;
	favs.forEach((f, i) => put24(b, 50 + 3 * i, f));
	return b;
}

const sameDef = (a, b) => !!a && FIELDS.every((k) => a[k] === b[k]) && a.favorites.join() === b.favorites.join();

export function decodeBind(v) {
	// as net_cfg.c net_bind_get reads it: 4 octets at least; a prefix and width only where the record has them
	if (!v || v.length < 4 || v[0] !== 1) return null;
	const b = new Uint8Array(Math.max(v.length, 9));
	b.set(v);
	return { network: b[1], check: b[2] | (b[3] << 8), prefix: v.length > 4 && b[4] <= 9 ? b[4] : null,
		width: v.length > 5 && b[5] >= 1 && b[5] <= 7 ? b[5] : DEFAULT_WIDTH, default: u24(b, 6) };
}

export function encodeBind(slot, name, prefix, width, dflt) {
	const b = new Uint8Array(9);
	b[0] = 1;
	b[1] = slot;
	const c = nameCheck(name);
	b[2] = c & 0xFF;
	b[3] = c >> 8;
	b[4] = prefix == null ? 0xFF : prefix;
	b[5] = width === DEFAULT_WIDTH ? 0 : width;
	put24(b, 6, dflt);
	return b;
}

export const bound = (c) => c.netNetwork != null;

// Read the networks and the live bindings of an image's settings area into m (after its channels)
export function decodeNetworks(m, b) {
	m.networks = [];
	const area = decodeArea(b);
	const entries = area.state === "valid" ? dedupe(area.entries) : [];
	for (const e of entries) {
		if (!isDef(e.key)) continue;
		const n = decodeDef(e.value);
		if (n) m.networks.push({ ...n, number: e.key - NET_KEY.def + 1, raw: e.value });
	}
	m.networks.sort((a, b) => a.number - b.number);
	for (const c of m.channels) {
		Object.assign(c, { netNetwork: null, netPrefix: null, netWidth: DEFAULT_WIDTH, netDefault: 0 });
		const v = getValue(entries, NET_KEY.bind + c.number - 1);
		const x = decodeBind(v);
		if (!x || x.check !== nameCheck(c.name)) continue;
		Object.assign(c, {
			netNetwork: m.networks.find((n) => n.number === x.network + 1) ?? x.network + 1,
			netPrefix: x.prefix, netWidth: x.width, netDefault: x.default,
		});
	}
}

// The settings area's entries with the model's networks and bindings: a definition or binding is written only when
// what it says changed, so an unedited codeplug keeps its bytes. baseBound: the binding keys the opened image held
// for its channels (by number); a key that no channel holds now is removed, as the radio does for a deleted channel
export function netEntries(m, entries, baseBound = new Set(), baseNumbers = new Set()) {
	let out = entries;
	const set = (key, v) => {
		const have = getValue(out, key);
		if (!have || have.length !== v.length || !have.every((x, i) => x === v[i])) out = setValue(out, key, v);
	};
	const del = (key) => {
		if (getValue(out, key)) out = deleteValue(out, key);
	};
	const nets = (m.networks ?? []).filter((n) => Number.isInteger(n.number) && n.number >= 1 && n.number <= NET_MAX);
	const numbers = new Set(nets.map((n) => n.number));
	for (const n of nets) set(NET_KEY.def + n.number - 1, n.raw && sameDef(decodeDef(n.raw), n) ? n.raw : encodeDef(n));
	for (const e of entries) if (isDef(e.key) && !numbers.has(e.key - NET_KEY.def + 1)) del(e.key);
	const mine = new Set();
	for (const c of m.channels) {
		if (!c.number || c.netNetwork == null) continue;
		const slot = (typeof c.netNetwork === "number" ? c.netNetwork : c.netNetwork.number) - 1;
		if (!(slot >= 0 && slot < NET_MAX)) continue;
		const key = NET_KEY.bind + c.number - 1;
		const prefix = c.netPrefix ?? null, width = c.netWidth ?? DEFAULT_WIDTH, dflt = c.netDefault ?? 0;
		const want = encodeBind(slot, c.name, prefix, width, dflt);
		const have = decodeBind(getValue(out, key));
		// a record that already says this (a longer, later layout's included) is kept as it is
		if (!have || have.network !== slot || have.check !== nameCheck(c.name) || have.prefix !== prefix
			|| have.width !== width || have.default !== dflt) set(key, want);
		mine.add(key);
	}
	for (const key of baseBound) if (!mine.has(key)) del(key);
	// a channel number the opened image had and the model no longer has: deleted or moved away. The radio removes
	// any binding at a deleted channel's key, a stale one too (net_cfg.c net_bind_deleted)
	const now = new Set(m.channels.map((c) => c.number));
	for (const n of baseNumbers) if (!now.has(n) && !mine.has(NET_KEY.bind + n - 1)) del(NET_KEY.bind + n - 1);
	return out;
}

// The binding keys an image holds for its own channels: live records, whose check is their channel's name's
export function boundKeys(b, names) {
	const area = decodeArea(b);
	const out = new Set();
	if (area.state !== "valid") return out;
	for (const e of dedupe(area.entries)) {
		if (!isBind(e.key)) continue;
		const x = decodeBind(e.value), name = names.get(e.key - NET_KEY.bind + 1);
		if (x && name != null && x.check === nameCheck(name)) out.add(e.key);
	}
	return out;
}

export function encodeNetworks(m, b, baseBound, baseNumbers) {
	const area = decodeArea(b);
	if (area.state === "newer") return;
	const entries = area.state === "valid" ? dedupe(area.entries) : [];
	const out = netEntries(m, entries, baseBound, baseNumbers);
	if (out !== entries) putArea(b, out);
}

// The number a bound channel sends for a network number: prefix x 10^width + number (1.4); null when the prefix
// can't send it (more digits than the width, 0, or above the largest ID)
export function numberOut(prefix, width, n) {
	if (prefix == null) return n > 0 && n <= ID_MAX ? n : null;
	if (n >= 10 ** width) return null;
	const v = prefix * 10 ** width + n;
	return v > 0 && v <= ID_MAX ? v : null;
}

// What a channel's default talkgroup goes out as (10, Sends): {id} or {tooLong}, {none} without a talkgroup;
// {dialed} on a dialed network (PTT goes to its gateway talkgroup)
export function sends(c) {
	const net = typeof c.netNetwork === "object" ? c.netNetwork : null;
	if (!net) return null;
	if (net.dialed) return { dialed: true };
	const width = c.netWidth ?? DEFAULT_WIDTH;
	let n = c.netDefault ?? 0;
	if (!n) {
		const k = c.contact && typeof c.contact === "object" ? c.contact : null;
		if (!k) return { none: true };
		if (k.type === "private") return { id: k.id };
		n = k.id;
		// a contact that carries the prefix is the number after it (1.4)
		if (c.netPrefix != null && Math.floor(n / 10 ** width) === c.netPrefix) n %= 10 ** width;
	}
	const v = numberOut(c.netPrefix ?? null, width, n);
	return v == null ? { tooLong: true } : { id: v };
}

// Whether a network fits a channel (10, Fits): D-STAR channels take kind 2 only, DMR, P25 and NXDN every other kind,
// a dialed one DMR only; a network that names its modes only those. mode: "dmr", "p25", "nxdn" or "dstar"
export function fits(net, mode) {
	if (!MODES[mode]) return false;
	if (net.modes && !(net.modes & MODES[mode])) return false;
	if (mode === "dstar") return net.kind === 2;
	if (net.kind === 2) return false;
	return !net.dialed || mode === "dmr";
}

// A channel's mode for fits(): a plain DMR channel, a conventional P25 or NXDN channel, a D-STAR channel; null for
// any other (a binding there is never applied)
const KIND_MODE = { 2: "p25", 4: "nxdn", 8: "nxdn", 9: "dstar" };
export const netMode = (c) => (c.kind ? KIND_MODE[c.kind] ?? null : c.mode === "dmr" ? "dmr" : null);

// Removing networks unbinds their channels
export function removeNetworks(m, gone) {
	for (const c of m.channels) if (c.netNetwork != null && gone.has(c.netNetwork)) Object.assign(c, { netNetwork: null, netPrefix: null, netWidth: DEFAULT_WIDTH, netDefault: 0 });
}

// Problems, in validate()'s terms. mode(c): the channel's mode token for fits() (null: none)
export function validateNetworks(m, err, warn, mode) {
	const nets = m.networks ?? [];
	const T = "networks";
	if (nets.length > NET_MAX) err(T, null, null, "too_many", { max: NET_MAX, count: nets.length });
	const names = new Map();
	for (const n of nets) names.set(n.name, (names.get(n.name) || 0) + 1);
	const tags = new Map();
	for (const n of nets) {
		if (!n.name) err(T, n, "name", "no_name");
		else if (n.name.length > NAME_MAX) err(T, n, "name", "too_long", { max: NAME_MAX });
		else if (names.get(n.name) > 1) err(T, n, "name", "net_name_duplicate");
		if (n.tag && !tagValid(n.tag)) err(T, n, "tag", "net_tag");
		if (!(Number.isInteger(n.ownId) && n.ownId >= 0 && n.ownId <= OWN_ID_MAX)) err(T, n, "ownId", "range", { min: 0, max: OWN_ID_MAX });
		if (!(Number.isInteger(n.keyTime) && n.keyTime >= 0 && n.keyTime <= 255)) err(T, n, "keyTime", "range", { min: 0, max: 255 });
		for (const k of ["gateway", "disconnect", "status", "echo", "moduleBase"])
			if (!(Number.isInteger(n[k]) && n[k] >= 0 && n[k] <= NUM_MAX)) err(T, n, k, "range", { min: 0, max: NUM_MAX });
		if (n.dialed && !n.gateway) err(T, n, "gateway", "net_dialed_gateway");
		if (n.favorites.length > FAV_MAX) err(T, n, "favorites", "too_many", { max: FAV_MAX, count: n.favorites.length });
		if (n.tag) tags.set(n.tag, n);
	}
	for (const c of m.channels) {
		if (c.netNetwork == null) continue;
		if (typeof c.netNetwork === "number") {
			warn("channels", c, "netNetwork", "net_missing", { number: c.netNetwork });
			continue;
		}
		const md = mode(c);
		if (!md || !fits(c.netNetwork, md)) warn("channels", c, "netNetwork", "net_not_fit");
		if (md !== "dmr") continue;
		if (c.netPrefix != null && !(c.netPrefix >= 0 && c.netPrefix <= 9)) err("channels", c, "netPrefix", "range", { min: 0, max: 9 });
		const width = c.netWidth ?? DEFAULT_WIDTH;
		if (!(width >= 1 && width <= 7)) err("channels", c, "netWidth", "range", { min: 1, max: 7 });
		// the radio stores these (a width step keeps the default, 10) and falls back to the contact or refuses the call
		// when it is made (1.4): warnings, not errors
		if (c.netDefault && numberOut(c.netPrefix ?? null, width, c.netDefault) == null) warn("channels", c, "netDefault", "net_too_long", { max: ID_MAX });
		const net = c.netNetwork;
		for (const k of ["gateway", "disconnect", "status", "echo"])
			if (net[k] && numberOut(c.netPrefix ?? null, width, net[k]) == null) warn("channels", c, "netPrefix", "net_prefix_command", { number: net[k] });
	}
}

// The octets the settings area takes with the networks written, and the most it holds
export function netAreaUse(m, entries, b, baseBound, baseNumbers) {
	const out = netEntries(m, entries, baseBound, baseNumbers);
	const area = decodeArea(b);
	const hdr = area.state === "valid" ? b[KV_ADDR + 5] : KV_HDR;
	return { used: out.reduce((n, e) => n + 4 + e.value.length, 0), max: KV_SIZE - hdr };
}

// --- A write to a radio (kv.js areaForWrite merges key by key) ---

// A binding names its definition by number, so the network keys can't be merged one by one when the radio's numbers
// mean other networks than the opened image's: the radio's definitions changed since the read, or the file goes to
// another radio. Then the written area takes the file's whole network family, definitions and bindings, and the
// radio's are removed. When the numbers mean the same networks (each number names the same network on the radio as in
// the opened image), the key by key merge stands, which keeps favorites picked on the radio. file: the image as the
// editor encoded it, before the merge; merged: the image the merge wrote (changed here). Returns whether it replaced
export function networksForWrite(fileEntries, merged, radio, base) {
	const family = (k) => isDef(k) || isBind(k);
	const names = (bytes) => {
		const a = bytes ? decodeArea(bytes) : { state: "empty", entries: [] };
		const out = new Map();
		if (a.state === "valid") for (const e of dedupe(a.entries)) if (isDef(e.key)) out.set(e.key, decodeDef(e.value)?.name ?? null);
		return out;
	};
	const r = names(radio), b = names(base);
	const same = r.size === b.size && [...r].every(([k, v]) => b.get(k) === v);
	if (same) return false;
	const area = decodeArea(merged);
	if (area.state !== "valid" && area.state !== "empty") return false;
	const kept = dedupe(area.entries).filter((e) => !family(e.key));
	const mine = dedupe(fileEntries).filter((e) => family(e.key));
	if (!mine.length && !dedupe(area.entries).some((e) => family(e.key))) return false;
	putArea(merged, [...kept, ...mine]);
	return true;
}
