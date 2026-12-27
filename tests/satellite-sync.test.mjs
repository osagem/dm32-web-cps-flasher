// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Link, frame, parseFrames, CMD } from "../static/js/flasher/link.js";
import { hasSatelliteTle, preferredFirmwarePreset, SATELLITE_PRESET } from "../static/js/flasher/custommodes.js";
import { probeBle } from "../static/js/codeplug/ble.js";
import { pushSatelliteBundle } from "../static/js/satellite-radio.js";
import { buildTleBundle, parseTleCatalog } from "../static/js/satellite-tle.js";

const catalog = parseTleCatalog(`ISS
1 25544U 98067A   26322.30200954  .00012483  00000+0  23055-3 0  9993
2 25544  51.6316 257.4339 0007387  38.9132 321.2387 15.49454822595647`);
const bundle = buildTleBundle(catalog, [25544], { now: new Date("2026-11-19T00:00:00Z") });
const dm32 = { board: "dm32", features: "FM,DMR,M17,DSTAR" };
const full = { ...dm32, variant: "full", features: dm32.features + ",SATELLITE_TLE" };

function simulatedLink(reply) {
	return new Link({
		clear() { this.buf = new Uint8Array(); },
		take(n) { this.buf = this.buf.slice(n); },
		async write(bytes) {
			const [{ cmd, seq, payload }] = parseFrames(bytes);
			assert.equal(cmd, 0x26);
			this.buf = frame(cmd | 0x80, seq, Uint8Array.from(reply(payload)));
		},
	});
}

test("VERSION explicitly disables TLE on older Full images, so no transaction is sent", async () => {
	for (const board of ["dm32", "DM-32UV"]) {
		const radio = { ...dm32, board, version: { off: "DIAG,SATELLITE_TLE,AIR_RAW" } };
		const link = simulatedLink(() => assert.fail("unexpected command"));
		await assert.rejects(pushSatelliteBundle(link, bundle, undefined, radio),
			{ translationKey: "tools.satellite.status.dm32_firmware" });
	}
});

test("0x26 status 4 on INFO distinguishes missing support from unavailable storage", async () => {
	for (const [radio, reason] of [[dm32, "dm32_firmware"], [{ board: "DM-32UV" }, "dm32_firmware"],
		[{ board: "DM-32" }, "dm32_firmware"], [full, "storage_unavailable"], [{ board: "dm36" }, "unavailable"]]) {
		const ops = [];
		const link = simulatedLink((payload) => { ops.push([...payload]); return [4]; });
		await assert.rejects(pushSatelliteBundle(link, bundle, undefined, radio),
			(error) => error.translationKey === "tools.satellite.status." + reason && error.cause.status === 4);
		assert.deepEqual(ops, [[0]]);
	}
});

test("busy INFO stays a transport error and a failed data write aborts its transaction", async () => {
	await assert.rejects(pushSatelliteBundle(simulatedLink(() => [3]), bundle, undefined, dm32), { status: 3 });
	const ops = [];
	const link = simulatedLink((payload) => {
		ops.push(payload[0]);
		switch (payload[0]) {
		case 0: return [0, 7, 10, 0, 0, 0];
		case 9: return [0, 123, 0];
		case 3: return [4];
		case 5: assert.deepEqual([...payload], [5, 123, 0]); return [0];
		default: assert.fail("unexpected command");
		}
	});
	await assert.rejects(pushSatelliteBundle(link, bundle, undefined, full),
		(error) => error.status === 4 && !error.translationKey);
	assert.deepEqual(ops, [0, 9, 3, 5]);
});

test("TLE-enabled Full updates keep TLE even when Phase 2 is the default", () => {
	const lean = { board: "dm32", variant: SATELLITE_PRESET, features: ["SATELLITE_TLE"] };
	const phase2 = { ...dm32, variant: "p25-phase2", features: "P25_PHASE2" };
	const releases = [phase2, full, lean];
	assert.ok(hasSatelliteTle(lean));
	assert.ok(hasSatelliteTle(full));
	assert.equal(hasSatelliteTle({ ...full, off: "SATELLITE_TLE" }), false);
	assert.equal(hasSatelliteTle(phase2), false);
	assert.equal(preferredFirmwarePreset(releases, "dm32"), "p25-phase2");
	for (const preset of ["custom", "full"])
		assert.equal(preferredFirmwarePreset(releases, "dm32", preset, full.features), "full");
	assert.equal(preferredFirmwarePreset(releases, "dm32", lean.variant, lean.features), lean.variant);
});

test("both updater pages explain unavailable TLE and link to their own flasher", () => {
	for (const lang of ["", "en/"]) {
		const page = readFileSync(new URL("../" + lang + "satellite/index.html", import.meta.url), "utf8");
		const t = JSON.parse(page.match(/id="i18n">([^<]+)<\/script>/)[1]);
		for (const key of ["dm32_firmware", "storage_unavailable", "unavailable"])
			assert.ok(t["tools.satellite.status." + key].includes("TLE"));
		assert.match(page, /href="\.\.\/flash\/"/);
		const flash = readFileSync(new URL("../" + lang + "flash/index.html", import.meta.url), "utf8");
		const strings = JSON.parse(flash.match(/id="i18n">([^<]+)<\/script>/)[1]);
		assert.match(strings["flash.preset." + SATELLITE_PRESET], /Satellite TLE/);
		assert.match(strings["flash.tle.lean"], /M17.*D-STAR/);
	}
});

test("both updater pages offer a BLE push left of the USB/serial push and carry current module versions", () => {
	const sha = (path) => createHash("sha256").update(readFileSync(new URL("../" + path, import.meta.url))).digest("hex").slice(0, 10);
	const tool = readFileSync(new URL("../static/js/tletool.js", import.meta.url), "utf8");
	const toolHash = sha("static/js/tletool.js");
	assert.ok(tool.includes(`from "./codeplug/ble.js?v=${sha("static/js/codeplug/ble.js")}"`), "BLE transport import carries the current hash");
	assert.ok(tool.includes(`from "./satellite-radio.js?v=${sha("static/js/satellite-radio.js")}"`), "satellite protocol import carries the current hash");
	for (const [lang, prefix, label] of [["", "../", "Enviar a la radio por BLE"], ["en/", "../../", "Push to radio over BLE"]]) {
		const page = readFileSync(new URL("../" + lang + "satellite/index.html", import.meta.url), "utf8");
		const t = JSON.parse(page.match(/id="i18n">([^<]+)<\/script>/)[1]);
		const ble = page.indexOf(`<button class="btn" type="button" id="satellite-tle-push-ble" disabled>${label}</button>`);
		const usb = page.indexOf('id="satellite-tle-push" disabled>');
		assert.ok(ble > 0 && usb > ble, "the BLE push button sits immediately left of the USB/serial push button");
		assert.match(page, /id="satellite-tle-push-ble" disabled>[^<]+<\/button>\s*<button class="btn" type="button" id="satellite-tle-push"/);
		assert.ok(page.includes(`${prefix}static/js/tletool.js?v=${toolHash}`), "the page loads the current tletool.js");
		for (const key of ["tools.satellite.push_ble", "tools.satellite.status.radio_connecting_ble",
			"tools.satellite.status.radio_not_found_ble", "tools.satellite.status.ble_adapter",
			"tools.satellite.status.ble_denied", "tools.satellite.status.ble_lost", "tools.satellite.status.ble_nodebug",
			"tools.satellite.status.ble_no_device", "tools.satellite.status.ble_no_answer",
			"tools.satellite.status.ble_unsupported", "flash.err.no_bluetooth"])
			assert.ok(t[key]?.trim(), `${lang || "es/"} satellite page has ${key}`);
		assert.ok(t["tools.satellite.push_ble"].includes("BLE"));
	}
	// The BLE push reuses the codeplug BLE transport and probe, and closes the stream when done.
	for (const pattern of [
		/import \{ BleStream, bleSupported, probeBle \} from "\.\/codeplug\/ble\.js\?v=[a-f0-9]{10}";/,
		/document\.getElementById\("satellite-tle-push-ble"\)/,
		/pushBleButton\.addEventListener\("click"/,
		/if \(!bleSupported\(\)\) throw new Error\(t\("flash\.err\.no_bluetooth"\)\);/,
		/stream = await BleStream\.request\(\);/,
		/const radio = await probeBle\(link\);/,
		/if \(!radio \&\& \["NetworkError", "InvalidStateError"\]\.includes\(link\.probeError\?\.name\)\) throw link\.probeError;/,
		/error\?\.name === "NetworkError" \|\| error\?\.name === "InvalidStateError"\) return "tools\.satellite\.status\.ble_lost";/,
		/if \(!radio && \/\^BLE: \(\?:area 9 structure invalid\|unsupported radio type\)\/\.test\(link\.probeError\?\.message \|\| ""\)\)\s*\n\s*throw new Error\(t\("tools\.satellite\.status\.ble_unsupported"\)\);/,
		/if \(!radio\) throw new Error\(t\("tools\.satellite\.status\.radio_not_found_ble"\)\);/,
		/if \(radio\.debugLink === false\) throw new Error\(t\("tools\.satellite\.status\.ble_nodebug"\)\);/,
		/if \(error\?\.name === "NotFoundError"\) return "tools\.satellite\.status\.ble_no_device";/,
		/Link, LinkError, SerialStream, RFOUNDRY_USB, browserErrorKey, probe, serialApi, serialSupported,/,
		/if \(error instanceof LinkError && \/\^no answer\\b\/\.test\(error\.message\)\) return "tools\.satellite\.status\.ble_no_answer";/,
		/await pushSatelliteBundle\(link, bundle, setPushProgress, radio\);/,
		/if \(stream\) \{\s*try \{ await stream\.close\(\); \} catch \{ \/\* already gone \*\/ \}\s*\}/,
	])
		assert.match(tool, pattern);
});

test("Full v7 pushes TLE blocks, commits and verifies both readbacks", async () => {
	const steps = [];
	const ops = [];
	const data = [];
	let profiles;
	const link = simulatedLink((payload) => {
		ops.push(payload[0]);
		const request = Buffer.from(payload);
		switch (payload[0]) {
		case 0: return [0, 7, 10, 0, 0, 0];
		case 9: return [0, 42, 0];
		case 3: {
			assert.equal(request.readUInt16LE(1), 42);
			assert.equal(request.readUInt16LE(3), data.length);
			assert.ok(payload.length <= 64);
			data.push(...payload.slice(5));
			const offset = Buffer.alloc(2);
			offset.writeUInt16LE(data.length);
			return [0, ...offset];
		}
		case 12:
			assert.deepEqual([...payload.slice(1, 6)], [42, 0, 1, 0, 1]);
			profiles = payload.slice(6);
			return [0];
		case 4:
			assert.equal(Buffer.from(data).readUInt32LE(), 25544);
			assert.equal(profiles.length, 14);
			return [0];
		case 1: {
			const list = Buffer.alloc(8);
			list.writeUInt32LE(25544, 0);
			list.writeUInt32LE(1794986093, 4); // TLE epoch 26322.30200954, whole UTC seconds
			return [0, 1, ...list];
		}
		case 11: return [0, 1, ...profiles];
		default: assert.fail("unexpected command");
		}
	});
	await pushSatelliteBundle(link, bundle, (step) => steps.push(step), full);
	assert.deepEqual(ops, [0, 9, 3, 3, 3, 12, 4, 1, 11]);
	assert.deepEqual(steps, ["writing", "committing", "verifying", "done"]);
});

// A transparent BLE adapter wired to a DM-32UV: the CPS area 9 read, DebugLink VERSION/INFO_CHIP and the 0x26
// satellite commands all arrive as plain UART bytes, with the link framed the same way as over a cable.
function simulatedBleRadio(features, radioType = 6, tle = true) {
	const data = [];
	let profiles;
	const stream = {
		transport: "bluetooth", isBleAdapter: true, buf: new Uint8Array(0), lost: false, fault: null,
		received: 0, first: new Uint8Array(0),
		clear() { this.buf = new Uint8Array(0); },
		take(n) { const out = this.buf.slice(0, n); this.buf = this.buf.slice(n); return out; },
		reply(bytes) {
			const next = new Uint8Array(this.buf.length + bytes.length);
			next.set(this.buf);
			next.set(bytes, this.buf.length);
			this.buf = next;
			this.received += bytes.length;
		},
		async write(bytes) {
			if (bytes[0] === 0x52) {
				assert.deepEqual([...bytes], [0x52, 9, 0, 0, 0, 0, 0, 46]);
				const info = new Uint8Array(46);
				info[0] = 3;	// structVersion
				info[4] = radioType;	// radioType: 6 is DM-32UV
				info.set(new TextEncoder().encode("7b872bbf"), 8);
				info.set(new TextEncoder().encode("20261227120000"), 24);
				info[40] = 24;	// 16 MB flash
				this.reply(Uint8Array.from([0x52, 0, 46, ...info]));
				return;
			}
			const [{ cmd, seq, payload }] = parseFrames(bytes);
			const answer = (body) => this.reply(frame(cmd | 0x80, seq, Uint8Array.from([0, ...body])));
			if (cmd === CMD.VERSION) {
				answer([...new TextEncoder().encode(`board=DM-32UV\nfeatures=${features}\noff=\ngit=7b872bbf\n`)]);
				return;
			}
			if (cmd === CMD.INFO_CHIP) {
				answer(new Array(28).fill(0));
				return;
			}
			assert.equal(cmd, 0x26);
			switch (payload[0]) {
			case 0:	// INFO: protocol 7, 10 slots; status 4: satellite service unavailable
				if (!tle) { this.reply(frame(cmd | 0x80, seq, Uint8Array.from([4]))); return; }
				answer([7, 10, 0, 0, 0]);
				return;
			case 9: answer([42, 0]); return;	// REPLACE_BEGIN: transaction 42
			case 3: {
				assert.ok(payload.length <= 64);
				data.push(...payload.slice(5));
				answer([data.length & 0xFF, data.length >> 8]);
				return;
			}
			case 12:
				assert.deepEqual([...payload.slice(1, 6)], [42, 0, 1, 0, 1]);
				profiles = payload.slice(6);
				answer([]);
				return;
			case 4:
				assert.equal(Buffer.from(data).readUInt32LE(), 25544);
				assert.equal(profiles.length, 14);
				answer([]);
				return;
			case 1: {
				const list = Buffer.alloc(8);
				list.writeUInt32LE(25544, 0);
				list.writeUInt32LE(1794986093, 4);
				answer([1, ...list]);
				return;
			}
			case 11: answer([1, ...profiles]); return;
			default: assert.fail(`unexpected satellite op ${payload[0]}`);
			}
		},
	};
	return stream;
}

test("a BLE radio probes over area 9 and DebugLink, then takes the same TLE push as USB/serial", async () => {
	const stream = simulatedBleRadio("FM,DMR,SATELLITE_TLE,CPS_FAST,DEBUGLINK");
	const link = new Link(stream, { timeout: 1000 });
	const radio = await probeBle(link);
	assert.equal(radio.board, "DM-32UV");
	assert.equal(radio.debugLink, true);
	assert.ok(radio.features.split(",").includes("SATELLITE_TLE"));
	const steps = [];
	await pushSatelliteBundle(link, bundle, (step) => steps.push(step), radio);
	assert.deepEqual(steps, ["writing", "committing", "verifying", "done"]);
});

test("a BLE radio with an unregistered area 9 model keeps the probe reason the page explains", async () => {
	const link = new Link(simulatedBleRadio("FM,DMR,SATELLITE_TLE", 7), { timeout: 1000 });
	assert.equal(await probeBle(link), null);
	assert.match(link.probeError?.message || "", /^BLE: (?:area 9 structure invalid|unsupported radio type)/);
	const tool = readFileSync(new URL("../static/js/tletool.js", import.meta.url), "utf8");
	assert.match(tool, /\^BLE: \(\?:area 9 structure invalid\|unsupported radio type\)/);
});

test("a BLE probe whose VERSION omits the feature list keeps the DM-32UV firmware diagnosis", async () => {
	const link = new Link(simulatedBleRadio("", 6, false), { timeout: 1000 });
	const radio = await probeBle(link);
	assert.ok(radio.features.split(",").includes("SATELLITE_TLE"), "the built-in DM-32UV table lists SATELLITE_TLE");
	assert.equal(radio.version.features, "", "but the radio itself reported no features");
	await assert.rejects(pushSatelliteBundle(link, bundle, undefined, radio),
		{ translationKey: "tools.satellite.status.dm32_firmware" });
});

test("the publish check waits for both push buttons on the deployed satellite pages", () => {
	const workflow = readFileSync(new URL("../.github/workflows/publish-flasher.yml", import.meta.url), "utf8");
	const start = workflow.indexOf("Verify published satellite pages");
	const end = workflow.indexOf("Verify published language catalog");
	assert.ok(start > 0 && end > start, "the workflow keeps its own satellite page verification step");
	const section = workflow.slice(start, end);
	for (const id of ["satellite-tle-push-ble", "satellite-tle-push"])
		assert.ok(section.includes(`grep -q 'id="${id}"' "$RUNNER_TEMP/satellite-check.html"`),
			`the deployed page must carry ${id}`);
});
