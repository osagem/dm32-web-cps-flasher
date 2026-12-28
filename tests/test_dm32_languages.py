# SPDX-License-Identifier: GPL-3.0-or-later
"""Only a complete, correctly paired release may update the language index."""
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
from prepare_release import stage
from radio_locale import dm32_ui_stack, encoded, font, set_language, substitute


class ReceiveLabels(unittest.TestCase):
    def test_firmware_labels_fit_each_language(self):
        labels = ('Skip unknown', 'Data RX', 'Select a decoder', 'Check AM/FM or stop scan',
                  'Listening...', 'Next page', 'Stop RX', 'WIRES-X room', 'No active TG', 'Unconfirmed',
                  'Stop dual watch first', 'Target unavailable', 'Hold OK: bulk', 'Copied. TX locked.',
                  'Use for RX and TX', 'Both channels in turn', 'Follow station (AF)', 'Weather')
        reference = read(ROOT / 'tools/languages/es.json')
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
    def test_dm36_fonts_leave_the_inactive_dm32_board_alone(self):
        with tempfile.TemporaryDirectory() as tmp, patch('radio_locale.prepare'):
            tree = Path(tmp)
            (tree/'tools').mkdir()
            (tree/'core/ui').mkdir(parents=True)
            header = tree/'boards/dm32/freertos_board.h'
            header.parent.mkdir(parents=True)
            original = ('#if CONFIG_P25 && CONFIG_NXDN && CONFIG_YSF\n'
                        '#define configTOTAL_HEAP_SIZE\t(32 * 1024 + 512)\n#else\n#endif\n')
            header.write_text(original)
            for code in ('ru', 'ja', 'ko', 'en'):
                with self.subTest(code=code):
                    set_language(tree, code, board='dm36')
                    self.assertEqual(header.read_text(), original)
                    self.assertEqual(read(tree/'tools/strings.json')['language'], code)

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
                for code in ('ru', 'ja', 'ko', 'ru'):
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
        self.source = self.root/'source'
        self.source.mkdir()
        self.bundle = self.root/'languages.zip'
        self.index = self.root/'data/firmware-languages.json'
        self.files = {}
        sums = []
        for variant in ('full', 'modes-nxdn', 'p25-phase2'):
            stem = 'rfoundry-dm32-' + variant
            base = dict(board='dm32', variant=variant, git_full='a'*40, git_time=42,
                        version='aaaaaaaa-p25p2' if variant == 'p25-phase2' else 'current',
                        features='FM,DMR,LANG_ES', off='LANG_IT', codec=dict(included=False),
                        format='rfoundry-release/1', image=dict(file=stem+'.bin', sha256=sha256(variant.encode()).hexdigest()))
            path = self.source/(stem+'.json')
            write(path, base)
            sums.extend([f"{sha256(path.read_bytes()).hexdigest()}  {path.name}", f"{base['image']['sha256']}  {stem}.bin"])
            for code in NAMES:
                name = f'dm32-{variant}-{code}.bin'
                folder = f'dm32/{variant}/{code}/'
                data = name.encode()
                localized = dict(base, language=code, base_sha256=base['image']['sha256'], features='FM,DMR', off='',
                                 image=dict(file=name, size=len(data), sha256=sha256(data).hexdigest()))
                self.files[folder+name] = data
                self.files[folder+'manifest.json'] = json.dumps(localized)
        (self.source/'SHA256SUMS').write_text('\n'.join(sums))
        self.assertEqual(stage(self.source, self.root, 'vcurrent'), ['full', 'modes-nxdn', 'p25-phase2'])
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
        self.assertEqual(len(packs), 3)
        for pack in packs.values():
            self.assertEqual(set(pack['languages']), set(NAMES))
        self.assertEqual((self.root/'firmware/dm32/languages.sha256').read_text().strip(), digest)

    def test_incomplete_or_unexpected_files(self):
        self.files['../injected'] = b'unexpected'
        with self.assertRaises(ValueError):
            install(self.root, self.bundle, self.archive())
        del self.files['../injected'], self.files['dm32/full/en/dm32-full-en.bin']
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
        for key, value in [('base_sha256', 'previous'), ('language', 'es'), ('features', 'FM'),
                           ('variant', 'modes-nxdn'), ('git_full', 'b'*40), ('codec', {'included': True})]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.files[path] = json.dumps(dict(original, **{key:value}))
                install(self.root, self.bundle, self.archive())
            self.assertEqual(read(self.index), {'previous': True})

    def test_manifest_list_cannot_be_truncated(self):
        (self.source/'rfoundry-dm32-modes-nxdn.json').unlink()
        with self.assertRaises(ValueError):
            stage(self.source, self.root, 'vcurrent')
