// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Web Bluetooth transport for BLE UART transparent adapters (DX32-PM1AT and clones). The module carries the radio's
// host UART bytes over GATT: write to FFE1, notifications from FFE2 under service FFE0. It speaks the same stream
// interface as SerialStream (link.js): Link, Stub and the C7000 flow take either without knowing the difference.

const DX32 = Object.freeze({
	name: "DX32-PM1AT",
	prefixes: ["DX32", "BH7JAG-DM32"],
	service: "0000ffe0-0000-1000-8000-00805f9b34fb",
	write: "0000ffe1-0000-1000-8000-00805f9b34fb",
	notify: "0000ffe2-0000-1000-8000-00805f9b34fb",
	// The module prints its connection banner to the radio's UART as GATT connects (AT+NOTI); the radio sees a
	// truncated request and answers 0x2D once. Wait it out, then drop whatever arrived before speaking.
	settleMs: 180,
	chunk: 240,	// one ATT write at MTU 247 (240 payload)
	x2Max: 232,	// X 2 data per ATT write (8 + 232 = 240)
});

export const BLE_ADAPTERS = Object.freeze([DX32]);

const MAX_BUFFER = 262144;
const MAX_WRITE_QUEUE = 262144;
const OPERATION_TIMEOUT = 10000;
const WRITE_GAP_MS = 2;
// Some adapters need a moment after GATT connect before they answer service discovery (the DX32/BH7JAG modules
// can otherwise leave getPrimaryService pending until the operation timeout).
const CONNECT_SETTLE_MS = 300;
// How long the line must stay quiet after the connection banner before the stream is handed over
const BANNER_QUIET_MS = 120;
// CPS reply chunks the radio and the adapter carry well over BLE (the editor uses the same 384)
const CPS_CHUNK = 384;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const bluetoothSupported = () => typeof navigator !== "undefined" &&
	typeof navigator.bluetooth?.requestDevice === "function" && globalThis.isSecureContext !== false;

const disconnected = () => new DOMException("The Bluetooth connection ended. Connect again to start a new session.", "NetworkError");
const hex = (bytes) => Array.from(bytes || [], (b) => b.toString(16).padStart(2, "0")).join(" ");
// visible in the browser console (diag.note is console.debug, hidden unless verbose logging is on)
const log = (what, data) => console.info(`[BLE] ${what}`, ...(data === undefined ? [] : [data]));

export class BleStream {
	constructor(device, adapter = DX32, { operationTimeout = OPERATION_TIMEOUT, writeGap = WRITE_GAP_MS,
		chunk = adapter.chunk, settleMs = adapter.settleMs, connectSettleMs = CONNECT_SETTLE_MS } = {}) {
		this.device = device;
		this.adapter = adapter;
		this.transport = "bluetooth";
		this.isBleAdapter = true;
		// Caps the codeplug protocol applies to a BLE transparent link: CPS replies in small chunks, and one
		// whole X 2 frame per ATT write (8 header bytes + 232 data = 240, the radio stalls X 2 on a mid-frame gap)
		this.bleChunk = CPS_CHUNK;
		this.bleX2Max = adapter.x2Max;
		// Conservative line rate for the timeout arithmetic in stub.js/sendNoReply; BLE delivers about 7-13 KiB/s.
		this.baud = 57600;
		this.buf = new Uint8Array(0);
		this.first = new Uint8Array(0);
		this.received = 0;
		this.lineErrors = 0;
		this.closed = false;
		this.lost = false;
		this.fault = null;
		this.operationTimeout = operationTimeout;
		this.writeGap = writeGap;
		this.chunk = chunk;
		this.settleMs = settleMs;
		this.connectSettleMs = connectSettleMs;
		this.queued = 0;
		this.notifyMax = 0;
		this.notifyCount = 0;
		this.writeMethod = null;
		this.writing = Promise.resolve();
		this.waiters = new Set();
		this.onDisconnect = () => this.fail(disconnected());
		this.onData = (event) => {
			if (this.closed || this.lost) return;
			const value = event.target.value;
			const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
			if (bytes.length > this.notifyMax) this.notifyMax = bytes.length;
			this.notifyCount++;
			if (!this.received) log("first notification", { name: this.device?.name, len: bytes.length, hex: hex(bytes.subarray(0, 16)) });
			if (this.buf.length + bytes.length > MAX_BUFFER) {
				this.fail(new DOMException("Bluetooth receive buffer overflow. Connect again.", "NetworkError"));
				return;
			}
			const next = new Uint8Array(this.buf.length + bytes.length);
			next.set(this.buf);
			next.set(bytes, this.buf.length);
			this.buf = next;
			this.received += bytes.length;
			if (this.first.length < 16) {
				const first = new Uint8Array(Math.min(16, this.first.length + bytes.length));
				first.set(this.first);
				first.set(bytes.subarray(0, first.length - this.first.length), this.first.length);
				this.first = first;
			}
		};
		device.addEventListener?.("gattserverdisconnected", this.onDisconnect);
	}

	// One chooser on the click that asked for it: the same name-prefix filters the offline editor uses (DX32-PM1AT, or
	// renamed "BH7JAG-DM32..."); FFE0 is requested as an optional service so it can be opened after the pick.
	static async request(options = {}) {
		if (!bluetoothSupported()) throw new DOMException("This browser does not provide Web Bluetooth.", "NotSupportedError");
		const optionalServices = [...new Set(BLE_ADAPTERS.map((a) => a.service))];
		const chosen = { filters: BLE_ADAPTERS.flatMap((a) => a.prefixes.map((namePrefix) => ({ namePrefix }))), optionalServices };
		log("chooser options", chosen);
		const device = await navigator.bluetooth.requestDevice(chosen);
		log("device chosen", { name: device?.name, id: device?.id });
		return BleStream.open(device, options);
	}

	// Fallback chooser: every BLE device nearby, for a module whose advertised name matches no prefix (the FFE0
	// service check in open() still rejects anything that is not a transparent adapter)
	static async requestAny(options = {}) {
		if (!bluetoothSupported()) throw new DOMException("This browser does not provide Web Bluetooth.", "NotSupportedError");
		const optionalServices = [...new Set(BLE_ADAPTERS.map((a) => a.service))];
		const chosen = { acceptAllDevices: true, optionalServices };
		log("chooser options (all devices)", chosen);
		const device = await navigator.bluetooth.requestDevice(chosen);
		log("device chosen", { name: device?.name, id: device?.id });
		return BleStream.open(device, options);
	}

	// Connection setup is retried on transient GATT failures (a module just reset, another client letting go)
	static async open(device, options = {}) {
		let lastError = null;
		for (let attempt = 1; attempt <= 3; attempt++) {
			let stream = null;
			try {
				log("opening", { attempt, name: device?.name });
				stream = new BleStream(device, DX32, options);
				log("connecting gatt");
				const server = await stream.operation(device.gatt.connect());
				log("gatt connected");
				if (stream.connectSettleMs) await stream.operation(sleep(stream.connectSettleMs));
				if (stream.closed || stream.lost) throw stream.fault || disconnected();
				log("discovering service", { service: stream.adapter.service, waitMs: stream.connectSettleMs });
				let service;
				try {
					service = await stream.operation(server.getPrimaryService(stream.adapter.service));
				} catch (e) {
					if (e?.name === "NetworkError") throw e;
					throw new DOMException(`The selected Bluetooth device (${device?.name || "unnamed"}) has no transparent data service (FFE0).`, "NotSupportedError");
				}
				log("service found", { service: service?.uuid });
				stream.tx = await stream.operation(service.getCharacteristic(stream.adapter.write));
				stream.rx = await stream.operation(service.getCharacteristic(stream.adapter.notify));
				const props = (c) => ["read", "write", "writeWithoutResponse", "notify", "indicate"]
					.filter((k) => c.properties?.[k]);
				log("characteristics", { tx: props(stream.tx), rx: props(stream.rx),
					maxWrite: stream.tx.properties?.writeWithoutResponse ? "withoutResponse" : "withResponse" });
				const rxOk = stream.rx.properties?.notify || stream.rx.properties?.indicate;
				const txOk = stream.tx.properties?.write || stream.tx.properties?.writeWithoutResponse;
				if (!rxOk || !txOk) {
					throw new DOMException("The selected device has no compatible transparent data service.", "NotSupportedError");
				}
				stream.rx.addEventListener("characteristicvaluechanged", stream.onData);
				await stream.operation(stream.rx.startNotifications());
				log("notifications on", { settleMs: stream.settleMs });
				if (stream.settleMs) {
					// The module prints its connection banner to the radio's UART; the radio answers 0x2D once, and that
					// answer can arrive a little later than the banner. Wait out settleMs, then keep dropping data until
					// the line has been quiet for QUIET_MS (capped), so neither the banner nor the 0x2D reaches the probe.
					const t0 = Date.now();
					let lastData = t0 - BANNER_QUIET_MS;
					for (;;) {
						await stream.operation(sleep(40));
						if (stream.closed || stream.lost) throw stream.fault || disconnected();
						if (stream.buf.length) { stream.clear(); lastData = Date.now(); }
						const now = Date.now();
						if (now - t0 >= stream.settleMs && now - lastData >= BANNER_QUIET_MS) break;
						if (now - t0 >= stream.settleMs + 800) break;
					}
					stream.clear();
					// the module's own connection banner is not radio traffic: don't let it colour silence() or stats
					stream.first = new Uint8Array(0);
					stream.received = 0;
					stream.notifyMax = 0;
					stream.notifyCount = 0;
				}
				log("ready", { name: device?.name });
				return stream;
			} catch (error) {
				lastError = error;
				log("open failed", { attempt, name: error?.name, message: error?.message });
				if (stream) try { await stream.close(); } catch { /* already gone */ }
				if (error?.name !== "NetworkError" || attempt >= 3) throw error;
				await sleep(350 * attempt);
			}
		}
		throw lastError;
	}

	check() {
		if (this.closed || this.lost || !this.device.gatt?.connected) throw this.fault || disconnected();
	}

	operation(promise, ms = this.operationTimeout) {
		const p = Promise.resolve(promise);
		p.catch(() => {});
		let timer, cancel;
		const stopped = new Promise((_, reject) => {
			cancel = reject;
			this.waiters.add(cancel);
			timer = setTimeout(() => {
				const error = new DOMException("Bluetooth operation timed out. Connect again.", "NetworkError");
				this.fail(error);
				reject(error);
			}, ms);
		});
		return Promise.race([p, stopped]).finally(() => {
			clearTimeout(timer);
			this.waiters.delete(cancel);
		});
	}

	fail(error) {
		if (this.closed || this.lost) return;
		log("link failed", { name: error?.name, message: error?.message });
		this.lost = true;
		this.fault = error;
		this.clear();
		for (const reject of this.waiters) reject(error);
		this.detach();
		try { this.device.gatt?.disconnect?.(); } catch { /* gone */ }
	}

	detach() {
		this.device.removeEventListener?.("gattserverdisconnected", this.onDisconnect);
		this.rx?.removeEventListener?.("characteristicvaluechanged", this.onData);
	}

	clear() { this.buf = new Uint8Array(0); }

	take(n) {
		const out = this.buf.slice(0, n);
		this.buf = this.buf.slice(n);
		return out;
	}

	write(value) {
		try {
			this.check();
		} catch (error) {
			return Promise.reject(error);
		}
		const bytes = Uint8Array.from(value);
		if (!bytes.length) return Promise.resolve();
		if (this.queued + bytes.length > MAX_WRITE_QUEUE) {
			const error = new DOMException("Bluetooth write queue overflow. Connect again.", "NetworkError");
			this.fail(error);
			return Promise.reject(error);
		}
		this.queued += bytes.length;
		const method = this.tx.properties?.writeWithoutResponse && this.tx.writeValueWithoutResponse
			? "withoutResponse" : "withResponse";
		const sending = this.writing.then(async () => {
			for (let offset = 0; offset < bytes.length; offset += this.chunk) {
				this.check();
				const piece = bytes.subarray(offset, offset + this.chunk);
				const send = method === "withoutResponse" ? this.tx.writeValueWithoutResponse(piece) : this.tx.writeValueWithResponse(piece);
				await this.operation(send);
				if (!this.loggedWrite) { this.loggedWrite = true; this.writeMethod = method; log("first write", { len: bytes.length, method, hex: hex(piece.subarray(0, 16)) }); }
				if (this.writeGap) await this.operation(sleep(this.writeGap));
			}
			this.check();
		}).catch((error) => {
			log("write failed", { name: error?.name, message: error?.message, queued: this.queued });
			this.fail(error);
			throw error;
		}).finally(() => { this.queued -= bytes.length; });
		this.writing = sending.catch(() => {});
		return sending;
	}

	async close() {
		if (this.closed) return;
		this.closed = true;
		this.clear();
		const error = disconnected();
		for (const reject of this.waiters) reject(error);
		this.detach();
		try { this.device.gatt?.disconnect?.(); } catch { /* gone */ }
	}
}
