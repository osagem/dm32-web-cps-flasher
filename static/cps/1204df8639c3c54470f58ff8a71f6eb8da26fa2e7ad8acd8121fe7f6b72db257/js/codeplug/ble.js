// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
// BLE UART transparent adapters for the codeplug editor: DX32-PM1AT (FFE0/FFE1/FFE2, also renamed to a
// BH7JAG-DM32... name) and BF_Writer (FF00/FF02/FF01). The stream has the same interface as SerialStream
// and adds the BLE-specific area 9 version read with DebugLink/cache feature fallback.
//
import { parseRadioInfo, flashBytes } from "../flasher/link.js";

// Both adapters are transparent bridges. Their GATT writes carry the radio's UART bytes and notifications
// return the radio's replies. The radio stalls an X 2 frame on a mid-frame gap, so the
// link sends one whole X 2 frame per <= 240-byte GATT write (bleX2Max 232 + 8 header bytes).

const MAX_BUFFER = 65536;
const MAX_WRITE_QUEUE = 16384;
const BANNER_QUIET_MS = 120;
const OPERATION_TIMEOUT = 10000;
const WRITE_GAP_MS = 2;
// Some adapters need a moment after GATT connect before they answer service discovery.
const CONNECT_SETTLE_MS = 300;
// Transparent adapters answer an area 9 CPS read in about 55 ms (DX32) to 180 ms (BF_Writer): 3 s is ample, and keeps a
// silent radio (wrong device, radio off) from waiting out the 20 s Bluetooth link timeout on every try.
const AREA9_TIMEOUT = 3000;
// The whole area 9 read is bounded, retries included: one lost reply gets another try, but a silent link stops at
// about 4 s instead of stacking three 3 s waits plus the retry pauses (10 s or more).
const AREA9_BUDGET = 4000;
const AREA9_ATTEMPTS = 3;
// DebugLink VERSION and INFO_CHIP are optional over a BLE adapter: cap them so a firmware without them still connects.
const DEBUGLINK_TIMEOUT = 2000;

// CPS fallback read chunk (the fast protocol uses 4 KiB blocks and never asks for this many raw CPS bytes)
export const BLE_CHUNK = 384;

export const BLE_ADAPTERS = Object.freeze([
	Object.freeze({
		key: "bf_writer",
		name: "BF_Writer",
		prefixes: ["BF_Writer"],
		service: "0000ff00-0000-1000-8000-00805f9b34fb",
		write: "0000ff02-0000-1000-8000-00805f9b34fb",
		notify: "0000ff01-0000-1000-8000-00805f9b34fb",
		// This advertised vendor service is not a GATT service; it is only listed as an optional service.
		optional: ["0000bf98-0000-1000-8000-00805f9b34fb"],
		x2Max: 232,
		settleMs: 0,
	}),
	Object.freeze({
		key: "dx32",
		name: "DX32-PM1AT",
		// Default name DX32-PM1AT（BLE）; a module renamed with AT+NAMB may start with BH7JAG-DM32.
		prefixes: ["DX32", "BH7JAG-DM32"],
		service: "0000ffe0-0000-1000-8000-00805f9b34fb",
		write: "0000ffe1-0000-1000-8000-00805f9b34fb",
		notify: "0000ffe2-0000-1000-8000-00805f9b34fb",
		optional: [],
		x2Max: 232,
		// As GATT connects the module prints IM_CONN:<ID> to the radio's UART. The radio answers 0x2D once; wait it
		// out after subscribing, then keep dropping data until the line has been quiet for 120 ms.
		settleMs: 180,
	}),
]);

// Known DM32 builds, used only when neither DebugLink VERSION nor a cached cable session reports features.
const FEATURES_DM32 = [
	"P25", "P25_TRUNK", "P25_DES", "P25_ADP", "NXDN", "DPMR", "NXDN_SCRAMBLER",
	"YSF", "M17", "DSTAR", "FM", "SUBTONE", "DMR", "DMR_PRIVACY", "DMR_TALKER_ALIAS",
	"DMR_GPS", "GPS", "SATELLITE_TLE", "APRS", "APRS_AFSK", "APRS_DMR", "APRS_RX", "APRS_IGATE",
	"DMR_DATA_CORE", "DMR_SMS", "DMR_ARS", "DMR_LRRP", "DMR_SIGNALING", "DMR_ROAMING",
	"DMR_TRUNK", "DMR_TRUNK_TX", "HOTSPOT", "DMR_IP_GATEWAY", "DMR_UDP_COMPRESS",
	"NET_TCP", "NET_PPP", "NET_KISS", "MDNS", "TFTP", "TFTP_IDDB", "IDDB_COMPACT",
	"VFO", "VFO_FM", "VFO_DMR", "AM_RX", "BCAST_FM", "UI_SETTINGS", "CHANNEL_LIST", "CRASH_LOG", "SCAN",
	"MONITOR_SCAN", "AUTO_DIGITAL", "CW", "BEEP", "FM_TX_TONES", "DTMF", "VOX",
	"BATTERY_SAVE", "CPS_FAST", "SPLASH_COLOR", "DEBUGLINK", "HOSTLINK", "SIG_TONES",
].join(",");

// radioType values reported by area 9. Only measured types are listed: guessing would parse/write with the wrong map.
export const BLE_RADIO_PROFILES = Object.freeze({
	6: Object.freeze({ board: "DM-32UV", features: FEATURES_DM32 }),
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hex = (bytes) => Array.from(bytes || [], (b) => b.toString(16).padStart(2, "0")).join(" ");
const log = (what, data) => console.info(`[BLE] ${what}`, ...(data === undefined ? [] : [data]));

export const bleSupported = () => typeof navigator !== "undefined" &&
	typeof navigator.bluetooth?.requestDevice === "function" && globalThis.isSecureContext !== false;

const disconnected = () => new DOMException("The Bluetooth radio disconnected. Connect again to start a new session.", "NetworkError");

const adapterFor = (name) => {
	const n = String(name || "");
	return BLE_ADAPTERS.find((adapter) => adapter.prefixes.some((prefix) => n.startsWith(prefix))) || null;
};

async function chooseDevice() {
	if (typeof navigator === "undefined" || typeof navigator.bluetooth?.requestDevice !== "function") {
		throw new DOMException("This browser does not provide Web Bluetooth.", "NotSupportedError");
	}
	const optionalServices = [];
	const filters = [];
	for (const adapter of BLE_ADAPTERS) {
		for (const uuid of [adapter.service, ...adapter.optional]) {
			if (uuid && !optionalServices.includes(uuid)) optionalServices.push(uuid);
		}
		for (const prefix of adapter.prefixes) filters.push({ namePrefix: prefix });
	}
	return navigator.bluetooth.requestDevice({ filters, optionalServices });
}

export class BleStream {
	constructor(device, adapter, { operationTimeout = OPERATION_TIMEOUT, writeGap = WRITE_GAP_MS,
		settleMs = adapter.settleMs, connectSettleMs = CONNECT_SETTLE_MS } = {}) {
		this.device = device;
		this.adapter = adapter;
		this.transport = "bluetooth";
		this.isBleAdapter = true;
		this.bleChunk = BLE_CHUNK;
		this.bleX2Max = adapter.x2Max;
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
		this.connectSettleMs = connectSettleMs;
		this.chunk = 240;
		this.settleMs = settleMs;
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

	// One chooser on the click that asked for it, filtered to the registered adapter name prefixes.
	static async request(options = {}) {
		if (!bleSupported()) throw new DOMException("This browser does not provide Web Bluetooth.", "NotSupportedError");
		const device = await chooseDevice();
		log("device chosen", { name: device?.name, id: device?.id });
		return BleStream.open(device, options);
	}

	// Connection setup is retried on transient GATT failures (a module just reset, or another client letting go).
	static async open(device, options = {}) {
		const name = String(device?.name || "");
		const adapter = adapterFor(name);
		if (!adapter) {
			try { device?.gatt?.disconnect?.(); } catch { /* not connected */ }
			throw new DOMException(`Unsupported BLE adapter: ${name || "(no name)"}. Supported prefixes: ` +
				BLE_ADAPTERS.flatMap((a) => a.prefixes).join(", ") + ".", "NotSupportedError");
		}
		let lastError = null;
		const retryDelay = options.retryDelay ?? 350;
		for (let attempt = 1; attempt <= 3; attempt++) {
			let stream = null;
			try {
				log("opening", { attempt, name, adapter: adapter.name });
				stream = new BleStream(device, adapter, options);
				log("connecting gatt");
				const server = await stream.operation(device.gatt.connect());
				log("gatt connected");
				if (stream.connectSettleMs) await stream.operation(sleep(stream.connectSettleMs));
				if (stream.closed || stream.lost) throw stream.fault || disconnected();
				log("discovering service", { service: adapter.service, waitMs: stream.connectSettleMs });
				const service = await stream.operation(server.getPrimaryService(adapter.service));
				log("service found", { service: service?.uuid });
				stream.tx = await stream.operation(service.getCharacteristic(adapter.write));
				stream.rx = await stream.operation(service.getCharacteristic(adapter.notify));
				const rxOk = stream.rx.properties?.notify || stream.rx.properties?.indicate;
				const txOk = stream.tx.properties?.writeWithoutResponse || stream.tx.properties?.write;
				if (!rxOk || !txOk) {
					throw new DOMException("The selected device has no compatible transparent data service.", "NotSupportedError");
				}
				stream.rx.addEventListener("characteristicvaluechanged", stream.onData);
				await stream.operation(stream.rx.startNotifications());
				log("notifications on", { settleMs: stream.settleMs });
				if (stream.settleMs) {
					// Drop the module's connect banner and the radio's 0x2D answer, then wait until the line is quiet.
					const t0 = Date.now();
					let lastData = t0 - BANNER_QUIET_MS;
					for (;;) {
						await stream.operation(sleep(40));
						if (stream.closed || stream.lost) throw stream.fault || disconnected();
						if (stream.buf.length) {
							stream.clear();
							lastData = Date.now();
						}
						const now = Date.now();
						if (now - t0 >= stream.settleMs && now - lastData >= BANNER_QUIET_MS) break;
						if (now - t0 >= stream.settleMs + 800) break;
					}
					stream.clear();
					stream.first = new Uint8Array(0);
					stream.received = 0;
					stream.notifyMax = 0;
					stream.notifyCount = 0;
				}
				log("stream ready", { name, adapter: adapter.name, chunk: stream.chunk,
					bleChunk: stream.bleChunk, x2Max: stream.bleX2Max });
				return stream;
			} catch (error) {
				// Only requestDevice() uses NotFoundError for a cancelled chooser; a missing service/characteristic
				// must stay a descriptive NotSupportedError instead of looking like a cancelled connection.
				const failure = error?.name === "NotFoundError"
					? new DOMException("The selected device does not expose the expected transparent data service.", "NotSupportedError")
					: error;
				lastError = failure;
				log("open failed", { attempt, name: failure?.name, message: failure?.message });
				if (stream) { try { await stream.close(); } catch { /* already gone */ } }
				if (failure?.name !== "NetworkError" || attempt >= 3) throw failure;
				await sleep(retryDelay * attempt);
			}
		}
		throw lastError;
	}

	check() {
		if (this.closed || this.lost || !this.device.gatt?.connected) throw this.fault || disconnected();
	}

	operation(promise, ms = this.operationTimeout) {
		const pending = Promise.resolve(promise);
		pending.catch(() => {});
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
		return Promise.race([pending, stopped]).finally(() => {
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

	take(count) {
		const data = this.buf.slice(0, count);
		this.buf = this.buf.slice(count);
		return data;
	}

	write(value) {
		try { this.check(); } catch (error) { return Promise.reject(error); }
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
				const send = method === "withoutResponse"
					? this.tx.writeValueWithoutResponse(piece) : this.tx.writeValueWithResponse(piece);
				await this.operation(send);
				if (!this.loggedWrite) {
					this.loggedWrite = true;
					this.writeMethod = method;
					log("first write", { len: bytes.length, piece: piece.length, method, hex: hex(piece.subarray(0, 16)) });
				}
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

// area 9 (0x52 frame, 46 bytes): structVersion / radioType / git / built / flashId / features.
// The dialog can also answer with a stale 0x2D right after connecting: link.cpsRead returns null (refused) for it,
// so wait 120 ms and ask once more for the real area 9 answer.
export async function bleVersion(link) {
	let b = null, lastError = null;
	const started = Date.now();
	// One attempt: a single send (tries=1) so the retry pauses and the remaining budget stay under our control.
	const ask = async () => {
		const prevTimeout = link.timeout;
		const left = Math.max(1, AREA9_BUDGET - (Date.now() - started));
		if (Number.isFinite(prevTimeout)) link.timeout = Math.min(prevTimeout, AREA9_TIMEOUT, left);
		try {
			return await link.cpsRead(9, 0, 46, 1);
		} finally {
			link.timeout = prevTimeout;
		}
	};
	try {
		for (let attempt = 0; attempt < AREA9_ATTEMPTS; attempt++) {
			if (attempt) {
				if (AREA9_BUDGET - (Date.now() - started) <= 0) break;
				// A refusal is the stale 0x2D right after connecting: wait it out, then ask once more. A lost reply
				// (thrown) may retry within the same budget.
				await sleep(lastError ? 100 : 120);
				link.s?.clear?.();
				// The pause counts against the budget too: once it has run out, don't send a last ask that would only
				// time out at the 1 ms floor.
				if (AREA9_BUDGET - (Date.now() - started) <= 0) break;
			}
			try {
				b = await ask();
				lastError = null;	// answered (or refused) this time: only a thrown try counts as the failure to report
				if (b !== null) break;
				if (attempt) break;	// refused twice over: report the area 9 failure below
			} catch (e) {
				lastError = e;
				b = null;
			}
		}
		if (b === null && lastError) throw lastError;
	} catch (e) {
		const s = link.s || {};
		const first = Array.from(s.first || []).map((x) => x.toString(16).padStart(2, "0")).join(" ");
		console.warn("[BLE] area9 read failed:", e?.message || String(e), "| received=" + (s.received ?? "?"), "| first=[" + first + "]");
		throw e;
	}
	if (!b || b.length < 40) {
		const s = link.s || {};
		const first = Array.from(s.first || []).map((x) => x.toString(16).padStart(2, "0")).join(" ");
		console.warn("[BLE] area9 short reply:", b ? b.length + " B" : b, "| received=" + (s.received ?? "?"), "| first=[" + first + "]");
		throw new Error("BLE: area 9 read failed");
	}
	const area9 = parseRadioInfo(b);
	if (!area9) {
		const first = hex(b.subarray(0, 16));
		throw new Error("BLE: area 9 structure invalid (len=" + b.length + " first=[" + first + "])");
	}
	const prof = BLE_RADIO_PROFILES[area9.radioType];
	if (!prof) {
		throw new Error("BLE: unsupported radio type in area 9 (radioType=" + area9.radioType +
			", git=" + area9.git + "). Register its board and features in BLE_RADIO_PROFILES and retry.");
	}
	// Features: prefer the radio's own DebugLink VERSION answer (most accurate for its firmware). If the BLE adapter
	// or firmware does not answer it, fall back to the features cached for the same git (saved whenever DebugLink
	// VERSION answered earlier), then the built-in table. Cap the wait at 2 s so the connection does not stall for
	// the full link timeout.
	let features = null, linkVersion = null;
	// probeBle found that this link's radio has no debug link (VERSION and INFO_CHIP both unanswered): don't spend the
	// capped 2 s again on every later identify of the same connection, which would happen three times in one write
	if (link.bleDebugLink !== false) try {
		const prevTimeout = link.timeout;
		try {
			if (Number.isFinite(prevTimeout)) link.timeout = Math.min(prevTimeout, DEBUGLINK_TIMEOUT);
			const kv = await link.version();
			linkVersion = kv || null;
			if (kv && typeof kv.features === "string" && kv.features) features = kv.features;
		} finally {
			link.timeout = prevTimeout;
		}
	} catch { /* fall back to cache/built-in table */ }
	if (!features) {
		features = prof.features;
		// Only a build with a revision string keys the cache: an empty git would share one entry across builds.
		try {
			const cached = area9.git ? localStorage.getItem("dm32:features:" + area9.git) : null;
			if (cached) features = cached;
		} catch { /* private mode or non-browser context */ }
	} else if (area9.git) {
		try {
			if (!linkVersion?.git || linkVersion.git === area9.git) localStorage.setItem("dm32:features:" + area9.git, features);
		} catch { /* private mode or non-browser context */ }
	}
	console.info("[BLE] area9 ok", { radioType: area9.radioType, git: area9.git, built: area9.built, features: features.slice(0, 64) });
	return { board: prof.board, git: area9.git, codec: "", features, display: "", version: linkVersion || {}, area9 };
}

// Same shape as link.js probe(), using the BLE area 9 version read instead of DebugLink VERSION. flash: the memory
// chip size from the same area 9 answer, so identify() needs no second area 9 read (link.flashSize() would wait out
// the full Bluetooth timeout if the radio went quiet).
export async function probeBle(link) {
	link.probeError = null;
	try {
		const v = await bleVersion(link);
		let chip = null;
		// INFO_CHIP is optional (older firmware): keep a silent radio from stalling the connect for the full timeout.
		// Like VERSION in bleVersion, skip it once this connection's radio is known to have no debug link; and keep an
		// answer (even a silent INFO_CHIP) on the link, so a radio that answers VERSION but not INFO_CHIP does not pay
		// the 2 s cap again on every identify()/who() of the same session.
		if (link.bleDebugLink !== false) {
			if (link.bleChip !== undefined) chip = link.bleChip;
			else try {
				const prevTimeout = link.timeout;
				try {
					if (Number.isFinite(prevTimeout)) link.timeout = Math.min(prevTimeout, DEBUGLINK_TIMEOUT);
					chip = await link.chip();
				} finally {
					link.timeout = prevTimeout;
				}
			} catch { /* older firmware */ }
			link.bleChip = chip ?? null;
		}
		// probe.version is the DebugLink VERSION map (programming_locked, cps_read_pin, release, git_time): keep it
		// flat as link.js probe() does, with the radio info's git as the fallback when DebugLink didn't answer.
		const debugVersion = v.version || {};
		const version = { ...debugVersion, git: debugVersion.git || v.git };
		// debugLink: the radio answered a DebugLink command (VERSION or INFO_CHIP), so FastLink and STORAGE INFO can
		// answer too; a radio with neither does not speak the debug link and those probes would only time out.
		const debugLink = Object.keys(debugVersion).length > 0 || !!chip;
		// The BLE adapter is wired to one radio, so its debug link support cannot change before the stream is reopened.
		link.bleDebugLink = debugLink;
		return { board: v.board, git: v.git, codec: debugVersion.codec || v.codec || "", features: v.features || "",
			display: debugVersion.display || v.display || "", version, chip, debugLink, flash: flashBytes(v.area9?.flashId ?? null) };
	} catch (e) {
		link.probeError = e;
		return null;
	}
}
