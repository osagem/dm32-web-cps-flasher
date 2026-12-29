// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BleStream, BLE_ADAPTERS, bluetoothSupported } from "../static/js/flasher/ble.js";
import { Link, frame, parseFrames } from "../static/js/flasher/link.js";

// A Web Bluetooth device whose GATT server exposes the DX32 transparent service. onWrite receives each ATT write.
function fakeDevice({ onWrite = null, writeWithoutResponse = true } = {}) {
	const deviceListeners = new Map();
	const rxListeners = new Map();
	const writes = [];
	const tx = {
		properties: { write: !writeWithoutResponse, writeWithoutResponse },
		async writeValueWithoutResponse(piece) { writes.push(Uint8Array.from(piece)); await onWrite?.(Uint8Array.from(piece), tx); },
		async writeValueWithResponse(piece) { writes.push(Uint8Array.from(piece)); await onWrite?.(Uint8Array.from(piece), tx); },
	};
	const rx = {
		properties: { notify: true },
		started: false,
		async startNotifications() { this.started = true; },
		addEventListener(type, fn) {
			if (!rxListeners.has(type)) rxListeners.set(type, new Set());
			rxListeners.get(type).add(fn);
		},
		removeEventListener(type, fn) { rxListeners.get(type)?.delete(fn); },
		emit(bytes) {
			const value = new DataView(Uint8Array.from(bytes).buffer);
			for (const fn of rxListeners.get("characteristicvaluechanged") || []) fn({ target: { value } });
		},
	};
	const service = {
		async getCharacteristic(uuid) {
			if (uuid === BLE_ADAPTERS[0].write) return tx;
			if (uuid === BLE_ADAPTERS[0].notify) return rx;
			throw new DOMException("not found", "NotFoundError");
		},
	};
	const server = {
		async getPrimaryService(uuid) {
			if (uuid !== BLE_ADAPTERS[0].service) throw new DOMException("not found", "NotFoundError");
			return service;
		},
	};
	const gatt = {
		connected: false,
		async connect() { this.connected = true; return server; },
		disconnect() {
			this.connected = false;
			for (const fn of deviceListeners.get("gattserverdisconnected") || []) fn();
		},
	};
	return {
		name: "DX32-PM1AT（BLE）",
		gatt,
		addEventListener(type, fn) {
			if (!deviceListeners.has(type)) deviceListeners.set(type, new Set());
			deviceListeners.get(type).add(fn);
		},
		removeEventListener(type, fn) { deviceListeners.get(type)?.delete(fn); },
		rx, tx, writes,
	};
}

test("bluetoothSupported asks for the DX32 transparent service and adapter names", async () => {
	const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	const origSecure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");
	const device = fakeDevice();
	let asked = null;
	try {
		Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: true });
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { bluetooth: {
			async requestDevice(options) { asked = options; return device; },
		} } });
		assert.equal(bluetoothSupported(), true);
		const stream = await BleStream.request({ settleMs: 0, writeGap: 0 });
		assert.equal(stream.transport, "bluetooth");
		assert.equal(stream.received, 0);
		assert.deepEqual(asked.filters, [{ namePrefix: "DX32" }, { namePrefix: "BH7JAG-DM32" }]);
		assert.ok(asked.optionalServices.includes(BLE_ADAPTERS[0].service));
		assert.equal(device.rx.started, true);
		await stream.close();
		assert.equal(stream.closed, true);
		assert.equal(device.gatt.connected, false);
	} finally {
		if (orig) Object.defineProperty(globalThis, "navigator", orig); else delete globalThis.navigator;
		if (origSecure) Object.defineProperty(globalThis, "isSecureContext", origSecure); else delete globalThis.isSecureContext;
	}
});

test("BleStream open waits out and clears the module's connect banner, then collects notifications", async () => {
	const device = fakeDevice();
	setTimeout(() => device.rx.emit([0x2D]), 5);
	const stream = await BleStream.open(device, { settleMs: 40, writeGap: 0 });
	assert.equal(stream.received, 0);
	assert.equal(stream.buf.length, 0);
	device.rx.emit([1, 2, 3, 4]);
	assert.deepEqual(Array.from(stream.buf), [1, 2, 3, 4]);
	assert.equal(stream.received, 4);
	assert.equal(stream.notifyMax, 4);
	assert.equal(stream.notifyCount, 1);
	assert.deepEqual(Array.from(stream.take(2)), [1, 2]);
	assert.deepEqual(Array.from(stream.buf), [3, 4]);
	stream.clear();
	assert.equal(stream.buf.length, 0);
	await stream.close();
});

test("BleStream splits writes into ATTU-sized packets in order and serializes concurrent writes", async () => {
	const device = fakeDevice({ onWrite: () => new Promise((r) => setTimeout(r, 1)) });
	const stream = await BleStream.open(device, { settleMs: 0, writeGap: 0 });
	const big = Uint8Array.from({ length: 500 }, (_, i) => i & 0xFF);
	await Promise.all([stream.write([9, 8, 7]), stream.write(big)]);
	assert.deepEqual(device.writes.map((w) => w.length), [3, 240, 240, 20]);
	const all = Uint8Array.from(device.writes.flatMap((w) => [...w]));
	assert.deepEqual(Array.from(all.subarray(0, 3)), [9, 8, 7]);
	assert.deepEqual(Array.from(all.subarray(3)), Array.from(big));
	await stream.close();
});

test("BleStream falls back to write-with-response and a lost link rejects later I/O", async () => {
	const device = fakeDevice({ writeWithoutResponse: false });
	const stream = await BleStream.open(device, { settleMs: 0, writeGap: 0 });
	await stream.write([5, 6]);
	assert.deepEqual(device.writes, [Uint8Array.of(5, 6)]);
	device.gatt.disconnect();
	assert.equal(stream.lost, true);
	assert.equal(stream.fault?.name, "NetworkError");
	await assert.rejects(() => stream.write([1]), /Bluetooth connection ended/);
	await assert.rejects(() => new Link(stream).waitFor(() => true), /Bluetooth connection ended/);
	await stream.close();
	assert.equal(stream.closed, true);
});

test("Link speaks DebugLink over a BleStream whose replies arrive in small notifications", async () => {
	const device = fakeDevice({ onWrite: async (bytes, tx) => {
		// collect request frames and answer VERSION like a DM32 running RadioFoundry, in 20-byte notifications
		pending = Uint8Array.from([...pending, ...bytes]);
		for (;;) {
			const frames = parseFrames(pending);
			if (!frames.length) break;
			const f = frames[0];
			pending = pending.slice(f.end);
			if (f.cmd === 0x02) {
				const text = new TextEncoder().encode("board=DM-32UV\ngit=abc123\nfeatures=DEBUGLINK,CPS_FAST\n");
				const reply = frame(0x02 | 0x80, f.seq, new Uint8Array([0, ...text]));
				for (let o = 0; o < reply.length; o += 20) device.rx.emit(reply.subarray(o, o + 20));
			}
		}
	} });
	let pending = new Uint8Array(0);
	const stream = await BleStream.open(device, { settleMs: 0, writeGap: 0 });
	const link = new Link(stream, { timeout: 1000 });
	const v = await link.version();
	assert.equal(v.board, "DM-32UV");
	assert.equal(v.git, "abc123");
	assert.equal(v.features, "DEBUGLINK,CPS_FAST");
	await stream.close();
});

test("BleStream advertises its BLE caps to the codeplug protocol", async () => {
	const device = fakeDevice();
	const stream = await BleStream.open(device, { settleMs: 0, writeGap: 0 });
	assert.equal(stream.isBleAdapter, true);
	assert.equal(stream.bleChunk, 384);
	assert.equal(stream.bleX2Max, 232);
	await stream.close();
});

test("Link caps CPS read chunks at 384 bytes and each X 2 frame at one 240-byte ATT write on BLE", async () => {
	// radio answers CPS write steps with two bytes and R reads with the requested bytes
	const readLens = [];
	const writes = [];
	const device = fakeDevice({ onWrite: async (bytes) => {
		writes.push(Uint8Array.from(bytes));
		if (bytes[0] === 0x58) device.rx.emit([0x58, 0x00]);
		else if (bytes[0] === 0x52) {
			const len = (bytes[6] << 8) | bytes[7];
			readLens.push(len);
			device.rx.emit([0x52, bytes[6], bytes[7], ...Array.from({ length: len }, (_, i) => i & 0xFF)]);
		}
	} });
	const stream = await BleStream.open(device, { settleMs: 0, writeGap: 0 });
	const link = new Link(stream, { timeout: 2000 });
	const dump = await link.cpsDump(1, 0, 1000);
	assert.equal(dump.complete, true);
	assert.deepEqual(readLens, [384, 384, 232]);
	assert.equal(dump.data.length, 1000);
	assert.equal(dump.data[384], 0);
	assert.equal(dump.data[999], 999 & 0xFF);

	writes.length = 0;
	const sector = Uint8Array.from({ length: 4096 }, (_, i) => (i * 7 + 3) & 0xFF);
	assert.equal(await link.cpsWriteSector(0x1000, sector), true);
	assert.equal(writes[0][0], 0x58);
	assert.equal(writes[0][1], 1);
	assert.equal(writes[writes.length - 1][1], 3);
	const x2 = writes.filter((w) => w[0] === 0x58 && w[1] === 2);
	assert.equal(x2.length, Math.ceil(4096 / 232));
	assert.ok(writes.every((w) => w.length <= 240), "every ATT write carries one whole frame");
	const rebuilt = Uint8Array.from(x2.flatMap((w) => [...w.subarray(8)]));
	assert.deepEqual(rebuilt, sector);
	await stream.close();
});

test("BleStream.requestAny lists every BLE device but still requires the FFE0 service", async () => {
	const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	const origSecure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");
	const device = fakeDevice();
	device.gatt.connect = async () => ({ async getPrimaryService() { throw new DOMException("not found", "NotFoundError"); } });
	let asked = null;
	try {
		Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value: true });
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { bluetooth: {
			async requestDevice(options) { asked = options; return device; },
		} } });
		await assert.rejects(BleStream.requestAny({ settleMs: 0, writeGap: 0 }), (e) => e.name === "NotSupportedError" && /FFE0/.test(e.message));
		assert.equal(asked.acceptAllDevices, true);
		assert.equal(asked.filters, undefined);
		assert.deepEqual(asked.optionalServices, [BLE_ADAPTERS[0].service]);
	} finally {
		if (orig) Object.defineProperty(globalThis, "navigator", orig); else delete globalThis.navigator;
		if (origSecure) Object.defineProperty(globalThis, "isSecureContext", origSecure); else delete globalThis.isSecureContext;
	}
});


test("BleStream keeps draining a late 0x2D banner answer that arrives after settleMs but before hand-over", async () => {
	const device = fakeDevice();
	// The radio's answer to the module's IM_CONN banner can lag the GATT connect by more than settleMs
	setTimeout(() => device.rx.emit([0x2D]), 70);
	const stream = await BleStream.open(device, { settleMs: 30, writeGap: 0 });
	assert.equal(stream.received, 0);
	assert.equal(stream.buf.length, 0);
	assert.equal(stream.notifyMax, 0);
	device.rx.emit([0xA5, 0x5A, 0x82]);
	assert.deepEqual(Array.from(stream.take(3)), [0xA5, 0x5A, 0x82]);
	await stream.close();
});

test("BleStream records the write path it chose for diagnostics", async () => {
	const withResp = fakeDevice({ writeWithoutResponse: false });
	const a = await BleStream.open(withResp, { settleMs: 0, writeGap: 0 });
	await a.write([1, 2, 3]);
	assert.equal(a.writeMethod, "withResponse");
	await a.close();
	const noResp = fakeDevice();
	const b = await BleStream.open(noResp, { settleMs: 0, writeGap: 0 });
	await b.write([1, 2, 3]);
	assert.equal(b.writeMethod, "withoutResponse");
	await b.close();
});
test("the update connect buttons ignore a second click while a connection is pending", () => {
	const app = readFileSync(new URL("../static/js/flasher/app.js", import.meta.url), "utf8");
	assert.match(app, /let updateConnectBusy = false;\s*function updateView\(\)/);
	assert.match(app, /if \(updateConnectBusy\) return;\s*updateConnectBusy = true;/);
	assert.match(app, /if \(scanAll\) scanAll\.setAttribute\("aria-disabled", "true"\);/);
	assert.match(app, /if \(scanAll\?\.isConnected\) scanAll\.removeAttribute\("aria-disabled"\);\s*updateConnectBusy = false;/);
	assert.match(app, /let scanAll = null;/);
	assert.match(app, /const scanAllHandler = connect\(true, true\);/);
	assert.match(app, /scanAll = btButton \? h\("a", \{ href: "#", onclick: \(ev\) => \{ ev\.preventDefault\(\); scanAllHandler\(ev\); \} \},/);
});

test("BleStream waits for GATT services to settle after connecting", async () => {
	const device = fakeDevice();
	const connect = device.gatt.connect.bind(device.gatt);
	let connectedAt = 0;
	device.gatt.connect = async () => {
		const server = await connect();
		connectedAt = Date.now();
		const lookup = server.getPrimaryService.bind(server);
		server.getPrimaryService = async (uuid) => {
			if (Date.now() - connectedAt < 15) throw new DOMException("services not ready", "NetworkError");
			return lookup(uuid);
		};
		return server;
	};
	const stream = await BleStream.open(device, { settleMs: 0, writeGap: 0, connectSettleMs: 25 });
	assert.equal(device.rx.started, true);
	await stream.close();
});

test("the C7000 connect step offers the BLE transparent adapter, including for the restart task", () => {
	const ui = readFileSync(new URL("../static/js/flasher/c7000ui.js", import.meta.url), "utf8");
	assert.match(ui, /export function restartView\(\) \{\n\treturn connectPanel\(\(\) => \{\}, \{ restart: true \}\);/);
	assert.match(ui, /async function openCable\(any = false, bluetooth = undefined\)/);
	assert.match(ui, /if \(bluetooth === true\) c\.ble = true;/);
	assert.match(ui, /button\(t\("flash\.c7\.connect\.choose_bluetooth"\), \(\) => start\(false, true\)/);
	assert.match(ui, /const ble = !!S\(\)\.c7\?\.stream\?\.isBleAdapter;[\s\S]*?if \(ble\) await sleep\(300\);/);
	const html = readFileSync(new URL("../en/flash/index.html", import.meta.url), "utf8");
	const strings = JSON.parse(html.match(/id="i18n">(.*?)<\/script>/)[1]);
	assert.match(strings["flash.c7.connect.choose_bluetooth"], /Bluetooth/);
});
