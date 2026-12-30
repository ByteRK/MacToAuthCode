# 页面重构档案（2026-12）

本目录保存 **2026-12-23 至 2026-12-24** 这次管理后台页面重构与内部实现改造的完整交付档案。它是一份**带时间戳的快照**：记录当时的设计规范、改造清单、验收结论与测试报告，便于回看“为什么这样做、当时验收了什么、还留下什么”。

> 当前项目的常规技术说明已迁到 `docs/` 根目录：[技术文档总览](../README.md)。当本档案与当前源码、测试或 `.agents/` 中的规则不一致时，**以源码、测试和 `.agents/` 为准**，并同步更新当前文档。

## 后续变更（2026-12-24，v2.1.0）

> 本节记录档案交付后的后续变更。下面各文件正文保留当时交付状态；与本次变更冲突的旧结论（如“旧管理接口保留”“旧导出别名保留”“旧后端 404 回退”“93 用例 / 79 项 E2E 是当前结果”）以本节与 `docs/` 当前文档为准。

- **版本**：`2.1.0`（计划 tag `v2.1.0`）；Web 构建已重建（01:28），包含 D-15 表单对齐修复与 2.1.0。
- **管理端旧接口/兼容层已移除**（仅冻结 `/api/device/authorize` 与 `/healthz` 保留兼容承诺）：删除 9 条旧管理端路径（`GET /api/admin/allocations`、`GET /api/admin/logs`、`GET /api/admin/log-archives`、`GET /api/admin/pids/remarks/export`、`POST /api/admin/import/preview`、`POST /api/admin/import`、`GET /api/admin/export/template`、`/export/assigned`、`/export/logs`）；新路径为 `POST /api/admin/imports/preview`、`POST /api/admin/imports`、`GET /api/admin/imports/template`、`GET /api/admin/exports/assigned`、`GET /api/admin/exports/pid-remarks`、`GET /api/admin/records/log-archives`；`page_size`、单数 `action`、导入 snake_case 字段与前端旧后端 404 回退一并移除。当前接口见 [../api.md](../api.md)；历史正文见 `01` §7、`03` A8/B6/C8/F7、`04` §6。
- **自动化测试**：Vitest **19 文件 / 95 用例**（01:27:51 全通过；`records-api` 14 项，含旧端点已登录 404、未登录仍先 401、别名忽略、imports camelCase/`fileName` 回退、新导出/归档/模板）；`yarn typecheck` 通过；`yarn build` 01:28；冻结基线 `ok:true`（01:27:57）。
- 干净克隆 / CI（无 `data/`）：两个真实快照用例自动跳过（`db-migration` 真实数据副本、`records-api` 真实归档）→ **93 passed + 2 skipped**；本地含 `data/` 时 95 全通过。不要移除跳过保护或提交真实数据。
- **E2E 第 4 轮**：在 `2.1.0` 新构建（dist 01:28:10/01:28:11）与只读旧基线源（`QA_LEGACY_DATA_DIR=.qa/tmp/e2e-baseline-source`，由迁移前 v2 备份 + 旧归档重建）上重跑 full：**79/79 PASS，0 FAIL，0 SKIP，0 defects，1 warning（A11Y-09 触控目标提示）**；runId `full-20261224-012818`（01:28:18–01:35:25）；axe 5 页 0 violations；90 张截图；基线源前后 sha256 未变（`originalDataTouched=false`）。`baseline` 套件已退役（`--suite=baseline` 退出码 2）；历史三轮 54/79→77/79→79/79 与 D-15 几何 13/13 保留为沿革。
- **发行包部署指引**：新增 `deploy/DEPLOYMENT.md`；`yarn package:standalone` 将其复制到 `release/AuthCodePlatform/DEPLOYMENT.md`；tag workflow 在打包前执行 `Verify Deployment Guide In Package`（文件存在且 ≥1,000 字节，否则失败）。2026-12-24 01:36 已在 Windows 本机打包成功并冒烟：`release/AuthCodePlatform/` 含 exe、`public/`、`deploy/`、`config.example.json`、包根 `DEPLOYMENT.md`（11,206 B）；单文件 exe `/healthz` 200、`/login` 200、管理员登录 200；带 Cookie 旧路径全 404、未登录旧路径 401。Linux 与 **macOS x64** 由 tag workflow 构建（`macos-15-intel`；arm64 runner 容量紧张，Apple Silicon 经 Rosetta 2 运行）；打包重建 `dist/`（01:36，同源码），E2E 报告仍是 01:28 构建，不改变结论。
- **真实数据**：`data/` 仍为 v3 且持续被业务使用（00:50 快照审计 33；后续最新观测 35），旧 297 授权码 / 91 已分配 / 2 legacy 批次 / 22 行保留；完整 E2E 改用只读基线源，不再直接用 live data。

## 后续变更（2026-12-28）

- 批量导入新增“导入环境”选择（正式环境默认 / 测试环境在最终 PID 后追加 `_test` / 开发环境追加 `_dev`）；`POST /api/admin/imports/preview` 与 `POST /api/admin/imports` 新增 `environment` 字段（缺省 `prod`，也接受中文标签）。预览去重、`import_batch_rows.pid` 与 `auth_codes.pid` 均使用追加后的最终 PID（默认 PID 同样适用），页面切换环境后自动重新检查。该选择是否显示由配置文件 `importEnvironmentEnabled`（默认 `false`）控制；默认关闭时页面隐藏选择并复位为正式环境，服务端同时强制按 `prod` 导入；显式设为 `true` 才启用测试/开发环境。
- 导入环境选择时文档：[../api.md](../api.md) §5、[../data-and-records.md](../data-and-records.md) §5.1–5.3、[../development.md](../development.md) 测试地图。`yarn test` = **19 文件 / 97 用例**（本地含 `data/`）；现有导入 E2E `--only=import` 13/13 通过，完整全量 E2E 仍为上方 2026-12-24 第 4 轮 79/79 的历史记录（本次功能变更未重跑全量；测试与全量结果随后由下方登录记忆补记更新）。
- **登录页“记住账号和密码”**（2026-12-28）：按用户明确需求新增复选框；仅勾选且登录成功后将管理员账号与密码保存在当前浏览器 `localStorage`，退出/新浏览器会话自动填入；登录失败不写入，取消勾选立即清除；密码仍为隐藏输入。当前 `.agents/frontend.md`、[../architecture.md](../architecture.md) 与 [../development.md](../development.md) 已同步；验证为 Vitest **20 文件 / 100 用例**、完整 E2E **80/80 PASS**（`AUTH-09`、`A11Y-02`；0 defects、1 条非阻断 A11Y-09 warning；axe 5 页 0 violations；runId `full-20261228-153420`，报告 `artifacts/e2e-report.json`）。

## 后续变更（2026-12-30，v2.3.0 数据联动 / v2.4.0 云端产品备注）

- **v2.3.0 数据联动**：新增数据上报（常规模式定时/手动向 Casdon 上报归档与主库快照）、本地镜像模式（`deploymentMode: "mirror"` 禁用分发与上报，通过“数据快照”导入完整包并自动备份/回滚）；接口与数据语义见 [../api.md](../api.md)、[../data-and-records.md](../data-and-records.md)、[../operations.md](../operations.md)。
- **v2.4.0 云端产品备注**：新增 `deviceRemarksPull` 拉取、schema v4（`cloud_pid_remarks`/`cloud_pid_remarks_meta`/`effective_pid_remarks`，云端 > 本地 > 空）与 PID 清单云端状态条、只读云端行/徽标、“立即拉取”；接口见 [../api.md](../api.md) §6.8，运维见 [../operations.md](../operations.md)。
- 当前 Vitest **30 文件 / 209 用例**（干净克隆 207 passed + 2 skipped）；`yarn typecheck`、`yarn build`、冻结接口 `ok:true`、文档链接检查通过。旧全量浏览器 E2E 本次未重跑；新增云端备注已通过真实双端 HTTP 联调与 PID 页浏览器冒烟（浅/深色、390px 移动端）。

## 档案内容

| 文件 | 内容 | 适合什么时候读 |
|---|---|---|
| [01-规范与改造清单.md](01-规范与改造清单.md) | 设计摘要、页面与交互改造、配置驱动记录模型、导入批次聚合、迁移、接口适配、关键代码示例、扩展手册与风险 | 想知道重构范围、设计取舍、接口/数据改造方案，或按扩展手册继续开发 |
| [02-design-system.md](02-design-system.md) | `Porcelain & Pine` 设计规范、Apple HIG 引用、Tokens/字号/间距/配色实算、按钮/表单/表格/弹层/布局/交互/可访问性/图标/响应式、设计审查与残留项 | 改视觉、组件、样式、交互或做设计评审时；日常约束先看 [.agents/frontend.md](../../.agents/frontend.md) |
| [03-验收清单.md](03-验收清单.md) | 按冻结接口、迁移、样式、配置、导入聚合、交互、测试逐项核对的结果与证据索引 | 想确认“需求是否都被覆盖、证据在哪里”时 |
| [04-使用测试报告.md](04-使用测试报告.md) | 测试范围/环境/数据隔离、Vitest、迁移与聚合证据、三轮 E2E、axe、缺陷与修复（含交付后 D-15 表单对齐）、兼容结论、遗留风险、复现命令 | 想了解测试方法、结果、历史缺陷与已知风险时 |

## 状态摘要（交付时 2026-12-24 01:00 + v2.1.0 后续复跑）

- **v2.1.0 后续复跑（历史，2026-12-24 01:28:18–01:35:25）**：旧管理端接口/别名/404 回退已移除后的新构建（`2.1.0`，dist 01:28:10/01:28:11，含 D-15）在只读旧基线源（`QA_LEGACY_DATA_DIR=.qa/tmp/e2e-baseline-source`）上跑 full：**79/79 PASS，0 FAIL，0 SKIP，0 defects，1 warning（A11Y-09 非阻断）**；axe 5 页 0 violations；90 张截图；**19 文件 / 95 用例**（01:27 终跑）；`yarn typecheck` 通过；冻结 `ok:true`。**v2.0.4 交付时“D-15 后未重跑全量 E2E”的旧 caveat 已消除**（历史 00:19 的 79/79 仍是当时构建记录）。详见顶部“后续变更”与 `04` §4.5。
- 重构交付版本：`2.0.4`；共 **11** 个管理后台页面 + 登录/404。
- 自动化测试：**19 文件 / 93 用例全部通过**（`yarn test`，2026-12-24 00:50 终跑）；`yarn typecheck`、`yarn build` 通过。
- 浏览器 E2E（交付时）：**11 suites / 79 cases / 79 通过，0 失败 0 跳过，0 defects，1 条非阻断触控 warning**；axe 5 页 0 violations；三轮 54/79 → 77/79 → 79/79（构建 00:19）。
- 交付后补丁：用户反馈“部分输入框有底部描述时不对齐”→ 共享 `.field-stack` 改 flex column、多列表单 `align-items:start`；真实 Chrome 1848×918 几何检查 **13/13**、`design-system.test.ts` 5/5；全量 Vitest 93/93。全量 E2E 未在补丁后重跑，故保留原 79/79 记录并单独给出补丁验证（详见 `04` §4.4、`01` §8.6）**（以上为 v2.0.4 当时；已由 v2.1.0 第 4 轮在含 D-15 的 2.1.0 构建上重跑 79/79 通过，见首条与 `04` §4.5）**。
- 真实 `data/`：交付后于 00:31:55 首次启动自动迁移到 v3（备份 `data/backups/pre-migration-v2-20261223-163155.db`）；操作员随后测试生产计数新增 2 条审计，旧 297 授权码 / 91 分配 / 2 legacy 批次 / 22 行保留。详见 `04` §3.3。
- 当前已知非阻断残留：设计审查保留 **3 项 Medium / 7 项 Low**（[02 §11](02-design-system.md)）；真实 ADB/Telnet 硬件、完整读屏、200% 缩放等未纳入自动验收；详见 `04` §7。

## 证据与产物说明

- 报告中的 `artifacts/...` 指仓库工作目录下的**本地验收产物**（E2E 报告、axe JSON、截图、几何验证、迁移日志等）。它们可由 `docs/development.md` 中的测试/验证命令重新生成，按新版 `.gitignore` **不纳入 Git**；正式结论与数字已沉淀在本目录的 Markdown 中。
- QA 的浏览器自动化工具在 `.qa/`（隔离依赖、临时数据副本、日志），属于本地测试设施，也不纳入 Git；可复用的测试代码在 `tests/e2e/`。
- 原始 `data/` 是运行数据与敏感备份，不纳入 Git，请勿在仓库测试中直接修改；测试使用隔离副本。

## 维护约定

1. 本目录是**历史交付档案**，以保留当时结论为主；不要为了“看起来新”而静默改写历史数据。
2. 交付后的重要补丁（如 D-15 表单对齐）已追加到相应文档末尾/复审记录，并同步 `docs/` 根目录的当前技术文档与 `.agents/`；后续变更优先更新当前文档，必要时在本目录追加带日期的补充记录。
3. 引用本目录的文档请使用相对链接；跨出本目录时使用 `../`、`../../.agents/`、`../../AGENTS.md`。修改目录结构后请全仓检查旧 `docs/0x` 路径引用。
4. 当前开发、测试、迁移、前端约定与易错点：从 [docs/README.md](../README.md) 或 [AGENTS.md](../../AGENTS.md) 进入。
