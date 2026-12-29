# DM32 firmware in English and Japanese

For the standard firmware, open the flasher, choose the DM-32UV, select the **Firmware preset** you want (Full or another published DM32 preset), then select **English** or **日本語** under **Firmware language**. The page language and the radio language are separate settings. No local build is needed for a published preset.

Every published DM32 preset is available in English and Japanese. D-STAR requires P25. M17 requires P25, NXDN or YSF.

Before writing, confirm the model, power and band. Keep backups of your codeplug, calibration and original firmware. If a download cannot be verified, reload the page when online. Do not use an image for another model or revision.

## Optional local builds

Only use these steps if you want to compile your own image. Download the flasher repository and run commands from its root on Linux or WSL. Install Git, Python 3.11 or later, GNU Make, GCC and G++. Put the C-SKY GCC 14.3.0 toolchain with newlib on PATH. The [firmware repository](https://github.com/donttellmeimcute/DM32-nxdn-p25) includes the bootstrap scripts. Internet access is required to fetch the pinned sources.

To build a published preset (for example Full) in English or Japanese, run the corresponding command.

~~~sh
python3 tools/languages/build.py --board dm32 --variant full --lang en --out dist
python3 tools/languages/build.py --board dm32 --variant full --lang ja --out dist
~~~

The binary and its manifest are under `dist/dm32/<variant>/<language>/`. Omit `--lang` to build both languages. The available codes are `en` and `ja`.

## Release checks

GitHub Actions builds the published DM32 preset against the commit in its release manifest. The flasher imports the English and Japanese packs for the published DM32 presets from the complete archive together with the corresponding firmware and editor. It verifies the archive digest, board, version, enabled and disabled features, language, memory layout and individual binary hashes before publishing.
