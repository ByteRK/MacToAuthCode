# 浏览器端到端测试计划（E2E Test Plan）v2.6 · 记住账号密码回归通过

> 状态：**2026-12-28 登录“记住账号和密码”回归通过**——15:34 构建（v2.1.0：`dist/public` 15:34:16、`dist/server` 15:34:18）：**80/80 PASS，0 FAIL，0 SKIP，0 defects，1 条观察 warning（A11Y-09）；axe 5 页 0 violations；基线数据源 `.qa/tmp/e2e-baseline-source` sha256 未变（originalDataTouched=false）**。详见 §8。
>
> 本轮 E2E 已全量切换到新端点（`/api/admin/imports/preview|imports|imports/template`、`/api/admin/exports/assigned|pid-remarks`、`/api/admin/records/log-archives`），旧兼容端点 0 残留/0 调用；已退役并删除 `baseline` 套件；旧库基线改由 **`QA_LEGACY_DATA_DIR`** 提供（当前 live `data/` 已迁移 v3 且被业务使用，不作基线）。
>
> **2026-12-28 后续变更**：登录页新增“记住账号和密码”复选框（`AUTH-09`），勾选并成功登录后在本浏览器 `localStorage` 保存账号与密码，退出/新会话自动填入，取消勾选立即清除；`A11Y-02` 键盘顺序更新为“密码显隐 → 记住账号复选框 → 登录按钮”。本次相关验证记录见 §8。
>
> **2026-12-24 01:25 起**：旧兼容端点（`/api/admin/allocations`、`/api/admin/logs`、`/api/admin/log-archives`、`/api/admin/export/template|assigned|logs`、旧单数 `/api/admin/import/preview|import`、`/api/admin/pids/remarks/export`）已从 API 方案中移除（认证后 404；E2E 不再调用）。新路径见 §3.2/§5。**旧构建 `baseline` 套件已随旧接口移除而退役**（`tests/e2e/suites/baseline.mjs` 已删除；`--suite=baseline` 报错；历史 12/12 结果仅留档）。
> 负责人：QA（Agent `qa` / shared task `task-2`）
> 关联文档：[tests/e2e/README.md](README.md)（运行方式）、[.qa/README.md](../../.qa/README.md)（环境与基线证据）、`artifacts/e2e-report.json`（机器可读结果）。

---

## 1. 目的与范围

用**真实浏览器**（系统 Chrome 159，headless，`playwright-core`）对重构后的管理后台做端到端验收。所有用例通过真实点击、键盘输入、Tab/Enter/Esc、视口切换、下载完成；接口仅作为**断言 oracle** 或用于构造数据（设备接口产生审计、API 追加导入），**不以接口测试替代页面操作**。

覆盖 Lead 指定范围：

1. 登录、路由鉴权（未登录重定向 / 401）、会话失效；
2. 1440×1000 与 390×844 视口、无水平溢出、244px 侧栏与移动抽屉；
3. 分配记录：搜索、PID/批次筛选、服务端排序、分页、选择与导出所选/导出当前、详情抽屉、自动刷新、移动卡片；
4. 操作记录：动作多选、搜索、分页；导入批次摘要（同批次增量合并、不刷屏）；批次明细懒加载、行分页、按结果筛选、错误明细；归档只读/历史聚合/导出禁用；导出与自动刷新合并；
5. 批量导入：模板/导出已分配、选文件→检查预览→确认导入、重复项、默认 PID、同批次追加、空批次自动生成、分页批次、坏文件与行校验失败、拖拽/替换/取消、进入批次明细；
6. 异常：未登录 API 401、错误密码、无效文件、404、网络失败/初始加载失败/HTTP 500、**真实后端停机与恢复**、导出失败/恢复；
7. 键盘可达与可访问性：skip-link、Tab 顺序、Enter、Esc、焦点可见/焦点陷阱、`/` 聚焦搜索、axe、名称与语义审计、移动键盘与触控目标；
8. 浅/深色（`prefers-color-scheme`）、运行时主题切换、`prefers-reduced-motion`、关键浮层几何/截图基线；
9. 机器可读报告与缺陷清单。

不在本轮范围：设备接口兼容性（Vitest `tests/device-api.test.ts` 锁定）、ADB/Telnet 真机写入、打包/部署、数据库迁移单元级验证（由后端测试覆盖；E2E 只验证迁移后旧数据在页面可读与归档只读）。

---

## 2. 环境与运行

| 项 | 值 |
|---|---|
| OS / Node / Yarn | Windows / Node v22.20.0 / Yarn 1.22.22 |
| 浏览器 | 系统 Chrome **159.0.8154.113**：`C:\Program Files\Google\Chrome\Application\chrome.exe`（Edge 为候选） |
| 驱动 | **playwright-core 1.66.1**（安装在隔离的 `.qa/`，不下载浏览器二进制；`headless + executablePath`）；辅助 **axe-core 4.14.1** |
| 被测构建 | `dist/server/main.js` + `dist/public`（`yarn build:web` / `yarn build:server`）；`ENV-01` 校验 dist 新于 `web/`、`server/`、`shared/` 源文件 |
| 端口 | 完整 E2E **127.0.0.1:18081**（Profile 串行复用；不碰 8080/8090）。18080 仅属已退役的 baseline 套件 |
| 凭据 | 仅 QA 专用临时实例：管理员 `admin / Qa-Login-Only-2026!`、操作密码 `Qa-Ops-Only-2026!`（启动参数注入；非真实生产值） |

```powershell
cd .qa; yarn add playwright-core axe-core --non-interactive; cd ..   # 一次性（不写根 package.json/yarn.lock）
$env:QA_LEGACY_DATA_DIR = (Resolve-Path .qa/tmp/e2e-baseline-source).Path   # 旧基线源（见 §3.1；当前 live data/ 已迁移 v3，不能直接作旧基线）
node tests/e2e/run.mjs --suite=full --port=18081                     # 完整 E2E，默认 18081
node tests/e2e/run.mjs --suite=full --only=alloc,logs-legacy         # 调试：只跑指定域（env/cleanup 仍会执行）
node tests/e2e/run.mjs --suite=full --keep                           # 保留 .qa/tmp/<runId> 现场
```

`--suite=full` 仅应在 Lead 明确“前端就绪”且重新构建后执行；`ENV-01` 失败会中止后续页面用例（避免测到旧界面）。`--suite=all` 为 full 别名；`--suite=baseline` 已退役（报错退出）。产物：`artifacts/e2e-report.json`（覆盖）、`artifacts/screenshots/{desktop,mobile,states}/*.png`、`artifacts/a11y/*.json`、`.qa/logs/*.log`；临时数据/下载/认证状态在 `.qa/tmp/<runId>/`（默认结束清理）。历史基线报告 `artifacts/e2e-baseline-report.json` 仅留档。

---

## 3. 数据隔离与测试数据

> 原则：**绝不向基线数据源（`QA_LEGACY_DATA_DIR` 或默认 `data/`）写入**。所有实例以显式 `--data-dir .qa/tmp/<runId>/<profile>/data` 启动；`QaAppServer` 拒绝仓库 `data/` 与 `QA_LEGACY_DATA_DIR` 路径；前后对基线源全部文件做 sha256 比对（`CLEANUP/DATA-01` 断言 `originalDataTouched=false`）；结束后轮询确认 QA 端口释放并清理临时副本。
>
> **旧基线数据源（2026-12-24）**：真实 `data/` 已迁移 v3 并新增 2 条计数审计（`audit_logs=33`），不能直接作旧基线。`.qa/tmp/e2e-baseline-source/` = `data/backups/pre-migration-v2-20261223-163155.db`（复制为 `auth-platform.db`，schema_version=2）+ `data/audit-archives/audit-2026-08.db`；只读、不预迁移，每个 Profile 复制后由应用自动迁移。`fixtures.mjs`：`LEGACY_DATA_DIR = QA_LEGACY_DATA_DIR ? resolve(env) : resolve(ROOT,'data')`；`snapshotOriginalData()`/`prepareIsolatedData()`/`ENV-02`/`DATA-01`/报告均以该来源为准（报告 `environment.dataIsolation.legacyDataSource`）。**不要指向 live `data/`**。

### 3.1 数据档案（Profile，串行复用 18081）

| Profile | 数据来源 | 用途 | 写入性 |
|---|---|---|---|
| `legacy-read` | 复制基线源 `auth-platform.db*` + `audit-archives/`（`QA_LEGACY_DATA_DIR`，本次为 `.qa/tmp/e2e-baseline-source/`） | ENV、AUTH、LAYOUT、ALLOC、LOG-01..08、A11Y、VIS | 只读（仅 GET/只读预览） |
| `import-write` | 再复制一份基线源 | IMP-01..10 → LOG-09..16 | 写入临时副本（导入、设备分配、错误行注入） |
| `auth-errors` | 再复制一份基线源 | ERR-01..07（含真实停/启后端） | 基本只读；ERR-04 会重启同一临时实例 |

### 3.2 旧库事实（旧基线源：pre-migration v2 备份 + 归档；各 Profile 复制后由应用迁移到当前 schema（v4）；最终以接口 oracle 为准）

- `auth_codes` 297 条：**206 available / 91 assigned**；12 个 PID、15 个批次。已分配最多：`7JfPlujp` 51、`U7H9Vi6d` 8、`jS8x0KtQ` 8；批次 `Z20_Max_20260805` 41、`Z20_MEE 20260806` 2。
- 最新分配：`123456 / sng6JbbPxR2k / AA:BB:CC:DD:EE:FF / 20261015_1225 / assigned_at 2026-10-16 07:14:45 UTC` → 展示 **2026-10-16 15:14:45**（Asia/Shanghai）；第二行 `KObDa6GJ_test` 带备注 `咖啡机EH2 测试环境`（DID `snyHPH3Vc2V1`，UTC 2026-08-26 01:26:05 → 09:26:05）。
- `audit_logs` 31 条：`assigned` 1、`reused` 2、`updated` 6、`imported` 22；迁移后 22 条旧 imported 回填为 **2 个历史批次**：`20261015_1225`（20 行，last 2026-10-15 04:25:55 UTC）与 `20261009_0948`（2 行，last 2026-10-09 01:49:34 UTC）。**旧库默认操作记录 = 11 行（9 审计 + 2 批次）**，不是 31。
- 归档 `audit-2026-08.db`：4309 行；旧 `imported` 2001 条（CIOT 2000 + Excel 1）按 `(date,message)` 聚合为 2 条历史摘要；归档默认 **2310 行**（4309 - 2001 + 2）。归档 `actions=imported`=2，`actions=deleted`=2002；CIOT 明细 2000 行（首 DID `snpLFfwfjY6w`，末 `snXBJb3Dicu9`，行号 1–2000）；Excel 明细 1 行（PID `CBRDzwcm`，DID `sn0gUEoBzwJg`）。
- `pid_metadata` 3 条；`pid_distribution_controls`：`123456` active，`KObDa6GJ_test`/`U7H9Vi6d` inactive；`production_counters` 0。
- 归档接口 `/api/admin/records/log-archives`（旧 `/api/admin/log-archives` 已删除）：`{file:'audit-2026-08.db', label:'2026-08 归档', count:4309, oldestAt:'2026-08-26 03:19:22', newestAt:'2026-08-31 07:38:15'}`；页面选项 `2026-08 归档（4309 条）`，banner 显示显示时区 `2026-08-26 11:19:22 至 2026-08-31 15:38:15`。

### 3.3 导入夹具（`xlsx` 生成于 `.qa/tmp/<runId>/fixtures/`）

| 文件 | 行 | 预期 | 用例 |
|---|---|---|---|
| `import-merge-a.xlsx` | 5 | 可导入 2；重复 3：Excel 行 4 文件内、行 5 现有未分配、行 6 现有已分配 | IMP-05/06 |
| `import-merge-b.xlsx` | 2 | 可导入 1（`QA-DID-003`）；重复 1（行 3 `QA-DID-002` 未分配） | IMP-07 |
| `import-pagination.xlsx` | 32 | 可导入 30；重复 2：行 32 文件内、行 33 现有已分配 | IMP-08 → LOG-11..14 |
| `import-replace.xlsx` | 2 | 可导入 1（`QA-REPLACE-DID-001` 全新）；重复 1（行 3 文件内重复） | IMP-10 替换文件预览（不受先前导入状态影响） |
| `import-no-pid.xlsx` | 2 | 无 pid 列；页面默认 PID `QA_E2E_DEFAULT_PID` 时 2 条全可导入 | IMP-03、IMP-09、IMP-10 |
| `bad-missing-license.xlsx` | 1 | 缺 `license` 列 → “导入文件缺少必填列：license” | IMP-04 |
| `bad-empty.xlsx` | 0 | 仅表头 → “Excel 中没有可导入的数据” | IMP-04 |
| `bad-row-values.xlsx` | 2 | 行 2 license 为空、行 3 PID 为空 → “导入校验失败” + error list 2 条 | IMP-04 |
| `bad-corrupt.xlsx` / `bad-notes.txt` | — | 无法解析/无有效列 → 可读错误 | IMP-04 |

固定批次：`QA-E2E-合并批次`、`QA-E2E-分页批次`、`QA-E2E-默认PID`、`QA-E2E-坏文件批次`（失败预览不应创建）；导入后自生成 `yyyyMMdd_HHmm` 批次。合成 PID：`QA_E2E_PID` / `QA_E2E_DEFAULT_PID`。

### 3.4 导入后的预期状态（`import-write` Profile，用于 LOG-09..16）

`import-write` 起始：旧库 297 条 / 91 分配 / 日志 11 行 / 2 历史批次。导入完成后：

| 动作 | 授权码 | 批次/日志变化 |
|---|---|---|
| IMP-03 默认 PID 2 条 | +2（PID=QA_E2E_DEFAULT_PID） | 新批次 `QA-E2E-默认PID`（1 次 / 2 行 / 2 导入） |
| IMP-06 合并 A（2 导入 / 3 跳过） | +2 | 新批次 `QA-E2E-合并批次`（第 1 次：5 行 / 2 导入 / 3 跳过） |
| IMP-07 合并 B（1 导入 / 1 跳过） | +1 | `QA-E2E-合并批次` 合并：**runCount=2、totalRows=7、inserted=3、skipped=4、error=0**；2 条 run；明细 7 行（原始行号 2,3,4,5,6,2,3；说明依次 `导入成功,导入成功,导入文件内,未分配,已分配,导入成功,未分配`） |
| IMP-08 分页批次（30 导入 / 2 跳过） | +30 | `QA-E2E-分页批次`：32 行 / 30 导入 / 2 跳过 / 0 错误；明细行号 2..33（第 2 页 22–33，末 2 行跳过） |
| IMP-09 自动批次（2 条，默认 PID 用独立 `QA_E2E_AUTO_PID`，避免与 IMP-03 已导入的 `QA_E2E_DEFAULT_PID` 冲突） | +2 | 新批次 `yyyyMMdd_HHmm`（1 次 / 2 行 / 2 导入） |
| 合计（LOG-09 初始） | 334 | 日志 **15 行** = 9 普通审计 + 6 导入批次（2 历史 + 4 新）；合并批次在时间线只 1 行，**合并 2 次/新增 3/跳过 4** |

- **错误行注入**（LOG-13，只写临时副本）：向 `import_batch_rows` 为分页批次写入 1 条 `outcome='error'`（row_number 34、`QA-ERROR-ROW-001`、说明 `模拟写入失败：服务端校验失败`），同步将 `import_batches`/`import_batch_runs` 的 `error_count +1`、`total_rows +1`、`status='partial'`。随后：批次 状态 部分完成、**33 行 / 已导入 30 / 已跳过 2 / 失败 1**；失败筛选仅 1 行（行 34）；`查看失败项 1` 快捷入口出现；主列表日志仍 15 行，分页批次摘要显示 `失败 1`。注入前该筛选应为空态 `该结果下暂无明细`（LOG-12）。
- 归档历史明细的 `rowNumber`（Lead 00:10 修复）：**按原始归档序 `ROW_NUMBER()` 编号后再过滤**；未过滤第 2000 行为 2000，按 DID 搜索命中该行时仍显示 2000（不再重排为 1）。LOG-06 断言搜索行号 = 2000 且与接口 oracle 一致。
- 旧库已分配 DID `sng6JbbPxR2k` 分属 **2 个 PID**（id 98 `WoUbgLQe_test`、id 2280 `123456`；UNIQUE 仅 `(pid, did)`）→ 搜索该 DID 命中 **2** 条（ALLOC-02 断言 PID 集合）；唯一 DID `snyHPH3Vc2V1`=1；MAC `AA:BB:CC:DD:EE:FF`=1；批次 `Z20_Max_20260805`=41。
- **LOG-15**：用公开设备接口 `POST /api/device/authorize`（PID `123456`，12 个 MAC `02:00:00:00:01:01..0c`）产生 12 条真实新分配审计 → 日志 **27 行**；动作 `新分配` = 13；分页 20+7；每页 50 全量 27。
- **LOG-16**：通过管理导入 API 向 `QA-E2E-合并批次` 再导入 1 行（`QA-DID-004`，`merge-c.xlsx`）→ 合并批次 **runCount=3、totalRows=8、inserted=4、skipped=4**；日志总数仍 27；自动刷新后该批次置顶且仍仅 1 行。
- `LOG-14` 导出在 LOG-15 之前执行：导出时日志 15 行、合并批次 2 次、分页批次含注入错误（30/2/1，部分完成）。最终以运行期接口 oracle 为准。

---

## 4. 判定标准、证据与缺陷

- PASS 条件：该用例所有 `c.check/equal/includes` 通过；失败自动生成 `DEF-<caseId>` 并附 `fail-<caseId>.png` + `failurePageContext`（URL/title/正文前 2500 字）。`run.defect()` 用于人工判定/次要观察（如 A11Y 复选框命名）。
- 级别：`critical`（核心不可用/数据错误/安全）、`major`（主要需求不满足/明显 UX）、`minor`（非阻塞）、`info`。
- `ENV-01`（构建新鲜度/新登录页）失败 → 不再跑页面用例；`CLEANUP/DATA-01` 必跑（基线数据源未改、端口释放、临时清理）。
- 每个用例可带 `evidence`（data/screenshot）、`notes`、`warnings`；报告字段：`phase/status/environment/summary/suites[].cases[]/defects/artifacts`。
- 失败溯源顺序：产品缺陷 → 测试选择器/时序（需修正测试并说明）→ 环境问题。**不通过改测试掩盖产品缺陷；预期变化必须先与 Lead/后端确认契约。**

---

## 5. 已确认实现约定（选择器/行为，v2 基准）

> 来源：Lead 2026-12-23 23:39 + 23:56 同步 + 实际阅读 `web/router.ts`、`AppLayout.vue`、`RecordTable/RecordFilters/AppPagination/AppDialog/AppDrawer/ConfirmDialog/ToastHost/FileDropzone/BatchDetailDrawer/RecordCell/RecordDetail` 与 11 个视图、`server/routes/record-routes.ts`、`server/services/{excel,record,import-batch,export}-service.ts`。

- **壳/导航**：`#app-sidebar` 桌面 `position:fixed` 宽 **244px**；`<main id="main-content" tabindex="-1">`；`.skip-link[href="#main-content"]` 文案「跳到主要内容」；移动断点 `max-width:1024px`：`.mobile-topbar`（54px）内 `button[aria-label="打开导航"]`，离屏侧栏 + `.sidebar-scrim`，`.app-shell.nav-open`，`#app-sidebar[inert]`（`nav-open` 时 `mainInert`，Tab 在侧栏内循环）；关闭按钮 `aria-label="关闭导航"`；Esc/遮罩/点导航项关闭；`closeNav(true)` 焦点回菜单；body overflow 锁。侧栏 3 组 9 项，**最终文案（23:56 统一）**：运行总览 / 生产计数 / PID 清单 / **授权码管理** / 批量导入 / **ADB 授权写入** / **Telnet 授权写入** / 分配记录 / 操作记录；`.nav-link.active[aria-current=page]`。`document.title = "<meta.title> · 授权码平台"`。
- **页面 h1**：运行总览 / 生产计数 / PID 清单 / 授权码管理 / 批量导入 / ADB 授权写入 / Telnet 授权写入 / 分配记录 / 操作记录；未知路由 AppShell 内 `.not-found-card`（StatePanel「页面不存在」/说明/「返回总览」→ `/`），**不重定向**，`title=页面不存在 · 授权码平台`（无 h1；StatePanel 用 `<strong>`）。
- **登录/鉴权**：`/login` 极简品牌+表单（`main.login-page`、`form[data-testid=login-form]`、h1「登录」、`input[autocomplete=username]`、`input[autocomplete=current-password]`、`[data-testid=login-submit]` 文案「登录」、显示/隐藏密码按钮 `aria-label=显示密码/隐藏密码`、`[data-testid=login-error][role=alert][aria-live=assertive]`、`.field-error[role=alert]`、输入 `aria-invalid/aria-describedby`）；无 skip-link；加载聚焦用户名；空提交 inline 校验；401 错误 inline **无 Toast**；成功回 `redirect` 或 `/`（`//` 协议相对被拒回 `/`）；守卫未登录 → `/login?redirect=<fullPath>`（`/` 不带）；已登录访问 `/login` → `/`；退出按钮 `#app-sidebar button[aria-label="退出登录"]` → `/login`；受保护 API 401 → `auth:expired` → Toast warning「登录已失效，请重新登录」+ `/login?redirect=<current.fullPath>`。**记住账号和密码**：`[data-testid=login-remember]` 是可访问名称为「记住账号和密码」的复选框，下方提示仅保存在当前浏览器；凭据存 `localStorage['auth-platform:remembered-login']`（`{version:1,username,password}`），初始/未勾选不保存，登录失败不写入；勾选并成功登录后退出再进入自动填入账号与密码且保持勾选（密码仍 `type=password`）；新的浏览器会话同样填入；取消勾选立即清除并阻止后续预填。
- **Toast**：`.toast-viewport .toast-item[role=status|alert].toast-item--{success,error,warning,info}`，`.toast-item__body`，关闭 `.toast-item__close`（`aria-label=关闭提示`）；自动消失（成功 3.8s / 错误 6.5s / 可操作 5.6s）。
- **浮层**：`.el-dialog.app-dialog`（h2 标题、关闭 `aria-label="关闭对话框"`；弹层用 `.app-dialog:visible` / `[role=dialog]:visible` 定位）；**抽屉**：Element Plus 关闭后仍保留隐藏 DOM（旧实例无 `.open`，Lead 实测裸 `.app-drawer` 会匹配到隐藏的「操作详情」）→ 断言/读取/关闭按钮一律限定在 **`.app-drawer.open, .el-drawer.open`**（当前打开的唯一实例），关闭判定 = 无 `.open` 且无可见 `.el-drawer/.app-drawer`；**禁止裸 `.app-drawer` strict locator**。`RecordDetail` 为 `.record-detail > .record-detail__item > .record-detail__label/.record-detail__value`。共享层（23:56 修复）：AppDialog `margin:auto` 居中（不再被 94vh 拉伸）、输入边框/深色按钮对比度、小字号 ≥12px、移动触控、过滤下拉宽度（1440 下分配/日志/库存/PID 四表 `scrollWidth == clientWidth`，无内部横滚——LAYOUT-02 断言 `.table-scroll` 及内部 `.el-scrollbar__wrap` 均无横向溢出）。
- **RecordFilters**（`.toolbar.record-filters[role=search]`）：搜索 `input`（placeholder 来自配置，`aria-label=搜索`）；`el-select`（`input[aria-label=PID|批次|动作|范围]`，wrapper `.el-select__wrapper`，下拉 `.el-select-dropdown:visible .el-select-dropdown__item`，多选 tag `.el-tag`+`.el-tag__close`，清除 `.el-select__clear`）；「重置」按钮（无活动筛选时禁用）；`/` 全局聚焦搜索（输入中、`.el-overlay`/打开抽屉/`.app-shell.nav-open` 打开时不劫持）。
- **RecordTable**：桌面 `.el-table`（表头/表体为两个 table；`readTable` 以 `.el-table` 容器读取）；选择列 `type=selection`（表头与行 `.el-checkbox__inner`）；**卡片断点统一 ≤768px**（23:56 更新，`useMediaQuery('(max-width: 768px)')`；769 起为表格）渲染 `.record-cards > article.record-card`（`.record-card__primary`/`__grid`/`__field`/`__label`/`__value`/`__footer`，操作按钮 `.row-action`、`选择第 N 条记录` 复选框、`.mobile-select-bar`「全选本页/已选 N 项」）；初始加载 `.record-skeleton`，后台 `.table-refreshing`，空态 `.state-panel`。
- **AppPagination**：`.pagination-bar`（`.pagination-meta`「共 N 条」+ `.el-pagination`：`layout="sizes, prev, pager, next"`、`.btn-prev/.btn-next`、`li.number`、`.is-active`、尺寸选择 `.el-select`）。每页 20/50/100。
- **分配记录 `/allocations`**：h1「分配记录」；actions `[data-testid=alloc-export-current]`「导出当前」、`[data-testid=alloc-refresh]`「刷新」；`[data-testid=alloc-sort-note]`「排序：分配时间 · 降序」；`[data-testid=alloc-last-sync]`「已同步 HH:mm:ss」；`[data-testid=alloc-auto-refresh][role=switch][aria-checked]`；选择栏 `.selection-bar[data-testid=alloc-selection-bar]`「已选 N 条」+ `alloc-clear-selection`「清除选择」+ `alloc-export-selected`「导出所选」；空态标题「暂无分配记录」，有筛选时描述「调整筛选条件后再试」+ 动作「清除筛选」；错误态 `StatePanel--error`「加载分配记录失败」/已有数据时 `.list-error.inline-banner--warning[role=alert]`「刷新失败：…」+「重试」；列：序号/PID/DID/MAC/License/批次/分配时间/操作；行按钮 `.row-action` 文案「详情」、`aria-label="查看 <DID> 详情"`、`data-testid=alloc-detail-<id>`；抽屉 `AppDrawer title="分配详情" eyebrow="分配记录"`，desc「PID · DID」，10 字段（PID/产品备注/DID/License/绑定 MAC/来源批次/分配时间/创建时间/更新时间/完整载荷），footer `alloc-copy-payload`「复制载荷」/`alloc-detail-close`「关闭」；License 表格截断 22 字符 + `…` + `title` 全值；PID 列带备注；URL 同步 `page,pageSize,search,pid,sourceBatch,sortBy/sortDir`（默认排序省略）；默认 `assignedAt desc, id desc`、每页 20、共 91；筛选选项：PID `${pid} · ${remark}`（无备注仅 pid），批次 `${sourceBatch}（${count}）`。
- **操作记录 `/logs`**：h1「操作记录」；actions `[data-testid=logs-export]`「导出」、`[data-testid=logs-refresh]`「刷新」；`[data-testid=logs-sort-note]`；`[data-testid=logs-auto-refresh]`（归档时 `aria-checked=false` 且 `disabled`，title「历史归档只读，自动刷新已暂停」）；`[data-testid=logs-archive-banner].inline-banner--info`「历史归档 · 只读」+ 归档摘要「2026-08 归档，共 4309 条 · 起始 至 结束」；归档时导出按钮 `disabled` 且 title「历史归档只读，暂不支持导出」（外层 `.button-guard` 同 title）；列：序号/时间/动作/PID/摘要/MAC/来源 IP/操作；行按钮 batch 文案「明细」（`logs-open-batch`，`aria-label="查看批次 <源批次> 明细"`）/普通「详情」（`logs-open-audit`，`aria-label="查看操作详情"`）；空态「没有符合条件的记录」+ 有筛选「调整筛选条件后再试」+「清除筛选」（无筛选「还没有操作记录」）；错误态同分配页（「加载操作记录失败」/`.list-error`「同步失败：…」）；普通审计详情 `AppDrawer title="操作详情"`，`.audit-detail` + 9 字段（时间/动作/PID/MAC/DID/来源 IP/来源批次/说明/审计快照），`logs-copy-snapshot`（无快照禁用）/`logs-audit-close`；归档导入批次为 `batch.legacy=true`、`sourceBatch=message`（CIOT 源导入授权码 / Excel 导入授权码）、`fileName=audit-2026-08.db`、`runCount=1`、`insertedCount=2000/1`、无合并徽标；动作可筛选 15 项（`AUDIT_ACTIONS.filter(filterable)`，顺序：新分配/重复返回/库存不足/分发已停止/新增/编辑/删除/解除绑定/导入批次/ADB 写入成功/ADB 写入失败/Telnet 写入成功/Telnet 写入失败/启动计数/取消计数；不含 数据迁移/关闭计数/复位计数）；URL 同步 `page,pageSize,search,actions(排序),archive,sortDir=asc,batch`。
- **批次抽屉 `BatchDetailDrawer`**：`AppDrawer` title=`sourceBatch`、eyebrow「导入批次」、desc「最近导入 <时间>」→ 最近导入时间随合并更新；内容 `.batch-drawer[data-testid=batch-drawer]`；顶部 `[data-testid=batch-status]`（已完成/部分完成/失败）、历史归档只读/历史迁移/合并 N 次徽标；`RecordDetail` 13 字段（批次/状态/文件/导入次数/总行数/已导入/已跳过/失败/耗时/操作人/首次导入/最近导入/历史迁移）；快捷 `batch-quick-error`「查看失败项 N」/`batch-quick-skipped`「查看已跳过 N」（仅实时且计数>0）；runs `.batch-runs`（runCount>1 或 runs>1 才显示，`.batch-run` 每条：时间/文件名/新增/跳过/失败/耗时）；明细 `.batch-rows`：`[data-testid=batch-rows-total]`「共 N 条」、分段 `[data-testid=batch-outcome-all|inserted|skipped|error]`（全部/已导入/已跳过/失败 + 计数；归档不显示）、搜索 `input[aria-label="搜索批次明细"]`（实时 placeholder「搜索 PID / DID / 说明」，归档「搜索 PID / DID」，300ms 防抖 + Enter）、`[data-testid=batch-row-refresh]`（归档不显示）；表格无序号列：行号/结果/PID/DID/说明（`rowNumber` 为原始 Excel 行号；归档为连续 1..N）；分页 `[data-testid=batch-rows-pagination]` 默认 20、20/50/100；空态：搜索→「没有符合条件的明细」+「调整搜索关键词后再试」；实时非全部结果→「该结果下暂无明细」；否则「暂无导入明细」；打开才请求（实时：`GET /import-batches/:id` + `GET /import-batches/:id/rows?page=1&pageSize=20&outcome=all`；归档：仅 `GET /records/logs/archive-import-rows?...`）；`/logs?batch=ID` 深链自动打开，关闭清 `batch`。
- **批量导入 `/import`**：h1「批量导入」；actions `[data-testid=import-download-template]`「下载模板」(`auth-codes-template.xlsx`) / `[data-testid=import-export-assigned]`「导出已分配」(`assigned-auth-codes.xlsx`，配置 10 列 91 行)；`.dropzone`（`input[type=file][data-testid=import-file-input]`，sr-only；选择/拖拽/`更换`/`移除`；有文件显示 `.dropzone__file-name`/`.dropzone__file-meta`）；`input[aria-label="默认 PID"]`、`input[aria-label="导入批次"]`（placeholder「留空自动生成，如 20260826_1243」）；环境选择 `[data-testid=import-environment]`（`aria-label="导入环境"`，默认「正式环境」，可选「测试环境」→ PID 追加 `_test`、「开发环境」→ `_dev`；已检查后切换会自动重新检查并刷新预览；配置文件 `importEnvironmentEnabled` 默认 `false`，此时不渲染选择器与环境徽标，只有显式设为 `true` 才显示）；`[data-testid=import-check]`「检查文件」（无文件禁用）；`[data-testid=import-preview]`（h2「检查结果」、批次 `.batch-tag`、环境 badge `[data-testid=import-preview-environment]`、badge「尚未导入」、`.stat-grid` 总行数/可导入/重复；非正式环境显示 `.import-preview__note` 后缀说明；`existingBatch`→`.inline-banner--info`「将追加至已有批次（已导入 X、跳过 Y、导入 Z 次）」；`.duplicate-table tbody tr` 列 Excel 行/PID/DID/类型，PID 为追加后缀后的最终 PID；`import-confirm`「确认导入 N 条」、`import-cancel`「取消」、`import-reselect`「重新选择」）；改动 PID/批次或更换/移除文件即失效旧预览；`[data-testid=import-result]`（h2「导入完成」、`.batch-tag`、环境 badge、`合并 N 次`徽标、`.stat-grid` 总行数/已导入/已跳过/失败/耗时、note「同一批次已累计 N 次导入…只保留一条批次摘要」、`import-view-batch`「查看批次明细」→ `/logs?batch=ID`、`import-continue`「继续导入」）；错误 `.import-error.inline-banner--danger[role=alert]`（`strong` 消息 + `.error-list li` 明细）+ error Toast；最近批次 aside `[data-testid=import-recent-batches]`，`.recent-batch`（`aria-label="查看批次 <名> 的明细"`，展示名/状态/新增/跳过/失败/时间，点击 → `/logs?batch=ID`）。
- **授权码 `/inventory`**：h1「授权码管理」；`[data-testid=inventory-create]`「新增授权码」→ `.app-dialog` title「新增授权码」（编辑「编辑授权码」）；行操作 详情/编辑/解除绑定；选择栏（删除所选/清除选择）。仅用于 A11Y 对话框焦点/Esc 与视觉几何。
- **主题/动效**：`html.dark` 由 `prefers-color-scheme` 在 `main.ts` 同步；tokens 深色 `--canvas #101613`；`prefers-reduced-motion` 将 `--duration* = 0ms` 且全局 animation/transition ≈0.01ms；`color-scheme: light dark`。
- **自动刷新**：分配/日志默认 5s（首次 tick 可能因 `lastRun` 节流在约 10s 触发）；关闭即 `stop`；重新开启 `tick(true)` 立即刷新；日志后台刷新用 `mergeOperationRecordPage`（同 `key` 批次就地更新；page1 新行/新时间入顶；slice pageSize）。
- **服务端注意**：`AuthService.secret=randomBytes(32)` **进程级** → 真实重启后旧 Cookie 立即失效（ERR-04 因此走「重试 → 401 → 登录已失效 Toast → 重登恢复」；网络级失败的直接重试成功由 ERR-02/03 覆盖）。`GET /api/admin/records/logs` 归档聚合 `total=2310`；`GET /api/admin/import-batches/:id/rows` 默认 pageSize 50（前端固定请求 20）；`fileName` 合并后为两次文件名拼接；归档导入行 `outcome='inserted'`、`reason='历史归档导入记录'`、`rowNumber` 连续。

---

## 6. 测试用例矩阵（与 `suites/full/*.mjs` 一一对应）

> 每条用例在报告中以 `id` / `planIds` 对应；全部经真实浏览器操作。`ENV/CLEANUP` 为前置与收尾；`--only` 调试时未选域不执行。

### 6.1 ENV / CLEANUP
| ID | 级别 | 断言 |
|---|---|---|
| ENV-01 | critical | dist 新于 web/server/shared 源文件；`/login` 为新版表单（`login-form`、autocomplete、无「欢迎回来」、无 skip-link、`main.login-page`、title 正确） |
| ENV-02 | critical | 仅 127.0.0.1 QA 端口；数据目录在 `.qa/tmp`（非基线源）；DB/归档副本/夹具存在；旧基线 206/91、31 审计、22 imported；记录基线源（`QA_LEGACY_DATA_DIR` 或默认 `data/`）sha256 基线；报告 `legacyDataSource`/`legacyDataSourceIsOverride` |
| DATA-01 | critical | 基线数据源（`QA_LEGACY_DATA_DIR` 或默认 `data/`）全部文件 sha256 前后一致；端口释放；非 `--keep` 时临时目录与 run 根已清理；无残留 QA 进程 |

### 6.2 AUTH（Profile A）
| ID | 级别 | 断言 |
|---|---|---|
| AUTH-01 | critical | 未登录访问 `/logs?search=QA`、`/allocations`、`/` → `/login` 且 `redirect` 保留 deep link（`/` 无 redirect）；登录页极简表单/autocomplete/无 skip-link/无数据表；观察到 session probe 401；无 pageerror |
| AUTH-02 | critical | 加载聚焦用户名；空提交 → 两条 `.field-error`（请输入管理员账号/请输入密码）并聚焦首个错误；仅填账号 → 只提示密码并聚焦密码；不发登录请求、无 Toast；无服务端错误条 |
| AUTH-03 | critical | 错误密码 → POST login 401；`.login-form [role=alert]` 含「用户名或密码错误」；停留 `/login`；按钮复位可用；焦点回密码框；无 Toast（非 ElMessage） |
| AUTH-04 | critical | 未登录访问 `/allocations?pid=U7H9Vi6d` → 登录后回 `/allocations?pid=U7H9Vi6d`（保留查询）；`/login?redirect=//evil.example/steal` 登录后回 `/` 且 host 不变（防开放重定向） |
| AUTH-05 | major | 登录后刷新保持会话/数据；已登录访问 `/login` 自动进 `/` 运行总览 |
| AUTH-06 | critical | 退出登录 → `/login`；随后 `/api/admin/overview` 401；直接访问 `/allocations` 回 `/login?redirect=/allocations`；后退不展示受保护数据；重登回原页有数据；无 pageerror |
| AUTH-07 | critical | 清 Cookie 后点「刷新」→ 401 → Toast「登录已失效，请重新登录」+ `/login?redirect=/allocations?pid=U7H9Vi6d`；重登回带 pid 的原页并恢复数据 |
| AUTH-08 | critical | 当前 18 个管理 GET（overview/session/codes/records*/record-schema/import-batches*/imports/template/exports/allocations|logs|assigned|pid-remarks/pids*）未登录全部 401 + JSON `success:false` + 不泄露 `"items"`/DID；**POST `/api/admin/imports/preview`、`/api/admin/imports` 未登录同样 401**；`/healthz` 200；设备接口仍公开（非法 MAC → 400 而非 401）。已删除旧兼容端点不在 E2E 中调用（认证后 404 由后端/契约测试覆盖） |
| AUTH-09 | major | 首次进入复选框未勾选且无凭据存储；勾选后错误密码登录失败不写入；正确登录后 `localStorage` 保存账号与密码；退出后登录页自动填入且勾选、密码隐藏；带 `localStorage` 的新浏览器上下文同样填入；取消勾选立即清除存储，重新登录并退出后复选框不勾选且两输入框为空；无页面异常 |

### 6.3 LAYOUT（Profile A）
| ID | 级别 | 断言 |
|---|---|---|
| LAYOUT-01 | critical | 1440×1000：`#app-sidebar` fixed/贴左/宽 244px/非 inert；main.x≥243 且占满余宽；顶栏与菜单按钮隐藏；9 项导航顺序与 3 组；`.nav-link.active[aria-current=page]`=分配记录；`.skip-link` 存在且未聚焦时离屏（文案/`#main-content`）；无水平溢出；无 pageerror |
| LAYOUT-02 | critical | 9 个路由逐页：h1 唯一且为约定文案、document.title=`<h1> · 授权码平台`、侧栏高亮对应项、1440×1000 无页面级水平溢出；**分配/日志/库存/PID 四表 `.table-scroll` 与内部 `.el-scrollbar__wrap` 均 `scrollWidth <= clientWidth+1`（无内部横滚）**；无 pageerror/5xx；关键页面截图 |
| LAYOUT-03 | critical | 390×844：`.mobile-topbar` 高≈54×贴顶；`button[aria-label=打开导航]` 可见、aria-controls=app-sidebar、aria-expanded=false；侧栏 inert/aria-hidden/离屏、无 nav-open；20 张 `.record-card`（primary/grid/footer.row-action），无 `.el-table`；卡片主值/分配时间 UTC+8；body 未锁滚动；`/`、`/logs`、`/import` 无水平溢出；无 pageerror |
| LAYOUT-04 | critical | 打开抽屉：`.app-shell.nav-open`；侧栏入视口（x≥0、不出 390 右界）、非 inert/非 aria-hidden；aria-expanded=true；`.sidebar-scrim` 覆盖视口；body overflow=hidden；焦点进入侧栏（可交互元素）；9 项导航完整；仍无水平溢出 |
| LAYOUT-05 | critical | Esc / `[aria-label=关闭导航]` / 点遮罩(x=350,500) 三种方式均关闭：nav-open 移除、侧栏 inert+离屏、aria-expanded=false、body overflow 空、遮罩不可见、焦点回「打开导航」 |
| LAYOUT-06 | major | 移动抽屉点「操作记录」→ `/logs`、抽屉自动关闭、滚动锁释放、菜单按钮仍在、高亮更新、h1 操作记录、无溢出/异常 |
| LAYOUT-07 | major | 1440→390：自动切 20 卡片/顶栏、无表格、侧栏 inert、不自动开抽屉、总数 91 保持；→1440：恢复 20 行表格/244px 侧栏、无卡片、菜单隐藏、无 nav-open、排序提示保持、无溢出/异常 |
| LAYOUT-08 | major | **卡片统一断点 ≤768**：1025×900 侧栏+表格；1024×768 顶栏+侧栏收起+表格；769×1024 顶栏+表格；**768×1024 起卡片**（20 张、无表格）+顶栏；760、390 仍卡片；各档均无页面级水平溢出/无异常 |

### 6.4 ALLOC（Profile A；数据 oracle = `/api/admin/records/allocations`）
| ID | 级别 | 断言 |
|---|---|---|
| ALLOC-01 | critical | 首屏 20 行/共 91/序号 1–20；行序、DID、分配时间与 oracle 一致；首行 123456/sng6JbbPxR2k/AA:BB:CC:DD:EE:FF/20261015_1225/2026-10-16 15:14:45；License 截断 22+…且 title 全值；第二行 PID 带备注「咖啡机EH2 测试环境」、时间 09:26:05；排序提示「分配时间 · 降序」；`已同步` 提示；无 pageerror |
| ALLOC-02 | critical | 搜索 DID `sng6JbbPxR2k`=1、MAC `AA:BB:CC:DD:EE:FF`=1、批次 `Z20_Max_20260805`=41（首屏 20）；每步行序/总数与 oracle 一致；URL `search=` 同步；输入值保留 |
| ALLOC-03 | major | 不存在关键字 → 空态「暂无分配记录」+「调整筛选条件后再试」+「清除筛选」；无数据行/分页；URL 保留 search；点清除筛选 → 20 行/91 条、搜索框清空、URL 无 search；截图 |
| ALLOC-04 | major | PID 筛选 `U7H9Vi6d` → 8 行全该 PID、与 oracle 一致、总数 8、URL pid、page=1；清除图标清空（失败则 reset + warning）→ 20 行/91/URL 无 pid |
| ALLOC-05 | major | 批次 `Z20_Max_20260805（41）` → 总数 41、20 行全该批次、URL sourceBatch；再 PID `7JfPlujp` → 交集与 oracle 一致、URL 两条件；重置 → 20 行/91、首行 sng6JbbPxR2k、URL 仅 page/pageSize |
| ALLOC-06 | critical | 先到第 2 页；点分配时间→升序（提示、URL sortBy=assignedAt&sortDir=asc、回到第 1 页、行序=oracle 升序、首行早于末行）；再点→降序且省略 URL 排序参数、默认 oracle；PID 升序/降序与 oracle 一致；第三次点 PID→回默认分配时间降序 |
| ALLOC-07 | critical | 下一页=第 2 页 20 行序号 21–40、行序 oracle；页码 5=11 行序号 81–91、nextDisabled、prev 可用；上一页=第 4 页 61–80；每页 50=50 行 1–50、URL pageSize=50&page=1；下一页 41 行 51–91；回每页 20 回第 1 页；搜索批次 41→第 1 页、下一页 20 行全匹配、URL 保留 search&page=2；重置 91 |
| ALLOC-08 | critical | 初始无 selection-bar/导出所选；勾 2 行 → 「已选 2 条」+ 清除/导出按钮；导出所选 → `allocations-yyyyMMdd_HHmm.xlsx`，10 列、2 行，DID/License 全值/绑定 MAC/来源批次/分配时间 UTC+8/产品备注/完整载荷 JSON 与 oracle 一致；Toast「已导出 2 条所选记录」；表头全选→已选 20；清除→bar 消失；重选 2 行后翻页→选择清空（不携带旧选择）；无 pageerror；xlsx 留存 `.qa/tmp/<runId>/downloads/alloc-selected.xlsx` |
| ALLOC-09 | critical | 点「查看 snyHPH3Vc2V1 详情」→ 抽屉 title 分配详情、desc `KObDa6GJ_test · snyHPH3Vc2V1`、焦点在抽屉；10 字段顺序/值对比 oracle（PID+备注、产品备注、DID、完整 License、绑定 MAC、来源批次、分配/创建/更新时间 UTC+8、多行格式化完整载荷 JSON 解析后相等）；Esc 关闭→焦点回触发按钮、列表 20 行、URL 查询不变；重开→footer「关闭」→关；再开→关闭图标→关；无异常；截图 |
| ALLOC-10 | major | 搜索 MAC → 1 行；点「导出当前」→ xlsx 1 行 10 列，DID/绑定 MAC/分配时间/载荷与 oracle 一致、文件名/Toast「已导出 allocations-…」正确；搜索框/URL/页面仍保留筛选结果 |
| ALLOC-11 | major | 开关 role=switch、aria-checked=true、文案自动刷新；等待约 5–14s 内出现后台列表请求（不闪 skeleton、仍 20 行）；关闭后 6.5s 无新列表请求；重开立即（4s 内）+1 请求；无错误态 |
| ALLOC-12 | critical | 390×844：20 卡片、无表格、首卡 PID 123456/DID/时间 15:14:45、隐藏 MAC/License/批次、footer 详情；第二卡带备注；无水平溢出；点卡片详情 → 抽屉 10 字段（含绑定 MAC 完整、UTC+8 时间）；Esc 关；勾 2 张 → selection-bar「已选 2 条」+ `.mobile-select-bar`「已选 2 项」；清除 → bar 消失；无水平溢出/异常；移动截图 |

### 6.5 LOG-01..08（Profile A，旧库 + 归档）
| ID | 级别 | 断言 |
|---|---|---|
| LOG-01 | critical | 默认 11 行（9 审计 + 2 历史批次）、序号 1–11、共 11；逐行时间/动作中文/PID 备注/MAC/IP/摘要/操作（批次「明细」、审计「详情」）与 oracle 一致；22 条旧 imported 聚合为 2 行（`20261015_1225` 新增 20、`20261009_0948` 新增 2），均带「历史」、无「合并」、操作明细；首行 重复返回 15:19:15 MAC AA:BB… IP 10.0.0.10；批次时间 2026-10-15 12:25:55 / 2026-10-09 09:49:34；无异常；截图 |
| LOG-02 | critical | 动作下拉恰 15 项且顺序=配置（排除 数据迁移/关闭计数/复位计数）；选 新分配+重复返回 → oracle 3 行；追加 导入批次 → 5 行（2 批次行）；URL actions 字典序；标签显示；取消 重复返回 → 3 行（assigned,imported）；重置 → 11 行、无标签/URL actions；截图 |
| LOG-03 | critical | 搜索 MAC → 3 行（oracle）、全 MAC 匹配、URL search、输入保留；+ 动作「新分配」→ 1 行、URL search+actions；不存在关键字 → 空态「没有符合条件的记录」+「调整筛选条件后再试」+「清除筛选」、无分页；点清除筛选 → 11 行、输入/标签/URL 清理；截图 |
| LOG-04 | critical | 范围选 `2026-08 归档（4309 条）` → oracle total=2310、UI 20 行/总数 2310、逐行与归档 oracle 一致；首行 2026-08-31 15:38:15 取消计数；banner `.inline-banner--info`「历史归档 · 只读」+「2026-08 归档，共 4309 条」+ 2026-08-26 11:19:22 至 2026-08-31 15:38:15；自动刷新 disabled/aria-checked=false + title 暂停；导出 disabled + title 只读（外层 title 同）；URL archive；截图 |
| LOG-05 | critical | 归档 + 动作 导入批次 → 2 行（CIOT 源导入授权码 新增 2000、Excel 导入授权码 新增 1），均历史、无合并、操作明细、动作导入批次；重置→当前 11 行；再入归档+删除 → 2002 行（首屏 20/all 删除/oracle）；再重置→入归档+搜索 CIOT → 1 行聚合摘要（oracle）；行/次数与 oracle 一致；截图 |
| LOG-06 | critical | 归档+导入批次（2 行）；打开 CIOT 前 0 次 archive-import-rows 请求；打开后恰 1 次（archive=audit-2026-08.db&date=2026-08-26&page=1&pageSize=20），无实时 import-batches 请求；摘要 13 字段：批次 CIOT/状态已完成/文件 audit-2026-08.db/导入次数 1/总行数 2000/已导入 2000/已跳过 0/失败 0/操作人 —/首次=最近 2026-08-26 16:05:46/历史迁移 是/耗时 ms；只读标识、历史迁移徽标、无合并徽标、无结果筛选/刷新/失败快捷入口；明细列 行号/结果/PID/DID/说明，首页 20 行行号 1–20 与 oracle 一致、全 已导入/历史归档导入记录/PID 1234、首行 DID snpLFfwfjY6w、共 2000 条；下一页 20 行行号 21–40（oracle）；搜索 snXBJb3Dicu9 → 行号 2000 唯一、共 1 条、回第 1 页；清空 → 20 行；Esc 关闭、主列表仍 2 行；Excel 批次 → 总行数/已导入 1、历史迁移是、1 行（行号 1、CBRDzwcm、sn0gUEoBzwJg）；footer 关闭；截图 |
| LOG-07 | major | 归档分页：第 2 页 20 行序号 21–40（oracle）；每页 50 → 第 1 页 50 行 1–50（oracle）、URL pageSize=50&archive、下一页 50 行首序号 51；恢复每页 20 → 第 1 页 20 行；范围「当前日志」→ 11 行/总数 11、URL 无 archive、自动刷新恢复 true 可用、导出可用、banner 消失 |
| LOG-08 | major | 普通审计详情：首行（重复返回）→ 抽屉「操作详情」、9 字段顺序/时间/动作/PID/MAC/DID/IP/说明与 oracle 一致、来源批次 —、快照 —、复制快照禁用、焦点入抽屉；Esc 关闭、焦点回触发；打开「启动 PID 授权码分发」（有快照）→ 动作 编辑、快照格式化 JSON 解析=`{"distributionActive":true}`、复制按钮可用；footer 关闭；截图 |

### 6.6 LOG-09..16（Profile B，导入写入后）
| ID | 级别 | 断言 |
|---|---|---|
| LOG-09 | critical | 默认 15 行（9 审计 + 6 批次）、序号 1–15、共 15、逐行 oracle 一致；6 个「导入批次」均操作明细；`QA-E2E-合并批次` 仅 1 行，含 合并 2 次/新增 3/跳过 4、无失败、时间为最近导入 UTC+8；分页批次仅 1 行；明细 DID 不出现在审计行；oracle 合并批次 2/7/3/4/0；搜索批次 → 唯一 1 行同统计；重置 15；截图 |
| LOG-10 | critical | 打开合并批次前 0 次 rows/详情请求；打开后恰 1 次 rows（page=1&pageSize=20&outcome=all、无 search）；抽屉 title=批次名、已完成+合并 2 次、非历史迁移；13 摘要字段顺序/值与 oracle 一致（文件含两次文件名、2/7/3/4/0、耗时格式、admin、首次/最近 UTC+8、历史迁移否）；2 条 `.batch-run` 文件名/新增/跳过/时间与 oracle 一致；明细 7 行：行号 2,3,4,5,6,2,3、结果 导入×2/跳过×3/导入/跳过、DID、说明 `导入成功,导入成功,导入文件内,未分配,已分配,导入成功,未分配` 与 oracle 一致；共 7 条、下一页禁用；URL 带 batch=ID；Esc 关闭、URL 移除 batch、主列表 15 行、rows 只请求 1 次；截图 |
| LOG-11 | critical | 分页批次：摘要 32/30/2/0、单次不显示 runs、有「查看已跳过 2」无失败快捷；首页 20 行行号 2–21、全已导入、DID/oracle 一致、共 32 条、分页 32 页1；下一页 12 行行号 22–33、前 10 已导入 + 后 2 已跳过（说明 导入文件内/已分配）、DID/oracle；末页 next 禁用；每页 50 → 32 行 2–33、total 32 页1；回 20 → 20 行；搜索 `QA-PAGE-DID-001` → 2 行（行 2 已导入、行 32 已跳过）、共 2 条、回第 1 页；无结果 → 空态「没有符合条件的明细」+「调整搜索关键词后再试」、无表行/无分页；清空 → 20 行行 2；Esc；截图 |
| LOG-12 | critical | 分段 全部/已导入/已跳过/失败 计数 32/30/2/0、默认全部；已导入 → 首屏 20 行全已导入（oracle）、共 30、total 30、第 2 页 10 行行 22–31；已跳过 → 2 行行 32/33、说明 导入文件内/已分配、回第 1 页；跳过期搜索「已分配」→ 1 行（行 33）、清空回 2；失败 → 空态「该结果下暂无明细」、无行/无分页、共 0 条、激活失败；全部 → 20 行/total 32；快捷「查看已跳过」→ 已跳过 2 行；Esc；截图 |
| LOG-13 | critical | 向临时 DB 注入 1 条 error 行（行 34，QA-ERROR-ROW-001，模拟写入失败：服务端校验失败；批次/运行 error_count+1、total_rows+1、status=partial）；刷新后主列表仍 15 行；重开抽屉：部分完成、33/30/2/1、有「查看失败项 1」、分段 33/30/2/1；快捷失败 → 仅 1 行（行 34、失败、PID、DID、说明与 oracle 一致）、共 1 条、激活失败；失败内搜索错误 DID → 1；搜索不存在 → 「没有符合条件的明细」+ 描述；清空回 1；全部 → total 33、首页 20、第 2 页 13 行末行行 34 失败；Esc；主列表刷新 → 分页批次摘要 新增 30/跳过 2/失败 1、总数仍 15；截图 |
| LOG-14 | critical | 导出全部：`logs-yyyyMMdd_HHmm.xlsx`、13 列（时间/动作/PID/产品备注/MAC/DID/来源 IP/批次/摘要/批次状态/导入成功数/跳过数/失败数）、15 行；时间序列/动作中文与 oracle 一致；6 个批次行各 1 行：合并 已完成 3/4/0、分页 部分完成 30/2/1、历史 20261015_1225 20、20261009_0948 2、默认PID 2、自动批次 2；无明细行误导出；成功 Toast；搜索合并批次后导出 → 1 行 3/4/0 已完成、13 列、文件名/Toast 正确 |
| LOG-15 | major | 调用设备接口 12 次（PID 123456）→ 日志 27 行；首屏 20 行/共 27/序号 1–20、oracle 一致；第 2 页 7 行序号 21–27/oracle、next 禁用；每页 50 → 27 行序号 1–27/oracle、URL pageSize=50；回 20；动作「新分配」→ 13 行（oracle）、全部新分配、total 13、URL actions=assigned；重置 20 行；时间升序（提示升序/URL sortDir=asc/oracle 行序/时间不递减）；再点回降序=oracle；截图 |
| LOG-16 | critical | 页面停留时经管理导入 API 向合并批次再导入 1 行（runCount 3/新增 1）；等待自动后台刷新（≤16s，无手动刷新/导航）→ 总数仍 27、首页 20 行、合并批次仅 1 行且置顶、摘要 合并 3 次/新增 4/跳过 4、整页与 oracle 一致；**首页导入批次应为 4 行（合并/自动/分页/默认PID），2 个历史批次因 12 条新分配占首页而落到第 2 页（oracle 第 2 页 2 个批次，合计 6）**；关闭自动刷新 → 6.5s 无列表请求且数据不变；重开 → 4s 内立即请求、仍仅 1 行；截图。注：抽屉打开时的刷新暂停由实现 `pause:()=>detailOpen` 提供，本用例不单独以 10s 级等待断言（避免拖长总时长），列为观察项 |

### 6.7 IMP（Profile B）
| ID | 级别 | 断言 |
|---|---|---|
| IMP-01 | major | 下载模板 → `auth-codes-template.xlsx`；表头恰 `pid,did,license`；示例 P1001/DID-DEMO-001/LICENSE-DEMO-001；Toast |
| IMP-02 | major | 「导出已分配」→ `assigned-auth-codes.xlsx`；10 列；91 行；首行 sng6JbbPxR2k/123456/MAC/2026-10-16 15:14:45/完整载荷；第二行备注；Toast |
| IMP-03 | critical | 未选文件检查禁用；填默认 PID+批次 `QA-E2E-默认PID`，上传 noPid → 检查 → 预览 2/2/0、批次、无重复提示、确认导入 2 条、尚未导入；预览后 codes 总数不变、批次不存在；确认 → 结果 2/2/0/0/耗时格式、无合并、查看批次明细+继续导入、Toast「已导入 2 条授权码」；codes 2 条 PID=默认 PID、payload.model=QA-NOPID、批次/文件名/操作人正确；继续导入 → 结果与文件清空、检查禁用；截图 2 张 |
| IMP-04 | critical | 5 类坏文件：缺 license、空表、行级校验（导入校验失败+error list 2 条：第 2 行 license 不能为空 / 第 3 行 PID 不能为空）、损坏 xlsx（以上服务端 4xx + 实发 1 次 preview）、非表格 txt（**客户端预检拒绝：`.import-error`「仅支持 .xlsx 文件，请重新选择」+ error Toast，不调用 preview API**）；均 role=alert、无预览/结果、不写 codes、不建 `QA-E2E-坏文件批次`；之后改有效文件可正常预览 → 取消 → 无写入/无批次；截图 error list |
| IMP-05 | critical | mergeA 预览：5/2/3、确认导入 2 条、无 existing 提示、重复 3 行精确匹配（Excel 行 4 QA_E2E_PID QA-DID-001 导入文件内；行 5 旧 available 未分配；行 6 旧 assigned 已分配）、重复项不覆盖提示；确认前 codes 不变/无批次；取消 → 预览消失、文件保留、可重检、无写入/无批次；截图 |
| IMP-06 | critical | mergeA 检查→确认（快速双击验证防重复）→ 结果 5/2/3/0、无合并、Toast；oracle：唯一批次 runCount=1/5/2/3/0/completed/fileName import-merge-a.xlsx、1 条 run；codes+2、QA-DID-001/002 license+model 正确、仅 2 条、旧 available/assigned 记录 license/状态不变；点「查看批次明细」→ `/logs?batch=ID` 抽屉：摘要 1 次/5/2/3/0/历史迁移否、明细 5 行行号 2–6、结果 已导入×2+已跳过×3、说明 导入文件内/未分配/已分配；截图；Esc → batch 参数移除、已在操作记录页 |
| IMP-07 | critical | mergeB 预览：2/1/1、existing 提示精确为「将追加至已有批次（已导入 2、跳过 3、导入 1 次）」、重复行 [3, QA_E2E_PID, QA-DID-002, 未分配]、确认导入 1 条；确认 → 结果 2/1/1/0、徽标「合并 2 次」、note 累计 2 次/只保留一条摘要、Toast；oracle 批次 1 个 runCount=2/7/3/4/0/completed/文件名含两次、2 条 run、明细 7 行；QA-DID-003 license/model 正确、旧 QA-DID-002 license 仍 QA-LIC-002、QA 3 条；继续导入清空；截图 2 张 |
| IMP-08 | critical | 分页批次预览 32/30/2、重复 2 行（行 32 文件内；行 33 旧 assigned 已分配）、确认 30 条；结果 32/30/2/0、Toast、codes+30、批次 1 次/32/30/2/0；查看批次明细 → 抽屉摘要 32/30/2/0、共 32 条、首屏 20 行行号 2–21、有查看已跳过 2、无失败快捷；Esc；截图 2 张 |
| IMP-09 | major | 留空批次 + 独立默认 PID `QA_E2E_AUTO_PID` + noPid → 自动批次匹配 `^\d{8}_\d{4}$` 且为当前 Asia/Shanghai 分钟（容差前后分钟）；回填输入框；确认 → 结果同批次、Toast、批次 2 条/fileName、`/api/admin/codes?pid=QA_E2E_AUTO_PID` 写入 2 条且 sourceBatch=自动批次；最近批次卡显示新增 2/跳过 0，点击 → `/logs?batch=ID` 对应抽屉；Esc 移除 batch；截图 |
| IMP-10 | minor | 拖拽真实 xlsx（DataTransfer）→ 显示文件名/大小、has-file、检查可用；移除 → 清空、检查禁用；选择 mergeA→预览→替换为专用新文件 `import-replace.xlsx` → 文件名更新、旧预览清空（防旧预览确认新文件）→ 重新检查：总 2/可导入 1/重复 1（行 3 QA-REPLACE-DID-001 文件内）、可确认、同批次提示已导入 2 次 → 取消；全程 0 写入 |

### 6.8 ERR（Profile C；真实停启服务）
| ID | 级别 | 断言 |
|---|---|---|
| ERR-01 | critical | `/this-page-does-not-exist`：保持 URL；AppShell 内 `.not-found-card` 含「页面不存在」/说明/「返回总览」；侧栏可见；title 页面不存在 · 授权码平台；StatePanel 存在；无表格；无 pageerror；点返回总览 → `/` 运行总览；截图 |
| ERR-02 | critical | 已有 20 行时 route abort 列表请求 → 点刷新 → `.list-error[role=alert]`「刷新失败」+「无法连接服务，请检查网络或服务状态」+「重试」；旧 20 行/总数 91 保留、无整页错误态；观察到 requestfailed；截图；unroute → 点重试 → 横幅消失、20 行/91；无 pageerror |
| ERR-03 | critical | 初始加载 abort → StatePanel error（role=alert）「加载分配记录失败」+ 网络原因 + 重试；无行/无分页；截图；unroute → 重试 → 20 行/91、错误态消失；无 pageerror |
| ERR-04 | critical | 加载后**真实停服** → 点刷新 → `.list-error`「刷新失败/无法连接服务」，旧 20 行保留；截图；同端口/同临时库重启 → /healthz 200；旧进程 Cookie 失效 → 点重试 → 401 → Toast「登录已失效，请重新登录」+ `/login?redirect=/allocations`；截图；重登 → 回 `/allocations`、20 行/91、错误横幅消失；无未捕获异常。**已知设计（Lead 23:56 确认，非缺陷，写入报告 `environment.knownDesignDecisions` 与用例 evidence）**：AuthService.secret 为进程级随机 → 重启后旧 Cookie 失效；网络级直接重试成功由 ERR-02/03 覆盖 |
| ERR-05 | major | JSON 500（`模拟服务异常`）→ 横幅显示 message、保留 20 行、截图、unroute 重试恢复；非 JSON 500 → 「请求失败（HTTP 500）」、保留旧数据、无 pageerror、unroute 重试恢复；两次重试后横幅均消失 |
| ERR-06 | major | 登录 POST 网络中断 → inline role=alert「无法连接服务…」、停留 `/login`、无 Toast、按钮复位；500 JSON `服务暂时不可用` → inline 显示该 message、停留、按钮可用；unroute → 再点登录 → 成功进总览；截图 |
| ERR-07 | major | 中断导出接口 → 点导出当前 → error Toast「无法连接服务，请检查网络或服务状态」（Lead 00:10 统一 downloadFile 与 api 文案）、0 下载、列表 20 行/分页不变、确有导出请求；截图；unroute → 再点导出 → `allocations-*.xlsx` 下载 + 成功 Toast；无 pageerror |

### 6.9 A11Y（Profile A）
| ID | 级别 | 断言 |
|---|---|---|
| A11Y-01 | critical | `/allocations` 加载后焦点在 body；首 Tab → skip-link（文案「跳到主要内容」、`:focus-visible`、可见焦点环、进入视口）；截图；Enter → 焦点 `#main-content`（`<main>`，路由不变）；再 Tab → 主内容内控件、不停留 skip-link |
| A11Y-02 | critical | 登录页：初始聚焦账号（label 关联、焦点指示可见）；输入 admin；Tab → 密码（label、焦点可见）；输入密码；Tab → 「显示密码」按钮（焦点环）；Space → type=text、aria-label 变「隐藏密码」；Tab → 「记住账号和密码」复选框（可访问名称、焦点环）；Tab → 登录按钮（焦点环）；Shift+Tab×3 → 密码框；Enter → 登录成功进入总览；记录每步焦点/指示方式 |
| A11Y-03 | major | 分配页可聚焦顺序：skip → 品牌首页 → 9 导航 → 退出登录 → …；搜索/PID/批次/导出当前/刷新/行「查看…详情」/分页均有可访问名称；无正 tabindex；lang=zh-CN、唯一 h1「分配记录」、无无名称按钮/无 alt 图片、无无名称文本输入；表格选择复选框若无可访问名称 → warning + `DEF-A11Y-CHECKBOX-NAME`（minor，不阻断） |
| A11Y-04 | major | `/` 于分配页（点标题后）→ 焦点=搜索框、未输入 `/`；搜索框内输入 `/` 正常写入；键盘输入 DID+Enter → 1 行；清理后开分配详情抽屉 → 按 `/` 不聚焦背景搜索、焦点仍在抽屉；Esc 后 `/` 恢复聚焦；操作记录页 `/` → 搜索框，键盘输入 MAC+Enter → 3 行；移动端抽屉打开时 `/` 不劫持（焦点在侧栏），关闭后 `/` 聚焦搜索 |
| A11Y-05 | critical | 分配详情抽屉 Esc → 焦点回「查看…详情」触发；操作详情抽屉 Esc → 焦点回触发；授权码页「新增授权码」→ 对话框 title 正确、焦点在内、Esc 关闭、焦点回「新增授权码」按钮 |
| A11Y-06 | major | 分配详情抽屉：Tab×14 + Shift+Tab×4 全程焦点不逃逸 `.el-drawer`；Esc 后 Tab 回页面；新增授权码对话框：Tab×14 不逃逸 `.el-dialog`；Esc 关闭 |
| A11Y-07 | major | axe-core 扫描 login/overview/allocations/logs/import：无 critical/serious；moderate/minor 记 warning；完整结果 `artifacts/a11y/<page>.json`；axe 运行无错。**第二轮后仅剩 import 页 `label-content-name-mismatch`(serious)：`.recent-batch` 的 `aria-label="查看批次 X 的明细"` 未包含按钮内可见文字（状态/新增/跳过/失败/时间）；这是真实缺陷（DEF-A11Y-07），待 Lead 修复重建后回归** |
| A11Y-08 | major | 7 页（login/overview/allocations/logs/import/inventory/pids）名称与语义审计：lang=zh-CN、唯一 h1、无无名称按钮/链接、无无名称非复选输入、无缺 alt 图片；选择复选框无名称则汇总为 `DEF-A11Y-CHECKBOX-NAME`（minor） |
| A11Y-09 | major | 移动：首 Tab skip-link（框在 390 视口内）→ Enter 聚焦 main；聚焦菜单按钮 Enter 打开抽屉（非 inert、焦点入内）→ Esc 关闭焦点回菜单；聚焦首卡「详情」Enter 打开抽屉（焦点在内）→ Esc 回卡片按钮；触控高度：菜单/主操作/卡片详情/搜索框均 ≥40px（分页/复选记录 evidence，小目标 warning）；无水平溢出 |
| A11Y-10 | major | 登录空提交：两个输入 aria-invalid=true、aria-describedby 指向 `.field-error[role=alert]`；错误密码：inline `[data-testid=login-error][role=alert][aria-live=assertive]`、无 Toast；日志动作/批次徽标均含文字（导入批次/重复返回等），非仅颜色 |

### 6.10 VIS（Profile A）
| ID | 级别 | 断言 |
|---|---|---|
| VIS-01 | major | 浅色（colorScheme=light）：html 无 dark、prefersDark=false、canvas 亮度>0.7、ink 亮度<0.25、对比度≥7；overview/allocations/logs/import/login 截图基线；无水平溢出；表格表面亮度（非透明时）>0.6 |
| VIS-02 | major | 深色（colorScheme=dark）：html.dark、prefersDark=true、canvas 亮度<0.12（--canvas #101613）、ink 亮度>0.5、对比度≥7；不透明表面（卡片/表格/行/侧栏等）均应暗（<0.35，无亮色块）；overview/allocations/logs/import/login/抽屉/移动卡片截图；无溢出/异常 |
| VIS-03 | major | reduced-motion：媒体命中、`--duration=0ms`、关键元素（按钮/导航/表头/表格/筛选/html/body）transition+animation 最大 ≤0.02s、html scroll-behavior=auto；抽屉 10 字段仍完整（截图）；翻页仍更新数据；无异常 |
| VIS-04 | minor | 运行时 `emulateMedia` light→dark→light：html.dark 自动增/删（无需刷新）、canvas 亮度随之切换、对比度达标、声明 color-scheme 含 light/light dark、列表 20 行保持；截图 dark |
| VIS-05 | major | 浮层几何：桌面详情抽屉≤680 宽且在 1440×1000 内、关闭按钮可见；新增授权码对话框在视口内、关闭按钮可见、Esc 关闭；移动详情抽屉在 390×844 内且宽≤390；截图 3 张（detail light/dialog light/mobile detail） |

---

## 7. 需求 ↔ 用例对照

| 需求（Lead 任务 / 新 AGENTS.md） | 用例 |
|---|---|
| 未登录重定向/401、会话失效、错误密码、已登录回跳、记住账号和密码 | AUTH-01..09 |
| 1440×1000 / 390×844 无水平溢出；244 侧栏；移动 54px 顶栏/抽屉/卡片 | LAYOUT-01..08 |
| 分配记录筛选/搜索/排序/分页/选择与导出/详情/自动刷新/移动 | ALLOC-01..12 |
| 操作记录动作多选/搜索/分页；同批次合并不刷屏；错误明细懒加载（行分页/结果筛选） | LOG-01..13、LOG-16 |
| 归档只读、历史聚合（2001→2，2310）、导出禁用、归档明细懒加载 | LOG-04..07、LOG-14 |
| 日志导出（聚合一行、字段、筛选导出） | LOG-14 |
| 批量导入模板/导出已分配/上传/预览重复/确认/结果/进入批次明细/默认 PID/空批次 | IMP-01..09 |
| 坏文件、空表、行校验 error list、拖拽替换取消 | IMP-04、IMP-10 |
| 404、网络失败、初始失败、真实后端停机/恢复、500/非 JSON、登录失败、导出失败重试 | ERR-01..07 |
| Tab 顺序、skip-link、Enter、Esc、焦点可见/陷阱、`/` 聚焦搜索 | A11Y-01..09 |
| 浅/深色、运行时切换、reduced-motion、浮层几何 | VIS-01..05 |
| 数据隔离、基线数据源未改、端口/临时清理 | ENV-01/02、DATA-01 |

---

## 8. 执行记录

### 2026-12-23 23:31 · 环境基线（`--suite=baseline`，旧 dist）— 已退役
- **12/12 PASS**，0 defect，2 条预期 warning（旧构建过期、旧界面无移动抽屉）。证据：`artifacts/e2e-baseline-report.json`、`artifacts/screenshots/{desktop,mobile,states}/baseline-*.png`、`.qa/README.md`。仅证明环境（Chrome 159 + playwright-core 1.66.1、中文/输入/截图、旧 dist + 隔离副本、旧登录/页面无溢出、原始 data 未改）；**不作为新页面验收**。
- **2026-12-24 退役**：`baseline` 套件（旧 dist + 旧管理接口 12 例）与 `tests/e2e/suites/baseline.mjs` 已随旧管理接口移除一并删除；`--suite=baseline` 现在提示退役并以退出码 2 结束。本节与 `artifacts/e2e-baseline-report.json`、`baseline-*.png` 仅作历史留档，不再更新。

### 2026-12-24 00:01 · 完整 E2E 第 1 轮（`--suite=full --port=18081 --keep`；构建 00:00:59/00:01:00）
- **54/79 PASS，25 FAIL，0 SKIP，25 defects（自动），1 warning**；耗时约 7 分钟；报告 `artifacts/e2e-round1-report.json`、日志 `.qa/logs/full-round1-console.log`。
- 真实产品缺陷（Lead 已于 00:10 重建修复）：AUTH-03 登录失败后焦点（输入 disabled 时 focus 失效）；A11Y-02 密码显隐重建导致 Tab 后焦点丢失；A11Y-03/07/08 分页「每页条数」下拉无 aria-label（axe critical `label`）；A11Y-04 `/` 守卫误判隐藏 `.el-drawer`；AUTH-06 后退后重登不回原页（sessionStorage 一次性 redirect）；LOG-06 归档搜索行号被重排（改 ROW_NUMBER 先编号后过滤）；ERR-07 导出错误文案不统一。
- 测试自身问题（已修，非产品缺陷）：ALLOC-02 同 DID 分属两 PID（应为 2 条）；ALLOC-11 少解构 `context`；ALLOC-12 移动端误等桌面表；LOG-01 计数断言写错；IMP-04 `.txt` 被前端预检（不发 preview，属设计）；IMP-09/10 测试数据污染（自动批次复用默认 PID / 替换文件已被导入）；ERR-04 redirect 含 URL 同步的 query；VIS helper 用 `backgroundColor` 写 cssText 导致 `--canvas` 解析为透明（hex 本身正确）；LOG-09..16 因 IMP-09 未建自动批次而连锁 14≠15。

### 2026-12-24 00:11 · 完整 E2E 第 2 轮（`--suite=full --port=18081 --keep`；构建 00:10:00/00:10:02）
- **77/79 PASS，2 FAIL，0 SKIP，2 defects，1 warning**；耗时 422s；报告 `artifacts/e2e-round2-report.json`。
- ✅ 已通过复验的修复：AUTH-03（焦点回密码框）、AUTH-06（重登回原页）、A11Y-02（Space 后 Tab 到「登录」）、A11Y-03/04/08（分页下拉 `aria-label=每页条数`；`/` 在标题/搜索/抽屉/移动抽屉均正确；无缺名控件/无缺名复选框）、LOG-06（归档搜索第 2000 行仍为 2000）、ERR-04（redirect `/allocations?page=1&pageSize=20` 重登恢复）、ERR-07（错误 Toast 文案统一）、IMP-04/09/10、LOG-09..15、VIS-01/02/04（浅色对比度 14.40:1、深色 16.18:1）。
- 剩余真实缺陷（1）：**A11Y-07 / DEF-A11Y-07** — `import` 页最近批次按钮 `.recent-batch`（`data-testid=import-batch-1/2`）`aria-label="查看批次 X 的明细"` 未包含按钮内可见文字（批次名/状态/新增/跳过/失败/时间），axe `label-content-name-mismatch` **serious**（2 nodes）；`artifacts/a11y/import.json`。修复建议：去掉 aria-label，把「查看批次明细」放 `.sr-only` 后缀，使可访问名称包含全部可见文本（或把可见统计纳入 aria-label）。
- 测试自身问题（已修，非缺陷）：**LOG-16** 断言「首页导入批次行数=6」有误——LOG-15 的 12 条新分配占满首页后，首页仅 4 个最近批次、2 个历史批次落到第 2 页（整页与 oracle 对比已通过）；改为与 oracle 第 1/2 页比对（4+2=6）。同时在 `readRecordTable`/`rowByText`/分页读取中限定 `#main-content`，避免隐藏抽屉内表格干扰；`--keep` 外清理补删 run 根目录（fixtures/downloads），修复 ENV 中止时 DATA-01 误报。
- 已知设计（非缺陷，写入报告 `environment.knownDesignDecisions`）：ERR-04 后端真实重启后旧 Cookie 失效 → 重试触发登录已失效 Toast → 重登恢复。
- 观察项：A11Y-09 仅 1 条 warning（次要触控：分页 next 40×40px 达标；checkbox 内框 14×14px 属 Element 默认视觉，点击热区为整行/复选框容器）；主操作 44px、卡片详情 40px、菜单 40px、搜索框 42px。
- 证据：`artifacts/e2e-report.json`、`artifacts/e2e-round2-report.json`、`artifacts/screenshots`（90 张：desktop 38 / mobile 10 / states 42）、`artifacts/a11y/*.json`（login/overview/allocations/logs 无违规；import 1 serious）、`.qa/tmp/full-20261224-001132`（--keep 现场）。

### 2026-12-24 00:19 · 完整 E2E 第 3 轮（最终回归；`--suite=full --port=18081 --keep`；dist 00:19:37/00:19:39）
- **79/79 PASS，0 FAIL，0 SKIP，0 defects，1 warning**；11 suites；耗时 423.8s（00:19:54 → 00:26:58）；退出码 0。报告：`artifacts/e2e-report.json`（最终）、`artifacts/e2e-round3-report.json`（同内容归档）；日志 `.qa/logs/full-round3-console.log`；`--keep` 现场 `.qa/tmp/full-20261224-001954/`。
- 分项：ENV 2/2、AUTH 8/8、LAYOUT 8/8、ALLOC 12/12、LOG（旧库+归档）8/8、A11Y 10/10、VIS 5/5、IMP 10/10、LOG-B（导入后/批次）8/8、ERR 7/7、CLEANUP 1/1。
- **A11Y-07 修复回归**：`/import` `.recent-batch` 去掉 aria-label 后，axe `label-content-name-mismatch` 消失；5 页 axe 全部 **0 critical / 0 serious / 0 moderate / 0 minor**（incomplete：login 1、overview 2、allocations 4、logs 3、import 0；passes：30/37/46/46/35；`artifacts/a11y/*.json` 已更新）。
- **LOG-16 最终断言**：首页导入批次 4 行（合并/自动/分页/默认PID）+ oracle 第 2 页 2 个历史批次 = 6；oracle 全量 `legacy=2`、`import_batch=6`；`pageSize=50` 单页含全部 6 批次（total 27）。自动刷新后合并批次置顶且仍 1 行（合并 3 次/新增 4/跳过 4），总数保持 27；关闭 6.5s 无请求、重开立即刷新。
- **数据隔离**：`DATA-01` PASS——原始 `data/**` 6 个文件 sha256 前后一致（`originalDataTouched=false`，`changed=[]`）；端口 18081 已释放；`--keep` 保留临时副本；全程仅写 `.qa/tmp/<runId>/<profile>/data` 副本。
- **唯一 warning（观察项，非缺陷）**：A11Y-09 记录分页 next 40×40px、checkbox 内框 14×14px（Element 默认视觉，点击热区为整行/复选框容器）；主操作 44px、菜单 40px、卡片详情 40px、搜索框 42px 均达 ≥40px 目标。
- **已知设计（非缺陷，报告 `environment.knownDesignDecisions`）**：`ERR-04-session-restart` — AuthService.secret 进程级随机，真实重启后旧 Cookie 失效 → 重试触发「登录已失效，请重新登录」→ 重登恢复；网络级中断直接重试成功由 ERR-02/03 覆盖。
- **最终证据清单**：`artifacts/e2e-report.json`（145,945 B）、`artifacts/e2e-round{1,2,3}-report.json`、`artifacts/screenshots/` **90 张 PNG**（desktop 39 / mobile 10 / states 41，共约 16.3 MB）、`artifacts/a11y/{login,overview,allocations,logs,import}.json`、`.qa/logs/full-round{1,2,3}-console.log`、`.qa/tmp/full-20261224-001954/`（--keep）。`artifacts/screenshots/states/fail-*.png` 无残留（最终轮无失败）。
- **task-2**：完成（Lead 指示完成后标 complete）。
- 已确认并保留的观察项（非阻断）：① 选择复选框最终有可访问名称（A11Y-03/08 PASS，无须 `DEF-A11Y-CHECKBOX-NAME`）；② 真实重启后旧会话失效按已知设计验收；③ 触控：主操作/菜单/卡片详情/搜索框均 ≥40px，分页 next 40px 达标，checkbox 内框 14px 为视觉尺寸（热区足够）；④ 自动刷新在抽屉打开时的暂停由实现 `pause:()=>detailOpen` 提供，LOG-16 未以长等待单独断言（避免拖长总时长），列观察项；⑤ axe 无任何违规，仅 incomplete 项（含渐变/透明叠层等需人工判定的对比度场景）已留 JSON。

### 2026-12-24 01:28 · 旧管理接口清理（第 4 轮，PASS；v2.1.0 构建）
- **背景**：用户要求移除除冻结设备接口 `/api/device/authorize` 与 `/healthz` 外的一切管理端旧接口兼容；Lead 定 API 方案，backend/frontend 并行修改。旧兼容端点认证后 404，**E2E 不再调用**。
- **端点更新（E2E）**：`POST /api/admin/import/preview`→`POST /api/admin/imports/preview`；`POST /api/admin/import`→`POST /api/admin/imports`；`/api/admin/export/template`→`/api/admin/imports/template`；`/api/admin/export/assigned`→`/api/admin/exports/assigned`；`/api/admin/pids/remarks/export`→`/api/admin/exports/pid-remarks`；`/api/admin/log-archives`→`/api/admin/records/log-archives`。`ui.mjs` 的 `preview`/`import` 谓词、`import.mjs` 请求计数与错误文案、`logs-batch.mjs` 直接 POST、`logs-legacy.mjs` 归档 GET 全部换新路径；`AUTH-08` GET 列表更新为当前 18 个端点（移除 5 个旧路径，加入 `records/log-archives`、`exports/assigned`、`exports/pid-remarks`、`imports/template`、`records/logs/archive-import-rows`），并新增 POST `/imports/preview`、`/imports` 未登录 401；已删除端点不放入 E2E 调用列表（404 由后端/契约测试覆盖）。
- **baseline 退役**：删除 `tests/e2e/suites/baseline.mjs`（旧 dist + 旧接口的 12 例冒烟）；`run.mjs` 仅支持 `full`（`all` 别名）；`--suite=baseline` 输出退役提示并退出码 2；默认端口变更为 18081（`DEFAULT_PORT`）；README/.qa README 更新，历史 baseline 结果保留一句注明已退役。
- **旧基线源 `QA_LEGACY_DATA_DIR`**：`fixtures.mjs` 的 `LEGACY_DATA_DIR = process.env.QA_LEGACY_DATA_DIR ? resolve(env) : resolve(ROOT,'data')`；`snapshotOriginalData()`、`prepareIsolatedData()`、`ENV-02`、`DATA-01`、报告 `environment.dataIsolation.legacyDataSource` 全部走该来源；`QaAppServer` 拒绝 `data/` 与 `QA_LEGACY_DATA_DIR` 路径。基线源就绪：`.qa/tmp/e2e-baseline-source/` ← `data/backups/pre-migration-v2-20261223-163155.db`（sha256 与备份一致；schema_version=2；91/206、31 审计、22 imported；归档 4309/2001）+ `data/audit-archives/audit-2026-08.db`；**未预迁移、未用应用打开**。
- **执行（01:28:18 → 01:35:25，426.3s，退出码 0）**：`QA_LEGACY_DATA_DIR=<repo>/.qa/tmp/e2e-baseline-source`，`node tests/e2e/run.mjs --suite=full --port=18081 --keep`；构建 `dist/public` 01:28:10、`dist/server` 01:28:11（2.1.0，均新于源码，ENV-01 PASS）；三 Profile 各复制基线源到 `.qa/tmp/full-20261224-012818/<profile>/data` 后由应用自动迁移。**结果：79/79 PASS，0 FAIL，0 SKIP，0 defects，1 warning。** 分项 ENV 2/2、AUTH 8/8、LAYOUT 8/8、ALLOC 12/12、LOG 8/8、A11Y 10/10、VIS 5/5、IMP 10/10、LOG-B 8/8、ERR 7/7、CLEANUP 1/1。
- **端点清理验证（PASS）**：AUTH-08 对 18 个当前管理 GET 全部 401（含 `records/log-archives`、`exports/assigned`、`exports/pid-remarks`、`imports/template`、`records/logs/archive-import-rows`）且不泄露数据；POST `imports/preview`、`imports` 未登录 401；`/healthz` 200、设备接口仍公开；全程未调用任何被删除端点（精确扫描：`tests/e2e/**`、`server/**`、`web/**`、`shared/**` 0 个旧端点路径；仅 PLAN/README 历史说明保留字样）。IMP-01/02/03..10（模板/导出已分配/预览/导入/替换/自动批次）、LOG-14 导出日志、LOG-04..07 归档（`records/log-archives`）全部经新路径 PASS。
- **基线源与数据隔离（PASS）**：ENV-02 显示 `legacyDataSource=.qa/tmp/e2e-baseline-source`（`legacyDataSourceIsOverride=true`）、旧基线 297（206/91）、31 审计、22 imported；DATA-01 该源 **2 个文件 sha256 前后未变**、`originalDataTouched=false`、`changed=[]`；真实 live `data/`（他人使用中，audit 35）未参与。`--keep` 现场 `.qa/tmp/full-20261224-012818/`（legacy-read/import-write/auth-errors + fixtures + downloads，3 Profile 日志 `full-20261224-012818-*.log`）。
- **axe（`artifacts/a11y/*.json` 重扫）**：login 0（passes 30 / incomplete 1）、overview 0（37 / 2）、allocations 0（46 / 4）、logs 0（46 / 3）、import 0（35 / 0）——全部 0 critical / 0 serious / 0 moderate / 0 minor。
- **warning（观察，非缺陷）**：A11Y-09 — 分页 next 40×40px、checkbox 内框 14×14px（Element 默认视觉，热区整行/容器）；主操作 44px、菜单 40px、卡片详情 40px、搜索框 42px。
- **证据**：`artifacts/e2e-report.json`（最终）、`artifacts/e2e-round4-report.json`（同内容归档）、`artifacts/e2e-round{1,2,3}-report.json`（历史）、`artifacts/screenshots/` **90 张 PNG**（desktop 39 / mobile 10 / states 41，约 16.3 MB；无 `fail-*.png`）、`artifacts/a11y/{login,overview,allocations,logs,import}.json`、`.qa/logs/full-round4-console.log`、`.qa/tmp/full-20261224-012818/`。
- **已知设计（非缺陷）**：`ERR-04-session-restart`（同上，`environment.knownDesignDecisions`）。未发现新的真实缺陷；无弱化断言。

### 2026-12-28 15:34 · 登录“记住账号和密码”（第 5 轮全量，PASS；v2.1.0 构建）
- **背景**：用户要求在登录页增加“记住账号信息”复选框，选中后记住管理员账号和密码并在下次进入时自动填入；Lead 新增 `web/utils/rememberedLogin.ts`、`remembered-login.test.ts` 与 E2E `AUTH-09`，并同步键盘顺序 `A11Y-02`。
- **执行**：`QA_LEGACY_DATA_DIR=<repo>/.qa/tmp/e2e-baseline-source`，`node tests/e2e/run.mjs --suite=full --port=18081`；`dist/public` 15:34:16、`dist/server` 15:34:18；runId `full-20261228-153420`，15:34:20–15:41:29（428.993s），退出码 0。**结果：80/80 PASS，0 FAIL，0 SKIP，0 defects，1 warning。** 分项 ENV 2/2、AUTH 9/9、LAYOUT 8/8、ALLOC 12/12、LOG 8/8、A11Y 10/10、VIS 5/5、IMP 10/10、LOG-B 8/8、ERR 7/7、CLEANUP 1/1。
- **登录记忆验证**：`AUTH-09` 首次进入未勾选/无存储；勾选后错误密码登录失败不写入；正确登录后 `localStorage` 保存账号与密码；退出后登录页自动填入并保持勾选、密码仍隐藏；新的浏览器上下文（仅带 localStorage、无 Cookie）仍自动填入；取消勾选立即清除，重新登录并退出后复选框不勾选且两输入框为空。`A11Y-02` 验证键盘顺序为密码显隐 → 记住账号复选框 → 登录按钮，各步焦点可见。Vitest 新增 `remembered-login.test.ts` 3 项（共 20 文件 / 100 用例）。
- **基线源与数据隔离（PASS）**：`ENV-02` 旧基线 297（206/91）、31 审计、22 imported；`DATA-01` 基线源 sha256 前后未变、`originalDataTouched=false`、端口 18081 已释放、临时副本已清理。
- **axe（`artifacts/a11y/*.json` 重扫）**：login/overview/allocations/logs/import 均 0 违规（5 页 0 critical/serious/moderate/minor）。
- **warning（观察，非缺陷）**：A11Y-09 — 分页 next 40×40px、checkbox 内框 14×14px（Element 默认视觉，热区整行/容器）；主操作 44px、菜单 40px、卡片详情 40px、搜索框 42px。
- **证据**：`artifacts/e2e-report.json`（当前 80/80）、`artifacts/screenshots/` 91 张 PNG、`artifacts/a11y/*.json`、`artifacts/screenshots/states/auth-09-login-autofilled.png`。

### 2026-12-23 23:56 · Lead 同步的最终约定（v2.1，已落入脚本）
- 卡片断点统一 **≤768px**（原 760 → 768；769 为表格）；390/1440 验收视口不变。`LAYOUT-08` 改为 1025/1024/769/768/760/390；其余 “≤760” 断言/文档同步改 768。
- 导航文案统一为 **授权码管理 / ADB 授权写入 / Telnet 授权写入**（`NAV_LABELS`、LAYOUT 路由映射、A11Y `navTo` 同步；h1 原已一致）。
- **抽屉选择器**：只用 `.app-drawer.open, .el-drawer.open` 定位当前打开的抽屉；关闭态旧实例（无 `.open`）不再参与 strict locator；`waitDrawerClosed` 同时要求无 `.open` 且无可见抽屉；分配详情关闭图标限定在打开抽屉内；归档/关闭断言同样按 `.open`。弹层用 `.app-dialog:visible` / `[role=dialog]:visible`。
- 共享层修复已记录：过滤下拉宽度（1440 下四表 `scrollWidth==clientWidth`，无内部横滚）→ LAYOUT-02 新增 `.table-scroll` 与 `.el-scrollbar__wrap` 内部溢出断言；AppDialog `margin:auto` 居中（VIS-05 几何断言）；输入边框/深色按钮对比度/小字号≥12px/移动触控（影响 A11Y-07/09、VIS-02）；dist 由 Lead 重建后再发 go（QA 不自行构建）。

---

## 9. 修订记录

| 版本 | 时间 | 变更 |
|---|---|---|
| v1 | 2026-12-23 23:30 | 初稿（基于旧界面 + Lead 任务 + `shared/record-config.ts`/`contracts.ts`）；完成环境基线与 12 项旧构建冒烟 |
| v2 | 2026-12-23 23:55 | 按 Lead 23:39 新实现约定 + 实际阅读新视图/组件/接口重写：侧栏 232→**244**；移动断点 **≤1024**（抽屉）/卡片 **≤760**；登录 `/login?redirect`、inline role=alert、无 ElMessage；404 改为 AppShell `.not-found-card`（不重定向）；导入改为 **选文件→检查文件→确认导入 N 条** 三步、重复项在预览结果区（无 duplicateDialog）、`existingBatch` 提示、结果「查看批次明细/继续导入」、最近批次卡；旧库日志默认 **11 行**（22 imported→2 历史批次）、归档 **2310**、`导入批次`=2、`删除`=2002；批次抽屉懒加载/默认 20/结果筛选（empty「该结果下暂无明细」）/原始行号/错误注入；导出文件名与字段；`/` 快捷键、skip-link、焦点陷阱、移动触控；新增测试矩阵 ENV/CLEANUP、LOG-09..16、IMP-01..10、ERR-01..07、A11Y-01..10、VIS-01..05；`--only` 调试；full 编排 3 Profile 串行 18081 |
| v2.1 | 2026-12-23 23:56 | 按 Lead 23:56 更新：卡片断点 **760→768**（LAYOUT-08 改用 769/768 边界，其余同步）；导航文案统一 **授权码管理 / ADB 授权写入 / Telnet 授权写入**；抽屉仅用 **`.app-drawer.open, .el-drawer.open`**（禁裸 `.app-drawer`，关闭态旧实例仍留 DOM），`waitForDrawer`/`waitDrawerClosed`/关闭图标/关闭断言全部改为 `.open` 作用域；新增四表内部无横滚断言（LAYOUT-02）；ERR-04 路径列为 Lead 确认的已知设计（写入 `environment.knownDesignDecisions`，非缺陷）；记录共享层修复（AppDialog 居中/对比度/小字号/触控）；**仍未执行 full，等重建后 go** |
| v2.3 | 2026-12-24 00:27 | **最终回归通过：79/79 PASS、0 FAIL、0 SKIP、0 defects、1 warning；axe 5 页 0 violations；originalDataTouched=false**。A11Y-07（import 最近批次按钮 label-content-name-mismatch）经 Lead 00:15 修复 + 00:19 重建后消失；LOG-16 按 oracle 第 1 页 4 批次 + 第 2 页 2 历史批次（全量 6、legacy 2、pageSize=50 单页 6）断言并 PASS；第 3 轮证据 `artifacts/e2e-round3-report.json`、`artifacts/e2e-report.json`、90 张截图、axe JSON、`.qa/tmp/full-20261224-001954/`；task-2 complete |
| v2.2 | 2026-12-24 00:20 | 两轮 full 执行回填：首轮 54/79、第二轮 **77/79**；记录 Lead 00:10 修复的 7 项真实缺陷与验证结果；修测试自身问题（ALLOC-02 DID 归属两 PID→2；ALLOC-11/12；LOG-01；LOG-06 归档行号恢复原始 2000（ROW_NUMBER 先编号后过滤）；LOG-16 首页批次 4+2 断言；IMP-04 `.txt` 客户端预检；IMP-09 独立 `QA_E2E_AUTO_PID`；IMP-10 专用 `import-replace.xlsx`；ERR-04 完整 query redirect；ERR-07 统一文案；VIS helper kebab CSS 属性）；主表读取限定 `#main-content` 防隐藏抽屉干扰；`--keep` 外补删 run 根目录；新增 fixture `import-replace.xlsx`；剩余真实缺陷 **A11Y-07 `label-content-name-mismatch`(serious) 于 import 最近批次按钮**，待修复重建后第 3 轮回归 |
| v2.4 | 2026-12-24 01:25 | **旧管理接口清理**：E2E 全量切到新端点（`/api/admin/imports/preview|imports|imports/template`、`/api/admin/exports/assigned|pid-remarks`、`/api/admin/records/log-archives`）；`AUTH-08` 改为 18 个当前 GET + 2 个 POST（未登录 401）；删除退役的 baseline 套件与 `--suite=baseline`（`all` 仅作 full 别名；默认端口 18081）；`LEGACY_DATA_DIR` 支持 `QA_LEGACY_DATA_DIR` 并可配置基线源（`.qa/tmp/e2e-baseline-source/` 由 pre-migration v2 备份 + 归档重建）；`ENV-02`/`DATA-01`/报告文案改用基线源变量；README/.qa README 同步；第 4 轮待 Lead 重建 + GO 后执行回填 |
| v2.5 | 2026-12-24 01:35 | **第 4 轮最终回归通过（v2.1.0，dist 01:28:10/01:28:11）：79/79 PASS、0 FAIL、0 SKIP、0 defects、1 warning；axe 5 页 0 violations；AUTH-08 18 GET + 2 POST 401；全流程仅用新端点；`QA_LEGACY_DATA_DIR=.qa/tmp/e2e-baseline-source`（ENV-02 旧基线 297/206/91/31/22；DATA-01 2 文件 sha256 未变、live data 未参与）；`--keep` 现场 `.qa/tmp/full-20261224-012818/`；报告 `artifacts/e2e-report.json` + `e2e-round4-report.json`；截图 90 张；README/.qa README 同步回填** |
| v2.6 | 2026-12-28 15:41 | **登录“记住账号和密码”回归（v2.1.0，dist 15:34:16/15:34:18）：80/80 PASS、0 FAIL、0 SKIP、0 defects、1 warning（A11Y-09）；axe 5 页 0 violations；AUTH 9/9（新增 AUTH-09）、A11Y 10/10（A11Y-02 含记住账号复选框）；Vitest 20 文件 / 100 用例；`QA_LEGACY_DATA_DIR` 只读基线源，originalDataTouched=false；报告 `artifacts/e2e-report.json`；截图 91 张** |
