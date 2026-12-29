// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const page = new URL("../codeplug/index.html", import.meta.url);
const html = readFileSync(page, "utf8");
const entry = new URL(html.match(/<script type="module" src="([^"]+\/js\/editor\/app\.js[^"]*)"/)[1], page);
const load = (path) => import(new URL(path, entry));
const { BleStream, BLE_ADAPTERS, BLE_CHUNK, bleSupported, bleVersion, probeBle } = await load("../codeplug/ble.js");
const { CpsSerial } = await load("../codeplug/transport.js");
const { FakeCpsRadio } = await load("../codeplug/fakecps.js");
const { empty, encode, decode, newChannel } = await load("../codeplug/model.js");
const { encodeArea, kvTail, KV_ADDR } = await load("../codeplug/kv.js");
const { parseFrames, CMD } = await load("../flasher/link.js");
const { radios } = JSON.parse(readFileSync(new URL("../data/radios.json", import.meta.url), "utf8"));

function fakeBleDevice({ name = "DX32-PM1AT（BLE）", writeWithoutResponse = true, onStart = null, onWrite = null } = {}) {
	const adapter = BLE_ADAPTERS.find((a) => a.prefixes.some((prefix) => name.startsWith(prefix)));
	assert.ok(adapter, `test adapter for ${name}`);
	const writes = [], queries = [], listeners = new Map(), rxListeners = new Set();
	const tx = {
		properties: { write: !writeWithoutResponse, writeWithoutResponse },
		async writeValueWithoutResponse(bytes) {
			const copy = Uint8Array.from(bytes);
			writes.push(copy);
			await onWrite?.(copy);
		},
		async writeValueWithResponse(bytes) {
			const copy = Uint8Array.from(bytes);
			writes.push(copy);
			await onWrite?.(copy);
		},
	};
	const rx = {
		properties: { notify: true },
		starts: 0,
		async startNotifications() {
			this.starts++;
			await onStart?.(rx);
			return this;
		},
		addEventListener(type, fn) { if (type === "characteristicvaluechanged") rxListeners.add(fn); },
		removeEventListener(type, fn) { if (type === "characteristicvaluechanged") rxListeners.delete(fn); },
		emit(bytes) {
			// A browser may deliver a DataView with an offset into a larger ArrayBuffer.
			const storage = new Uint8Array(bytes.length + 5).fill(0xA7);
			storage.set(bytes, 2);
			const value = new DataView(storage.buffer, 2, bytes.length);
			for (const fn of [...rxListeners]) fn({ target: { value } });
		},
	};
	const service = {
		async getCharacteristic(uuid) {
			queries.push(uuid);
			if (uuid === adapter.write) return tx;
			if (uuid === adapter.notify) return rx;
			throw new DOMException("missing characteristic", "NotFoundError");
		},
	};
	const server = {
		async getPrimaryService(uuid) {
			queries.push(uuid);
			if (uuid !== adapter.service) throw new DOMException("missing service", "NotFoundError");
			return service;
		},
	};
	const gatt = {
		connected: false,
		disconnects: 0,
		async connect() { this.connected = true; return server; },
		disconnect() {
			this.disconnects++;
			if (!this.connected) return;
			this.connected = false;
			for (const fn of [...(listeners.get("gattserverdisconnected") || [])]) fn();
		},
	};
	return {
		name, gatt, rx, tx, writes, queries,
		addEventListener(type, fn) {
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type).add(fn);
		},
		removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
	};
}

function area9Reply({ git = "abc12345", radioType = 6, structVersion = 3 } = {}) {
	const d = new Uint8Array(46);
	d[0] = structVersion;
	d[4] = radioType;
	d.set(new TextEncoder().encode(git), 8);
	d.set(new TextEncoder().encode("20261227120000"), 24);
	d[40] = 24;
	d[44] = 0xFF;
	d[45] = 0xFF;
	return d;
}

test("BleStream.request filters transparent adapter names, opens FFE0/FFE1/FFE2 and drains the DX32 banner", async () => {
	const origNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	const origSecure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");
	const device = fakeBleDevice({
		onStart: (rx) => { setTimeout(() => rx.emit([0x2D]), 5); },
	});
	let asked = null;
	try {
		Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: true });
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { bluetooth: {
			async requestDevice(options) { asked = options; return device; },
		} } });
		assert.equal(bleSupported(), true);
		const stream = await BleStream.request({ settleMs: 30, writeGap: 0 });
		assert.equal(stream.transport, "bluetooth");
		assert.equal(stream.isBleAdapter, true);
		assert.equal(stream.bleChunk, BLE_CHUNK);
		assert.equal(stream.bleX2Max, 232);
		assert.equal(stream.chunk, 240);
		assert.equal(stream.adapter.key, "dx32");
		assert.deepEqual(asked.filters, BLE_ADAPTERS.flatMap((a) => a.prefixes.map((namePrefix) => ({ namePrefix }))));
		for (const uuid of ["0000ffe0-0000-1000-8000-00805f9b34fb", "0000ff00-0000-1000-8000-00805f9b34fb", "0000bf98-0000-1000-8000-00805f9b34fb"]) {
			assert.ok(asked.optionalServices.includes(uuid), uuid);
		}
		assert.equal(device.rx.starts, 1);
		// The connect banner and the radio's 0x2D answer were drained after settleMs.
		assert.equal(stream.buf.length, 0);
		assert.equal(stream.received, 0);
		assert.equal(stream.first.length, 0);
		// Writes are one whole frame per ATT write (<=240 B), serialized, then notifications arrive with offset views.
		await stream.write(Uint8Array.from({ length: 250 }, (_, i) => i));
		assert.deepEqual(device.writes.map((w) => w.length), [240, 10]);
		assert.equal(stream.writeMethod, "withoutResponse");
		device.rx.emit([1, 2, 3, 4]);
		assert.deepEqual(Array.from(stream.buf), [1, 2, 3, 4]);
		assert.deepEqual(Array.from(stream.take(2)), [1, 2]);
		assert.deepEqual(Array.from(stream.take(2)), [3, 4]);
		await stream.close();
		assert.equal(stream.closed, true);
		assert.equal(device.gatt.connected, false);
	} finally {
		if (origNavigator) Object.defineProperty(globalThis, "navigator", origNavigator); else delete globalThis.navigator;
		if (origSecure) Object.defineProperty(globalThis, "isSecureContext", origSecure); else delete globalThis.isSecureContext;
	}
});

test("BleStream maps BF_Writer to FF00/FF02/FF01 and reports missing services as NotSupportedError", async () => {
	const device = fakeBleDevice({ name: "BF_Writer_ECD5" });
	const stream = await BleStream.open(device, { writeGap: 0 });
	assert.equal(stream.adapter.key, "bf_writer");
	assert.equal(stream.settleMs, 0);
	assert.ok(device.queries.includes("0000ff00-0000-1000-8000-00805f9b34fb"));
	assert.ok(device.queries.includes("0000ff02-0000-1000-8000-00805f9b34fb"));
	assert.ok(device.queries.includes("0000ff01-0000-1000-8000-00805f9b34fb"));
	await stream.close();

	const missing = fakeBleDevice({ name: "BH7JAG-DM32(BLE)" });
	missing.gatt.connect = async () => ({
		async getPrimaryService() { throw new DOMException("missing service", "NotFoundError"); },
	});
	await assert.rejects(BleStream.open(missing), { name: "NotSupportedError" });
	assert.ok(missing.gatt.disconnects > 0);
});

test("BleStream.open retries transient GATT connection failures three times and then gives up", async () => {
	let calls = 0;
	const flaky = fakeBleDevice({ name: "DX32-PM1AT（BLE）" });
	const connect = flaky.gatt.connect.bind(flaky.gatt);
	flaky.gatt.connect = async () => {
		calls++;
		if (calls < 3) throw new DOMException("GATT busy", "NetworkError");
		return connect();
	};
	const stream = await BleStream.open(flaky, { settleMs: 30, writeGap: 0, retryDelay: 1 });
	assert.equal(calls, 3);
	await stream.close();

	let failed = 0;
	const down = fakeBleDevice({ name: "DX32-PM1AT（BLE）" });
	down.gatt.connect = async () => { failed++; throw new DOMException("radio off", "NetworkError"); };
	await assert.rejects(BleStream.open(down, { retryDelay: 1 }), { name: "NetworkError", message: "radio off" });
	assert.equal(failed, 3);
});

test("probeBle retries a refused area 9, prefers DebugLink features, then the cached cable features", async () => {
	const origLocal = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	const store = new Map([["dm32:features:abc12345", "FM,IDDB_COMPACT,CPS_FAST"]]);
	try {
		Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
			getItem: (k) => store.get(k) ?? null,
			setItem: (k, v) => store.set(k, String(v)),
		} });
		let reads = 0, clear = 0;
		const seenTimeouts = [], seenTries = [];
		const link = {
			timeout: 20000,
			s: { clear() { clear++; } },
			async cpsRead(area, addr, len, tries) {
				assert.deepEqual([area, addr, len], [9, 0, 46]);
				seenTimeouts.push(link.timeout);
				seenTries.push(tries);
				reads++;
				return reads === 1 ? null : area9Reply();
			},
			async version() { throw new Error("DebugLink VERSION unavailable"); },
			async chip() { return { uid: "chip" }; },
		};
		const p = await probeBle(link);
		assert.equal(reads, 2);
		assert.ok(clear >= 1);
		// Area 9 is bounded on both attempts: a silent radio must not wait out the 20 s Bluetooth timeout per try.
		assert.deepEqual(seenTimeouts, [3000, 3000]);
		// Each try is a single send: bleVersion owns the retry pauses and the 4 s whole-read budget, not cpsRead's 5 tries.
		assert.deepEqual(seenTries, [1, 1]);
		assert.equal(link.timeout, 20000);
		assert.equal(p.board, "DM-32UV");
		assert.equal(p.git, "abc12345");
		assert.equal(p.features, "FM,IDDB_COMPACT,CPS_FAST");
		assert.equal(p.version.git, "abc12345", "without DebugLink VERSION the radio info's git is still available");
		assert.equal(p.debugLink, true, "INFO_CHIP answered, so the debug link itself is reachable");
		assert.deepEqual(p.chip, { uid: "chip" });
		assert.equal(p.flash, 0x1000000, "flash size comes from the same area 9 answer");
		const silent = await probeBle({
			timeout: 3000, s: { clear() {} },
			async cpsRead() { return area9Reply(); },
			async version() { throw new Error("DebugLink VERSION unavailable"); },
			async chip() { throw new Error("INFO_CHIP unavailable"); },
		});
		assert.equal(silent.debugLink, false);
		assert.deepEqual(silent.version, { git: "abc12345" });

		// The DebugLink VERSION fields (locked state, CPS read PIN, release) stay flat in probe.version, as on cable.
		const locked = await probeBle({
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() { return area9Reply(); },
			async version() {
				return { features: "FM,CPS_FAST,SPLASH_COLOR", programming_locked: "1", cps_read_pin: "1",
					release: "v2026.12.25", git_time: "1790000000", git: "abc12345", codec: "present" };
			},
			async chip() { throw new Error("locked radio refuses INFO_CHIP"); },
		});
		assert.equal(locked.debugLink, true);
		assert.equal(locked.codec, "present");
		assert.equal(locked.version.programming_locked, "1");
		assert.equal(locked.version.cps_read_pin, "1");
		assert.equal(locked.version.release, "v2026.12.25");
		assert.equal(locked.version.git, "abc12345");
		assert.equal(locked.features, "FM,CPS_FAST,SPLASH_COLOR");
		assert.equal(locked.chip, null);

		const debug = {
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() { return area9Reply(); },
			async version() { return { features: "FM,CPS_FAST,SPLASH_COLOR" }; },
			async chip() { return null; },
		};
		const v = await bleVersion(debug);
		assert.equal(v.features, "FM,CPS_FAST,SPLASH_COLOR");
		assert.equal(v.version.features, "FM,CPS_FAST,SPLASH_COLOR");
		assert.equal(debug.timeout, 3000);
		// The DebugLink features are cached under the radio's git for a later session without DebugLink.
		assert.equal(store.get("dm32:features:abc12345"), "FM,CPS_FAST,SPLASH_COLOR");

		store.delete("dm32:features:abc12345");
		const fallback = await bleVersion({
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() { return area9Reply(); },
			async version() { return {}; },
		});
		assert.ok(fallback.features.split(",").includes("IDDB_COMPACT"));
		assert.ok(fallback.features.split(",").includes("CPS_FAST"));
		assert.ok(fallback.features.split(",").includes("SIG_TONES"), "the built-in DM32 table carries SIG_TONES so signaling tones are not flagged as unsupported");
		// An area 9 answer without a revision string neither reads nor writes the shared empty-git cache entry.
		store.set("dm32:features:", "POISON");
		const noGit = await bleVersion({
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() { return area9Reply({ git: "" }); },
			async version() { return {}; },
		});
		assert.equal(noGit.git, "");
		assert.ok(noGit.features.split(",").includes("IDDB_COMPACT"));
		assert.notEqual(noGit.features, "POISON");
		const noGitWrite = await bleVersion({
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() { return area9Reply({ git: "" }); },
			async version() { return { features: "FM,DMR" }; },
		});
		assert.equal(noGitWrite.features, "FM,DMR");
		assert.equal(store.get("dm32:features:"), "POISON");
		store.delete("dm32:features:");

		const unknown = await probeBle({
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() { return area9Reply({ radioType: 99 }); },
			async version() { return {}; },
		});
		assert.equal(unknown, null);

		const garbled = area9Reply();
		garbled[8] = 0x01;	// not printable ASCII: not an area 9 structure (link.js parseRadioInfo)
		const invalid = await probeBle({
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() { return garbled; },
			async version() { return {}; },
		});
		assert.equal(invalid, null);
	} finally {
		if (origLocal) Object.defineProperty(globalThis, "localStorage", origLocal); else delete globalThis.localStorage;
	}
});

test("bleVersion bounds the whole area 9 read, retries included, and restores the link timeout", async () => {
	const realNow = Date.now;
	try {
		let now = 1000;
		Date.now = () => now;
		const seen = [];
		const link = {
			timeout: 20000,
			s: { clear() {} },
			async cpsRead(area, addr, len, tries) {
				seen.push({ timeout: link.timeout, tries });
				now += link.timeout;	// a silent radio waits out the whole per-attempt timeout
				throw new Error("no answer to a codeplug read");
			},
		};
		await assert.rejects(bleVersion(link), /no answer/);
		// 3 s first try, 1 s left after the 100 ms pause, then the 4 s budget is spent: no third wait.
		assert.equal(seen.length, 2);
		assert.deepEqual(seen.map((x) => x.tries), [1, 1]);
		assert.equal(seen[0].timeout, 3000);
		assert.equal(seen[1].timeout, 1000, "second try is capped at the remaining budget");
		assert.equal(link.timeout, 20000, "timeout restored after every attempt");

		// Refusals get exactly one more ask; a refusal after an earlier lost reply reports the area 9 failure.
		const refusals = [];
		const refused = {
			timeout: 3000,
			s: { clear() {} },
			async cpsRead(area, addr, len, tries) { refusals.push(tries); return null; },
		};
		await assert.rejects(bleVersion(refused), /BLE: area 9 read failed/);
		assert.deepEqual(refusals, [1, 1]);
		assert.equal(refused.timeout, 3000);

		let calls = 0;
		const flaky = {
			timeout: 3000,
			s: { clear() {} },
			async cpsRead() {
				calls++;
				if (calls === 1) throw new Error("no answer to a codeplug read");
				return null;
			},
		};
		await assert.rejects(bleVersion(flaky), /BLE: area 9 read failed/);
		assert.equal(calls, 2);
		assert.equal(flaky.timeout, 3000);

		// The retry pause counts against the budget: a lost reply near the end leaves no room for another ask.
		const realSetTimeout = globalThis.setTimeout;
		globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(() => { now += ms || 0; fn(...args); }, 0);
		try {
			let lateCalls = 0;
			const late = {
				timeout: 20000,
				s: { clear() {} },
				async cpsRead() {
					lateCalls++;
					now += 3980;	// nearly the whole 4 s budget is gone
					throw new Error("no answer to a codeplug read");
				},
			};
			await assert.rejects(bleVersion(late), /no answer/);
			assert.equal(lateCalls, 1, "no second ask once the retry pause would overrun the budget");
			assert.equal(late.timeout, 20000);
		} finally {
			globalThis.setTimeout = realSetTimeout;
		}
	} finally {
		Date.now = realNow;
	}
});

test("probeBle asks INFO_CHIP once per connection, even when a radio answers VERSION but not INFO_CHIP", async () => {
	let chips = 0;
	const silentChip = {
		timeout: 20000,
		s: { clear() {} },
		async cpsRead() { return area9Reply({ git: "" }); },
		async version() { return { features: "FM,CPS_FAST" }; },
		async chip() { chips++; throw new Error("no answer to command 0x1f"); },
	};
	const first = await probeBle(silentChip);
	const second = await probeBle(silentChip);
	assert.equal(chips, 1, "a silent INFO_CHIP is remembered instead of waiting 2 s on every identify");
	assert.equal(first.debugLink, true, "VERSION answered, so the debug link is there");
	assert.equal(first.chip, null);
	assert.equal(second.chip, null);
	assert.equal(second.features, "FM,CPS_FAST");
	assert.equal(silentChip.timeout, 20000);

	let uidCalls = 0;
	const withChip = {
		timeout: 20000,
		s: { clear() {} },
		async cpsRead() { return area9Reply({ git: "" }); },
		async version() { return {}; },
		async chip() { uidCalls++; return { uid: "abc" }; },
	};
	assert.equal((await probeBle(withChip)).chip?.uid, "abc");
	const again = await probeBle(withChip);
	assert.equal(uidCalls, 1);
	assert.equal(again.chip?.uid, "abc");
	assert.equal(again.debugLink, true);
	assert.equal(withChip.timeout, 20000);
});

test("a BLE radio without DebugLink identifies over CPS without probing FastLink or STORAGE", async (t) => {
	const model = empty();
	model.channels.push(newChannel({ number: 1, name: "Simplex", rxHz: 146520000, txHz: 146520000 }));
	const radio = new FakeCpsRadio({
		board: "DM-32UV", base: 0x700000, end: 0xF00000, image: encode(model).bytes, radioInfo: true,
	});
	const answer = radio.answer.bind(radio), commands = [];
	let area9Reads = 0;
	radio.answer = (req) => {
		if (req[0] === 0x52 && req[1] === 9) area9Reads++;
		if (req[0] !== 0xA5) return answer(req);
		commands.push(parseFrames(req)[0]?.cmd);
		return new Uint8Array(0);	// no debug link: VERSION and INFO_CHIP stay unanswered
	};
	let input = new Uint8Array(0);
	let device;
	const onWrite = async (bytes) => {
		const merged = new Uint8Array(input.length + bytes.length);
		merged.set(input);
		merged.set(bytes, input.length);
		input = merged;
		for (;;) {
			let length = Infinity;
			if (input[0] === 0xA5 && input.length >= 6) length = 8 + input[4] + (input[5] << 8);
			else if (input[0] === 0x52) length = 8;
			else if (input[0] === 0x43) length = 2;
			else if (input[0] === 0x58 && input.length >= 2) {
				if (input[1] === 1) length = 5;
				else if (input[1] === 3) length = 2;
				else if (input[1] === 2 && input.length >= 8) length = 8 + (input[6] << 8) + input[7];
			}
			if (input.length < length) break;
			const reply = radio.answer(input.subarray(0, length));
			input = input.slice(length);
			for (let offset = 0; offset < reply.length; offset += 17) device.rx.emit(reply.subarray(offset, offset + 17));
		}
	};
	device = fakeBleDevice({
		name: "DX32-PM1AT（BLE）",
		onStart: (rx) => { setTimeout(() => rx.emit([0x2D]), 5); },
		onWrite,
	});
	const stream = await BleStream.open(device, { settleMs: 30, writeGap: 0 });
	const transport = new CpsSerial(stream, { bluetooth: true });
	t.after(() => transport.close());
	transport.link.timeout = 60;	// keep the optional DebugLink probes short in this test
	const started = Date.now();
	const { radio: found } = await transport.identify(radios);
	assert.ok(Date.now() - started < 1000, "identify did not wait out the Bluetooth link timeout");
	assert.equal(found.id, "dm32");
	assert.equal(transport.probe.board, "DM-32UV");
	assert.equal(transport.probe.debugLink, false);
	assert.equal(transport.fast, null, "FastLink is a debug link protocol and was not probed");
	assert.equal(transport.flash, 0x1000000, "the area 9 flash size is still used");
	assert.equal(area9Reads, 1, "identify reused the probe's area 9 answer instead of reading area 9 again");
	assert.deepEqual(commands, [CMD.VERSION, CMD.INFO_CHIP]);
	assert.ok(!commands.includes(CMD.STORAGE), "STORAGE INFO was not probed without a debug link");
	assert.ok(!commands.includes(0x1C), "FastLink INFO was not probed without a debug link");
	// The editor asks for the storage region before every write: a no-DebugLink radio must not spend the probe's
	// 4 s cap on it again.
	const startedStorage = Date.now();
	assert.equal(await transport.storage(), null);
	assert.ok(Date.now() - startedStorage < 500);
	assert.ok(!commands.includes(CMD.STORAGE));
	// who() identifies again (one fresh area 9 read) but neither VERSION nor INFO_CHIP is asked again: the debug link
	// stayed silent on this connection already, so both would only time out at their 2 s cap again. Without INFO_CHIP
	// the connection's stable marker is the identity, so onLine() keeps the read image (and dbKnown) for this radio.
	const startedWho = Date.now();
	assert.equal(transport.probe.chip, null);
	assert.equal(await transport.who(radios), "ble");
	assert.ok(Date.now() - startedWho < 500);
	assert.deepEqual(commands, [CMD.VERSION, CMD.INFO_CHIP]);
	assert.equal(area9Reads, 2);
	assert.equal(transport.probe.debugLink, false);
	assert.equal(await transport.who(radios), "ble");
});

test("DM-32UV BLE codeplug read, changed-sector write, verify and reload use CPS chunks 384 and X 2 frames <=232", async (t) => {
	const model = empty();
	model.channels.push(newChannel({ number: 1, name: "Simplex", rxHz: 146520000, txHz: 146520000 }));
	const radio = new FakeCpsRadio({
		board: "DM-32UV", base: 0x700000, end: 0xF00000, image: encode(model).bytes, radioInfo: true,
		features: "FM,DMR,SPLASH_COLOR,SIG_TONES",
	});
	let input = new Uint8Array(0);
	let device;
	const onWrite = async (bytes) => {
		const merged = new Uint8Array(input.length + bytes.length);
		merged.set(input);
		merged.set(bytes, input.length);
		input = merged;
		for (;;) {
			let length = Infinity;
			if (input[0] === 0xA5 && input.length >= 6) length = 8 + input[4] + (input[5] << 8);
			else if (input[0] === 0x52) length = 8;
			else if (input[0] === 0x43) length = 2;
			else if (input[0] === 0x58 && input.length >= 2) {
				if (input[1] === 1) length = 5;
				else if (input[1] === 3) length = 2;
				else if (input[1] === 2 && input.length >= 8) length = 8 + (input[6] << 8) + input[7];
			}
			if (input.length < length) break;
			const reply = radio.answer(input.subarray(0, length));
			input = input.slice(length);
			for (let offset = 0; offset < reply.length; offset += 17) device.rx.emit(reply.subarray(offset, offset + 17));
		}
	};
	device = fakeBleDevice({
		name: "DX32-PM1AT（BLE）",
		onStart: (rx) => { setTimeout(() => rx.emit([0x2D]), 5); },
		onWrite,
	});
	const stream = await BleStream.open(device, { settleMs: 30, writeGap: 0 });
	const transport = new CpsSerial(stream, { bluetooth: true });
	t.after(() => transport.close());
	const { radio: found } = await transport.identify(radios);
	assert.equal(found.id, "dm32");
	assert.equal(transport.id, "cps-bluetooth");
	assert.equal(transport.chunk, 384);
	assert.equal(transport.fast, null);
	assert.equal(transport.probe.board, "DM-32UV");
	const before = await transport.read({ iddb: false });
	assert.equal(decode(before).channels[0].name, "Simplex");

	const modified = decode(before);
	modified.channels[0].name = "BLE DX32";
	modified.channels.push(newChannel({ number: 2, name: "Second", rxHz: 438500000, txHz: 438500000 }));
	const want = encode(modified);
	const written = await transport.write(want, before);
	await transport.verify(want, written.plan);
	await transport.finish();
	const after = await transport.read({ iddb: false });
	assert.deepEqual(decode(after).channels.map((c) => [c.number, c.name]), [[1, "BLE DX32"], [2, "Second"]]);
	assert.ok(radio.commits > 0);
	assert.equal(radio.reloads, 1);
	assert.ok(device.writes.length > 0);
	assert.ok(device.writes.every((w) => w.length <= 240), "each GATT write is at most 240 bytes");
	assert.ok(radio.writes.length > 0);
	assert.ok(radio.writes.every(([, len]) => len <= 232), "each X 2 frame carries at most 232 data bytes");
});

test("BLE without the fast protocol reads an RFKV continuation page but refuses to write one over CPS", async () => {
	const model = empty();
	model.channels.push(newChannel({ number: 1, name: "Simplex", rxHz: 146520000, txHz: 146520000 }));
	const image = encode(model).bytes;
	image.set(encodeArea([{ key: 0x0001, value: Uint8Array.of(1, 2, 3, 4) }]), KV_ADDR);
	new DataView(image.buffer).setUint32(KV_ADDR + 12, 0xF000, true);
	image.set(encodeArea([{ key: 0x0400, value: Uint8Array.of(9, 9, 9, 9) }]), 0xF000);
	assert.equal(kvTail(image), 0xF000);
	const radio = new FakeCpsRadio({
		board: "DM-32UV", base: 0x700000, end: 0xF00000, image, radioInfo: true,
		features: "FM,DMR,SPLASH_COLOR,SIG_TONES",
	});
	let input = new Uint8Array(0);
	let device;
	const onWrite = async (bytes) => {
		const merged = new Uint8Array(input.length + bytes.length);
		merged.set(input);
		merged.set(bytes, input.length);
		input = merged;
		for (;;) {
			let length = Infinity;
			if (input[0] === 0xA5 && input.length >= 6) length = 8 + input[4] + (input[5] << 8);
			else if (input[0] === 0x52) length = 8;
			else if (input[0] === 0x43) length = 2;
			else if (input[0] === 0x58 && input.length >= 2) {
				if (input[1] === 1) length = 5;
				else if (input[1] === 3) length = 2;
				else if (input[1] === 2 && input.length >= 8) length = 8 + (input[6] << 8) + input[7];
			}
			if (input.length < length) break;
			const reply = radio.answer(input.subarray(0, length));
			input = input.slice(length);
			for (let offset = 0; offset < reply.length; offset += 17) device.rx.emit(reply.subarray(offset, offset + 17));
		}
	};
	device = fakeBleDevice({
		name: "DX32-PM1AT（BLE）",
		onStart: (rx) => { setTimeout(() => rx.emit([0x2D]), 5); },
		onWrite,
	});
	const stream = await BleStream.open(device, { settleMs: 30, writeGap: 0 });
	const transport = new CpsSerial(stream, { bluetooth: true });
	try {
		await transport.identify(radios);
		assert.equal(transport.fast, null);
		const before = await transport.read({ iddb: false });
		assert.equal(kvTail(before.bytes), 0xF000);
		assert.deepEqual(Array.from(before.bytes.subarray(0xF014, 0xF018)), [9, 9, 9, 9]);
		const want = before.clone();
		want.bytes[0xF014] = 0x77;
		// cpsPlan/cpsWrite cover EDITOR_REGIONS only; the D/F tag slots are outside them, so falling back to CPS
		// would silently skip the changed continuation page. The fast protocol requirement stays in force.
		await assert.rejects(() => transport.plan(want, before), /RFKV continuation needs compatible/);
		await assert.rejects(() => transport.write(want, before), /RFKV continuation needs compatible/);
		assert.equal(radio.writes.length, 0);
	} finally {
		await transport.close();
	}
});

test("storage() remembers a BLE radio that leaves STORAGE INFO unanswered instead of capping 4 s on every check", async () => {
	const { LinkError } = await load("../flasher/link.js");
	const transport = Object.create(CpsSerial.prototype);
	transport.stream = { isBleAdapter: true };
	transport.probe = { debugLink: true };
	const seen = [];
	transport.link = {
		timeout: 20000,
		async storageInfo() { seen.push(this.timeout); throw new LinkError("no answer to command 0x2e"); },
	};
	assert.equal(await transport.storage(), null);
	assert.equal(await transport.storage(), null);
	assert.deepEqual(seen, [4000], "identify/onLine/ensureStorage do not each wait out the 4 s cap");
	assert.equal(transport.link.timeout, 20000, "timeout restored");

	// A lost link is not a silent command: the next connection checks the storage region again.
	const lost = { timeout: 20000, calls: 0, async storageInfo() { this.calls++; throw new DOMException("The Bluetooth radio disconnected.", "NetworkError"); } };
	transport.link = lost;
	assert.equal(await transport.storage(), null);
	assert.equal(await transport.storage(), null);
	assert.equal(lost.calls, 2);
	assert.equal(lost.timeout, 20000);

	// Non-BLE transports keep asking every time, with their own timeout.
	const cable = Object.create(CpsSerial.prototype);
	cable.stream = { isBleAdapter: false };
	cable.probe = { debugLink: true };
	cable.link = { timeout: 2000, calls: 0, async storageInfo() { this.calls++; throw new LinkError("no answer to command 0x2e"); } };
	assert.equal(await cable.storage(), null);
	assert.equal(await cable.storage(), null);
	assert.equal(cable.link.calls, 2);
	assert.equal(cable.link.timeout, 2000);
});

test("finish() caps the BLE C 5 reload wait at 4 s and restores the link timeout", async () => {
	const seen = [];
	const transport = Object.create(CpsSerial.prototype);
	transport.stream = { isBleAdapter: true };
	transport.link = { timeout: 20000, async cpsClose() { seen.push(this.timeout); } };
	await transport.finish();
	assert.deepEqual(seen, [4000]);
	assert.equal(transport.link.timeout, 20000);
	transport.link = { timeout: 1500, async cpsClose() { seen.push(this.timeout); } };
	await transport.finish();
	assert.deepEqual(seen, [4000, 1500], "a shorter link timeout is left alone");
	assert.equal(transport.link.timeout, 1500);
	transport.stream = {};
	transport.link = { timeout: 20000, async cpsClose() { seen.push(this.timeout); } };
	await transport.finish();
	assert.deepEqual(seen, [4000, 1500, 20000], "other transports keep the full link timeout");
	assert.equal(transport.link.timeout, 20000);
});

// Repo-only metadata checks; the packaged sync stage validates the editor modules without the site shell.
const statePath = new URL("../data/cps-release.json", import.meta.url);
if (existsSync(statePath)) {
	test("BLE overlay is recorded and both editor pages and the service worker carry it", async () => {
		const state = JSON.parse(readFileSync(statePath, "utf8"));
		assert.ok(state.overlays.includes("ble-adapter"));
		const digest = state.editor_digest.split(":")[1];
		const keys = ["editor.connection.ble", "editor.ble.help", "editor.ble.lost", "editor.ble.denied", "editor.ble.disconnect", "editor.ble.firmware", "editor.radio_err.no_answer_ble",
			// Upstream's DM32 display, quick message and lockout settings share these pages and the overlaid snapshot.
			"editor.dm32.options", "editor.dm32.splash", "editor.dm32.clock", "editor.dm32.busy", "editor.dm32.busyHelp",
			"editor.dm32.lock", "editor.dm32.lockHelp", "editor.dm32.messages", "editor.dm32.messageHelp"];
		for (const path of ["codeplug/index.html", "en/codeplug/index.html"]) {
			const text = readFileSync(new URL("../" + path, import.meta.url), "utf8");
			assert.match(text, new RegExp(`static/cps/${digest}/js/editor/app\\.js\\?v=${digest.slice(0, 10)}`));
			const catalog = JSON.parse(text.match(/<script type="application\/json" id="i18n">(.*?)<\/script>/s)[1]);
			for (const key of keys) assert.equal(typeof catalog[key], "string", `${path} ${key}`);
		}
		const app = readFileSync(new URL(`../static/cps/${digest}/js/editor/app.js`, import.meta.url), "utf8");
		const transport = readFileSync(new URL(`../static/cps/${digest}/js/codeplug/transport.js`, import.meta.url), "utf8");
		assert.match(app, /import \{ BleStream, bleSupported \} from "\.\.\/codeplug\/ble\.js";/);
		assert.match(app, /value: "ble"/);
		// A BLE session is not labelled as the DM36's classic Bluetooth link, and a browser with only Web Bluetooth is not told it needs a cable.
		assert.match(app, /S\.conn\.transport\?\.stream\?\.isBleAdapter \? " · BLE" : S\.conn\.bluetooth \? " · Bluetooth" : ""/);
		assert.match(app, /S\.conn\.transport\?\.stream\?\.isBleAdapter \? "editor\.ble\.disconnect" : "editor\.bluetooth\.disconnect"/);
		assert.match(app, /!bleSupported\(\) && !S\.sim/);
		assert.match(app, /stream = await BleStream\.request\(\);/);
		assert.match(app, /S\.connection === "ble" \? "editor\.ble\.firmware"/);
		assert.match(app, /\["NotAllowedError", "SecurityError"\]\.includes\(e\?\.name\)/);
		assert.match(app, /transport: c\.transport\.stream\?\.isBleAdapter \? "ble"/);
		assert.match(transport, /probeBle\(this\.link\)/);
		assert.match(transport, /stream\.isBleAdapter \? \(stream\.bleChunk \|\| 384\)/);
		assert.match(transport, /p\.debugLink === false/);
		assert.match(transport, /Math\.min\(prevTimeout, 4000\)/);
		assert.match(transport, /this\.flash = this\.stream\?\.isBleAdapter \? \(p\.flash \?\? null\) : await this\.link\.flashSize\(\);/);
		assert.match(transport, /const cap = this\.stream\?\.isBleAdapter && Number\.isFinite\(prev\) && prev > 4000;/);
		assert.match(transport, /if \(this\.stream\?\.isBleAdapter && \(this\.probe\?\.debugLink === false \|\| this\.link\.bleStorage === null\)\) return null;/);
		assert.match(transport, /import \{ Link, LinkError, probe, whyNoAnswer \} from "\.\.\/flasher\/link\.js";/);
		assert.match(transport, /if \(this\.stream\?\.isBleAdapter\) return this\.probe\.chip\?\.uid \?\? "ble";/);
		// The overlaid snapshot keeps upstream's radio-options overlay (DM32 display and quick message keys).
		const kv = readFileSync(new URL(`../static/cps/${digest}/js/codeplug/kv.js`, import.meta.url), "utf8");
		assert.match(kv, /name: "splashSeconds"/);
		assert.match(kv, /name: "quickMsg" \+ i/);
		assert.match(app, /editor\.dm32\.options/);

		const worker = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
		const entries = JSON.parse(worker.match(/const PRECACHE = (\[.*?\]);/s)[1]);
		assert.ok(entries.includes(`static/cps/${digest}/js/codeplug/ble.js`));
		const ble = readFileSync(new URL("../static/js/codeplug/ble.js", import.meta.url));
		assert.match(ble.toString(), /const AREA9_TIMEOUT = 3000;/);
		assert.match(ble.toString(), /const AREA9_BUDGET = 4000;/);
		const hash = (await import("node:crypto")).createHash("sha256").update(ble).digest("hex").slice(0, 10);
		assert.ok(entries.includes(`static/js/codeplug/ble.js?v=${hash}`));
	});
}
