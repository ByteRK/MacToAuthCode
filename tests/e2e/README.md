# 浏览器 E2E 测试（tests/e2e）

真实 Chrome（系统安装的 Chrome，headless）上的端到端验收测试。**计划与完整用例矩阵见 [PLAN.md](PLAN.md)**；环境安装与基线记录见 **[.qa/README.md](../../.qa/README.md)**。

> **最新回归结果（2026-12-28 15:34 第 5 轮，v2.1.0 构建：`dist/public` 15:34:16 / `dist/server` 15:34:18，含“记住账号和密码”）：`80/80 PASS，0 FAIL，0 SKIP，0 defects，1 条观察 warning（A11Y-09）`**；axe 5 页 0 violations；旧基线数据源（`QA_LEGACY_DATA_DIR=.qa/tmp/e2e-baseline-source`）sha256 未变（`originalDataTouched=false`），live `data/` 未参与；runId `full-20261228-153420`（15:34:20–15:41:29），详见 `artifacts/e2e-report.json`、91 张截图、`artifacts/a11y/*.json`。历史第 4 轮 79/79 报告 `artifacts/e2e-round4-report.json`、截图/现场与 `e2e-round{1,2,3}-report.json` 留档。
>
> **2026-12-24 旧管理接口清理（已完成）**：E2E 全量切到新端点（`POST /api/admin/imports/preview`、`POST /api/admin/imports`、`GET /api/admin/imports/template`、`GET /api/admin/exports/assigned`、`GET /api/admin/exports/pid-remarks`、`GET /api/admin/records/log-archives`）；已删除的旧兼容端点不再出现在 E2E 中（0 调用/0 代码残留）。旧构建 `baseline` 套件已**退役删除**（`--suite=baseline` 退出码 2）。完整 E2E 的旧库基线由 **`QA_LEGACY_DATA_DIR`** 提供（未设置时默认仓库 `data/`，但当前 live `data/` 已迁移 v3 且被业务使用，不能作旧基线）；基线源由 `data/backups/pre-migration-v2-20261223-163155.db` + `data/audit-archives/` 重建。

## 运行

```powershell
# 1) 一次性准备隔离依赖（不写根 package.json / yarn.lock；不下载浏览器）
cd .qa
yarn add playwright-core axe-core --non-interactive
cd ..

# 2) 旧基线数据源（只读；当前 live data/ 已迁移 v3 + 新增 2 条计数审计，不能直接用）
#    由 pre-migration v2 备份 + audit-archives 重建；不要用应用预先打开该目录
New-Item -ItemType Directory -Force .qa/tmp/e2e-baseline-source/audit-archives
Copy-Item data/backups/pre-migration-v2-20261223-163155.db .qa/tmp/e2e-baseline-source/auth-platform.db
Copy-Item data/audit-archives/audit-2026-08.db .qa/tmp/e2e-baseline-source/audit-archives/audit-2026-08.db
$env:QA_LEGACY_DATA_DIR = (Resolve-Path .qa/tmp/e2e-baseline-source).Path

# 3) 完整 E2E（前端就绪 + yarn build 之后；仅用 127.0.0.1:18081；三个 Profile 各自复制基线源后由应用自动迁移）
node tests/e2e/run.mjs --suite=full --port=18081
# `--suite=all` 是 full 的别名；不再有 `--suite=baseline`（已退役）

# 调试：只跑部分域（env/cleanup 仍执行；logs-batch 会自动先跑 import 以准备数据）
node tests/e2e/run.mjs --suite=full --only=alloc,logs-legacy
node tests/e2e/run.mjs --suite=full --only=errors
node tests/e2e/run.mjs --suite=full --keep          # 保留 .qa/tmp/<runId> 现场（临时库/下载/截图依赖）
node tests/e2e/run.mjs --suite=full --report=artifacts/other.json

```

完整 E2E 使用 `--only` 可选域：`auth, layout, alloc, logs-legacy, a11y, visual, import, logs-batch, errors`。

**`QA_LEGACY_DATA_DIR`（旧基线数据源）**：`lib/fixtures.mjs` 的 `LEGACY_DATA_DIR` 读取该环境变量（绝对或相对路径均可，未设置时回退 `resolve(ROOT,'data')`）。`snapshotOriginalData()`、`prepareIsolatedData()`、`ENV-02`、`DATA-01`、`RUN` 报告均以它为准；每个 Profile 复制 `<源>/auth-platform.db`（含 `-wal`/`-shm` 若存在）与 `<源>/audit-archives/` 到 `.qa/tmp/<runId>/<profile>/data`，由应用自动迁移。旧基线期望：**297 授权码（206/91）、31 审计、22 imported、91 已分配、logs 11 行、归档 2310（4309 原始）、2 个 legacy 批次**。**不要指向已迁移 v3 的 live `data/`**（当前 33 审计/新增计数审计），也不要用应用预先打开基线源目录。

产物：

- `artifacts/e2e-report.json`：机器可读报告（最终第 4 轮；`phase/status/environment/summary/suites[].cases[]/defects/artifacts`；含 `environment.dataIsolation.legacyDataSource` 与 `legacyDataSourceIsOverride`）。归档：`artifacts/e2e-round4-report.json` 与最终同内容，历史报告 `artifacts/e2e-round{1,2,3}.json`；`e2e-baseline-report.json` 为已退役 baseline 套件的历史留存，不再更新。
- `artifacts/screenshots/{desktop,mobile,states}/*.png`；失败自动截图 `states/fail-<CASE-ID>.png` 并在 `failurePageContext` 附 URL/title/正文片段。
- `artifacts/a11y/<page>.json`：axe-core 原始结果（完整 E2E）。
- `.qa/logs/*.log`：被测应用 stdout/stderr；`.qa/tmp/<runId>/`：三个 Profile 的临时数据库副本、xlsx 夹具、下载、认证状态（默认运行后清理）。
- 基线数据源（`QA_LEGACY_DATA_DIR` 指定目录或默认 `data/`）前后 sha256 比对、QA 端口释放、临时目录清理在 `CLEANUP/DATA-01` 中断言；**不会调用已移除的旧兼容端点**。

## 目录

```text
run.mjs                    入口：--suite=full|all（baseline 已退役）；--port/--keep/--only/--report
suites/full.mjs            完整 E2E 编排：ENV 前置 → legacy-read → import-write → auth-errors → CLEANUP → 报告
suites/full/common.mjs     登录态复用(per-server)、openPage、主题亮度/对比度、焦点指示检测
suites/full/auth.mjs       AUTH-01..09（含记住账号和密码、本地凭据自动填入/清除）
suites/full/layout.mjs     LAYOUT-01..08（244px 侧栏 / ≤1024 抽屉 / ≤768 卡片 / 断点 / 视口切换 / 四表无内部横滚）
suites/full/allocations.mjs ALLOC-01..12（列表/搜索/空态/筛选/排序/分页/选择导出/详情/导出当前/自动刷新/移动）
suites/full/logs-common.mjs 日志断言工具（动作标签、oracle 行校验、动作切换）
suites/full/logs-legacy.mjs LOG-01..08（旧库 11 行、动作/搜索、归档只读/聚合/懒加载/分页、审计详情）
suites/full/logs-batch.mjs LOG-09..16（合并批次/明细懒加载/分页/筛选/错误注入/导出/实时分页/自动刷新合并）
suites/full/import.mjs     IMP-01..10（模板/导出/三步确认/重复/追加/分页/自动批次/坏文件/拖拽替换）
suites/full/errors.mjs     ERR-01..07（404/网络/初始失败/真实停服恢复/500/登录失败/导出失败）
suites/full/a11y.mjs       A11Y-01..10（skip-link/Tab/Enter/Esc/复选框/`/`/axe/语义/移动/错误语义）
suites/full/visual.mjs     VIS-01..05（浅/深色、reduced-motion、运行时切换、浮层几何）
lib/config.mjs             路径、QA 端口、专用测试凭据、视口
lib/playwright.mjs         从 .qa/node_modules 加载 playwright-core
lib/app-server.mjs         受管应用进程（隔离数据目录、QA 端口、日志、重启、构建新鲜度）
lib/fixtures.mjs           基线数据源（LEGACY_DATA_DIR ← QA_LEGACY_DATA_DIR 或 data/）、数据副本、xlsx 生成/解析（含坏文件夹具）、基线源 sha256 快照
lib/browser.mjs            浏览器/上下文/诊断、溢出检测、读表、UI 快照
lib/a11y.mjs               axe-core 扫描、焦点/Tab 顺序/可访问名称审计
lib/test-run.mjs           轻量 runner + 报告（PASS/FAIL/SKIP、截图、缺陷）
```

## 约定

- **只写隔离副本**：应用始终以 `--data-dir .qa/tmp/<runId>/<profile>/data` 启动；基线数据源（`QA_LEGACY_DATA_DIR` 或默认 `data/`）只读（复制/只读查询），前后做 sha256 校验；`DATA-01` 断言 `originalDataTouched=false`。错误行注入（LOG-13）只写临时副本对应的 `import_batch_rows`/`import_batches`/`import_batch_runs` 并校验路径含 `.qa/tmp/`。
- **只用 QA 端口**：完整 E2E 用 `127.0.0.1:18081`（三个 Profile 串行复用；ERR-04 停服后同端口重启）。历史 `18080` 基线端口已随 baseline 套件退役（仅 `config.mjs` 的默认回退与范围校验保留 `>= 18080`）。
- **端点（2026-12-24 清理后）**：`POST /api/admin/imports/preview`、`POST /api/admin/imports`、`GET /api/admin/imports/template`、`GET /api/admin/exports/assigned`、`GET /api/admin/exports/pid-remarks`、`GET /api/admin/records/log-archives`；保留 `/api/admin/records/*`、`/api/admin/import-batches*`、`/api/admin/exports/allocations|logs`、codes/pids/production-counters/adb/telnet/auth/overview 等；冻结 `POST/OPTIONS /api/device/authorize` 与 `GET /healthz`。已删除的旧兼容路径（`/api/admin/allocations`、`/api/admin/logs`、`/api/admin/log-archives`、`/api/admin/export/template|assigned|logs`、旧单数 `/api/admin/import/preview` 与 `/api/admin/import`、`/api/admin/pids/remarks/export`）**不再由 E2E 调用**。
- **真实交互**：点击、输入、Tab/Enter/Esc、拖拽、视口、下载都走 Playwright 真实事件；接口仅用于构造数据（设备接口产生审计、API 追加导入、oracle 查询）。
- **语义优先的选择器**：按角色、可访问名称、`data-testid`、配置文案与约定选择器定位（详见 PLAN §5）；联调时用 `dumpUiSnapshot(page, label)` 输出交互元素/表头/正文到 `.qa/tmp/ui-snapshots/`。**抽屉必须用 `.app-drawer.open, .el-drawer.open`**（或 `[role=dialog]:visible`）——Element Plus 关闭后保留隐藏旧实例（如隐藏的「操作详情」），裸 `.app-drawer` strict locator 会命中隐藏实例；弹层用 `.app-dialog:visible` / `[role=dialog]:visible`。卡片断点统一 **≤768px**；导航最终文案：授权码管理 / ADB 授权写入 / Telnet 授权写入。
- **缺陷**：`s.case` 失败自动生成 `DEF-<caseId>` + 失败截图；`run.defect()` 用于非用例绑定的观察（如选择复选框命名，见 PLAN §8）。不通过改测试掩盖产品缺陷；契约变化先与 Lead/后端确认。
- **测试数据**：旧库 297 条授权码 / 31 审计 / 1 归档；合成批次 `QA-E2E-合并批次`、`QA-E2E-分页批次`、`QA-E2E-默认PID`；导入后状态与注入细节见 PLAN §3.3–3.4。
- **服务重启与会话**：后端 `AuthService.secret` 为进程级随机值，真实重启后旧 Cookie 失效；ERR-04 按“停机错误态 → 重启 → 重试触发登录已失效 → 重登恢复”验证（网络级失败直接重试成功由 ERR-02/03 覆盖）。
