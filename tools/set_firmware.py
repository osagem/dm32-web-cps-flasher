#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 lyra XE1POC
"""Point the site at one or more DM-32UV firmware images. Takes rfoundry-release/1 manifests (made by
tools/release.py in the firmware tree, each image next to its manifest), copies them into firmware/dm32/ (removing the
old files) and rewrites data/releases.json, the list the flasher installs from, and firmware/dm32/SHA256SUMS.

    python tools/set_firmware.py path/to/rfoundry-dm32-<variant>-<version>.json [variant.json ...]

Refuses a manifest for another radio, one that says it includes the codec, an image that doesn't match it, and an
image that would reach the codec's flash window: this repository must never carry the AMBE codec.
"""
import datetime
import hashlib
import html
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(ROOT, "firmware", "dm32")
PAGES = ("en/index.html", "en/404.html", "en/flash/index.html", "en/codeplug/index.html")
VARIANT = re.compile(r"[a-z0-9][a-z0-9-]*")


def read_release(man_path):
	with open(man_path, encoding="utf-8") as f:
		m = json.load(f)
	if m.get("format") != "rfoundry-release/1" or m.get("board") != "dm32":
		sys.exit("not a DM-32 rfoundry-release/1 manifest")
	variant = m.get("variant", "full")
	if not isinstance(variant, str) or not VARIANT.fullmatch(variant):
		sys.exit("invalid DM32 firmware variant: %r" % (variant,))
	name = m["image"]["file"]
	with open(os.path.join(os.path.dirname(os.path.abspath(man_path)), name), "rb") as f:
		image = f.read()
	sha = hashlib.sha256(image).hexdigest()
	if len(image) != m["image"]["size"] or sha != m["image"]["sha256"]:
		sys.exit("%s doesn't match its manifest" % name)
	end = int(m["ranges"][0]["addr"], 16) + len(image)
	if m["codec"]["included"] or "codec" in name or any(end > int(w["addr"], 16) for w in m["codec"]["windows"]):
		sys.exit("refused: %s would carry or reach the codec" % name)
	base = name[:-len(".bin")]
	# The same entry shape as site/rfoundrysite/build.py release_list().
	entry = {"board": "dm32", "variant": variant, "version": m["version"], "name": "NXDN-P25-DM32 " + m["version"], "git": m.get("git"),
		 "git_time": m.get("git_time"), "features": m.get("features", ""), "off": m.get("off"),
		 "image": "firmware/dm32/" + name, "manifest": "firmware/dm32/%s.json" % base,
		 "size": len(image), "sha256": sha}
	return entry, m, image


def variant_rank(entry):
	variant = entry["variant"]
	if variant == "full":
		return (0, variant)
	if variant == "p25-phase2":
		return (1, variant)
	if variant == "dmr-fm":
		return (2, variant)
	if variant.startswith("modes-"):
		return (3, variant)
	return (4, variant)


def main(man_paths):
	if not man_paths:
		sys.exit("expected at least one DM32 firmware manifest")
	releases = [read_release(path) for path in man_paths]
	# The reduced modes-* presets are not published on this site.
	releases = [item for item in releases if not item[0]["variant"].startswith("modes-")]
	if not releases:
		sys.exit("no published DM32 firmware variants in the given manifests")
	variants = [entry["variant"] for entry, _, _ in releases]
	if len(set(variants)) != len(variants):
		sys.exit("duplicate DM32 firmware variant")
	releases.sort(key=lambda item: variant_rank(item[0]))
	keep = set()
	for entry, _, _ in releases:
		keep.add(os.path.basename(entry["image"]))
		keep.add(os.path.basename(entry["manifest"]))
	for old in os.listdir(DIR):
		if old.startswith("rfoundry-dm32-") and old not in keep:
			os.remove(os.path.join(DIR, old))
	sums = []
	for entry, manifest, image in releases:
		name = os.path.basename(entry["image"])
		manifest_name = os.path.basename(entry["manifest"])
		with open(os.path.join(DIR, name), "wb") as f:
			f.write(image)
		text = json.dumps(manifest, indent=2) + "\n"
		with open(os.path.join(DIR, manifest_name), "w", encoding="utf-8", newline="\n") as f:
			f.write(text)
		sums.append("%s  %s\n%s  %s\n" %
			    (entry["sha256"], name, hashlib.sha256(text.encode()).hexdigest(), manifest_name))
	with open(os.path.join(DIR, "SHA256SUMS"), "w", encoding="ascii", newline="\n") as f:
		f.writelines(sums)
	catalog = os.path.join(ROOT, "data", "releases.json")
	with open(catalog, "w", encoding="utf-8", newline="\n") as f:
		f.write(json.dumps({"releases": [e for e, _, _ in releases]}, indent=1, ensure_ascii=False) + "\n")
	full = next((e for e, _, _ in releases if e["variant"] == "full"), None)
	pages = stamp_pages(full) if full else 0
	print("%s, %d firmware variants, data/releases.json and %d pages updated" %
	      (full["version"] if full else releases[0][0]["version"], len(releases), pages))


# The footer's stamp ("Changelog · <site git> · <site build time>") stayed at the last site build, so after a firmware
# sync every page still showed the old date: it names the firmware the site offers instead, with that build's time
STAMP = re.compile(r'(<p class="build-stamp">.*?</a>) · [^<]* · <time datetime="[^"]*">[^<]*</time></p>')


def stamp_home(text, root, entry):
	fields = {
		"version": entry["version"],
		"size": str(entry["size"]) + " B",
		"sha256": entry["sha256"],
	}
	links = {
		"image": root + entry["image"],
		"manifest": root + entry["manifest"],
		"notes": "https://github.com/donttellmeimcute/DM32-nxdn-p25/releases/tag/v" + entry["version"],
	}
	for key, value in fields.items():
		pattern = rf'(id="fw-{key}">)[^<]*'
		text, count = re.subn(pattern, lambda m: m[1] + html.escape(value), text)
		if count != 1:
			sys.exit("home: expected one firmware " + key + " field")
	for key, value in links.items():
		pattern = rf'(id="fw-{key}" href=")[^"]*(")'
		text, count = re.subn(pattern, lambda m: m[1] + html.escape(value) + m[2], text)
		if count != 1:
			sys.exit("home: expected one firmware " + key + " link")
	return text


def stamp_pages(entry):
	version = entry["version"]
	when = datetime.datetime.fromtimestamp(entry["git_time"] or 0, datetime.timezone.utc)
	stamp = ' · NXDN-P25-DM32 %s · <time datetime="%s">%s</time></p>' % (
		html.escape(version), when.strftime("%Y-%m-%dT%H:%MZ"), when.strftime("%Y-%m-%d %H:%M UTC"))
	count = 0
	for page in PAGES:
		path = os.path.join(ROOT, page)
		with open(path, encoding="utf-8") as f:
			text = f.read()
		stamped, n = STAMP.subn(lambda m: m[1] + stamp, text)
		if n != 1:
			sys.exit("%s: no build stamp to update" % page)
		if page == "en/index.html":
			stamped = stamp_home(stamped, "../", entry)
		if stamped != text:
			with open(path, "w", encoding="utf-8", newline="\n") as f:
				f.write(stamped)
			count += 1
	return count


if __name__ == "__main__":
	if len(sys.argv) < 2:
		sys.exit(__doc__)
	main(sys.argv[1:])
