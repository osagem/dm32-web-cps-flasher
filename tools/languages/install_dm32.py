#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Install the English and Japanese DM32 language packs from a digest-checked archive in a staging checkout."""
import argparse
from hashlib import file_digest
from pathlib import Path
import re
from zipfile import ZipFile

from build import NAMES, ROOT, read
from index import publish


def install(root, archive, digest):
    with archive.open('rb') as f:
        if 'sha256:' + file_digest(f, 'sha256').hexdigest() != digest:
            raise ValueError('DM32 language archive digest mismatch')
    # Take the published DM32 presets in the site's languages from the release archive and
    # ignore every other preset or language it carries.
    variants = [r['variant'] for r in read(root/'data/releases.json')['releases'] if r['board'] == 'dm32']
    if not variants or any(not re.fullmatch('[a-z0-9][a-z0-9-]*', v) for v in variants):
        raise ValueError('Invalid DM32 catalog')
    expected = {f'dm32/{v}/{code}/{name}' for v in variants for code in NAMES
                for name in ('manifest.json', f'dm32-{v}-{code}.bin')}
    folder = root/'firmware/languages'
    with ZipFile(archive) as z:
        files = [f for f in z.infolist() if not f.is_dir()]
        present = {f.filename for f in files}
        missing = expected - present
        if missing:
            raise ValueError(f'Language archive is missing DM32 packs: {sorted(missing)}')
        for info in files:
            if info.filename not in expected:
                continue
            if not 0 < info.file_size <= (1024 * 1024 if info.filename.endswith('.bin') else 65536):
                raise ValueError(f'Invalid size for {info.filename}')
            path = folder/info.filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(z.read(info))
    # Drop obsolete preset or language directories left over from an earlier install.
    board = folder/'dm32'
    if board.is_dir():
        import shutil
        for child in board.iterdir():
            if not child.is_dir():
                continue
            if child.name not in variants:
                shutil.rmtree(child)
                continue
            for lang in child.iterdir():
                if lang.is_dir() and lang.name not in NAMES:
                    shutil.rmtree(lang)
    # Regenerate from the actual bytes and the just-installed base manifests.
    # No files are committed if any board is incomplete or has the wrong modes.
    publish(root, folder, partial=False)
    (root/'firmware/dm32/languages.sha256').write_text(digest + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('digest')
    args = parser.parse_args()
    install(ROOT, args.archive, args.digest)
