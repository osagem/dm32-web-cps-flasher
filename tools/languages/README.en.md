# DM32 firmware in English and other languages

For the standard firmware, open the [English flasher](https://donttellmeimcute.github.io/dm32-web-cps-flasher/en/flash/), choose the DM-32UV, select **Full**, then select **English** under **Firmware language**. The page language and the radio language are separate settings. No local build is needed for a published preset.

The same steps work for Spanish, Russian, Japanese and Korean. D-STAR requires P25. M17 requires P25, NXDN or YSF.

Before writing, confirm the model, power and band. Keep backups of your codeplug, calibration and original firmware. If a download cannot be verified, reload the page when online. Do not use an image for another model or revision.

## Optional local builds

Only use these steps if you want to compile your own image. Download the flasher repository and run commands from its root on Linux or WSL. Install Git, Python 3.11 or later, GNU Make, GCC and G++. Put the C-SKY GCC 14.3.0 toolchain with newlib on PATH. The [firmware repository](https://github.com/donttellmeimcute/DM32-nxdn-p25) includes the bootstrap scripts. Internet access is required to fetch the pinned sources.

To build Full in English or in another published language, run the corresponding command.

~~~sh
python3 tools/languages/build.py --board dm32 --variant full --lang en --out dist
python3 tools/languages/build.py --board dm32 --variant full --lang ja --out dist
~~~

The binary and its manifest are under `dist/dm32/<variant>/<language>/`. Omit `--lang` to build all five languages. The available codes are `en`, `es`, `ru`, `ja` and `ko`.

## Release checks

GitHub Actions builds the published DM32 preset against the commit in its release manifest. The flasher imports the complete archive together with the corresponding firmware and editor. It verifies the archive digest, board, version, enabled and disabled features, language, memory layout and individual binary hashes before publishing.
