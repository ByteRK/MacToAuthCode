# 数据模型与记录

> **文档定位**：数据库 v4 的表结构与约束、分配/审计/生产计数等业务不变量、配置驱动的记录模型、导入批次聚合与回填、归档查询、云端备注优先级、迁移/恢复语义，以及当前真实数据快照。
> **适用读者**：改后端、迁移、导入、记录/导出或排查数据问题的维护者与 AI 代理；做运维恢复前先读 [operations.md §4](operations.md#4-数据目录迁移与恢复)。
> **最后更新**：2026-12-30（schema v4：云端产品备注表、`effective_pid_remarks` 视图与云端优先读取）。表结构以 `server/db/migrations.ts` 为准；接口字段以 `shared/contracts.ts`、`shared/device-remarks.ts` 与测试为准；当前接口见 [api.md](api.md)，历史方案与取舍见 [page-redesign/01-规范与改造清单.md](page-redesign/01-规范与改造清单.md)。

## 1. 数据总览

- 主库：`<dataDir>/auth-platform.db`（SQLite，`node:sqlite`，WAL、`foreign_keys=ON`、`busy_timeout=30000`）；备份在 `backups/`；迁移日志 `migration.log`；审计归档在 `audit-archives/audit-YYYY-MM.db`。
- 当前 schema 版本 **v4**（`LATEST_SCHEMA_VERSION = 4`）；共 12 张表：旧 5 表（`auth_codes`、`pid_metadata`、`pid_distribution_controls`、`production_counters`、`audit_logs`）+ `schema_meta` + v3 的 `import_batches`、`import_batch_runs`、`import_batch_rows` + v4 的 `cloud_pid_remarks`、`cloud_pid_remarks_meta` + 台账 `schema_migrations`；另有视图 `effective_pid_remarks`（云端 > 本地 > 空）。
- 常规时间字段以 **UTC 文本 `YYYY-MM-DD HH:MM:SS`** 存储（`CURRENT_TIMESTAMP` 语义）；展示/导出/批次名由显示时区转换（见 [architecture.md §6](architecture.md#6-横切约束与不变量)）。例外：v4 `cloud_pid_remarks.updated_at`（来源 Casdon 的 `updatedAt`）与 `cloud_pid_remarks_meta` 的同步时间使用 ISO 8601 UTC（如 `2026-12-30T10:00:00.000Z`，无更新时间时用拉取时刻），以保持与 Casdon 拉取协议/状态接口一致；其余时间字符串不带时区后缀。
- 所有写操作都在单进程内串行执行；跨表写使用 `BEGIN IMMEDIATE` 事务（`Database.transaction`）。WAL 允许读写并发，但不改变单实例部署假设。

```text
Excel ─▶ import_batches / import_batch_runs / import_batch_rows ─▶ auth_codes ─▶ 设备/ADB/Telnet 分配 ─▶ assigned_* + 生产计数
                                   │                                             │
                                   └──────── 1 条摘要 audit_logs(imported) ──────┴─▶ audit_logs（热，90 天）─▶ audit-archives/audit-YYYY-MM.db（只读）
```

## 2. 表结构

### 2.1 核心表（v1 baseline + v2 列）

| 表 | 列与语义 | 约束 / 索引 |
|---|---|---|
| `auth_codes` | `id`、`pid`、`did`、`license`、`payload_json`（完整载荷）、`source_batch`（可为空）、`status`（`available`/`assigned`）、`assigned_mac`、`assigned_at`、`created_at`、`updated_at` | `UNIQUE(pid, did)`；`status` CHECK；`idx_codes_pid_status(pid,status,id)`、`idx_codes_pid_mac(pid,assigned_mac)` |
| `pid_metadata` | `pid` PK、`remark`（默认 `''`）、`updated_at` | 与 `auth_codes` 独立；可提前导入备注（PID 尚无授权码时也存在） |
| `pid_distribution_controls` | `pid` PK、`active`（`0/1`，默认 1）、`updated_at` | 无行视为允许分发（读取时 `COALESCE(active,1)`）；停止分发只拒绝新分配 |
| `production_counters` | `pid` PK、`count`（≥0）、`active`、`started_at`、`stopped_at`、`updated_at`；v2 新增 `target_count`（>0，默认 1）、`note`（默认 `''`） | 每 PID 至多一个任务；任务取消即删除该行；`idx_production_counters_active(active,pid)` |
| `audit_logs` | `id`、`action`、`entity_type`、`entity_id`、`pid`、`mac`、`did`、`client_ip`、`message`、`snapshot_json`、`created_at` | `idx_audit_created(created_at DESC,id DESC)`；无外键（记录可被删除，审计保留快照） |

关键语义：

- `auth_codes.payload_json` 由 `payload` 对象 + `did` + `license` 合并而来（写入时以后两者为准）；`AuthCodeRecord.payload` 返回解析后的对象。`source_batch` 仅来自导入/新增/编辑入参，可为 `NULL`。
- **同 PID + MAC 复用不是数据库唯一约束**：`findAssigned(pid, assigned_mac)` 在 `BEGIN IMMEDIATE` 事务里先查；`claimNext` 只在 `status='available'` 时按 `id` 升序领取一条并条件更新。并发请求由事务串行化，因此不会把同一库存领两次。
- `auth_codes` 的 `UNIQUE(pid,did)` 只约束同 PID 下 DID 唯一；不同 PID 可以有相同 DID（真实旧库中存在，跨 PID 搜索会返回多条）。
- `production_counters.count` 只在**首次成功分配**（`assigned` 路径）且任务 `active=1` 时 +1；`reused`/`exhausted`/`distribution_stopped` 不计数。达到目标后继续累计（可超出）；`target_count` 1–10,000,000 的整数，`note` 必填且 ≤200 字符、`start` 要求该 PID 在 `auth_codes` 中存在。取消任务会删除行及进度，但审计保留当时的实时数量/目标/备注。
- `pid_distribution_controls` 停止/启动写 `updated` 审计（`entity_type='pid'`），备注修改同样写 `updated`（`entity_type='pid'`）。

### 2.2 审计动作（`audit_logs.action`）

| 动作 | 触发点 | 说明 |
|---|---|---|
| `assigned` / `reused` / `exhausted` / `distribution_stopped` | 设备授权（含 ADB/Telnet 触发的常规分配） | 分别对应首次分配、重复返回、库存不足、分发已停止；均写审计；`mode` 见响应 |
| `created` / `updated` / `deleted` / `unbound` | 授权码新增、编辑（含 PID 备注/分发开关的 `updated`）、删除、解除绑定 | `updated` 也可能 `entity_type='pid'`；删除逐条写审计（含快照） |
| `imported` | 每次导入 run 的**唯一**摘要 | `entity_type='import_batch'`、`entity_id=batchId`；旧逐条 `imported` 行保留但不再新增 |
| `adb_write_succeeded` / `adb_write_failed` | ADB 写入成功/失败（含分配后 push/sync 失败） | 失败时授权码保持已分配；快照含 serial/网卡/路径/输出（失败为 serial/网卡/路径） |
| `telnet_write_succeeded` / `telnet_write_failed` | Telnet 写入成功/失败 | 快照含 host/port/username/网卡/路径，**不含密码** |
| `production_counter_started` / `production_counter_cancelled` | 生产计数启动/取消 | 审计消息与快照带 `count`、`targetCount`、`note` |
| `migrated`、`production_counter_stopped`、`production_counter_reset` | 当前代码不再写入 | 仅保留历史展示标签（`filterable:false`），不出现在动作筛选项 |

`entity_type` 取值：`auth_code`（默认）、`pid`、`import_batch`、`production_counter`。`snapshot_json` 为任意 JSON 快照（新增/编辑/删除/解绑/写入/计数等）；`client_ip` 来自请求 IP（`request.ip`）。

### 2.3 v3 台账表与迁移表

| 表 | 关键列 | 说明 |
|---|---|---|
| `import_batches` | `id`、`batch_key UNIQUE`、`source_batch`、`file_name`（多次 run 的文件名以 `, ` 合并）、`status`（`completed/partial/failed`）、`legacy`、`run_count`、`total_rows`、`valid_count`、`inserted_count`、`skipped_count`、`duplicate_count`、`error_count`、`duration_ms`、`actor`、`client_ip`、`first_imported_at`、`last_imported_at`、`metadata_json`、`created_at`、`updated_at` | 一个业务批次的**累计视图**；`batch_key` 默认 `batch:<sourceBatch.trim()>`，可用 `batchKey` 显式隔离同名批次；`legacy=1` 表示由旧日志回填 |
| `import_batch_runs` | `id`、`batch_id`（FK，`ON DELETE CASCADE`）、`run_key UNIQUE`（nullable）、`file_name`、各计数、`duration_ms`、`audit_log_id`、`legacy_audit_log_id UNIQUE`、`actor`、`client_ip`、`created_at` | 每次导入调用或历史回填的一次**不可变轨迹**；`run_key` 是客户端幂等键 |
| `import_batch_rows` | `id`、`batch_id`/`run_id`（FK，`ON DELETE CASCADE`）、`row_number`、`pid`、`did`、`license`、`outcome`（`inserted/skipped/error`）、`reason_code`、`reason`、`record_id`、`legacy_audit_log_id UNIQUE`、`created_at` | 行级追溯/懒加载；新导入的 `row_number` 是原始 Excel 行号（表头第 1 行，数据从 2 开始），legacy 回填为组内序号 `1..N`；`record_id` 指向插入的授权码 |
| `schema_meta` | `key` PK、`value` | 当前 `schema_version`（v4 为 `4`）；与台账交叉校验 |
| `schema_migrations` | `id`、`version`、`name`、`checksum`、`status`（`running/applied/failed`）、`started_at`、`applied_at`、`duration_ms`、`backup_path`、`error_message`、`details_json` | 唯一部分索引：每个 version 仅一条 `applied`；另按 `(version,id)` 索引；保留失败历史 |

`import_batches` 另有 `(last_imported_at DESC,id DESC)`、`source_batch`、`created_at` 索引；`import_batch_runs` 按 `(batch_id,id)`；`import_batch_rows` 按 `(batch_id,outcome,id)`、`(batch_id,row_number)`、`run_id,id`、`pid`、`did` 建索引。

### 2.4 v4 云端备注表与生效视图

| 对象 | 列/定义 | 说明 |
|---|---|---|
| `cloud_pid_remarks` | `pid TEXT PRIMARY KEY`、`remark TEXT NOT NULL`、`updated_at TEXT NOT NULL` | 云端拉取得到的全量备注；只由 `DeviceRemarksPullService` 在成功拉取时整表替换（`DELETE` + 逐条 `INSERT`，同一事务），本地编辑/导入永不写该表 |
| `cloud_pid_remarks_meta` | `id INTEGER PRIMARY KEY CHECK (id = 1)`、`version`、`last_attempt_at`、`last_success_at`、`last_error`、`item_count INTEGER NOT NULL DEFAULT 0`、`updated_at` | v4 迁移插入固定的 `id=1` 行；记录最近拉取版本/尝试/成功/脱敏错误/条目数。状态接口从该表实时读取（mirror 导入后同样准确） |
| `effective_pid_remarks`（视图） | `pid, remark, source('cloud'\|'local'), updated_at` | `UNION ALL`：`cloud_pid_remarks` 作为 `'cloud'`；`pid_metadata` 中不存在于 `cloud_pid_remarks` 的行作为 `'local'`。同一 PID 至多一行；云端值屏蔽本地值 |

- **云端优先语义**：所有业务读取备注都改为从 `effective_pid_remarks` 取值——`AuthCodeRepository`（`list`/`listAllocations`/`listAllocationPage`/`listAllocationsForExport` 的 `pid_remark` 子查询、`allocationFacets` 的 PID/备注）、`AuditArchiveService`（`archiveMonth` 写入的 `pid_remark` 与实时 `queryLogs`；归档历史使用存档里的 `pid_remark`，不改写）、`PidService`（`list`/`options`/`exportRemarks`；`list` 增加 `remarkSource` 并返回来源 `remarkUpdatedAt`）、`ProductionCounterService`（`list`/`get`）、`RecordService.liveLogUnion`（实时操作记录 join/搜索/返回；归档分支保持存值）。
- **本地写入**：`PidService.updateRemark`/`importRemarks` 仍只写 `pid_metadata`；`updateRemark` 审计快照仍记录本地 `{before,after}`，响应返回保存后的有效值/来源与 `localRemark`；`importRemarks` 仅当被导入 PID 有云端备注时追加 `cloudOverridden`。`exportRemarks()` 导出生效值并包含仅云端维护的 PID；云端删除后下一次拉取（或镜像导入）即回退到本地值或空。
- **资源归属**：`cloud_pid_remarks`/`cloud_pid_remarks_meta` 属于业务快照的一部分（`VACUUM INTO` 与镜像导入都包含）；`CORE_TABLES` 不加入这两张表，旧 v3 包仍能通过核心表校验并在暂存副本升级到 v4（升级后云端表为空且 meta 行为默认值）。
- **启动归档与首次拉取顺序**：常规模式启动时自动归档先于首次云端拉取（首次拉取在服务装配完成后短延迟调度）；若启动瞬间已有超过保留期的日志被归档，这些归档行记录的是当时的本地备注（历史快照语义），后续实时读取与之后的归档使用云端优先值。归档历史不会因云端备注变化而被改写。

## 3. 核心业务不变量与事务

- **设备分配顺序**（`DistributionService.distribute`，事务内）：查已分配 → 查分发开关 → `claimNext` FIFO → 计数 → 审计 → 响应。复用先于停止检查：已停止 PID 的既有 `PID+MAC` 仍返回原记录（`mode:'reused'`）。
- **操作密码**：`InventoryService.update/unbind/delete` 必须先通过 `operationPassword` 校验（`password` 字段），不回退登录密码；`create` 与批量导入不需要操作密码。编辑已分配记录被拒绝（`已分配的授权码不允许编辑，请先解除绑定`）；解绑后恢复 `available`、清空 `assigned_mac/assigned_at`。
- **删除**：`POST /api/admin/codes/delete` 在一次事务内逐条删除传入 ID（不校验 `status`，已分配记录也可删除，分配关系一并删除），每删一条写一条 `deleted` 审计，返回实际删除数；不存在的 ID 跳过。仅“编辑”强制要求先解除绑定。
- **唯一性**：同 PID 下 DID 重复在编辑保存前预检并返回可读错误；库层 `UNIQUE(pid,did)` 冲突由 `apiError/sendError` 统一映射为 409 `同一 PID 下的 DID 不能重复`。
- **事务边界**：分配、授权码增删改/解绑、导入 run、生产计数启动/取消（单语句 + 审计）、PID 分发切换与备注更新各自写审计；审计与业务写共享同一数据库连接。
- **计数**：`increment(pid)` 只更新 `active=1` 的行；取消即删除；没有“暂停/恢复/重置”接口（历史 `production_counter_stopped/reset` 仅为标签）。

## 4. 记录模型（单一配置源）

`shared/record-config.ts` 是页面列、筛选、表单、详情、导出、动作与渲染器键的**唯一来源**，前后端直接引用；`GET /api/admin/record-schema` 输出同一份元数据（`RECORD_SCHEMA_VERSION = 1`），前端 `recordsApi.schema()` 404 时回退本地 `recordSchemaResponse()`。

| 资源 | 页面 | 列 | 筛选 | 表单 | 详情 | 导出 | 其他 |
|---|---|---:|---:|---:|---:|---:|---|
| `allocations` | 分配记录 | 6 | 3（搜索/PID/批次） | — | 10 | 10 | 默认排序 `assignedAt desc`；可选行 |
| `codes` | 授权码管理 | 6 | 3（搜索/状态/PID） | 5 | 8 | 9 | 新增/编辑共用 `formFields`（PID/DID/License/来源批次/完整载荷 JSON） |
| `logs` | 操作记录 + 批次明细 | 6 | 3（搜索/动作多选/归档范围） | — | 9 | 13 | `batchDetailFields` 13、`batchRowColumns` 5、`batchRowFilters` 4 |

- 字段定义：`FieldDef { key,label,path?,renderer?,width?,minWidth?,align?,sortable?,hideOnMobile? }`；`path` 支持点路径（导出如 `batch.insertedCount`）。`filters` 支持 `search/select/multi-select` 与 `optionsSource: pids|batches|actions|archives`。`formFields` 支持 `text/textarea/json/select/number`。`exportFields` 的 `format` 支持 `text/datetime/json/actionLabel/batchStatus/number/duration`。
- **16 种渲染器**（`RECORD_RENDERERS`）：`text`、`mono`、`pid`、`status`、`license`、`mac`、`batch`、`datetime`、`number`、`json`、`action`、`operationSummary`、`batchStatus`、`batchOutcome`、`duration`、`boolean`；由 `web/components/RecordCell.vue` 单点实现，`datetime` 只能经 `web/utils/time.ts`。
- **动作元数据**：`AUDIT_ACTIONS` 18 项（15 个可筛选 + 3 个已下线仅展示），含中文标签与色调；`IMPORT_BATCH_STATUS_LABELS`、`IMPORT_BATCH_OUTCOME_LABELS` 集中管理中文映射。
- **消费方**：`RecordTable`（列/序号/移动卡片）、`RecordFilters`、`SchemaForm`、`RecordDetail`、`RecordCell`、`BatchDetailDrawer`；后端 `ExportService` 读取 `exportFields`；`record-routes.ts` 的排序白名单与查询字段和配置保持一致。**注意**：新增搜索/筛选字段仍需在 `RecordService`/仓储 SQL 中实现；配置本身不会自动扩展服务端查询。
- **扩展**：只加列/详情/导出列 → 改 `record-config.ts` 对应数组；新筛选 → 配置 + 查询服务；新渲染器 → `RecordCell.vue` 分支 + `RECORD_RENDERERS` 登记；新动作 → `AUDIT_ACTIONS` 加项并用 `AuditService.record` 写入；新导出格式 → `ExportFieldDef.format` + `formatExportCell` 分支。当前导出路径为 `/api/admin/exports/*`，旧导出别名已移除（[api.md §4.8](api.md#48-导出当前路径)）。完整示例见 [page-redesign/01 §4、§9](page-redesign/01-规范与改造清单.md)。

## 5. 导入与批次聚合

### 5.1 解析与校验（`ExcelService.parse`）

- 读取第一个工作表；`expandSheetRange` 按真实单元格重算范围（修正第三方 xlsx 偏小的 `<dimension>`，否则会静默丢行）。表头 trim + 小写匹配；必需列 `pid`、`did`、`license`；**仅当文件完全没有 `pid` 列时**才用页面 `defaultPid` 补全（文件有 `pid` 列但某行为空不会回退默认 PID）。
- 导入环境由 `shared/import-environment.ts` 定义：`prod`（默认，正式环境，PID 不变）、`test`（追加 `_test`）、`dev`（追加 `_dev`），也接受对应中文标签。`parse` 在组装每行 PID 时追加环境后缀（`defaultPid` 与文件 `pid` 都适用），再经 `normalizePid` 校验最终 PID 非空且长度 ≤100；因此预览重复判断、库存写入和批次行的 PID 都是最终 PID。配置文件 `importEnvironmentEnabled` 默认为 `false`：app 路由在调用 `ExcelService` 前把环境强制为 `prod`，页面隐藏环境选择并把已记忆的选择复位为正式环境；只有显式设为 `true` 才启用测试/开发选项与后缀。
- 数据行号 = 表内行索引 + 2；`pid` 经环境后缀与 `normalizePid`，`did`/`license` 去首尾空白后必须非空；其余列全部进入自定义 `payload`（字符串 trim）。缺失列、空表、无工作表、任意行校验失败均整份失败，不写入任何授权码。环境值非法在解析前直接 400，不创建失败批次。
- `sourceBatch` 为空时取当前显示时区的 `yyyyMMdd_HHmm`；预览与导入各自计算。管理页面在预览后把生成的 `sourceBatch` 固定下来并随确认提交，保证预览与导入同批；若直接调用 API 且每次都不传 `sourceBatch`，跨分钟重试会生成不同批次名。

### 5.2 预览（只读）

`POST /api/admin/imports/preview` → `ImportPreview { totalRows, validCount, duplicateCount, sourceBatch, batchKey, environment, existingBatch, duplicates[] }`。重复分类（按最终 `PID+DID`，PID 已按环境追加后缀）：已存在且 `available` → `duplicateWith:'available'`/`未分配`；已存在且 `assigned` → `'assigned'`/`已分配`；同一文件内重复 → `'file'`/`导入文件内`。`existingBatch` 是按默认 `batchKey` 查到的现有批次。预览只读 `file`/`sourceBatch`/`defaultPid`/`environment`（camelCase），不创建批次/行/审计；**不读取 `batchKey`/`runKey`**，返回的 `batchKey` 是默认 `batch:<sourceBatch>`（页面未暴露同名隔离开关）。旧 `/api/admin/import/preview` 已移除。

### 5.3 确认导入（单事务）

`POST /api/admin/imports`（multipart：`file` + camelCase 字段 `sourceBatch`/`defaultPid`/`environment`/`runKey`/`batchKey`/`fileName`；**snake_case 静默忽略、不报 400**；`fileName` 缺省或空白时回退上传文件名）。`environment` 缺省为 `prod`；`test`/`dev` 在写入前给每行 PID 追加 `_test`/`_dev`（与预览同一解析规则）。在 `BEGIN IMMEDIATE` 事务内：

1. 若带 `runKey` 且已存在对应 run → 直接返回既有结果（`ok:true`、`status` 为该 run 的计算状态或批次状态），不计库存、不新增行/审计。
2. 重新执行分区（预览后库存可能变化）；重复项记为 skipped，不插入。
3. `createOrMergeRun`：按 `batchKey` 找到/创建批次；新批次 `legacy=0, run_count=1`；已有批次累加各计数、`run_count+1`、`first_imported_at` 取更早、`last_imported_at` 取更晚、`file_name` 追加去重、`actor/client_ip` 用新值（空则保留）、`metadata` 可覆盖；`status` 按累计 `errorCount` 与 `insertedCount` 重算。再插入一条 `import_batch_runs`。
4. 逐条插入 `auth_codes`（`source_batch=effectiveBatch`）并写 `import_batch_rows`（inserted，`record_id` 回填；skipped 带 `duplicate_<available|assigned|file>` 与中文原因）。
5. 写**唯一一条**摘要审计（`recordRunAudit`）：`action='imported'`、`entity_type='import_batch'`、`entity_id=batchId`、`message=导入「<sourceBatch>」新增 <n> · 跳过 <n> · 失败 <n>`、快照含 `{batchId,batchKey,runId,sourceBatch,fileName,totalRows,inserted,skipped,errorCount,durationMs,status}`；回填 `run.audit_log_id` 后提交。
6. 返回 `{ ok:true, totalRows, inserted, skipped, sourceBatch, duplicates, batchId, batchKey, runId, runCount, durationMs, status }`。

批次状态 `batchStatusFor(errorCount, insertedCount)`：`errorCount>0 && insertedCount>0 → partial`；`errorCount>0 && insertedCount=0 → failed`；否则 `completed`。`runCount`/`status` 等是**批次累计值**；摘要消息是该 run 的本次值。

### 5.4 失败记录与幂等

- 解析/校验失败或事务写入失败：原事务回滚（不保留半成品授权码）；随后**另起事务** `recordFailure`：按 `batchKey` 合并/创建 failed run（`inserted=0`, `errorCount=行数`, `error_rows` 来自校验明细或失败行；无明细时写一条 `import_error`，行号 0），写 1 条失败摘要审计；记录失败时的异常只打印、不掩盖原错误。若 `runKey` 已存在则不再记录。原错误继续抛给客户端（`{success:false,message,errors?}`）。
- 重试带同一 `runKey` 且对应旧 run 是失败 run：返回失败结果（`ok:true,status:'failed'`，不插入重试文件），客户端应换新 `runKey` 再提交；新 `runKey` 会在同一批次追加新的 run（批次状态随累计重算，可能变为 `partial`）。`runKey` 只在 run 级唯一，不限制同一文件多次导入。
- 结果字段：`ImportResult` 保留 `ok/totalRows/inserted/skipped/sourceBatch/duplicates`，并含 `batchId/batchKey/runId/runCount/durationMs/status`；`ExcelService` 只保留预览、导入、模板（`GET /api/admin/imports/template`），旧 `exportAssigned/exportLogs` 方法与旧 `/api/admin/import*`、`/api/admin/export/*` 路径均已移除。

### 5.5 旧日志回填（v3）

`backfillLegacyImportLogs(db)` 在 v3 迁移事务内执行：只读 `audit_logs WHERE action='imported' AND COALESCE(entity_type,'auth_code') <> 'import_batch'`，按 `created_at,id` 排序；关联 `auth_codes`（`entity_id`）取 `source_batch/license`。分组键：有 `source_batch` → `batch:<source_batch>`；找不到时 `legacy:<date>:<sha1(message) 前 12 位>`，标签取 `日期 + 原始消息`。每组生成**一个 legacy 批次 + 一个 legacy run + 每条日志一行**（`outcome='inserted'`、`reason_code='legacy_import'`、`reason='历史导入记录'`、`legacy_audit_log_id`、`record_id`），`legacy=1`、`run_key=NULL`、时间为原日志时间；`legacy_audit_log_id UNIQUE` 保证重复调用/中断重试不重复。**不写 `audit_logs`、不修改/删除旧表**，原 22 条逐条 `imported` 审计保留。真实回填：2 个批次（`batch:20261009_0948` 2 行、`batch:20261015_1225` 20 行）、2 runs、22 rows；之后对同一 `sourceBatch` 再导入会合并进该 legacy 批次（`run_count+1`，`legacy` 仍为 1）。

### 5.6 归档库聚合与原始行懒加载

- 旧归档库（如 `audit-2026-08.db`，4,309 行）只读：`action='imported'` 且 `entity_type='auth_code'`（或缺失 entity_type 的旧 schema）的行按 `(substr(created_at,1,10), message)` 聚合为历史摘要（实际 2,001 条 → 2 条：CIOT 2,000 + Excel 1）；其余行正常展示，新式 `entity_type='import_batch'` 摘要不参与聚合。聚合后 4,309 → 2,310（2,308 普通 + 2 摘要）。
- 归档历史摘要没有物理批次行：`batch.id=0`、`legacy=true`、`runCount=1`、`archiveFile/archiveDate/archiveMessage` 标识来源，`key='archive:<file>:import:<date>:<message>'`；`totalRows/insertedCount=count`。因为 `runCount=1`，前端不对 legacy 显示“合并 N 次”。
- `GET /api/admin/records/logs/archive-import-rows` 按 `archive,date,message` 懒加载原始行：先对归档原始顺序做 `ROW_NUMBER() OVER (ORDER BY source_id, id)`，再按 `pid/did` 搜索过滤，保证**搜索后行号仍是原始批次位置**（如搜到第 2,000 行仍显示 2000）；返回 `outcome:'inserted'`、`reasonCode:'legacy_archive'`；默认每页 20、最大 200。归档 SQL 对缺列旧 schema 有回退（缺 `entity_type/source_id/pid_remark/snapshot_json` 等仍可读）。归档文件绝不写入。

## 6. 操作记录查询与导出

- **实时日志** `GET /api/admin/records/logs`：`UNION ALL` = 非 `imported` 审计（`LEFT JOIN effective_pid_remarks` 带出生效备注）+ 每个 `import_batches` 的 1 行汇总（`key='batch:<id>'`、`action='imported'`、`created_at=COALESCE(last_imported_at,created_at)`、`batch` 带累计统计）。`imported` 的原始 `audit_logs` 行永远不直接出现在实时列表；**没有查询原始日志列表的接口**（旧 `/api/admin/logs` 已移除）。归档列表由 `GET /api/admin/records/log-archives` 提供（`{items:[{file,label,count,oldestAt,newestAt}]}`）；归档行继续使用归档时保存的 `pid_remark`，不随云端/本地后续变化而改写。
- 筛选语义：`actions`（逗号或重复参数，`all` 或空=全部；**单数 `action` 已移除、传了视为未过滤**）；选中项含 `imported` 才并入批次分支，不含则只返回匹配的普通审计；搜索覆盖审计的 `pid/mac/did/message/备注` 与批次的 `source_batch/file_name/actor` 及明细的 `pid/did`；`archive` 切到归档；`sortDir=asc|desc`（默认 desc）；`page` 默认 1，`pageSize` 默认 20、最大 100（只读 `pageSize`，`page_size` 忽略）。排序 `created_at, sort_id, key` 同向，`total` 由同一 UNION 计算；返回 `OperationRecordPage { items,total,page,pageSize,refreshedAt }`。`sortBy` 不参与日志排序（传了也会被忽略，非法 `sortDir` 返回 400）。
- `OperationRecord`：`key/numericId/kind(audit|import_batch)/action/entityType/entityId/createdAt/pid/pidRemark/mac/did/clientIp/message/sourceBatch/snapshotJson/batch?`；批次行的 `message` 由累计统计生成。
- **归档日志**：`archive=audit-YYYY-MM.db` 时只读打开归档；普通行按 `actions/search/sortDir` 过滤分页；`imported` 旧行按上述 `(date,message)` 聚合。归档中的 `imported` 摘要 `kind='import_batch'`，普通行 `kind='audit'`；`archive-import-rows` 负责懒加载明细。归档只读，页面禁用导出与自动刷新，但后端 `exports/logs?archive=...` 支持导出。
- **批次详情**：`GET /api/admin/import-batches`（分页/搜索/状态筛选；按 `COALESCE(last_imported_at,created_at) DESC,id DESC`）、`/:id`（`{batch,runs}`，runs 按 id 升序）、`/:id/rows`（`page/pageSize/outcome/search`，按 `run_id`、`id` 升序；默认 50、最大 200）。列表不包含行明细，按需加载。
- **导出**：`ExportService` 用与页面相同的筛选（分配：`search/pid/sourceBatch/sortBy/sortDir/ids`；日志：`search/actions/sortDir/archive`），不分页；字段/表头/格式化只来自 `exportFields`；时间转显示时区；文件名 `allocations-<yyyyMMdd_HHmm>.xlsx`、`logs-<yyyyMMdd_HHmm>.xlsx`；当前另外三个下载：`GET /api/admin/exports/assigned`（`assigned-auth-codes.xlsx`，全部已分配、10 列）、`GET /api/admin/exports/pid-remarks`（`pid-remarks.json`）、`GET /api/admin/imports/template`（`auth-codes-template.xlsx`）。旧 `/api/admin/export/*`、`/api/admin/pids/remarks/export` 已移除；读取旧日志原始行的接口也不再保留。
- **前端合并**：`web/utils/mergeRecords.ts` 的 `mergeOperationRecordPage` 按 `key` 更新同批次累计值、把第 1 页新行按排序插入顶部、保持页大小与边界；`tests/merge-records.test.ts` 锁定。

## 7. 迁移与恢复

- **版本链**：v1 `baseline`（5 核心表 + `schema_meta`）→ v2 `production-counter-columns`（按需 `ALTER TABLE production_counters ADD target_count/note`）→ v3 `import-ledger`（3 张台账表 + 回填）→ v4 `cloud-pid-remarks`（`cloud_pid_remarks`、`cloud_pid_remarks_meta`、`effective_pid_remarks` 视图与 meta 默认行）。`checksum = sha256("version|name|revision|sql")`；`V1_REVISION` 等 revision 常量也参与校验。`LATEST_SCHEMA_VERSION=4`。
- **版本识别**：`detectSchemaVersion` 按核心表/列/台账表/云端备注表与视图判断实际结构（0/1/2/3/4）；`schema_meta.schema_version`、检测结果与 `schema_migrations` 已应用最大版本交叉确定 `effectiveVersion`。版本超前、台账版本高于实际结构、台账含未知版本或已应用 checksum 不一致 → 拒绝打开；无 `schema_meta` 的早期结构会补 `schema_meta` 与台账基线（`seeded:true`）。
- **备份**：仅当库已存在核心表且有 pending 时创建 `backups/pre-migration-v{from}-{UTC yyyyMMdd-HHmmss}.db`（`VACUUM INTO` + 文件非空 + `PRAGMA quick_check=ok` + 至少一张表）；同名加 `-1` 后缀。备份失败 → 仅写 failed 台账 + `migration.log` ERROR + 抛 `MigrationError`，**不执行 pending 迁移的 DDL/DML**（`schema_migrations` 台账本身会被创建/补写以记录失败）。
- **执行**：每个版本先插入 `running` 台账行，再开独立 `BEGIN IMMEDIATE` 事务：执行 `up` → 写 `applied`（checksum、耗时）→ 更新 `schema_meta` → `COMMIT`；失败则 `ROLLBACK`，把该台账行更新为 `failed`（错误/耗时），追加 `migration.log` ERROR，抛 `MigrationError`。崩溃遗留的 `running` 行在下次拿写锁后标为 failed；并发进程已应用同版本时跳过。重复执行幂等（`IF NOT EXISTS` + 回填去重 + 已应用行跳过）。
- **CLI**：`yarn db:status`（只读，不迁移不建文件）、`yarn db:migrate`、`yarn db:restore <backup> --force`；`--db/--data-dir/--json`。**CLI 不读 `config.json`**，自定义数据目录需显式传入。详见 [operations.md §4](operations.md#4-数据目录迁移与恢复)。
- **恢复**（`server/db/restore.ts`）：校验备份（存在/非空/可打开/`quick_check`/含 `auth_codes`/版本 ≤4）→ 目标存在且 `-wal` 非空且无 `--force` 则拒绝 → 对当前库 `VACUUM INTO backups/pre-restore-{UTC}.db` 并校验 → 复制备份到临时文件、清 `-wal/-shm`、rename 覆盖（Windows 必要时先删后改名）→ 再次校验；校验失败尝试用安全快照回滚并报错。恢复 v2/v3 等旧备份后，下次启动自动重新迁移到 v4（v3→v4 备份为 `pre-migration-v3-*.db`）。**恢复前必须停服**。
- **失败/恢复语义**：迁移失败时旧结构/数据保持不变（DDL/DML 在 SQLite 事务中回滚）；备份失败不执行迁移；`failed` 台账保留用于审计；重试成功会追加新的 `applied` 行。测试覆盖见 `tests/db-migration.test.ts`（11 项：v2→v4、v3→v4（保留旧数据、新表/视图/meta 行与视图语义）、checksum 篡改、失败回滚+重试、备份失败、fresh 链、无 `schema_meta`、真实数据副本（按源版本 v2/v3/v4 自适应升级）、结构修复、CLI restore）。

## 8. 当前真实数据快照（2026-12-24）

真实 `data/` 已迁移 v3 且**仍在被业务使用，计数会持续变化**；不要把下表当作固定值。下表是 **2026-12-24 00:50:53（Asia/Shanghai）** 的只读快照（`artifacts/live-data-state.json`；本地验收产物），此后最新观测 `audit_logs=35`（操作员曾测试生产计数、分发开关等；以只读查询为准）：

| 表/项 | 值 | 说明 |
|---|---:|---|
| `auth_codes` | 297 | 旧基线保留（可分配 206 / 已分配 91） |
| `audit_logs` | 33 → 最新观测 35 | 00:50 为 31 + 2 条计数审计；后续业务使用继续增加；旧 22 条 `imported` 原行仍在 |
| `pid_metadata` / `pid_distribution_controls` | 3 / 3 | 旧基线保留 |
| `production_counters` | 0 | 测试任务已取消删除 |
| `import_batches` / `runs` / `rows` | 2 / 2 / 22 | 2 个 legacy 批次（20 + 2 行） |
| schema | v3 | 00:31:55 首次启动自动迁移；迁移前备份 `data/backups/pre-migration-v2-20261223-163155.db`（241,664 B）；`data/migration.log` |
| 归档 | 4,309 → 2,310（查询层） | `data/audit-archives/audit-2026-08.db` 原文件未修改；2,001 条旧 imported → 2 摘要 |

00:50 快照中的两条新增审计（UTC）：`production_counter_started` @ `2026-12-23 16:43:14`、`production_counter_cancelled` @ `2026-12-23 16:44:01`，PID `123456`、目标 100、备注“测试”。**真实 `data/` 是运行数据**：不要删除/重置/覆盖；测试只用临时副本（`tests/db-migration.test.ts` 的真实数据用例会先复制再断言、并比对原始文件哈希）。完整 E2E 不再直接用 live data：使用 `QA_LEGACY_DATA_DIR` 指向由 `data/backups/pre-migration-v2-20261223-163155.db` + `data/audit-archives/` 重建的只读基线源（旧基线 297 授权码 / 31 审计 / 22 imported / 2 legacy 批次 / logs 11 / 归档 2310 均保留）；复跑前读 [development.md §5.5](development.md#55-当前-e2e-基线与-qa_legacy_data_dir必读)。本版本首次以真实 `data/` 启动时会自动把交付时的 v3 升级到 v4（先以 `VACUUM INTO` 备份为 `data/backups/pre-migration-v3-*.db`，新建的云端备注表为空、不会改动旧表数据）；真实数据用例会按源版本自适应断言升级结果。

## 9. 迁移与数据变更检查清单

1. **新增迁移**：在 `MIGRATIONS` 追加 `version: LATEST_SCHEMA_VERSION + 1` 的新版本并提升 `LATEST_SCHEMA_VERSION`；用新 revision 常量，**不要改 v1–v4 的 SQL/逻辑/checksum**（已应用的会校验失败）。只做增量建表/索引或回填新表，不改写旧表数据；`CORE_TABLES` 只在所有受支持快照都必须具备时才加表（v4 新表故意未加入，以兼容 v3 快照预览升级）。
2. **测试**：在 `tests/db-migration.test.ts` 补 fresh 链、旧库升级（含无 `schema_meta`）、重复打开幂等、失败注入回滚、checksum 篡改、备份失败、恢复/回滚用例；**不要**直接改真实 `data/`，用副本或临时库。
3. **验证**：`yarn typecheck`、`yarn test`、`yarn build`；涉及真实数据的用例会复制 `data/`；`yarn db:status` 检查当前库（只读）。
4. **记录/导入变更**：`shared/record-config.ts` 与 `RecordService`/仓储/导出字段需同步；新动作进 `AUDIT_ACTIONS`；不要重新逐条写 `imported` 审计；归档只读、新结构只影响未来归档。
5. **文档**：更新本文件、[api.md](api.md)、`page-redesign` 仅在需要补记历史时追加；`.agents/backend-data.md` 同步规则；迁移前备份与恢复步骤见 [operations.md](operations.md)；旧接口/旧别名/404 回退不得恢复。

## 10. 数据联动与本地镜像

> 数据联动本身不新增表结构；主库当前为 schema v4（v4 由云端产品备注引入，见 §2.4）。上报状态、镜像状态等元数据在文件系统中。部署模式与上报配置见 [operations.md](operations.md)，接口见 [api.md](api.md) §6.7–§6.8。

### 10.1 快照与归档

- 常规模式每次上报使用 `VACUUM INTO` 生成一致单文件快照（包含 WAL 已提交页），绝不直接复制运行中的主库或归档文件。主库快照包含主库全部 12 张表与 `effective_pid_remarks` 视图（清单 `schemaVersion` 记为 4，Casdon `auth_data` 接受任意正版本）；归档文件单独以内容版本上传，清单中的 `archiveSet` 固定引用当时版本，后续归档追加不会改变旧快照。
- 月度归档库由 `AuditArchiveService.archive()` 在启动/每 24h 触发：同一月份文件会随每天日志跨过 90 天阈值而继续追加，且自身使用 WAL。因此“归档变化”按 `VACUUM INTO` 后的数据库内容哈希判断，不是只看是否新增文件。一次上报最多同步每个变化归档一次；未变化归档不发网络请求。
- 本地上报状态在 `<dataDir>/auth-data-upload-state.json`（原子写，仅含最近时间、最近错误/快照 ID 与已上传归档的 `sha256/bytes/rows`，不含令牌）。服务端按“数据源 + 归档哈希”去重；若快照上传返回 422（引用归档缺失），上报服务清空已上传归档记录、重传全部当前归档并重试快照一次。不保存离线历史队列。

### 10.2 镜像导入的数据语义

- 仅 `deploymentMode: "mirror"` 可用。镜像完整包包含 `manifest.json`、`main.db` 与清单引用的全部 `archives/audit-YYYY-MM.db`。预览校验所有文件哈希/大小/行数、路径安全、`quick_check`、主库核心表与 schema；旧 schema（v1/v2/v3）只在暂存副本经现有迁移链升级到 v4 后导入（v3 包升级后云端备注表为空、meta 为默认行），来源版本高于 v4 的包拒绝。
- 实际导入前自动安全备份：当前主库 `VACUUM INTO` 到 `<dataDir>/backups/pre-mirror-import-<stamp>.db`；当前 `audit-archives/` 完整复制到 `<dataDir>/backups/pre-mirror-import-<stamp>-archives/`。备份失败即中止，当前数据不变。
- 数据替换在同一 SQLite 连接的单个事务内进行：暂存库已与当前库表/列集合一致；关闭外键检查、删除当前所有表数据、逐表复制（含迁移台账、`cloud_pid_remarks`、`cloud_pid_remarks_meta` 等实际全部表与 `sqlite_sequence`；视图 `effective_pid_remarks` 不参与替换、保持存在），核对每表行数与 `PRAGMA foreign_key_check` 后提交。`cloud_pid_remarks` 与 `cloud_pid_remarks_meta` 随快照替换，因此导入后的云端备注与同步状态（版本/数量/时间/错误）均与快照一致，`/api/admin/device-remarks/status` 立即反映。任一步失败回滚，旧归档目录与 `mirror-state.json` 同步恢复。成功后外键检查重新开启，导入不重启服务、不替换运行中的数据库文件。
- 活跃归档目录只保留当前快照的归档（`VACUUM INTO` 规范化后的干净单文件，不含旧文件或 `-wal/-shm`）；旧归档只存在于安全备份。镜像模式不启动自动归档定时器，避免本地数据漂移。
- 本地导入状态/历史保存在 `<dataDir>/mirror-state.json`：`{current, history}`；`history` 按导入时间倒序、包含当前快照，最多 30 条。`MirrorSnapshotMeta` 的 `schemaVersion/mainSha256/mainBytes` 记录来源清单值，`summary` 按实际入库（迁移后）状态计算；`incoming.summary` 则按原始包内容计算（旧 schema 无 `import_batches` 时为 0）。
- 预览暂存在 `<dataDir>/mirror-staging/<previewId>/`（默认 30 分钟过期，过期/成功后清理）；所有替换校验都在暂存与备份完成后才进入提交窗口。镜像中是整库替换，不是按 PID/DID 或供应商合并。

### 10.3 测试与边界

- 数据联动测试：`tests/data-upload.test.ts`（18 项）、`tests/tar-gzip.test.ts`（7 项）、`tests/data-link-config.test.ts`（9 项）、`tests/mirror-import.test.ts`（17 项，含云端备注表/状态随镜像替换、v1/v2/v3 升级到 v4）、`tests/mirror-routes.test.ts`（7 项）与 `tests/auth-mode.test.ts`（14 项）；云端备注：`tests/device-remarks-config.test.ts`（7 项）、`device-remarks-pull.test.ts`（10 项）、`device-remarks-priority.test.ts`（9 项）、`device-remarks-ui.test.ts`（9 项）。全部使用临时目录与合成数据库，不触碰真实 `data/`。
- 镜像模式只支持单进程、单数据目录；不要在正常模式与镜像模式之间复用同一 `dataDir`，也不要把真实供应商数据目录作为镜像目录。

## 11. 相关文档与代码入口

| 主题 | 入口 |
|---|---|
| 文档总览 / AI 路由 | [docs/README.md](README.md) · [AGENTS.md](../AGENTS.md) · [.agents/backend-data.md](../.agents/backend-data.md) |
| 表结构与迁移 | `server/db/migrations.ts` · `server/db/legacy-backfill.ts` · `server/db/restore.ts` · `server/db/cli.ts` · `tests/db-migration.test.ts` |
| 分配 / 导入 / 记录 / 导出 | `server/services/distribution-service.ts` · `server/services/excel-service.ts` · `server/services/import-batch-service.ts` · `server/services/record-service.ts` · `server/services/export-service.ts` |
| 记录配置与契约 | `shared/record-config.ts` · `shared/contracts.ts` · `web/components/RecordCell.vue` · `tests/record-config.test.ts` |
| 接口与解析细节 | [api.md](api.md) · `server/app.ts` · `server/routes/record-routes.ts` |
| 云端产品备注 | [api.md §6.8](api.md#68-云端产品备注拉取schema-v4) · `server/services/device-remarks-pull-service.ts` · `server/routes/device-remarks-routes.ts` · `tests/device-remarks-*.test.ts` · `tests/device-remarks-priority.test.ts` |
| 迁移历史与验收 | [page-redesign/01-规范与改造清单.md](page-redesign/01-规范与改造清单.md)（§4–§6）· [page-redesign/04-使用测试报告.md](page-redesign/04-使用测试报告.md)（§3.2/§3.3） |
| 运维恢复与当前状态 | [operations.md](operations.md) · [development.md](development.md) |
| 最终用户部署指引（随发行包） | [../deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md) |
