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
    slot: 520968, finalSize: 549888, webSize: 533504, layoutSize: 363622,
    webTables: 509436, ssbTables: 509420,
    webDigest: '8b7a97c407e04c95a258571e25f179c4cbc6179c33d422c6e09091a63392729f',
    layoutDigest: '2b9e6c3fd36f5738b6045e89228da763b6210239d5888343c972584807f2c675',
    finalDigest: '7f0de5961091e6533ac7891486a425a2c9bf6295b32f7d427422883635d79c3b',
    voiceWeb: '8b57c12da710fb727bb84b49a673f07eeedc0d217683ec18cf927a837b4a8fbc',
    voiceSSB: '13538d441570ca2fa6c8c8a15bd1d9615e5bb74b47b98a988c5d9718c4480ba4',
  },
  en: {
    prefix: 'en/', name: 'RT950-Pro-Rosa-1.50e-en.btf', source: 'Fuentes-Rosa-1.50e.zip',
    slot: 519708, finalSize: 548864, webSize: 532480, layoutSize: 362923,
    webTables: 508168, ssbTables: 508160,
    webDigest: 'bdb8c867f395e135e82ce8ae11dcf9e7eb85119d253eebfa13a2dc1ddde4c1b5',
    layoutDigest: '2178e9fa5052b670ab2676eaf354689dd86b5219a305b3ca33edcb8fefb2f5f6',
    finalDigest: '059de4c9c49f6b1ebfdaf70bb9c2a1393538b4336f29aa039f55cb16580be875',
    voiceWeb: '15180c8de1141ff2ed0f1fb490e4126cbf991ae58a4f7fa1d6d4fc516db3d52f',
    voiceSSB: 'f28887021f45b27211036a3f50436b688868d5a63731507ec9adbf8ead17b0a7',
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
