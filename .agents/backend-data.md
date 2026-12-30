# 后端、数据、迁移与记录聚合规则

> 范围：`server/**`、`shared/record-config.ts`、`shared/contracts.ts`、数据库与相关测试。
> 完整说明：[docs/data-and-records.md](../docs/data-and-records.md) 与 [docs/api.md](../docs/api.md)；业务边界见 [business-rules.md](business-rules.md)。

## 1. 数据与迁移的硬规则

- 数据库：Node 内置 `node:sqlite`，文件默认 `data/auth-platform.db`（WAL 模式；`-wal`/`-shm` 是数据库的一部分，复制备份时必须一起复制）。
- 版本链：**v1 baseline → v2 production counter columns → v3 import ledger → v4 cloud pid remarks**（`server/db/migrations.ts`）。**不要修改已应用的 v1–v4 迁移**；任何结构变化只能新增版本 v5+，并在 `migrations.ts` 里追加定义、更新测试与文档。当前 `LATEST_SCHEMA_VERSION = 4`；`detectSchemaVersion` 需同时识别 v4（`cloud_pid_remarks`、`cloud_pid_remarks_meta` 与 `effective_pid_remarks` 视图）。**`CORE_TABLES` 不要加入 v4 新表**：v3 mirror 快照会先按 `CORE_TABLES` 校验再在暂存副本迁移到 v4，加入会导致旧包被拒绝。
- `schema_meta.schema_version` 与 `schema_migrations` 台账做校验；checksum 不匹配或版本超前会拒绝启动（不要把 checksum 校验绕开或静默跳过）。
- 迁移规则：pending 时先 `VACUUM INTO` 一致性备份到 `<dataDir>/backups/pre-migration-vX-YYYYMMDD-HHMMSS.db` 并 `quick_check`；失败则中止，不执行 DDL/DML（备份失败也不迁移）；每个版本事务执行，失败回滚、在台账留 `failed`、写 `<dataDir>/migration.log`，然后抛出可读 `MigrationError`；重试保留 failed 历史；重复执行幂等（无 pending 时返回 `from=to`、`applied=[]`、不新建备份）。
- 数据原则：**只增表/回填，不改写旧表**；旧 `audit_logs` 行保留；迁移前后旧 5 表顺序行摘要一致；旧归档库只读、不修改。
- CLI（源码用 tsx，构建后 `dist/server/db/cli.js` 也可）：
  - `yarn db:status`（只读查看版本/pending/备份/checksum/台账）
  - `yarn db:migrate`
  - `yarn db:restore <backup.db> --force`（先备份当前库、校验备份、原子替换、失败自动回滚；非空 WAL 无 `--force` 保护）
- 迁移测试 `tests/db-migration.test.ts`（11 项）覆盖：v2→v4、**v3→v4（旧数据保留 + 新表/视图/meta 行 + 视图优先级）**、事务失败回滚/重试、备份失败中止、checksum 篡改、fresh 链、无/错误 schema_meta、真实数据副本（按源版本 v2/v3/v4 自适应）、CLI restore。任何迁移改动必须让整组通过。
- 当前 Vitest 基线：**30 文件 / 209 用例**（`records-api` 14 项、`excel-import` 6 项、`remembered-login` 3 项，新增 device-remarks-config 7、device-remarks-pull 10、device-remarks-priority 9、device-remarks-ui 9、db-migration 11、mirror-import 17、data-upload 18、mirror-routes 7、data-link-config 9、tar-gzip 7、auth-mode 14 等；2026-12-30 全通过；干净克隆无 `data/` 时 207 passed + 2 skipped）。

## 2. 当前真实 `data/` 状态（重要）

- 交付后真实库已于 **2026-12-24 00:31:55** 首次启动自动迁移到 **v3**；备份为 `data/backups/pre-migration-v2-20261223-163155.db`（241,664 B），日志 `data/migration.log`。本次实现未改动真实 `data/`（仍为 v3）；首次以本版本启动会再次自动迁移到 **v4**（备份 `data/backups/pre-migration-v3-*.db`，仅新增云端备注表/视图/meta 默认行，不改旧表），真实数据副本测试按源版本自适应断言。
- 操作员随后在 00:43–00:44 启动并取消过一次“测试”生产计数（目标 100、PID 123456、备注“测试”），`audit_logs` 从 31 → 33；之后仍持续有业务使用（曾测试生产计数、分发开关等），**最新观测 `audit_logs=35`**（以只读观测为准；`artifacts/live-data-state.json` 是 00:50 的旧快照，不能当固定值）。
- 旧基线保留：`auth_codes=297`（可分配 206 / 已分配 91）、旧 22 条 `imported` 审计、`import_batches=2` / `runs=2` / `rows=22`（20+2 行 legacy）、`pid_metadata=3`、`pid_distribution_controls=3`；`production_counters` 在 00:50 快照为 0。**不要写死 `audit_logs=33` 或实时 logs=13**。
- **不要删除/重置/覆盖真实 `data/`、备份、WAL/SHM**；不要用 live data 直接跑完整 E2E（旧基线断言不匹配）。测试必须复制到独立目录；复制时务必包含 `-wal`/`-shm`（`tests/helpers/fixtures.ts` 的 `copyRealDatabase` 已处理）。完整 E2E 必须通过 `QA_LEGACY_DATA_DIR` 指向只读旧基线源（由 `data/backups/pre-migration-v2-20261223-163155.db` + `data/audit-archives/` 重建，见 [development.md](development.md)）。
- `tests/db-migration.test.ts` 的真实数据副本用例已按“live 库可能已迁移且已有使用”改造：从副本推导实时计数，同时校验 297/91/22/2 旧基线、已迁移时无新备份/无重复迁移、legacy 批次追加合并只新增 1 条摘要。不要改回硬编码 31 审计或强制 v2，否则用户正常使用真实库后测试会误报。

## 3. 记录模型（单一来源）

- `shared/record-config.ts` 是以下内容的唯一来源：分配记录/授权码/操作记录的列、筛选、表单字段、详情字段、导出字段、批次明细字段、动作元数据、渲染器键；`GET /api/admin/record-schema` 输出同一份元数据给前端。
- 前端通过 `RecordTable / RecordFilters / SchemaForm / RecordDetail / RecordCell` 按配置渲染；`server/services/export-service.ts` 按 `exportFields` 生成 XLSX；`RecordCell` 是 renderer → 视觉组件单点映射（`RECORD_RENDERERS`）。
- 新增普通字段：先改 `record-config.ts`（列/筛选/表单/详情/导出/查询白名单/搜索路径），复用已有 renderer；只有新视觉类型才改 `RecordCell.vue` 与 `RECORD_RENDERERS` 并登记。不要在视图模板里硬编码字段列表。
- 改字段后跑 `tests/record-config.test.ts`、`tests/records-api.test.ts`、前端 `design-system.test.ts`，并核对页面列/导出列/详情字段一致。

## 4. 导入批次聚合（v3）

- v3 新表：
  - `import_batches`：按业务批次累计（`batch_key`、`source_batch`、`legacy`、`status`、`run_count`、`total_rows`、`valid_count`、`inserted_count`、`skipped_count`、`error_count`、首次/最近导入时间、文件名等）。
  - `import_batch_runs`：每次导入/历史迁移的不可变轨迹；`run_key` 幂等；失败 run 可保留重试；`legacy_audit_log_id` 关联旧审计。
  - `import_batch_rows`：逐行结果（`inserted` / `skipped` / `error`）、原始 Excel 行号、PID/DID、原因/原因码、`record_id`、关联 run/批次。
- 合并键：默认 `batch_key = 'batch:' + sourceBatch.trim()`；同 `sourceBatch` 追加导入合并到同一批次（次数、计数、保留首/末时间）；`batchKey` 可显式隔离同名批次。`runKey` 提供幂等重试（同 key 重复请求返回原结果/失败重放，具体语义见 `import-batch.test.ts`）。
- **每次 run 只写 1 条摘要审计**：`audit_logs(action='imported', entity_type='import_batch', entity_id=batchId, snapshot_json=…)`；不得再逐条写 `imported`。旧 `audit_logs` 行仍保留在主库/归档，但 v2.1.0 已移除原始日志读接口（`/api/admin/logs` 404）；页面只显示聚合批次摘要 + 批次明细。
- 导入服务必须在一个事务内写授权码 + 批次/run/rows + 摘要；任何写入异常回滚，不能出现授权码写成功但批次/摘要有缺失。校验失败的文件不产生授权码写入；失败 run 可用于页面展示错误明细（`errorCount`/error rows）。
- 旧数据回填（`legacy-backfill.ts`）：把旧 `audit_logs WHERE action='imported' AND entity_type!='import_batch'` 镜像到 legacy 批次/run/row（原行不改）；按 `auth_codes.source_batch` 分组，找不到时按日期+消息归组；legacy `runCount=1`；行号/原因“历史导入记录”；回填幂等。真实旧库 22 条 → 2 批次（20261009_0948 2 行；20261015_1225 20 行）。
- 归档 historical imported：**不新建批次表到归档库**；查询时按 `(date, message)` 聚合为只读摘要，可经 `/api/admin/records/logs/archive-import-rows` 懒加载原始行；必须**先按原始归档序 `ROW_NUMBER()` 再过滤/搜索/分页**，保证行号稳定（搜索最后一行仍是 2000）。
- 归档旧库可能缺列/旧结构（如 audit-2026-07），`RecordService.openArchive` 已做列探测与兼容；不要假设归档一定有新列。

## 5. 操作记录查询、导出与归档

- `/api/admin/records/logs`：`audit_logs` 中**非 `imported` 审计** + 每批次一条摘要的 `UNION ALL`；`actions` 筛选（单数 `action` 已移除）、搜索、排序、分页、total 都在 SQL 完成（不先取全量再内存分页）；`pageSize` 只读 camelCase（`page_size` 忽略）。归档列表为 `GET /api/admin/records/log-archives`。
- `imported` 行只来自批次摘要；旧 legacy imported 行不再作为普通审计出现；普通审计的 snapshot 原样返回；归档只读标记 `legacy/archive`。
- 导出：
  - 当前路径：`GET /api/admin/exports/allocations`、`/api/admin/exports/logs` 支持筛选参数，使用 `ExportService` + 同一配置；`GET /api/admin/exports/assigned`（`assigned-auth-codes.xlsx`，全部已分配、10 列）；`GET /api/admin/exports/pid-remarks`（`pid-remarks.json`）；`GET /api/admin/imports/template`（`auth-codes-template.xlsx`）。v2.1.0 已移除旧 `/api/admin/export/*`、`/pids/remarks/export`、`/export/template` 别名。
  - 日志导出按批次摘要一行（13 列），带聚合数值；不导出逐行明细。归档日志不通过 UI 导出（接口 `exports/logs?archive=` 保留能力）。
- 归档生命周期：`AuditArchiveService` 启动检查一次 + 每 24h；按月份写 `data/audit-archives/audit-YYYY-MM.db`；完整校验成功后才删除主库旧记录；失败不改动主库并记录错误。不要为了测试方便关闭归档校验/直接删主库。
- `auth_codes` 分配记录：只展示成功分配；默认 `assigned_at DESC, id DESC`；筛选/排序/分页/facets 由 `RecordService`/repository 提供；`facets.batches` 仅统计已分配且 `source_batch` 非空的记录（无批次的不计入），`facets.pids` 来自全部 PID；以测试与 oracle 为准。

## 5.1 云端产品备注与云端优先（schema v4）

- **表/视图**：`cloud_pid_remarks(pid PK, remark, updated_at)`、`cloud_pid_remarks_meta(id=1, version, last_attempt_at, last_success_at, last_error, item_count, updated_at)`、视图 `effective_pid_remarks(pid, remark, source, updated_at)`。视图 `UNION ALL` 云端行与未被云端覆盖的 `pid_metadata` 行；同一 PID 至多一行。迁移 v4 只新增对象，不改旧表。
- **唯一读取入口**：所有备注展示/搜索/导出都走 `effective_pid_remarks`（云端 > 本地 > 空）——`AuthCodeRepository` 4 处 `pid_remark` 子查询与 `allocationFacets`、`AuditArchiveService.archiveMonth` 写入与实时 `queryLogs`（归档历史保留存档里的 `pid_remark`）、`PidService.list/options/exportRemarks`、`ProductionCounterService.list/get`、`RecordService.liveLogUnion`（归档分支保持存值）。全仓搜索 `pid_metadata` 应只剩迁移、写入与视图定义；**不要新增直接读 `pid_metadata.remark` 的查询**。
- **本地写入只写 `pid_metadata`**：`PidService.updateRemark` 仍 upsert 本地并写本地 `{before,after}` 审计，返回 `{pid,remark,remarkSource,localRemark}`（`remark/remarkSource` 为保存后的有效值/来源；有云端时返回云端值与 `'cloud'`）。`importRemarks` 仍只写本地，仅当被导入 PID 存在云端备注时追加 `cloudOverridden`（数量为被云端覆盖的导入 PID 数）；无云端时保持 `{total,created,updated,unchanged}` 精确结构。`exportRemarks()` 从视图导出（含仅云端 PID、排序 `pid COLLATE NOCASE, pid`），无云端数据时与旧行为一致。云端删除/镜像导入后下一次读取即回退本地或空。
- **拉取服务**（`server/services/device-remarks-pull-service.ts`）：配置 `deviceRemarksPull`（仅 JSON 文件；url 缺失/空禁用；url 绝对 http/https、无空白/query/hash/凭据、去尾 `/` 后以 `/api/device/auth_code/device_remarks/v1` 结尾；token 非空；interval 1–1440 默认 30）。`start()` 启动约 100ms 先拉取一次，之后每 `intervalMinutes`（测试可注入 `initialDelayMs/intervalMs/requestTimeoutMs`）；定时器 `unref()`、`close()` 清理；**normal/mirror 都启用**（不检查 mode）。`GET ${url}/remarks`，Bearer + Accept JSON，默认 30s 超时（0 禁用），流式读取上限 2 MiB、最多 5000 条；严格校验 `{success:true,data:{version(≤128 非空),items:[{pid,remark,updatedAt?}]}}`、PID 经 `normalizePid`、备注 trim 非空 ≤200、重复 PID 失败、`updatedAt` 非字符串失败；任一失败不写部分数据。`updated_at` 取非空 `updatedAt` 否则当前时间。
- **状态与失败语义**：每次尝试先写 `last_attempt_at`；成功在单事务内 `DELETE` 云端表 → 插入 → 更新 meta（`version,last_success_at,last_error=NULL,item_count,updated_at`），空数组同样清空云端表；失败只更新 `last_error,updated_at`，保留云端行/版本/上次成功/数量，错误去掉令牌与 Bearer 片段并截断到 500 字符。`runOnce()` 返回 `ok|busy|disabled|error`；手动与定时共用单飞。状态接口实时读 DB meta（mirror 导入后准确），`nextScheduledAt` 来自内存定时器；未配置时 `url:null`、安全默认值（有历史 meta 时仍如实返回 version/count 等）。
- **接口与前端**：`GET /api/admin/device-remarks/status`、`POST /api/admin/device-remarks/sync`（需 Cookie；未配置 400 `未配置云端备注拉取`、运行中 409 `云端备注拉取正在进行中`、失败 502 `拉取失败：<脱敏>`、成功 `{status,result:{count,version}}`；所有模式注册）。`web/api/deviceRemarksApi.ts` 提供 `status()/sync()`。PID 清单页仅在 `configured:true` 时显示云端状态条（数量/已同步时间/失败原因/“立即拉取”），云端行（`remarkSource==='cloud'`）显示备注 + “云端”徽标且不可本地编辑（桌面/移动端），其余行保持行内编辑；提交后按返回 `remark/remarkSource` 更新行，云端返回与刚保存值不同则 Toast 云端优先并刷新；导入 Toast 在 `cloudOverridden>0` 时追加“N 条由云端备注优先”。样式只在 `web/styles/pages-workbench.css`，tokens/`color-mix()`，不新增 glyph/页面/导航/路由。测试：`tests/device-remarks-{config,pull,priority,ui}.test.ts`。
- **镜像**：导入动态替换全部表，包含 `cloud_pid_remarks`/`cloud_pid_remarks_meta`（状态与数据一致）；v3 旧包在暂存副本升级到 v4 后云端表为空/meta 默认；`mirror-import.test.ts` 有专项用例。拉取与镜像导入互不阻塞：导入后状态读取新 meta，下一次定时/手动拉取按 Casdon 当前数据覆盖。
- **启动顺序注意**：常规模式启动自动归档发生在首次云端拉取调度之前；启动瞬间归档的旧日志按当时本地备注写入 `pid_remark`（历史快照，不改写），之后的实时读取/归档走云端优先。改启动顺序或首次拉取时机时需重新评估该窗口。

## 5.2 数据联动（文件级元数据 + 快照携带 v4 主库）

- 数据上报与镜像本身不新增文件级状态之外的表结构；主库当前为 schema v4（v4 云端备注表/视图随主库快照和镜像导入一起传递，`CORE_TABLES` 不含它们）。新增文件：`auth-data-upload-state.json`（常规模式上报状态/已上传归档，原子写、不含令牌）、`mirror-state.json`（`current` + newest-first、含当前的最新 30 条 `history`）、`mirror-staging/<previewId>/`（默认 30 分钟过期）、`backups/pre-mirror-import-<stamp>.db` 与 `<stamp>-archives/`。它们与 `data/` 一样敏感且必须整体备份，不能放进静态目录。
- 快照/归档均由 `VACUUM INTO` 生成一致单文件（包含 WAL 已提交页）；不要直接复制活库或归档文件。归档独立按内容变化上传（同一月份文件会追加，不能只看是否出现新文件），快照清单 `archiveSet` 固定引用归档版本；上传主库快照包只含 `manifest.json` + `main.db`，归档通过 Casdon `/archives` 单独上传。
- 服务端 422 表示引用的归档资产缺失：上报服务清空本地已上传归档记录、重传当前全部归档并重试快照一次。失败只记录，不阻塞业务、不保存离线历史队列。`DataUploadService` 与 `MirrorService` 为单实例内存状态，不能多进程共享同一 `dataDir`。
- 镜像导入仅在 `deploymentMode: "mirror"`：完整包提前校验哈希/大小/行数/路径安全/`quick_check`/核心表/schema 与全部归档；旧 schema 只在暂存副本迁移到当前版本，高于当前版本拒绝。导入前备份当前主库与归档；随后在当前连接**单事务**复制全部表（列集合须一致，外键检查、行数、`sqlite_sequence` 同步）并替换活跃归档目录与 `mirror-state.json`，失败全部回滚；成功后不重启、不换库文件。不要改成文件级热替换或只清表不换归档。
- 镜像模式不运行自动归档、不上报；导入是整库替换，不做跨供应商/同 PID+DID 合并。`MirrorSnapshotMeta.summary` 取迁移后实际入库统计，`incoming.summary` 取来源包原始统计；`schemaVersion/mainSha256/mainBytes` 记录来源清单值。
- 覆盖测试：`data-link-config` 9、`tar-gzip` 7、`data-upload` 18、`mirror-import` 17（含云端备注表/状态随快照替换、v1/v2/v3→v4 升级）、`mirror-routes` 7、`auth-mode` 14、`device-remarks-{config,pull,priority,ui}` 7/10/9/9；测试只用临时目录、合成数据与假 Casdon 响应，绝不读取真实 `data/` 或真实令牌。

## 6. API 与兼容

- **常规模式下只有冻结设备接口与 `/healthz` 保留兼容承诺**；显式镜像模式不注册设备/ADB/Telnet/PID 分发/计数启停路由，`DistributionService` 服务层也拒绝分配（冻结规则的显式例外；冻结基线中 `distribution-service.ts` 哈希已同步更新，其他片段/依赖不变）。管理端只有当前一套接口；清单/参数/响应见 [docs/api.md](../docs/api.md)；`server/app.ts`、`record-routes.ts` 与 `data-link-routes.ts` 中的当前路由均在登录 hook 保护范围内。**已移除的 `/api/admin/*` 旧路径无路由**：已登录访问 → 404 `{success:false,message:'接口不存在'}`；未登录访问 → 仍先被全局 `/api/admin/*` preHandler 拦截返回 **401**（不是 404，也不会返回旧 payload）。
- **v2.1.0 已移除**：9 条旧管理端路径（`/allocations`、`/logs`、`/log-archives`、`/pids/remarks/export`、`/import/preview`、`/import`、`/export/template|assigned|logs`）、`page_size`、单数 `action`、导入 snake_case 字段、前端旧后端 404 回退。不得以兼容名义加回；替代路径与新约定见 [docs/api.md](../docs/api.md) §1/§6.5。
- 导入只走 `POST /api/admin/imports/preview` 与 `POST /api/admin/imports`，字段只认 camelCase：`sourceBatch/defaultPid/environment/runKey/batchKey/fileName`（`fileName` 缺省/空白回退上传文件名；snake_case 静默忽略，不报 400）；`preview` 只读 `sourceBatch/defaultPid/environment`，不读取 `batchKey/runKey`。
- 云端备注读取：`GET /api/admin/pids` 项新增 `remarkSource` 且 `remark/remarkUpdatedAt` 取有效值/来源时间；`PUT /api/admin/pids/:pid/remark` 返回 `{pid,remark,remarkSource,localRemark}`；`POST /api/admin/pids/remarks/import` 有云端覆盖时追加 `cloudOverridden`（无云端保持旧精确结构）；`GET /api/admin/exports/pid-remarks` 导出生效值（含仅云端 PID）；新增 `GET /api/admin/device-remarks/status`、`POST /api/admin/device-remarks/sync`（§5.1）。
- 导入环境规则集中在 `shared/import-environment.ts`：`environment` 缺省/空为 `prod`（正式环境，PID 不变），`test` 追加 `_test`，`dev` 追加 `_dev`（也接受中文标签；非法值 400 且不建批次）。后缀在 `ExcelService.parse` 对文件 `pid` 与 `defaultPid` 统一生效并重新做 `normalizePid`（≤100 字符），所以 `preview` 去重、`import_batch_rows.pid` 与 `auth_codes.pid` 都必须使用最终 PID；`preview` 响应回显 `environment`。页面切换环境会使旧预览失效并自动重新检查。
- 配置文件 `importEnvironmentEnabled`（默认 `false`）由 `login`/`session` 响应下发给页面；为 `false` 时 `server/app.ts` 在两个导入路由调用 `ExcelService` 前强制使用 `prod`（忽略请求中的 `environment`），页面隐藏环境选择并复位已记忆的测试/开发选择；只有显式设为 `true` 才启用 `test`/`dev`。修改该配置需重启服务生效。
- `/api/admin/session` 返回 `permissions:['*']`；`record-schema` 为标准元数据来源。
- 服务端失败响应信封为 `{success:false,message,errors?:string[]}`（`apiError`/`sendError`；`code`/`details` 是前端 `ApiError` 的内部字段，不在服务端 JSON 中），不要改变既有字段名；列表页分页响应使用 `{items,total,page,pageSize}` 约定。
- 导出/静态文件/下载错误必须可读；`Content-Disposition` 文件名与测试一致。

## 7. 后端测试与验证

```bash
yarn typecheck
node ./node_modules/vitest/vitest.mjs run tests/db-migration.test.ts tests/import-batch.test.ts tests/records-api.test.ts tests/endpoint-contract.test.ts tests/device-api.test.ts tests/admin-api.test.ts
yarn test
node scripts/verify-frozen-endpoints.mjs
```

- 改设备/库存/审计 → 必跑 `device-api`、`endpoint-contract`、`records-api` 等；
- 改导入/批次/导出/旧接口清理 → `import-batch`、`records-api`（14 项，含旧端点 404、别名忽略、imports camelCase）、`excel-import`、E2E `IMP-*`/`LOG-*`（须用 `QA_LEGACY_DATA_DIR` 基线源，见 `development.md`）；
- 改迁移/真实数据 → `db-migration`（副本）与手工在独立副本上 `db:status` → `db:migrate`；**不要直接对真实 `data/` 做破坏性实验**；
- 改云端备注/备注读取 → `device-remarks-config`、`device-remarks-pull`、`device-remarks-priority`、`device-remarks-ui`、`db-migration`、`mirror-import`、`design-system`；全仓搜索 `pid_metadata` 确认没有遗漏的直接读取；不要用真实令牌联调；
- 不要通过放宽断言掩盖失败；失败先定位是产品缺陷还是测试假设/数据变化（历史案例见 `pitfalls.md`）。
