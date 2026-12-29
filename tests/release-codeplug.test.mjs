// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Follow the same editor entry as the browser, including in an extracted release.
const page = new URL("../en/codeplug/index.html", import.meta.url);
const html = readFileSync(page, "utf8");
const entry = new URL(html.match(/<script type="module" src="([^"]+\/js\/editor\/app\.js[^"]*)"/)[1], page);
const load = (path) => import(new URL(path, entry));
const { empty, encode, decode, newChannel, newContact } = await load("../codeplug/model.js");
const { exportTable, importTable } = await load("../codeplug/csv.js");
const { LIST_COUNTS } = await load("../codeplug/records.js");
const { setKind, countSecrets } = await load("../codeplug/channelmodes.js");
const { KV_ADDR } = await load("../codeplug/kv.js");
const { secretFreeBytes, settingsForWrite } = await load("./files.js");

test("members 33 to 64 round-trip without altering the adjacent legacy list", () => {
	const m = empty();
	for (let i = 1; i <= 64; i++) m.contacts.push(newContact({ name: "TG" + i, id: i, type: "group" }));
	m.rxLists.push({ number: 1, name: "County", contacts: m.contacts.slice() },
		{ number: 2, name: "Neighbor", contacts: [m.contacts[0]] });
	for (const n of [32, 33, 64, 32]) {
		m.rxLists[0].contacts = m.contacts.slice(0, n);
		const image = encode(m), out = decode(image);
		assert.equal(image.bytes[LIST_COUNTS], 33);
		assert.deepEqual(out.rxLists[0].contacts.map(c => c.id), m.contacts.slice(0, n).map(c => c.id));
		assert.deepEqual(out.rxLists[1].contacts.map(c => c.id), [1]);
		m.base = image;
	}
});

test("CRC reject modes survive a CPS write and reread", () => {
	const m = empty();
	m.channels.push(newChannel({ name: "DMR", mode: "dmr", rxHz: 438000000, txHz: 438000000 }));
	for (const mode of [0, 1, 2, 0]) {
		m.channels[0].crcRejects = mode;
		const image = encode(m);
		assert.equal(decode(image).channels[0].crcRejects, mode);
		m.base = image;
	}
});

test("dPMR memories round-trip with transmit disabled", () => {
	const m = empty();
	const ch = newChannel({ name: "dPMR", rxHz: 446150000 });
	m.channels.push(ch);
	setKind(m, ch, 10);
	const saved = decode(encode(m)).channels[0];
	assert.equal(saved.kind, 10);
	assert.equal(saved.rxOnly, true);
	assert.equal(saved.tagTx, false);
});

test("CSV preserves all CRC modes, existing values in partial files and dPMR memories", () => {
	const m = empty();
	for (let i = 0; i < 3; i++)
		m.channels.push(newChannel({ name: "DMR" + i, mode: "dmr", crcRejects: i }));
	const d = newChannel({ name: "dPMR" });
	m.channels.push(d);
	setKind(m, d, 10);
	const dest = empty();
	assert.deepEqual(importTable(dest, exportTable(m, "channels"), "channels").problems, []);
	assert.deepEqual(dest.channels.slice(0, 3).map(c => c.crcRejects), [0, 1, 2]);
	assert.equal(dest.channels[3].kind, 10);
	assert.equal(dest.channels[3].rxOnly, true);
	assert.deepEqual(importTable(dest, "Name,Mode,RX Frequency\nDMR2,DMR,446.1\n", "channels").problems, []);
	assert.equal(dest.channels.find(c => c.name === "DMR2").crcRejects, 2);
});

test("contacts, list order and channel references survive native CSV and a binary edit", () => {
	const src = empty();
	for (let i = 1; i <= 64; i++)
		src.contacts.push(newContact({ number: i, name: "Group " + i, id: 7000 + i, type: "group" }));
	const list = { number: 3, name: "Metro", contacts: src.contacts.slice().reverse() };
	src.rxLists.push(list);
	src.channels.push(newChannel({ number: 17, name: 'Local, repeater', mode: "dmr", rxHz: 438075000,
		txHz: 433075000, contact: src.contacts[23], rxList: list, crcRejects: 2 }));
	const dest = empty();
	for (const table of ["contacts", "rxLists", "channels"])
		assert.deepEqual(importTable(dest, exportTable(src, table), table).problems, []);
	const saved = decode(encode(dest));
	assert.equal(saved.channels[0].number, 17);
	assert.equal(saved.channels[0].contact.id, 7024);
	assert.equal(saved.channels[0].rxList, saved.rxLists[0]);
	assert.equal(saved.channels[0].crcRejects, 2);
	assert.deepEqual([saved.channels[0].rxHz, saved.channels[0].txHz], [438075000, 433075000]);
	saved.channels[0].name = "Updated";
	const after = decode(encode(saved));
	assert.deepEqual(after.contacts.map(c => [c.name, c.id]), src.contacts.map(c => [c.name, c.id]));
	assert.deepEqual(after.rxLists[0].contacts.map(c => c.id), list.contacts.map(c => c.id));
});

test("redacted binary and CSV omit the test key and retain the original programming image", () => {
	const m = empty();
	const key = "789ABCDEF001ABE23456789ABCDEFF00";
	m.keyring = [{ alg: 0x24, id: 9, key, flags: 0 }];
	m.channels.push(newChannel({ name: "Encrypted", mode: "dmr" }));
	const image = encode(m);
	assert.equal(countSecrets(image.bytes), 1);
	const share = secretFreeBytes(image);
	assert.equal(countSecrets(share), 0);
	assert.equal(Buffer.from(share).includes(Buffer.from(key, "hex")), false);
	assert.equal(decode(image).keyring[0].key.toUpperCase(), key);
	for (const table of ["channels", "contacts", "rxLists"])
		assert.equal(exportTable(m, table).toUpperCase().includes(key), false);
});

function imageWithList(n, withKey = false) {
	const m = empty();
	for (let i = 1; i <= 64; i++) m.contacts.push(newContact({ id: i, name: "TG" + i, type: "group" }));
	const list = { number: 1, name: "County", contacts: m.contacts.slice(0, n) };
	m.rxLists.push(list);
	m.channels.push(newChannel({ name: "County", mode: "dmr", rxList: list, contact: m.contacts[1] }));
	if (withKey) m.keyring = [{ alg: 0x24, id: 8, key: "AC".repeat(16), flags: 0 }];
	return encode(m);
}

test("restoring a reopened file replaces exactly its P25 overflow, preserving the radio key", () => {
	for (const [source, target] of [[64, 32], [32, 64], [33, 64]]) {
		const m = decode(imageWithList(source));
		const radio = imageWithList(target, true);
		const file = encode(m);
		assert.equal(settingsForWrite(file.bytes, radio.bytes, m, { fromRadio: false, stockAes: false }), null);
		const saved = decode(file);
		assert.equal(saved.channels[0].rxList, saved.rxLists[0]);
		assert.equal(saved.channels[0].contact.id, 2);
		assert.deepEqual(saved.rxLists[0].contacts.map(c => c.id), Array.from({ length: source }, (_, i) => i + 1));
		assert.deepEqual(saved.keyring, decode(radio).keyring);
	}
});

test("same-radio concurrent list changes survive an unrelated edit; unknown target formats reject overflow", () => {
	const m = decode(imageWithList(32));
	const radio = imageWithList(64, true);
	m.channels[0].name = "Rename";
	const file = encode(m);
	settingsForWrite(file.bytes, radio.bytes, m, { fromRadio: true, stockAes: false });
	assert.equal(decode(file).rxLists[0].contacts.length, 64);
	assert.deepEqual(decode(file).keyring, decode(radio).keyring);
	const foreign = decode(imageWithList(64));
	radio.bytes[KV_ADDR + 4] = 2;
	assert.throws(() => settingsForWrite(encode(foreign).bytes, radio.bytes, foreign, { fromRadio: false, stockAes: false }), RangeError);
});

test("AUTO channel round trips in the deployed editor with a receive-only stock record", async () => {
	const { setKind } = await load("../codeplug/channelmodes.js");
	const { kindRow } = await load("../codeplug/modes.js");
	assert.equal(kindRow(11).feature, "AUTO_DIGITAL");
	const model = empty();
	const channel = newChannel({ name: "AUTO test", rxHz: 451000000, txHz: 451000000, rxOnly: false });
	model.channels.push(channel);
	setKind(model, channel, 11);
	assert.equal(channel.rxOnly, true);
	assert.equal(channel.tagTx, false);
	const result = decode(encode(model)).channels.find(c => c.name === "AUTO test");
	assert.equal(result.kind, 11);
	assert.equal(result.rxOnly, true);
	assert.equal(result.rxHz, 451000000);
});

test("write planning preserves device side keys and respects explicit key edits", () => {
	for (const version of [1, 2]) {
		const model = empty(), bytes = encode(model).bytes, radio = bytes.slice();
		const k = 0x7524, end = k + 20;
		model.base = { bytes: bytes.slice() };
		radio.fill(7, k, end);
		radio.set([version, 0x4b], k);
		const file = bytes.slice();
		settingsForWrite(file, radio, model, { fromRadio: false, stockAes: false });
		assert.deepEqual(file.slice(k, end), radio.slice(k, end));
		assert.equal(file[k - 1], bytes[k - 1]);
		assert.equal(file[end], bytes[end]);
		const edited = bytes.slice();
		edited.set([2, 0x4b, 25], k);
		settingsForWrite(edited, radio, model, { fromRadio: true, stockAes: false });
		assert.equal(edited[k + 2], 25);
		radio[k + 1] = 0;
		const unknown = bytes.slice();
		settingsForWrite(unknown, radio, model, { fromRadio: false, stockAes: false });
		assert.deepEqual(unknown.slice(k, end), bytes.slice(k, end));
	}
});
