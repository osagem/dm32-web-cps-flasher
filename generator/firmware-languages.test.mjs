// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { initialLanguage, languages, localizedRelease, matchesLanguage } from "../static/js/flasher/languages.js";
import { preferredFirmwarePreset } from "../static/js/flasher/custommodes.js";
import { verify } from "../static/js/flasher/manifest.js";

const read = path => readFileSync(new URL("../" + path, import.meta.url));
const json = path => JSON.parse(read(path));
const codes = Object.keys(languages);
const packs = json("data/firmware-languages.json");
const { releases } = json("data/releases.json");
const { radios } = json("data/radios.json");

test("the site catalog carries only DM32 presets and English and Japanese language packs", () => {
	assert.ok(releases.length > 1, "the DM32 presets stay published");
	assert.deepEqual(releases.map((r) => r.variant).sort(), ["dmr-fm", "full", "multimode", "p25-phase2"]);
	assert.ok(releases.every((r) => !r.variant.startsWith("modes-")), "modes-* presets are not published");
	assert.equal(radios.length, 1);
	assert.equal(radios[0].id, "dm32");
	assert.deepEqual(codes, ["en", "ja"]);
	for (const release of releases) {
		assert.equal(release.board, "dm32");
		const image = read(release.image);
		const manifest = json(release.manifest);
		assert.equal(manifest.variant, release.variant);
		assert.equal(manifest.version, release.version);
		assert.equal(image.length, release.size);
		assert.equal(createHash("sha256").update(image).digest("hex"), release.sha256);
		const pack = packs[release.sha256];
		assert.ok(pack, release.variant);
		assert.equal(pack.variant, release.variant);
		assert.deepEqual(Object.keys(pack.languages).sort(), [...codes].sort());
	}
	const full = releases.find((r) => r.variant === "full");
	const html = read("en/index.html").toString();
	const messages = json("generator/i18n/en.json");
	assert.ok(html.includes(messages["home.f_firmware"]), "Full heading");
	assert.ok(html.includes(messages["home.f_firmware_sync"]), "sync note");
	for (const [key, value] of Object.entries({ version: full.version, size: full.size + " B", sha256: full.sha256 }))
		assert.ok(html.includes(`id="fw-${key}">${value}<`), key);
	for (const key of ["image", "manifest"])
		assert.ok(html.includes(`id="fw-${key}" href="../${full[key]}"`), key);
	assert.ok(html.includes(`id="fw-notes" href="https://github.com/donttellmeimcute/DM32-nxdn-p25/releases/tag/v${full.version}"`));
	const flash = read("en/flash/index.html").toString();
	assert.ok(flash.includes(` · NXDN-P25-DM32 ${full.version} · <time`), "en flash stamp");
});

test("all localized English and Japanese images pass the same model, codec and memory checks as their base release", async () => {
	const fb = json("data/flash-boards.json");
	for (const base of releases) {
		const radio = radios.find(r => r.id === base.board);
		assert.ok(radio);
		const hashes = new Set();
		for (const code of codes) {
			const release = localizedRelease(base, code, packs, "../");
			assert.ok(release, [base.board, base.variant, code].join(" "));
			const m = json(release.manifest);
			const bytes = new Uint8Array(read(release.image));
			assert.equal(m.image.sha256, release.sha256);
			assert.equal(m.variant, base.variant);
			assert.equal(m.version, base.version);
			assert.ok(matchesLanguage(m, release));
			assert.equal(matchesLanguage({ ...m, language: "other" }, release), false);
			assert.equal(matchesLanguage({ ...m, base_sha256: "wrong" }, release), false);
			await verify(m, bytes, fb, radio.flash.board, radio.flash.fixed_options);
			hashes.add(release.sha256);
		}
		assert.equal(hashes.size, codes.length);
	}
});

test("the update flow keeps a published installed preset and falls back to Full", () => {
	assert.equal(preferredFirmwarePreset(releases, "dm32"), "full");
	for (const variant of ["full", "p25-phase2", "dmr-fm", "multimode"])
		assert.equal(preferredFirmwarePreset(releases, "dm32", variant), variant);
	assert.equal(preferredFirmwarePreset(releases, "dm32", "custom"), "full");
	assert.equal(preferredFirmwarePreset(releases, "dm32", "modes-cw"), "full");
});

test("no implicit fallback on missing packs or changed source releases", () => {
	const base = releases.find(r => r.board === "dm32");
	assert.equal(initialLanguage("es", "ja"), "ja");
	assert.equal(initialLanguage("xx", "ja"), "ja");
	assert.equal(initialLanguage("xx"), "en");
	for (const code of codes) {
		assert.equal(localizedRelease(base, code, {}), undefined);
		for (const key of ["version", "board", "sha256", "variant"])
			assert.equal(localizedRelease({ ...base, [key]: "other" }, code, packs), undefined);
	}
	for (const code of ["es", "ru", "ko"])
		assert.equal(localizedRelease(base, code, packs), undefined);
});

test("the English flasher page lists the DM32 presets and no other radio", () => {
	const html = read("en/flash/index.html").toString();
	const strings = JSON.parse(html.match(/id="i18n">(.*?)<\/script>/)[1]);
	assert.ok(html.includes('<html lang="en"'));
	assert.equal(strings["flash.preset.full"], "Full");
	for (const key of Object.keys(strings)) {
		assert.doesNotMatch(key, /flash\.preset\.(network|custom|modules|instructions)|flash\.module\./);
	}
	assert.doesNotMatch(html, /DM-36|DM-1701|MD-9600|MD-UV390|DB25|RT-950|RT-1000|IC-705|TETRA|p25p2/);
});
