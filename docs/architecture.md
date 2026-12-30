# 系统架构

> **文档定位**：当前版本（`2.4.0`，含数据上报/本地镜像、云端产品备注、2026-12 页面重构与 v2.1.0 旧接口清理）的运行形态、模块边界、关键请求链路、横切约束与扩展点；不重复部署步骤与逐字段接口清单。
> **适用读者**：接手开发的工程师、评审改动的维护者、需要定位问题的 AI 代理。
> **最后更新**：2026-12-30。与源码/测试冲突时以源码与测试为准；本轮改造历史与取舍见 [页面重构档案](page-redesign/README.md)（含 v2.1.0 后续变更补记），文档入口见 [技术文档总览](README.md)。

## 1. 系统边界与运行形态

- **单进程 HTTP 服务**：Fastify 5 同时提供 `/api/*` 接口与 `publicDir` 静态管理后台；设备接口、管理接口、后台页面**共用同一个监听端口**（默认 `8080`，冲突时顺序上探，见 [operations.md](operations.md)）。
- **持久化**：仅使用 Node 内置 `node:sqlite`（`DatabaseSync`）。默认数据库 `<dataDir>/auth-platform.db`；打开时设置 `journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=30000`（`server/db/database.ts`）。
- **无窗口、无 Electron、无 HTTPS**：产品仅面向可信局域网；只有一个管理员账号，不维护设备白名单；串口/USB 本地分发暂未实现，只保留 `server/hardware/adapter.ts` 的 `HardwareAdapter` 契约。
- **按单进程、单实例部署设计**：启动自动迁移、审计归档定时器与备份恢复流程都假定同一 `dataDir` 只有一个服务持有者。不要多个实例共享同一数据目录；执行 `restore` 前必须停服。
- **三个入口同一套代码**：源码入口 `server/main.ts`；开发用 `yarn dev`（tsx watch），构建后用 `yarn start`（`dist/server/main.js`），独立发行版为 Node SEA 可执行文件（平台相关，见 [operations.md](operations.md)）。
- **接口兼容边界**：只有 `POST/OPTIONS /api/device/authorize` 与 `GET /healthz` 保留兼容承诺；管理端只有当前一套接口（v2.1.0 已移除全部旧管理端兼容接口、旧别名与旧后端 404 回退，见 [api.md §6.5](api.md#65-已移除的旧管理端接口一律-404)）。
- **部署模式**：`deploymentMode` 为 `normal`（默认，完整分发平台）或 `mirror`（本地快照镜像）。镜像模式不注册设备授权/ADB/Telnet/PID 分发开关/生产计数任务启停路由，服务层也拒绝分配，不上报、不自动归档；`/healthz` 与管理员会话保持不变。这是设备接口冻结规则的显式例外，常规模式完全不变。
- **数据联动**：常规模式可把主库快照与变化的归档上报到 Casdon 服务台；镜像模式导入 Casdon 下载的完整 `.tar.gz` 包，自动备份后在当前连接单事务内替换数据并替换活跃归档目录。两仓库只通过版本化快照包契约交换数据，不共享数据库或代码。
- **云端产品备注**：配置 `deviceRemarksPull` 后，服务在启动后先拉取、之后按周期（默认 30 分钟）全量拉取 Casdon 的只读设备备注；normal 与 mirror 模式都启用。所有备注读取统一走 `effective_pid_remarks` 视图（云端 > 本地 > 空），本地编辑/导入仍写 `pid_metadata` 作为兜底。

```text
设备 / 脚本 ──HTTP──▶ POST /api/device/authorize ─┐
管理员浏览器 ─HTTP──▶ 静态后台 + /api/admin/* ────┼─▶ Fastify（server/app.ts）
运维 / 发布 ──CLI──▶ server/db/cli.ts ────────────┘        │
                                                          ├─▶ services ─▶ repositories / SQLite
                                                          ├─▶ data/audit-archives/audit-YYYY-MM.db（只读）
                                                          ├─▶ adb（execFile）/ Telnet（TCP）──▶ 现场设备
                                                          ├─▶ 常规模式：定时/手动 HTTPS 上报（归档 + 主库快照）──▶ Casdon Service
                                                          ├─▶ 定时/手动 GET 设备备注（两种模式）──▶ Casdon Service
                                                          └─▶ 镜像模式：导入完整包 → 暂存校验 → 备份 → 单事务替换本地数据/归档
```

## 2. 目录与模块职责

| 位置 | 职责 |
|---|---|
| `server/main.ts` | 加载配置 → `buildApp` → 端口回退监听 → 打印可访问 URL；失败退出码 1 |
| `server/app.ts` | 装配 Fastify、插件、服务、全部路由、鉴权/设备日志 hook、静态与 SPA 回退；冻结接口源码位于此 |
| `server/config.ts` | 命令行 / 环境变量 / JSON 文件 / 默认值四级配置解析与校验 |
| `server/runtime/network.ts` | `listenWithPortFallback`（仅重试 `EADDRINUSE`/`EACCES`）与 `buildAccessUrls` |
| `server/services/` | 业务编排：`distribution`（设备分配；镜像模式服务层拒绝）、`inventory`（授权码增删改解绑）、`excel`（模板/预览/导入）、`import-batch`（批次台账）、`record`（记录查询）、`export`（配置驱动 XLSX）、`audit`/`audit-archive`（审计与归档）、`pid`、`production-counter`、`adb`、`telnet`、`auth`；数据联动：`data-upload`、`mirror`、`tar-gzip`、`snapshot-utils`；云端产品备注：`device-remarks-pull`；版本常量 `server/version.ts` |
| `server/repositories/auth-code-repository.ts` | `auth_codes` 查询、FIFO 领取、条件更新、分配分面与汇总 |
| `server/routes/record-routes.ts` | 记录/归档/批次/导出路由（含 `records/log-archives`、`exports/assigned`、`exports/pid-remarks`）；在鉴权 hook 之后注册 |
| `server/routes/data-link-routes.ts` | 数据上报状态/手动上报、镜像状态/预览/导入路由；在 `/api/admin/*` 会话 hook 之后注册 |
| `server/routes/device-remarks-routes.ts` | 云端产品备注状态/手动拉取路由；在 `/api/admin/*` 会话 hook 之后注册，normal/mirror 都注册 |
| `server/db/` | `database.ts`（连接与事务）、`migrations.ts`（v1→v4 迁移与台账）、`legacy-backfill.ts`、`restore.ts`、`cli.ts` |
| `server/domain/` | `time.ts`（UTC 存储与显示时区）、`normalize.ts`（MAC/PID）、`errors.ts`（`HttpError`）、`excel-sheet.ts`（修正 xlsx dimension） |
| `server/hardware/adapter.ts` | 串口/USB 等未来本地分发接口占位，当前无实现 |
| `shared/contracts.ts` | 业务与页面 API 的 TypeScript 契约（记录、导入批次、查询参数等） |
| `shared/record-config.ts` | 列/筛选/表单/详情/导出/动作/渲染器键的**唯一来源**，见 [data-and-records.md](data-and-records.md) |
| `shared/data-link.ts` | 快照清单/归档/上报状态/镜像状态类型、格式版本与包大小常量 |
| `shared/device-remarks.ts` | 云端产品备注拉取设置/状态/结果、`PidRemarkSource`、备注更新/导入结果类型与路径/上限常量 |
| `web/` | Vue 3 管理后台：`views/`、`layouts/`、`components/`、`api/`、`composables/`、`stores/`、`router.ts`、`navigation.ts`、`styles/`、`utils/`、`assets/fontawesome/` |
| `tests/`、`tests/e2e/` | Vitest 30 文件 / 209 用例；真实 Chrome E2E（见 [development.md](development.md)） |
| `scripts/` | `verify-frozen-endpoints.mjs`（冻结基线比对）、`verify-form-alignment.mjs`（表单对齐几何回归）、`check-doc-links.mjs`（文档相对链接检查） |
| `tools/build-standalone.mjs`、`deploy/` | Node SEA 独立打包（把 `deploy/DEPLOYMENT.md` 复制到发行包根目录）；Windows 服务、Linux systemd 模板与最终用户部署指引 `deploy/DEPLOYMENT.md` |
| `data/`、`artifacts/`、`.qa/` | 运行数据（敏感、已忽略）；本地验收产物（已忽略、可重生成）；本地 QA 隔离环境（已忽略） |

**依赖方向**：路由/装配 → 服务 → 仓储 → SQLite；服务通过 `AuditService` 写审计；硬件写入服务复用 `DistributionService`。视图不直接访问 `fetch`/`/api/`，只经 `web/api/` 适配层。

## 3. 服务装配与生命周期

1. `server/main.ts` 调 `loadConfig()`；`buildApp(config, database?)` 打开数据库（默认 `new Database(config.databasePath)`，自动迁移）并实例化各服务。
2. Fastify 插件：`@fastify/cookie`、`@fastify/formbody`、`@fastify/multipart`（文件 50 MB 上限）；JSON 请求体上限 50 MB；`'*'` 内容类型解析为字符串（兼容设备非标准 Content-Type）；`application/gzip` 保留原始流给镜像预览接口，由镜像服务按 512 MiB/1 GiB 上限流式落盘与解压。
3. 启动时立即执行一次审计归档 `runArchive()`，之后每 24 小时一次（`unref`）；**镜像模式不创建归档定时器、不执行自动归档**。常规模式且配置了 `authDataUpload` 时启动上报服务（约 100ms 后先执行一次，之后按周期）；配置了 `deviceRemarksPull` 时在 normal/mirror 两种模式都启动云端备注拉取服务（约 100ms 后先拉取一次，之后按 `intervalMinutes`）；`onClose` 清归档、上报与备注拉取定时器并关闭数据库。
4. 注册路由与 hook（顺序要点）：
   - 常规模式注册设备路由 `/api/device/authorize`（POST/OPTIONS）；镜像模式不注册。`/healthz`（GET）两种模式都先注册，**无鉴权、无 admin hook**。
- `/api/admin/login`、`/api/admin/logout` 直接注册。**管理端只有当前一套路由**：`codes*`、`pids*`（含 `pids/remarks/import`）、`production-counters*`、`adb/*`、`telnet/*`、`imports/preview`、`imports`、`imports/template`；v2.1.0 已删除的 9 条旧管理端路径不注册——已登录访问为 404、未登录仍先被全局 preHandler 返回 401（见 [api.md §6.5](api.md#65-已移除的旧管理端接口一律-404)）。
   - `preHandler` 对已注册的 `/api/admin/*` 路由（排除 `/api/admin/login` 前缀）校验 `auth_session` Cookie，失败返回 401 `{success:false,message:'未登录或登录已失效'}`。
   - `registerRecordRoutes(...)` 在鉴权 hook 之后注册，因此全部记录/归档/批次/导出接口共用同一鉴权。
   - 常规模式注册 ADB/Telnet、PID 分发开关与生产计数任务启停；镜像模式不注册这些路由（管理员读接口、库存写入、导入、记录/导出等仍注册）。`registerDataLinkRoutes(...)` 在会话 hook 之后注册，提供上报与镜像接口；`registerDeviceRemarksRoutes(...)` 同样在会话 hook 之后注册，提供云端备注状态与手动拉取（所有模式可用）。
   - 若 `publicDir` 存在，注册静态服务与 SPA 回退：GET 且非 `/api/` 的未匹配路径返回 `index.html`；其余未匹配 API 返回 404 `{success:false,message:'接口不存在'}`。**已移除的 `/api/admin/*` 旧路径**：未登录访问仍先被全局 `preHandler` 返回 401；已登录访问才进入未匹配处理返回 404（不会返回旧 payload）。
5. `main.ts` 调 `listenWithPortFallback(app, host, port)`：对 `EADDRINUSE`/`EACCES` 从请求端口向上逐个尝试，成功后打印应用名与所有可访问 URL（`0.0.0.0`/`::` 时列出 `127.0.0.1` 与本机非 internal IPv4/IPv6）。

**日志默认值**：`Fastify({ logger: config.debug === true })`，默认关闭访问日志；`onSend` 只对 `POST /api/device/authorize` 打印 `[设备授权请求]` 完整请求/响应（含载荷与授权码，需限制终端日志访问）；`--debug`/`AUTH_PLATFORM_DEBUG`/配置文件 `debug` 才启用全部请求日志。

## 4. 关键请求链路

### 4.1 设备授权（冻结）

`POST /api/device/authorize` 由 `app.ts` 内联路由 + `devicePayload`/`parseDeviceText` + `DistributionService.distribute` 完成；详细协议见 [api.md](api.md#2-冻结接口)。

1. **解析**：multipart 字段（文件部分丢弃）与 query 合并；对象 body 与 query 合并（body 覆盖 query）；字符串 body 依次尝试 JSON → `<mac>/<pid>` XML → URL 查询串 → `key: value`/`key=value` 行；仍为空时使用 query。
2. **校验**：`mac`、`pid` 缺失或空串 → 400 对应文案；`normalizeMac`（去 `-`/`:`、转大写、12 位十六进制、输出 `AA:BB:CC:DD:EE:FF`）；`normalizePid`（trim，非空，≤100）。
3. **事务内分配**（`BEGIN IMMEDIATE`）：
   1. `findAssigned(pid, mac)` 命中 → 记 `reused` 审计，返回原记录（`mode:'reused'`），**不再消耗库存、不递增计数**。
   2. `pid_distribution_controls.active === 0` → 记 `distribution_stopped`，409。
   3. `claimNext` 按 `id` 升序取该 PID 第一条 `available` 记录并条件更新为 `assigned`；无库存 → 记 `exhausted`，409。
   4. 成功：`ProductionCounterService.increment(pid)`（仅活动任务 +1）→ 记 `assigned` 审计 → 200（`mode:'assigned'`）。
4. **冻结语义**：复用检查在“分发停止”检查之前，所以已停止的 PID 仍对同一 `PID+MAC` 返回原授权码；新设备才被 409 拒绝。CORS 由 `onSend` 添加到所有 `/api/device/` 响应；`OPTIONS` 返回 204。

### 4.2 管理端请求

- 浏览器先加载静态 SPA；`web/router.ts` 的 `beforeEach` 调 `session.ensure()`（`GET /api/admin/session`）做登录与权限守卫；登录后 `auth_session` Cookie（`httpOnly`、`SameSite=Strict`、`Path=/`）随请求发送。
- `web/api/client.ts` 统一 fetch：自动补 JSON `Content-Type`、把失败归一为 `ApiError`、把 401（登录与会话探测除外）转为 `auth:expired` 事件；下载走 `downloadFile`（blob + `Content-Disposition` 解析）。
- 路由组：认证/时间/总览 → 生产计数 → PID/备注/分发 → 授权码 CRUD → ADB/Telnet → 归档/原始日志 → 导入/导出 → 页面 v2 记录/批次/导出。完整清单见 [api.md](api.md)。

### 4.3 批量导入（预览 → 确认 → 批次台账）

- `POST /api/admin/imports/preview` 只读：解析首个工作表（`expandSheetRange` 修正偏小 dimension）、按 `environment` 给最终 PID 追加后缀、校验、按最终 `PID+DID` 分区，返回总数/可导入/重复/默认批次/`environment`/`existingBatch`；**不写库**；只读 `sourceBatch`/`defaultPid`/`environment` 三个 camelCase 字段。
- `POST /api/admin/imports` 在单个事务里：`runKey` 幂等检查 → 重新分区（防止预览后库存变化）→ 创建或合并批次、写 run → 插入 `auth_codes` 与 `import_batch_rows`（PID 均为按 `environment` 追加后缀后的最终值）→ 写**唯一一条** `audit_logs(action='imported', entity_type='import_batch')` 摘要 → 回填 `run.audit_log_id` → 提交；返回 `batchId/batchKey/runId/runCount/status/...`。字段只认 camelCase（`sourceBatch/defaultPid/environment/runKey/batchKey/fileName`，`fileName` 缺省回退上传文件名）；`environment` 缺省 `prod`，`test`/`dev` 追加 `_test`/`_dev`；旧 `/api/admin/import*` 已移除。
- 失败：事务回滚后**另起事务**记录 failed 批次/run、错误行与 1 条失败摘要，再抛出原错误；记录失败时的异常不掩盖原始错误。
- 批次聚合、回填、行号与事务细节见 [data-and-records.md](data-and-records.md#5-导入与批次聚合)。

### 4.4 操作记录、归档与导出

- `RecordService` 是页面与导出共用的查询层（归档列表走 `GET /api/admin/records/log-archives`）：
  - **实时**：一条 SQL `UNION ALL` 合并“非 `imported` 审计（LEFT JOIN 备注）”与“每个 `import_batches` 一行汇总”；`imported` 的原始 `audit_logs` 行不再直接出现在记录列表；筛选、搜索、排序、分页、`total` 全在 SQLite 内完成。
  - **归档**：只读打开 `audit-<YYYY-MM>.db`；旧 `imported + entity_type='auth_code'` 行按 `(date, message)` 聚合为历史摘要（`archive-import-rows` 懒加载原始行，`ROW_NUMBER()` 先编号后过滤，行号稳定）；新式 `entity_type='import_batch'` 摘要按普通审计行显示。
- 导出 `ExportService` 复用 `RecordService.allAllocations/allLogs` 与 `shared/record-config.ts` 的 `exportFields`，做点路径取值、格式化与显示时区转换，生成 XLSX；当前路径为 `exports/allocations`、`exports/assigned`、`exports/logs`（备注导出为 `exports/pid-remarks` JSON，模板为 `imports/template`）。旧 `/export/*`、`/pids/remarks/export` 路径已移除。
- 前端 `LogsView` 用 `mergeOperationRecordPage` 把 5 秒自动刷新结果按 `key` 就地合并（同批次更新、新批次入顶），不会重复追加行。细节见 [data-and-records.md](data-and-records.md#6-操作记录查询与导出)。

### 4.5 ADB / Telnet 授权写入

- 两者都是**服务端主动外连/执行**：先读设备网卡 MAC（ADB 用 `adb -s <serial> shell cat /sys/class/net/<iface>/address`；Telnet 用交互式 shell 的 `cat`），再调用同一个 `DistributionService.distribute(mac, pid, clientIp)` 完成常规分配；随后替换 `{{pid}}`/`{{did}}`/`{{license}}` 模板，写入设备端绝对路径并 `sync`。
- **分配成功后写入或同步失败不退回授权码**：授权码保持 `assigned`，写 `*_write_failed` 审计并返回带“已分配并保持绑定”的说明；成功写 `*_write_succeeded`。重启设备（ADB `reboot` / Telnet `reboot`）由页面二次确认后调用，不要求操作密码，**不写审计**。
- ADB 依赖宿主机 `PATH` 中的 `adb`（`execFile`，15 秒超时）；Telnet 用 Node `net` 实现最小交互式客户端（处理 IAC 协商/ANSI、常见提示符、无用户名或空凭据直接进 shell），写入用 `base64 -d` 保真并执行 `sync`；审计快照不含密码。两者表单保存在浏览器 `localStorage`（Telnet 含密码）。
- 未来串口/USB 等本地写入的契约在 `server/hardware/adapter.ts`，当前未接入路由。

### 4.6 审计归档

`AuditArchiveService.archive()` 以 UTC 计算 90 天截止时间，按 UTC 月份处理：把主库中 `created_at < cutoff` 的日志按 500 行一批写入 `data/audit-archives/audit-YYYY-MM.db`（`INSERT OR IGNORE`，`UNIQUE(source_id, created_at)`），逐行校验确实写入后，再在事务中删除主库对应行并校验删除数；失败时不删主库。启动时执行一次，之后每 24 小时执行一次；没有独立的手动归档命令（重启可触发检查）。归档查询只读，不做写入；归档库不参与导入批次回填。

### 4.7 数据库迁移与恢复

- `Database` 构造时自动运行 `runMigrations`（可用 `migrate:false` 跳过，仅工具场景）：按 `schema_meta`、实际结构检测与 `schema_migrations` 台账交叉确定版本；有 pending 且库已存在时先 `VACUUM INTO` 备份并 `quick_check`；每个迁移单独事务，失败回滚、记 failed 台账、写 `<dataDir>/migration.log` 后抛 `MigrationError` 中止启动。
- 已应用迁移的 `checksum` 每次打开都校验；篡改、未知版本、版本超前、台账与实际结构矛盾均拒绝启动；`restore` 先验证备份、再备份当前库、原子替换并在校验失败时尝试回滚。
- 细节、CLI 与真实数据状态见 [data-and-records.md](data-and-records.md#7-迁移与恢复) 与 [operations.md](operations.md#4-数据目录迁移与恢复)。

### 4.8 数据上报与归档同步

- 常规模式且 `authDataUpload.url` 非空时启用（`url` 缺失/空串彻底禁用；`url` 非空而缺 token 或周期非法启动报错）。`DataUploadService` 单飞互斥：启动后先执行一次，之后按 `intervalMinutes`（默认 300）执行；手动接口复用同一入口。失败仅更新状态/日志，不阻塞业务。
- 一次上报先枚举 `audit-archives/audit-YYYY-MM.db`，对每个归档用 `VACUUM INTO` 生成一致快照（包含 WAL），计算 `sha256/bytes/rows`；与 `<dataDir>/auth-data-upload-state.json` 比较，只上传内容变化的归档（服务端按数据源+哈希去重）。随后对主库 `VACUUM INTO` 生成一致快照，清单 `archiveSet` 引用本次的归档集合，上传只含 `manifest.json` + `main.db` 的 `.tar.gz`。
- 归档生成与主快照/清单在同一个无 `await` 的同步临界段中产生，避免归档任务交错导致清单与主库不一致。归档文件被移除时从状态与本地上报集合中裁剪。服务端 422（引用归档缺失，可能 Central 数据被重置）时清空本地已上传记录、重传全部归档并重试快照一次。令牌不进入状态文件、状态接口、异常或日志。

### 4.9 本地镜像导入

- 仅 `deploymentMode: "mirror"` 可用。`MirrorService.previewFromStream` 把 Casdon 下载的完整包流式解压到 `<dataDir>/mirror-staging/`：校验路径/大小/条目、清单、主库与每个归档的大小/哈希/行数、全部 SQLite 的 `quick_check`、核心表与 schema 版本；旧 schema（v1/v2/v3）只在暂存副本迁移到当前版本 v4，高于当前版本拒绝。预览默认 30 分钟有效，不触碰当前数据。
- `importPreview` 先对当前本地库 `VACUUM INTO` 安全备份到 `backups/pre-mirror-import-<stamp>.db` 并复制归档目录到 `<stamp>-archives/`；随后在当前数据库连接的单个事务中复制全部表数据（暂存库已迁移到同 schema，外键检查关闭后恢复、核对行数与 `sqlite_sequence`、`PRAGMA foreign_key_check`），并替换活跃 `audit-archives/` 目录、写入 `mirror-state.json`（`current` + 最近 30 次 newest-first 的 `history`）；任一步失败回滚数据库、恢复旧归档与旧状态。成功后不重启，继续沿用当前会话；旧归档不保留在活跃目录。
- 镜像模式不自动归档、不上报；导入是整库数据替换，不做跨供应商合并。预览说明与镜像入口持续提示会清除本地数据。

### 4.10 云端产品备注拉取与云端优先

- 配置：`deviceRemarksPull` 仅在 `config.json` 读取（`url`/`token`/`intervalMinutes`，默认禁用、30 分钟；`url` 须为绝对 http/https 且去掉尾部 `/` 后路径以 `/api/device/auth_code/device_remarks/v1` 结尾，禁止空白/query/hash/凭据；token 仅存于配置对象，不进入数据库、状态接口、日志或错误消息）。`url` 为空/缺失时彻底禁用且不建定时器；`intervalMinutes` 仍校验 1–1440。
- `DeviceRemarksPullService`（`server/services/device-remarks-pull-service.ts`）在启动后约 100ms 先拉取一次，之后按 `intervalMinutes` 定时拉取，定时器 `unref()`、`onClose` 清理；定时与手动共用单飞锁。`GET ${url}/remarks`（Bearer + Accept JSON；默认 30s 超时；响应上限 2 MiB、最多 5000 条）；响应必须是 `{success:true,data:{version,items:[{pid,remark,updatedAt?}]}}`，`pid` 经 `normalizePid`、`remark` 去空白后非空且 ≤200、重复 PID 即失败；任一校验失败都不写部分数据。
- 每次尝试先写 `last_attempt_at`；成功在一个事务内整表替换 `cloud_pid_remarks` 并更新 `cloud_pid_remarks_meta`（`version`、`last_success_at`、`last_error=NULL`、`item_count`、`updated_at`）——空数组也会清空云端表并回退本地；失败只更新 `last_error`/`updated_at`（脱敏、截断），保留旧云端备注与版本。状态接口读取数据库 meta（mirror 导入后立即准确），`nextScheduledAt` 来自内存定时器。
- 迁移 v4 新增 `cloud_pid_remarks`、`cloud_pid_remarks_meta` 与视图 `effective_pid_remarks`（`cloud > local > empty`）。所有备注读取统一走该视图：`AuthCodeRepository`（list/listAllocations/listAllocationPage/listAllocationsForExport 的 `pid_remark` 与 `allocationFacets`）、`AuditArchiveService`（归档写入与实时 `queryLogs`；归档历史保留存值）、`PidService`（list/options/exportRemarks，list 新增 `remarkSource`）、`ProductionCounterService`（list/get）、`RecordService.liveLogUnion`（实时操作记录 join/搜索/返回；归档分支保持存值）。本地写入（`updateRemark`/`importRemarks`）仍只写 `pid_metadata`，永不覆盖云端值。
- 语义细节：`updateRemark` 返回 `{pid,remark,remarkSource,localRemark}`（后两者反映保存后的有效来源）；`importRemarks` 仅在存在云端覆盖时追加 `cloudOverridden`；`exportRemarks` 导出生效值并包含仅云端存在的 PID；`updateRemark` 审计仍记录本地 before/after。云端删除后下一次拉取即回退本地或空。
- 前端：PID 清单页仅在 `configured:true` 时显示云端状态条（云端备注数、已同步时间、失败原因、“立即拉取”），云端行显示备注 + “云端”徽标且不可编辑（桌面与移动端一致），导入提示在 `cloudOverridden > 0` 时追加“N 条由云端备注优先”；适配器 `web/api/deviceRemarksApi.ts`；样式只追加在 `web/styles/pages-workbench.css`（tokens/`color-mix()`）。
- 镜像导入：`CORE_TABLES` 不包含 v4 新表（旧 v3 快照仍可预览并升级）；导入按当前 schema 动态替换全部表，`cloud_pid_remarks` 与 `cloud_pid_remarks_meta` 随快照替换、状态与数据一致。

## 5. 前端架构

| 层次 | 实现与约束 |
|---|---|
| 路由与壳 | Vue Router `createWebHistory`；`LoginView` 与 `AppLayout` 同步加载，业务视图全部 `() => import(...)` 懒加载；`/` 总览、`/production-counters`、`/pids`、`/inventory`、`/import`、`/adb-writer`、`/telnet-writer`、`/allocations`、`/logs`、`/snapshots`（仅镜像）、通配 404；`modes` 元数据守卫在常规模式拒绝 `/snapshots`、镜像模式拒绝 `/adb-writer` 与 `/telnet-writer` |
| 会话 | `web/stores/session.ts` 缓存 `username/permissions/importEnvironmentEnabled/deploymentMode/distributionEnabled`；路由 `meta.permission`、`modes` 与 `navigation.ts` 过滤；单管理员 `permissions:['*']`，服务端仍以 Cookie 校验为最终边界 |
| 登录记忆 | 登录页“记住账号和密码”由 `web/utils/rememberedLogin.ts` 管理：用户显式勾选且登录成功后把账号与密码存入当前浏览器 `localStorage`（键 `auth-platform:remembered-login`），下次进入自动填入并回显勾选；登录失败不写入，取消勾选立即清除。公用设备风险由登录页提示；该便利选项不扩展到操作密码或其它表单 |
| 适配层 | `web/api/*` 按领域拆分（`recordsApi`、`importApi`、`codesApi`、`pidsApi`、`countersApi`、`hardwareApi`、`exportsApi`、`authApi`、`dashboardApi`、`dataUploadApi`、`mirrorApi`、`deviceRemarksApi`）；`client.ts` 统一错误/401/下载；`query.ts` 拼查询串；**直接请求当前路径，无旧后端 404 回退**（`legacyLogToRecord` 等已删除） |
| 元数据与错误态 | 页面以随包 `shared/record-config.ts` 作为初始元数据渲染，`record-schema` 成功后替换；schema 请求失败保留随包元数据（同一份共享配置，不是旧后端兼容回退）；批次/列表失败显示错误与重试，不再回退空列表或旧接口 |
| 数据联动页面 | `OverviewView` 常规模式显示“数据上报”状态与“立即上报”；`SnapshotsView`（`/snapshots`，仅镜像）显示当前快照、导入预览确认、替换警告、历史与跳转；镜像模式隐藏分发入口并在侧栏显示“镜像模式”标记；样式集中在 `web/styles/pages-snapshots.css` |
| 云端备注交互 | `PidManagementView` 在配置后显示云端状态条与“立即拉取”，云端行只读并带“云端”徽标，其他行保留行内编辑/撤销；导入提示说明云端优先条数；云端样式集中在 `web/styles/pages-workbench.css` |
| 记录组件 | `RecordTable`、`RecordFilters`、`SchemaForm`、`RecordDetail`、`RecordCell`、`BatchDetailDrawer` 全部消费 `shared/record-config.ts` 的字段定义；`RecordCell` 集中映射 16 种渲染器 |
| 交互基础 | `AppDialog`/`ConfirmDialog`/`AppDrawer`/`AppPagination`/`StatePanel`/`ToastHost`/`useToast`/`FileDropzone`/`useAutoRefresh`/`useMediaQuery`；视图禁用 `ElMessage(Box)` |
| 样式与图标 | 样式集中在 `web/styles/`（`tokens.css` 为唯一原始视觉值来源，`base/components/element/pages-*/fontawesome.css`）；页面与组件无 `<style>`、无散落视觉值；图标仅本地 FontAwesome 7 Pro 子集（Solid），无 Lucide 或其他图标库；完整规范见 [02-design-system.md](page-redesign/02-design-system.md) |
| 时间 | 后端返回 UTC 文本；`web/utils/time.ts` 从 `/api/admin/time` 取服务端显示时区，`formatDateTime/formatDate/formatTimeOfDay` 是唯一渲染入口 |
| 响应式与主题 | `Porcelain & Pine`；浅/深色跟随 `prefers-color-scheme`、`prefers-reduced-motion`；≤1024px 侧栏变抽屉，≤768px 表格变卡片；`.field-stack` 必须 flex column、`.form-grid`/`.import-fields` 必须 `align-items:start`（D-15 修复，禁止回退 Grid 自动行） |

静态约束由 `tests/design-system.test.ts` 锁定（5 项：图标/子集、样式集中、视图隔离 fetch 与 `/api/` 及 `ElMessage`、键盘搜索/遮罩守卫、表单对齐）；行为与视觉细节见 [page-redesign/01](page-redesign/01-规范与改造清单.md)、[page-redesign/02](page-redesign/02-design-system.md)。

## 6. 横切约束与不变量

- **冻结边界**：`POST/OPTIONS /api/device/authorize` 与 `GET /healthz` 的路径、方法、解析、响应、鉴权、错误码、时序不可变；由 `tests/device-api.test.ts`、`tests/endpoint-contract.test.ts`、`scripts/verify-frozen-endpoints.mjs` 锁定。详见 [.agents/business-rules.md](../.agents/business-rules.md) 与 [api.md](api.md#2-冻结接口)。
- **唯一兼容面**：v2.1.0 起管理端旧接口、旧导出/template 路径、`page_size`、单数 `action` 与导入 snake_case 字段全部移除。旧管理端路径没有路由：**已登录 → 404 `{success:false,message:'接口不存在'}`；未登录 → 仍先被 `/api/admin/*` 全局 preHandler 拦截返回 401**（不会返回旧 payload）。不得以“兼容”为名把旧路由、别名或前端 404 回退加回来；只有冻结设备接口与 `/healthz` 保留兼容承诺。
- **事务与并发**：所有写事务用 `BEGIN IMMEDIATE`；设备分配在同一事务内完成“查已分配 → 查开关 → 领取 → 计数 → 审计”；WAL 与 30 秒 `busy_timeout` 只解决锁等待，不改变单实例假设。
- **时间**：数据库、归档、设备接口与批次时间字段为 UTC 文本 `YYYY-MM-DD HH:MM:SS`；例外是 v4 云端备注的同步字段与云端来源 `updated_at`/`remarkUpdatedAt`，它们使用 ISO 8601 UTC（与 Casdon 拉取数据一致，状态接口同）。显示时区由 `--timezone`/`AUTH_PLATFORM_TIMEZONE`/配置决定（IANA，默认系统时区，空值跟随系统，非法拒绝启动）；页面、终端日志、导出、默认批次名与导出文件名统一使用该时区。
- **鉴权**：单管理员；登录密码与授权码操作密码独立；编辑/解绑/删除由服务端校验 `operationPassword`，不回退登录密码；会话令牌 HMAC-SHA256、8 小时有效，签名密钥为**进程级随机值**，服务重启后旧 Cookie 失效（预期行为）。
- **数据安全**：已应用迁移（v1–v4）与 checksum 不可改，只能新增版本；旧表只增表/回填，不改写；真实 `data/` 是运行数据且随业务使用变化（交付时为 v3，首次以本版本启动后会迁移到 v4；不要写死审计/日志计数），测试只用副本或 `QA_LEGACY_DATA_DIR` 基线源；归档库只读；`data/`、`artifacts/`、`.qa/` 不入 Git。
- **审计优先**：设备分配/复用/拒绝、授权码与 PID 变更、导入批次、ADB/Telnet 写入结果、生产计数启停均写 `audit_logs`；写审计与业务写通常在同一事务内。
- **镜像例外与冻结基线**：常规模式下 `POST/OPTIONS /api/device/authorize` 与 `/healthz` 的冻结契约不变；显式镜像模式不注册分发路由且服务层拒绝分配。`tests/fixtures/frozen-endpoint-baseline.json` 中 `distribution-service.ts` 哈希已随守卫更新，其他冻结片段/依赖不变；`verify-frozen-endpoints.mjs` 必须 `ok:true`，`tests/mirror-routes.test.ts` 覆盖镜像路由禁用与常规兼容。
- **数据上报安全**：数据源令牌仅来自配置，不进状态/日志/错误；上报使用 HTTPS 反向代理或受控私网。镜像导入必须用独立 `dataDir`、建议仅回环监听，不能指向真实供应商数据目录；导入备份、`mirror-state.json` 与上传状态文件按敏感数据保护。
- **云端备注安全**：拉取令牌仅来自 `config.json` 的 `deviceRemarksPull.token`，不写入数据库、状态接口、日志或错误消息；错误会去掉令牌与 `Bearer` 片段并截断。拉取地址建议经 HTTPS 反向代理或受控私网；接口只读，服务端不提供写入 Casdon 的能力。

## 7. 扩展点速查

| 需求 | 落点 | 先读 |
|---|---|---|
| 新增记录列/筛选/表单/详情/导出 | 优先只改 `shared/record-config.ts`；新筛选再改 `RecordService`/仓储白名单 | [data-and-records.md §4](data-and-records.md#4-记录模型单一配置源)、`page-redesign/01` §4/§9 |
| 新增审计动作 | `AUDIT_ACTIONS` 增加标签/色调；调用 `AuditService.record` | `shared/record-config.ts`、`page-redesign/01` §9 |
| 新增管理接口 | 新 service + `server/app.ts`（鉴权 hook 之后）或 `record-routes.ts`；`shared/contracts.ts`；`web/api/` 适配器；**只加当前路径，不恢复旧接口/别名/回退** | [api.md](api.md)、`tests/records-api.test.ts` |
| 新增页面 | `web/navigation.ts` + `web/router.ts` 懒加载 + 视图 + 适配器 + `pages-*.css`；禁止直接 fetch/内联样式 | [.agents/frontend.md](../.agents/frontend.md)、`page-redesign/01` §9 |
| 数据库结构变化 | 新增迁移版本（v5…），不改 v1–v4；更新 `LATEST_SCHEMA_VERSION` 与测试 | [data-and-records.md §9](data-and-records.md#9-迁移与数据变更检查清单)、[.agents/backend-data.md](../.agents/backend-data.md) |
| 云端产品备注 / 拉取配置 | 改 `shared/device-remarks.ts`、`server/config.ts`、`DeviceRemarksPullService`/路由与 `effective_pid_remarks` 读取；保持云端优先、本地兜底与令牌脱敏 | [api.md §6.8](api.md#68-云端产品备注拉取schema-v4)、`tests/device-remarks-{config,pull,priority,ui}.test.ts` |
| 串口/USB 本地分发 | 实现 `HardwareAdapter` 并在服务层接入；**不要**修改冻结设备接口语义 | `server/hardware/adapter.ts` |
| 数据上报 / 归档同步 | 改 `DataUploadService`/`snapshot-utils`/`shared/data-link.ts`；保持归档按内容变化、快照清单固定引用与 422 重传语义 | `docs/api.md` §6.7、`tests/data-upload.test.ts`、`tests/tar-gzip.test.ts` |
| 本地镜像导入 / 镜像模式 | 改 `MirrorService`/路由条件注册/前端模式守卫；不要破坏常规模式冻结接口；所有导入测试用临时目录 | `docs/data-and-records.md`、`tests/mirror-import.test.ts`、`tests/mirror-routes.test.ts`、`tests/auth-mode.test.ts` |
| 配置项 / 部署 | `server/config.ts`、`config.example.json`、`deploy/`、`deploy/DEPLOYMENT.md`、`tools/build-standalone.mjs`、tag workflow（校验发行包内含 `DEPLOYMENT.md`） | [operations.md](operations.md)、[deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md)、[.agents/configuration.md](../.agents/configuration.md) |

## 8. 相关文档与代码入口

| 主题 | 入口 |
|---|---|
| 技术文档总览 / AI 路由 | [docs/README.md](README.md) · [AGENTS.md](../AGENTS.md) · [.agents/README.md](../.agents/README.md) |
| 接口与冻结边界 | [docs/api.md](api.md) · `server/app.ts` · `server/routes/record-routes.ts` · `tests/device-api.test.ts` · `tests/endpoint-contract.test.ts` |
| 数据、迁移、导入聚合 | [docs/data-and-records.md](data-and-records.md) · `server/db/` · `shared/record-config.ts` · `tests/db-migration.test.ts` |
| 云端产品备注 | [api.md §6.8](api.md#68-云端产品备注拉取schema-v4) · `shared/device-remarks.ts` · `server/services/device-remarks-pull-service.ts` · `tests/device-remarks-*.test.ts` |
| 配置、部署、恢复、发版 | [docs/operations.md](operations.md) · `server/config.ts` · `deploy/` · `tools/build-standalone.mjs` |
| 最终用户部署指引（随发行包） | [deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md) · [operations.md](operations.md) |
| 开发、测试、E2E | [docs/development.md](development.md) · `tests/e2e/README.md` · `scripts/` |
| 改造历史与设计规范 | [page-redesign/README.md](page-redesign/README.md)（顶部 v2.1.0 后续变更） · [01-规范与改造清单.md](page-redesign/01-规范与改造清单.md) · [02-design-system.md](page-redesign/02-design-system.md) · [04-使用测试报告.md](page-redesign/04-使用测试报告.md) |
| 开发规则与易错点 | [../.agents/business-rules.md](../.agents/business-rules.md) · [../.agents/frontend.md](../.agents/frontend.md) · [../.agents/backend-data.md](../.agents/backend-data.md) · [../.agents/pitfalls.md](../.agents/pitfalls.md) |
