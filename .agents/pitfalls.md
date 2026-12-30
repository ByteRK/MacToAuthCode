# 高发回归点与排查清单

> 用途：改代码前后 3 分钟自检；排查“像是以前修过”的问题。每条给规则与守卫/证据，细节点对应 `.agents` 文件或源码。

## 接口与数据

1. **冻结接口被改坏**：`POST/OPTIONS /api/device/authorize`、`GET /healthz` 的路径/参数/响应/错误码/时序/鉴权任一变化都不允许。
   - 守卫：`tests/device-api.test.ts`、`tests/endpoint-contract.test.ts`、`node scripts/verify-frozen-endpoints.mjs`；不要修改基线文件。
2. **请求编码/字段优先级**：设备接口要兼容 JSON、表单、multipart、query、文本、XML 与非标准 Content-Type JSON；体字段覆盖 query；MAC 标准化。改 `devicePayload`/normalize 必须跑契约测试。
3. **同 PID+MAC 重复领取**：必须返回原记录，不消耗库存；库存不足 409；缺字段/非法 MAC 400；停止分发时已有记录仍返回、新分配拒绝。
4. **操作密码**：编辑/解绑/删除必须校验独立 `operationPassword`；不得回退登录密码；新增/导入不需要。改 Inventory/PID 后端或弹窗时核对。
5. **编辑授权码丢约束**：已分配不能直接编辑；保存前检查 PID+DID 唯一；弹窗需变化高亮、重置、原记录深拷贝；删除需锁定 ID 快照。
6. **迁移被改写/回滚失败**：v1–v4 不可改；新增 v5+；checksum 校验不可绕过；pending 必须备份；失败回滚并留 failed + 日志；恢复前需备份当前库；不要把真实 `data/` 当测试副本。v4 的云端备注新表**不要**加入 `CORE_TABLES`（v3 旧快照需先通过核心表校验再升级）。
7. **真实库复制漏 WAL/SHM**：SQLite 的 `-wal`/`-shm` 属于数据；复制/备份需带齐，否则可能读到旧快照或丢最近写入。
8. **导入又逐条写审计**：每次 run 只能一条 `entity_type='import_batch'` 的 `imported` 摘要；逐行结果只进 `import_batch_rows`；同批次应合并；`runKey` 幂等；失败事务回滚，不产生半套数据。
9. **legacy 批次显示“合并 N 次”**：旧库回填/归档合成批次的 `runCount` 必须为 1，不显示合并徽标；后续 live 追加才递增。
10. **归档行号被搜索/筛选重排**：必须先对完整归档组 `ROW_NUMBER()`，再过滤/分页；搜索最后一行行号仍应是 2000（`LOG-06` / `records-api.test.ts`）。
11. **归档被写/被导出/被自动刷新**：归档只读；UI 禁用导出、自动刷新暂停；旧归档无错误类型等新列；缺列的 `audit-2026-07` 也要能读。
12. **日志 UNION 分页/计数错误**：筛选、排序、分页、total 必须数据库层完成；`imported` 只来自批次摘要；普通审计不能把旧 imported 行重复计入。
13. **导出脱离记录配置/列数错**：`ExportService` 必须用 `record-config` 的 `exportFields`；分配导出 10 列，日志 13 列（每批一行带聚合）；当前路径是 `/api/admin/exports/allocations`、`/exports/assigned`、`/exports/pid-remarks`、`/exports/logs` 与 `/api/admin/imports/template`；旧 `/export/*`、`/pids/remarks/export` 已移除，不得加回。
14. **数据库测试硬编码当前 live 数据**：真实库已被用户迁移且持续使用（00:50 快照 33 审计、后续观测 35；不要写死）；`db-migration.test.ts` 从副本推导计数。不要改回硬编码 31 审计/强制 v2；用户再用真实库后又会误报。

## 前端与交互

15. **输入框被底部描述带偏**（D-15）：`.field-stack` 必须 flex column；`.form-grid`/`.import-fields` `align-items:start`；禁止 `.field-stack` 回退 Grid 自动行。守卫：`design-system.test.ts` 第 5 项、`scripts/verify-form-alignment.mjs`（13 项）、`docs/page-redesign/04` §4.4。
16. **JSON 写入没带 Content-Type**：`client.ts` 对字符串 body 自动 `Content-Type: application/json`（FormData/URLSearchParams/Blob 除外）；登录/编辑/保存全依赖它。改 client 必测真实页面请求。
17. **自动刷新隔拍才跑/重复刷**：`useAutoRefresh` 的 `throttleMs` 从请求开始计时；默认 interval 5s、传 `throttleMs:3000`；抽屉/隐藏页/归档/编辑中 `pause`；操作记录用 `mergeOperationRecordPage` 同 key 合并，不重复追加行。
18. **抽屉/弹窗关闭后 DOM 仍在**：Element Plus 关闭的 `.el-drawer` 仍隐藏存在；测试/脚本用 `.app-drawer.open, .el-drawer.open` 或 `:visible`；`RecordFilters` 的 `/` 守卫必须判断**可见** overlay（`.el-drawer.open`/可见 `.el-overlay`/`.app-dialog`/`.app-shell.nav-open`），不能只 `querySelector('.el-drawer')`。
19. **登录失败焦点丢失**：错误后先恢复 `loading=false` 再 nextTick focus 密码框（否则 disabled 输入 focus 落空）；AUTH-03 守卫。
20. **密码显隐后 Tab 不落登录按钮**：切换后要 refocus 显隐按钮（Element 会重建部分输入）；A11Y-02 守卫。
21. **分页每页下拉/最近批次按钮无名或名称不符**：
    - `AppPagination` 给内部 `.el-pagination__sizes .el-select__input` 设 `aria-label="每页条数"`（Element 不自带）；A11Y-03/08/axe 守卫。
    - 最近批次 `.recent-batch` 整个按钮的可见文本丰富；不要加不包含可见文本的 `aria-label`（会触发 axe `label-content-name-mismatch`）；A11Y-07 守卫。
22. **登录失败/401 处理错位**：登录 401 只做 inline `role=alert`，不弹全局 Toast、不触发全局跳转；受保护 API 401 → 全局 Toast + `/login?redirect=当前页`；重登回原页（含 query）。
23. **退出后回退/重登丢深链**：守卫/登录用 `utils/authRedirect.ts` 校验站内路径 + sessionStorage 记住 redirect；退出与成功登录清除；拒绝 `//evil`、`/\`、login 循环。AUTH-06 守卫。
24. **`AppDialog` 被拉高**：共享样式需保持 `margin:auto`（不要改回 `0 auto` 覆盖 `is-align-center`）；实测 660×566 居中。表单/弹窗改动后看 VIS-05。
25. **筛选下拉整行堆叠/横向溢出**：`element.css` 的 `.record-filters .el-select.filter-select*` 宽度守卫不可删；1440 四表应 `scrollWidth == clientWidth`（`LAYOUT-02`）。
26. **删除/解绑后 URL/选择状态错**：删除前锁定 ID 快照；分页越界回退有效页；翻页清空选择；编辑/解绑/删除/刷新保留筛选 URL；移动/桌面切换选择按既有约定处理。
27. **时间直接显示 UTC**：模板里不得绑后端原始时间；必须 `web/utils/time.ts`；导出/批次名/展示同一服务端时区。
28. **移动端回归**：≤768 记录用 `.record-card`（不对同时存在桌面表）；≤1024 移动导航抽屉 `inert` + 焦点陷阱 + 回焦 + 滚动锁；触控目标主操作 44px（A11Y-09 有一条 40px 次级目标 warning，已知非阻断）。
29. **axe 回归**：5 页应 0 violations（critical/serious/moderate/minor）；incomplete 是待人工判定，不是通过；改动表单/按钮名称/aria 后复扫。最近批次按钮、分页下拉是历史高发点。
30. **图标混族/旧样式回流**：禁止 Lucide/其他图标包与内联业务 SVG；只用本地 FA 子集 + `AppIcon`；样式只在 `web/styles/`，无 `<style scoped>`；`design-system.test.ts` 会失败。

## 构建、测试与仓库

31. **E2E 跑在旧 dist 上**：E2E 用 `dist/server/main.js` + `dist/public`；源码改了先 `yarn build`；`ENV-01` 会检查 dist 新于源码并拒绝旧构建（不要在测试里绕过）。
32. **E2E 全量在当前 live 数据上失败**：full 套件固定期望旧基线 297 授权码（206/91）、31 审计、22 imported、logs 11、archive 2310、2 legacy 批次；交付时真实库为 v3 且持续使用（审计 33→35…；首次以新版本启动会迁移到 v4）。**必须**按 [development.md](development.md) §3 用迁移前 v2 备份 + 旧归档重建 `.qa/tmp/e2e-baseline-source` 并设置 `QA_LEGACY_DATA_DIR`；基线源只读、不要预先用应用打开；不要修改 live `data/` 或放宽断言。
33. **`.qa/`、`artifacts/` 被误提交**：两者已加入 `.gitignore`；`.qa` 是隔离依赖/临时数据/日志，`artifacts` 是本地验收产物（可重生成，正式结论在 `docs/page-redesign/`）。测试代码 `tests/e2e/` 要提交。
34. **文档旧路径/旧章节引用**：原 `docs/01`–`04` 已迁到 `docs/page-redesign/`；旧 `AGENTS.md §x` 已拆分到 `.agents/`。移动/改文档后全仓搜索 `docs/0[1-4]`、`AGENTS.md §`、旧文件名并检查相对链接。
35. **README 被写成技术文档**：README 只保留功能/流程/规则 + 底部文档指引；技术栈、命令、API、目录结构、测试数据写 `docs/`，开发规则写 `.agents/`。
36. **Yarn/npm 混用或版本标签不一致**：只用 Yarn 1；不提交 `package-lock.json`；发版 tag 必须与 `package.json` 版本一致（当前 `2.4.0` → `v2.4.0`；历史 `2.3.0` → `v2.3.0`、`2.2.0` → `v2.2.0`、`2.1.0` → `v2.1.0`、`2.0.4` → `v2.0.4`）；改版本后重建 Web（页脚版本在构建时注入），并同步 `server/version.ts` 的 `APP_VERSION`（快照清单版本）。
37. **git 状态误判**：提交/推送/标签状态以 `git` 为准，不要假设 HEAD 就是当前实现，也不要在文档中写死“尚未提交/已提交”；提交前看 `git status`/diff，不要把 data/证书/临时产物带入。

## v2.1.0 清理、部署指引与 E2E 基线（新增/强化）

38. **已移除的旧管理端接口/别名/404 回退被加回**：v2.1.0 移除了 9 条旧路径（`/api/admin/allocations`、`/logs`、`/log-archives`、`/pids/remarks/export`、`/import/preview`、`/import`、`/export/template|assigned|logs`）、`page_size`、单数 `action`、导入 snake_case 字段和前端旧后端 404 回退。它们没有路由、不返回旧 payload：**已登录访问 → 404 `{success:false,message:'接口不存在'}`；未登录访问 → 仍先被 `/api/admin/*` 全局 preHandler 拦截返回 401**（不是 404）。前端也不得探测旧路径或回退旧 payload/空列表。守卫：`tests/records-api.test.ts`（14 项，登录后旧端点 404；未登录新接口 401）、独立包冒烟（带 cookie 旧路径全 404；未登录 `GET /api/admin/allocations` 401）、E2E 新端点；当前路径见 [docs/api.md](../docs/api.md) §1/§4–§6。只有冻结设备接口与 `/healthz` 保留兼容承诺。
39. **导入字段/文件名回归**：只走 `/api/admin/imports/preview` 与 `/api/admin/imports`，只认 camelCase `sourceBatch/defaultPid/environment/runKey/batchKey/fileName`；`fileName` 缺省/空白回退 multipart 上传文件名；snake_case 静默忽略（不报 400）。`preview` 只读 `sourceBatch/defaultPid/environment`；`batchKey` 仅 import 生效；`runKey` 幂等/失败重放语义不变。
40. **发行包缺 `DEPLOYMENT.md` / 绕过校验**：源文件 `deploy/DEPLOYMENT.md`；`tools/build-standalone.mjs` 必须复制到 `release/AuthCodePlatform/DEPLOYMENT.md`（包根）；tag workflow 的 `Verify Deployment Guide In Package` 在打包前检查存在且 ≥1,000 字节。改包内容/启动/服务安装/备份升级回滚时同步该文件与 `docs/operations.md`；不要删掉复制或校验。守卫：workflow + 本地打包后核对。2026-12-24 01:36 Windows 本机 `yarn package:standalone` 已成功并冒烟（`DEPLOYMENT.md` 11,206 B；单文件 exe `/healthz` 200、`/login` 200、管理员登录 200；带 Cookie 旧路径全 404、未登录旧路径 401）；Linux 与 macOS x64 由 tag CI 构建（macOS 用 `macos-15-intel`；arm64 宿主经 Rosetta 2 运行）。
44. **macOS 构建改回 `macos-latest` 导致 tag CI 失败**：2026-12-24 实测 GitHub 托管 macOS arm64 runner 容量紧张，排队 15 分钟未启动即被取消（与测试/打包无关）。workflow 已固定 `macos-15-intel` 产 `macos-x64`；`deploy/DEPLOYMENT.md` 与 `docs/operations.md §6.2` 已说明 Apple Silicon 通过 Rosetta 2 运行。除非确认 arm64 容量恢复并有需求，否则不要改回。
41. **恢复已退役的 baseline 套件或直接跑 live 数据**：`tests/e2e/suites/baseline.mjs` 已删除；`--suite=baseline` 退出码 2；只保留 `--suite=full` + `QA_LEGACY_DATA_DIR` 只读基线源（`.qa/tmp/e2e-baseline-source`，由 v2 备份 + 旧归档重建，勿预先用应用打开）；**当前全量（2026-12-28 构建，含“记住账号和密码”）80/80 PASS、0 defects、1 warning A11Y-09**（runId `full-20261228-153420`，15:34:20–15:41:29）；第 4 轮 79/79 与历史三轮 79/79 仅作沿革，旧“D-15 后未重跑”caveat 已消除。
42. **历史档案被静默改写/结论过期**：`docs/page-redesign/` 保留当时交付结论；v2.1.0 的旧接口移除/部署指引/E2E 第 4 轮通过 README 顶部与 01/03/04 顶部“后续变更”注记说明，不改写旧正文；当前结论以 `docs/` 与 `.agents/` 为准。
43. **CI 干净克隆跑 Vitest 失败在真实数据用例**：`data/` 被忽略、CI checkout 没有它；`db-migration` 真实副本与 `records-api` 真实归档用例已用 `it.skipIf`（本地 30 文件 / 209 全过；CI 预计 207 passed + 2 skipped）。不要移除 skipIf 或把 live data 提交进仓库；需要时用 `AUTH_TEST_DATA_DIR` 指向只读旧快照（如 `.qa/tmp/e2e-baseline-source`）。
45. **导入环境后缀不一致 / 默认关闭开关未生效**：`environment` 只认 `prod`（缺省）/`test`/`dev`（也接受中文标签），`test`/`dev` 后缀必须在 `ExcelService.parse` 对文件 `pid` 与 `defaultPid` 统一追加并重新做 `normalizePid`（≤100 字符），保证 `preview` 去重、`import_batch_rows.pid` 与 `auth_codes.pid` 都是最终 PID；页面切换环境必须让旧预览失效并自动重新检查，确认导入必须使用生成该预览时的 `environment`。配置文件 `importEnvironmentEnabled` 默认 `false`（缺省/未配置即关闭）：登录/会话接口必须下发 `false`，页面不渲染环境选择/环境徽标并把页面内记忆复位为 `prod`，服务端两个导入路由必须忽略请求里的 `environment` 并强制 `prod`；只有显式设为 `true` 才启用。不要把选择持久化到 localStorage。守卫：`tests/config.test.ts`、`tests/excel-import.test.ts`（6 项）、`tests/records-api.test.ts` imports 用例。
46. **登录“记住账号和密码”回归**：仅在登录成功后保存，失败不写入；取消勾选立即清除；再次进入需自动填入并回显勾选，密码仍为隐藏输入。凭据只存当前浏览器 `localStorage`（键 `auth-platform:remembered-login`），不得扩展到操作密码或其它表单。守卫：`tests/remembered-login.test.ts`、E2E `AUTH-09`/`A11Y-02`。
47. **镜像预览上传的 gzip 请求体被通配字符串解析器破坏**：`server/app.ts` 必须在通配 `'*'` parser 之前保留 `application/gzip` 原始流；否则大包会报 `FST_ERR_CTP_INVALID_CONTENT_LENGTH` 或二进制被解码损坏。镜像路由用 `application/gzip` + 原始 `.tar.gz`，不能改成 multipart；`tests/mirror-routes.test.ts` 已用真实 HTTP File/Blob/Buffer 覆盖。
48. **把镜像导入做成热换文件/停服恢复/跨供应商合并**：不行。当前连接固定，`MirrorService` 用暂存校验 + 安全备份 + 单事务整库替换 + 活跃归档目录替换，失败回滚，不重启且保留会话；镜像不自动归档/不上报。不要把真实 `data/`、正常实例和镜像实例混用同一 `dataDir`；不要把归档只替换一部分。
49. **归档随主快照重复全量上传，或按“有新文件”判断变化**：月度归档会被追加且使用 WAL，必须在 `VACUUM INTO` 后按内容哈希判断变化；归档先上传，快照清单固定引用版本，本地只保留当前一套归档加替换前安全备份。上传包只含 `manifest.json`+`main.db`，下载完整包才带 `archives/`；422 清空已上传记录并重传后重试一次。令牌不得进入状态文件/日志/接口。
50. **以为只在路由层封住设备接口就“关闭了分发”**：ADB/Telnet 直接调用 `DistributionService`，镜像模式必须同时在路由层不注册、在服务层首部按 mirror 选项拒绝，并由 `mirror-routes.test.ts` 覆盖；常规模式冻结片段逐行保留，冻结基线仅 `distribution-service.ts` 哈希按守卫更新。

## 云端产品备注（v4）

51. **备注读取漏掉云端优先**：所有读取备注的 SQL 必须走 `effective_pid_remarks`（云端 > 本地 > 空），不要直接读 `pid_metadata.remark`；全仓搜索 `pid_metadata` 核对只剩迁移定义、`PidService` 本地写入/审计前值、视图定义与测试。已覆盖：`AuthCodeRepository` 4 处 `pid_remark` 子查询 + `allocationFacets`、`AuditArchiveService.archiveMonth` 与实时 `queryLogs`（归档历史继续用存档 `pid_remark`）、`PidService.list/options/exportRemarks`、`ProductionCounterService.list/get`、`RecordService.liveLogUnion`（归档分支保持存值）。守卫：`tests/device-remarks-priority.test.ts`。
52. **本地编辑/导入覆盖云端，或导出漏掉仅云端 PID**：`updateRemark`/`importRemarks` 仍只写 `pid_metadata`，审计记录本地 before/after；`updateRemark` 返回 `{pid,remark,remarkSource,localRemark}`（有效值/来源 + 本地保存值）；`importRemarks` 无云端时保持 `{total,created,updated,unchanged}` 精确结构，有云端覆盖时追加 `cloudOverridden`；`exportRemarks()` 从视图导出（含 cloud-only PID、无重复）。前端对 `remarkSource==='cloud'` 的行只显示文本 + “云端”徽标、不可点编辑（桌面与移动端）；保存后返回 cloud 且值不同要 Toast 云端优先并刷新，撤销需同步 `remarkSource` 或在云端来源时跳过。
53. **拉取失败清空云端数据 / 令牌泄漏**：失败只写 `last_error`/`updated_at`，保留旧 `cloud_pid_remarks`、`version`、`last_success_at`、`item_count`；成功（含空数组）才在单事务内整表替换并更新 meta；响应任一校验失败不得写部分数据。令牌只来自配置，不进入 DB/状态接口/日志/错误；`last_error` 与日志消息必须去掉令牌和 `Bearer` 片段并截断（`sanitize`）。状态接口的 `url` 仅在 configured 时返回且不含 token；`lastAttemptAt/lastSuccessAt/lastError/version/count` 读 DB meta（mirror 导入后准确），`nextScheduledAt` 来自内存。
54. **旧 v3 镜像包被 v4 拒绝 / 云端表不随镜像替换**：`CORE_TABLES` 保持旧 6 表；`detectSchemaVersion` 识别 v4；v3 包在暂存副本迁移到 v4 后导入（云端表空/meta 默认行）；导入按当前 schema 动态替换全部表，`cloud_pid_remarks`/`cloud_pid_remarks_meta` 随快照替换、`effective_pid_remarks` 视图保留；`mirror-import.test.ts` 覆盖。
55. **配置误用 / 样式回流**：`deviceRemarksPull` 仅 JSON 文件，`url` 空即禁用并丢弃 token 但 `intervalMinutes` 仍校验；`url` 必须绝对 http/https、无空白/query/hash/凭据、去尾 `/` 后以 `/api/device/auth_code/device_remarks/v1` 结尾；错误信息指明 `deviceRemarksPull.url`/`.token`/`.intervalMinutes`；normal/mirror 都启用。PID 云端样式只追加在 `pages-workbench.css`（tokens/`color-mix()`），不新增 glyph/页面/导航/路由；`device-remarks-ui.test.ts` 锁定静态约束与适配器。

## 提交前 60 秒

```bash
git status --short
git diff --check
yarn typecheck
yarn test          # 代码改动；仅文档可跳过
git check-ignore -v .qa/package.json artifacts/e2e-report.json data/auth-platform.db   # 应被忽略
# 检查 README 是否只含功能内容；docs/、.agents/、AGENTS.md 的关键链接是否可达
node scripts/check-doc-links.mjs
# 排查旧接口路径是否只出现在“已移除/历史”上下文；核对版本 2.4.0 与 deploy/DEPLOYMENT.md
```
