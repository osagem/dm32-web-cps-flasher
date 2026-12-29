// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC

// RFCPS v1 uses a fixed header with a 16-byte salt and 12-byte IV. The header is authenticated with the image.
const magic = new TextEncoder().encode("RFCPS\x01");
const saltEnd = magic.length + 16;
const headerSize = saltEnd + 12;
const tagSize = 16;

export function isProtectedBackup(bytes) {
	return bytes.length > headerSize + tagSize && magic.every((value, i) => bytes[i] === value);
}

async function keyFor(header, passphrase, usage) {
	const password = new TextEncoder().encode(passphrase);
	let material;
	try {
		material = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveKey"]);
	} finally {
		password.fill(0);
	}
	return crypto.subtle.deriveKey({ name: "PBKDF2", salt: header.subarray(magic.length, saltEnd),
		iterations: 600000, hash: "SHA-256" }, material, { name: "AES-GCM", length: 256 }, false, [usage]);
}

function cipherParams(header) {
	return { name: "AES-GCM", iv: header.subarray(saltEnd), additionalData: header, tagLength: 128 };
}

export async function encryptBackup(image, passphrase) {
	if (!passphrase || !image.length) throw new Error("Missing image or passphrase");
	const header = new Uint8Array(headerSize);
	header.set(magic);
	crypto.getRandomValues(header.subarray(magic.length));
	const key = await keyFor(header, passphrase, "encrypt");
	const encrypted = new Uint8Array(await crypto.subtle.encrypt(cipherParams(header), key, image));
	const output = new Uint8Array(headerSize + encrypted.length);
	output.set(header);
	output.set(encrypted, headerSize);
	return output;
}

export async function decryptBackup(bytes, passphrase) {
	if (!passphrase || !isProtectedBackup(bytes)) throw new Error("Invalid backup or missing passphrase");
	const header = bytes.subarray(0, headerSize);
	const key = await keyFor(header, passphrase, "decrypt");
	return new Uint8Array(await crypto.subtle.decrypt(cipherParams(header), key, bytes.subarray(headerSize)));
}
