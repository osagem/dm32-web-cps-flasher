// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Follow the actual editor entry, including when testing an extracted release.
const page = new URL("../en/codeplug/index.html", import.meta.url);
const src = readFileSync(page, "utf8").match(/<script type="module" src="([^"]+\/js\/editor\/app\.js[^"]*)"/)[1];
const load = (path) => import(new URL(path, new URL(src, page)));
const { empty, newChannel, encode, decode } = await load("../codeplug/model.js");
const { setKind, scramblerKeyHex, scramblerSeed, withoutSecrets } = await load("../codeplug/channelmodes.js");
const { channelForm } = await load("./views.js");
const { keyringPart } = await load("./modesview.js");
const { settingsForWrite } = await load("./files.js");
const features = ["DMR", "NXDN", "NXDN_SCRAMBLER"];

function add(m, name, kind, rxOnly = false) {
	const c = newChannel({ name, mode: "dmr", rxHz: 433000000, txHz: 433000000, rxOnly });
	m.channels.push(c);
	setKind(m, c, kind);
	return c;
}

function editID(m, value) {
	const inputs = new Map();
	const h = (tag, props, ...children) => {
		const events = {};
		const node = { ...props, children, events, addEventListener: (event, fn) => { events[event] = fn; } };
		if (props.id) inputs.set(props.id, node);
		return node;
	};
	keyringPart({ model: m, h, t: (k) => k, button: () => null, change: (_, fn) => fn() }, features);
	const id = inputs.get("kr-id-0");
	id.value = String(value);
	id.events.change();
}

test("NXDN to NXDN-S and back keeps the RF parameters, never an AES key or trunk setting", () => {
	for (const rate9600 of [false, true]) for (const rxOnly of [false, true]) {
		const m = empty();
		const c = add(m, "Local", 4, rxOnly);
		const rf = { rate9600, rxRan: 12, txRan: 34, squelch: 1 };
		Object.assign(c.params, rf, { aes: true, keyId: 7 });
		const form = channelForm(m, (k) => k, { features });
		const mode = form.find((f) => f.key === "mode");
		mode.set(c, "k8");
		assert.deepEqual(c.params, { ...rf, keyId: null });
		m.keyring = [{ alg: 1, id: 0, key: scramblerKeyHex(12345), flags: 0 }];
		form.find((f) => f.key === "k8.keyId").set(c, 0);
		const read = decode(encode(m)).channels[0];
		assert.equal(read.kind, 8);
		assert.equal(read.rxOnly, true);
		assert.equal(read.tagTx, !rxOnly);
		assert.deepEqual(read.params, { ...rf, keyId: 0 });
		mode.set(read, "k4");
		assert.equal(read.params.aes, false);
		assert.equal(read.params.trunk ?? 0, 0);
		for (const [k, v] of Object.entries(rf)) assert.equal(read.params[k], v);
		assert.equal(read.tagTx, !rxOnly);
	}
});

test("renumbering a scrambler updates only its own channels through a radio write", () => {
	const m = empty();
	m.keyring = [{ alg: 1, id: 7, key: scramblerKeyHex(12345), flags: 0 },
		{ alg: 1, id: 6, key: scramblerKeyHex(63), flags: 0 },
		{ alg: 3, id: 7, key: "CD".repeat(32), flags: 0 }];
	add(m, "TX", 8).params.keyId = 7;
	add(m, "RX", 8, true).params.keyId = 7;
	add(m, "Other", 8).params.keyId = 6;
	Object.assign(add(m, "AES", 4).params, { aes: true, keyId: 7 });
	const target = encode(m);
	const edited = decode(target);
	for (const id of [6, 64, 0, 63]) {
		editID(edited, id);
		const expected = id === 6 || id === 64 ? 7 : id;
		const file = encode(edited);
		assert.equal(settingsForWrite(file.bytes, target.bytes, edited, { fromRadio: true, stockAes: false }), null);
		const out = decode(file);
		assert.equal(scramblerSeed(out.keyring.find((k) => k.alg === 1 && k.id === expected).key), 12345);
		assert.deepEqual(out.channels.map((c) => c.params.keyId), [expected, expected, 6, 7]);
		assert.equal(out.channels[1].tagTx, false);
		withoutSecrets(file.bytes);
		assert.deepEqual(decode(file).keyring, []);
	}
});

test("a partial CSV mode edit keeps NXDN48 unless the rate is explicit", async () => {
	const { importTable } = await load("../codeplug/csv.js");
	const m = empty();
	const ch = add(m, "Existing", 4);
	Object.assign(ch.params, { rate9600: false, rxRan: 6, txRan: 9 });
	for (const mode of ["NXDN-S", "NXDN Scrambler", "NXDN 9600 Scrambler", "NXDN 4800 Scrambler"]) {
		const csv = "Name,RX,Mode,NXDN Scrambler Key ID\nExisting,433," + mode + ",0\n";
		assert.deepEqual(importTable(m, csv, "channels").problems, []);
		assert.equal(m.channels.length, 1);
		const saved = decode(encode(m)).channels[0];
		assert.equal(saved.kind, 8);
		assert.deepEqual(saved.params, { keyId: 0, rxRan: 6, txRan: 9, squelch: 0, rate9600: mode.includes("9600") });
	}
});
