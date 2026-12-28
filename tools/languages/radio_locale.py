# SPDX-License-Identifier: GPL-3.0-or-later
"""Single-language images for RadioFoundry. Operate only on a private prepared tree."""
from pathlib import Path
import json
import re
import shutil

HERE = Path(__file__).resolve().parent
NAMES = dict(en='English', es='Español', ru='Русский', ja='日本語', ko='한국어')
WIDE = ('ja', 'ko', 'ru')


def put(path, data):
    if not path.is_file() or path.read_text(encoding='utf-8') != data:
        path.write_text(data, encoding='utf-8')


def edit(path, old, new):
    data = path.read_text(encoding='utf-8')
    if old not in data:
        raise ValueError(f'{path}: unexpected upstream source, missing {old!r}')
    put(path, data.replace(old, new))


def dm32_ui_stack(tree, code):
    # The extended font renderer deepens the DM32 home screen draw path.
    # Only the P25 + NXDN + YSF branch uses the default 504-word UI stack.
    # Give it 32 more words and fund them from RAM, keeping heap headroom.
    path = tree / 'boards/dm32/freertos_board.h'
    if not path.is_file():
        return
    text = path.read_text(encoding='utf-8')
    before, guard, rest = text.partition('#if CONFIG_P25 && CONFIG_NXDN && CONFIG_YSF\n')
    if not guard:
        return
    full, split, reduced = rest.partition('#else\n')
    heap = '#define configTOTAL_HEAP_SIZE   (32 * 1024 + 512 + 4 * '
    wide = ('#define UI_TASK_STACK_WORDS     536\n'
            '#define configTOTAL_HEAP_SIZE   (32 * 1024 + 512 + (UI_TASK_STACK_WORDS - 504) * 4 + 4 * ')
    if code in WIDE and 'UI_TASK_STACK_WORDS' not in full:
        if not split or full.count(heap) != 1:
            raise ValueError(f'{path}: unexpected DM32 stack or heap layout')
        full = full.replace(heap, wide)
    elif code not in WIDE:
        full = full.replace(wide, heap)
    put(path, before + guard + full + split + reduced)


def prepare_bubbles(ui):
    # Saira indexes one Latin byte per glyph. Route both measurement and
    # drawing through gfx for Cyrillic and the two-byte Japanese/Korean IDs.
    # Keep the board's layout and the original font for English and Spanish.
    path = ui / 'custom_ui.inc'
    if not path.exists():
        return
    source = path.read_text(encoding='utf-8')
    if 'fonts/saira_bold.inc' not in source:
        return
    guard = '#if CONFIG_UI_BUBBLE_FONT\nstatic color_t cu_mix('
    fixed = guard.replace('CONFIG_UI_BUBBLE_FONT', 'CONFIG_UI_BUBBLE_FONT && !UI_EXTENDED')
    if fixed in source:
        return
    if source.count(guard) != 1:
        raise ValueError(f'{path}: cannot locate the Bubbles text renderer')
    source = source.replace(guard, fixed)
    # A Russian value such as Светло-розовый needs 112 px at 8 px per glyph.
    source = source.replace('frame->val, vfg, CU_RIGHT, avail / 2)',
                            'frame->val, vfg, CU_RIGHT, UI_CYRILLIC ? avail * 3 / 5 : avail / 2)')
    put(path, source)


def prepare(tree):
    """Use the original key extractor and its per-variant list of used keys."""
    ui = tree / 'core/ui'
    prepare_bubbles(ui)
    if (ui / 'fixed-locale.h').exists():
        return
    script = tree / 'tools/i18n.py'
    edit(script, '    en_blob, en_offs = string_table(en_bytes)',
         '    from radio_locale import substitute\n'
         '    substitute(english, ids, en_bytes, translated, TEXT_TO_BYTE, read_po)\n'
         '    en_blob, en_offs = string_table(en_bytes)')
    src = script.read_text()
    a = src.index('    for code, path in catalogs().items():', src.index('def tables('))
    b = src.index('    return ids, translated, (en_blob, en_offs), out', a)
    put(script, src[:a] + src[b:])
    edit(tree / 'core/config.h', '#define CONFIG_LANG_ANY\t\t\t(CONFIG_LANG_ES || CONFIG_LANG_IT || CONFIG_LANG_FR || CONFIG_LANG_ZH)',
         '#define CONFIG_LANG_ANY 1 /* The fixed-language image uses one indexed table. */')
    make = tree / 'Makefile'
    if 'TR_USED :=' in make.read_text():
        edit(make, 'TR_USED := $(if $(strip $(foreach f,$(filter LANG_%,$(FEATURES)),$(call feature_on,$(f)))),',
             'TR_USED := $(if 1,')
        edit(make, '$(BUILD)/gen/lang_tables.h: $(TR_USED)', '$(BUILD)/gen/lang_tables.h: tools/strings.json $(TR_USED)')
    edit(ui / 'i18n.c', '#include "lang_tables.h"', '#include "lang_tables.h"\n#include "fixed-locale.h"')
    edit(ui / 'font.h', '#define FONT_LATIN1\t\tCONFIG_LANG_ANY', '#include "script.h"\n#define FONT_LATIN1 UI_LATIN1')
    for name in ('fmt.c','gfx.c','gfx.h','cjk_font.c','cjk_font.h','ui_screens.c','ui_app.c'):
        p = ui / name
        src = p.read_text()
        src = src.replace('#if CONFIG_LANG_ZH', '#if UI_EXTENDED').replace('#if CONFIG_CJK_GLYPHS', '#if UI_EXTENDED')
        put(p, '#include "script.h"\n' + src)
    edit(ui / 'cjk_font.h', '#define CJK_FONT_W\t\t16', '#define CJK_FONT_W UI_GLYPH_WIDTH')
    edit(ui / 'cjk_font.h', '#define CJK_FONT_ROW_BYTES\t2', '#define CJK_FONT_ROW_BYTES (UI_GLYPH_WIDTH / 8)')
    # Keep single-byte controls and ASCII intact. Advance by whole glyphs
    # both when measuring the display and when copying into a short buffer.
    edit(ui / 'gfx.c', 'if ((b[0] & 0xF0) == 0xE0',
         'if (UI_CYRILLIC && b[0] >= 0xa0 && b[0] < 0xa0 + UI_GLYPHS) {\n'
         '\t\t*len = 1;\n\t\treturn 256u + b[0] - 0xa0u;\n\t}\n'
         '\tif (UI_PAIR(b)) {\n\t\t*len = 2;\n\t\treturn ((b[0] & 31u) << 6) | (b[1] & 63u);\n\t}\n\tif ((b[0] & 0xF0) == 0xE0')
    edit(ui / 'fmt.c', 'int seq = ((p[0] & 0xF0)', 'int seq = UI_PAIR(p) ? 2 : ((p[0] & 0xF0)')
    edit(ui / 'gfx.c', 'while (n > 0 && ((uint8_t)s[n] & 0xC0u)', 'while (!UI_CYRILLIC && n > 0 && ((uint8_t)s[n] & 0xC0u)')
    # Scale the full bitmap into narrow rows instead of cropping its top half.
    gfx = ui / 'gfx.c'
    data = gfx.read_text()
    a = data.index('if (top < 0) {', data.index('g = cjk_font_glyph(cp);'))
    b = data.index('if (g == NULL)', a)
    put(gfx, data[:a] + 'if (top < 0) { top = 0; rows = f->h; }\n\t\t\t' + data[b:])
    edit(gfx, 'for (int r = 0; r < rows; r++, g += bytes) {\n\t\t\t\tint yy = py + top + r;',
         'const uint8_t *base = g;\n\t\t\tfor (int r = 0; r < rows; r++) {\n'
         '\t\t\t\tint src = cp > 0xff ? (r * CJK_FONT_H + CJK_FONT_H / 2) / rows : r;\n'
         '\t\t\t\tg = base + src * bytes;\n\t\t\t\tint yy = py + top + r;')


def encoded(text, code, icons, indices=None):
    result = bytearray()
    for c in text:
        if c in icons:
            result.append(icons[c])
        elif indices and c in indices:
            # Dense two-byte glyph IDs for Asian scripts. Cyrillic uses one
            # byte per letter in its own single-language font.
            i = indices[c]
            if code == 'ru':
                result.append(0xa0 + i)
            else:
                result.extend((0xc4 + (i >> 6), 0x80 + (i & 63)))
        else:
            result.extend(c.encode('utf-8' if code in WIDE else 'latin-1'))
    if b'\0' in result or len(result) > 255:
        raise ValueError(f'{code}: invalid radio label {text!r}')
    return bytes(result)


def substitute(english, ids, rows, translated, icons, read_po):
    """Called by tools/i18n.py before it packs the table. Preserve all TRX keys."""
    cfg = json.loads((HERE / 'strings.json').read_text(encoding='utf-8'))
    lang = cfg['language']
    indices = {c:i for i,c in enumerate(cfg['glyphs'])}
    spanish = {}
    if lang == 'es':
        _, entries = read_po(str(HERE.parent / 'core/ui/lang/es.po'))
        spanish = {(key, source): text for key, source, text, fuzzy in entries if text and not fuzzy}
    missing = set()
    for key, index in ids.items():
        if index >= translated or not rows[index] or lang == 'en':
            continue
        source = english[key]
        value = spanish.get((key, source)) or cfg['messages'].get(source)
        if value is None:
            missing.add(source)
            continue
        rows[index] = encoded(value, lang, icons, indices)
    if missing:
        raise ValueError(f'{lang}: missing radio labels: {sorted(missing)!r}')


def font(code, labels):
    table = {}
    if code in WIDE:
        font_file = HERE / ('unifont-jp.hex' if code == 'ja' else 'unifont.hex')
        table = {int(k,16): bytes.fromhex(v) for k,v in
                 (line.split(':') for line in font_file.read_text().splitlines())}
    chars = sorted({ord(c) for t in labels for c in t if ord(c) > 127 and c not in '…·→°⤒⤓↑↓'})
    if code not in WIDE:
        return [], b''
    pixels = bytearray()
    for cp in chars:
        glyph = table[cp]
        if len(glyph) != (16 if code == 'ru' else 32):
            raise ValueError(f'{code}: unexpected glyph width for {chr(cp)}')
        pixels.extend(glyph)
    return chars, pixels


def set_language(tree, code, *, board='dm32'):
    ui = tree / 'core/ui'
    prepare(tree)
    # The DM32 custom builder and catalog checker use the two-argument form.
    # Other boards ship the same source tree, including an unused DM32 header.
    if board == 'dm32':
        dm32_ui_stack(tree, code)
    shutil.copyfile(HERE / 'radio_locale.py', tree / 'tools/radio_locale.py')
    messages = {} if code == 'en' else json.loads((HERE / f'{code}.json').read_text(encoding='utf-8'))
    chars, bits = font(code, [*messages.values(), NAMES[code]])
    if len(chars) > (96 if code == 'ru' else 1792):
        raise ValueError('glyph table too large')
    glyphs = ''.join(map(chr, chars))
    indices = {c:i for i,c in enumerate(glyphs)}
    put(tree / 'tools/strings.json', json.dumps(dict(language=code, messages=messages, glyphs=glyphs)))
    put(ui / 'script.h', f'''#pragma once
#define UI_GLYPHS {len(chars) if code == 'ru' else 1}
#define UI_PAIR(b) (!UI_CYRILLIC && (b)[0] >= 0xc4 && (b)[0] <= 0xdf && ((b)[1] & 0xc0) == 0x80)
#define UI_EXTENDED {int(code in WIDE)}
#define UI_LATIN1 {int(code == 'es')}
#define UI_CYRILLIC {int(code == 'ru')}
#define UI_GLYPH_WIDTH {8 if code == 'ru' else 16}
''')
    name = ''.join('\\%03o' % b for b in encoded(NAMES[code],code,{},indices))
    put(ui / 'fixed-locale.h', f'''// A saved language from another image must resolve to this image's catalog.
#undef LANG_KNOWN
#undef LANG_LIST
#undef LANG_DEFAULT
#define LANG_KNOWN 1
#define LANG_DEFAULT 0
#define LANG_LIST {{ {{ "{code}", "{name}", true, UI_WIDE, NULL }} }}
'''.replace('UI_WIDE','true' if code in WIDE else 'false'))
    data = '// GNU Unifont 16.0.04, GPL-2.0-or-later with font exception\n#include <stdint.h>\n'
    if chars:
        data += 'const uint16_t cjk_font_cp[] = {' + ','.join(str(256+i) for i in range(len(chars))) + '};\n'
        data += f'const uint16_t cjk_font_count = {len(chars)};\n'
        data += 'const uint8_t cjk_font_bits[] = {\n'
        data += ''.join(','.join(map(str,bits[i:i+32])) + ',\n' for i in range(0,len(bits),32)) + '};\n'
    put(ui / 'cjk_font_data.c', data)
