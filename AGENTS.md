# AGENTS.md — AI 项目入口与阅读路由

> 本文件是**路由入口**，不是完整说明书。先读本页，再按任务打开 `.agents/` 或 `docs/` 的对应文件；不要一次把全部文档塞进上下文。
>
> 阅读优先级：用户本次明确要求 → 本页红线 → 任务对应的 `.agents/*.md` → 当前源码与测试 → `docs/` 技术文档 → `docs/page-redesign/` 历史快照。若文档与源码/测试冲突，先核实并同步文档。

## 0. 30 秒概览

- **产品**：授权码分发平台。管理员浏览器后台负责授权码库存、PID 备注与分发开关、生产计数、批量导入、ADB/Telnet 写入、分配与操作记录；设备按 PID + MAC 领取授权码。常规模式可定时/手动向 Casdon 上报主库快照与变化的归档；配置后可从 Casdon 定时/手动拉取云端产品备注（云端优先、本地兜底，normal/mirror 都可用）；`deploymentMode: "mirror"` 本地镜像模式禁用分发与上报，支持导入完整快照并在本地查看。功能说明见 [README.md](README.md)。
- **数据联动**：`shared/data-link.ts`（包/清单/状态类型）、`server/services/tar-gzip.ts`、`snapshot-utils.ts`、`data-upload-service.ts`、`mirror-service.ts`、`server/routes/data-link-routes.ts`、`web/views/SnapshotsView.vue`、`web/styles/pages-snapshots.css`；页面 `/snapshots` 仅镜像模式可见。快照/归档包格式与 Casdon 端接口见 `casdon_service/docs/api.md` §5（两仓库只通过版本化快照包契约联动，互不 import）。
- **云端产品备注**：`shared/device-remarks.ts`、`server/config.ts`（`parseDeviceRemarksPull`）、`server/services/device-remarks-pull-service.ts`、`server/routes/device-remarks-routes.ts`、`web/api/deviceRemarksApi.ts`、`web/views/PidManagementView.vue`；迁移 v4 新增 `cloud_pid_remarks`、`cloud_pid_remarks_meta` 与视图 `effective_pid_remarks`（云端 > 本地 > 空），所有备注读取统一走该视图，本地写入仍写 `pid_metadata`；状态/手动接口 `/api/admin/device-remarks/{status,sync}`。契约见 `casdon_service/.tmp/device-remarks-contract.md` 与 [docs/api.md §6.8](docs/api.md)。
- **技术栈**：Node.js ≥ 22.5（`node:sqlite`）+ TypeScript + Fastify 5；Vue 3 + Element Plus 2 + Vite；Yarn 1.22（`packageManager` 已锁定，不要用 npm/pnpm，不要提交 `package-lock.json`）；单管理员、HTTP、无 Electron。
- **版本**：`package.json` = **`2.4.0`**（tag `v2.4.0`）；分支 `master`；提交、推送与标签状态以 `git` 为准。`2.4.0` 新增云端产品备注拉取与 schema v4（云端备注优先、本地兜底）；`2.3.0` 含数据上报、归档分离同步、本地镜像模式与数据快照导入；`2.2.0` 含登录“记住账号和密码”与可配置的导入环境 PID 后缀（`importEnvironmentEnabled`）；`2.1.0` 含“移除旧管理端接口/别名/回退 + 发行包携带 `DEPLOYMENT.md`”变更（见 [docs/page-redesign/README.md](docs/page-redesign/README.md) 顶部补记）。
- **文档结构**：
  - [README.md](README.md)：只写**产品功能**，不放架构/命令/接口等技术细节；底部有完整文档指引（含部署指引）。
  - [docs/README.md](docs/README.md)：**当前技术文档**总览（架构、运维、数据/记录、接口、开发）。
  - [deploy/DEPLOYMENT.md](deploy/DEPLOYMENT.md)：**最终用户部署指引**；独立发行包根目录随附，tag workflow 校验。
  - [docs/page-redesign/README.md](docs/page-redesign/README.md)：**2026-12 页面重构档案**（原 `docs/01`–`04` 已迁入，带日期快照；顶部有 v2.1.0 后续变更补记）。
  - `.agents/`：**当前开发规则、细节与注意事项**（本页按需路由的落点）。
  - `tests/e2e/`：可复用的真实浏览器 E2E 测试代码；`.qa/` 是本地隔离环境；`artifacts/` 是本地验收产物（后两者不纳入 Git）。

## 1. 每次改动先守的红线

1. **冻结接口不可破坏**：常规模式下 `POST/OPTIONS /api/device/authorize` 与 `GET /healthz` 的路径、方法、参数、响应、鉴权、错误码与时序不得改变；这是**唯一**保留兼容承诺的接口面。显式 `deploymentMode: "mirror"` 时设备接口、ADB/Telnet、PID 分发开关、生产计数任务启停路由不注册（未匹配 API 404），且 `DistributionService` 服务层拒绝分配、不上报、不自动归档；这是该冻结规则的显式例外。冻结基线 `tests/fixtures/frozen-endpoint-baseline.json` 中 `distribution-service.ts` 的哈希已随镜像守卫更新，其余片段/依赖不变；改后跑 `node scripts/verify-frozen-endpoints.mjs`、`tests/device-api.test.ts`、`tests/endpoint-contract.test.ts` 与 `tests/mirror-routes.test.ts`。云端产品备注拉取与 `/api/admin/device-remarks/*` 属于管理端/出站能力，不改变冻结设备接口与 `/healthz`；normal/mirror 都可用，未配置时不建定时器、不发请求。详见 [docs/api.md](docs/api.md)。
2. **管理端只有当前一套接口，旧接口不得回归**：v2.1.0 已移除 9 条旧管理端路径（`/api/admin/allocations`、`/logs`、`/log-archives`、`/pids/remarks/export`、`/import/preview`、`/import`、`/export/template|assigned|logs`）、`page_size`、单数 `action`、导入 snake_case 字段与前端旧后端 404 回退。这些路径没有路由、不会返回旧 payload：**已登录访问 → 404 `{success:false,message:'接口不存在'}`；未登录访问 → 仍先被 `/api/admin/*` 全局鉴权拦截返回 401**（`{success:false,message:'未登录或登录已失效'}`），不是 404。**不要以“兼容”为名加回旧路径、别名、回退或旧 payload**。当前路径/约定见 [docs/api.md](docs/api.md) §1/§4–§6，导入只认 camelCase（`fileName` 缺省回退上传文件名）。
3. **数据安全**：不要删除/重置/覆盖真实 `data/`；测试只用副本并复制 `-wal`/`-shm`。已应用的 v1–v4 迁移不可修改（checksum 校验），只能新增版本；旧表只增/回填、不改写。交付时真实库仍是 v3 并被业务持续使用；首次以本版本启动会自动升级到 v4（先备份 `pre-migration-v3-*.db`，新增云端备注表/视图，旧表数据不变）。镜像模式必须使用独立部署与独立 `dataDir`，不要指向真实供应商数据目录；镜像导入先自动备份到 `backups/pre-mirror-import-<stamp>.db` 与 `<stamp>-archives/`，再替换数据与归档（含 v4 云端备注表与 sync meta）。上报令牌与云端备注拉取令牌都只存在 `config.json` 中，不写数据库/状态文件/日志/接口响应；错误需脱敏；不要把真实供应商数据或令牌写入测试/文档。
4. **前端约束**：样式只用 `web/styles/` 的 Tokens/公共类，页面与组件禁止 `<style>`/散落色值；图标只能用本地 FontAwesome 7 Pro 子集（无 Lucide/其他图标库，不新增 glyph）；视图禁止直接 `fetch`/`/api/` 与 `ElMessage(Box)`；表单 `.field-stack` 必须 flex column，多列网格 `align-items:start`，禁止回退 Grid 自动行。PID 清单页云端状态条/云端只读行样式只放 `web/styles/pages-workbench.css`（tokens/`color-mix()`，无原始色值）；云端行不可本地编辑。详见 [.agents/frontend.md](.agents/frontend.md)。
5. **发行包与部署指引**：独立发行包根目录必须携带 `DEPLOYMENT.md`（源 `deploy/DEPLOYMENT.md`，由 `tools/build-standalone.mjs` 复制）；tag workflow 在打包前执行 `Verify Deployment Guide In Package`，缺失或 <1,000 字节即失败。改包内容、启动、服务安装、备份/升级/回滚步骤时同步该文件与 [docs/operations.md](docs/operations.md)，不要绕过校验或漏出包外。详见 [.agents/configuration.md](.agents/configuration.md)、[.agents/git-release.md](.agents/git-release.md)。
6. **功能与文档边界**：README 只写功能；技术内容写 `docs/`；`deploy/DEPLOYMENT.md` 是最终用户部署指引；`docs/page-redesign/` 是历史快照（重要后续变更以顶部日期补记，不静默改写历史结论），当前规则写 `.agents/` 与 `docs/`。改文档结构后必须全仓检查旧 `docs/0x` 引用与旧接口路径。
7. **验证不能省**：改代码后按 [.agents/development.md](.agents/development.md) 的最低验证集执行；不要为了通过而弱化断言、跳过失败或伪造结果。改冻结接口/迁移/记录配置时，类型检查、全量 Vitest 与相关 E2E 必须重跑。
8. **注意当前数据状态与 E2E 基线**：真实 `data/` 已于 2026-12-24 00:31:55 自动迁移 v3，之后一直随业务使用变化（00:50 快照 `audit_logs=33`；后续最新观测 35，曾测试生产计数/分发开关；旧 297/31/91/22/2 基线仍保留）。**不要把 33/logs 13 当固定值**；完整 E2E 必须用 `QA_LEGACY_DATA_DIR` 指向只读旧基线源（由 `data/backups/pre-migration-v2-20261223-163155.db` + `data/audit-archives/` 重建），不要用 live `data/` 或改它。详见 [.agents/development.md](.agents/development.md) 的 E2E 基线与 `QA_LEGACY_DATA_DIR` 节。
9. **提交卫生**：`.qa/`、`.work/`、`.inspect/`、`artifacts/`、`data/`、`config*.json`（示例除外）、构建产物与日志已写入 `.gitignore`；只提交源代码、测试、文档、`.agents/`、`deploy/`（含 `DEPLOYMENT.md`）与必要的 `scripts/`。详见 [.agents/git-release.md](.agents/git-release.md)。

## 2. 按任务路由

先读本页；再按下表取所需文件。表中“先读”尽量少而关键，“按需”用于深挖。

| 你要做什么 | 先读 | 按需继续 |
|---|---|---|
| 第一次接手 / 讲清产品功能 | [README.md](README.md) | [.agents/business-rules.md](.agents/business-rules.md)、[docs/architecture.md](docs/architecture.md) |
| 改设备领取、库存分配、冻结接口 | [.agents/business-rules.md](.agents/business-rules.md)（设备与库存节）、[docs/api.md](docs/api.md) | `tests/device-api.test.ts`、`tests/endpoint-contract.test.ts`、`server/services/distribution-service.ts`、`server/app.ts` |
| 改管理端接口 / 导入 / 导出 / 记录 / 归档 | [.agents/backend-data.md](.agents/backend-data.md)、[docs/api.md](docs/api.md) | [docs/data-and-records.md](docs/data-and-records.md)、`shared/contracts.ts`、`tests/records-api.test.ts`（14 项，含旧端点 404/别名忽略/imports） |
| 改数据库、迁移、回填、备份/恢复 | [.agents/backend-data.md](.agents/backend-data.md) | [docs/data-and-records.md](docs/data-and-records.md)、`tests/db-migration.test.ts`、`server/db/*` |
| 改导入批次、操作日志、记录模型、导出 | [.agents/backend-data.md](.agents/backend-data.md)、[docs/data-and-records.md](docs/data-and-records.md) | [docs/api.md](docs/api.md)、`shared/record-config.ts`、`tests/import-batch.test.ts`、`tests/records-api.test.ts` |
| 改前端页面 / 组件 / 样式 / 交互 | [.agents/frontend.md](.agents/frontend.md) | [.agents/pitfalls.md](.agents/pitfalls.md)、[docs/development.md](docs/development.md)、`docs/page-redesign/02-design-system.md`、对应页面与 `tests/design-system.test.ts` |
| 做设计审查 / 改视觉规范 | [.agents/frontend.md](.agents/frontend.md) | `docs/page-redesign/02-design-system.md`、`docs/page-redesign/README.md`（历史快照 + v2.1.0 补记） |
| 改配置 / 端口 / 时区 / 部署 / 独立打包 / 部署指引 | [.agents/configuration.md](.agents/configuration.md) | [docs/operations.md](docs/operations.md)、[deploy/DEPLOYMENT.md](deploy/DEPLOYMENT.md)、`server/config.ts`、`deploy/`、`tools/build-standalone.mjs` |
| 改数据上报 / 归档同步 / 镜像模式 / 快照导入 | [docs/api.md](docs/api.md)「数据联动与镜像」、[docs/architecture.md](docs/architecture.md)、[docs/data-and-records.md](docs/data-and-records.md) | `shared/data-link.ts`、`server/services/data-upload-service.ts`、`mirror-service.ts`、`server/routes/data-link-routes.ts`、`web/views/SnapshotsView.vue`、`tests/data-upload.test.ts`、`tests/mirror-import.test.ts`、`tests/mirror-routes.test.ts` |
| 改云端产品备注 / 云端优先 / 拉取配置 | [docs/api.md §6.8](docs/api.md)、[docs/data-and-records.md §2.4](docs/data-and-records.md)、[.agents/backend-data.md](.agents/backend-data.md)、[.agents/configuration.md](.agents/configuration.md) | `shared/device-remarks.ts`、`server/config.ts`、`server/services/device-remarks-pull-service.ts`、`server/routes/device-remarks-routes.ts`、`web/api/deviceRemarksApi.ts`、`web/views/PidManagementView.vue`、`tests/device-remarks-{config,pull,priority,ui}.test.ts` |
| 写/跑测试、E2E、排查测试失败 | [.agents/development.md](.agents/development.md) | [.agents/pitfalls.md](.agents/pitfalls.md)、[docs/development.md](docs/development.md)、`tests/e2e/README.md`、`tests/e2e/PLAN.md`、`.qa/README.md` |
| 排查回归 / 提交前自检 | [.agents/pitfalls.md](.agents/pitfalls.md) | [.agents/development.md](.agents/development.md)、[.agents/architecture.md](.agents/architecture.md)、对应模块 `.agents` 文件 |
| 发版、标签、Git 操作 | [.agents/git-release.md](.agents/git-release.md) | [docs/operations.md](docs/operations.md)、`.github/workflows/build-on-tag.yml`、`deploy/DEPLOYMENT.md` |
| 维护 README / AGENTS / docs / `.agents` / 档案补记 | 本页 + [docs/README.md](docs/README.md) | [.agents/README.md](.agents/README.md)、[docs/page-redesign/README.md](docs/page-redesign/README.md)、[.agents/git-release.md](.agents/git-release.md) |

## 3. 最小验证集（先看这里，细节在 `.agents/development.md`）

```bash
# 任何代码改动
yarn typecheck
yarn test            # 当前 30 文件 / 209 用例（含 device-remarks-config 7、device-remarks-pull 10、device-remarks-priority 9、device-remarks-ui 9、db-migration 11、mirror-import 17、data-upload 18、auth-mode 14）

# 前端/样式改动（另需视觉或 E2E 回归）
yarn build:web
# 表单对齐回归（需先启动隔离实例；脚本用 .qa 里的 playwright-core）
node scripts/verify-form-alignment.mjs

# 后端/接口/迁移改动
node scripts/verify-frozen-endpoints.mjs   # 常规模式冻结基线；应输出 ok:true
yarn build           # 2.4.0：重建 dist（含数据上报/镜像模式、快照导入与云端产品备注）
node tests/e2e/run.mjs --suite=full --port=18081   # 先设置 QA_LEGACY_DATA_DIR，见下

# 仅文档/`.agents`/README 改动
# 可不跑代码测试；node scripts/check-doc-links.mjs、旧路径/旧兼容表述检查、git diff --check 与事实一致性
```

- **E2E 基线（必读）**：完整 E2E 固定期望旧库基线（297 授权码/206 可用/91 已分配、31 审计、22 imported、logs 11、归档 2310、2 legacy 批次）；当前 live `data/` 已迁移且被业务使用，**不能直接用**。先把 `data/backups/pre-migration-v2-20261223-163155.db` 复制为 `.qa/tmp/e2e-baseline-source/auth-platform.db`、并把 `data/audit-archives/`（至少 `audit-2026-08.db`）复制到其下 `audit-archives/`，再 `$env:QA_LEGACY_DATA_DIR = (Resolve-Path .qa/tmp/e2e-baseline-source).Path`；基线源只读、不要用应用预先打开。`tests/e2e/lib/fixtures.mjs` 读取该环境变量并在各 Profile 复制后由应用自动迁移。
- **baseline 套件已退役**：`--suite=baseline` 退出码 2；只保留 `--suite=full`（`--all` 为别名）与历史报告。E2E 依赖真实 Chrome 与 `.qa/` 中的 `playwright-core`/`axe-core`；`.qa/` 已忽略，不要提交。
- 当前基线（2026-12-30 复跑）：`yarn test` = **30 文件 / 209 用例全部通过**（本地含 `data/`；新增云端备注 35 项与 schema v4/mirror 增量 3 项：db-migration +1（v3→v4）、mirror-import +2（云端状态随镜像替换、v3 包升级））；干净克隆/CI 无 `data/` 时两个既有 `it.skipIf` 用例跳过（207 passed + 2 skipped，不要移除跳过保护；可用 `AUTH_TEST_DATA_DIR` 指向只读快照）。`yarn typecheck`、`yarn build`、`node scripts/verify-frozen-endpoints.mjs`（`ok:true`）、`node scripts/check-doc-links.mjs` 与 `git diff --check` 均通过。真实双服务端到端联调（MacToAuthCode 常规自动/手动上报、归档同步、Casdon 完整包下载、镜像预览/导入/归档与备份、重复导入）此前已执行通过；云端备注另用构建产物 + 本地假 Casdon 做了真实 HTTP 冒烟（启动拉取、手动拉取、云端优先、空拉取回退、未登录 401、令牌未出现在状态/日志）。旧浏览器 E2E 报告仍反映改造前版本，其 80/80 结果仅作历史记录保留在 [docs/development.md](docs/development.md) 与 [docs/page-redesign/04-使用测试报告.md](docs/page-redesign/04-使用测试报告.md)。
- **部署指引与打包状态**：改发行包/部署相关后核对 `deploy/DEPLOYMENT.md` 存在且非空、`yarn package:standalone` 后 `release/AuthCodePlatform/DEPLOYMENT.md` 存在（与 `public/`、`deploy/`、`config.example.json` 同级）；tag workflow 会再次校验（<1,000 字节即失败）。**2026-12-24 01:36 已在 Windows 本机打包成功并冒烟**（包根 `DEPLOYMENT.md` 11,206 B；单文件 exe `/healthz` 200、`/login` 200、管理员登录 200；带 Cookie 旧路径全 404、未登录旧路径 401）；CI 构建矩阵为 Windows x64 / Linux x64 / **macOS x64**（macOS 使用 `macos-15-intel`，因 GitHub arm64 runner 容量紧张排队 15 分钟会取消；Apple Silicon 通过 Rosetta 2 运行）。打包时重建 `dist/` 为 01:36（同源码），E2E 报告仍是 01:28 构建，结论不变。

## 4. 目录速查

```text
README.md              产品功能说明（只写功能）
AGENTS.md              本页：AI 路由入口
.agents/               当前开发规则、模块细节、注意事项（按需读）
deploy/                服务模板（Windows/Linux）+ DEPLOYMENT.md（最终用户部署指引，随发行包根目录）
docs/
  README.md            当前技术文档总览
  architecture.md      架构与关键流程
  operations.md        配置、部署、备份恢复、独立发行（含 DEPLOYMENT.md 校验）
  data-and-records.md  数据库、记录模型、导入聚合、归档、迁移、E2E 基线源
  api.md               冻结接口、当前管理接口（无旧兼容）、v2.1.0 移除路径与别名
  development.md       开发、构建、测试、E2E 第 4 轮与 QA_LEGACY_DATA_DIR、文档流程
  page-redesign/       2026-12 页面重构档案（01–04 + 说明）；历史快照，顶部有 v2.1.0 补记
server/                Fastify、服务、仓储、SQLite、迁移、硬件适配；数据联动见 services/{data-upload-service,mirror-service,tar-gzip,snapshot-utils}.ts 与 routes/data-link-routes.ts；云端备注见 services/device-remarks-pull-service.ts 与 routes/device-remarks-routes.ts
shared/                前后端共享契约与记录配置；数据联动类型在 data-link.ts，云端备注类型在 device-remarks.ts
web/                   Vue 管理后台（api/components/styles/views/...）
tests/                 Vitest 单元/接口/迁移/聚合/数据上报/镜像导入/云端备注 + tests/e2e 浏览器测试；新测试见 device-remarks-{config,pull,priority,ui}/data-link-config/tar-gzip/data-upload/mirror-import/mirror-routes/auth-mode
scripts/               冻结接口比对、表单对齐几何回归、文档链接检查
data/                  运行数据与备份（已忽略，勿改/勿提交）
artifacts/             本地验收产物（已忽略，可重生成）
.qa/                   本地 QA 隔离依赖/临时数据/日志（已忽略）
```

## 5. 文档维护规则

- **README**：只放产品定位、功能、使用流程、业务规则与底部文档指引；不写技术栈、命令、接口、目录结构或测试数据。功能变化时更新 README（云端产品备注已写入功能与使用说明）；技术变化不要回流进来。
- **docs/**：放当前技术文档。架构/接口/数据/运维/开发变化时同步对应文档；`docs/README.md` 是入口，新增文档要登记。
- **deploy/DEPLOYMENT.md**：最终用户部署指引；与发行包内容、启动/改密、服务安装、备份升级回滚同步；它是随包交付物，与 `tools/build-standalone.mjs`、tag workflow 校验保持联动。
- **docs/page-redesign/**：此次页面重构的历史档案；保留当时结论与证据索引，不静默改写历史。重要后续变更追加带日期的补记（D-15、v2.1.0 后续变更均已追加），同时更新当前文档与 `.agents/`。
- **`.agents/`**：放 AI 需要按需获取的规则、细节与开发注意事项；保持模块化、指向源码/测试。根 `AGENTS.md` 只留路由、红线和验证入口，不把长细节搬回来。
- **结构/接口变更**：移动/重命名文档后，全仓搜索 `docs/0x`、`AGENTS.md §`、旧文件名并修正相对链接；移除/改名接口后，同步 `docs/api.md`、`.agents/`、前端适配与 `tests/records-api.test.ts`，并全仓排查旧路径/旧别名（只允许出现在“已移除/历史”上下文）；更新验证清单/提交卫生说明。
- 文档中不要编造测试结果、时间或 API 字段；不确定时以源码/测试为准并实际核实。
