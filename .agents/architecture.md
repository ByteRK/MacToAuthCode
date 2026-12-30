# 架构与代码地图（AI 快速定位）

> 完整技术说明：[docs/architecture.md](../docs/architecture.md)。本页只给改代码时需要立即知道的边界与落点。

## 技术栈与运行形态

- **运行时**：Node.js ≥ 22.5（内置 `node:sqlite`，允许出现 ExperimentalWarning）；ESM（`"type": "module"`）；Yarn 1.22.22；TypeScript strict。
- **后端**：Fastify 5 + `@fastify/cookie` / `formbody` / `multipart` / `static`；`xlsx` 读写工作簿；SQLite 单文件 `data/auth-platform.db`。
- **前端**：Vue 3 `<script setup>` + Vue Router 4 动态路由 + Element Plus 2；Vite 7 构建到 `dist/public/`；`server` 构建到 `dist/server/`。
- **打包**：`tools/build-standalone.mjs`（SEA 单文件可执行 + `public/` + 部署示例 + 包根 `DEPLOYMENT.md`）→ `release/AuthCodePlatform/`；tag workflow 会校验包内 `DEPLOYMENT.md`。
- **单进程、单端口**：管理后台 SPA、`/api/admin/*`、冻结的设备接口与 `/healthz` 同端口；无 Electron、无独立数据库服务。`deploymentMode` 默认 `normal`；`mirror` 是显式本地镜像模式（不注册设备/ADB/Telnet/PID 分发/计数启停路由，不上报、不自动归档），常规模式冻结行为不变。配置 `deviceRemarksPull` 时云端产品备注拉取在 normal/mirror 都启用（未配置不建定时器）。

## 目录职责

```text
server/
  main.ts                  启动、配置、监听端口回退
  app.ts                   Fastify 装配、冻结设备路由/health、鉴权 hook、当前管理路由（含 imports/template）、静态 SPA
  config.ts                CLI/env/JSON/默认值解析与校验
  db/                      database.ts、migrations.ts、legacy-backfill.ts、restore.ts、cli.ts
  domain/                  normalize、time、errors、excel-sheet 等纯规则
  repositories/            auth-code-repository.ts（库存/分配/列表主 SQL）
  services/                distribution、inventory、pid、production-counter、audit、audit-archive、
                           excel、import-batch、record、export、auth、adb、telnet；
                           data-upload-service、mirror-service、tar-gzip、snapshot-utils（数据联动/镜像）；
                           device-remarks-pull-service（云端产品备注拉取/状态）
  routes/                  record-routes.ts（记录/归档/批次/导出路由：records/*、import-batches*、exports/*）；
                           data-link-routes.ts（data-upload/*、mirror/*）；
                           device-remarks-routes.ts（device-remarks/status、device-remarks/sync）
  version.ts               APP_VERSION（写入快照 manifest，需与 package.json 保持同步）
  hardware/adapter.ts      串口/USB 扩展边界（未实现）
  runtime/network.ts       本机可访问地址/端口辅助
shared/
  contracts.ts             前后端 API 契约/类型
  record-config.ts         记录模型唯一配置：列/筛选/表单/详情/导出/动作/渲染器键/批次字段
  data-link.ts             快照清单/归档/上报状态/镜像状态类型与格式版本、大小上限常量
  device-remarks.ts        云端备注拉取设置/状态/结果、PidRemarkSource、更新/导入结果类型与路径/上限常量
web/
  api/                     领域适配器 + client（ApiError、下载、401 事件；无旧后端 404 回退）
  components/              共享组件（RecordTable/RecordFilters/RecordDetail/RecordCell/SchemaForm/
                           AppDialog/AppDrawer/AppPagination/FileDropzone/BatchDetailDrawer/...）
  styles/                  tokens/base/components/element/fontawesome/pages-*.css（样式唯一位置）
  views/                   12 个业务视图（含仅镜像的 SnapshotsView）+ LoginView + NotFoundView
  layouts/AppLayout.vue    壳、导航、移动抽屉、焦点/滚动锁
  composables/             useAutoRefresh、useToast、useMediaQuery
  stores/session.ts        会话/权限元数据
  utils/                   time、mergeRecords、authRedirect、rememberedLogin
  router.ts/navigation.ts  路由与导航（标题/权限/图标键统一）
tests/                     Vitest 30 文件 / 209 用例（单测/接口/迁移/聚合/数据联动/镜像/云端备注）+ tests/e2e 真实浏览器 E2E
scripts/                   冻结接口比对、表单对齐几何检查、文档链接检查
deploy/                    Windows/Linux 服务模板 + DEPLOYMENT.md（最终用户部署指引，随发行包根目录）
```

## 后端分层与边界

- `app.ts` 负责 HTTP 装配与**常规模式冻结设备行为**（不要为改业务动冻结路由/辅助函数）；`deploymentMode: "mirror"` 仅用条件跳过设备、ADB/Telnet、PID 分发开关与计数启停注册，其他管理路由保留。只保留当前一套管理路由（`codes*`、`pids*`、`production-counters*`、`adb/*`、`telnet/*`、`imports/*`、`exports/*`、记录/归档/批次、`data-upload/*`、`mirror/*`）；v2.1.0 移除的 9 条旧管理端路径不注册（404），不得加回。新增记录/导出类接口放 `server/routes/record-routes.ts`，数据联动接口放 `server/routes/data-link-routes.ts`。
- 业务规则在 `services/*`：`DistributionService` 管分配/复用/停止/不足/审计副作用（镜像模式选项为真时在分配前拒绝）；`InventoryService` 管授权码 CRUD/解绑（操作密码）；`PidService` 管备注/分发开关；`ProductionCounterService` 管计数；`ExcelService` / `ImportBatchService` 管检查、导入与批次；`RecordService` 管页面查询/归档；`ExportService` 管导出；`AuditService` / `AuditArchiveService` 管审计与归档；`DataUploadService` 管归档/主库快照上报与状态文件；`MirrorService` 管预览/确认导入/备份/幂等校验；`DeviceRemarksPullService` 管云端备注定时/手动拉取、单飞、响应校验、整表替换与 DB meta 状态；`tar-gzip`/`snapshot-utils` 为共享只在本仓库内的工具。
- SQL 细节集中在 `AuthCodeRepository` 与 `RecordService` / `ImportBatchService`；不要在路由里拼 SQL。
- 数据库连接封装在 `server/db/database.ts`；迁移在 `migrations.ts`；迁移/启动采用 v1–v4 链（v4：`cloud_pid_remarks`、`cloud_pid_remarks_meta`、`effective_pid_remarks` 视图）。新增结构必须新增迁移版本，不改已应用迁移。**备注读取必须走 `effective_pid_remarks`（云端 > 本地 > 空）**，本地写入仍写 `pid_metadata`；`CORE_TABLES` 不加入 v4 新表（旧 v3 镜像快照仍需可预览升级）。
- 所有已注册管理端 API（除 `/api/admin/login`）都受登录 cookie 保护；`/api/admin/session` 返回 `permissions:['*']` 供前端路由守卫/导航过滤；服务端仍强制鉴权。**已移除的 `/api/admin/*` 旧路径没有路由**：已登录访问 → 404 `{success:false,message:'接口不存在'}`；未登录访问 → 仍先被 `/api/admin/*` 全局 preHandler 拦截返回 **401**（不是 404，也不会返回旧 payload）。
- 会话 cookie：`auth_session`，`httpOnly`、`sameSite=strict`、`path=/`；`AuthService.secret` 为进程级随机 → 重启后旧 cookie 失效（预期行为，E2E ERR-04 按此验证）。
- 时间规则：常规存储 UTC 文本；v4 云端备注同步字段/云端 `updated_at` 为 ISO 8601 UTC（与 Casdon 拉取协议一致，状态接口同），`remarkUpdatedAt` 因而可能混合两种 UTC 文本；展示/导出/批次名按服务端显示时区；`web/utils/time.ts` 统一展示；`GET /api/admin/time` 下发时区。
- 外部依赖：ADB 使用宿主 `adb` 命令；Telnet 用原生 socket；无其他后台服务。ADB/Telnet 必须复用 `DistributionService`，失败不得退码。

## 前端分层与数据流

- 视图**不直接** `fetch`、不拼 `/api/...`；统一走 `web/api/*`（返回 `ApiError`，401 发 `auth:expired` → 清会话 → Toast → `/login?redirect=...`）。**没有旧后端 404 回退**：适配器直接请求当前路径（`/imports/*`、`/exports/*`、`/records/*`、`/records/log-archives` 等），任何 404 按普通错误处理；页面初始元数据来自随包 `shared/record-config.ts`，schema 成功后替换（不是旧后端兼容）。
- `shared/record-config.ts` 是记录模型单一来源：`Allocations/Inventory/Logs` 经 `RecordTable / RecordFilters / RecordDetail / SchemaForm / RecordCell` 渲染；`ExportService` 读取同一配置；`GET /api/admin/record-schema` 输出元数据。
- 页面路由按需动态导入；导航/标题/权限在 `web/router.ts` 与 `web/navigation.ts` 保持一致。
- 样式只存在 `web/styles/`；页面/组件无 `<style>`、无内联静态视觉样式；图标统一 `AppIcon` + 本地 FA 子集。UI 约定与陷阱见 [frontend.md](frontend.md) 与 [pitfalls.md](pitfalls.md)。

## 关键流程速查

1. **设备领取**：`app.ts` 冻结路由 → `devicePayload` 解析多编码 → `DistributionService.distribute` → 正常/复用/停止/不足 → 写 `audit_logs` → 兼容响应。
2. **导入**：`/api/admin/imports/preview` 只校验不写 → 确认后 `/api/admin/imports` 在一个事务内写入授权码 + `import_batches`/`runs`/`rows` + 1 条摘要审计；同源批次合并；失败回滚并保留失败 run/结果。只认 camelCase 字段（`sourceBatch/defaultPid/environment/runKey/batchKey/fileName`，`fileName` 缺省回退上传文件名）；`environment` 缺省 `prod`，`test`/`dev` 在解析阶段给最终 PID 追加 `_test`/`_dev`（预览去重、批次行与库存一致）；旧 `/api/admin/import*` 已移除。
3. **操作记录查询**：`RecordService.logs` = `audit_logs`（非 imported 审计）UNION 每批次一行摘要；筛选/排序/分页/总数在 SQL 完成；归档走只读归档库并聚合历史 imported。
4. **归档**：`AuditArchiveService` 启动检查 + 24h 定时；按月复制到 `data/audit-archives/audit-YYYY-MM.db`，校验完整后删除主库旧日志。
5. **迁移**：`Database` 打开时 `runMigrations`：检测版本 → 备份 → 事务应用 → 台账/日志；重复/失败/恢复见 [backend-data.md](backend-data.md)。
6. **数据上报**：常规模式且配置了 URL/token 时，启动后先上报一次再按 5h 默认周期；先 `VACUUM INTO` 归档快照并按内容变化上传，再生成主库快照与固定归档清单上传；手动入口共用单飞锁，状态文件不含 token；422 时清空已上传归档记录并重传重试一次。
7. **镜像导入**：仅镜像模式；`preview` 流式落盘并校验完整包、暂存/迁移副本；`import` 先自动备份当前库与归档，再在当前连接单事务替换全部表并替换活跃归档目录、写 `mirror-state.json`（历史 30 条）；失败回滚，无需重启。v4 起 `cloud_pid_remarks`/`cloud_pid_remarks_meta` 随快照替换；旧 v3 包在暂存副本升级到 v4 后导入。
8. **云端产品备注**：配置 `deviceRemarksPull`（仅 JSON 文件；url 缺失/空禁用；url 须以 `/api/device/auth_code/device_remarks/v1` 结尾；token 仅配置；interval 1–1440 默认 30）后，启动约 100ms 先拉取一次再按周期拉取（normal/mirror 都启用）；`GET ${url}/remarks` Bearer，响应 `{success,data:{version,items}}` 严格校验（2 MiB/5000 条/重复 PID/空备注等），成功单事务整表替换 `cloud_pid_remarks` 并更新 meta（空数组也清空），失败只更新 `last_error`/`updated_at`、保留旧云端值并脱敏；手动/定时共用单飞。所有读取经 `effective_pid_remarks`（AuthCodeRepository、AuditArchiveService（归档历史保留存值）、PidService、ProductionCounterService、RecordService.liveLogUnion）；`updateRemark` 返回有效 `remark/remarkSource/localRemark`，`importRemarks` 仅在有云端覆盖时追加 `cloudOverridden`，`exportRemarks` 导出生效值（含 cloud-only PID）；状态/手动接口 `/api/admin/device-remarks/{status,sync}`（需 Cookie，所有模式注册）。
9. **测试/E2E**：Vitest（30 文件 / 209 用例）覆盖纯规则/接口/迁移/聚合/数据联动/镜像/云端备注；`tests/e2e/` 真实 Chrome 旧套件仍需 `QA_LEGACY_DATA_DIR` 指向只读旧基线源（baseline 套件已退役）；新增页面的浏览器 QA 放 `.qa/tmp/`（忽略），见 [development.md](development.md)。

## 新增代码放哪里（默认约定）

- 新纯规则/校验 → `server/domain/`；新表/迁移 → `server/db/migrations.ts` 新版本；SQL 查询 → repository 或对应 service；新 HTTP 路由 → `server/routes/`（不要碰冻结路由）。
- 新字段/列/筛选/导出/表单优先改 `shared/record-config.ts` 与复用 renderer；只有新视觉类型才改 `RecordCell` 与 `RECORD_RENDERERS`。
- 新页面 → `web/views/` + `router.ts` + `navigation.ts` + 对应 `pages-*.css`；公共交互先看 `web/components/` 是否已有。
- 新配置 → `server/config.ts` 解析 + 校验 + `config.example.json` + docs/operations + `.agents/configuration.md` + 测试。仅配置文件的项：`deploymentMode`、`authDataUpload`（url 空完全禁用；有 url 必须有 token；周期 1..1440 默认 300）与 `deviceRemarksPull`（url 空完全禁用且丢弃 token；url 须以设备备注基础路径结尾；有 url 必须有 token；周期 1..1440 默认 30；normal/mirror 都启用），不要新增 CLI/环境变量覆盖令牌。云端备注契约与读取视图见 [backend-data.md](backend-data.md) 与 [docs/api.md](../docs/api.md) §6.8。
- 发行包/部署 → `tools/build-standalone.mjs` 复制 `deploy/DEPLOYMENT.md` 到包根；tag workflow 校验；改包内容/启动/服务/备份升级步骤同步 `deploy/DEPLOYMENT.md` 与 `docs/operations.md`。
