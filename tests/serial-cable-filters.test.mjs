// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
import assert from "node:assert/strict";
import test from "node:test";
import { CABLES, fromSerialInfo, usbSerialChip } from "../static/js/flasher/adapter.js";

test("Web Serial offers both AIOC CDC identities without treating them as USB-UART bridges", () => {
	for (const [usbVendorId, usbProductId] of [[0x1209, 0x7388], [0x0D8C, 0x000C]]) {
		const port = { usbVendorId, usbProductId };
		assert.ok(CABLES.some((filter) => filter.usbVendorId === usbVendorId && filter.usbProductId === usbProductId));
		assert.ok(!CABLES.some((filter) => filter.usbVendorId === usbVendorId && filter.usbProductId === undefined));
		assert.equal(fromSerialInfo(port).chip, "AIOC");
		assert.equal(usbSerialChip(port), false);
		assert.equal(fromSerialInfo({ usbVendorId, usbProductId: 0xFFFF }).chip, "other");
	}
	assert.ok(CABLES.some((filter) => filter.usbVendorId === 0x1A86 && filter.usbProductId === undefined));
	assert.equal(usbSerialChip({ usbVendorId: 0x1A86, usbProductId: 0x7523 }), true);
});

test("the RT Systems USB-K4Y is available without admitting every RT Systems product", () => {
	const port = { usbVendorId: 0x2100, usbProductId: 0x9E5D };
	assert.deepEqual(CABLES.filter((f) => f.usbVendorId === port.usbVendorId), [port]);
	assert.equal(fromSerialInfo(port).chip, "RT Systems USB-K4Y");
	assert.ok(usbSerialChip(port));
	assert.equal(usbSerialChip({ ...port, usbProductId: 0x9E5E }), false);
	assert.equal(fromSerialInfo({ usbVendorId: 0x2100 }).chip, "other");
});

test("the desktop chooser drops USB filters so platform serial ports (macOS Bluetooth SPP /dev/cu.*) are listed", async () => {
	const { serialChooserOptions } = await import("../static/js/flasher/link.js");
	const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	try {
		const filters = [{ usbVendorId: 0x1FC9, usbProductId: 0x0094 }, ...CABLES];
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel", userAgent: "Chrome" } });
		// No filter: a platform port has no usbVendorId/bluetoothServiceClassId, so any filter would exclude it
		assert.deepEqual(serialChooserOptions(filters), {});
		assert.deepEqual(serialChooserOptions(), {});
		// Android's WebUSB stand-in enumerates USB devices only and requires its filters
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { usb: {}, userAgentData: { platform: "Android" } } });
		assert.deepEqual(serialChooserOptions(filters), { filters });
	} finally {
		if (orig) Object.defineProperty(globalThis, "navigator", orig);
		else delete globalThis.navigator;
	}
});

test("a granted platform serial port is listed by grantedPorts but not probed before the chooser", async () => {
	const { grantedPorts, knownRadioPort } = await import("../static/js/flasher/link.js");
	const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	let opened = 0;
	const platform = { getInfo: () => ({}), open: async () => { opened++; } };
	const cable = { getInfo: () => ({ usbVendorId: 0x1A86, usbProductId: 0x7523 }) };
	const other = { getInfo: () => ({ usbVendorId: 0x1234, usbProductId: 0x0001 }) };
	try {
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel",
			serial: { getPorts: async () => [platform, cable, other] } } });
		assert.deepEqual(await grantedPorts([{ usbVendorId: 0x1A86 }]), [platform, cable]);
		// opening a Bluetooth SPP node can take seconds: probing it first would spend the click's user activation
		globalThis.navigator.serial.getPorts = async () => [platform];
		assert.equal(await knownRadioPort([{ usbVendorId: 0x1A86 }]), null);
		assert.equal(opened, 0);
	} finally {
		if (orig) Object.defineProperty(globalThis, "navigator", orig);
		else delete globalThis.navigator;
	}
});

test("a second open of the same port waits for an open still pending instead of failing as already in progress", async () => {
	const { SerialStream, limits } = await import("../static/js/flasher/link.js");
	const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	const saved = limits.openPlatform;
	let calls = 0, closes = 0, finishFirst;
	const port = {
		getInfo: () => ({}),
		open: async () => {
			calls++;
			if (calls === 1) await new Promise((r) => { finishFirst = r; });
		},
		close: async () => { closes++; },
	};
	try {
		Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel" } });
		limits.openPlatform = 20;
		await assert.rejects(SerialStream.open(port), (e) => e instanceof Error && /did not open/.test(e.message));
		assert.equal(calls, 1);
		const pending = SerialStream.open(port);
		// the first open (abandoned by the timed-out first attempt) finishes: the second open closes it and opens afresh
		finishFirst();
		const stream = await pending;
		assert.equal(calls, 2);
		assert.equal(closes, 1);
		assert.ok(stream);
	} finally {
		limits.openPlatform = saved;
		if (orig) Object.defineProperty(globalThis, "navigator", orig);
		else delete globalThis.navigator;
	}
});
