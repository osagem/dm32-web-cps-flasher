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
Object.assign(chip.boards, json("flash-dm36").c7000.boards);
for (const model of ["db25d", "dm36"]) {
	test(model + " requires a saved full program and matching data memory", () => {
		const radio = radios.find(r => r.id === model);
		const mem = chip.boards[model].data_flash === false ? "nand" : "q128";
		const data = dataMemSize(radio, mem, MEM[mem].size);
		const prog = totalSize(chip, model);
		if (model === "db25d") {
			assert.equal(radio.backup.spi_size, 0);
			assert.equal(data, MEM.nand.size);
		} else assert.equal(data, radio.backup.spi_size);
		const good = { model, backupSaved: true, q128: { length: data }, progmem: { length: prog } };
		assert.equal(completeBackup(good, model, prog, data), true);
		assert.equal(completeBackup(good, model, prog, 0), false);
		for (const bad of [{ model: "other" }, { backupSaved: false }, { q128: null },
			{ q128: { length: data - 1 } }, { progmem: { length: prog - 1 } }])
			assert.equal(completeBackup({ ...good, ...bad }, model, prog, data), false);
	});
}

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

test("DM36 skips forced backup only for identified, opted-out updates", () => {
 const state = {radio:{flash:{experimental:true, board:"dm36"}}, board:json("flash-dm36").boards.dm36, task:"update"};
 const c = {model:"dm36", rfoundry:{git:"abcd1234",board:"Baofeng DM-36"}};
 assert.equal(needsFullBackup(state,c),false);
 for (const change of [{task:"install"},{updateBackup:true},{board:null}])
  assert.equal(needsFullBackup({...state,...change},c),true);
 for (const change of [{model:null},{rfoundry:null},{rfoundry:{board:"dm32",git:"abcd1234"}}])
  assert.equal(needsFullBackup(state,{...c,...change}),true);
});
