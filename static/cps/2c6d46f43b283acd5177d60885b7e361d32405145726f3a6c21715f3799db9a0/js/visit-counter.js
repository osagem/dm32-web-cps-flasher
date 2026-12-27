// SPDX-License-Identifier: MIT
const FLASHER_ORIGIN = "https://donttellmeimcute.github.io";
const COUNTER_API = "https://abacus.jasoncameron.dev";
const COUNTER_NAMESPACE = "donttellmeimcute-dm32-web-cps-flasher";
const TOTAL = "page-views";
const LANGUAGES = { es: "Español", en: "Inglés" };
const COUNTRY_CODES = `
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ
BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR
CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU
ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ
LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ
MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF
PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI
SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR
TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW
`.trim().split(/\s+/);
// Bucket counters let the dashboard skip countries that could not have any visits.
const BUCKETS = Array.from({ length: 12 }, (_, index) => `country-bucket-${index}`);
const bucketFor = code => BUCKETS[(code.charCodeAt(0) * 26 + code.charCodeAt(1)) % BUCKETS.length];
const UNKNOWN = "country-unknown";
const number = new Intl.NumberFormat("es-MX");

function requestCounter(operation, key) {
    return fetch(`${COUNTER_API}/${operation}/${COUNTER_NAMESPACE}/${key}`, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        keepalive: operation === "hit",
        signal: AbortSignal.timeout(5000)
    });
}

async function readCount(key) {
    const response = await requestCounter("get", key);
    const { value, error } = await response.json();
    if (response.status === 404 && error === "Key not found") return 0;
    if (response.ok && Number.isSafeInteger(value) && value >= 0) return value;
    throw new Error("Invalid counter response");
}

async function detectCountry() {
    try {
        const response = await fetch("https://api.country.is/", {
            credentials: "omit",
            referrerPolicy: "no-referrer",
            cache: "no-store",
            signal: AbortSignal.timeout(2500)
        });
        if (response.ok) {
            const { country } = await response.json();
            if (COUNTRY_CODES.includes(country)) return country;
        }
    } catch {
        // Connectivity and privacy filters can prevent country detection.
    }
    return null;
}

async function countCountry() {
    const country = await detectCountry();
    if (!country) {
        await requestCounter("hit", UNKNOWN);
        return;
    }
    const bucket = await requestCounter("hit", bucketFor(country));
    if (bucket.ok) await requestCounter("hit", `country-${country}`);
}

function countVisit() {
    const language = document.documentElement.lang;
    requestCounter("hit", TOTAL).catch(() => {});
    if (Object.hasOwn(LANGUAGES, language)) requestCounter("hit", `language-${language}`).catch(() => {});
    countCountry().catch(() => {});
}

function showRows(body, rows) {
    body.replaceChildren(...rows.map(([label, value]) => {
        const row = document.createElement("tr");
        const name = document.createElement("th");
        name.scope = "row";
        name.textContent = label;
        const count = document.createElement("td");
        count.textContent = value === null ? "—" : number.format(value);
        row.append(name, count);
        return row;
    }));
}

async function readCounters(keys) {
    const values = await Promise.all(keys.map(key => readCount(key).catch(() => null)));
    return new Map(keys.map((key, index) => [key, values[index]]));
}

async function showStats(output) {
    const languageBody = document.getElementById("visit-languages");
    const countryBody = document.getElementById("visit-countries");
    const countryStatus = document.getElementById("visit-country-status");
    const overviewKeys = [TOTAL, ...Object.keys(LANGUAGES).map(lang => `language-${lang}`), UNKNOWN, ...BUCKETS];
    const overview = await readCounters(overviewKeys);
    const total = overview.get(TOTAL);
    output.textContent = total === null ? "Total no disponible" : number.format(total);
    showRows(languageBody, Object.entries(LANGUAGES).map(([lang, label]) => [label, overview.get(`language-${lang}`)]));

    const names = new Intl.DisplayNames(["es-MX"], { type: "region" });
    const pending = COUNTRY_CODES.filter(code => overview.get(bucketFor(code)) > 0);
    const countries = [];
    const unknown = overview.get(UNKNOWN);
    let incomplete = unknown === null || BUCKETS.some(key => overview.get(key) === null);
    const renderCountries = () => {
        countries.sort(([a, n], [b, m]) => m - n || a.localeCompare(b, "es-MX"));
        showRows(countryBody, unknown > 0 ? [...countries, ["Sin identificar", unknown]] : countries);
    };
    renderCountries();

    // Abacus allows 30 requests per address every 10 seconds. Leave room for visits on the same connection.
    const batchLimit = 26;
    let available = batchLimit - overviewKeys.length;
    let lastBatch = Date.now();
    while (pending.length) {
        if (available === 0) {
            await new Promise(resolve => setTimeout(resolve, Math.max(0, 10250 - (Date.now() - lastBatch))));
            available = batchLimit;
        }
        const batch = pending.splice(0, available);
        available -= batch.length;
        const counts = await readCounters(batch.map(code => `country-${code}`));
        lastBatch = Date.now();
        for (const code of batch) {
            const value = counts.get(`country-${code}`);
            if (value === null) incomplete = true;
            if (value > 0) countries.push([names.of(code), value]);
        }
        renderCountries();
    }
    countryStatus.textContent = incomplete ? "Datos de país incompletos. Recarga la página para volver a consultar."
        : !countries.length && !unknown ? "Aún no hay visitas desglosadas por país." : "";
}

const output = document.getElementById("visit-total");
if (output) {
    showStats(output).catch(() => {
        document.getElementById("visit-country-status").textContent = "No se pudieron cargar las estadísticas.";
    });
} else if (location.origin === FLASHER_ORIGIN && document.body.classList.contains("page-flash")) {
    if (document.prerendering) {
        document.addEventListener("prerenderingchange", countVisit, { once: true });
    } else {
        countVisit();
    }
}
