#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Validate localized releases, then atomically publish the lookup table."""
import argparse
from hashlib import sha256
from pathlib import Path

from build import ROOT, NAMES, read, write, release


def modules(values):
    return {s for s in values.split(',') if s and not s.startswith('LANG_')}


def publish(root, folder, partial):
    index = {}
    for row in read(root / 'data/releases.json')['releases']:
        board, preset = row['board'], row['variant']
        if board != 'dm32':
            continue
        _, base = release(root, board, preset)
        if row['sha256'] in index:
            raise ValueError('A base image is shared between presets')
        images = {}
        for code in NAMES:
            path = folder / board / preset / code
            if partial and not (path/'manifest.json').exists():
                continue
            m = read(path/'manifest.json')
            name = f'{board}-{preset}-{code}.bin'
            binary = (path/name).read_bytes()
            image = dict(size=len(binary), sha256=sha256(binary).hexdigest())
            if (m['image'] != dict(file=name, **image) or m['base_sha256'] != row['sha256']
                    or m['language'] != code or m['codec']['included'] is not False
                    or any(m.get(k) != base.get(k) for k in ('board','variant','version','git_full','build_options'))
                    or any(modules(m[k]) != modules(base[k]) for k in ['features','off'])):
                raise ValueError(f'Invalid build {path}')
            images[code] = image
        if images:
            index[row['sha256']] = dict(board=board, variant=preset, version=row['version'], languages=images)
    output = root/'data/firmware-languages.json'
    temp = output.with_suffix('.tmp')
    write(temp, index)
    temp.replace(output)
    print(len(index), 'presets,', sum(len(v['languages']) for v in index.values()), 'verified images')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--out', type=Path, help='directory containing compiled images')
    parser.add_argument('--partial', action='store_true', help='publish only the available builds')
    args = parser.parse_args()
    publish(args.root, args.out or args.root/'firmware/languages', args.partial)
