// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { completeBackup, needsFullBackup } from "../static/js/flasher/c7000ui.js";
import { MEM } from "../static/js/flasher/stub.js";
import { totalSize, dataMemSize } from "../static/js/flasher/c7000.js";
const json = (path) => JSON.parse(readFileSync(new URL("../data/" + path + ".json", import.meta.url)));
const radios = json("radios").radios;
const chip = json("flash-boards").c7000;
test("dm32 requires a saved full program and matching data memory", () => {
	const radio = radios.find(r => r.id === "dm32");
	const mem = chip.boards.dm32.data_flash === false ? "nand" : "q128";
	const data = dataMemSize(radio, mem, MEM[mem].size);
	const prog = totalSize(chip, "dm32");
	assert.equal(data, radio.backup.spi_size);
	const good = { model: "dm32", backupSaved: true, q128: { length: data }, progmem: { length: prog } };
	assert.equal(completeBackup(good, "dm32", prog, data), true);
	assert.equal(completeBackup(good, "dm32", prog, 0), false);
	for (const bad of [{ model: "other" }, { backupSaved: false }, { q128: null },
		{ q128: { length: data - 1 } }, { progmem: { length: prog - 1 } }])
		assert.equal(completeBackup({ ...good, ...bad }, "dm32", prog, data), false);
});

const digest = json("cps-release").editor_digest.split(":")[1];
for (const module of ["../static/js", "../static/cps/" + digest + "/js"]) {
	test(module + " paces macOS serial cables and checks every byte", async () => {
		const { SerialStream, sendsData } = await import(module + "/flasher/link.js");
		const orig = Object.getOwnPropertyDescriptor(globalThis, "navigator");
		const packets = [];
		let locked = false;
		const port = {
			getInfo: () => ({ usbVendorId: 0x1A86, usbProductId: 0x7523 }),
			writable: { getWriter() {
				assert.equal(locked, false);
				locked = true;
				return { write: async data => packets.push(data.slice()), releaseLock: () => { locked = false; } };
			} },
		};
		try {
			Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel" } });
			const sent = await sendsData(port);
			assert.equal(sent.ok, true);
			assert.equal(sent.bytes, 8192);
			assert.equal(packets.length, 128);
			assert.ok(packets.every(p => p.length === 64 && p.every(x => x === 255)));
			packets.length = 0;
			const bytes = Uint8Array.from({length: 150}, (_, i) => i);
			await new SerialStream(port).write(bytes);
			assert.deepEqual(packets.map(p => p.length), [64, 64, 22]);
			assert.deepEqual(Uint8Array.from(packets.flatMap(p => [...p])), bytes);
			packets.length = 0;
			await new SerialStream({ ...port, getInfo: () => ({}) }).write(bytes);
			globalThis.navigator.platform = "Linux";
			await new SerialStream(port).write(bytes);
			assert.deepEqual(packets.map(p => p.length), [150, 150]);
			assert.equal(locked, false);
		} finally {
			if (orig) Object.defineProperty(globalThis, "navigator", orig);
			else delete globalThis.navigator;
		}
	});
}

test("DM32 updates force a fresh backup", () => {
 const state = {radio:{flash:{experimental:true, board:"dm32"}}, board:chip.boards.dm32, task:"update"};
 const c = {model:"dm32", rfoundry:{git:"abcd1234",board:"Baofeng DM-32UV"}};
 assert.equal(needsFullBackup(state,c),true);
});
