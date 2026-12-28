#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Rebuild a catalog preset in a dedicated, prepared RadioFoundry tree."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from radio_locale import NAMES, set_language

ROOT = Path(__file__).resolve().parents[2]


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')


def release(root, board, preset):
    rows = read(root / 'data/releases.json')['releases']
    row, = [r for r in rows if (r['board'], r['variant']) == (board, preset)]
    base = read(root / row['manifest'])
    if base['image']['sha256'] != row['sha256'] or base['variant'] != preset or base['version'] != row['version']:
        raise ValueError('The source catalog and its manifest disagree')
    return row, base


def switches(tree, command, base):
    def config(cmd):
        lines = subprocess.check_output([*cmd, 'print-config'], cwd=tree, text=True)
        return dict(s.split('=', 1) for s in lines.splitlines() if re.fullmatch(r'\w+=[yn]',s))
    defaults = config(command)
    expected = {'LANG_ES':'n'}
    for value, key in [('y','features'),('n','off')]:
        for name in base[key].split(','):
            if name and not name.startswith('LANG_') and name != 'P25_PHASE2':
                if name not in defaults:
                    raise ValueError(f'{name} missing from source tree')
                expected[name] = value
    extra = [f'CONFIG_{name}={value}' for name,value in expected.items() if defaults.get(name) != value or name == 'M17_HIFI_DEC']
    actual = config(command + extra)
    diff = {k:v for k,v in expected.items() if v != actual.get(k)}
    if diff:
        raise ValueError(f'Build switches do not match release: {diff}')
    return extra


def compile_release(tree, output, row, base, cross, jobs, languages):
    board, preset = row['board'], row['variant']
    hardware = base['board']
    phase2 = preset == 'p25-phase2'
    if not (tree / 'core/ui/i18n.c').is_file():
        raise ValueError('Expected a prepared firmware source tree')
    tdma_rx = phase2 or (board == 'db25d' and preset == 'multimode')
    if tdma_rx != ('P25_PHASE2' in base['features'].split(',')) or tdma_rx != (tree/'core/p25p2').is_dir():
        raise ValueError('Wrong Phase 2 configuration')
    commit = base['git_full']
    build_id = commit[:8] + ('-p25p2' if phase2 else '')
    build = 'build/local-' + board + '-' + preset
    profile = 'custom' if phase2 or preset.startswith('modes-') else preset
    if board == 'md9600' and preset == 'network':
        # The archived USB networking image originally shipped as Full.
        profile = 'full'
    fixed = [f'{k}={v}' for k,v in base.get('build_options', {}).items()]
    cmd = ['make', '-s', f'-j{jobs}', f'BOARD={hardware}', f'CROSS={cross}', f'BUILD={build}',
           f'GITVERSION={build_id}', 'GITDIRTY=', 'RFOUNDRY_GIT_TIME='+str(row['git_time']),
           f'RFOUNDRY_PRESET={profile}', *fixed]
    if board == 'db25d' and preset in ('ysf', 'multimode'):
        cmd.extend(['LTO=1', 'SOURCE_DATE_EPOCH=' + str(row['git_time'])])
    if board == 'md9600' and preset == 'full':
        cmd.append('SOURCE_DATE_EPOCH=' + str(row['git_time']))
    if preset in ('multimode','dmr-fm') or (board == 'db25d' and preset == 'ysf'):
        cmd.append('VARIANT='+preset)
    if (board == 'dm32' and (preset in ('full','p25-phase2') or preset.startswith('modes-p25-nxdn-ysf-m17-dstar'))) or board=='dm1701':
        cmd.append('LTO=1')
    if row['version'].startswith('v26.'):
        cmd.append('RELEASE='+row['version'])
    # Build the shared board registry without exporting this radio's switches to other boards.
    subprocess.run(['make', '-s', f'CROSS={cross}', f'BOARD={hardware}', 'tools/rfoundry/rfoundry/registry.json'], cwd=tree, check=True)
    if board == 'dm32' and (preset in ('modes-cw','modes-monitor-scan','modes-monitor-scan-cw','modes-ysf','modes-ysf-m17') or
                            (preset.startswith('modes-p25') and 'nxdn-ysf' not in preset)):
        # These reduced mode profiles need extra room in startup_task
        # with GCC 14.3. Grow the heap by exactly the additional stack space.
        header = tree/'boards/dm32/freertos_board.h'
        text = header.read_text()
        extra = 48 if preset.startswith('modes-ysf') else 32
        if 'START_TASK_STACK\t704' in text:
            header.write_text(text.replace('START_TASK_STACK\t704', f'START_TASK_STACK\t{704+extra}')
                              .replace('512 + 1280', f'512 + 1280 + {extra*4}'))
    cmd += switches(tree, cmd, base)
    for code in languages:
        print('Building', board, preset, code, flush=True)
        set_language(tree, code, board=hardware)
        subprocess.run([*cmd,'all','stack-check'], cwd=tree, check=True)
        binary, = (tree / build).glob('rfoundry_*_install.bin' if hardware == 'db25d' else 'rfoundry_*.bin')
        folder = output / board / preset / code
        tc = subprocess.check_output([cross+'gcc','--version'],text=True).splitlines()[0]
        features = [s for s in base['features'].split(',') if not s.startswith('LANG_')]
        if code != 'en':
            features += ['LANG_'+code.upper(),'LANG_DEFAULT_'+code.upper()]
        with tempfile.TemporaryDirectory() as tmp:
            args = [sys.executable, 'tools/release.py', '--board', hardware, '--version', row['version'],
                    '--git', commit, '--toolchain', tc, '--bin', str(binary), '--out', tmp,
                    '--features', ','.join(features)]
            for value in fixed:
                args.extend(['--build-option',value])
            subprocess.run(args, cwd=tree, check=True)
            file, = Path(tmp).glob('*.json')
            m = read(file)
            data = (file.parent / m['image']['file']).read_bytes()
        if m['codec']['included'] or m['board'] != hardware or m['image']['sha256'] != sha256(data).hexdigest():
            raise ValueError('Unsafe or inconsistent output')
        if m.get('build_options',{}) != base.get('build_options',{}):
            raise ValueError('Wrong hardware option')
        m.update(language=code, variant=preset, git_time=row['git_time'], base_sha256=row['sha256'],
                 off=','.join(k for k in base['off'].split(',') if not k.startswith('LANG_')))
        folder.mkdir(parents=True,exist_ok=True)
        m['image']['file'] = f'{board}-{preset}-{code}.bin'
        (folder/m['image']['file']).write_bytes(data)
        write(folder/'manifest.json',m)
        print('Verified',board,preset,code,len(data),folder/m['image']['file'],flush=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--root', type=Path, default=ROOT)
    ap.add_argument('--tree', type=Path, help='dedicated prepared source tree, modified in place')
    ap.add_argument('--out', type=Path)
    ap.add_argument('--cross', default=os.environ.get('CROSS'))
    ap.add_argument('--board',required=True)
    ap.add_argument('--variant',default='full')
    ap.add_argument('--jobs',type=int,default=4)
    ap.add_argument('--lang',nargs='+',choices=NAMES,default=list(NAMES))
    args=ap.parse_args()
    if args.board == 'rt10':
        ap.error('RT-10 has no display and shares its original firmware across languages')
    try:
        row, base = release(args.root, args.board, args.variant)
    except ValueError as err:
        ap.error(f'Unknown or invalid preset {args.board}/{args.variant} ({err})')
    cross = args.cross or ('csky-elf-' if base['board'] in ('dm32','dm36','dm1801pro','db25d') else 'arm-none-eabi-')
    with tempfile.TemporaryDirectory(prefix='rf-source-') as directory:
        if not args.tree:
            from prepare import prepare
            args.tree = prepare(args.root.resolve(), Path(directory), base, args.jobs)
        compile_release(args.tree.resolve(), (args.out or args.root/'firmware/languages').resolve(),
                        row,base,cross,args.jobs,args.lang)
    if args.out is None:
        from index import publish
        publish(args.root, args.root/'firmware/languages', partial=True)


if __name__ == '__main__':
    main()
