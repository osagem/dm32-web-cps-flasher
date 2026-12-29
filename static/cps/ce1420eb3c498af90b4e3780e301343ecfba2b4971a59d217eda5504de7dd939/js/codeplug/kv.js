// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Copyright (c) 2026 lyra XE1POC (changes)
// The codeplug settings area (docs/spec/codeplug-settings.md): keyed values in a root sector and an optional channel tag sector of the EEPROM image,
// for settings the open-firmware layout has no field for. Entries are {key, value: Uint8Array}, in the area's order.
// A writer keeps the keys it doesn't know byte for byte and never writes over an area of a version it doesn't know.

import { EE } from "./image.js";
import { crc32 } from "../flasher/bytes.js";

export const KV_ADDR = EE + 0x0E000;
export const KV_SIZE = 0x1000;
export const KV_VERSION = 1;
export const KV_HDR = 16;	// the header length this version writes
const MAGIC = [0x52, 0x46, 0x4B, 0x56];	// "RFKV"

// The highest DMR ID a key may hold (CODEPLUG_DMR_ID_MAX); above it the key reads as absent
export const ID_MAX = 16776415;

// The scalar keys the editor knows (3), one row each: the codeplug model's field, the key, its type (3.1: uint, int,
// bool, enum or id), the bytes a writer stores and the setting's range. A key's meaning never changes. A new key is
// a row here, a row in the spec's table and a field on the Radio tab; decoding, encoding and validation follow the row
export const KEYS = [
	{ name: "splashSeconds", key: 13, type: "uint", size: 1, min: 1, max: 10 },
	{ name: "hideClock", key: 14, type: "bool", size: 1, min: 0, max: 1 },
	{ name: "fmBusy", key: 15, type: "bool", size: 1, min: 0, max: 1 },
	{ name: "tmoLock", key: 16, type: "bool", size: 1, min: 0, max: 1 },
	...Array.from({ length: 4 }, (_, i) => ({ name: "quickMsg" + i, key: 17 + i, type: "message", min: 1, max: 32 })),
	{ name: "arsServer", key: 0x0001, type: "id", size: 4, min: 0, max: ID_MAX },
	{ name: "ipGateway", key: 0x0002, type: "id", size: 4, min: 0, max: ID_MAX },
	{ name: "callEndTone", key: 0x0003, type: "bool", size: 1, min: 0, max: 1 },
	{ name: "totWarnTone", key: 0x0004, type: "bool", size: 1, min: 0, max: 1 },
	{ name: "batteryTone", key: 0x0005, type: "bool", size: 1, min: 0, max: 1 },
	{ name: "txDenyTone", key: 0x0006, type: "bool", size: 1, min: 0, max: 1 },
];
export const KEY = Object.fromEntries(KEYS.map((k) => [k.name, k.key]));

// The record keys the editor knows (3.2): one per signaling tone event (Settings > Signaling tones), 32 bytes each: the
// outputs for DMR and FM (0 the radio's own sound, 1 off, 2 speaker, 3 on air, 4 both), then ten frequencies (u16) and ten
// lengths in 10 ms units; the first five of each come first, as the first version's 17 byte record had them, and the
// other five follow. In the model a record is {dmr, fm, hz: [10], ms: [10]}, the lengths in ms (0 ends the chain);
// null is an absent key. air: the event has an on-air copy (the end of a reception has none); fmAir: and FM sends it
export const SIG_STEPS = 10;
export const SIG_BASE = 5;	// the steps laid out as the first version's record had them
export const SIG_HZ_MAX = 3400;
export const SIG_HZ_UNIT = 10;	// frequencies are multiples of this
export const SIG_MS_MAX = 900;	// a step's length, and the chain's total: the radio cuts it to this
export const SIG_REC_LEN = 2 + 3 * SIG_STEPS;
// Byte offsets of step i's frequency and length in a record
const recHz = (i) => i < SIG_BASE ? 2 + 2 * i : 2 + 3 * SIG_BASE + 2 * (i - SIG_BASE);
const recMs = (i) => i < SIG_BASE ? 2 + 2 * SIG_BASE + i : 2 + 3 * SIG_BASE + 2 * (SIG_STEPS - SIG_BASE) + (i - SIG_BASE);
export const RECORD_KEYS = [
	{ name: "sigBegin", key: 0x0007, type: "record", air: true, fmAir: true },
	{ name: "sigEnd", key: 0x0008, type: "record", air: true, fmAir: true },
	{ name: "sigIdle", key: 0x0009, type: "record", air: false, fmAir: false },
	{ name: "sigStartup", key: 0x000C, type: "record", air: false, fmAir: false },
];
const SCALAR_MAX = 8;	// a scalar's widest value

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

// The area in an image's bytes: {state, entries}. state: "valid"; "empty" (an erased sector); "bad" (anything else
// that isn't a valid area, version 0 too); "newer" (our magic with a later version). Only a valid area has entries
// A continuation holds only channel mode tags, never identity or key records.
// The two slots alternate. The sole commit point is the journaled root sector.
const PRIMARY = 0xF000, ALTERNATE = 0xD000;
// The final 44 bytes of a color startup image are in sector D. New radios
// advertise support for a shorter tag page immediately after those bytes.
const SHARED = 0xD02C;
const slot = offset => offset === PRIMARY || offset === ALTERNATE || offset === SHARED;
export const kvSector = offset => offset === SHARED ? ALTERNATE : offset;
export const kvEnd = offset => kvSector(offset) + KV_SIZE;
const tag = (e) => e.key >= 0x0400 && e.key < 0x0800;
const page = (b, a) => b.subarray(a, kvEnd(a));
export function kvTail(bytes) {
	if (!bytes || !MAGIC.every((x, i) => bytes[KV_ADDR + i] === x)) return 0;
	const next = u32(bytes, KV_ADDR + 12);
	return slot(next) ? next : 0;
}

function decodePage(s, size = KV_SIZE) {
	if (s.length !== size) return { state: "empty", entries: [] };
	if (!MAGIC.every((x, i) => s[i] === x)) return { state: s.every((x) => x === 0xFF) ? "empty" : "bad", entries: [] };
	// no version 0 was ever written: a damaged byte, not a later version's area that must be left alone
	if (s[4] !== KV_VERSION) return { state: s[4] > KV_VERSION ? "newer" : "bad", entries: [] };
	const hdr = s[5], len = u16(s, 6);
	if (hdr < KV_HDR || hdr + len > size) return { state: "bad", entries: [] };
	const data = s.subarray(hdr, hdr + len);
	if (crc32(data) !== u32(s, 8)) return { state: "bad", entries: [] };
	const entries = [];
	for (let o = 0; o < len;) {
		if (o + 4 > len) return { state: "bad", entries: [] };
		const key = u16(data, o), n = u16(data, o + 2);
		if (o + 4 + n > len) return { state: "bad", entries: [] };
		entries.push({ key, value: data.slice(o + 4, o + 4 + n) });
		o += 4 + n;
	}
	return { state: "valid", entries };
}

function validTail(s, offset, last = 0x03FF) {
	const records = decodePage(s, kvEnd(offset) - offset).entries;
	if (s[5] !== KV_HDR || u32(s, 12) || !records.length) return false;
	for (const e of records) {
		if (!tag(e) || e.key <= last) return false;
		last = e.key;
	}
	return true;
}

export function decodeArea(bytes) {
	const head = decodePage(page(bytes, KV_ADDR)), offset = kvTail(bytes);
	if (head.state !== "valid" || !offset) return head;
	const tail = page(bytes, offset);
	const last = head.entries.reduce((m, e) => tag(e) ? Math.max(m, e.key) : m, 0x03FF);
	if (!validTail(tail, offset, last)) return { state: "bad", entries: [] };
	return { state: "valid", entries: head.entries.concat(decodePage(tail, tail.length).entries) };
}

// An unrecognized page may belong to another layout. Never claim it.
function available(s, offset = PRIMARY) {
	return s.length === kvEnd(offset) - offset && (s.every(x => x === 255) || validTail(s, offset));
}

export function kvCapacity(bytes, records, hdr) {
	const free = KV_SIZE - hdr;
	if (hdr !== KV_HDR || bytes.length < PRIMARY + KV_SIZE ||
		(kvTail(bytes) === 0 && u32(bytes, KV_ADDR + 12) && decodePage(page(bytes, KV_ADDR)).state === "valid"))
		return free;
	if (!available(page(bytes, PRIMARY)) && !kvTail(bytes)) return free;
	let extra = 0;
	for (const e of records.filter(tag).sort((a, b) => b.key - a.key)) {
		if (extra + 4 + e.value.length > KV_SIZE - KV_HDR) break;
		extra += 4 + e.value.length;
	}
	return free + extra;
}

// Move an in-memory tag page without touching adjacent image bytes.
function moveTail(bytes, from, to) {
	if (from === to) return;
	const src = page(bytes, from), dest = page(bytes, to);
	const used = KV_HDR + u16(src, 6);
	if (used > dest.length) throw new RangeError("Too many channel tags for a shared RFKV sector");
	if (!available(dest, to)) throw new RangeError("File continuation slot is occupied");
	dest.fill(0xFF);
	dest.set(src.subarray(0, used));
	src.fill(0xFF);
	bytes.set(idValue(to), KV_ADDR + 12);
}

// A color logo added to a file from older firmware must not destroy its tag header.
export function makeRoomForSplash(bytes) {
	if (kvTail(bytes) !== ALTERNATE) return;
	if (decodeArea(bytes).state !== "valid") throw new RangeError("Damaged RFKV continuation");
	moveTail(bytes, ALTERNATE, PRIMARY);
}

// Select an inactive page on the connected radio, regardless of the source file's layout.
export async function kvUpload(bytes, read, shared = false, hasSplash = null) {
	const offset = kvTail(bytes);
	if (!offset) return { tail: 0, old: 0 };
	if (decodeArea(bytes).state !== "valid") throw new RangeError("Damaged RFKV continuation");
	const root = await read(KV_ADDR), source = page(bytes, offset);
	const active = decodePage(root);
	const old = active.state === "valid" ? u32(root, 12) : 0;
	if (!["valid", "empty"].includes(active.state) || (old && !slot(old)))
		throw new RangeError("Cannot replace an unknown RFKV layout");
	if (old === SHARED && !shared) throw new RangeError("Update radio firmware for shared RFKV and startup images");
	let target = PRIMARY;
	if (old) {
		const block = await read(kvSector(old)), installed = block.subarray(old - kvSector(old));
		const last = active.entries.reduce((m, e) => tag(e) ? Math.max(m, e.key) : m, 0x03FF);
		if (!validTail(installed, old, last)) throw new RangeError("Damaged RFKV continuation on radio");
		const used = KV_HDR + u16(source, 6);
		const same = sameBytes(installed.subarray(0, used), source.subarray(0, used));
		// A change to the logo also needs to retire a live D sector before editing it.
		if (same && (old === PRIMARY || sameBytes(block.subarray(0, SHARED - ALTERNATE), bytes.subarray(ALTERNATE, SHARED))))
			target = old;
		else if (old === PRIMARY)
			target = shared ? SHARED : ALTERNATE;
	}
	if (target !== old) {
		const block = await read(kvSector(target));
		// A valid retired aligned page can be reclaimed. Otherwise only
		// a known logo or an erased prefix can be replaced by a logo edit.
		const retired = target === SHARED && validTail(block, ALTERNATE);
		if (target === SHARED && !retired && hasSplash) {
			const prefix = block.subarray(0, SHARED - ALTERNATE);
			if (!prefix.every(x => x === 255) && !sameBytes(prefix, bytes.subarray(ALTERNATE, SHARED)) && !await hasSplash())
				throw new RangeError("RFKV continuation slot is occupied");
		}
		if (!retired && !available(block.subarray(target - kvSector(target)), target)) {
			if (target === ALTERNATE && available(block.subarray(SHARED - ALTERNATE), SHARED))
				throw new RangeError("RFKV continuation slot is occupied. Update firmware to keep the color startup image");
			throw new RangeError("RFKV continuation slot is occupied");
		}
	}
	// Aligned and shared views of sector D overlap. Relocate through F
	// when importing an aligned file into a radio with an active F page.
	if (offset === ALTERNATE && target === SHARED) makeRoomForSplash(bytes);
	moveTail(bytes, kvTail(bytes), target);
	return { tail: target, old };
}

// A key's value: the first entry's (4, "one entry per key"), or null when absent
export function getValue(entries, key) {
	return entries.find((e) => e.key === key)?.value ?? null;
}

// Entries with key set to value: replaced in place, appended when new; later entries of the key dropped
export function setValue(entries, key, value) {
	const out = [];
	let done = false;
	for (const e of entries) {
		if (e.key !== key) out.push(e);
		else if (!done) {
			out.push({ key, value: Uint8Array.from(value) });
			done = true;
		}
	}
	if (!done) out.push({ key, value: Uint8Array.from(value) });
	return out;
}

// Entries without key (every entry of it)
export function deleteValue(entries, key) {
	return entries.filter((e) => e.key !== key);
}

// Entries as a writer keeps them: the first of each key, in order
export function dedupe(entries) {
	const seen = new Set();
	return entries.filter((e) => !seen.has(e.key) && seen.add(e.key));
}

// Whether v is a value row's setting takes: a bool is true or false, the others an integer in the row's range
export function keyValid(row, v) {
	if (row.type === "message") return typeof v === "string" && /^[ -~]{1,32}$/.test(v);
	return row.type === "bool" ? typeof v === "boolean" : Number.isInteger(v) && v >= row.min && v <= row.max;
}

// A scalar key's setting as row describes it: a number, or true or false for a bool; null when the key is absent or
// holds a value the setting can't take (empty, longer than a scalar, past 32 bits, outside the range), which reads as
// absent (3.1). A shorter value zero-extends, an int sign-extends from its stored length
export function getKey(entries, row) {
	const v = getValue(entries, row.key);
	if (row.type === "message") {
		const text = v && v.length <= 32 ? String.fromCharCode(...v) : null;
		return keyValid(row, text) ? text : null;
	}
	if (!v || v.length === 0 || v.length > SCALAR_MAX) return null;
	if (row.type === "bool") return v.some((x) => x !== 0);
	const fill = row.type === "int" && (v[v.length - 1] & 0x80) ? 0xFF : 0;
	let n = 0;
	for (let i = 0; i < 4; i++) n += (i < v.length ? v[i] : fill) * 2 ** (8 * i);
	for (let i = 4; i < v.length; i++) if (v[i] !== fill) return null;
	if (row.type === "int") {
		if (v.length > 4 && (n >= 2 ** 31) !== (fill !== 0)) return null;
		if (n >= 2 ** 31) n -= 2 ** 32;
	}
	return keyValid(row, n) ? n : null;
}

// The value a writer stores for a scalar: row.size bytes, little endian. A scalar is written whole (4)
export function keyValue(row, v) {
	if (row.type === "message") return new TextEncoder().encode(v);
	const n = row.type === "bool" ? (v ? 1 : 0) : v;
	return Uint8Array.from({ length: row.size }, (_, i) => Math.floor(n / 2 ** (8 * i)) & 0xFF);
}

export function idValue(id) {
	return Uint8Array.of(id & 0xFF, (id >>> 8) & 0xFF, (id >>> 16) & 0xFF, (id >>> 24) & 0xFF);
}

// Whether rec is a record row's setting takes: the outputs the event has, a frequency up to 3400 Hz in steps of 10, each
// length a multiple of 10 ms up to 900
export function recordValid(row, rec) {
	if (!rec || !Array.isArray(rec.hz) || !Array.isArray(rec.ms) || rec.hz.length !== SIG_STEPS || rec.ms.length !== SIG_STEPS) return false;
	const out = (v, air) => Number.isInteger(v) && v >= 0 && v <= 4 && (air || (v !== 3 && v !== 4));
	return out(rec.dmr, row.air) && out(rec.fm, row.fmAir)
		&& rec.hz.every((x) => Number.isInteger(x) && x >= 0 && x <= SIG_HZ_MAX && x % SIG_HZ_UNIT === 0)
		&& rec.ms.every((x) => Number.isInteger(x) && x >= 0 && x <= SIG_MS_MAX && x % 10 === 0);
}

// A record key's setting: null when the key is absent or holds what the setting can't take, which reads as absent
// (3.1). A shorter value reads with the missing fields zero, a longer one (a later version's) from the front
export function getRecord(entries, row) {
	const v = getValue(entries, row.key);
	if (!v || v.length === 0) return null;
	const b = new Uint8Array(SIG_REC_LEN);
	b.set(v.subarray(0, SIG_REC_LEN));
	const rec = { dmr: b[0], fm: b[1], hz: [], ms: [] };
	for (let i = 0; i < SIG_STEPS; i++) {
		rec.hz.push(u16(b, recHz(i)));
		rec.ms.push(b[recMs(i)] * 10);
	}
	return recordValid(row, rec) ? rec : null;
}

// The value a writer stores for a record: its 32 bytes. A stored value longer than that keeps the bytes after them (4)
export function recordValue(rec, old = null) {
	const b = new Uint8Array(Math.max(SIG_REC_LEN, old ? old.length : 0));
	if (old) b.set(old);
	b[0] = rec.dmr;
	b[1] = rec.fm;
	for (let i = 0; i < SIG_STEPS; i++) {
		b[recHz(i)] = rec.hz[i] & 0xFF;
		b[recHz(i) + 1] = rec.hz[i] >> 8;
		b[recMs(i)] = rec.ms[i] / 10;
	}
	return b;
}

export const sameRecord = (a, b) => a === b || (a != null && b != null && a.dmr === b.dmr && a.fm === b.fm
	&& a.hz.every((x, i) => x === b.hz[i]) && a.ms.every((x, i) => x === b.ms[i]));

// The sector for entries (duplicates dropped): header, entries, 0xFF to the end. Throws when they don't fit. prev, a
// valid area's sector, gives its header length and the header bytes past the CRC, kept as found (2.4: a later
// version's fields and the continuation); a new area has them 0
export function encodeArea(entries, prev = null) {
	entries = dedupe(entries);
	const hdr = prev ? prev[5] : KV_HDR;
	const len = entries.reduce((n, e) => n + 4 + e.value.length, 0);
	if (hdr + len > KV_SIZE) throw Object.assign(new RangeError("codeplug settings area full"), { used: len, max: KV_SIZE - hdr });
	const s = new Uint8Array(KV_SIZE).fill(0xFF);
	let o = hdr;
	for (const e of entries) {
		s[o] = e.key & 0xFF;
		s[o + 1] = e.key >> 8;
		s[o + 2] = e.value.length & 0xFF;
		s[o + 3] = e.value.length >> 8;
		s.set(e.value, o + 4);
		o += 4 + e.value.length;
	}
	s.set(MAGIC, 0);
	s[4] = KV_VERSION;
	s[5] = hdr;
	s[6] = len & 0xFF;
	s[7] = len >> 8;
	const crc = crc32(s.subarray(hdr, hdr + len));
	s.set(idValue(crc), 8);
	if (prev) s.set(prev.subarray(12, hdr), 12);
	else s.fill(0, 12, hdr);
	return s;
}

// Write entries into an image's bytes as the area, only when the sector's bytes change. Refuses (returns false,
// writes nothing) over an area of a newer version. True when the sector holds the entries afterwards
export function putArea(bytes, entries) {
	const state = decodeArea(bytes).state, current = kvTail(bytes);
	if (state === "newer") return false;
	if (current && state !== "valid") throw new RangeError("Damaged RFKV continuation");
	const have = page(bytes, KV_ADDR), prev = state === "valid" ? have : null;
	const hdr = prev ? prev[5] : KV_HDR;
	const all = dedupe(entries);
	let used = all.reduce((n, e) => n + 4 + e.value.length, 0);
	if (used <= KV_SIZE - hdr) {
		const one = encodeArea(all, prev);
		if (current) {
			one.fill(0, 12, 16);
			page(bytes, current).fill(0xFF);
		}
		have.set(one);
		return true;
	}
	const max = kvCapacity(bytes, all, hdr);
	if (used > max) throw Object.assign(new RangeError("codeplug settings area full"), { used, max });
	const overflow = all.filter(tag).sort((a, b) => b.key - a.key);
	let n = 0;
	while (used > KV_SIZE - hdr) used -= 4 + overflow[n++].value.length;
	const tail = overflow.slice(0, n).reverse(), first = tail[0].key;
	const head = encodeArea(all.filter(e => !tag(e) || e.key < first), prev);
	const second = encodeArea(tail);
	let offset = current || PRIMARY;
	if (offset === SHARED && KV_HDR + u16(second, 6) > kvEnd(offset) - offset) {
		if (!available(page(bytes, PRIMARY))) throw new RangeError("File continuation slot is occupied");
		page(bytes, offset).fill(0xFF);
		offset = PRIMARY;
	}
	head.set(idValue(offset), 12);
	page(bytes, offset).set(second.subarray(0, kvEnd(offset) - offset));
	have.set(head);
	return true;
}

// The keys an edit changes, written onto the area: vals is {name: value, or null for absent}, the names KEYS'. The
// area is left alone when every key already reads as asked, and refused when it is newer (false)
export function putKeys(bytes, vals) {
	const area = decodeArea(bytes);
	const todo = KEYS.filter((row) => row.name in vals && getKey(area.entries, row) !== vals[row.name]);
	if (!todo.length) return true;
	if (area.state === "newer") return false;
	// an invalid area starts a new one: nothing in it could be read (4)
	let entries = dedupe(area.entries);
	for (const row of todo) {
		const v = vals[row.name];
		entries = v == null ? deleteValue(entries, row.key) : setValue(entries, row.key, keyValue(row, v));
	}
	return putArea(bytes, entries);
}

const sameBytes = (a, b) => a === b || (a != null && b != null && a.length === b.length && a.every((x, i) => x === b[i]));

// The area a write to a radio sends (6, 7), put into file's bytes. base is the image the editor opened.
// - The radio's area is of a newer version: the radio's, as it is.
// - The edit didn't change the area from base, or the file's isn't valid: the radio's. A file without an area
//   (another tool's, 0xFF there) never erases the keys.
// - The edit changed it and the radio has a valid area: the radio's area with only the keys the edit changed, set or
//   removed. A key the radio's menu or debug link changed since the file was read keeps the radio's value.
// - The radio has no valid area, or no base is given (a file sent as it is): the file's.
// Throws RangeError when the radio's keys and the edit's don't fit together
export function areaForWrite(file, radio, base = null, { forceKeys = [] } = {}) {
	const sector = (b) => b.subarray(KV_ADDR, KV_ADDR + KV_SIZE);
	const f = decodeArea(file), r = decodeArea(radio);
	if ((kvTail(file) && f.state !== "valid") || (kvTail(radio) && r.state !== "valid") ||
		(kvTail(base) && decodeArea(base).state !== "valid")) throw new RangeError("Damaged RFKV continuation");
	const forced = new Set(forceKeys.filter((key) => getValue(f.entries, key) != null));
	if (r.state === "newer" && forced.size) throw new RangeError("Newer codeplug settings area; cannot write channel modes safely");
	const edited = forced.size > 0 || !base ||
		(kvTail(file) && !sameBytes(page(file, kvTail(file)), page(base, kvTail(file)))) || !sector(file).every((x, i) => x === sector(base)[i]);
	if (r.state === "newer" || !edited || f.state !== "valid") {
		const offset = kvTail(radio);
		if (offset) {
			if (!available(page(file, offset), offset)) throw new RangeError("File continuation slot is occupied");
			file.set(page(radio, offset), offset);
		}
		sector(file).set(sector(radio));
		return;
	}
	if (!base || r.state !== "valid") return;
	const was = decodeArea(base).entries;
	let entries = dedupe(r.entries);
	for (const key of new Set([...was, ...f.entries].map((e) => e.key))) {
		const now = getValue(f.entries, key);
		if (!forced.has(key) && sameBytes(getValue(was, key), now)) continue;
		entries = now == null ? deleteValue(entries, key) : setValue(entries, key, now);
	}
	if (kvTail(file) || kvTail(radio) || (radio[KV_ADDR + 5] === KV_HDR && !u32(radio, KV_ADDR + 12) && !u32(file, KV_ADDR + 12)))
		putArea(file, entries);
	else sector(file).set(encodeArea(entries, sector(radio)));
}
