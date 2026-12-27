// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The RadioFoundry Authors
// Copyright (c) 2026 lyra XE1POC (changes)
// The registry of channel kinds and system types (docs/spec/channel-modes.md 4) in the Codeplug Editor: the same rows
// as core/codeplug/codeplug_modes.h and the spec's tables (tools/check_modes.py checks all three). Each row names its
// mode module, which knows the kind's or the type's bytes and fields; the generic layer (channelmodes.js) and the
// pages know none. A row's feature is the firmware feature (the radio's probe) that runs it: with a radio connected, a
// mode is offered for a new channel only when the radio reports it or the codeplug already holds it; with none, every
// mode is offered (validation warns once a radio that lacks one connects).

import { t3Kind, t3System } from "./mode_t3.js";
import { p25Kind, p25TrunkKind, p25System } from "./mode_p25.js";
import { nxdnKind, nxdnScramblerKind } from "./mode_nxdn.js";
import { amKind } from "./mode_am.js";
import { ysfKind } from "./mode_ysf.js";

import { m17Kind } from "./mode_m17.js";
import { dstarKind } from "./mode_dstar.js";

// id, the C token, the short name the radio shows, the feature that runs it, its module
const tetraKind = (id, token, short) => ({
	id, token, short, feature: "TETRA",
	module: { ...amKind, id, feature: "TETRA", receiveOnly: true },
});

export const KINDS = [
	{ id: 11, token: "AUTO", short: "AUTO", feature: "AUTO_DIGITAL", module: { ...amKind, id: 11, feature: "AUTO_DIGITAL" } },
	{ id: 1, token: "DMR_TRUNK", short: "T3", feature: "DMR_TRUNK", module: t3Kind },
	{ id: 2, token: "P25", short: "P25", feature: "P25", module: p25Kind },
	{ id: 3, token: "P25_TRUNK", short: "P25T", feature: "P25_TRUNK", module: p25TrunkKind },
	{ id: 4, token: "NXDN", short: "NXDN", feature: "NXDN", module: nxdnKind },
	{ id: 5, token: "AM", short: "AM", feature: "AM_RX", module: amKind },
	{ id: 10, token: "DPMR", short: "dPMR", feature: "DPMR", module: { ...amKind, id: 10, feature: "DPMR" } },
	{ id: 6, token: "YSF", short: "YSF", feature: "YSF", module: ysfKind },
	{ id: 7, token: "M17", short: "M17", feature: "M17", module: m17Kind },
	{ id: 8, token: "NXDN_SCRAMBLER", short: "NXDN-S", feature: "NXDN_SCRAMBLER", module: nxdnScramblerKind },
	tetraKind(12, "TETRA_TMO", "TETRA TMO"),
	tetraKind(13, "TETRA_DMO", "TETRA DMO"),
	{ id: 9, token: "DSTAR", short: "D-STAR", feature: "DSTAR", module: dstarKind },
];

export const SYSTEM_TYPES = [
	{ id: 1, token: "DMR_TRUNK", short: "T3", feature: "DMR_TRUNK", module: t3System },
	{ id: 3, token: "P25_TRUNK", short: "P25T", feature: "P25_TRUNK", module: p25System },
];

export const kindRow = (id) => KINDS.find((k) => k.id === id) ?? null;
export const typeRow = (id) => SYSTEM_TYPES.find((k) => k.id === id) ?? null;
// The short name shown for a kind or a type: "?" for an id this editor doesn't know
export const kindName = (id) => kindRow(id)?.short ?? "?";
export const typeName = (id) => typeRow(id)?.short ?? "?";

const featureList = (features) => (features == null ? [] : Array.isArray(features) ? features : String(features).split(","));

// The kinds a new channel may take: those the radio's features name, and those the codeplug already has. Null features
// (no radio): all of them
export function offeredKinds(m, features) {
	if (features == null) return KINDS.slice();
	const have = featureList(features);
	return KINDS.filter((k) => have.includes(k.feature) || m.channels.some((c) => c.kind === k.id));
}

// The system types a new system may take, the same way
export function offeredTypes(m, features) {
	if (features == null) return SYSTEM_TYPES.slice();
	const have = featureList(features);
	const kinds = offeredKinds(m, features);
	return SYSTEM_TYPES.filter((s) => have.includes(s.feature) || kinds.some((k) => k.module.systemType === s.id) ||
		(m.systems ?? []).some((x) => x.type === s.id));
}

// Whether a radio with these features runs a kind (null features: no radio to ask)
export const radioRuns = (features, id) => features == null || featureList(features).includes(kindRow(id)?.feature);
