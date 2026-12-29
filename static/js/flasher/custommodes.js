// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC (changes)
// Feature checks for the DM32 firmware catalog. The site publishes DM32 main presets only (no modes-* builds).

const featureSet = (value) => new Set(Array.isArray(value) ? value : String(value ?? "").split(","));

export const SATELLITE_PRESET = "full";
export const hasSatelliteTle = (release) => featureSet(release?.features).has("SATELLITE_TLE") &&
	!featureSet(release?.off).has("SATELLITE_TLE");

export function hasDstarGaussianTx(release) {
	if (release?.board !== "dm32") return false;
	const enabled = featureSet(release.features);
	return enabled.has("DSTAR") && enabled.has("DSTAR_TX_GMSK");
}

// Keep the preset the radio already runs when it is still published; unknown or custom builds fall back to Full.
export function preferredFirmwarePreset(releases, board, installedPreset = null, installedFeatures = "") {
	const available = (releases || []).filter((release) => release.board === board);
	if (!available.length) return "full";
	const variant = (release) => release.variant || "full";
	const installed = featureSet(installedFeatures);
	if (installed.has("SATELLITE_TLE") && installedPreset !== "custom") {
		const match = available.find((release) => variant(release) === installedPreset && hasSatelliteTle(release));
		return match ? installedPreset : (available.some((release) => variant(release) === "full") ? "full" : variant(available[0]));
	}
	if (installedPreset && installedPreset !== "custom" && available.some((release) => variant(release) === installedPreset))
		return installedPreset;
	return available.some((release) => variant(release) === "full") ? "full" : variant(available[0]);
}
