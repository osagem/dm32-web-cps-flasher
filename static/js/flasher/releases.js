// SPDX-License-Identifier: MIT

import { languages, validLanguageImage } from "./languages.js?v=7344243ff8";

// The site's own catalog is authoritative: every DM32 preset and language pack it lists is served locally.
function catalogRoots(root) {
	return [root];
}

async function readCatalog(root, name, fresh) {
	const query = fresh ? `?check=${Date.now()}` : "";
	const res = await fetch(`${root}data/${name}${query}`, {
		cache: "no-cache",
		signal: AbortSignal.timeout(4500),
	});
	if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
	return res.json();
}

export async function loadReleaseCatalog(root, fresh = false) {
	const releases = [];
	for (const releaseRoot of catalogRoots(root)) {
		const { releases: rows } = await readCatalog(releaseRoot, "releases.json", fresh);
		if (!Array.isArray(rows)) throw new Error("Invalid firmware catalog");
		releases.push(...rows.map((preset) => ({ ...preset, releaseRoot })));
	}
	if (!releases.length) throw new Error("Empty firmware catalog");
	return releases;
}

// An index and its binaries must travel together, including during a Pages deployment.
// Only reuse a pack for the exact same base digest, board, preset and version.
export async function loadFirmwareCatalog(root, fresh = false, previous = {}) {
	const roots = catalogRoots(root);
	const [releases, ...sources] = await Promise.all([
		loadReleaseCatalog(root, fresh),
		...roots.map(async (source) => [source, await readCatalog(source, "firmware-languages.json", fresh).catch(() => null)]),
	]);
	const indexes = new Map(sources);
	const languageImages = {};
	for (const base of releases) {
		const hash = base.sha256;
		const matches = (pack) => pack?.languages && pack.board === base.board &&
			pack.variant === (base.variant || "full") && pack.version === base.version;
		// Pages may have only part of a pack during deployment. Resolve each
		// language independently and keep the origin of those exact bytes.
		const candidates = [base.releaseRoot, ...roots.filter((r) => r !== base.releaseRoot)]
			.map((source) => ({ source, pack: indexes.get(source)?.[hash] }))
			.filter(({ pack }) => matches(pack));
		const cached = previous[hash];
		const images = {}, origins = {};
		for (const code of Object.keys(languages)) {
			const hit = candidates.find(({ pack }) => validLanguageImage(pack.languages[code]));
			if (hit) {
				images[code] = hit.pack.languages[code];
				origins[code] = hit.source;
			} else if (matches(cached) && validLanguageImage(cached.languages[code])) {
				images[code] = cached.languages[code];
				origins[code] = cached.origins?.[code] ?? cached.releaseRoot;
			}
		}
		if (Object.keys(images).length) languageImages[hash] = {
			board: base.board, variant: base.variant || "full", version: base.version, languages: images, origins,
		};
	}
	return { releases, languageImages };
}
