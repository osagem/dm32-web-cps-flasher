// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC (changes)
// Feature checks for the DM32 firmware catalog. The site publishes only the DM32 Full image.

const featureSet = (value) => new Set(Array.isArray(value) ? value : String(value ?? "").split(","));

export const SATELLITE_PRESET = "full";
export const hasSatelliteTle = (release) => featureSet(release?.features).has("SATELLITE_TLE") &&
	!featureSet(release?.off).has("SATELLITE_TLE");

export function hasDstarGaussianTx(release) {
	if (release?.board !== "dm32") return false;
	const enabled = featureSet(release.features);
	return enabled.has("DSTAR") && enabled.has("DSTAR_TX_GMSK");
}

// Every published DM32 image is Full.
export function preferredFirmwarePreset(releases) {
	return releases?.some((release) => release.board === "dm32") ? "full" : "full";
}
