# Fork 剥离多机型、仅保留 DM32 的评估

- 状态：**评估稿**（2026-12-29，尚未改动代码）
- 目标：把当前 fork 收敛为**只支持 Baofeng DM-32UV（代码中的 `dm32` board，即 DM32 / DM32UV）**的站点与刷机工具，保留四类能力：
  1. 固件烧录（install）
  2. 固件更新（update）
  3. 读写频（codeplug 编辑器 + 刷机页备份/恢复）
  4. 卫星数据（TLE 页面及 USB/BLE 推送）
- 结论：**可行，难度中等偏低**。技术上没有硬阻塞，主要是“大扫除 + 数据/测试收敛”，但需要注意前端共享模块与上游同步工作流的耦合。建议分两阶段做：先做数据/目录/入口收敛（低风险、快速见效），再按需做协议代码瘦身。

## 1. 仓库里多机型内容盘点

当前仓库携带 11 个 `radios.json` 机型 / 48 条 `releases.json` 发布项 / 47 份语言包：

| 位置 | 现状 | 仅保留 DM32 后 |
| --- | --- | --- |
| `data/releases.json` | 48 条：`dm32` 34 条 + 其他 14 条（dm36、dm1701、mduv390-5w/10w、md9600×2、dm1801pro、db25d×3、rt10、md380-uhf/vhf） | 34 条 DM32（含 34 个变体） |
| `data/radios.json` | 11 个机型 | 1 个 `dm32` 条目 |
| `data/firmware-languages.json` | 47 个发布包 × 5 语言 | 34 个 DM32 包 × 5 语言 |
| `firmware/languages/` | 172.7 MB；`dm32` 占 126.1 MB，其余 9 个机型目录共约 45.4 MB | 仅 `dm32/`（约 123 MB） |
| `firmware/` 其他机型目录 | `db25d`、`dm36`、`dm1701`、`dm1801pro`、`md380-uhf/vhf`、`md9600`、`uv390`、`rt10`、`rt1000`、`rt950`、`ic705` 等（约 32 MB） | 删除 |
| `firmware/{tetra,extended-radio}/` | 含其他机型的实验镜像 | 只保留 DM32 文件或整体移除（见第 3 节决策） |
| `data/flash-dm36.json` | DM36 专用 | 删除 |
| `data/flash-boards.json` | 1.9 MB；含 8 个 board、20 个 C7000 profile、`f4stub` 等 | 仅保留 `dm32` board/profile/codec_maps 及共享字段 |
| `data/extended-radio.json`、`data/tetra.json` | 含 dm36/mduv390/dm1701/md9600/dm1801pro/db25d | 仅保留 `dm32` 键或整体移除 |
| `flash/rt950/`、`flash/rt1000/`、`flash/ic705/`、`flash/radtel.js` | 3 个其他机型的独立刷机页 | 删除（约 5 MB，以 `flash/rt950` 为主） |
| `codeplug/index.html`、`en/codeplug/index.html` | 含 RT-950 刷机按钮及部分未用文案 | 去掉其他机型入口/文案 |
| `index.html`、`en/index.html` | 首页（已主要是 DM32 内容） | 基本不动，仅清理其他机型链接或文案 |
| `satellite/` | DM32 卫星 TLE 页面（USB/BLE 推送） | 保留 |
| `static/cps/` | DM32 写频编辑器快照 | 保留 |
| `android/`、`ios/`、`mobile/`、`electron/` | DM32 专用外壳/适配（包名即 dm32cps） | 保留 |
| `tools/stage_rt950.py`、`tools/sync_experimental.py` 等 | RT-950 暂存、MD-UV390/DM36 实验固件同步 | 删除或裁剪 |
| `.github/workflows/extended-radio.yml`、`publish-flasher.yml` 的 RT-950/实验同步步骤 | 含多机型矩阵 | 裁剪到 DM32 或删除 |

## 2. 前端代码层面的依赖关系

`static/js/flasher/` 是一套按“后端”抽象的通用刷机框架，DM32 实际走的是 `c7000-stub` 路径：

**DM32 必须保留的核心模块**
`app.js`、`c7000ui.js`、`c7000.js`、`c7000v1.js`、`stub.js`、`link.js`、`ble.js`、`usbserial.js`、`nativeserial.js`、`bfloader.js`、`stockfw.js`、`vendorfile.js`、`explain.js`、`decide.js`、`codecsave.js`、`codecmap.js`、`plan.js`、`manifest.js`、`backup.js`、`restore.js`、`update.js`、`readers.js`、`protect.js`、`lz4.js`、`bytes.js`、`zip.js`、`dom.js`、`langsuggest.js`、`languages.js`、`releases.js`、`custommodes.js`、`select.js`、`variant.js`、`version.js`、`dom` 等通用层，以及 `c7000-stub.json`、`static/cps/*`、`tletool.js`、`satellite-radio.js`。

**主要服务其他机型、可移除或裁剪的模块**
- `dfu.js`、`f4stub.js`、`origbackup.js`、`origversion.js`、`fake.js`、`netmode.js`：STM32 / AnyRoad DFU、F4 stub、USB 网络等路径（DM32 不用 WebUSB/DFU）。
- `iap.js`、`iapui.js`、`usmart.js`：DB25-D PRO 的 IAP 更新模式与 USMART 控制台（DM32 的 `update_mode` 是 `baofeng`，走 `bfloader.js`）。
- `c7000ui.js` 内仍有按 `board` 分支的 DB25-D/DM-1801 Pro/RT-10 逻辑、以及 i18n 里的其他机型文案；可后续渐进裁剪，不必第一阶段就动。
- `app.js` 的 `loadData()` 目前会加载 `flash-dm36.json` 并把其内容合并进 `flash-boards.json`，删除该文件时必须同步改这里，否则启动即 404。
- `static/js/flasher/languages.js` 的 5 语言映射需保留；`data` 裁剪后，`generator/firmware-languages.test.mjs` 等测试若仍遍历所有 `releases` 会自动只覆盖 DM32，但显式引用其他机型的断言要删除或调整。

## 3. 三种可选的“保留程度”

| 方案 | 内容 | 后续实验功能（DM32 的 extended-fm/tx、TETRA RX、Signal Tools、Eye Candy） | 难度 |
| --- | --- | --- | --- |
| A. 数据/入口精简（推荐第一步） | 删除其他机型目录、页面、发布条目、语言包、测试与同步步骤；保留通用 JS 框架（其他机型代码成为不触发的死分支） | 保留 DM32 实验功能 | 低–中，改动集中在 JSON、目录、页面链接、工作流和少量加载逻辑，不碰 DM32 刷机路径 |
| B. A + 代码级瘦身 | 在 A 基础上删除 `dfu/f4stub/iap/usmart/fake.js` 等模块，裁剪 `app.js`/`c7000ui.js` 的其他机型分支与 i18n 文案，重跑全部测试 | 保留 DM32 实验功能 | 中，需重构共享模块、更新测试和源码断言，回归风险高于 A |
| C. B + 只保留核心四能力 | 再把 DM32 的扩展/实验镜像（`extended-radio`、`signal-tools`、`tetra` 等）也去掉，仅留标准固件与卫星变体 | 删除 | 中–高，可再删约 30 MB 与 `extended-radio.yml`、TETRA 相关测试/页面 |

建议：
- 若要尽快得到“干净、只看到 DM32”的站点，先做 **方案 A**；日常体验已完全是 DM32。
- 若希望长期跟随上游、合并冲突尽量小，**不建议**方案 B 大删共享框架；可只删明确无人调用的模块，保留 `backends.js` 抽象和通用模块注释。
- 方案 C 适合确定不需要实验固件、只想保留稳定发布与卫星能力时再做。

## 4. 工作量与风险点

1. **上游同步工作流耦合**
   - `sync-firmware.yml` 已经是 DM32 专用（拉取 DM32 的 bin、manifest、`dm32-languages.zip`、CPS zip），保留即可；但 `publish-flasher.yml` 目前还会运行 `tools/sync_experimental.py`（MD-UV390、DM36）并暂存 RT-950 页面、跑 `test_rt950_rosa.py`。删掉多机型后要移除这些步骤及对应测试。
   - `tools/set_firmware.py` 重写 `releases.json` 时会保留 `other_boards` 列表；删除其他机型后该列表为空，行为兼容。
2. **测试面大**
   - 站点 node 测试约 180 项、生成器测试约 78 项，其中直接针对其他机型的文件包括 `tests/rt950-*.test.mjs`、`tests/ic705.test.mjs`、`tests/rt10-keys.test.mjs`、`tests/tetra-*`（若方案 C）以及 `generator/{dm1701,dm36-release,md9600,uv390,rt1000}-*.test.mjs`、`generator/multiboard-auto.test.mjs` 等；还有 `phase2-flasher`、`firmware-languages`、`backup-and-cable`、`tests/test_rt950_*.py` 中夹带的其他机型引用。
   - 删除是机械性的，但需要逐项确认剩余测试仍覆盖 DM32 的刷机、更新、备份/恢复、写频、卫星推送、BLE、PWA、离线包与发布校验。
3. **页面与文案**
   - `flash/index.html` 及各语言版本的 `i18n` JSON 里有大量其他机型文案，删数据后界面不再显示其他机型，但冗余文案可保留（无功能影响）；若要彻底清理需同步更新语言页与 `tests` 中的文案断言，工作量大但风险低。
4. **固件/语言包同步**
   - `install_dm32.py` 校验 `dm32-languages.zip` 中 34 变体 × 5 语言，与机型裁剪无关；只要 `data/releases.json` 里仍保留 DM32 的 34 条，同步流程无需改动。
5. **体积**
   - 仅删除其他机型固件/语言包/页面可减少约 **80–85 MB** 工作树文件；若方案 C 再去掉 DM32 实验目录约再减 **30 MB**。
   - 但 `.git` 历史约 1.5 GB，不会因删除文件变小；要减小克隆体积需 `git filter-repo` 重写历史（高风险，不建议在上游持续合并期间做）。
6. **不能误删的 DM32 资产**
   - `firmware/dm32/` 的 34 个发布与 `firmware/languages/dm32/`、`static/cps/`、`downloads/dm32-codeplug-editor-offline.zip`、`downloads/codeplug-editor-en-ble.html`、`data/amsat-tle.txt`、`tools/bluetooth_cps.py`、`tools/sync_cps.py`、`tools/offline_zip.py`、`tools/serve_flasher.py`、`tools/make_pwa.py`、移动/桌面外壳。

## 5. 建议实施顺序（待确认后执行）

1. **数据与目录收敛（方案 A）**
   - 从 `releases.json` 删除 14 条其他机型记录；`radios.json` 只留 `dm32`；`firmware-languages.json` 只留 DM32 的 34 个 digest；裁剪 `flash-boards.json` 到 DM32 + 共享字段（或保留整份数据但删 `boards` 中其他项，需核对运行时不缺字段）；删除 `flash-dm36.json`、`extended-radio.json`/`tetra.json` 的非 DM32 键；
   - 删除 `flash/rt950`、`flash/rt1000`、`flash/ic705`、`flash/radtel.js`，清理 `codeplug` 页 RT-950 按钮及首页/刷机页的对应入口；
   - 删除其他机型固件与语言包目录；删除 `tools/stage_rt950.py`、`tools/sync_experimental.py` 及 `publish-flasher.yml` 对应步骤；
   - 删除其他机型测试文件与断言，更新 `tests/test_sync_cps_radios.py`、`test_dm32_languages.py`、`generator/firmware-languages.test.mjs` 等；
   - 跑全套测试 + 构建预览页校验 DM32 核心流程。
2. **代码级瘦身（可选，方案 B）**
   - 按模块删除 `dfu/f4stub/iap/usmart/fake.js` 等，重构 `app.js`、`c7000ui.js` 的加载与分支；
   - 清理未用 i18n key；
   - 更新 `tests/*.mjs` 与 `generator/*.mjs` 中的源码/行为断言。
3. **是否剥离 DM32 实验功能（方案 C 决策）**
   - 明确是否保留 extended-fm/tx、TETRA RX、Signal Tools、Eye Candy；若不需要，再删除对应目录、数据、工作流、测试与页面入口。

## 6. 需要确认的问题

1. DM32 的实验固件（extended-fm/tx、TETRA RX、Signal Tools、Eye Candy）要保留还是全部去掉？
2. 是否保留 `flash/index.html` 的 5 种页面语言（es/en/ja/ko/ru），还是只留 es/en（页面语言与固件语言是两个不同维度，固件 5 语言建议保留）？
3. 移动端/桌面端外壳（android/ios/electron）是否继续保留？（当前已是 DM32 专用，建议保留）
4. 是否接受第一阶段保留通用 JS 框架里的多机型死代码（方案 A），还是希望一次做到代码级清理（方案 B）？

## 7. 验收标准（方案 A）

- 站点所有页面不再出现 DM32 以外机型可选或可下载；
- `flash/index.html` 及各语言刷机页只显示 Baofeng DM-32UV 与 34 个 DM32 变体（或按决策保留的实验变体）；固件语言仍为 5 种；
- DM32 的刷机、更新、备份/恢复、写频编辑器（BLE + USB）、卫星 TLE（USB + BLE）全部可用；
- 自动同步 `Sync firmware` 与 `Publish flasher` 工作流恢复通过，发布后线上校验步骤通过；
- 全套保留的 node / Python 测试通过，无指向已删除机型/文件的死链或 404。
