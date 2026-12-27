// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
// DM36 ET25 host data service. The radio removes its module's AT envelopes; GATT carries the ordinary CPS bytes.
// Hardware evidence: joshuafuller/RadioFoundry e90556704, docs/spec/hardware-dm36.md, section 6.6.
export const DM36_BLE = Object.freeze({ service: 0xFFE1, notify: 0xFFE2, write: 0xFFE3 });
export const BLE_CHUNK = 20;
const MAX_BUFFER = 65536;
const MAX_WRITE_QUEUE = 16384;

export const bluetoothSupported = () => typeof navigator !== "undefined" &&
	typeof navigator.bluetooth?.requestDevice === "function" && globalThis.isSecureContext !== false;

const disconnected = () => new DOMException("The Bluetooth radio disconnected. Connect again to start a new session.", "NetworkError");

export class BluetoothStream {
	constructor(device, { operationTimeout = 10000, writeGap = 5 } = {}) {
		this.device = device;
		this.transport = "bluetooth";
		this.buf = new Uint8Array();
		this.first = new Uint8Array();
		this.received = 0;
		this.lineErrors = 0;
		this.closed = false;
		this.lost = false;
		this.fault = null;
		this.operationTimeout = operationTimeout;
		this.writeGap = writeGap;
		this.queued = 0;
		this.writing = Promise.resolve();
		this.waiters = new Set();
		this.onDisconnect = () => this.fail(disconnected());
		this.onData = (event) => {
			if (this.closed || this.lost) return;
			const value = event.target.value;
			const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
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
		device.addEventListener("gattserverdisconnected", this.onDisconnect);
	}

	static async request() {
		if (!bluetoothSupported()) throw new DOMException("This browser does not provide Web Bluetooth.", "NotSupportedError");
		// Some ET25 revisions advertise a vendor service instead of FFE1, so permit the observed device-name prefix too.
		const device = await navigator.bluetooth.requestDevice({
			filters: [{ namePrefix: "ET25SE_BLE" }, { services: [DM36_BLE.service] }],
			optionalServices: [DM36_BLE.service],
		});
		return BluetoothStream.open(device);
	}

	static async open(device, options) {
		const stream = new BluetoothStream(device, options);
		try {
			const connecting = device.gatt.connect().then((server) => {
				if (stream.closed || stream.lost) { device.gatt.disconnect(); throw disconnected(); }
				return server;
			});
			const server = await stream.operation(connecting);
			const service = await stream.operation(server.getPrimaryService(DM36_BLE.service));
			stream.rx = await stream.operation(service.getCharacteristic(DM36_BLE.notify));
			stream.tx = await stream.operation(service.getCharacteristic(DM36_BLE.write));
			if (!stream.rx.properties.notify || !(stream.tx.properties.write || stream.tx.properties.writeWithoutResponse)) {
				throw new DOMException("The selected device has no compatible DM36 data service.", "NotSupportedError");
			}
			stream.rx.addEventListener("characteristicvaluechanged", stream.onData);
			await stream.operation(stream.rx.startNotifications());
			return stream;
		} catch (error) {
			await stream.close();
			// Only requestDevice() uses NotFoundError for a cancelled chooser. A selected device without the
			// measured service must show a useful error instead of looking like a cancelled connection.
			if (error?.name === "NotFoundError") {
				throw new DOMException("The selected device does not expose the DM36 Bluetooth data service.", "NotSupportedError");
			}
			throw error;
		}
	}

	check() {
		if (this.closed || this.lost || !this.device.gatt.connected) throw this.fault || disconnected();
	}

	// A disconnect or a hung GATT operation ends this session. No automatic reconnect or uncertain write retry.
	async operation(promise) {
		// The native operation may finish after cancellation. Always consume its result or rejection.
		Promise.resolve(promise).catch(() => {});
		let timer, cancel;
		const stopped = new Promise((_, reject) => {
			cancel = reject;
			this.waiters.add(cancel);
			timer = setTimeout(() => this.fail(new DOMException("Bluetooth operation timed out. Connect again.", "NetworkError")), this.operationTimeout);
		});
		try {
			if (this.closed || this.lost) throw this.fault || disconnected();
			return await Promise.race([promise, stopped]);
		} finally {
			clearTimeout(timer);
			this.waiters.delete(cancel);
		}
	}

	fail(error) {
		if (this.closed || this.lost) return;
		this.lost = true;
		this.fault = error;
		this.clear();
		for (const reject of this.waiters) reject(error);
		this.detach();
		this.device.gatt.disconnect();
	}

	detach() {
		this.device.removeEventListener("gattserverdisconnected", this.onDisconnect);
		this.rx?.removeEventListener("characteristicvaluechanged", this.onData);
	}

	clear() { this.buf = new Uint8Array(); }
	take(count) {
		const data = this.buf.slice(0, count);
		this.buf = this.buf.slice(count);
		return data;
	}

	write(value) {
		try { this.check(); } catch (error) { return Promise.reject(error); }
		const bytes = Uint8Array.from(value);
		if (this.queued + bytes.length > MAX_WRITE_QUEUE) {
			const error = new DOMException("Bluetooth write queue overflow. Connect again.", "NetworkError");
			this.fail(error);
			return Promise.reject(error);
		}
		this.queued += bytes.length;
		const sending = this.writing.then(async () => {
			for (let offset = 0; offset < bytes.length; offset += BLE_CHUNK) {
				this.check();
				const chunk = bytes.subarray(offset, offset + BLE_CHUNK);
				const send = this.tx.properties.write && this.tx.writeValueWithResponse ?
					this.tx.writeValueWithResponse(chunk) : this.tx.writeValueWithoutResponse(chunk);
				await this.operation(send);
				// Bound delivery below the UART capacity even when the browser accepts writes immediately.
				if (this.writeGap) await this.operation(new Promise((resolve) => setTimeout(resolve, this.writeGap)));
			}
			this.check();
		}).catch((error) => {
			this.fail(error);
			throw error;
		}).finally(() => { this.queued -= bytes.length; });
		// Retain ordering without an unhandled rejection; queued operations still check the failed session.
		this.writing = sending.catch(() => {});
		return sending;
	}

	async close() {
		if (this.closed) return;
		this.closed = true;
		this.clear();
		for (const reject of this.waiters) reject(disconnected());
		this.detach();
		// Disconnect also unsubscribes notifications and cannot strand a close on a failed GATT promise.
		this.device.gatt.disconnect();
	}
}
