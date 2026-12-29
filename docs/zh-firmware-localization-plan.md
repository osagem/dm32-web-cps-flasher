# DM32 固件简体中文汉化方案（暂缓实施）

- 状态：**已评估、暂缓实施**（2026-12-29 记录，仅存档方案，尚未改动任何翻译或构建文件）
- 目标：在日文版（`ja`）基础上制作 DM32 中文固件界面；**保留英文原文 key 中的技术缩写与专有短语**（DMR、P25、NXDN、YSF、APRS、GPS、VFO、OK、CTCSS 等），只把日文内容汉化为简体中文。
- 相关基准：`ja.json` 的词条结构本身就是 `英文原文 → 日文译文`，适合按“整条译文”处理；不要做“字对字替换日文字符”，因为假名与汉字混排是语法结构，必须按词条翻译。

## 1. 现状与可行性数据

| 项目 | 数值 | 说明 |
| --- | --- | --- |
| 日文词条数 | 1,618 条 | `tools/languages/ja.json`，key 为英文原文 |
| 日文总字符量 | 17,472 字符 | 平均约 11 字符/条，1,072 条不超过 12 字符，仅 107 条超过 24 字符 |
| 含日文字符的条目 | 1,580 条 | 另有 38 条为纯 ASCII |
| 不同非 ASCII 字符数 | 628 个 | 488 汉字 + 132 假名 + 8 个标点符号 |
| 字形表上限 | 1,792 字形 | `radio_locale.py` 的 `encoded()` 用双字节字形编号，2 字节前缀范围最多 1,792 个字形 |
| 日文 Full 镜像体积 | 872,624 B | 英文 Full 为 843,584 B，日文多 29 KB；基础完整镜像 885,324 B |
| 上游已有中文词条 | 1,028 条可用 | RadioFoundry 基础仓 `core/ui/lang/zh.po`；其中 **1,026 条**与 `ja.json` 的英文 key 精确对应（约 63%） |
| 需要新译词条 | 约 592 条 | 主要是 DM32/fork 新增功能：AES、卫星、信号工具、APRS、模式组合等 |

关键结论：

1. **翻译量不大**：约 1.75 万字符，其中约 63% 可直接复用上游 `zh.po` 的统一术语（信道、区域、静噪、通话、呼号等）；剩余 592 条以英文 key 为主、日文译文为参考补译即可。
2. **英文术语保留很自然**：1,610 个 key 本身是 ASCII，1,580 个日文值中仅 438 条包含英文片段；翻译时先保护 `[A-Za-z0-9/+._-]+` 技术片段，再翻译其余日文/中文片段即可。
3. **字形容量足够**：日文用了 628 个唯一非 ASCII 字符；中文预计使用 700–900 个不同简体字，低于 1,792 上限，但需在生成时统计并校验。
4. **上游已有原生中文能力可参考**：RadioFoundry 仓库本身支持 `CONFIG_LANG_ZH`、带完整 CJK 字库（`cjk_font_data.c`）和 `tools/build_current.py --lang zh`；但其 `zh.po` 只覆盖基础词条，DM32 fork 新增的约 592 条在原生构建中会回退为英文，因此仍需补译。

注意：`ja.json` 中存在部分疑似机翻的日文（例如 `ago → 先日`、`All modes → すべての方法`）。**建议以英文 key 为准、日文仅作理解参考**，避免把日文译文里的歧义带入中文。

## 2. 方案

### 2.1 词条文件：新增 `tools/languages/zh.json`

- 键集合必须与 `es.json` / `ja.json` **完全一致**（`tests/test_dm32_languages.py` 会断言所有非 `en` 语言词条 keys 相等）。
- 生成流程：
  1. 复制 `es.json` 的 key 顺序作为模板；
  2. 导入上游 `zh.po` 中与 key 精确匹配的 1,026 条译文作为底稿；
  3. 对剩余约 592 条，基于英文 key、参考日文译文翻译为简体中文；
  4. 保护英文技术片段不改动；统一全角/半角标点与空格习惯（例如提示语末尾保留原文空格）；
  5. 统一术语表：`Zone`=区域、`Channel`=信道、`Contact`=联系人、`Scan`=扫描、`Squelch`=静噪、`Talkgroup`=通话组、`Trunking`=集群、`Roaming`=漫游、`Hotspot`=热点、`Emergency`=紧急、`Backup`/`Restore`=备份/恢复；`DMR`、`P25`、`NXDN`、`YSF`、`DMR ID`、`APRS`、`GPS`、`VFO`、`OK`、`AES`、`NAC`、`RAN`、`CTCSS`、`DCS`、`DG-ID` 等保持原样。
- 限制：每条编码后不超过 255 字节（`encoded()` 强校验）；中文为 2 字节/字，短词条不受影响，但需重点检查 24 字符以上的 107 条长文本。

### 2.2 字形与编码：扩展 `tools/languages/radio_locale.py`

- 从 GNU Unifont 16.0.04 提取简体中文字形子集，生成 `tools/languages/unifont-zh.hex`（格式同现有 `unifont-jp.hex`，每行 `codepoint:32字节位图`）。
- 修改点：
  - `NAMES` 增加 `zh='简体中文'`；
  - `WIDE` 增加 `'zh'`；
  - `font()` 对 `zh` 读取 `unifont-zh.hex`，字符数校验继续使用 `<= 1792`；
  - `encoded()` 对 `zh` 走现有的双字节字形编号路径（与 `ja`/`ko` 一致）；
  - 若采用上游原生路径而非固定单语目录，则复用 `CONFIG_LANG_ZH` + `cjk_font_data.c`，但无法复用 fork 的单语精简机制，体积与集成方式都不同，按个人单版本方案不推荐。
- 校验：统计所有待用字符的唯一数量，确认 ≤ 1,792，并检查 Unifont 是否覆盖全部字符。

### 2.3 构建与刷入

- 构建环境：Linux 或 WSL + `csky-elf-gcc 14.3.0` 工具链，能联网拉取锁定版本的 RadioFoundry / DM32 源码。当前机器为 macOS ARM64，未安装 `csky-elf-gcc`，Docker daemon 也未运行，不能直接在本机编译。
- 自用最小闭环：
  1. 只编译 `dm32/full`（按需再加 `p25-phase2`）：
     `python3 tools/languages/build.py --board dm32 --variant full --lang zh --out dist`
  2. 产物通过刷机页的自选镜像入口（`flash.build.own_image` 的 `.bin` + `flash.build.own_manifest` 的 `.json`）写入电台，不必先改动站点正式预设。
  3. 校验：`stack-check`、镜像大小、模拟模式、真机读写频/刷机/卫星页功能验证、屏幕 16 列宽下是否截断。
- 预计体积：日文 Full 比英文大 29 KB；中文预计再增加 15–30 KB（约 890–900 KB），Full 版预计可容纳，但所有精简模式变体需逐个体积核验。

### 2.4 若要面向所有用户上线（二期，暂不做）

- 上游 `dm32-languages.zip` 只包含 5 种语言，`tools/languages/install_dm32.py` 严格校验文件集合与摘要；新增 `zh` 需要：
  - 让 34 个 DM32 变体都生成 `zh` 镜像与 manifest；
  - 修改 `install_dm32.py`、`index.py`、`sync-firmware.yml` 对归档语言集合的假设；
  - 在 `static/js/flasher/languages.js` 增加 `zh: '简体中文'` 及对应测试；
  - 自定义构建（`custom.py`）与全量站测试同步调整。
- 维护成本高：每次上游发版都要重建 34 个变体的中文镜像，或推动上游把 `zh` 纳入正式语言包。

## 3. 风险与待定项

1. 日文译文本身可能有误译，不能逐字直译；必须以英文 key 核对。
2. 字形上限 1,792：若中文用字超过上限需缩减同义字或改字形方案。
3. 翻译长度：虽中文通常不长于日文，但长提示语仍可能超出屏幕/缓存限制，应逐条检查。
4. 版本漂移：上游新增词条后需要持续补齐 `zh.json`，并同步字形表。
5. 真机验证：尚无真机中文渲染/按键测试，正式使用前需要实机确认。

## 4. 验收清单（实施时）

- [ ] `zh.json` 的 key 与 `es.json` 完全一致，无空译文；
- [ ] 英文技术短语未被翻译或改写；
- [ ] `font('zh', ...)` 字符数 ≤ 1,792，无缺失字形；
- [ ] `python3 -B -m unittest discover -s tests -p test_dm32_languages.py` 与 `tests/test_radio_locale.py`、`tests/test_dm32_languages.py` 全部通过；
- [ ] `dm32/full` 中文镜像可生成、`stack-check` 通过、manifest SHA-256 校验通过；
- [ ] 模拟模式及真机验证：刷机、更新、读写频、卫星页推送均正常；
- [ ] 记录镜像体积与关键界面截图。

## 5. 涉及文件索引

- 词条：`tools/languages/ja.json`、`es.json`、`zh.po`（上游参考）
- 字形与语言：`tools/languages/radio_locale.py`、`unifont-jp.hex`、`unifont.hex`、`UNIFONT-LICENSE.txt`
- 构建/发布：`tools/languages/build.py`、`custom.py`、`index.py`、`install_dm32.py`、`.github/workflows/sync-firmware.yml`
- 站点展示：`static/js/flasher/languages.js`、`data/firmware-languages.json`、`firmware/languages/dm32/`
- 测试：`tests/test_dm32_languages.py`、`tests/test_radio_locale.py`、`generator/firmware-languages.test.mjs`
