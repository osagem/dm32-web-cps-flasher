// SPDX-License-Identifier: MIT
export const languages = Object.freeze({
	en: "English", ja: "日本語",
});

export function initialLanguage(page, installed) {
	return [installed, page, "en"].find((code) => Object.hasOwn(languages, code));
}

export function validLanguageImage(image) {
	return Number.isSafeInteger(image?.size) && image.size > 0 && /^[a-f0-9]{64}$/.test(image.sha256);
}

// Language images are built against one exact upstream release.
export function localizedRelease(base, code, index, root) {
	if (!base || !code || code === "original") return base;
	if (!Object.hasOwn(languages, code)) return undefined;
	const pack = index?.[base.sha256];
	const image = pack?.languages?.[code];
	if (!validLanguageImage(image) || pack.board !== base.board || pack.variant !== (base.variant || "full") ||
		pack.version !== base.version) return undefined;
	const folder = `firmware/languages/${pack.board}/${pack.variant}/${code}/`;
	return { ...base, language: code, baseSha256: base.sha256, releaseRoot: pack.origins?.[code] ?? pack.releaseRoot ?? root,
		name: `${base.name || base.version} · ${languages[code]}`, size: image.size, sha256: image.sha256,
		manifest: folder + "manifest.json", image: folder + `${pack.board}-${pack.variant}-${code}.bin` };
}

export function matchesLanguage(manifest, release) {
	return manifest.language === release.language && manifest.base_sha256 === release.baseSha256 &&
		manifest.image?.size === release.size && manifest.image?.file === release.image.split("/").at(-1) &&
		manifest.codec?.included === false;
}
