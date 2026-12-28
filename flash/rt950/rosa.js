// SPDX-License-Identifier: GPL-3.0-or-later
// RT-950 Pro 1.50e. File import follows Hertzz58's tools/encrypt_btf.py.
// This adapter reads only the Si4732 records in recognized owner-provided
// updates. No OEM patch, user files, credentials or profile are distributed.
import { fromArchive, URL_ETSI, BODY } from "../../static/js/flasher/tetratables.js?v=2f46118023";
export { URL_ETSI };

const baseUrl = new URL('./rosa/1.50e/', import.meta.url);
const ssbDigest = '343076b9e4726056e8db469834f2610e5683095bf19b41674eb5d5bf0fa3dc9f';
const patchLength = 15832;

// Each translation links at different offsets. Keep its BTF, sources and layout together.
const editions = {
  es: {
    prefix: '', name: 'RT950-Pro-Rosa-1.50e.btf', source: 'Fuentes-Rosa-1.50e.zip',
    slot: 504716, finalSize: 533504, webSize: 517120, layoutSize: 337281,
    webTables: 493228, ssbTables: 493244,
    webDigest: '8e643f2eac628ecc274372665de8228ddcef841c99e12d4ef16a6779bda466da',
    layoutDigest: '969f6ba34bf9b0362983b415eaea3e9d582dc88ef0e2253b22f35b5cfcec4d40',
    finalDigest: '453a8104abdcc509ecc54396fd047f6307264c391d87083567aa19273173f635',
    voiceWeb: 'fd94b70d0ed44705757860d3b53e48c0b8a927531bcbdae6d0370046f49540a2',
    voiceSSB: '14984d047546b784c7aa4921fc351888252e88fb07a4b00e9e178d0b9d7df74a',
  },
  en: {
    prefix: 'en/', name: 'RT950-Pro-Rosa-1.50e-en.btf', source: 'Fuentes-Rosa-1.50e.zip',
    slot: 503536, finalSize: 532480, webSize: 516096, layoutSize: 325181,
    webTables: 492056, ssbTables: 492064,
    webDigest: 'db5a5b5e2f1530d57a19e4cb5330fe1bee93f9a66f3392b1724d8a2fc461ac49',
    layoutDigest: 'bde2437d0310f8fe55a0102fbe55ccc73529d44b090e0998c20bb03bc7e1136a',
    finalDigest: '924c6d108528c0e001421c2a2382ca16f6b00d2df9d9695b3ed43ed581490ea4',
    voiceWeb: '6cda464275369071f01075bd3596485aa82a062b764ede82e332efdc1a310f03',
    voiceSSB: '527dc490d5b32a638dbd3954ad634850d8018968118592b5125386c8513d9592',
  },
};

function edition(language) {
  if (!Object.hasOwn(editions, language)) throw new Error('Unknown Rosa language');
  return editions[language];
}

export function sourceURL(language) {
  const { source } = edition(language);
  return new URL('../' + source, baseUrl);
}

// Offsets in the logical firmware, checked against the original reader.
// A matching file name or a model string alone is never sufficient.
const updates = new Map([
  ['fc8f7c2b60d58a21505dea88bf6e2a637e5147e67236f2efc738a528fd5ad640', 166848], // 0.15
  ['aacca8fd2024c58f3d76b25f3c5d9748b7dce81dc41a8eb35510691913519757', 168680], // 0.18
  ['faece86cbbde21e87f1671e5d873c8bd4827713ce4f9e96df500a757df070e06', 171584], // 0.21
  ['33109a62b4c803800a0aef2ea81df246c274838fb46d41ea90111c9f9ade227e', 166048], // 0.27
]);

async function digest(data) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
}

function invalid(es, en) {
  throw new Error(document.documentElement.lang === 'es' ? es : en);
}

async function asset(name, size, expected) {
  // The URL never depends on the user file or any value read from the radio.
  // Each edition uses the same path. Keep prior service-worker entries separate,
  // including the .ssb-layout file that the installed PWA may read cache-first.
  const url = new URL(name, baseUrl);
  url.searchParams.set('sha256', expected);
  const response = await fetch(url, {
    credentials: 'omit', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) invalid('No se pudo descargar Rosa 1.50e.', 'Rosa 1.50e download failed.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== size || await digest(bytes) !== expected)
    invalid('La descarga no coincide con la versión verificada.', 'Release integrity check failed.');
  return bytes;
}

const web = new Map();
export async function webImage(language = 'es') {
  const { prefix, name, webSize, webDigest } = edition(language);
  if (!web.has(language)) web.set(language, await asset(prefix + name, webSize, webDigest));
  return web.get(language).slice();
}

// The original upload is already gone. Keep only a temporary copy of the
// verified patch while the caller clears the old image and loads another.
export function copyPatch(image, language) {
  const { slot } = edition(language);
  return image.slice(slot, slot + patchLength);
}

async function ownerPatch(file) {
  const reject = () => invalid('Elige un .BTF original sin modificar de la RT-950 Pro (V0.15, V0.18, V0.21 o V0.27).',
                              'Choose an unmodified RT-950 Pro .BTF (V0.15, V0.18, V0.21 or V0.27).');
  if (!file || file.size < 1024 || file.size > 0xbd000) reject();
  const stock = new Uint8Array(await file.arrayBuffer());
  const patch = new Uint8Array(patchLength);
  try {
    const offset = updates.get(await digest(stock));
    if (offset === undefined || new TextDecoder().decode(stock.subarray(992, 1004)) !== 'RT-950      ') reject();

    // Standard BTF records. The file itself supplies its format metadata.
    // Import only the known record range and leave reserved bytes as-is.
    const start = offset + 1024;
    for (let i = 0; i < patch.length; i++) {
      const at = start + i;
      const value = stock[at];
      const column = at % 16;
      const row = (at >> 4) & 7;
      const shift = column < 8 ? row : (8 - row) % 8;
      const entry = stock[1024 + column];
      const rotated = ((entry << shift) | (entry >>> (8 - shift))) & 255;
      const decoded = value ^ rotated;
      patch[i] = (value === 0 || value === 255 || decoded === 0 || decoded === 255) ? value : decoded;
    }
    return patch;
  } finally {
    stock.fill(0);
  }
}

export async function withOwnerSSB(file, language = 'es') {
  const { prefix, slot, finalSize, finalDigest, layoutSize, layoutDigest } = edition(language);
  const patch = file instanceof Uint8Array ? file : await ownerPatch(file);
  try {
    if (patch.length !== patchLength || await digest(patch) !== ssbDigest)
      invalid('No se pudo verificar el parche SSB.', 'SSB patch verification failed.');
    const base = await webImage(language);
    const layout = await asset(prefix + 'rosa.ssb-layout', layoutSize, layoutDigest);
    const view = new DataView(layout.buffer);
    const body = new Uint8Array(finalSize - patchLength).fill(255);
    // Both BTF files end on a 1 KiB block boundary. Removing the SSB
    // slot can leave a shorter body. Only discard verified 0xff padding.
    if (base.subarray(body.length).some(byte => byte !== 0xff))
      invalid('El tamaño de la imagen no es válido.', 'Invalid image size.');
    body.set(base.subarray(0, body.length));
    if (new TextDecoder().decode(layout.subarray(0, 8)) !== 'RT950R44')
      invalid('Formato de datos incorrecto.', 'Invalid layout.');
    let end = 0;
    for (let cursor = 8; cursor < layout.length;) {
      const pos = view.getUint32(cursor, true);
      const count = view.getUint16(cursor + 4, true);
      cursor += 6;
      if (!count || pos < end || pos + count > body.length || cursor + count > layout.length)
        invalid('Datos de instalación no válidos.', 'Invalid installation data.');
      body.set(layout.subarray(cursor, cursor + count), pos);
      end = pos + count;
      cursor += count;
    }
    const merged = new Uint8Array(finalSize);
    merged.set(body.subarray(0, slot));
    merged.set(patch, slot);
    merged.set(body.subarray(slot), slot + patchLength);
    if (await digest(merged) !== finalDigest) {
      merged.fill(0);
      invalid('Falló la verificación de la imagen SSB.', 'SSB image verification failed.');
    }
    return merged;
  } finally {
    patch.fill(0);
  }
}

// All boards use the same archive reader and the same ETSI codebooks.
// Keep accepting the exact block produced by tools/tetra_tables.py. Neither
// the owner's archive nor its extracted contents are sent to a server.
const tableSize = 16 + BODY;
const tableSHA256 = '8f0177e06420ccd4c50dbb9d47c6614ce6c4494789b11cd468489adba7910306';

async function voiceBlock(file) {
  const reject = () => invalid('Elige el ZIP original de ETSI (1.3.3 o 1.3.1) o un tetra_tables.bin válido.',
                              'Choose the original ETSI ZIP (1.3.3 or 1.3.1) or a valid tetra_tables.bin.');
  if (!file || !Number.isSafeInteger(file.size) || file.size < tableSize || file.size > 2 * 1024 * 1024) reject();
  const input = new Uint8Array(await file.arrayBuffer());
  let block;
  try {
    if (input.length !== file.size) reject();
    // fromArchive checks the archive SHA-256 before opening any entry.
    if (input.length === tableSize) block = input.slice();
    else {
      if (typeof DecompressionStream === 'undefined')
        invalid('Actualiza el navegador o elige un tetra_tables.bin.', 'Update your browser or choose tetra_tables.bin.');
      try { block = await fromArchive(input); }
      catch { reject(); }
    }
    if (block.length !== tableSize || await digest(block) !== tableSHA256) reject();
    return block;
  } catch (error) {
    block?.fill(0);
    throw error;
  } finally {
    input.fill(0);
  }
}

export async function withVoice(image, file, language, ssb) {
  const cfg = edition(language);
  const reject = () => invalid('Las tablas de voz no coinciden con esta imagen de Rosa.',
                              'The voice tables do not match this Rosa image.');
  const block = await voiceBlock(file);
  try {
    if (await digest(image) !== (ssb ? cfg.finalDigest : cfg.webDigest)) reject();
    const result = image.slice();
    result.set(block, ssb ? cfg.ssbTables : cfg.webTables);
    if (await digest(result) !== (ssb ? cfg.voiceSSB : cfg.voiceWeb)) {
      result.fill(0);
      reject();
    }
    return result;
  } finally {
    block.fill(0);
  }
}
