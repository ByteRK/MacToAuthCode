# 开发、验证与文档工作流

> 项目总览：[README.md](../README.md) · 技术文档：[docs/development.md](../docs/development.md) · 测试运行细节：[tests/e2e/README.md](../tests/e2e/README.md) · 回归清单：[pitfalls.md](pitfalls.md) · 最终用户部署：[deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md)

## 1. 环境与命令

- Node.js **≥ 22.5.0**（`node:sqlite` 实验 API；警告属正常）；Yarn **1.22.22**（`packageManager` 锁定）。不要用 npm/pnpm，不提交 `package-lock.json`。
- 首次安装：`yarn install`（离线可 `yarn install --offline`）；Windows/Linux 均可运行；真实 Chrome 用于 E2E。
- 当前版本 **`2.4.0`**（tag `v2.4.0`）；主分支 `master`；提交/推送状态以 `git` 为准。

| 目的 | 命令 |
|---|---|
| 开发（先构建 Web，再 watch 服务端） | `yarn dev` |
| 类型检查（Web + Server） | `yarn typecheck` |
| 全量 Vitest | `yarn test`（当前 **30 文件 / 209 用例**，含 device-remarks-config 7、device-remarks-pull 10、device-remarks-priority 9、device-remarks-ui 9、db-migration 11、mirror-import 17、data-upload 18、mirror-routes 7、auth-mode 14 等） |
| 构建（typecheck + Web + Server） | `yarn build`（2.4.0：重建 `dist/public` 与 `dist/server`） |
| 仅 Web / 仅 Server | `yarn build:web` / `yarn build:server` |
| 运行构建产物 | `yarn start`（`node --experimental-sqlite dist/server/main.js`） |
| 数据库状态 / 迁移 / 恢复 | `yarn db:status` / `yarn db:migrate` / `yarn db:restore <backup> --force` |
| 冻结接口基线比对 | `node scripts/verify-frozen-endpoints.mjs` |
| 文档链接检查 | `node scripts/check-doc-links.mjs` |
| 表单对齐几何回归 | `node scripts/verify-form-alignment.mjs`（需隔离实例已启动；见 §4） |
| 独立发行包 | `yarn package:standalone` → `release/AuthCodePlatform/`（包根含 `DEPLOYMENT.md`；tag workflow 校验） |
| 浏览器 E2E | `node tests/e2e/run.mjs --suite=full --port=18081`（先设置 `QA_LEGACY_DATA_DIR`，见 §3） |

`yarn dev` 只构建 Web + `tsx watch` 运行源码；**E2E 使用 `dist/server/main.js` + `dist/public`**，所以跑 E2E 前必须 `yarn build`，否则 `ENV-01` 会因构建过期/旧页面中止（这是预期护栏，不要绕过）。

## 2. Vitest 测试地图

- 原有回归（20 文件 100 项）：设备接口/契约、管理 API、Excel 导入（6 项，含导入环境）、PID、备注、生产计数、ADB、Telnet、归档、配置、时间、迁移/批次/记录/design-system 等（`records-api` 仅随会话新增字段扩展精确断言，14 项）。
- 数据联动/镜像（6 文件 + 既有测试扩展）：`data-link-config` 9、`tar-gzip` 7、`data-upload` 18、`mirror-import` 17（原 15 + 云端备注表/状态随镜像替换 + v3 包预览升级）、`mirror-routes` 7、`auth-mode` 14、`design-system` 适配器清单扩展。
- 云端产品备注与 schema v4（4 个新文件 + 既有测试扩展）：`device-remarks-config` 7、`device-remarks-pull` 10、`device-remarks-priority` 9、`device-remarks-ui` 9；`db-migration` 10→11（新增 v3→v4 升级用例），并更新既有 v2→v4/fresh/CLI/真实副本断言。
- 共 **30 文件 / 209 项**；本地有真实 `data/` 时 209 全通过（2026-12-30 复跑；`yarn typecheck` 通过，`yarn build` 通过，冻结脚本 `ok:true`）。**干净克隆/CI 没有 `data/`**：`db-migration` 真实数据副本与 `records-api` 真实归档两项既有 `it.skipIf` 自动跳过 → 预计 **207 passed + 2 skipped**（退出码 0）；可用 `AUTH_TEST_DATA_DIR` 指向只读旧快照。不要删跳过保护，也不要把 live `data/` 提交进仓库。所有数据联动/镜像/云端备注测试只用临时目录、合成数据库与假 Casdon 响应。测试代码改动同样属于产品变更，需认真审查。
- `records-api.test.ts` 新增/强化的守卫：9 条旧端点登录后 **404**（未登录访问 `/api/admin/*` 仍先 401，包括已移除路径；独立包冒烟已验证）；`page_size` 与单数 `action` 被忽略；imports 只认 camelCase、`fileName` 缺省回退上传文件名、`batchKey` 隔离、snake_case 忽略、`environment` 后缀与非法值 400；`records/log-archives`、`exports/assigned`、`exports/pid-remarks`、`imports/template`。
- 运行单个文件：`node ./node_modules/vitest/vitest.mjs run tests/<name>.test.ts`。
- **不要**为了让测试通过而删断言/放宽校验；先判断是产品缺陷、测试假设还是数据状态变化（如真实库迁移后被使用，见 [pitfalls.md](pitfalls.md)）。

## 3. 浏览器 E2E：运行、QA_LEGACY_DATA_DIR 与基线（必读）

- 测试代码在 `tests/e2e/`（可复用、提交）；隔离驱动/依赖在 `.qa/`（`playwright-core`、`axe-core`、临时副本、日志、现场；**忽略，不提交**）；产物写到 `artifacts/`（截图、报告、a11y JSON；**忽略，可重生成**）。
- 安装隔离依赖（一次性）：`cd .qa; yarn add playwright-core axe-core --non-interactive; cd ..`。使用系统 Chrome；可用 `QA_CHROME=<path>` 覆盖路径。
- **旧基线数据源（只读）**：完整 full 套件固定期望旧库基线 **297 授权码（206 可用 / 91 已分配）、31 审计、22 imported、logs 11、归档 2310、2 legacy 批次**。交付时真实 `data/` 已迁移 v3 且持续被业务使用（00:50 审计 33；后续最新观测 35；logs 13+），**不能作基线**；本版本首次启动真实 `data/` 会迁移到 v4。标准做法：把 `data/backups/pre-migration-v2-20261223-163155.db` 复制为 `.qa/tmp/e2e-baseline-source/auth-platform.db`，复制 `data/audit-archives/`（至少 `audit-2026-08.db`）到 `.qa/tmp/e2e-baseline-source/audit-archives/`；**不要用应用预先打开该目录**。然后设置环境变量再跑 full：

  ```powershell
  $env:QA_LEGACY_DATA_DIR = (Resolve-Path .qa/tmp/e2e-baseline-source).Path
  node tests/e2e/run.mjs --suite=full --port=18081
  ```

  `tests/e2e/lib/fixtures.mjs` 的 `LEGACY_DATA_DIR = process.env.QA_LEGACY_DATA_DIR ? resolve(env) : resolve(ROOT,'data')`；各 Profile 复制基线源的 `auth-platform.db*`（含 `-wal`/`-shm` 若存在）与 `audit-archives/` 到 `.qa/tmp/<runId>/<profile>/data`，由应用首次打开自动迁移。基线源只读，`DATA-01` 校验其 sha256 前后一致；`ENV-02` 校验旧基线计数。**不设置 `QA_LEGACY_DATA_DIR` 会回退 live `data/` 并在 `ENV-02` 失败（不是产品回归）**。
- 运行：`node tests/e2e/run.mjs --suite=full --port=18081 [--keep] [--only=auth,alloc,...] [--report=artifacts/other.json]`；`--only` 仅调试，最终验收跑完整 full；`--suite=all` 是 full 别名。
- **baseline 套件已退役**：`--suite=baseline` 输出退役提示并以退出码 2 结束；`tests/e2e/suites/baseline.mjs` 已删除；`artifacts/e2e-baseline-report.json` 仅历史留档。不要再恢复它或引用旧 18080 基线验收。
- 最近结果（2026-12-28 15:34–15:41，`dist` 15:34:16/15:34:18，含“记住账号和密码”）：**80/80 PASS，0 FAIL，0 SKIP，0 defects，1 warning（A11Y-09 触控提示，非阻断）**；runId `full-20261228-153420`，15:34:20–15:41:29（428.993s）；axe 5 页 0 违规；91 张截图；报告 `artifacts/e2e-report.json`；AUTH 9（含 `AUTH-09`）、A11Y 10（`A11Y-02` 已含记住账号复选框）、其余套件同第 4 轮。基线源 sha 前后未变、`originalDataTouched=false`。历史：第 4 轮（2026-12-24 01:28 构建）**79/79 PASS**，report `e2e-round4-report.json`；v2.0.4 三轮 54→77→79；见 `docs/page-redesign/04-使用测试报告.md` §4.5。D-15 已包含在 2.1.0 构建内并由全量通过。
- 选择器约定：抽屉用 `.app-drawer.open, .el-drawer.open` 或 `:visible`（关闭的 EP 抽屉仍留在 DOM）；对话框用 `.app-dialog:visible`；移动卡片 `.record-card`；不要用裸 `.app-drawer`。详见 `tests/e2e/README.md` 与 `PLAN.md`。
- `.qa/README.md` 有依赖安装、端口/现场清理与常见问题（其中 18080 基线属历史）；`tests/e2e/PLAN.md` 是用例矩阵、v2.4 旧接口清理、第 4 轮与 v2.6 登录记忆回归记录。

## 4. 表单对齐几何回归（D-15）

- 背景：仅单侧有底部 hint/error 时左右输入框高低不一致；2026-12-24 已在共享样式层修复（`.field-stack` flex column、`.form-grid`/`.import-fields` `align-items:start`）；2.1.0 构建已包含。
- 脚本：`scripts/verify-form-alignment.mjs`，用 `.qa/node_modules/playwright-core` 启动系统 Chrome（1848×918），检查 Telnet（含 host error）、ADB、Import、库存弹窗共 **13 项** top/height delta ≤1px；截图写 `artifacts/form-alignment/`，报告写 `artifacts/form-alignment-verification.json`。
- 运行前需启动一个**隔离数据副本**的应用（不要用 live `data/`），并提供环境变量：
  ```powershell
  $env:BASE_URL='http://127.0.0.1:18112'; $env:ADMIN_USER='...'; $env:ADMIN_PASSWORD='...'
  node scripts/verify-form-alignment.mjs
  ```
  该脚本不负责启动服务或准备数据；任何可登录的隔离实例均可（库存页至少需打开新增弹窗；无需写入有效数据）。
- 修改 `.field-stack`/`.form-grid`/`.import-fields`/表单模板/响应式布局后复跑，并保持 `tests/design-system.test.ts` 的静态约束通过。

## 5. 验证矩阵（按改动类型）

| 改动 | 至少执行 |
|---|---|
| 文档 / README / `.agents` / `.gitignore` | 不跑代码测试；检查相对链接、旧接口路径引用（仅限“已移除/历史”上下文）、`git diff --check`、与源码事实一致；`node scripts/check-doc-links.mjs` |
| 纯文案/小样式（不改结构） | `yarn typecheck`；`yarn test`（design-system 等）；`yarn build:web`；必要时截图/几何回归 |
| 共享样式/组件/表单/响应式 | `yarn typecheck`、`yarn test`、`yarn build`、表单对齐脚本 + 相关 E2E/人工视觉（浅/深、390、键盘） |
| 记录配置/前端 API/视图逻辑 | `yarn typecheck`、`yarn test`、`yarn build`、相关 E2E（或说明未重跑理由与替代验证） |
| 后端服务/查询/导入/导出/审计 | `yarn typecheck`、`yarn test`、`yarn build`、`node scripts/verify-frozen-endpoints.mjs`、相关 E2E |
| 管理端接口 / 路径清理 | 上述 + `records-api`（旧端点 404、别名忽略、imports camelCase）+ 同步 `docs/api.md`/`.agents/` + E2E；旧路径/别名/回退不得恢复 |
| 冻结设备接口 | 上述 + 冻结基线脚本 + `device-api`/`endpoint-contract` + 真实进程冒烟；常规模式不得改变旧行为；镜像模式的禁用路由/服务层分配拒绝由 `mirror-routes` 覆盖，基线中 `distribution-service.ts` 哈希更新必须说明原因 |
| 数据上报 / 归档同步 / 镜像模式 / 快照导入 | `yarn typecheck`、`yarn test`（重点 data-link-config、tar-gzip、data-upload、mirror-import、mirror-routes、auth-mode）、`yarn build`、冻结脚本；真实双服务联调仅用临时目录与合成 DB，不碰真实 `data/` 或令牌；改前端模式/上报/快照页另跑 typecheck/test/build 与浏览器冒烟/axe |
| 云端产品备注 / 云端优先 / 拉取配置 | `yarn typecheck`、`yarn test`（重点 device-remarks-config、device-remarks-pull、device-remarks-priority、device-remarks-ui、db-migration、mirror-import、design-system）、`yarn build`、冻结脚本；联调仅用临时目录、合成备注与假令牌；同步 docs/operations、deploy/DEPLOYMENT、config.example.json、.agents/configuration；不新增页面/导航，样式只在 pages-workbench.css |
| 数据库/迁移/回填 | `db-migration`、`import-batch`、`records-api`；在隔离副本练 `db:status`/`db:migrate`/`db:restore`；绝不写 live data |
| 配置/启动/打包/部署指引 | `config.test.ts`、`yarn build`、必要时 `yarn package:standalone` 冒烟并核对包根 `DEPLOYMENT.md`；核对 `deploy/DEPLOYMENT.md`、`docs/operations.md`、`config.example.json`、deploy 示例；tag workflow 校验 |
| 发版/标签 | 先看 [git-release.md](git-release.md)；版本/构建/测试（30 文件 / 209 用例）、版本一致性、打包与 `DEPLOYMENT.md` 校验 |

## 6. 文档维护流程（本次重组后约定）

- **README.md**：只写产品功能/流程/业务规则 + 底部路径指引（含 `deploy/DEPLOYMENT.md`）；技术细节一律不进 README。
- **docs/**：当前技术文档（`README.md` 为总览）；新增/重命名时更新 `docs/README.md`、根 `AGENTS.md` 目录与 `.agents/README.md`。
- **deploy/DEPLOYMENT.md**：最终用户部署指引；随发行包根目录复制并由 tag workflow 校验；改发行包内容、启动/改密、服务安装、备份升级回滚时同步它和 `docs/operations.md`。
- **docs/page-redesign/**：2026-12 页面重构档案（原 `docs/01`–`04` + `README.md`）。属于带日期快照；保留历史结论，重要后补追加日期记录，不静默改历史（D-15 与 2026-12-24 v2.1.0 旧接口清理/部署指引已追加补记；01/03/04 顶部有后续变更说明）。
- **`.agents/`**：当前开发规则/注意事项；根 `AGENTS.md` 仅路由与红线。
- 移动文档或改接口后：全仓搜索旧路径（`docs/0[1-4]`、`docs/02-design-system.md` 等）与旧章节引用（`AGENTS.md §`）；旧管理端路径/旧别名只允许出现在“已移除/历史”上下文；核对 `docs/page-redesign/README.md`、`docs/README.md`、`.agents/README.md`、根 `AGENTS.md` 索引。
- 链接检查：`node scripts/check-doc-links.mjs` 会扫描 `README.md`、`AGENTS.md`、`.agents/*.md`、`docs/**/*.md` 的相对链接并报告缺失目标（忽略外链/纯锚点/代码块）；跨目录路径以文件所在目录为基准（`../`、`../../`）；它只校验目标文件，锚点需另行核对。
- 历史快照里对 `artifacts/...` 的引用指向本地验收产物；`artifacts/` 已忽略，可由测试命令重生成，不要为了“链接可达”把大量截图/日志提交进库。

## 7. Windows 与工作区注意

- PowerShell 路径/引号：含空格路径加引号；`node --experimental-sqlite` 的 warning 正常；`git diff --check` 对 CRLF 可能提示 warning，无内容错误即可。
- `yarn dev` / `yarn build:web` 若报 esbuild 临时文件 `Access is denied`：esbuild 会把超过 1MB 的 transform 输入写入系统临时目录；`vite.config.ts` 已把 Vite/esbuild 临时目录固定到项目内 `.tmp/vite`（已忽略），无需修改系统 `TEMP`/`TMP`。修改构建入口时不要移除这段配置。
- 不要提交 `.qa/`、`.work/`、`.inspect/`、`artifacts/`、`data/`、`node_modules/`、`dist/`、`release/`、`build/`、本地 `config*.json`、日志；详见 `.gitignore` 与 [git-release.md](git-release.md)。
- 不要复制真实 `data/` 到被忽略目录以外或在 E2E 里写它；E2E 用 `QA_LEGACY_DATA_DIR` 只读基线源，再由 harness 复制到 `.qa/tmp/<runId>/...`；禁止用应用预先打开基线源目录。
- 结束测试进程：确认端口 18081（full）/18112（几何回归）/8080（开发）等已释放（`Get-NetTCPConnection -State Listen`）；18080 属已退役 baseline；`--keep` 保留现场只在需要排障时用。
- 本机 Windows 已于 2026-12-24 01:36 `yarn package:standalone` 成功并冒烟（`release/AuthCodePlatform/` 含 exe、`public/`、`deploy/`、`config.example.json`、包根 `DEPLOYMENT.md` 11,206 B；单文件 exe `/healthz` 200、`/login` 200、管理员登录 200）；打包时重建 `dist/` 为 01:36（同源码），E2E 报告仍是 01:28 构建、结论不变。Linux/macOS 需由 tag workflow 三平台构建验证；发版前重新打包并核对包根 `DEPLOYMENT.md`。
