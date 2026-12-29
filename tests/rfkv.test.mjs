// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
const page = new URL("../en/codeplug/index.html", import.meta.url);
const entry = new URL(readFileSync(page, "utf8").match(/<script type="module" src="([^"]+\/js\/editor\/app\.js[^"]*)"/)[1], page);
const load = path => import(new URL(path, entry));
const { kvTail, KV_ADDR, KV_SIZE, putArea, decodeArea, areaForWrite } = await load("../codeplug/kv.js");
const { CodeplugImage } = await load("../codeplug/image.js");
const { CpsSerial } = await load("../codeplug/transport.js");
const { crc32 } = await load("../flasher/bytes.js");
const { empty, encode, decode, newChannel } = await load("../codeplug/model.js");
const { setKind } = await load("../codeplug/channelmodes.js");
const { saveBytes } = await load("./files.js");
const tags = Array.from({ length: 320 }, (_, i) => ({ key: 0x400 + i, value: new Uint8Array(16).fill(i & 255) }));
const large = () => {
	const img = CodeplugImage.blank();
	putArea(img.bytes, tags);
	return img;
};

test("224 P25 channels across 14 zones survive .bin export and reopen", () => {
	const m = empty();
	for (let i = 0; i < 224; i++) {
		const ch = newChannel({ name: "P" + i, rxHz: 445000000, txHz: 445000000, rxOnly: true });
		m.channels.push(ch);
		setKind(m, ch, 2);
	}
	for (let z = 0; z < 14; z++) m.zones.push({name: "Zone" + z, channels: m.channels.slice(z * 16, (z + 1) * 16), slot: z});
	// Existing unrecognized metadata must survive a channel table that
	// fits on its own but overflows a partially occupied settings sector.
	const prior = { key: 0x7001, value: new Uint8Array(1900).fill(7) };
	putArea(m.base.bytes, [prior]);
	const img = encode(m);
	assert.equal(kvTail(img.bytes), 0xF000);
	assert.deepEqual(decodeArea(img.bytes).entries.find(e => e.key === prior.key), prior);
	const copy = decode(CodeplugImage.from(saveBytes(img)));
	assert.equal(copy.zones.length, 14);
	assert.ok(copy.zones.every(z => z.channels.length === 16));
	assert.equal(copy.channels.filter(c => c.kind === 2).length, 224);
});

test("two CRCs, malformed links, exhausted space, foreign data and collapse", () => {
	const img = large(), b = img.bytes;
	assert.equal(kvTail(b), 0xF000);
	assert.deepEqual(decodeArea(b).entries, tags);
	for (const off of [KV_ADDR + 17, 0xF011, 0xF00D]) {
		b[off] ^= 1;
		assert.equal(decodeArea(b).state, "bad");
		assert.throws(() => putArea(b, tags));
		b[off] ^= 1;
	}
	const old = b.slice();
	assert.throws(() => putArea(b, [...tags, {key: 3, value: new Uint8Array(2000)}]));
	assert.deepEqual(b, old);
	putArea(b, tags.slice(0, 2));
	assert.equal(kvTail(b), 0);
	assert.ok(b.slice(0xF000, 0x10000).every(x => x === 255));
	b[0xF002] = 12;
	assert.throws(() => putArea(b, tags));
	assert.equal(b[0xF002], 12);
	assert.equal(decodeArea(b).entries.length, 2);
});

test("merge a tail-only edit, preserving live settings", () => {
	const base = large(), file = base.clone(), radio = base.clone();
	const edited = tags.slice();
	edited[310] = { key: tags[310].key, value: new Uint8Array(16).fill(111) };
	putArea(file.bytes, edited);
	putArea(radio.bytes, [{ key: 9, value: Uint8Array.of(17) }, ...tags]);
	areaForWrite(file.bytes, radio.bytes, base.bytes);
	const out = decodeArea(file.bytes).entries;
	assert.equal(out.find(e => e.key === 9).value[0], 17);
	assert.equal(out.find(e => e.key === tags[310].key).value[0], 111);
});

function serial(image) {
	const client = Object.create(CpsSerial.prototype);
	const writes = [];
	client.fast = { kvTags: true, writable: true };
	client.moved = 0;
	client.fl = {
		read: async a => image.bytes.slice(a, a + KV_SIZE),
		sums: async (a, count) => Array.from({ length: count }, (_, i) => {
			const addr = a + KV_SIZE * i, bytes = image.bytes.subarray(addr, addr + KV_SIZE);
			return { addr, blank: bytes.every(x => x === 255), crc: crc32(bytes) };
		}),
		begin: async () => {}, abort: async () => {}, commit: async () => {},
		write: async (a, b) => { writes.push(a); image.bytes.set(b, a); },
	};
	return { client, writes };
}

test("fast writes alternate slots, retain the old link on disconnect, and refuse legacy or occupied targets", async () => {
	const radio = CodeplugImage.blank(), { client, writes } = serial(radio);
	const want = large();
	client.fast.kvTags = false;
	await assert.rejects(client.write(want, radio.clone()), /compatible DM32/);
	assert.equal(writes.length, 0);
	client.fast.kvTags = true;
	await client.write(want, radio.clone());
	assert.deepEqual(writes, [0xF000, KV_ADDR]);
	const have = await client.read({ iddb: false });
	assert.deepEqual(decodeArea(have.bytes).entries, tags);
	const changed = have.clone(), edited = tags.slice();
	edited[319] = {key: tags[319].key, value: new Uint8Array(16).fill(123)};
	putArea(changed.bytes, edited);
	radio.bytes[0xD010] = 7;
	await assert.rejects(client.write(changed, have), /occupied/);
	radio.bytes[0xD010] = 255;
	const write = client.fl.write;
	client.fl.write = async (a, b) => {
		if (a === KV_ADDR) throw new Error("disconnect");
		await write(a, b);
	};
	await assert.rejects(client.write(changed, have), /disconnect/);
	assert.deepEqual(decodeArea(radio.bytes).entries, tags);
	client.fl.write = write;
	await client.write(changed, have);
	assert.deepEqual(writes.slice(-2), [0xD000, KV_ADDR]);
	assert.equal(kvTail(radio.bytes), 0xD000);
	assert.deepEqual(decodeArea((await client.read({iddb:false})).bytes).entries, edited);
});

const { encodeBootColor, decodeBootColor, BOOT_COLOR_AREA, BOOT_IMAGE_KEY } = await load("../codeplug/bootimage.js");

test("a color splash survives repeated RFKV writes, an interrupted link and a changed logo", async () => {
	const radio = CodeplugImage.blank(), { client, writes } = serial(radio);
	client.colorSplash = true;
	client.fast.kvSplash = true;
	const mono = new Uint8Array(1024).fill(0x33);
	const color = new Uint8Array(BOOT_COLOR_AREA[1] - BOOT_COLOR_AREA[0] - 12).fill(0x56);
	const entries = [{key: BOOT_IMAGE_KEY, value: mono}, ...tags];
	const want = radio.clone();
	putArea(want.bytes, entries);
	encodeBootColor(want.bytes, color, mono);
	await client.write(want, radio.clone());
	assert.equal(kvTail(radio.bytes), 0xF000);
	const direct = client.fl.write;
	client.fl.write = async (a,b) => {
		if (a === KV_ADDR) throw new Error("disconnect");
		await direct(a,b);
	};
	const before = await client.read({iddb:false}), changed = before.clone();
	const revised = entries.slice();
	revised[319] = { key: entries[319].key, value: new Uint8Array(16).fill(121) };
	putArea(changed.bytes, revised);
	await assert.rejects(client.write(changed, before), /disconnect/);
	assert.deepEqual(decodeArea(radio.bytes).entries, entries);
	assert.deepEqual(decodeBootColor(radio.bytes, mono), color);
	client.fl.write = async (a,b) => {
		assert.notEqual(a, kvTail(radio.bytes) & ~4095, "active page is never written");
		await direct(a,b);
	};
	await client.write(changed, before);
	assert.equal(kvTail(radio.bytes), BOOT_COLOR_AREA[1]);
	for (const n of [11, 20, 30, 40]) {
		const have = await client.read({iddb:false}), update = have.clone();
		assert.deepEqual(decodeArea(have.bytes).entries, revised);
		assert.deepEqual(decodeBootColor(have.bytes, mono), color);
		revised[319] = { key: entries[319].key, value: new Uint8Array(16).fill(n) };
		putArea(update.bytes, revised);
		await client.plan(update, have);
		await client.write(update, have);
		assert.deepEqual(decodeArea(radio.bytes).entries, revised);
		assert.deepEqual(decodeBootColor(radio.bytes, mono), color);
	}
	assert.equal(kvTail(radio.bytes), BOOT_COLOR_AREA[1]);
	const current = await client.read({iddb:false}), replacement = current.clone();
	color.fill(0x77);
	encodeBootColor(replacement.bytes, color, mono);
	await client.write(replacement, current);
	assert.equal(kvTail(radio.bytes), 0xF000);
	assert.deepEqual(decodeBootColor(radio.bytes, mono), color);
	assert.deepEqual(decodeArea(radio.bytes).entries, revised);
	assert.ok(writes.lastIndexOf(0xD000) > writes.lastIndexOf(KV_ADDR));
});

test("an older radio or an unknown tag slot cannot lose the splash or foreign bytes", async () => {
	const radio = large(), { client, writes } = serial(radio);
	client.colorSplash = true;
	const mono = new Uint8Array(1024).fill(7);
	const color = new Uint8Array(BOOT_COLOR_AREA[1] - BOOT_COLOR_AREA[0] - 12).fill(33);
	encodeBootColor(radio.bytes, color, mono);
	const want = radio.clone(), edit = tags.slice();
	edit[319] = { key: tags[319].key, value: new Uint8Array(16).fill(30) };
	putArea(want.bytes, edit);
	await assert.rejects(client.write(want, radio.clone()), /Update firmware/);
	client.fast.kvSplash = true;
	radio.bytes[0xD500] = 0x50;
	await assert.rejects(client.write(want, radio.clone()), /occupied/);
	assert.equal(writes.length, 0);
	assert.equal(radio.bytes[0xD500], 0x50);
	assert.deepEqual(decodeBootColor(radio.bytes, mono), color);
});

test("a shared page never overwrites an unrecognized prefix when color editing is enabled", async () => {
	const radio = large(), { client, writes } = serial(radio);
	client.colorSplash = true;
	client.fast.kvSplash = true;
	const want = radio.clone(), edit = tags.slice();
	edit[319] = { key: tags[319].key, value: new Uint8Array(16).fill(3) };
	putArea(want.bytes, edit);
	radio.bytes[0xD010] = 7;
	await assert.rejects(client.write(want, radio.clone()), /occupied/);
	assert.deepEqual(writes, []);
	assert.equal(radio.bytes[0xD010], 7);
});
