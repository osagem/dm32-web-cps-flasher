// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Copyright (c) 2026 lyra XE1POC (changes)
// What the codeplug editor shows for each kind of record: table columns, the full form of a record, and the
// membership editor for zones and RX group lists. Setters parse what was typed and return an error text, or
// nothing when the value was taken.

import { h, button } from "../flasher/dom.js";
import { parseFreq, parseTone, mhz } from "../codeplug/fields.js";
import { LIMITS, POWER_NAMES, DMR_PRIV, FM_SQUELCH_OPEN } from "../codeplug/records.js";
import { refNumber, listenBand, applyLowFm } from "../codeplug/model.js";
import { keyValid } from "../codeplug/kv.js";
import { kindRow, kindName, offeredKinds } from "../codeplug/modes.js";
import { KEY_ALGS, validKeyHex, setKind } from "../codeplug/channelmodes.js";
import { specField } from "./modefields.js";
import { networkColumns, channelNetworkColumns, channelNetworkFields, networksShown } from "./networksview.js";

// --- Parsers shared by the columns and the forms ---

const name = (max) => (t) => (r, k, v) => {
	v = String(v ?? "").trim();
	if (!v) return t("editor.err.no_name");
	if (v.length > max) return t("editor.err.too_long", { max });
	r[k] = v;
};

const int = (lo, hi) => (t) => (r, k, v) => {
	const n = Number(String(v).trim());
	if (!Number.isInteger(n) || n < lo || n > hi) return t("editor.err.range", { min: lo, max: hi });
	r[k] = n;
};

// TX timeout in seconds: 0 (blank, or the default label) is the radio's own, the rest rounds up to the 15 s the
// record stores, so the form shows what will be saved
const tot = (t) => (r, k, v) => {
	const s = String(v ?? "").trim();
	if (!s || /^(0|default)$/i.test(s) || s.toLowerCase() === t("editor.tot.default").toLowerCase()) {
		r[k] = 0;
		return;
	}
	const n = Number(s);
	if (!Number.isInteger(n) || n < 1 || n > 3825) return t("editor.err.tot");
	r[k] = Math.ceil(n / 15) * 15;
};

const freq = (t) => (r, k, v) => {
	const hz = parseFreq(v);
	if (hz === null) return t("editor.err.bad_freq");
	r[k] = hz;
};

// An RX frequency in a receive-only band (model.js listenBand) makes the channel RX only, with TX on RX (no stray TX
// frequency left from before)
const rxFreq = (m, t) => (r, k, v) => {
	const err = freq(t)(r, k, v);
	if (!err && !m.rt950 && ownFreqs(r) && listenBand(r.rxHz)) {
		r.rxOnly = true;
		r.txHz = r.rxHz;
		applyLowFm(m, r);
	}
	return err;
};
const listening = (value) => !!listenBand(parseFreq(value("rxHz")));
const isLowFm = (r) => ownFreqs(r) && listenBand(r.rxHz) === "low_fm";
const typingLowFm = (r, value) => ownFreqs(r) &&
	listenBand(value ? parseFreq(value("rxHz")) : r.rxHz) === "low_fm";

// The mode as the radio shows it: an FM channel in the air band is received in AM
// A channel of a kind (channel-modes.md): the kind's short name
// a kind's full name, or its short one where the text is missing
const kindText = (id, t) => {
	const key = `editor.mode_name.${kindRow(id)?.token}`, s = kindRow(id) ? t(key) : key;
	return s === key ? kindName(id) : s;
};
const monitors = {11:"NXDN48",12:"NXDN96",13:"P25T P1/P2",14:"DMR Tier III",15:"TETRA TMO",16:"TETRA DMO"};
const advancedTx = features => features == null || String(features).split(",").includes("RT950_ADV_TX");
const monitor = (r) => !r?.kind && r?.mode === "dmr" && Object.hasOwn(monitors, r.rt950NativeMode);
const modeText = (r, t) => {
	if (monitor(r)) return monitors[r.rt950NativeMode];
	const band = listenBand(r.rxHz);
	if (isLowFm(r)) return "FM";
	if (r.kind === 5 && [2,3].includes(r.rt950NativeMode)) return r.rt950NativeMode === 2 ? "USB" : "LSB";
	if (r.kind === 6 && r.rt950NativeMode != null) return r.params?.dt === 3 ? "YSF VW" : "YSF DN";
	if (r.kind) return kindText(r.kind, t);
	if (r.mode === "dmr") return "DMR";
	return band ? t(`editor.mode.${band}`) : "FM";
};

// A channel's Mode, in its form and in the table: FM, DMR and the kinds offered (modes.js), the channel's own kind too.
// The value is "fm", "dmr" or "k<kind>"
function modeColumn(m, t, features) {
	const rt950 = !!m.rt950 || String(features || "").includes("RT950_CPS");
	const kinds = offeredKinds(m, features);
	return {
		options: (r) => {
			const out = [["fm", "FM"], ["dmr", "DMR"], ...kinds.map((k) => [`k${k.id}`, kindText(k.id, t)])];
			if (rt950) out.push(["rt-usb", "USB"], ["rt-lsb", "LSB"]);
			if (rt950 && (features == null || String(features).split(",").includes("RT950_ADV_RX")))
				for (const [id,label] of Object.entries(monitors)) out.push(["rt-rx"+id,label]);
			else if (rt950 && monitor(r)) out.push(["rt-rx"+r.rt950NativeMode,monitors[r.rt950NativeMode]]);
			if (r?.kind && !kinds.some((k) => k.id === r.kind)) out.push([`k${r.kind}`, kindText(r.kind, t)]);
			return out;
		},
		get: (r) => monitor(r) ? "rt-rx"+r.rt950NativeMode : (rt950 && r.kind === 5 && [2,3].includes(r.rt950NativeMode) ? r.rt950NativeMode === 2 ? "rt-usb" : "rt-lsb" : r.kind ? `k${r.kind}` : r.mode),
		set: (r, v) => {
			if (rt950 && v.startsWith("rt-rx")) {
				const id = Number(v.slice(5));
				if (!Object.hasOwn(monitors,id) || (monitor(r) && r.rt950NativeMode === id)) return;
				setKind(m, r, 0, "dmr");
				Object.assign(r, { rt950NativeMode:id, rxOnly:true, power:3, contact:null, rt950Target:null,
					rt950Inverted:false, rt950Ran:0, rt950Nac:65535, rt950Group:0, dmrId:0,
					rt950TxNac:0x293, rt950Wacn:0, rt950Sysid:0, rt950Syscode:0,
					rt950Base:0, rt950First:1, rt950Spacing:3 });
				return;
			}
			if (monitor(r)) Object.assign(r,{rt950NativeMode:null,dmrId:0,rxOnly:true});
			if (rt950 && v.startsWith("rt-")) { setKind(m, r, 5); r.rt950NativeMode = v === "rt-usb" ? 2 : 3; return; }
			if (v === "k5" && rt950) r.rt950NativeMode = 1;
			if (v === (r.kind ? `k${r.kind}` : r.mode)) return;
			if (v.startsWith("k")) {
				setKind(m, r, Number(v.slice(1)));
				if ((m.rt950 || String(features || "").includes("RT950_CPS")) && r.kind === 6) r.params.dt = 2;
			}
			else setKind(m, r, 0, v);
			if (rt950 && (r.kind && r.kind !== 5 || !r.kind && r.mode === "dmr")) r.power = 3;
		},
	};
}
const kindMod = (r) => (r.kind ? kindRow(r.kind)?.module ?? null : null);
// A channel of a kind keeps the record's fields its module lists (a talk target, a unit ID); the rest of FM and DMR
// stays as stored and is not shown
const recordField = (r, key) => monitor(r) ? (key === "dmrId" || (r.rt950NativeMode === 14 && key === "colorCode")) : !r.kind || !!kindMod(r)?.recordFields?.includes(key);
// Frequencies of its own: a trunked kind's are its system's
const ownFreqs = (r) => !r.kind || kindMod(r)?.ownFreqs !== false;
// Receive only: for a channel of a kind, its tag's transmit allowed turned round (the record is receive only)
const keyedRxOnly = (r) => kindMod(r)?.rxKeyOnly && (r.params?.aes || r.params?.des || r.params?.adp);
const receiveOnly = (r) => !!kindMod(r)?.receiveOnly;
const rxOnlyGet = (r) => receiveOnly(r) || isLowFm(r) || (r.kind ? !r.tagTx || Boolean(keyedRxOnly(r)) : r.rxOnly);
const rxOnlySet = (r, v, features) => {
	if (monitor(r) && (r.rt950NativeMode>=15 || !advancedTx(features))) return;
	// Column setters return an error string or nothing, never the assigned Boolean: Bulk Edit treats truthy as an error.
	if (r.kind) r.tagTx = !receiveOnly(r) && !v && !keyedRxOnly(r);
	else r.rxOnly = !!v;
};

const tone = (t) => (r, k, v) => {
	const s = parseTone(v);
	if (s === null) return t("editor.err.bad_tone");
	r[k] = s;
};

// An FM channel's MDC-1200 unit ID: 4 hex digits, blank for none
const mdcId = (t) => (r, k, v) => {
	const s = String(v ?? "").trim();
	if (s === "") {
		r[k] = 0;
		return;
	}
	if (!/^(0x)?[0-9a-f]{1,4}$/i.test(s)) return t("editor.err.mdc_id");
	r[k] = parseInt(s.replace(/^0x/i, ""), 16);
};
const mdcIdText = (v) => (v ? v.toString(16).toUpperCase().padStart(4, "0") : "");
const aniOn = (r) => r.mode === "fm" && !r.kind && !!r.aniType;

const dmrId = (t) => (r, k, v) => {
	const s = String(v ?? "").trim();
	if (s === "" || s === "0") {
		r[k] = 0;
		return;
	}
	const n = Number(s);
	if (!Number.isInteger(n) || n < 1 || n > 0xFFFFFF) return t("editor.err.id_range");
	r[k] = n;
};

// A settings area key that is a number (kv.js KEYS: a uint, int, enum or id row; codeplug-settings.md 3) as typed on
// the Radio tab: {value} or {error}. Empty is an absent key (null: the radio keeps its own setting); for an ID, 0
// turns the setting off
export function parseAreaKey(row, v, t) {
	const s = String(v ?? "").trim();
	if (s === "") return { value: null };
	const n = Number(s);
	return keyValid(row, n) ? { value: n } : { error: t("editor.err.range", { min: row.min, max: row.max }) };
}

const pick = (r, k, v) => {
	r[k] = v;
};

const bool = (r, k, v) => {
	r[k] = !!v;
};

export const toneText = (v, t) => v || t("editor.none");

export function powerOptions(t) {
	const opts = [[0, t("editor.power.default")]];
	for (let n = 1; n <= 10; n++) opts.push([n, POWER_NAMES[n] ? t(`editor.power.${POWER_NAMES[n].toLowerCase()}`) : t("editor.power.level", { n: n - 1 })]);
	return opts;
}

function rt950PowerOptions(t, r) {
	const values = !r || (r.kind && r.kind !== 5) || (!r.kind && r.mode === "dmr") ? [3] : [3,6,9];
	return values.map(n => [n, t(`editor.power.${({3:"low",6:"mid",9:"high"})[n]}`)]);
}

function refOptions(list, t, label = (x) => x.name) {
	return [[null, t("editor.none")], ...list.map((x) => [x, label(x)])];
}

const refLabel = (v, t) => (v == null ? "" : typeof v === "number" ? t("editor.missing", { n: v }) : v.name);

// --- Columns per table ---

// The columns Bulk Edit can set: every editable one but the name and number, which must differ per record. None on a
// table whose members are edited in its own dialog (zones, RX lists): Bulk Edit isn't offered there
export function bulkColumns(table, m, t, { rows = [], cols = null, ...opts } = {}) {
	const out = (cols ?? columns(table, m, t, opts)).filter((c) => c.readOnly !== true && c.key !== "name" && c.key !== "number");
	if (table !== "channels" || rows.length === 0 || m.rt950 || String(opts.features || "").includes("RT950_CPS")) return out;
	const first = rows[0];
	const token = first.kind ? kindRow(first.kind)?.token.toLowerCase() : first.mode;
	const alg = ["dmr", "p25", "nxdn"].includes(token) ? KEY_ALGS.find((a) => a.token === token) : undefined;
	if (!alg || !rows.every((r) => first.kind ? r.kind === first.kind : !r.kind && r.mode === "dmr")) return out;
	const dmr = !first.kind;
	if (dmr) out.push({
		key: "bulkDmrPrivacy", label: t("editor.col.dmr_privacy"), type: "select",
		currentBulk: (r) => `${dmrPrivacy(r)}:${dmrKeyId(r) ?? 0}`,
		options: () => dmrPrivacyChoices(t).flatMap(([kind, name]) => {
			if (kind === DMR_PRIV.default || kind === DMR_PRIV.off) return [[`${kind}:0`, name]];
			return dmrKeyOptions(m, t, kind, null).map(([id, label]) => [`${kind}:${id ?? 0}`, `${name} · ${label}`]);
		}),
		set: (r, selection) => {
			const [kind, id] = selection.split(":").map(Number);
			r.dmrPrivacy = kind;
			r.dmrPrivacyKey = id;
			delete r.dmrAesKid;
		},
	});
	const choices = dmr ? [alg, KEY_ALGS.find((a) => a.token === "dmr128")] : [alg];
	for (const a of choices) {
		const is128 = a.token === "dmr128";
		const privacy = is128 ? DMR_PRIV.aes128 : DMR_PRIV.aes;
		out.push({
			key: is128 ? "bulkAes128" : "bulkAes", label: t(`editor.keys.alg.${a.token}`), type: "select",
			options: () => aesOptions(m, t, a, null, "editor.none"),
			set: (r, id) => {
				if (!dmr) {
					if (token === "p25" && (r.params?.des || r.params?.adp) && id == null) return;
					r.params = { ...r.params, aes: id != null, keyId: id ?? 0 };
					if (token === "p25") { r.params.des = false; delete r.params.adp; }
				} else if (id != null || r.dmrPrivacy === privacy || (!is128 && r.dmrAesKid)) {
					r.dmrPrivacy = id != null ? privacy : DMR_PRIV.off;
					r.dmrPrivacyKey = id ?? 0;
					delete r.dmrAesKid;
				}
			},
		});
	}
	return out;
}

export function columns(table, m, t, { features = null } = {}) {
	const rt950 = !!m.rt950 || String(features || "").includes("RT950_CPS");
	const col = (key, label, type, parse, extra = {}) => ({
		key, label: t(label), type,
		get: (r) => r[key],
		set: parse ? (r, v) => parse(r, key, v) : undefined,
		readOnly: !parse,
		...extra,
	});
	// a column of one mode only: blank and locked on a channel of the other mode (its value is kept), and on a
	// channel of a kind that doesn't use the record's field
	const only = (mode, c) => {
		const format = c.format;
		const off = (r) => r.mode !== mode || !recordField(r, c.key);
		return { ...c, readOnly: off, format: (v, r) => (off(r) ? "" : format ? format(v, r) : c.type === "select" ? c.options(r).find(([k]) => k === v)?.[1] ?? "" : v) };
	};
	const own = (c) => ({ ...c, readOnly: (r) => !ownFreqs(r) });
	const num = { key: "number", label: "#", type: "number", get: (r) => r.number, readOnly: true, width: "3.5rem", format: (v) => v ?? "–" };
	switch (table) {
	case "channels": {
		const mode = modeColumn(m, t, features);
		return [
			num,
			col("name", "editor.col.name", "text", name(LIMITS.name)(t)),
			{
				...col("mode", "editor.col.mode", "select", pick), ...mode, readOnly: isLowFm,
				set: (r, v) => { if (!isLowFm(r)) mode.set(r, v); }, format: (v, r) => modeText(r, t),
			},
			own(col("rxHz", "editor.col.rx", "text", (r, k, v) => {
				// a simplex channel stays simplex: TX follows RX when they were the same
				const was = r.rxHz;
				const err = rxFreq(m, t)(r, k, v);
				if (!err && r.txHz === was) r.txHz = r.rxHz;
				return err;
			}, { format: mhz, numeric: true })),
			col("txHz", "editor.col.tx", "text", (r, k, v) => {
				if (!isLowFm(r) && !receiveOnly(r)) return freq(t)(r, k, v);
			}, { format: mhz, numeric: true, readOnly: (r) => receiveOnly(r) || !ownFreqs(r) || isLowFm(r) }),
			col("power", "editor.col.power", "select", pick, { options: (r) => rt950 ? rt950PowerOptions(t, r) : powerOptions(t), ...(rt950 ? { get:r=>r.power>=9?9:r.power>=6?6:3 } : {}) }),
			only("fm", col("bw", "editor.col.bw", "select", pick, { options: () => [[12.5, "12.5"], [25, "25"]] })),
			only("fm", col("rxTone", "editor.col.rx_tone", "text", tone(t), { format: (v) => toneText(v, t), editValue: (v) => v })),
			only("fm", col("txTone", "editor.col.tx_tone", "text", tone(t), { format: (v) => toneText(v, t), editValue: (v) => v })),
			only("dmr", col("colorCode", "editor.col.cc", "select", pick, { options: () => [...Array(16).keys()].map((n) => [n, String(n)]) })),
			only("dmr", col("timeslot", "editor.col.ts", "select", pick, { options: () => [[1, "1"], [2, "2"]] })),
			only("dmr", col("contact", "editor.col.contact", "select", pick, { options: () => refOptions(m.contacts, t), format: (v) => refLabel(v, t), sortValue: (r) => refLabel(r.contact, t) })),
			...(rt950 ? [] : [only("dmr", col("rxList", "editor.col.rx_list", "select", pick, { options: () => refOptions(m.rxLists, t), format: (v) => refLabel(v, t), sortValue: (r) => refLabel(r.rxList, t) }))]),
			{
				...col("rxOnly", "editor.col.rx_only", "bool", bool), get: rxOnlyGet, readOnly: (r) => isLowFm(r) || receiveOnly(r) || (monitor(r) && (r.rt950NativeMode>=15 || !advancedTx(features))),
				set: (r, v) => { if (!isLowFm(r)) rxOnlySet(r, v, features); },
			},
			rt950 ? col("allSkip", "editor.rt950.skip", "bool", (r,k,v)=>{r.allSkip=r.zoneSkip=!!v;}) : col("zoneSkip", "editor.col.zone_skip", "bool", bool),
			// a channel's network, prefix and default talkgroup: only in a codeplug with networks (dmr-networks.md 10)
			...(networksShown(m) ? channelNetworkColumns(m, t) : []),
		];
	}
	case "networks":
		return networkColumns(m, t);
	case "zones":
		return [
			col("name", "editor.col.name", "text", name(LIMITS.name)(t)),
			{ key: "count", label: t("editor.col.channels"), type: "number", readOnly: true, get: (r) => r.channels.length, width: "7rem" },
			{ key: "list", label: t("editor.col.members"), type: "text", readOnly: true, get: (r) => r.channels.map((c) => refLabel(c, t)).join(", ") },
		];
	case "contacts":
		return [
			num,
			col("name", "editor.col.name", "text", name(LIMITS.name)(t)),
			col("id", "editor.col.id", "text", int(1, 0xFFFFFF)(t), { numeric: true, readOnly: false }),
			col("type", "editor.col.call_type", "select", pick, { options: () => [["group", t("editor.call.group")], ["private", t("editor.call.private")], ...(rt950 ? [] : [["all", t("editor.call.all")]])] }),
			col("timeslot", "editor.col.ts_override", "select", pick, { options: () => [[0, t("editor.none")], [1, "1"], [2, "2"]] }),
		];
	case "rxLists":
		return [
			num,
			col("name", "editor.col.name", "text", name(LIMITS.name)(t)),
			{ key: "count", label: t("editor.col.contacts"), type: "number", readOnly: true, get: (r) => r.contacts.length, width: "7rem" },
			{ key: "list", label: t("editor.col.members"), type: "text", readOnly: true, get: (r) => r.contacts.map((c) => refLabel(c, t)).join(", ") },
		];
	case "dtmfContacts":
		return [
			num,
			col("name", "editor.col.name", "text", name(LIMITS.name)(t)),
			col("code", "editor.col.dtmf_code", "text", (r, k, v) => {
				v = String(v ?? "").trim().toUpperCase();
				if (!/^[0-9A-D*#]{1,16}$/.test(v)) return t("editor.err.bad_dtmf");
				r[k] = v;
			}),
		];
	case "aprs":
		return [
			num,
			col("name", "editor.col.name", "text", name(LIMITS.aprsName)(t)),
			col("ssid", "editor.col.ssid", "select", pick, { options: () => [...Array(16).keys()].map((n) => [n, String(n)]) }),
			col("path1", "editor.col.path1", "text", (r, k, v) => setPath(r, k, v, t)),
			col("path2", "editor.col.path2", "text", (r, k, v) => setPath(r, k, v, t)),
			col("comment", "editor.col.comment", "text", (r, k, v) => {
				v = String(v ?? "");
				if (v.length > LIMITS.aprsComment) return t("editor.err.too_long", { max: LIMITS.aprsComment });
				r[k] = v;
			}),
			col("txHz", "editor.col.aprs_freq", "text", (r, k, v) => {
				if (!String(v ?? "").trim()) {
					r[k] = 0;
					return;
				}
				return freq(t)(r, k, v);
			}, { format: (v) => (v ? mhz(v) : t("editor.aprs.channel_freq")), numeric: true }),
		];
	}
	return [];
}

function setPath(r, k, v, t) {
	v = String(v ?? "").trim().toUpperCase();
	if (v && !/^[A-Z0-9]{1,6}(-([0-9]|1[0-5]))?$/.test(v)) return t("editor.err.bad_path");
	r[k] = v;
}

// --- The full form of a record ---

// SFR byte A (open-firmware-cps.md 7.3.3): role bits 0-2, framing 3-4, inbound slot 5, hang time 6-7; byte B: bit 7
// outbound color code set, bits 0-3 the color code
const sfrField = (key, shift, mask, byte = "sfrA") => ({
	get: (r) => (r[byte] >> shift) & mask,
	set: (r, v) => {
		r[byte] = (r[byte] & ~(mask << shift)) | ((Number(v) & mask) << shift);
	},
	key,
});

// The channels a fallback may name (channel-modes.md 7.3): plain ones, but the record being edited (self, or the
// form's copy of it); the current one stays listed when it isn't one of them
export function fallbackOptions(m, t, current, self = null, none = t("editor.modes.fallback_system")) {
	const list = m.channels.filter((c) => !c.kind && c !== self && !(self?.number && c.number === self.number)).sort((a, b) => a.number - b.number);
	const out = [[null, none], ...list.map((c) => [c, `${c.number} · ${c.name}`])];
	if (current != null && !list.includes(current)) out.push([current, typeof current === "number" ? t("editor.missing", { n: current }) : `${current.number} · ${current.name}`]);
	return out;
}

// The systems of a type a channel may name; a number as read stays listed
export function systemOptions(m, t, type, current) {
	const out = (m.systems ?? []).filter((s) => s.type === type).sort((a, b) => a.number - b.number).map((s) => [s, s.name]);
	if (current == null) out.unshift([null, t("editor.none")]);
	else if (typeof current === "number") out.push([current, t("editor.missing", { n: current })]);
	return out;
}

// The installed IDs are selectable without rendering key material. Keep an existing
// reference where the image was deliberately exported without keys.
function aesOptions(m, t, alg, current, fallback) {
	const format = (id) => alg.hex ? `${id} (0x${id.toString(16).toUpperCase().padStart(4, "0")})` : String(id);
	const ids = new Set((m.keyring ?? []).filter((k) => k.alg === alg.alg && validKeyHex(k.alg, k.key) &&
		Number.isInteger(k.id) && k.id >= (alg.idMin ?? 0) && k.id <= alg.idMax).map((k) => k.id));
	if (current != null) ids.add(current);
	return [[null, t(fallback)], ...[...ids].sort((a, b) => a - b).map((id) => [id, format(id)])];
}

const dmrPrivacy = (r) => r.dmrPrivacy ?? (r.dmrAesKid ? DMR_PRIV.aes : DMR_PRIV.default);
const dmrKeyId = (r) => (r.dmrPrivacyKey ?? r.dmrAesKid) || null;
const dmrPrivacyChoices = (t) => [
	[DMR_PRIV.default, t("editor.tot.default")], [DMR_PRIV.off, t("editor.alias.off")],
	[DMR_PRIV.basic, "Motorola Basic Privacy"], [DMR_PRIV.enhanced, t("editor.keys.alg.arc4")],
	[DMR_PRIV.aes, "AES-256"], [DMR_PRIV.aes128, "AES-128"],
];

function dmrKeyOptions(m, t, kind, current) {
	if (kind === DMR_PRIV.basic)
		return [[null, t("editor.privacy.hidden")], ...Array.from({ length: 255 }, (_, n) => [n + 1, String(n + 1)])];
	const token = kind === DMR_PRIV.enhanced ? "arc4" : kind === DMR_PRIV.aes128 ? "dmr128" : "dmr";
	return aesOptions(m, t, KEY_ALGS.find((a) => a.token === token), current, "editor.none");
}

// features: the connected radio's (null: none), which says the kinds a channel may be made
// FM squelch stores the qdmr scale. The DM-32 shows levels 0–9, with 0 explicitly open.
function fmSquelchLevel({ squelch }) {
	if (!squelch) return null;
	if (squelch === FM_SQUELCH_OPEN) return 0;
	return Math.min(9, Math.ceil(squelch / 2));
}

export function channelForm(m, t, { features = null } = {}) {
	const rt950 = !!m.rt950 || String(features || "").split(",").includes("RT950_CPS");
	const sel = (key, label, options, extra = {}) => ({ key, label: t(label), type: "select", options, ...extra });
	const chk = (key, label) => ({ key, label: t(label), type: "bool" });
	const txt = (key, label, parse, format) => ({ key, label: t(label), type: "text", parse, format });
	// the FM and DMR parts show only for a channel of that mode; the other mode's values are kept as they are. A
	// channel of a kind shows the DMR record fields its module uses
	const fm = (f) => ({ ...f, show: (r, value) => typingLowFm(r, value) || (r.mode === "fm" && !r.kind) });
	const dmr = (f) => ({ ...f, show: (r, value) => !typingLowFm(r, value) && r.mode === "dmr" && recordField(r, f.key) && (!f.show || f.show(r)) });
	const sfr = (f, label, options) => dmr({ ...sfrField(...f), label: t(label), type: "select", options, show: (r) => r.sfr && !r.kind });
	const kinds = offeredKinds(m, features);
	const mode = modeColumn(m, t, features);
	const kindFields = [];
	for (const k of kinds) {
		const mod = k.module, on = (r) => r.kind === k.id;
		const holder = { on, get: (r) => r.params, put: (r, key, v) => (r.params = { ...r.params, [key]: v }) };
		if (mod.systemType) kindFields.push({ ...sel("system", "editor.modes.system", (r) => systemOptions(m, t, mod.systemType, r.system)), key: `k${k.id}.system`, get: (r) => r.system, set: (r, v) => on(r) && (r.system = v), show: on });
		for (const flag of Object.keys(mod.flags ?? {})) kindFields.push({ ...chk(`k${k.id}.${flag}`, `editor.modes.flag.${flag}`), get: (r) => r[flag], set: (r, v) => on(r) && (r[flag] = !!v), show: on });
		if (mod.fallback) {
			kindFields.push({ ...sel(`k${k.id}.fallback`, "editor.modes.fallback", (r) => fallbackOptions(m, t, r.fallback, r)), get: (r) => r.fallback, set: (r, v) => on(r) && (r.fallback = v), show: (r) => on(r) && !r.noFallback });
		}
		const alg = KEY_ALGS.find((a) => a.token.toUpperCase() === k.token);
		for (let spec of mod.fields()) {
			if (rt950 && (spec.ciphers || ["aes", "keyId", "narrow", "dest", "rpt1", "rpt2"].includes(spec.key) && k.id !== 7)) continue;
			if (rt950 && ((k.id === 2 && spec.key === "squelch") || (k.id === 9 && spec.key === "ur"))) continue;
			if (rt950 && k.id === 6 && ["rxDgid","txDgid"].includes(spec.key)) spec = { ...spec, max: 99 };
			if (rt950 && k.id === 6 && spec.key === "dt") spec = { ...spec, options: () => [[2, "editor.ysf.dt_dn"], [3, "editor.ysf.dt_vw"]] };
			if (alg && spec.key === "keyId") {
				if (mod.requiredKeyAlg) {
					const get = (r) => on(r) ? r.params?.keyId : null;
					kindFields.push(sel(`k${k.id}.keyId`, `editor.keys.alg.${alg.token}`,
						(r) => aesOptions(m, t, alg, get(r), "editor.none"), {
							show: on, get, help: t("editor.nxdn.scrambler_help"),
							set: (r, id) => on(r) && (r.params = { ...r.params, keyId: id }),
						}));
				}
				continue;
			}
			if (spec.ciphers) {
				const have = Array.isArray(features) ? features : String(features ?? "").split(",");
				const ciphers = spec.ciphers.map(([flag, token]) => ({ flag, alg: KEY_ALGS.find((a) => a.token === token) }));
				const get = (r) => {
					const active = on(r) && ciphers.find(({ flag }) => r.params?.[flag]);
					return active ? `${active.flag}:${r.params.keyId}` : null;
				};
				kindFields.push(sel(`k${k.id}.encryption`, spec.label, (r) => [
					[null, t("editor.alias.off")],
					...ciphers.flatMap(({ flag, alg }) => {
						const current = r.params?.[flag] ? r.params.keyId : null;
						if (alg.feature && features != null && !have.includes(alg.feature) && current == null) return [];
						return aesOptions(m, t, alg, current, "editor.alias.off").slice(1)
							.map(([id, text]) => [`${flag}:${id}`, `${t(`editor.keys.alg.${alg.token}`)} · ${text}`]);
					}),
				], {
					show: on, get, help: t(spec.help),
					set: (r, v) => {
						if (!on(r)) return;
						const [selected, id] = (v ?? "").split(":");
						r.params = { ...r.params, keyId: id == null ? 0 : Number(id) };
						for (const { flag } of ciphers) r.params[flag] = flag === selected;
						if (spec.rxOnly && v != null) r.tagTx = false;
					},
				}));
			} else if (alg && spec.key === "aes") {
				const get = (r) => on(r) && r.params?.aes ? r.params.keyId : null;
				kindFields.push(sel(`k${k.id}.aes`, `editor.keys.alg.${alg.token}`,
					(r) => aesOptions(m, t, alg, get(r), "editor.alias.off"), {
						show: on, get, help: t(spec.help),
						set: (r, id) => on(r) && (r.params = { ...r.params, aes: id != null, keyId: id ?? 0 }),
					}));
			} else {
				kindFields.push(specField(spec, t, holder, `k${k.id}`));
			}
		}
	}
	const plainDmr = (r) => r.mode === "dmr" && !r.kind;
	const fields = [
		{ group: t("editor.form.basic") },
		txt("name", "editor.col.name", name(LIMITS.name)(t)),
		sel("mode", "editor.col.mode", mode.options, {
			get: mode.get, set: mode.set, show: (r, value) => !typingLowFm(r, value),
		}),
		{ type: "note", key: "kindNote", text: (value, w) => (w?.kind && !ownFreqs(w) ? t("editor.modes.freqs_system") : "") },
		sel("power", "editor.col.power", (r) => rt950 ? rt950PowerOptions(t, r) : powerOptions(t), rt950 ? {get:r=>r.power>=9?9:r.power>=6?6:3,help:t("editor.rt950.power_help")} : {}),
		// in a receive-only band TX follows RX, locked (rxFreq)
		{ type: "pair", key: "freqs", show: ownFreqs, disabled: (w, value) => !rt950 && listening(value),
			fields: [txt("rxHz", "editor.col.rx", rxFreq(m, t), mhz), { ...txt("txHz", "editor.col.tx", freq(t), mhz), disabled: (w, value) => receiveOnly(w) || (!rt950 && listening(value)), follows: "rxHz" }], buttons: [
			["→", t("editor.freq.rx_to_tx"), ([rx]) => [rx, rx]],
			["⇄", t("editor.freq.swap"), ([rx, tx]) => [tx, rx]],
			["←", t("editor.freq.tx_to_rx"), ([, tx]) => [tx, tx]],
		] },
		{ type: "note", key: "band", text: (value) => {
			const band = listenBand(parseFreq(value("rxHz")));
			return band ? t(`editor.band.${band}`) : "";
		} },
		txt("tot", "editor.col.tot", tot(t), (v) => (v ? String(v) : t("editor.tot.default"))),
		// a receive-only band makes the channel RX only on save (rxFreq): the box shows it as the RX frequency is typed
		{ ...chk("rxOnly", "editor.col.rx_only"), implied: rt950 ? () => false : listening, disabled: (r) => receiveOnly(r) || keyedRxOnly(r) || (monitor(r) && (r.rt950NativeMode>=15 || !advancedTx(features))), get: rxOnlyGet, set: (r,v) => rxOnlySet(r,v,features) },
		{ group: t("editor.form.mode_params"), show: (r, value) => !!r.kind && !typingLowFm(r, value) },
		...kindFields.map((f) => ({ ...f, show: (r, value) => !typingLowFm(r, value) && f.show(r) })),
		fm({ group: t("editor.form.analog") }),
		fm(sel("bw", "editor.col.bw", () => [[12.5, "12.5 kHz"], [25, "25 kHz"]])),
		fm(txt("rxTone", "editor.col.rx_tone", tone(t), (v) => v)),
		fm(txt("txTone", "editor.col.tx_tone", tone(t), (v) => v)),
		fm(sel("squelch", "editor.col.squelch", () => [[null, t("editor.squelch.default")],
			...[...Array(10).keys()].map((level) => [level, String(level)])], {
			get: fmSquelchLevel,
			set: (r, level) => {
				// Preserve an older record if the displayed level was left alone.
				if (level !== fmSquelchLevel(r))
					r.squelch = level === null ? 0 : level === 0 ? FM_SQUELCH_OPEN : level * 2;
			},
		})),
		fm(chk("vox", "editor.col.vox")),
		fm(chk("toneBurst", "editor.col.tone_burst")),
		// the signaling ID the channel sends (MDC-1200 PTT ID); when and which ID once a type is chosen
		fm(sel("aniType", "editor.col.ani_type", () => [[0, t("editor.ani.none")], [1, "MDC-1200"]])),
		{ ...sel("aniSend", "editor.col.ani_send", () => [[0, t("editor.ani.send_off")], [1, t("editor.ani.send_start")],
			[2, t("editor.ani.send_end")], [3, t("editor.ani.send_both")]]), show: aniOn },
		{ ...txt("aniId", "editor.col.ani_id", mdcId(t), mdcIdText), show: aniOn },
		{ ...chk("aniDecode", "editor.col.ani_decode"), show: aniOn },
		dmr({ group: t("editor.form.digital") }),
		dmr(sel("colorCode", "editor.col.cc", () => [...Array(16).keys()].map((n) => [n, String(n)]))),
		dmr(sel("timeslot", "editor.col.ts", () => [[1, "1"], [2, "2"]])),
		dmr(sel("contact", "editor.col.contact", () => refOptions(m.contacts, t))),
		dmr(sel("rxList", "editor.col.rx_list", () => refOptions(m.rxLists, t))),
		{ ...chk("acceptBadCrc", "editor.col.accept_bad_crc"), show: (r) => r.kind === 1, help: t("editor.col.accept_bad_crc_help") },
		dmr(txt("dmrId", "editor.col.channel_id", dmrId(t), (v) => (v ? String(v) : ""))),
		sel("crcRejects", "editor.col.crc_rejects", () => [[0, t("editor.general.off")], [1, t("editor.general.on")], [2, t("editor.crc.unchecked")]],
			{ show: plainDmr, get: (r) => r.crcRejects || 0 }),
		dmr(chk("dmo", "editor.col.dmo")),
		sel("dmrPrivacy", "editor.col.dmr_privacy", () => dmrPrivacyChoices(t), {
			show: plainDmr, get: dmrPrivacy,
			set: (r, kind) => {
				if (!plainDmr(r) || dmrPrivacy(r) === kind) return;
				r.dmrPrivacy = kind;
				r.dmrPrivacyKey = 0;
				delete r.dmrAesKid;
			},
		}),
		sel("dmrPrivacyKey", "editor.keys.id", (r) => dmrKeyOptions(m, t, dmrPrivacy(r), dmrKeyId(r)), {
			show: (r) => plainDmr(r) && dmrPrivacy(r) !== DMR_PRIV.default && dmrPrivacy(r) !== DMR_PRIV.off,
			optionsKey: dmrPrivacy,
			get: dmrKeyId,
			set: (r, id) => { if (plainDmr(r)) r.dmrPrivacyKey = id ?? 0; },
		}),
		dmr(sel("aliasTs1", "editor.col.alias_ts1", () => aliasOptions(t))),
		// P25's Soft ID (p25.md 4.2): the text bit of the talker alias for timeslot 1, on a conventional P25 channel
		{ key: "softId", label: t("editor.ctab.soft_id"), type: "bool", help: t("editor.ctab.soft_id_help"), show: (r) => r.kind === 2,
			get: (r) => (r.aliasTs1 & 2) !== 0, set: (r, v) => { if (r.kind === 2) r.aliasTs1 = v ? r.aliasTs1 | 2 : r.aliasTs1 & ~2; } },
		dmr(sel("aliasTs2", "editor.col.alias_ts2", () => aliasOptions(t))),
		dmr(chk("noBeep", "editor.col.no_beep")),
		...channelNetworkFields(m, t),
		{ group: t("editor.form.scan") },
		chk("zoneSkip", "editor.col.zone_skip"),
		chk("allSkip", "editor.col.all_skip"),
		chk("noEco", "editor.col.no_eco"),
		// roaming hunts DMR repeaters by their own frequencies: a channel of a kind follows its system instead
		{ ...chk("roam", "editor.col.roam"), show: (r) => !r.kind },
		{ group: t("editor.form.location") },
		sel("aprs", "editor.col.aprs", () => refOptions(m.aprs, t)),
		chk("useLocation", "editor.col.use_location"),
		{ ...txt("lat", "editor.col.lat", coord(t, 90), (v) => v.toFixed(4)), show: (r) => r.useLocation },
		{ ...txt("lon", "editor.col.lon", coord(t, 180), (v) => v.toFixed(4)), show: (r) => r.useLocation },
		dmr({ group: t("editor.form.sfr") }),
		dmr(chk("sfr", "editor.col.sfr")),
		sfr(["role", 0, 7], "editor.sfr.role", () => [0, 1, 2, 3, 4].map((n) => [n, t(`editor.sfr.role${n}`)])),
		sfr(["framing", 3, 3], "editor.sfr.framing", () => [0, 1, 2, 3].map((n) => [n, t(`editor.sfr.framing${n}`)])),
		sfr(["inbound", 5, 1], "editor.sfr.inbound", () => [[0, "TS1"], [1, "TS2"]]),
		sfr(["hang", 6, 3], "editor.sfr.hang", () => [[0, "1 s"], [1, "2 s"], [2, "4 s"], [3, t("editor.none")]]),
		sfr(["ccSet", 7, 1, "sfrB"], "editor.sfr.cc_set", () => [[0, t("editor.sfr.cc_channel")], [1, t("editor.sfr.cc_own")]]),
		sfr(["cc", 0, 15, "sfrB"], "editor.sfr.cc", () => [...Array(16).keys()].map((n) => [n, String(n)])),
	];
	if (!rt950) return fields;
	const unsupported = new Set(["tot","vox","toneBurst","aniType","aniSend","aniId","aniDecode","crcRejects","rxList","acceptBadCrc","dmo","dmrPrivacy","dmrPrivacyKey","aliasTs1","aliasTs2","noBeep","noEco","roam","aprs","useLocation","lat","lon","sfr","zoneSkip"]);
	const native = fields.filter(f => !unsupported.has(f.key) && !f.key?.startsWith("sfr") &&
		![t("editor.form.location"),t("editor.form.sfr")].includes(f.group)).map(f => {
		if(f.key === "squelch") return {...f, options:()=>Array.from({length:10},(_,n)=>[n,String(n)]), get:r=>r.squelch||0, set:(r,n)=>{r.squelch=n;}};
		if(f.key === "allSkip") return {...f,label:t("editor.rt950.skip"),set:(r,v)=>{r.allSkip=r.zoneSkip=!!v;}};
		if(f.key === "band") return {...f,text:()=>""};
		if(f.key === "dmrId") return {...f,label:t("editor.rt950.unit")};
		return f;
	});
	native.push({...chk("rt950Busy","editor.rt950.busy"),help:t("editor.rt950.busy_help")},
		{...chk("rt950Inverted","editor.rt950.inverted"),show:r=>!monitor(r)&&!r.kind&&r.mode==="dmr"},
		{...txt("rt950SourceCall","editor.rt950.source_call",(r,k,v)=>{const value=String(v).trim().toUpperCase();if(!/^[ -~]{0,10}$/.test(value))return t("editor.err.too_long",{max:10});r[k]=value;}),show:r=>[6,7,9].includes(r.kind),help:t("editor.rt950.source_call_help")});
	const nx = r => monitor(r) && r.rt950NativeMode <= 12;
	const t3 = r => monitor(r) && r.rt950NativeMode === 14;
	const p25 = r => monitor(r) && r.rt950NativeMode === 13;
	const fixed = (r, value) => t3(r) && (value ? Number(value("rt950Base")) : r.rt950Base) > 0;
	// The dialog parses every text input on Save. Ignore inactive fields, including
	// stale values left behind after switching modes. Base is parsed before First.
	const nativeInt = (key, label, show, min, max, { blank, format, help } = {}) => {
		const parse = int(min, max)(t);
		return { ...txt(key, label, (r, k, v) => {
			if (!show(r)) return;
			if (blank !== undefined && !String(v ?? "").trim()) {
				r[k] = blank;
				return;
			}
			return parse(r, k, v);
		}, format), show, help };
	};
	native.push(
		nativeInt("rt950Wacn", "editor.rt950.wacn", p25, 0, 0xfffff, { help: t("editor.rt950.access") }),
		nativeInt("rt950Sysid", "editor.rt950.sysid", p25, 0, 4095),
		nativeInt("rt950TxNac", "editor.rt950.txnac", p25, 0, 4095),
		nativeInt("rt950Syscode", "editor.rt950.syscode", t3, 0, 65535, { help: t("editor.rt950.access") }),
		nativeInt("rt950Group", "editor.rt950.group", r => monitor(r) && r.rt950NativeMode <= 14, 0, 0xffffff),
		nativeInt("rt950Ran", "editor.rt950.ran", nx, 0, 63),
		nativeInt("rt950Nac", "editor.rt950.nac", p25, 0, 4095, {
			blank: 65535, format: v => v === 65535 ? "" : String(v),
		}),
		nativeInt("rt950Base", "editor.rt950.base", t3, 0, 999000000),
		nativeInt("rt950First", "editor.rt950.first", fixed, 1, 4094, {
			blank: 1, format: v => v ? String(v) : "", help: t("editor.rt950.first_help"),
		}),
		sel("rt950Spacing", "editor.rt950.spacing", () => [5,6.25,10,12.5,15,20,25,30].map((v,i) => [i,v+" kHz"]), {
			show: fixed, get: r => r.rt950Spacing ?? 3,
			set: (r, v) => { if (fixed(r)) r.rt950Spacing = v; },
		})
	);
	return native;
}

const aliasOptions = (t) => [[0, t("editor.alias.off")], [1, "APRS"], [2, t("editor.alias.text")], [3, t("editor.alias.both")]];

const coord = (t, max) => (r, k, v) => {
	const n = Number(String(v).trim());
	if (!Number.isFinite(n) || Math.abs(n) > max) return t("editor.err.range", { min: -max, max });
	r[k] = n;
};

// A form in a dialog over a working copy of the record; Save hands the copy back
// opts.list: one field per line, for forms whose fields carry help text
export function formDialog(title, fields, record, t, onSave, opts = {}) {
	const work = { ...record };
	const errs = h("p", { class: "notice bad", hidden: true });
	const rows = [];
	const body = h("div", { class: opts.list ? "form-grid form-list" : "form-grid" });
	// One field: its label and input, kept in rows for sync() and save()
	const field = (f) => {
		const id = "f-" + f.key;
		const get = f.get || ((r) => r[f.key]);
		let input;
		if (f.type === "bool") {
			input = h("input", { type: "checkbox", id });
			input.checked = !!get(work);
		} else if (f.type === "select") {
			const opts = f.options(work);
			input = h("select", { id }, ...opts.map(([, label], i) => h("option", { value: String(i) }, label)));
			input.selectedIndex = Math.max(0, opts.findIndex(([v]) => v === get(work)));
			input._opts = opts;
			if (f.optionsKey) input._optionsKey = f.optionsKey(work);
		} else {
			const v = get(work);
			input = h("input", { type: "text", id, value: f.format ? f.format(v ?? "") : v ?? "", spellcheck: "false" });
		}
		const label = h("label", { for: id }, typeof f.label === "function" ? f.label(work) : f.label);
		const row = h("div", { class: "form-row" + (f.type === "bool" ? " form-check" : "") }, label, input, f.help ? h("span", { class: "small muted" }, f.help) : null);
		rows.push({ f, input, row, label });
		return row;
	};
	// a group with collapsed set is a section the user opens: its rows stay hidden until then
	let section = null;
	for (const f of fields) {
		const n0 = rows.length;
		if (f.group) {
			let row;
			if (f.collapsed != null) {
				const sec = { open: !f.collapsed };
				const btn = h("button", { type: "button", class: "form-toggle", "aria-expanded": String(sec.open) }, f.group);
				btn.addEventListener("click", () => {
					sec.open = !sec.open;
					btn.setAttribute("aria-expanded", String(sec.open));
					sync();
				});
				row = h("h3", { class: "form-group" }, btn);
				section = sec;
			} else {
				row = h("h3", { class: "form-group" }, f.group);
				section = null;
			}
			rows.push({ f: { key: null, type: "group", show: f.show }, input: null, row });
			body.append(row);
			continue;
		} else if (f.type === "custom") {
			// a part the caller draws (a table of rows): f.render() gives its element, f.parse(work) its errors on save
			const row = f.render();
			rows.push({ f, input: null, row });
			body.append(row);
		} else if (f.type === "note") {
			// a line of text from the inputs as they are typed
			const row = h("p", { class: "form-note small muted", hidden: true });
			rows.push({ f, input: null, row });
			body.append(row);
		} else if (f.type === "pair") {
			// two fields side by side with small buttons between them that act on both inputs
			const a = field(f.fields[0]), b = field(f.fields[1]);
			const [ia, ib] = rows.slice(-2).map((r) => r.input);
			const tools = f.buttons.map(([icon, name, fn]) => {
				const btn = h("button", { type: "button", class: "btn pair-btn", title: name, "aria-label": name, onclick: () => {
					const v = fn([ia.value, ib.value]);
					[ia.value, ib.value] = v;
					sync();
				} }, icon);
				return btn;
			});
			const mid = h("div", { class: "pair-tools" }, ...tools);
			const pair = h("div", { class: "form-pair" }, a, mid, b);
			rows.push({ f: { key: f.key, type: "pair", disabled: f.disabled, show: f.show }, input: null, row: pair, tools });
			body.append(pair);
		} else body.append(field(f));
		for (const r of rows.slice(n0)) r.section = section;
	}
	const byKey = (k) => rows.find((r) => r.f.key === k);
	// a row inside a closed section is hidden whatever its own show says
	const shut = (r) => r.section && !r.section.open;
	const value = (k) => byKey(k).input.value;
	const sync = () => {
		for (const r of rows) if (r.section) r.row.hidden = false;
		for (const { f, input, row, label, tools } of rows) {
			if (f.type === "pair") {
				for (const b of tools) b.disabled = !!f.disabled?.(work, value);
				if (f.show && row) row.hidden = !f.show(work);
				continue;
			}
			if (f.type === "group" || f.type === "custom") {
				if (f.show) row.hidden = !f.show(work, value);
				continue;
			}
			if (f.type === "note") {
				row.textContent = f.text(value, work);
				row.hidden = !row.textContent;
				continue;
			}
			if (f.type === "select") {
				if (f.optionsKey && input._optionsKey !== f.optionsKey(work)) {
					input._optionsKey = f.optionsKey(work);
					input._opts = f.options(work);
					input.replaceChildren(...input._opts.map(([, text], i) => h("option", { value: String(i) }, text)));
					input.selectedIndex = Math.max(0, input._opts.findIndex(([v]) => v === f.get(work)));
				}
				const v = input._opts[input.selectedIndex]?.[0];
				f.set ? f.set(work, v) : (work[f.key] = v);
			}
			if (f.implied) {
				const on = f.implied(value);
				if (on) input.checked = true;
				input.disabled = on;
			}
			if (f.type === "bool") (f.set ? f.set(work, input.checked) : (work[f.key] = input.checked));
			if (f.show) row.hidden = !f.show(work, value);
			if (typeof f.label === "function") label.textContent = f.label(work);
			if (f.disabled) {
				input.disabled = f.disabled(work, value);
				if (input.disabled && f.follows) input.value = byKey(f.follows).input.value;
			}
		}
		for (const r of rows) if (shut(r)) r.row.hidden = true;
	};
	body.addEventListener("change", sync);
	body.addEventListener("input", sync);
	sync();
	const dlg = h("dialog", { class: "confirm editor-dialog" });
	const save = () => {
		const bad = [];
		for (const { f, input } of rows) {
			if (f.type === "custom") {
				if (!f.show || f.show(work)) bad.push(...(f.parse(work) ?? []));
				continue;
			}
			if (f.type === "bool" || f.type === "pair" || f.type === "group" || f.type === "note") continue;
			if (f.type === "select") {
				const v = input._opts[input.selectedIndex]?.[0];
				f.set ? f.set(work, v) : (work[f.key] = v);
				continue;
			}
			const err = f.parse ? f.parse(work, f.key, input.value) : ((work[f.key] = input.value), null);
			if (err) bad.push(`${typeof f.label === "function" ? f.label(work) : f.label}: ${err}`);
		}
		if (bad.length) {
			errs.hidden = false;
			errs.textContent = bad.join(" · ");
			return;
		}
		onSave(work);
		dlg.close();
	};
	dlg.append(h("h2", {}, title), body, errs, h("div", { class: "confirm-actions" },
		button(t("editor.cancel"), () => dlg.close()), button(t("editor.save_record"), save, { primary: true })));
	dlg.addEventListener("close", () => dlg.remove());
	document.body.append(dlg);
	dlg.showModal();
}

// --- Members of a zone or an RX group list ---

export function membersDialog(title, members, pool, max, t, label, onSave) {
	let list = members.slice();
	const filter = h("input", { type: "search", placeholder: t("editor.filter"), "aria-label": t("editor.filter") });
	const avail = h("select", { multiple: true, size: 14, class: "members-list", "aria-label": t("editor.members.available") });
	const chosen = h("select", { multiple: true, size: 14, class: "members-list", "aria-label": t("editor.members.chosen") });
	const count = h("p", { class: "small muted" });
	const fill = () => {
		const f = filter.value.toLowerCase();
		const inList = new Set(list);
		avail.replaceChildren(...pool.filter((x) => !inList.has(x) && label(x).toLowerCase().includes(f))
			.map((x) => Object.assign(h("option", {}, label(x)), { _v: x })));
		chosen.replaceChildren(...list.map((x) => Object.assign(h("option", {}, typeof x === "number" ? t("editor.missing", { n: x }) : label(x)), { _v: x })));
		count.textContent = t("editor.members.count", { n: list.length, max });
	};
	const picked = (sel) => [...sel.selectedOptions].map((o) => o._v);
	const add = () => {
		list = [...list, ...picked(avail)].slice(0, max);
		fill();
	};
	const del = () => {
		const p = new Set(picked(chosen));
		list = list.filter((x) => !p.has(x));
		fill();
	};
	const move = (d) => {
		const p = new Set(picked(chosen));
		const idx = list.map((x, i) => (p.has(x) ? i : -1)).filter((i) => i >= 0);
		if (!idx.length || (d < 0 && idx[0] === 0) || (d > 0 && idx[idx.length - 1] === list.length - 1)) return;
		for (const i of d < 0 ? idx : idx.reverse()) [list[i], list[i + d]] = [list[i + d], list[i]];
		fill();
		for (const o of chosen.options) o.selected = p.has(o._v);
	};
	filter.addEventListener("input", fill);
	avail.addEventListener("dblclick", add);
	chosen.addEventListener("dblclick", del);
	fill();
	const dlg = h("dialog", { class: "confirm editor-dialog" });
	dlg.append(h("h2", {}, title),
		h("div", { class: "members" },
			h("div", {}, h("h3", {}, t("editor.members.available")), filter, avail),
			h("div", { class: "members-actions" }, button(t("editor.members.add"), add), button(t("editor.members.remove"), del),
				button(t("editor.move_up"), () => move(-1)), button(t("editor.move_down"), () => move(1))),
			h("div", {}, h("h3", {}, t("editor.members.chosen")), chosen, count)),
		h("div", { class: "confirm-actions" }, button(t("editor.cancel"), () => dlg.close()),
			button(t("editor.save_record"), () => {
				onSave(list);
				dlg.close();
			}, { primary: true })));
	dlg.addEventListener("close", () => dlg.remove());
	document.body.append(dlg);
	dlg.showModal();
}

export { refNumber, refLabel };
