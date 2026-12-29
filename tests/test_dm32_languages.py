# SPDX-License-Identifier: GPL-3.0-or-later
"""Only a complete, correctly paired DM32 English/Japanese language archive may update the language index."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools/languages'))
from build import NAMES, read, write
from install_dm32 import install
from radio_locale import dm32_ui_stack, encoded, font, substitute


class ReceiveLabels(unittest.TestCase):
    def test_firmware_labels_fit_each_language(self):
        labels = ('Skip unknown', 'Data RX', 'Select a decoder', 'Check AM/FM or stop scan',
                  'Listening...', 'Next page', 'Stop RX', 'WIRES-X room', 'No active TG', 'Unconfirmed',
                  'Stop dual watch first', 'Target unavailable', 'Hold OK: bulk', 'Copied. TX locked.',
                  'Use for RX and TX', 'Both channels in turn', 'Follow station (AF)', 'Weather')
        reference = read(ROOT / 'tools/languages/ja.json')
        for code in NAMES.keys() - {'en'}:
            with self.subTest(language=code):
                messages = read(ROOT / 'tools/languages' / f'{code}.json')
                self.assertEqual(messages.keys(), reference.keys())
                chars, _ = font(code, [*messages.values(), NAMES[code]])
                indices = {chr(cp): index for index, cp in enumerate(chars)}
                for label in labels:
                    self.assertTrue(encoded(messages[label], code, {}, indices), label)

    def test_missing_labels_reported_together_without_falling_back(self):
        with tempfile.TemporaryDirectory() as tmp, patch('radio_locale.HERE', Path(tmp)):
            write(Path(tmp)/'strings.json', dict(language='ja', glyphs='', messages={}))
            with self.assertRaisesRegex(ValueError, 'ja: missing radio labels') as error:
                substitute({'A': 'First', 'B': 'Second', 'X': 'Literal'}, {'A': 1, 'B': 2, 'X': 3},
                           [b'', b'First', b'Second', b'Literal'], 3, {}, None)
            self.assertIn('First', str(error.exception))
            self.assertIn('Second', str(error.exception))
            self.assertNotIn('Literal', str(error.exception))


class LocalizedStack(unittest.TestCase):
    def test_dm32_wide_fonts_grow_the_ui_stack_and_heap_together(self):
        with tempfile.TemporaryDirectory() as tmp:
            tree = Path(tmp)
            header = tree/'boards/dm32/freertos_board.h'
            header.parent.mkdir(parents=True)
            reduced = '#else\n#define UI_TASK_STACK_WORDS\t688\n#endif\n'
            for budget in ('(START_TASK_STACK - 640)', '((START_TASK_STACK - 640) + (RADIO_TASK_STACK - 768))'):
                original = ('#if CONFIG_P25 && CONFIG_NXDN && CONFIG_YSF\n'
                            f'#define configTOTAL_HEAP_SIZE   (32 * 1024 + 512 + 4 * {budget})\n' + reduced)
                header.write_text(original)
                for code in ('ja', 'ja'):
                    dm32_ui_stack(tree, code)
                    updated = header.read_text()
                    self.assertEqual(updated.count('#define UI_TASK_STACK_WORDS     536'), 1)
                    self.assertIn(f'(UI_TASK_STACK_WORDS - 504) * 4 + 4 * {budget}', updated)
                    self.assertTrue(updated.endswith(reduced))
                dm32_ui_stack(tree, 'en')
                self.assertEqual(header.read_text(), original)


class LanguageSync(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.bundle = self.root/'languages.zip'
        self.index = self.root/'data/firmware-languages.json'
        base = dict(board='dm32', variant='full', git_full='a'*40, git_time=42, version='current',
                    features='FM,DMR,LANG_JA', off='LANG_KO', codec=dict(included=False),
                    format='rfoundry-release/1', image=dict(file='rfoundry-dm32-full.bin',
                                                             sha256=sha256(b'full').hexdigest()))
        manifest = self.root/'firmware/dm32/rfoundry-dm32-full.json'
        write(manifest, base)
        write(self.root/'data/releases.json', {'releases': [dict(
            board='dm32', variant='full', version='current', git_time=42,
            manifest='firmware/dm32/rfoundry-dm32-full.json', sha256=base['image']['sha256'],
            size=0, features=base['features'], off=base['off'])]})
        self.files = {}
        for code in NAMES:
            name = f'dm32-full-{code}.bin'
            folder = f'dm32/full/{code}/'
            data = name.encode()
            localized = dict(base, language=code, base_sha256=base['image']['sha256'],
                             features='FM,DMR', off='',
                             image=dict(file=name, size=len(data), sha256=sha256(data).hexdigest()))
            self.files[folder+name] = data
            self.files[folder+'manifest.json'] = json.dumps(localized)
        write(self.index, {'previous': True})

    def archive(self):
        with ZipFile(self.bundle, 'w') as z:
            for key, body in self.files.items():
                z.writestr(key, body)
        return 'sha256:' + sha256(self.bundle.read_bytes()).hexdigest()

    def test_complete_catalog(self):
        digest = self.archive()
        install(self.root, self.bundle, digest)
        packs = read(self.index)
        self.assertEqual(len(packs), 1)
        for pack in packs.values():
            self.assertEqual(pack['variant'], 'full')
            self.assertEqual(set(pack['languages']), set(NAMES))
        self.assertEqual((self.root/'firmware/dm32/languages.sha256').read_text().strip(), digest)

    def test_installs_published_presets_and_ignores_extra_languages(self):
        manifest = json.loads(self.files['dm32/full/en/manifest.json'])
        base_sha = manifest['base_sha256']
        second_sha = sha256(b'dmr-fm').hexdigest()
        self.files['dm32/dmr-fm/en/dm32-dmr-fm-en.bin'] = b'other-en'
        self.files['dm32/dmr-fm/en/manifest.json'] = json.dumps(dict(manifest, variant='dmr-fm', base_sha256=second_sha,
            image=dict(file='dm32-dmr-fm-en.bin', size=8, sha256=sha256(b'other-en').hexdigest())))
        self.files['dm32/dmr-fm/ja/dm32-dmr-fm-ja.bin'] = b'other-ja'
        self.files['dm32/dmr-fm/ja/manifest.json'] = json.dumps(dict(manifest, variant='dmr-fm', language='ja', base_sha256=second_sha,
            image=dict(file='dm32-dmr-fm-ja.bin', size=8, sha256=sha256(b'other-ja').hexdigest())))
        self.files['dm32/full/es/dm32-full-es.bin'] = b'spanish'
        self.files['dm32/full/es/manifest.json'] = json.dumps(dict(manifest, language='es'))
        write(self.root/'firmware/dm32/rfoundry-dm32-dmr-fm.json', dict(manifest, variant='dmr-fm',
            image=dict(file='rfoundry-dm32-dmr-fm.bin', sha256=second_sha)))
        releases = self.root/'data/releases.json'
        rows = read(releases)['releases']
        row = dict(rows[0], variant='dmr-fm', manifest='firmware/dm32/rfoundry-dm32-dmr-fm.json', sha256=second_sha)
        write(releases, {'releases': rows + [row]})
        old = (self.root/'firmware/languages/dm32/full/es')
        old.mkdir(parents=True)
        (old/'stale.bin').write_bytes(b'old')
        install(self.root, self.bundle, self.archive())
        packs = read(self.index)
        self.assertEqual(len(packs), 2)
        for pack in packs.values():
            self.assertEqual(set(pack['languages']), {'en', 'ja'})
        folder = self.root/'firmware/languages/dm32'
        self.assertEqual(sorted(p.name for p in folder.iterdir()), ['dmr-fm', 'full'])
        self.assertEqual(sorted(p.name for p in (folder/'full').iterdir()), ['en', 'ja'])

    def test_archive_keeps_only_full_and_ignores_other_presets(self):
        self.files['dm32/modes-nxdn/en/dm32-modes-nxdn-en.bin'] = b'other'
        self.files['dm32/modes-nxdn/en/manifest.json'] = '{}'
        self.files['../injected'] = b'unexpected'
        install(self.root, self.bundle, self.archive())
        folder = self.root/'firmware/languages/dm32'
        self.assertEqual([p.name for p in folder.iterdir()], ['full'])
        self.assertTrue((folder/'full/en/dm32-full-en.bin').is_file())
        self.assertFalse((self.root/'injected').exists())

    def test_incomplete_archive_is_refused(self):
        del self.files['dm32/full/en/dm32-full-en.bin']
        with self.assertRaises(ValueError):
            install(self.root, self.bundle, self.archive())
        self.assertEqual(read(self.index), {'previous': True})

    def test_wrong_archive_or_binary(self):
        self.archive()
        with self.assertRaises(ValueError):
            install(self.root, self.bundle, 'sha256:'+'0'*64)
        self.files['dm32/full/en/dm32-full-en.bin'] = b'wrong'
        with self.assertRaises(ValueError):
            install(self.root, self.bundle, self.archive())
        self.assertEqual(read(self.index), {'previous': True})

    def test_wrong_base_language_or_modes(self):
        path = 'dm32/full/en/manifest.json'
        original = json.loads(self.files[path])
        for key, value in [('base_sha256', 'previous'), ('language', 'ko'), ('features', 'FM'),
                           ('variant', 'modes-nxdn'), ('git_full', 'b'*40), ('codec', {'included': True})]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.files[path] = json.dumps(dict(original, **{key:value}))
                install(self.root, self.bundle, self.archive())
            self.assertEqual(read(self.index), {'previous': True})


if __name__ == '__main__':
    unittest.main()
