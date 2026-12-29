// SPDX-License-Identifier: MIT
// The public endpoint returns display names only. Keep rendering independent of radio operations.
const panel = document.querySelector("[data-kofi-supporters]");

async function showSupporters(panel) {
    const response = await fetch("https://dm32-kofi-supporters.rkurogata.workers.dev/supporters", {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return;
    const { supporters } = await response.json();
    if (!Array.isArray(supporters)) return;

    const names = new Set();
    for (const value of supporters) {
        if (typeof value !== "string") continue;
        const name = value.trim();
        if (name) names.add(name);
    }
    if (!names.size) return;

    const list = panel.querySelector("ul");
    for (const name of [...names].sort(new Intl.Collator(document.documentElement.lang).compare)) {
        const item = document.createElement("li");
        const label = document.createElement("bdi");
        label.textContent = name;
        item.append(label);
        list.append(item);
    }
    panel.hidden = false;
}

// The public feed allows only the upstream site origin; elsewhere (a fork) the panel
// stays hidden instead of logging a CORS error on every page load.
const FEED_ORIGIN = "https://donttellmeimcute.github.io";
if (panel && globalThis.location?.origin === FEED_ORIGIN) {
    // Offline use and an unavailable feed leave the support links and flasher usable.
    showSupporters(panel).catch(() => {});
}
