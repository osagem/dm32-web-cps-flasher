// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Importing channel networks into the codeplug editor, by the rules of DM32-nxdn-p25's tools/net_write.py
// (docs/spec/dmr-networks.md 6): a definitions file (TOML: [[network]] and [[repeater]] tables), and a copy of a
// Pi-Star DMRGateway file (an INI file) for each hotspot network's prefix and width. List files (a definition's
// talkgroup names) are not read here: the directories are written to the radio by net_write.py.

import { newNetwork, KINDS, MODES, FAV_MAX, NAME_MAX, NUM_MAX, ID_MAX, DEFAULT_WIDTH, OWN_ID_MAX, numberOut, tagValid } from "./networks.js";

export class ImportError extends Error {}

// --- TOML, the part a definitions file uses: tables, arrays of tables, strings, integers, floats, booleans, arrays,
// inline tables, comments. Dates and dotted keys are refused ---

export function parseToml(text) {
	const root = {};
	let cur = root, i = 0, line = 1;
	const s = text.replace(/^\uFEFF/, "");
	const fail = (msg) => { throw new ImportError(`line ${line}: ${msg}`); };
	const peek = () => s[i];
	const skipWs = (nl = false) => {
		for (;;) {
			const c = s[i];
			if (c === " " || c === "\t" || c === "\r") i++;
			else if (nl && c === "\n") { i++; line++; }
			else if (c === "#") { while (i < s.length && s[i] !== "\n") i++; }
			else return;
		}
	};
	const key = () => {
		skipWs();
		if (s[i] === '"' || s[i] === "'") return str();
		const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i));
		if (!m) fail("a key was expected");
		i += m[0].length;
		skipWs();
		if (s[i] === ".") fail("dotted keys are not read: use a table");
		return m[0];
	};
	const str = () => {
		const q = s[i];
		if (s.startsWith(q.repeat(3), i)) fail("multi-line strings are not read");
		i++;
		let out = "";
		while (i < s.length && s[i] !== q) {
			if (s[i] === "\n") fail("a string doesn't end on its line");
			if (q === '"' && s[i] === "\\") {
				const e = s[i + 1];
				const map = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", b: "\b", f: "\f" };
				if (e in map) { out += map[e]; i += 2; continue; }
				if (e === "u" || e === "U") {
					const n = e === "u" ? 4 : 8;
					out += String.fromCodePoint(parseInt(s.slice(i + 2, i + 2 + n), 16));
					i += 2 + n;
					continue;
				}
				fail("an unknown escape in a string");
			}
			out += s[i++];
		}
		if (s[i] !== q) fail("a string doesn't end");
		i++;
		return out;
	};
	const value = () => {
		skipWs();
		const c = peek();
		if (c === '"' || c === "'") return str();
		if (c === "[") {
			i++;
			const arr = [];
			for (;;) {
				skipWs(true);
				if (s[i] === "]") { i++; return arr; }
				arr.push(value());
				skipWs(true);
				if (s[i] === ",") { i++; continue; }
				if (s[i] === "]") { i++; return arr; }
				fail("an array needs , or ]");
			}
		}
		if (c === "{") {
			i++;
			const obj = {};
			skipWs();
			if (s[i] === "}") { i++; return obj; }
			for (;;) {
				const k = key();
				if (s[i] !== "=") fail("= was expected");
				i++;
				if (k in obj) fail(`${k} is given twice`);
				obj[k] = value();
				skipWs();
				if (s[i] === ",") { i++; continue; }
				if (s[i] === "}") { i++; return obj; }
				fail("an inline table needs , or }");
			}
		}
		const m = /^[^\s,\]}#]+/.exec(s.slice(i));
		if (!m) fail("a value was expected");
		i += m[0].length;
		const v = m[0];
		if (v === "true") return true;
		if (v === "false") return false;
		if (/^[+-]?(0|[1-9](_?\d)*)$/.test(v)) return Number(v.replace(/_/g, ""));
		if (/^0x[0-9A-Fa-f_]+$/.test(v)) return parseInt(v.slice(2).replace(/_/g, ""), 16);
		if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(v)) return Number(v.replace(/_/g, ""));
		fail(`${v} is not a value this reads`);
	};
	while (i < s.length) {
		skipWs(true);
		if (i >= s.length) break;
		if (s[i] === "[") {
			const arr = s[i + 1] === "[";
			i += arr ? 2 : 1;
			const k = key();
			if (!s.startsWith(arr ? "]]" : "]", i)) fail("a table header doesn't end");
			i += arr ? 2 : 1;
			if (arr) {
				if (root[k] !== undefined && !Array.isArray(root[k])) fail(`${k} is not an array of tables`);
				(root[k] ??= []).push(cur = {});
			} else {
				if (root[k] !== undefined) fail(`table ${k} is given twice`);
				root[k] = cur = {};
			}
		} else {
			const k = key();
			if (s[i] !== "=") fail("= was expected");
			i++;
			if (k in cur) fail(`${k} is given twice`);
			cur[k] = value();
		}
		skipWs();
		if (i < s.length && s[i] !== "\n") fail("the line goes on after its value");
	}
	return root;
}

const NET_KEYS = ["name", "tag", "list", "columns", "strip_prefix", "strip_width", "kind", "modes", "select", "connect_call",
	"gateway", "disconnect", "status", "echo", "slot_locked", "listen_only", "module_base", "key_time", "favorites", "own_id"];
const REPEATER_KEYS = ["channel", "network", "prefix", "width", "default"];

// Python's int() as the loader applies it: a whole number, a float cut toward zero, a boolean, a numeric string
const intOf = (v, what) => {
	if (typeof v === "boolean") return v ? 1 : 0;
	if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
	if (typeof v === "string" && /^\s*[+-]?\d+(_\d+)*\s*$/.test(v)) return Number(v.replace(/_/g, "").trim());
	throw new ImportError(`${what}: ${JSON.stringify(v)} is not a whole number`);
};
// Python's float(), and round() of it (halves to even), as the loader takes key_time
const floatOf = (v, what) => {
	if (typeof v === "boolean") return v ? 1 : 0;
	if (typeof v === "number" && Number.isFinite(v)) return v;
	if (typeof v === "string" && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v)) return Number(v);
	throw new ImportError(`${what}: ${JSON.stringify(v)} is not a number`);
};
export function roundHalfEven(x) {
	const f = Math.floor(x), d = x - f;
	return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1;
}

// net_write.py's radio_text: the radio's text bytes (ASCII and Latin-1 0xA0-0xFF), another character folded to its
// plain form or a space, runs of spaces made one, cut to limit
export function radioText(s, limit) {
	let out = "";
	for (const ch of String(s).normalize("NFC")) {
		const c = ch.codePointAt(0);
		if ((c >= 0x20 && c < 0x7F) || (c >= 0xA0 && c <= 0xFF)) out += ch;
		else out += [...ch.normalize("NFKD")].filter((x) => x.charCodeAt(0) >= 0x20 && x.charCodeAt(0) < 0x7F).join("") || " ";
	}
	// Python's bytes.split(): whitespace is space, tab, newline, CR, FF, VT; Latin-1 NBSP is not
	return out.split(/[ \t\n\r\f\v]+/).filter(Boolean).join(" ").slice(0, limit).replace(/[ \t\n\r\f\v]+$/, "");
}

// A definitions file's networks (model records, without numbers) and repeaters ({channel, network, prefix, width,
// default}), checked as the loader checks them. Throws ImportError
export function definitionsFrom(text) {
	const defs = parseToml(text);
	const nets = defs.network ?? [];
	const reps = defs.repeater ?? [];
	if (!Array.isArray(nets) || !Array.isArray(reps)) throw new ImportError("network and repeater must be [[tables]]");
	for (const [what, tables, keys] of [["network", nets, NET_KEYS], ["repeater", reps, REPEATER_KEYS]])
		for (const tb of tables) for (const k of Object.keys(tb))
			if (!keys.includes(k)) throw new ImportError(`${what} ${JSON.stringify(tb.name ?? tb.channel)}: no such key ${JSON.stringify(k)}`);
	const names = nets.map((n) => n.name);
	if (names.some((n) => typeof n !== "string" || !n) || new Set(names).size !== names.length)
		throw new ImportError("every network needs a name of its own");
	const networks = nets.map((n) => {
		const what = `network ${JSON.stringify(n.name)}`;
		const name = radioText(n.name, NAME_MAX);
		if (!name) throw new ImportError(`${what}: a network needs a name`);
		const select = n.select ?? "direct";
		if (select !== "direct" && select !== "dialed") throw new ImportError(`${what}: select is "direct" or "dialed"`);
		const kind = KINDS.indexOf(n.kind ?? "talkgroups");
		if (kind < 0) throw new ImportError(`${what}: kind is one of ${KINDS.join(", ")}`);
		let modes = 0;
		for (const md of n.modes ?? []) {
			if (!(md in MODES)) throw new ImportError(`${what}: modes are of ${Object.keys(MODES).join(", ")}`);
			modes |= MODES[md];
		}
		const cmd = (k) => {
			const v = n[k];
			if (v == null) return [0, false];
			if (typeof v === "object") return [intOf(v.number, `${what} ${k}`), (v.call ?? "group") === "private"];
			return [intOf(v, `${what} ${k}`), false];
		};
		const [disconnect, disconnectPrivate] = cmd("disconnect"), [status, statusPrivate] = cmd("status"), [echo, echoPrivate] = cmd("echo");
		const gateway = intOf(n.gateway ?? 0, `${what} gateway`);
		if (select === "dialed" && !gateway) throw new ImportError(`${what}: a dialed network needs a gateway talkgroup`);
		const favorites = (n.favorites ?? []).map((f) => intOf(f, `${what} favorites`));
		if (favorites.length > FAV_MAX) throw new ImportError(`${what}: at most ${FAV_MAX} favorites`);
		const moduleBase = intOf(n.module_base ?? 0, `${what} module_base`);
		for (const v of [gateway, moduleBase, disconnect, status, echo, ...favorites])
			if (!(v >= 0 && v <= NUM_MAX)) throw new ImportError(`${what}: ${v} is not a number of the network`);
		const tag = n.tag ? String(n.tag) : "";
		if (tag && !tagValid(tag)) throw new ImportError(`${what}: tag ${JSON.stringify(tag)}: 1 to 8 capital letters or digits`);
		const ownId = intOf(n.own_id ?? 0, `${what} own_id`);
		if (!(ownId >= 0 && ownId <= OWN_ID_MAX)) throw new ImportError(`${what}: own_id ${ownId} is not a DMR ID`);
		return newNetwork({
			name, tag, kind, dialed: select === "dialed", slotLocked: !!n.slot_locked, listenOnly: !!n.listen_only, modes,
			connectPrivate: (n.connect_call ?? "group") === "private", gateway, disconnect, disconnectPrivate, status, statusPrivate,
			echo, echoPrivate, moduleBase, keyTime: Math.max(0, Math.min(255, roundHalfEven(floatOf(n.key_time ?? 0, `${what} key_time`) * 10))),
			favorites, ownId,
		});
	});
	const repeaters = reps.map((r) => {
		const what = `repeater ${JSON.stringify(r.channel)}`;
		if (r.channel == null) throw new ImportError("a repeater needs a channel");
		if (!names.includes(r.network)) throw new ImportError(`${what}: no network ${JSON.stringify(r.network)}`);
		const prefix = r.prefix == null ? null : intOf(r.prefix, `${what} prefix`);
		const width = r.width == null ? DEFAULT_WIDTH : intOf(r.width, `${what} width`);
		if ((prefix != null && !(prefix >= 0 && prefix <= 9)) || !(width >= 1 && width <= 7))
			throw new ImportError(`${what}: a prefix is one digit, a width 1 to 7`);
		const dflt = intOf(r.default ?? 0, `${what} default`);
		if (!(dflt >= 0 && dflt <= NUM_MAX)) throw new ImportError(`${what}: ${dflt} is not a talkgroup`);
		if (dflt && numberOut(prefix, width, dflt) == null) throw new ImportError(`${what}: ${dflt} can't be sent with this prefix`);
		const net = networks[names.indexOf(r.network)];
		for (const k of ["gateway", "disconnect", "status", "echo"])
			if (net[k] && numberOut(prefix, width, net[k]) == null) throw new ImportError(`${what}: the network's ${k} number can't be sent with this prefix`);
		// the loader finds the channel by its name as the radio stores it
		return { channel: radioText(String(r.channel), 16), network: r.network, prefix, width, default: dflt };
	});
	// a repeater names its network by the name as written; the model holds the stored (folded) name
	for (const r of repeaters) r.network = networks[names.indexOf(r.network)].name;
	return { networks, repeaters, lists: nets.filter((n) => n.list).length };
}

// --- A Pi-Star DMRGateway file ---

export const KNOWN_HOSTS = [
	[/(^|\.)brandmeister\.network$/, "BrandMeister"],
	[/(^|\.)tgif\.network$/, "TGIF"],
	[/(^|\.)freestar\.network$/, "SystemX"],
	[/(^|\.)freedmr\./, "FreeDMR"],
];

// [[section, [[key lower case, value]]]], keys in order, repeats kept
export function parseIni(text) {
	const out = [];
	for (let line of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
		line = line.trim();
		if (!line || line[0] === "#" || line[0] === ";") continue;
		if (line.startsWith("[") && line.endsWith("]")) out.push([line.slice(1, -1).trim(), []]);
		else if (line.includes("=") && out.length) {
			const at = line.indexOf("=");
			out[out.length - 1][1].push([line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]);
		}
	}
	return out;
}

// {prefixes: [[prefix, width]], odd: [rules not understood]} of a network's TGRewrite rules (6)
export function rewritePrefix(keys) {
	const found = new Map(), odd = [];
	for (const [k, v] of keys) {
		if (!k.startsWith("tgrewrite")) continue;
		const parts = v.split(",").map((x) => x.trim());
		if (parts.length !== 5 || !parts.every((x) => /^[+-]?\d+(_\d+)*$/.test(x))) {
			odd.push(v);
			continue;
		}
		const [, frm, , to, rng] = parts.map((x) => Number(x.replace(/_/g, "")));
		if (rng <= 1 || frm === to) continue;
		const w = String(rng + 1).length - 1;
		if (to === 1 && 10 ** w === rng + 1 && w >= 1 && w <= 7 && (frm - 1) % 10 ** w === 0 && (frm - 1) / 10 ** w >= 1 && (frm - 1) / 10 ** w <= 9)
			found.set(`${(frm - 1) / 10 ** w},${w}`, [(frm - 1) / 10 ** w, w]);
		else odd.push(v);
	}
	return { prefixes: [...found.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), odd };
}

const norm = (s) => String(s).toLowerCase().replace(/[^0-9a-z]/g, "");

// The enabled networks of a DMRGateway file, each {section, label, address, network (a name from names, the host
// table's, or null), prefix, width, notes: [codes], usable}. names: the codeplug's network names. Passwords and
// options are never read
export function fromDmrGateway(text, names = []) {
	const out = [];
	for (const [section, keys] of parseIni(text)) {
		const get = (k, d = "") => keys.find(([kk]) => kk === k)?.[1] ?? d;
		if (!/^dmr network \d+$/i.test(section)) continue;
		if (get("enabled", "0").trim() !== "1") continue;
		const label = get("name") || section;
		const address = get("address").toLowerCase();
		const known = KNOWN_HOSTS.find(([re]) => re.test(address))?.[1] ?? null;
		let network = null;
		if (names.length) {
			for (const want of [...(known ? [known] : []), label]) {
				const hit = names.filter((n) => norm(n) && (norm(n).includes(norm(want)) || norm(want).includes(norm(n))));
				if (hit.length === 1) {
					network = hit[0];
					break;
				}
			}
		} else network = known;
		const { prefixes, odd } = rewritePrefix(keys);
		const passAll = keys.some(([k, v]) => k.startsWith("passalltg") && v !== "" && v !== "0");
		const notes = [];
		let usable = true;
		if (prefixes.length > 1) {
			notes.push("two_prefixes");
			usable = false;
		}
		if (odd.length) {
			notes.push("odd_rules");
			if (!prefixes.length) usable = false;
		}
		if (!prefixes.length && !odd.length) notes.push(passAll ? "pass_all" : "no_range");
		const [prefix, width] = prefixes.length ? prefixes[0] : [null, DEFAULT_WIDTH];
		if (prefix != null && prefix * 10 ** width + 1 > ID_MAX) {
			notes.push("prefix_past_max");
			usable = false;
		}
		out.push({ section, label, address, known, network, prefix, width, notes, usable });
	}
	return out;
}
