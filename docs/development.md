# 开发与验证

> **文档定位**：本地开发、脚本命令、Vitest/类型检查/构建、冻结接口基线比对、真实 Chrome E2E 与几何回归、验证矩阵、常见开发任务步骤、当前工作状态与发版前检查。
> **适用读者**：参与开发/测试的工程师、QA、需要改代码或跑回归的 AI 代理。
> **最后更新**：2026-12-30（`2.4.0`，新增云端产品备注拉取与 schema v4；数据上报、归档同步与本地镜像是 2.3.0）。规则速查见 [../.agents/development.md](../.agents/development.md) 与 [../.agents/pitfalls.md](../.agents/pitfalls.md)；E2E 运行细节见 [../tests/e2e/README.md](../tests/e2e/README.md)；历史结果见 [page-redesign/04-使用测试报告.md](page-redesign/04-使用测试报告.md) 与顶部日期补记。

## 1. 环境与工具链

| 项 | 要求 / 当前值 |
|---|---|
| Node.js | `>= 22.5.0`；验收环境 `22.20.0`。使用内置 `node:sqlite`，SQLite experimental warning 属正常 |
| 包管理 | Yarn 1.22.22（`packageManager` 锁定）；不要用 npm/pnpm，不提交 `package-lock.json`；使用 `yarn.lock` |
| 语言 / 构建 | TypeScript 5.9（服务端 `tsconfig.server.json`：ES2023、NodeNext、strict、`rootDir .`、`outDir dist`）；Vite 7（root `web`，产物 `dist/public`） |
| 后端 | Fastify 5（`@fastify/cookie`、`formbody`、`multipart`、`static`）、`xlsx` 0.18、`node:sqlite`（`DatabaseSync`） |
| 前端 | Vue 3.5、Element Plus 2.11、Vue Router 4.5；无 Pinia/其他状态库；无 Lucide/其他图标库 |
| 测试 | Vitest 3（node 环境、`tests/**/*.test.ts`、单用例 15s 超时）；真实 Chrome + `.qa/` 隔离的 `playwright-core` 1.66 / `axe-core` 4.14 |
| 平台 | 当前验证环境 Windows + PowerShell；`node:sqlite`、脚本与命令均按跨平台写法；Windows 细节见 §9 |
| 版本 | `package.json#version = 2.4.0`（tag `v2.4.0`）；分支 `master`；提交/推送状态以 `git` 为准（见 §8） |

## 2. 快速开始与脚本

```bash
yarn install
yarn dev            # 先 yarn build:web，再 tsx watch server/main.ts
yarn test           # 当前 30 文件 / 209 用例
yarn typecheck      # vue-tsc --noEmit + tsc -p tsconfig.server.json --noEmit
yarn build          # typecheck → build:web → build:server
yarn start          # node --experimental-sqlite dist/server/main.js
```

| 脚本 | 实际行为 |
|---|---|
| `dev` | `yarn build:web && tsx watch server/main.ts`。**没有独立 Vite dev server/HMR**；改前端后需重跑 `yarn build:web`（或重启 `yarn dev`），改服务端由 tsx 重启 |
| `build` | `yarn typecheck && yarn build:web && yarn build:server`；Web 到 `dist/public`，Server 到 `dist/server` |
| `build:web` | Vite 构建；注入 `__APP_VERSION__`（来自 `package.json`）与 `__BUILD_TIME__`；chunk 警告阈值 1200 KB |
| `build:server` | `tsc -p tsconfig.server.json`；服务端源码用 `.js` 后缀导入相对模块（NodeNext） |
| `typecheck` | Web（`vue-tsc`）+ Server（`tsc --noEmit`）两侧都检查 |
| `test` | `vitest run`；单个文件：`node ./node_modules/vitest/vitest.mjs run tests/<name>.test.ts` |
| `package:standalone` | 先 `yarn build`，esbuild 打包 → Node SEA + postject → `release/AuthCodePlatform/`，并把 `deploy/DEPLOYMENT.md` 复制到包根目录；必须在目标 OS 执行，且需经 yarn 脚本运行（依赖 `npm_execpath`）；tag workflow 会校验包内 `DEPLOYMENT.md` |
| `db:status` / `db:migrate` / `db:restore` | 调 `server/db/cli.ts`（tsx）；`restore` 第一个参数是备份路径；参数/退出码见 [operations.md §4](operations.md#4-数据目录迁移与恢复) |
| `start` | 运行构建产物；应从仓库根目录执行（默认 `publicDir=cwd/dist/public`、`dataDir=cwd/data`） |

- `yarn dev` 启动后默认 `http://localhost:8080`（端口冲突自动上探，看日志）。管理员登录凭据由启动配置提供；源码内置默认值存在，本地可直接使用，**生产必须覆盖**（不要在 README/日志/文档中公开默认密码）。本地若不想碰真实 `data/`，用 `AUTH_PLATFORM_DATA_DIR=.qa/tmp/dev-data`（或启动参数 `--data-dir .qa/tmp/dev-data --public-dir dist/public`）指向隔离目录。
- 当前机器上 `.qa/` 已有隔离依赖与临时副本；`artifacts/` 已有验收产物（两者都不入 Git，见 `.gitignore`）。

## 3. 仓库地图与阅读路径

- 新人：根 [README.md](../README.md)（功能）→ [docs/README.md](README.md) → [architecture.md](architecture.md) → [.agents/business-rules.md](../.agents/business-rules.md) → [.agents/pitfalls.md](../.agents/pitfalls.md)。
- 改后端：`.agents/business-rules.md` → `.agents/backend-data.md` → [api.md](api.md)/[data-and-records.md](data-and-records.md) → 对应源码与测试。
- 改前端：`.agents/frontend.md` → `.agents/pitfalls.md` → `web/` → `tests/design-system.test.ts`；视觉规范查 `docs/page-redesign/02-design-system.md`。
- 部署/配置：`.agents/configuration.md` → [operations.md](operations.md)；测试/E2E：`.agents/development.md` + 本文件 + `tests/e2e/README.md`。

代码归属速查：`server/services/*`（业务）、`server/repositories/*`（SQL）、`server/db/*`（连接/迁移/CLI）、`server/routes/*`（记录/归档/批次/导出路由）、`server/app.ts`（装配、当前管理路由与冻结路由）、`shared/record-config.ts`（记录配置）、`shared/contracts.ts`（契约）、`web/api/*`（适配器）、`web/components/Record*.vue`（配置驱动渲染）、`web/styles/*`（全部样式）、`web/views/*`（页面编排）；最终用户发行说明在 `deploy/DEPLOYMENT.md`（构建时复制到包根目录）。

## 4. 自动化测试（Vitest / 类型 / 构建 / 冻结基线）

**最新结果（2026-12-30，本地复跑）**：`yarn test` **30 文件 / 209 用例全部通过**。在原有 26 文件 / 171 用例基线上，新增云端产品备注 35 项（`device-remarks-config` 7、`device-remarks-pull` 10、`device-remarks-priority` 9、`device-remarks-ui` 9），并因 schema v4 给 `db-migration` 增加 v3→v4 用例（10→11 项）、`mirror-import` 增加云端备注表/状态随镜像替换与 v3 包预览升级用例（15→17 项）；`yarn typecheck`、`yarn build` 与 `node scripts/verify-frozen-endpoints.mjs`（`ok:true`）均通过。此前真实双服务端到端联调（常规模式自动/手动上报、归档单独上传、Casdon 完整包下载、镜像预览/导入与备份、重复导入）在隔离临时目录执行通过；云端备注另用构建产物 + 本地假 Casdon 做过真实 HTTP 冒烟（临时数据目录与合成令牌：启动拉取、手动拉取、云端优先、空拉取回退本地、未登录 401、令牌未出现在状态/日志），测试内由 `tests/device-remarks-pull.test.ts` 的假 Casdon 与镜像用例持续覆盖。

> **干净克隆 / CI 注意**：CI 的 checkout 不包含被忽略的 `data/`；两个依赖本机真实快照的用例（`db-migration.test.ts` 的“真实数据副本”、`records-api.test.ts` 的“真实 audit-2026-08.db”）使用 `it.skipIf` 自动跳过，CI 预计为 **207 passed + 2 skipped**（30 文件，退出码 0）。本地有 `data/` 时 209 项全部运行并通过；也可用 `AUTH_TEST_DATA_DIR` 指向只读快照副本。不要为了“全绿数字”移除这两个跳过保护或把生产数据提交进仓库。所有新增数据联动/镜像/云端备注测试均只用临时目录、合成数据库与假 Casdon 响应，不读取真实 `data/` 或真实令牌。

| 测试文件 | 用例 | 锁定内容 |
|---|---:|---|
| `device-api.test.ts` | 7 | 冻结设备接口兼容：FIFO、复用、PID 隔离、停止分发、表单/query/文本/XML、CORS |
| `endpoint-contract.test.ts` | 7 | 冻结契约：编码/覆盖优先级、成功与错误 key 集合、精确文案、CORS 头、`/healthz` 字节级、时序不变量 |
| `admin-api.test.ts` | 4 | 旧后台安全：操作密码独立、编辑/解绑/删除、唯一冲突等 |
| `excel-import.test.ts` | 6 | 模板三列、预览/重复、导入、偏小 dimension、默认 PID 规则、导入环境后缀（prod/test/dev）与按最终 PID 去重 |
| `import-batch.test.ts` | 7 | 250 行仅 1 摘要、3 类重复、同批合并、失败批次、事务回滚、`runKey` 幂等/失败重放、旧构造兼容 |
| `records-api.test.ts` | 14 | 管理鉴权与新接口 401；**9 条旧端点已登录访问 404（未登录访问 `/api/admin/*` 仍先 401，含已移除路径；独立包冒烟验证）**；allocations 查询/排序/分页/facets；真实归档 4309→2310 与归档列表（无 `data/` 时 skipIf）；batch 列表/详情/行；配置驱动导出、`exports/assigned`/`exports/pid-remarks`/`imports/template`；**别名移除**（`page_size`/单数 `action` 忽略）；**imports camelCase only + fileName 回退 + environment（test/dev 后缀、非法值 400）**；错误码 |
| `db-migration.test.ts` | 11 | v2→v4 迁移/回填/幂等、**v3→v4 升级（保留旧数据、新表/视图/meta 行与视图优先级）**、checksum 篡改、失败回滚+重试、备份失败中止、fresh 链、无 `schema_meta`、**真实 `data/` 副本（无 `data/` 时 skipIf，按源版本自适应 v2/v3/v4）**、结构修复、CLI status/migrate/restore |
| `record-config.test.ts` | 4 | 共享资源完整、唯一键、渲染器已登记、动作元数据、导出字段路径 |
| `merge-records.test.ts` | 4 | 操作记录自动刷新按 key 合并、新批次入顶、页边界、升降序 |
| `auth-redirect.test.ts` | 2 | 登录后 redirect 仅站内，拒绝协议相对/反斜杠/登录循环 |
| `remembered-login.test.ts` | 3 | 登录“记住账号和密码”本地存取：账号 trim、密码原样保存/读回、空值拒绝、格式错误/旧版本忽略、主动清除、存储不可用或抛错时安全降级 |
| `design-system.test.ts` | 6 | 无 Lucide/其他图标库且 APP_ICONS 全在 FA 子集、无 `<style>`/内联视觉值、视图无 `/api/`+fetch+ElMessage、键盘 `/` 与遮罩守卫、**表单对齐 CSS 回归**、新样式表无原始色值/新适配器存在/快照页无原生 confirm |
| `config.test.ts` / `time.test.ts` | 4 / 5 | 配置优先级与校验、路径解析、导入环境显示开关 `importEnvironmentEnabled`；UTC 存储/显示时区/批次名/非法时区 |
| `pid-api.test.ts` / `pid-remarks.test.ts` | 3 / 1 | PID 汇总/排序/多动作筛选（改走 `/records/logs?actions=...`）；备注 JSON 导入/导出（导出路径为 `/exports/pid-remarks` 由 records-api 覆盖） |
| `production-counter.test.ts` | 1 | 生产计数启动/递增/取消与审计 |
| `adb-service.test.ts` / `telnet-service.test.ts` | 5 / 8 | Fake runner/connector：设备发现、MAC 读取→分配→写入、失败保持分配、重启不写审计、Telnet 协议/IAC/登录/超时 |
| `audit-archive.test.ts` | 1 | 90 天保留、按月归档、归档只读、主库清理 |
| `data-link-config.test.ts` | 9 | `deploymentMode`（normal/mirror/非法）、`authDataUpload`（url 空禁用、url 非空 token 必填、地址/周期校验、默认 300、尾斜杠处理） |
| `tar-gzip.test.ts` | 7 | 自实现 ustar + gzip 编解码、路径穿越/绝对路径/软硬链接/重复条目/坏校验和/截断/体积上限 |
| `data-upload.test.ts` | 18 | 归档按内容变化上传/跳过/裁剪、重启去重、WAL 一致快照、422 清状态重传并重试、5xx/网络失败与令牌脱敏、单飞/定时/关闭、状态原子写 |
| `mirror-import.test.ts` | 17 | 完整包预览/确认导入、安全备份、单事务整库替换（含序列/外键/行数）、旧 schema（v1/v2/v3→v4）暂存迁移（**v3 包不含云端表仍可通过 CORE_TABLES**）、**云端备注表与 sync meta 随快照替换并经状态/PID/导出接口读取**、活跃归档目录清理、提交窗口/备份失败回滚、并发 409、预览过期、坏包与篡改拒绝、历史 30 条 |
| `mirror-routes.test.ts` | 7 | 镜像模式禁用设备/adb/telnet/PID 分发/计数启停路由、服务层拒绝分配、不上报/不自动归档、正常模式兼容、真实 HTTP gzip 流式 preview/import |
| `auth-mode.test.ts` | 14 | 前端 session 模式字段、旧 payload 回退、路由/导航模式守卫、data-upload 与 mirror API 适配、gzip body/Content-Type |
| `device-remarks-config.test.ts` | 7 | `deviceRemarksPull` 默认禁用/30 分钟；空 url 禁用并丢弃 token；非法对象/url（后缀、凭据、query/hash/空白）/token/interval；仅配置文件（忽略 CLI/环境变量）；mirror 可配置；`config.example.json` 禁用 |
| `device-remarks-pull.test.ts` | 10 | 401/未配置 400、手动拉取线格式与状态持久化（不含 token）、启动+定时+关闭、mirror 定时/手动、失败保留旧云端值+错误脱敏截断、单飞 409、空列表清空并回退、20 类坏响应原子拒绝、超时、`runOnce` 四种结果 |
| `device-remarks-priority.test.ts` | 9 | PID list/search/options 与 `remarkSource`、auth codes 四处查询+facets、生产计数、实时操作记录/搜索、归档写入与归档存值、导出含 cloud-only、`updateRemark` 有效值/localRemark/审计、`importRemarks` 的 `cloudOverridden`、PID 管理接口返回字段与导出 |
| `device-remarks-ui.test.ts` | 9 | `deviceRemarksApi` status/sync 与 PID 适配器、错误透传、PID 页云端状态条/只读云端行/徽标/导入提示静态约束、云端样式仅 tokens/`color-mix()` 且移动端适配、不新增页面/路由/导航/图标 glyph |

- 运行：`yarn test`；单文件用 `node ./node_modules/vitest/vitest.mjs run tests/<name>.test.ts`。`vitest.config.ts` 只含 `tests/**/*.test.ts`（不含 `tests/e2e`）。
- 测试数据安全：单测用 `mkdtempSync` 临时库；`db-migration.test.ts` 的“真实数据副本”用例先复制 `data/` 的主库、`-wal`、`-shm` 与归档到临时目录（并比对原始文件哈希），再在副本上迁移/断言；没有测试会写真实 `data/`。不要在测试中改成直连 `data/`。
- 类型检查：`yarn typecheck` 通过（2026-12-30 复跑）。构建：`yarn build` 通过（2026-12-30 复跑；`vite.config.ts` 已把 Vite/esbuild 的临时目录固定到项目内 `.tmp/vite`（已忽略），避免本机用户 Temp 清理 esbuild 临时文件时报 Access denied）。
- 冻结接口基线比对：`node scripts/verify-frozen-endpoints.mjs`（2026-12-30 复跑 `ok:true`，写 `artifacts/frozen-endpoint-verification.json`）。它读取纳入版本管理的 **`tests/fixtures/frozen-endpoint-baseline.json`**（基线 commit `759647f` 的冻结片段 + 依赖文件 SHA-256），检查 `server/app.ts` 片段、`distribution-service.ts`/`normalize.ts`/`auth-service.ts` 哈希及 `git diff` 中冻结行未被删除；比对报告写入本地 `artifacts/`（已忽略）。本次为镜像模式仅在 `DistributionService` 首部增加守卫，基线中 `distribution-service.ts` 的 SHA-256 已同步更新；其余冻结片段与依赖哈希未变。冻结基线不要随手更新，更新必须同步常规模式行为回归（`device-api`、`endpoint-contract`、`mirror-routes`）与说明。
- 旧接口清理的测试证据：`records-api.test.ts` 在鉴权用例中断言 9 条旧端点在登录后返回 404，未登录访问新接口返回 401；独立可执行包冒烟另确认带 Cookie 的 9 条旧路径全 404、未登录 `GET /api/admin/allocations` 返回 401（`/api/admin/*` 全局鉴权先于未匹配处理）。别名用例断言 `page_size=1` 回默认 20、单数 `action` 不过滤；imports 用例断言只认 camelCase、`fileName` 回退上传名、`batchKey` 隔离、`source_batch/default_pid/run_key/file_name` 被忽略。

## 5. 浏览器 E2E（真实 Chrome）

### 5.1 准备与运行

```powershell
# 一次性：隔离依赖（不写根 package.json / yarn.lock，不下载浏览器）
cd .qa; yarn install; cd ..          # 或 yarn add playwright-core axe-core --non-interactive

# 旧基线数据源（只读；full 套件固定期望旧库基线 297/31/91/22/2、logs 11、归档 2310；不要用 live data/）
New-Item -ItemType Directory -Force .qa/tmp/e2e-baseline-source/audit-archives
Copy-Item data/backups/pre-migration-v2-20261223-163155.db .qa/tmp/e2e-baseline-source/auth-platform.db
Copy-Item data/audit-archives/audit-2026-08.db .qa/tmp/e2e-baseline-source/audit-archives/audit-2026-08.db
$env:QA_LEGACY_DATA_DIR = (Resolve-Path .qa/tmp/e2e-baseline-source).Path

# 先构建 dist（E2E 使用 dist/server/main.js + dist/public，且 ENV-01 检查构建新鲜度）
yarn build
# 完整套件（只使用 127.0.0.1:18081；三个 Profile 各自复制基线源到 .qa/tmp/<runId>/<profile>/data）
node tests/e2e/run.mjs --suite=full --port=18081
# 调试：只跑部分域；--keep 保留现场；--report 指定报告
node tests/e2e/run.mjs --suite=full --port=18081 --only=auth,alloc,logs-legacy
node tests/e2e/run.mjs --suite=full --port=18081 --keep --report=artifacts/e2e-other.json
```

- 依赖：系统安装的 Chrome/Edge（`QA_CHROME=<可执行文件路径>` 可覆盖候选；默认候选在 `tests/e2e/lib/config.mjs`），`.qa/node_modules/playwright-core` 与 `axe-core`；不下载 Playwright 浏览器。`.qa/README.md` 记录环境与端口；`.qa/` 已忽略、不提交。
- **基线源**：`tests/e2e/lib/fixtures.mjs` 的 `LEGACY_DATA_DIR` 读取 `QA_LEGACY_DATA_DIR`（未设置时回退 `data/`，当前 live 数据已不是旧基线，**必须显式设置**）；详细构造与约束见 §5.5。基线源只读、不得用应用预先打开（每个 Profile 复制后由应用自动迁移）。
- 流程：`ENV` 前置（构建新鲜度 + 隔离环境 + 基线源）→ `legacy-read` → `import-write` → `auth-errors` 三个 Profile 串行复用 18081 端口，各用 `.qa/tmp/<runId>/<profile>/data` 副本 → `CLEANUP`。`ENV` 失败会中止后续用例（防止用旧构建/错误基线得出结论）；`DATA-01` 校验基线源前后 sha256 不变。
- 套件（full，11 个 / 80 用例）：AUTH 9（含记住账号和密码）、LAYOUT 8、ALLOC 12、LOG 8（旧库只读/归档）、IMP 10、LOG-B 8（导入后批次）、ERR 7、A11Y 10、VIS 5、ENV 2、CLEANUP 1。`--only` 可选域：`auth, layout, alloc, logs-legacy, a11y, visual, import, logs-batch, errors`（`env/cleanup` 仍执行；`logs-batch` 会先跑 import 准备数据）。`--suite=all` 是 `full` 的别名。
- **`--suite=baseline` 已退役**：旧构建/旧管理接口的 baseline 冒烟套件（12 例）已随 v2.1.0 旧接口移除一并删除（`tests/e2e/suites/baseline.mjs` 不存在）；传入 `--suite=baseline` 会输出退役说明并以退出码 **2** 结束。仅保留历史报告 `artifacts/e2e-baseline-report.json` 与截图作留档；不要再把它加回来。
- 选择器约定：抽屉用 `.app-drawer.open, .el-drawer.open` 或 `:visible`（关闭的 Element Plus 抽屉仍在 DOM）；对话框用 `.app-dialog:visible`；移动端卡片用 `.record-card`；不要用裸 `.app-drawer`。完整矩阵与选择器见 `tests/e2e/PLAN.md`。

### 5.2 最近结果与历史沿革（本地 `artifacts/`，不随 Git）

- **2026-12-28 登录“记住账号和密码”回归（当前，dist 15:34:16/15:34:18 + `QA_LEGACY_DATA_DIR` 只读基线源）**：**80/80 PASS，0 FAIL，0 SKIP，0 defects，1 warning（A11Y-09 触控目标提示，非阻断）**；命令 `QA_LEGACY_DATA_DIR=<repo>/.qa/tmp/e2e-baseline-source node tests/e2e/run.mjs --suite=full --port=18081`；runId `full-20261228-153420`，15:34:20–15:41:29（428.993s）；axe 5 页（login/overview/allocations/logs/import）0 violations；91 张截图；报告 `artifacts/e2e-report.json`；基线源 `originalDataTouched=false`、sha256 前后未变；11 suites：ENV 2/2、AUTH **9/9**、LAYOUT 8/8、ALLOC 12/12、LOG 8/8、A11Y 10/10、VIS 5/5、IMP 10/10、LOG-B 8/8、ERR 7/7、CLEANUP 1/1。`AUTH-09` 覆盖仅在成功登录后保存、登录失败不写入、退出/新浏览器会话自动填入、取消勾选立即清除；`A11Y-02` 键盘顺序含记住账号复选框。
- **第 4 轮（历史，2.1.0 构建 01:28 + 新端点 + `QA_LEGACY_DATA_DIR` 只读基线源）**：**79/79 PASS，0 FAIL，0 SKIP，0 defects，1 warning（A11Y-09 触控目标提示，非阻断）**；runId `full-20261224-012818`，01:28:18–01:35:25（426.3s）；axe 5 页 0 violations；90 张截图；历史报告 `artifacts/e2e-round4-report.json`；基线源 sha 前后未变。覆盖新端点与旧端点失效后的页面路径。
- **历史三轮（v2.0.4，旧接口仍在时的交付记录）**：54/79 → 77/79 → **79/79 PASS，0 FAIL，0 SKIP，0 defects，1 warning（A11Y-09 触控目标提示）**；第 3 轮构建 00:19，**早于 D-15 表单对齐修复**；axe 5 页（login/overview/allocations/logs/import）0 violations；90 张 QA 截图；详细缺陷与修复见 `page-redesign/04` §4/§5。旧 `e2e-round{1,2,3}-report.json` 保留。
- **D-15**（00:45 起）：共享 `.field-stack`/`.form-grid`/`.import-fields` 修复；真实 Chrome 1848×918 几何检查 **13/13**（`artifacts/form-alignment-verification.json` + 5 张截图）；`design-system.test.ts` 5/5；全量 Vitest 当时 93/93、`yarn build`/`typecheck` 通过。**2.1.0 的 01:28 构建已包含 D-15**，第 4 轮 full 在新的 2.1.0 构建上整体回归；不再沿用“D-15 后未重跑全量”的旧 caveat（该说明只属于 v2.0.4 交付时点，见 `page-redesign/04` §4.1/§4.4）。
- `artifacts/` 内容：`e2e-report.json`（当前 80/80，覆盖前值）、`e2e-round{1,2,3,4}-report.json`、`e2e-baseline-report.json`（已退役套件历史留存）、`a11y/*.json`（5 页）、`screenshots/{desktop,mobile,states}/`（当前 91 张，覆盖旧图）、`form-alignment/`（5 张）与 `form-alignment-verification.json`、`vitest-full.log`、`typecheck.log`、`build.log`、`frozen-endpoint-*.json`、`migration-smoke.log`、`live-data-state.json`（00:50 旧快照，live 数据继续变化后仅作历史）、`final-verification.json`（交付时点旧产物）。这些是**本地可重生成的验收产物**，已被 `.gitignore` 忽略；正式结论以 Markdown 文档与最新报告为准。
- **打包复跑说明（01:36）**：E2E 第 4 轮报告对应 01:28:10/01:28:11 的 `dist/`；随后 2026-12-24 01:36 的 `yarn package:standalone` 在 Windows 本机重新执行 `yarn build`（`dist/public` 01:36:09、`dist/server` 01:36:11，同源码），再把 `deploy/DEPLOYMENT.md` 复制到包根并打出 `AuthCodePlatform.exe`。E2E 结论仍对应同源码的 01:28 构建，不因打包重建而改变；独立包冒烟（`/healthz` 200、`/login` 200、管理员登录 200）见 [operations.md](operations.md) §1/§6.3。

### 5.3 表单对齐几何回归（D-15）

```powershell
# 先启动一个隔离数据副本的应用（不要用 live data/），再设置环境变量运行
$env:BASE_URL='http://127.0.0.1:18112'; $env:ADMIN_USER='<管理账号>'; $env:ADMIN_PASSWORD='<登录密码>'
node scripts/verify-form-alignment.mjs
```

- 脚本只负责浏览器检查，不启动服务；使用 `.qa/node_modules/playwright-core`，Chrome 路径在脚本中写死为 `C:/Program Files/Google/Chrome/Application/chrome.exe`（其他机器/OS 需改脚本或准备同路径 Chrome）；默认 `BASE_URL=http://127.0.0.1:18112`。
- 检查 Telnet（含 host error 且 port hint 仍存在）、ADB、Import、库存新增弹窗共 13 项成对字段的 `topDelta`/`heightDelta` ≤1px；会打开库存新增弹窗并点击“保存”触发必填校验（不写入有效数据）。结果写 `artifacts/form-alignment-verification.json` 与 5 张截图。
- 修改 `.field-stack`、`.form-grid`、`.import-fields`、SchemaForm、写入页表单或响应式布局后必须复跑，同时保持 `tests/design-system.test.ts` 第 5 项通过。根因/修复见 `page-redesign/04` §4.4、§5.1 D-15。

### 5.4 E2E 当前可选域与失败定位

- 优先用 `--only` 缩小范围；失败自动截图 `artifacts/screenshots/states/fail-<CASE-ID>.png`，`artifacts/e2e-report.json` 的 `failurePageContext` 带 URL/title/正文片段；应用 stdout/stderr 在 `.qa/logs/<runId>-<profile>.log`；`--keep` 保留 `.qa/tmp/<runId>/`（临时库/下载/夹具）。
- 先看是否 `ENV-01`（dist 旧）、`ENV-02`（`QA_LEGACY_DATA_DIR` 未设置/基线源不完整）或 `DATA-01`（基线源被改写）失败，这些不是产品回归；再区分产品缺陷 vs 测试假设（历史例子见 `page-redesign/04` §5.2）。

### 5.5 当前 E2E 基线与 QA_LEGACY_DATA_DIR（必读）

- **full 套件固定断言旧库基线**：`ENV-02` 断言 `available=206`、`assigned=91`、`importedLogs=22`、`auditTotal=31`（`tests/e2e/suites/full.mjs`）；`ALLOC`/`ERR`/`IMP` 断言 `91` 条分配；`LOG` 断言实时 `logs total=11`、归档 `2310`、2 个 legacy 批次；`DATA-01` 断言基线源全部文件前后 sha256 一致。
- **live `data/` 不能作基线**：真实库已迁移 v3 且持续被业务使用（00:50 快照 `audit_logs=33`；后续最新观测 35，曾测试生产计数/分发开关；实时 logs 相应为 13+，旧 297/31/91/22/2 基线仍保留）。`QA_LEGACY_DATA_DIR` 未设置时 `LEGACY_DATA_DIR` 会回退 `data/`，`ENV-02` 的 `auditTotal=31` 断言失败并在前置阶段中止后续套件——这是**基线与 live 数据不匹配，不是产品回归**；不要修改 live `data/` 或放宽断言。
- **标准基线源**：`.qa/tmp/e2e-baseline-source/` = 把 `data/backups/pre-migration-v2-20261223-163155.db` 复制为 `auth-platform.db` + 复制 `data/audit-archives/`（至少 `audit-2026-08.db`）。**不要用应用预先打开该目录**；让每个 Profile 复制后由应用首次打开并自动 v3 迁移/回填，得到 297 授权码（206/91）、31 审计、22 imported、2 legacy 批次（20+2 行）、实时 logs 11 行、归档 2310。
- **设置方式**：`$env:QA_LEGACY_DATA_DIR = (Resolve-Path .qa/tmp/e2e-baseline-source).Path`（或绝对/相对路径字符串）。`fixtures.mjs` 的 `LEGACY_DATA_DIR = process.env.QA_LEGACY_DATA_DIR ? resolve(env) : resolve(ROOT,'data')`；`snapshotOriginalData()`、`prepareIsolatedData()`、`ENV-02`、`DATA-01` 与报告中的 `legacyDataSource`/`legacyDataSourceIsOverride` 均以它为准；每个 Profile 复制 `<源>/auth-platform.db*`（含 `-wal`/`-shm` 若存在）与 `<源>/audit-archives/` 到 `.qa/tmp/<runId>/<profile>/data`。基线源只读，`DATA-01` 断言其未被写入。
- **baseline 套件已退役**：`--suite=baseline` 退出码 2，提示使用 `--suite=full`；`tests/e2e/suites/baseline.mjs` 已删除。历史 12/12 报告（`artifacts/e2e-baseline-report.json`）仅留档，不要恢复或引用为当前验收。
- 最终验收跑完整 `--suite=full`；`--only` 仅调试。`tests/e2e/README.md` 的“运行”节有同一套 PowerShell 步骤；`tests/e2e/PLAN.md` 有用例矩阵与第 4 轮记录。
- 另有 `tests/db-migration.test.ts` 的真实数据副本用例：从副本推导实时计数（容忍已迁移/已使用），仍校验 297/91/22/2 旧基线与同 legacy 批次追加合并；它独立于 E2E 基线源，不要求固定 31 审计。

## 6. 验证矩阵（按改动类型）

| 改动 | 至少执行 |
|---|---|
| 仅文档 / README / `.agents` / `.gitignore` | 不跑代码测试；`node scripts/check-doc-links.mjs`、检查旧路径引用与事实一致（旧接口只能出现在“已移除/历史”上下文）、`git diff --check` |
| 小文案/局部样式（不改结构） | `yarn typecheck`、`yarn test`、`yarn build:web`；必要时截图/几何回归 |
| 共享样式/组件/表单/响应式 | `yarn typecheck`、`yarn test`、`yarn build`、`node scripts/verify-form-alignment.mjs`（隔离实例）+ 相关 E2E/人工视觉（浅/深、390、键盘） |
| 记录配置 / 前端 API / 视图逻辑 | 上述 + `yarn build` + 相关 E2E（或说明未重跑原因与替代验证） |
| 后端服务 / 查询 / 导入 / 导出 / 审计 | `yarn typecheck`、`yarn test`、`yarn build`、`node scripts/verify-frozen-endpoints.mjs`、相关 E2E |
| 冻结设备接口 | 上述全部 + `device-api`/`endpoint-contract` + 真实进程冒烟；**不得改变旧行为**（[.agents/business-rules.md](../.agents/business-rules.md)） |
| 管理端接口 / 路径清理 | `yarn typecheck`、`yarn test`（`records-api` 14 项含旧端点 404/别名忽略/imports）、`yarn build`、相关 E2E（`QA_LEGACY_DATA_DIR` 基线源）；同步 `docs/api.md` 与 `.agents/`；旧路径/别名/404 回退不得恢复 |
| 数据库 / 迁移 / 回填 | `db-migration`、`import-batch`、`records-api`；在隔离副本演练 `db:status`/`db:migrate`/`db:restore`；绝不写 live data |
| 配置 / 启动 / 打包 | `config.test.ts`、`yarn build`、必要时 `yarn package:standalone` 冒烟并核对包根 `DEPLOYMENT.md`；核对 `config.example.json`、`deploy/`、`deploy/DEPLOYMENT.md`、`docs/operations.md` |
| 数据上报 / 归档同步 / 镜像模式 | `yarn typecheck`、`yarn test`（重点 `data-link-config`、`tar-gzip`、`data-upload`、`mirror-import`、`mirror-routes`、`auth-mode`）、`yarn build`、`node scripts/verify-frozen-endpoints.mjs`；真实双服务联调时用临时目录与合成数据库，绝不使用真实 `data/` 或真实供应商令牌 |
| 云端产品备注拉取 / 云端优先 | `yarn typecheck`、`yarn test`（`device-remarks-config`、`device-remarks-pull`、`device-remarks-priority`、`device-remarks-ui`、`db-migration`、`mirror-import`、`design-system`）、`yarn build`、冻结脚本；涉及配置/部署同步 `docs/operations.md`、`deploy/DEPLOYMENT.md`、`config.example.json`、`.agents/configuration.md`；拉取联调只用临时目录、合成备注与假令牌 |
| 发版/标签 | 先读 [../.agents/git-release.md](../.agents/git-release.md)；版本/构建/测试/打包/标签一致性；tag workflow 会校验包内 `DEPLOYMENT.md` |

## 7. 常见开发任务与约束

- **新增记录字段**：在 `shared/record-config.ts` 对应资源加 `columns/filters/formFields/detailFields/exportFields`；复用已有 renderer；只有新视觉类型才改 `RecordCell.vue` + `RECORD_RENDERERS`。前端组件自动消费；**搜索/筛选 SQL 仍需在 `RecordService`/仓储补**；导出自动使用 `exportFields`。详见 [data-and-records.md §4](data-and-records.md#4-记录模型单一配置源)。
- **新增审计动作**：`AUDIT_ACTIONS` 加 `{key,label,tone,filterable}`；写入用 `AuditService.record`；日志标签/筛选/导出自动生效。不要恢复已下线动作的写入。
- **新增页面**：在 `web/navigation.ts` + `web/router.ts` 注册（页面视图必须 `() => import(...)` 懒加载）；在 `web/api/` 加适配器（视图禁止直接 `fetch`/拼 `/api/`、禁止 `ElMessage(Box)`）；样式写 `web/styles/pages-*.css`（禁止 `<style>`、禁止散落视觉值）；交互复用 `Record*`/`AppDialog`/`ConfirmDialog`/`AppDrawer`/`StatePanel`/`useToast`/`useAutoRefresh`；新增语义图标同步 FA 子集与 `tests/design-system.test.ts`。详见 [../.agents/frontend.md](../.agents/frontend.md)。
- **新增管理接口**：`server/app.ts`（鉴权 hook 之后）或 `server/routes/record-routes.ts`；数据上报/镜像接口放在 `server/routes/data-link-routes.ts`、云端备注接口放在 `server/routes/device-remarks-routes.ts` 并由 `app.ts` 注册（均在会话 hook 之后）。类型进 `shared/contracts.ts`、`shared/data-link.ts` 或 `shared/device-remarks.ts`；错误用 `HttpError`/`badRequest`/`notFound` 或统一 UNIQUE→409 映射；页面经 `web/api/` 调用；补对应测试与 [api.md](api.md)。**只加当前路径**：不得恢复 v2.1.0 移除的 9 条旧路径、`page_size`、单数 `action`、导入 snake_case 字段或前端 404 回退；**不要改变常规模式冻结路由/helpers 的契约**；`DistributionService` 只能在镜像模式（选项为真）走独立拒绝守卫，常规路径行为/时序/错误码必须保持不变。
- **新增迁移**：只能追加版本（v5…）并提升 `LATEST_SCHEMA_VERSION`，不可改 v1–v4 的 SQL/revision/checksum；只增表/索引/回填，不改写旧表；补 `tests/db-migration.test.ts`（fresh/旧库/幂等/失败回滚/备份失败/checksum）；真实数据用副本。步骤见 [data-and-records.md §9](data-and-records.md#9-迁移与数据变更检查清单)。
- **云端产品备注**：配置解析在 `server/config.ts` 的 `parseDeviceRemarksPull`（仅 JSON 文件）；拉取/状态在 `DeviceRemarksPullService`，接口在 `server/routes/device-remarks-routes.ts`；所有备注读取必须走 `effective_pid_remarks` 视图（新代码不要直接读 `pid_metadata.remark`），本地写入只写 `pid_metadata`；令牌不得进入数据库/状态/日志/错误。完整约定见 [api.md §6.8](api.md#68-云端产品备注拉取schema-v4) 与 `tests/device-remarks-*.test.ts`。
- **导入/审计约束**：每次导入 run 只写 1 条 `imported` 摘要审计（`entity_type='import_batch'`）；不要恢复逐条 `imported`；同批合并与 `runKey` 幂等不可回退；归档库只读、不回填；旧 `audit_logs` 行保留。
- **导入/导出路径（v2.1.0 清理后）**：`POST /api/admin/imports/preview`、`POST /api/admin/imports`、`GET /api/admin/imports/template`、`GET /api/admin/exports/{allocations,assigned,pid-remarks,logs}`、`GET /api/admin/records/log-archives`；导入只认 camelCase（`sourceBatch/defaultPid/environment/runKey/batchKey/fileName`，`fileName` 缺省回退上传文件名）；`environment` 缺省 `prod`，`test`/`dev` 追加 `_test`/`_dev`；旧 `/import*`、`/export/*`、`/pids/remarks/export`、`/log-archives` 已移除。
- **部署指引**：最终用户部署文档源是 `deploy/DEPLOYMENT.md`；`tools/build-standalone.mjs` 把它复制到 `release/AuthCodePlatform/DEPLOYMENT.md`（包根目录）；tag workflow 的 `Verify Deployment Guide In Package` 在打包前校验文件存在且 ≥1,000 字节，缺失/过小会导致构建失败。改发行包内容、启动、服务安装、备份/升级/回滚步骤时同步该文件与 `docs/operations.md`；不要把它漏出包外。
- **前端硬约束（有测试锁定）**：页面/组件无 `<style>`、无内联静态视觉样式；颜色/字号/间距只用 tokens/公共类；图标只用本地 FontAwesome 7 Pro Solid 子集（`AppIcon` + `icons.ts`）；时间只经 `web/utils/time.ts`；`.field-stack` 必须 `display:flex; flex-direction:column`，`.form-grid`/`.import-fields` 必须 `align-items:start`，**禁止回退 Grid 自动行**（D-15）；移动断点 ≤1024 抽屉、≤768 卡片；首列序号跨页连续。完整约定见 `.agents/frontend.md`。
- **文档维护**：README 只写产品功能；技术内容写 `docs/` 并在 `docs/README.md` 登记；`docs/page-redesign/` 是历史快照（重要补丁追加日期记录，不静默改历史；v2.1.0 已在档案 README 顶部与 01/03/04 顶部加“后续变更”注记，旧正文保留当时结论）；`.agents/` 是当前开发规则；最终用户部署指引是 `deploy/DEPLOYMENT.md`（随发行包根目录，tag workflow 校验）。改文档结构/移动文件后全仓检查旧 `docs/0x`、`AGENTS.md §`、旧接口路径与旧文件名；链接用相对路径；运行 `node scripts/check-doc-links.mjs`（扫描 README/AGENTS/`.agents`/`docs` 的相对链接，忽略外链/纯锚点/代码块，只校验目标文件存在，不校验锚点）。文档中的数字/结论必须可追溯到源码、测试或本地产物；不确定时写“以源码/测试为准”。

## 8. 当前工作状态与发版前检查（2026-12-24）

| 项 | 状态 |
|---|---|
| 版本 / 分支 | `2.4.0`（tag `v2.4.0`）/ `master`；提交、推送与标签状态以 `git` 为准（本文不写死；发版前按 [../.agents/git-release.md](../.agents/git-release.md) 核对 `git status`/diff，只提交源代码、测试、文档、`.agents/` 与必要脚本） |
| 最新验证 | 2026-12-30：`yarn test` **30 文件 / 209 用例全部通过**（本地含 `data/`；干净克隆/CI 预计 207 passed + 2 skipped）；`yarn typecheck`、`yarn build` 通过；冻结接口 `ok:true`；文档链接检查通过；`git diff --check` 无内容错误。此前真实双服务端到端联调通过（常规自动/手动上报、归档同步、Casdon 完整包下载、镜像预览/导入/备份/重复导入，均在临时目录）；云端备注已通过本地假 Casdon 测试、mirror 用例、真实双端 HTTP 联调（启动自动拉取、手动同步、失败保留/恢复、删除回退、令牌不泄露）与 PID 页浏览器冒烟（浅/深色、390px 移动端）验证。之前的 2026-12-28 浏览器 E2E 结果 80/80 与 `remembered-login` 证据仍保留为历史基线；旧全量 E2E 本次未重跑 |
| 真实数据 | `data/` 交付时为 v3 且仍在被业务使用：00:50 快照 `audit_logs=33`、实时 logs=13；后续最新观测 `audit_logs=35`（曾测试生产计数/分发开关），旧 297/91/22/2 基线保留；`artifacts/live-data-state.json` 只是 00:50 旧快照；`data/backups/pre-migration-v2-20261223-163155.db` 保留；本次实现未改动真实 `data/`（仍为 v3），首次以新版本启动会自动迁移到 v4 并生成 `pre-migration-v3-*` 备份；**E2E 用 `QA_LEGACY_DATA_DIR` 基线源，不用 live data** |
| 构建 / 发行 | `dist/` 为 01:28 构建（E2E 第 4 轮使用）并在 01:36 打包时同源码重建（01:36:09/11）；**2026-12-24 01:36 已在 Windows 本机 `yarn package:standalone` 成功并冒烟**：`release/AuthCodePlatform/` 含 `AuthCodePlatform.exe`、`public/`、`deploy/`、`config.example.json`、包根 `DEPLOYMENT.md`（11,206 B）；单文件 exe `/healthz` 200、`/login` 200、管理员登录 200；Linux 与 **macOS x64** 由 tag workflow 构建（macOS 使用 `macos-15-intel`，因 GitHub arm64 runner 容量紧张排队 15 分钟会取消；Apple Silicon 用 Rosetta 2 运行；workflow 校验 `DEPLOYMENT.md` 存在且 ≥1,000 字节） |
| 产物边界 | `artifacts/`、`.qa/`、`data/`、`dist/`、`build/`、`release/`、日志、本地 `config*.json` 不入 Git；`docs/`、`.agents/`、`tests/`（含 `tests/e2e/`）、`scripts/`、`README.md`、`AGENTS.md` 纳入版本管理 |

**发版前清单**：① 同步更新 `package.json#version` 与 `server/version.ts` 的 `APP_VERSION` 并提交；② 重新构建 Web（`__APP_VERSION__` 才会变；当前 2.4.0 已重建）；③ `yarn typecheck`、`yarn test`（30 文件 / 209 用例）、`yarn build`、冻结脚本与相关 E2E/几何回归；④ 在目标 OS 运行 `yarn package:standalone` 并核对包根 `DEPLOYMENT.md`、冒烟；⑤ 打与版本一致的 tag（`2.4.0` ↔ `v2.4.0`）并推送触发三平台构建/Release（`.github/workflows/build-on-tag.yml`，内置 `Verify Deployment Guide In Package`）；⑥ 确认数据备份与回滚路径（[operations.md](operations.md)）。

## 9. 故障排查（开发 / 测试）

| 现象 | 原因 / 处理 |
|---|---|
| 启动/测试出现 `ExperimentalWarning: SQLite is an experimental feature` | Node 22 的 `node:sqlite` 提示，正常；保证 Node ≥22.5.0 |
| `yarn dev` 改了前端不生效 | `yarn dev` 只构建一次 Web 后 watch 服务端；重跑 `yarn build:web` 或重启 `yarn dev`；无 Vite HMR |
| 运行 `yarn start` 页面 404/无静态资源 | 未构建 Web、不在仓库根目录启动、或 `publicDir` 配错（源码运行为 `dist/public`，SEA 为 exe 旁 `public/`） |
| E2E 在 `ENV-01` 失败 | `dist` 落后于 `web/`/`server/`/`shared/` 源码；`yarn build` 后重跑（不要绕过护栏） |
| E2E 在 `ENV-02` / 日志数量断言失败 | 未设置 `QA_LEGACY_DATA_DIR`（默认回退 `data/`，live 库已迁移且持续使用，审计/logs 数不再等于旧基线）或基线源不完整；按 §5.5 用迁移前 v2 备份 + 旧归档重建只读基线源并设置环境变量；不是产品回归 |
| `node tests/e2e/run.mjs --suite=baseline` 报错退出码 2 | baseline 套件已随 v2.1.0 旧接口移除而退役；改跑 `--suite=full`（`--suite=all` 等价），不要恢复旧套件或旧构建 |
| 旧管理接口/旧导出路径/旧别名调用返回 404 或不生效 | v2.1.0 已移除 9 条旧管理端路径、`page_size`、单数 `action`、导入 snake_case 字段与前端 404 回退；按 [api.md §1](api.md#1-总览与约定) 与 [§6.5](api.md#65-已移除的旧管理端接口一律-404) 改当前路径，不要加回兼容；仅冻结设备接口/`/healthz` 保留兼容 |
| 发行包缺 `DEPLOYMENT.md` / tag 构建在 Verify 步骤失败 | 确认 `deploy/DEPLOYMENT.md` 存在且 ≥1,000 字节、`tools/build-standalone.mjs` 复制到 `release/AuthCodePlatform/DEPLOYMENT.md`；重新 `yarn package:standalone` 并检查包根目录 |
| E2E 启动报缺少 `playwright-core` / 找不到 Chrome | 在 `.qa/` 执行 `yarn install`；安装系统 Chrome/Edge 或设置 `QA_CHROME`；`.qa` 不入 Git 需本地准备 |
| `verify-form-alignment.mjs` 登录失败/超时 | 未启动隔离实例、`BASE_URL` 不对、凭据与实例不符、或 `.qa/node_modules` 缺失；脚本用硬编码 Chrome 路径，非 Windows 需调整 |
| 冻结脚本报 `ENOENT` 或 `ok:false` | 新克隆缺少应随仓库提交的 `tests/fixtures/frozen-endpoint-baseline.json`（确认是否被误删/未提交）；或真的改了冻结片段/依赖文件/删了冻结行——先看 `frozen-endpoint-verification.json` 中哪项失败 |
| `yarn test` 的 `db-migration` 真实数据用例失败 | 确认是否有人为改动真实 `data/` 或删了 `audit-archives/`；该用例从副本推导实时计数但要求旧基线（≥297 授权码、≥91 已分配、≥31 审计、22 条旧 imported、2 legacy 批次）仍完整；不要为通过而跳过 |
| `yarn test` 的 `records-api` 归档用例失败 | 需要 `data/audit-archives/audit-2026-08.db` 存在（复制到临时目录）；归档文件/旧列结构被改动会导致失败 |
| `yarn test` 的 `device-remarks-*` 失败 | 检查 `server/config.ts` 的 `parseDeviceRemarksPull` 报错文案、`DeviceRemarksPullService` 状态/错误脱敏、`effective_pid_remarks` 读取处与 `PidManagementView.vue` 静态约束；`device-remarks-ui` 还会断言 `pages-workbench.css` 不含原始色值、视图无直连 `/api/` 与 `ElMessage` |
| 云端备注拉取联调失败 | 先确认两边令牌相同、Mac 配置 URL 以 `/api/device/auth_code/device_remarks/v1` 结尾且无反代路径/查询参数问题；再用 `/api/admin/device-remarks/status` 看脱敏 `lastError`；不要用真实令牌写测试或日志 |
| 端口被占（E2E 18081 / 对齐 18112 / 开发 8080） | 释放占用进程（`Get-NetTCPConnection -State Listen` / `netstat -ano`）或换端口并同步 `--port`/`BASE_URL`；开发端口冲突会自动上探，看日志 |
| `git diff --check` 报 CRLF | Windows 换行警告；无实际内容错误可接受，保持仓库现有换行约定 |
| `yarn dev` / `yarn build:web` 报 `[vite:esbuild-transpile] remove ...Temp\esbuild-...: Access is denied` | esbuild 会把超过 1MB 的 transform 输入写到系统临时目录；`vite.config.ts` 已把 Vite/esbuild 临时目录固定到项目内 `.tmp/vite`（`.gitignore` 已忽略）。确认 `.tmp/vite` 可写后重跑；不需要改系统 `TEMP` |
| 文档链接检查失败 | 运行 `node scripts/check-doc-links.mjs` 看缺失目标；注意相对路径以文档所在目录为基准（`docs/` 内的 `.agents` 引用应为 `../.agents/...`） |

## 10. 相关文档与代码入口

| 主题 | 入口 |
|---|---|
| 文档总览 / AI 路由 | [docs/README.md](README.md) · [AGENTS.md](../AGENTS.md) · [.agents/README.md](../.agents/README.md) |
| 开发规则与易错点 | [../.agents/development.md](../.agents/development.md) · [../.agents/pitfalls.md](../.agents/pitfalls.md) · [../.agents/git-release.md](../.agents/git-release.md) |
| 测试与 E2E | `tests/*.test.ts` · `tests/e2e/README.md` · `tests/e2e/PLAN.md` · `.qa/README.md` |
| 脚本 | `scripts/verify-frozen-endpoints.mjs` · `scripts/verify-form-alignment.mjs` · `scripts/check-doc-links.mjs` |
| 构建与发行 | `package.json` · `vite.config.ts` · `tsconfig*.json` · `tools/build-standalone.mjs` · `.github/workflows/build-on-tag.yml` · [deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md) |
| 架构 / 接口 / 数据 / 运维 | [architecture.md](architecture.md) · [api.md](api.md) · [data-and-records.md](data-and-records.md) · [operations.md](operations.md) |
| 历史结果与缺陷 | [page-redesign/04-使用测试报告.md](page-redesign/04-使用测试报告.md) · [page-redesign/03-验收清单.md](page-redesign/03-验收清单.md) · [page-redesign/README.md](page-redesign/README.md)（v2.1.0 后续变更） |
