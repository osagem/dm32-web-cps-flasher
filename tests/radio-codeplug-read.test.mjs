// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const page = new URL("../en/codeplug/index.html", import.meta.url);
const html = readFileSync(page, "utf8");
const entry = new URL(html.match(/<script type="module" src="([^"]+\/js\/editor\/app\.js[^"]*)"/)[1], page);
const load = (path) => import(new URL("../codeplug/" + path, entry));
const { CpsSerial } = await load("transport.js");
const { FakeCpsRadio } = await load("fakecps.js");
const { empty, encode, decode, newChannel } = await load("model.js");
const { radios } = JSON.parse(readFileSync(new URL("../data/radios.json", import.meta.url), "utf8"));

for (const [id, board, base, end] of [
	["dm32", "DM-32UV", 0x700000, 0xF00000],
]) {
	test(`reads ${id} at its firmware's codeplug addresses`, async (t) => {
		const model = empty();
		model.channels.push(
			newChannel({ number: 1, name: "Simplex", rxHz: 146520000, txHz: 146520000 }),
			newChannel({ number: 129, name: "Repeater", rxHz: 438075000, txHz: 433075000 }),
		);
		const cable = base !== 0;
		const fake = new FakeCpsRadio({ board, base, end, cable, image: encode(model).bytes, radioInfo: true });
		const transport = new CpsSerial(fake.stream(), { cable });
		t.after(() => transport.close());
		const { radio } = await transport.identify(radios);
		assert.equal(radio.id, id);
		assert.equal(transport.base, base);
		assert.equal(transport.end, end - base);
		const image = await transport.read({ iddb: false });
		assert.deepEqual(decode(image).channels.map(({ number, name, rxHz, txHz }) => [number, name, rxHz, txHz]), [
			[1, "Simplex", 146520000, 146520000],
			[129, "Repeater", 438075000, 433075000],
		]);
		assert.equal(fake.commits, 0);
		assert.deepEqual(fake.writes, []);
	});
}

const { FastError, REASON } = await load("fastlink.js");
test("SUMS retries flash failures block by block and reports persistent read failures", async () => {
	const calls = [];
	const radio = { fl: { async sums(addr, n) {
		calls.push([addr, n]);
		if (n > 1 || addr === 8192) throw new FastError("sums", 7, REASON.FLASH);
		return [{ addr, crc: 123 }];
	} } };
	const check = (blocks) => CpsSerial.prototype.fastSums.call(radio, blocks);
	assert.equal((await check([0, 4096])).get(4096).crc, 123);
	assert.deepEqual(calls, [[0, 2], [0, 1], [4096, 1]]);
	await assert.rejects(check([4096, 8192]), e => e.code === "read_refused" && e.params.addr === 8192);
	const refused = new FastError("sums", 7, REASON.RANGE);
	radio.fl.sums = async () => { throw refused; };
	await assert.rejects(check([0]), e => e === refused);
});
