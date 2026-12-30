# 接口参考

> **文档定位**：当前版本（`2.4.0`）的 HTTP 接口：**唯一保留兼容承诺**的冻结设备/健康接口，以及当前唯一一套管理端接口（会话、总览、PID/授权码/计数/ADB/Telnet、记录/批次/归档、导入、导出、数据上报与镜像导入、云端产品备注拉取）。v2.1.0 已移除全部旧管理端兼容接口、旧别名与前端 404 回退。
> **适用读者**：设备固件/脚本调用方、前端与后端开发者、编写集成/回归测试的维护者与 AI 代理。
> **最后更新**：2026-12-30。参数、字段与错误码以 `server/app.ts`、`server/routes/record-routes.ts`、`server/routes/device-remarks-routes.ts`、`shared/contracts.ts`、`shared/record-config.ts`、`shared/device-remarks.ts` 和测试为准；v2.1.0 之前的旧接口只存在于 [page-redesign/](page-redesign/README.md) 历史档案。

## 1. 总览与约定

| 项 | 约定 |
|---|---|
| Base URL | `http://<host>:<实际端口>`；管理后台、静态资源、设备接口共用端口 |
| 响应包络 | 成功 `{success:true,data:...}`（少数接口无 `data`）；失败 `{success:false,message,errors?:string[]}` |
| 内容类型 | 管理 JSON 接口用 `application/json`；导入为 `multipart/form-data`；导出为 XLSX 或 JSON 附件；错误为 JSON |
| 鉴权 | 除冻结接口与 `/api/admin/login`、`/api/admin/logout` 外，`/api/admin/*` 需 `auth_session` Cookie；设备接口与 `/healthz` 在常规模式**无鉴权**（镜像模式不提供设备/分发接口）；`/api/admin/mirror/preview` 使用 Cookie + 原始 `application/gzip` 请求体 |
| 状态码 | 200 成功；204 预检；400 参数/校验/操作密码错误；401 未登录；404 资源不存在或路径不存在；409 唯一冲突或设备库存/分发拒绝；5xx 未预期异常 |
| 时间 | 常规请求/响应中的时间字段为 **UTC 文本** `YYYY-MM-DD HH:MM:SS`（无后缀）；仅导出/前端展示按显示时区转换；`/api/admin/time` 给前端提供时区。例外：云端产品备注状态/同步字段（`lastAttemptAt`/`lastSuccessAt`/`nextScheduledAt`）及云端来源的 `remarkUpdatedAt` 使用 ISO 8601 UTC（与 Casdon 拉取数据一致，如 `2026-12-30T10:00:00.000Z`） |
| 分页 | `PageResult<T> = {items,total,page,pageSize}`；记录/批次接口只读 `pageSize`（默认 20、最大 100；批次行默认 50、最大 200；归档行默认 20、最大 200）；**`page_size` 别名已移除** |
| 错误细节 | `errors[]` 用于行级校验/备注导入明细；业务错误中文文案以源码与测试为准 |
| 兼容性 | **只有** `POST/OPTIONS /api/device/authorize` 与 `GET /healthz` 保留兼容承诺；管理端接口只有当前一套（§4–§6），不提供旧路径、旧别名或旧后端回退；已移除路径见 §6.5 |

**v2.1.0 管理端路径变更速查**（旧路径已移除，不再有路由；**已登录**访问返回 404 `{success:false,message:'接口不存在'}`，**未登录**访问仍先被 `/api/admin/*` 全局鉴权拦截返回 401）：

| 已移除的旧路径 | 当前替代 |
|---|---|
| `GET /api/admin/allocations` | `GET /api/admin/records/allocations`（§4.2） |
| `GET /api/admin/logs` | `GET /api/admin/records/logs`（聚合视图，§4.4）；无原始日志读接口 |
| `GET /api/admin/log-archives` | `GET /api/admin/records/log-archives`（§4.5） |
| `GET /api/admin/pids/remarks/export` | `GET /api/admin/exports/pid-remarks`（§4.8） |
| `POST /api/admin/import/preview` | `POST /api/admin/imports/preview`（§5） |
| `POST /api/admin/import` | `POST /api/admin/imports`（§5） |
| `GET /api/admin/export/template` | `GET /api/admin/imports/template`（§5） |
| `GET /api/admin/export/assigned` | `GET /api/admin/exports/assigned`（§4.8） |
| `GET /api/admin/export/logs` | `GET /api/admin/exports/logs`（§4.8） |

接口分组：

| 分组 | 路径前缀 | 说明 |
|---|---|---|
| 冻结 | `POST/OPTIONS /api/device/authorize`、`GET /healthz` | 设备领取与探活；**唯一保留兼容承诺的接口** |
| 管理端基础 | `/api/admin/login`、`logout`、`session`、`time`、`overview` | 会话、显示时区、总览 |
| 记录 / 归档 / 批次 | `/api/admin/record-schema`、`records/*`、`import-batches*` | 配置化记录、导入批次、只读归档 |
| 导入 / 导出 | `/api/admin/imports/*`、`/api/admin/exports/*` | 预览、导入、模板、XLSX/JSON 附件 |
| 其他管理 | `/api/admin/codes*`、`pids*`、`production-counters*`、`adb/*`、`telnet/*` | 库存、PID、计数、现场写入（当前实现） |
| 云端备注 | `/api/admin/device-remarks/status`、`/api/admin/device-remarks/sync` | 云端产品备注拉取状态与手动拉取（§6.8） |
| 静态 | `GET /`、`/assets/*`、任意非 `/api/` GET | `publicDir` 存在时提供；SPA 回退到 `index.html` |

## 2. 冻结接口

> 这两个接口是已部署设备的兼容面，也是当前**唯一**保留兼容承诺的接口：常规模式下**路径、方法、参数、解析、响应字段与文案、鉴权、错误码、调用时序都不能改变**。显式 `deploymentMode: "mirror"` 时设备接口不注册（未匹配 API 404），是冻结规则的显式例外；`/healthz` 仍保持原样。证据：`tests/device-api.test.ts`（7 项）、`tests/endpoint-contract.test.ts`（7 项）、`tests/mirror-routes.test.ts`（7 项）、`scripts/verify-frozen-endpoints.mjs`（基线 `tests/fixtures/frozen-endpoint-baseline.json`；其中 `distribution-service.ts` 哈希随镜像守卫更新，常规路径行为不变）。规则摘要见 [../.agents/business-rules.md](../.agents/business-rules.md)。

### 2.1 `POST /api/device/authorize`

**请求字段**：`mac`、`pid`（均为字符串）。`mac` 先去空白、转大写、去掉 `-` 与 `:`，必须是 12 位十六进制，最终规范为 `AA:BB:CC:DD:EE:FF`；`pid` 去首尾空白，非空且长度 ≤100。**不维护设备白名单**，PID 决定库存范围。

| 编码 | 示例 | 解析方式 |
|---|---|---|
| JSON（`application/json`） | `{"mac":"AA-BB-CC-11-22-33","pid":"P1001"}` | Fastify JSON 解析为对象；与 query 合并，**body 覆盖 query** |
| URL encoded form | `mac=AA%3ABB%3A...&pid=P1001` | `formbody` 解析；与 query 合并，body 覆盖 query |
| multipart/form-data | 字段 `mac`、`pid`（文件部分丢弃） | 以 query 为底，字段覆盖；字段值为字符串 |
| 仅 query | `POST /api/device/authorize?mac=...&pid=P1001` | 无 body 时直接使用 query |
| 纯文本键值 | `mac: 00:00:00:00:00:12\npid: TEXT` 或 `pid=P&mac=...` | `parseDeviceText`：JSON → XML → URL 参数（换行视作 `&`）→ `key:value`/`key=value` 行 |
| XML | `<request><mac>...</mac><pid>XML</pid></request>` | 正则匹配 `<mac>`/`<pid>`（大小写不敏感），trim |
| 非标准 Content-Type | `text/plain`/`application/xml`/`application/octet-stream`/`application/x-embedded-client` | `'*'` 解析器读成字符串后走 `parseDeviceText`；JSON 字符串也可识别 |

- body 与 query 同时存在时，body 中出现的字段覆盖 query（JSON/form/multipart 字段均如此）；文本解析出的字段同样覆盖 query。
- 文本解析的最后兜底是 `key:value` 行；空 body 且无 query → 缺 `mac` → 400。

**成功响应（200）**（`Content-Type: application/json; charset=utf-8`，含 CORS 头）：

```json
{
  "success": true,
  "message": "授权码分配成功",
  "data": {
    "pid": "P1001",
    "mac": "AA:BB:CC:11:22:33",
    "display_code": "DID-1",
    "payload": { "did": "DID-1", "license": "LIC-1", "extra": "value" },
    "assigned_at": "2026-10-15 07:04:05",
    "source_batch": "20261015_1225",
    "mode": "assigned"
  }
}
```

| 字段 | 语义 |
|---|---|
| `pid` / `mac` | 规范化后的 PID、MAC（`mac` 永远是冒号分隔大写） |
| `display_code` | 授权码的 `did`（旧字段名，保留） |
| `payload` | 完整载荷对象：`payload_json` 解析结果（包含 `did`、`license` 与导入时的自定义列） |
| `assigned_at` | 首次分配时间，UTC 文本；复用请求返回原值 |
| `source_batch` | 来源批次，可为 `null` |
| `mode` | `assigned`（本次首次分配）或 `reused`（同一 `PID+MAC` 重复请求，返回原记录） |

- 首次分配：`message = "授权码分配成功"`，按 `auth_codes.id ASC` 领取该 PID 第一条可用库存（FIFO），同一事务内更新 `status='assigned'`、`assigned_mac`、`assigned_at`、`updated_at`，并递增活动生产计数、写 `assigned` 审计。
- 重复请求：`message = "授权码已存在，返回原结果"`，`mode = "reused"`；不消耗库存、不递增计数、不改原记录时间；写 `reused` 审计。**同一 PID+MAC 即使 PID 已停止分发也仍返回原记录**。
- 分配/复用/拒绝均在同一 `BEGIN IMMEDIATE` 事务内完成（详见 [data-and-records.md §3](data-and-records.md#3-核心业务不变量与事务)）。

**拒绝响应**：

| 场景 | HTTP | body |
|---|---|---|
| 缺少 `mac`（含空串） | 400 | `{"success":false,"message":"请求体缺少 mac 字段"}` |
| 缺少 `pid`（含空串） | 400 | `{"success":false,"message":"请求体缺少 pid 字段"}` |
| MAC 格式非法 | 400 | `{"success":false,"message":"MAC 地址格式不正确"}` |
| PID 超长（>100）等 normalize 错误 | 400 | `{"success":false,"message":"PID 长度不能超过 100"}` |
| 该 PID 无可用库存（含未知 PID） | 409 | `{"success":false,"message":"当前没有可分配的授权码","data":{"pid":"…","mac":"AA:BB:…"}}` |
| 该 PID 已停止分发 | 409 | `{"success":false,"message":"该 PID 已停止授权码分发","data":{"pid":"…","mac":"AA:BB:…"}}` |

- 400 只含 `success`/`message` 两个键；409 额外有 `data{pid,mac}`（`mac` 为规范化后）；错误响应同样带 CORS 头。
- 路由用 `try/catch` 把 `normalize`/分配抛出的错误映射为 400 `{success:false,message}`；409 是分配结果而非异常。
- 时序固定为：查已分配 → 查分发开关 → FIFO 领取 → 生产计数 → 写审计 → 响应；失败路径同样写对应审计（`distribution_stopped`/`exhausted`）。

**CORS（仅 `/api/device/*`）**：`OPTIONS /api/device/authorize` 返回 **204 空 body**，并带：

```text
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: POST, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization
Access-Control-Max-Age: 86400
```

POST 的成功/失败响应也带同一组头；`/healthz` 与 `/api/admin/*` 不带这些头。这些头由 `onSend` 对 `request.url.startsWith('/api/device/')` 添加。

**日志**：每次 `POST /api/device/authorize` 在控制台打印 `[设备授权请求]` JSON（显示时区时间、请求头/query/解析后的 body、响应状态/头/body）。日志含完整请求与载荷（授权码），属于敏感运行日志。`--debug` 才会额外启用 Fastify 全量访问日志。

### 2.2 `GET /healthz`

- 无鉴权、无 CORS、无 Cookie；200，响应体精确为 `{"success":true,"message":"ok"}`（content-type `application/json; charset=utf-8`），不读写业务数据。
- 不得改为带额外字段或依赖数据库/管理鉴权。验证：`tests/endpoint-contract.test.ts`、`curl -i http://127.0.0.1:8080/healthz`。

## 3. 管理端鉴权与会话

- 单管理员；凭据来自启动配置（不入库），登录/操作密码彼此独立。会话令牌 = `${expires}.${nonce}.${HMAC-SHA256}`，有效期 **8 小时**；HMAC 密钥为**进程级随机值**（`randomBytes(32)`），**服务重启后旧 Cookie 全部失效**（预期，前端会提示“登录已失效”并跳转登录）。
- Cookie：`auth_session`，`HttpOnly`、`SameSite=Strict`、`Path=/`；无 `Secure`（仅 HTTP）、无 `Max-Age`（浏览器会话 Cookie）。所有管理请求用 `credentials: 'same-origin'`。
- 鉴权 hook：`preHandler` 对 `/api/admin/*` 路径（包含已移除、无路由的旧路径）先校验 Cookie（`/api/admin/login` 前缀除外）；失败返回 401 `{success:false,message:'未登录或登录已失效'}`。`login`/`logout` 路由在 hook 注册前定义；其余管理数据路由、`imports/*` 与记录路由都在其后，受保护。**已移除的旧路径没有路由**：未登录访问仍先被该 hook 拦截返回 **401**；已登录访问才会落到未匹配处理返回 **404**（托管静态页时 `{success:false,message:'接口不存在'}`，见 §6.5）。

| 方法与路径 | 请求 | 成功响应 / 说明 |
|---|---|---|
| `POST /api/admin/login` | JSON `{username,password}` | 成功：`{success:true,data:{username,importEnvironmentEnabled,deploymentMode,distributionEnabled}}` 并 `Set-Cookie: auth_session=…`；失败 401 `{success:false,message:'用户名或密码错误'}` |
| `POST /api/admin/logout` | 无 body | 清除 `auth_session`（`Path=/`），`{success:true}` |
| `GET /api/admin/session` | — | `{success:true,data:{username,permissions:['*'],importEnvironmentEnabled,deploymentMode,distributionEnabled}}`；`deploymentMode` 为 `normal`/`mirror`；`distributionEnabled` 仅常规模式为 `true`；未登录 401 |
| `GET /api/admin/time` | — | `{success:true,data:{timeZone,offsetMinutes,now}}`；`now` 是显示时区的当前时间文本，`offsetMinutes` 是该时刻相对 UTC 的偏移 |

- 登录页在 `POST /api/admin/login` 成功后不返回权限列表；页面随后通过 `/api/admin/session` 取权限。`permissions:['*']` 目前仅用于前端路由/导航元数据（`meta.permission` 与 `navigation.ts`），服务端以登录会话为最终边界。
- `importEnvironmentEnabled` 来自配置文件（默认 `false`）：前端据此决定批量导入是否显示环境选择；仅当为 `true` 时显示环境选择，为 `false` 时后端同时强制导入环境为正式环境。
- 编辑、解除绑定、删除授权码时，**操作密码**放在对应请求 body 的 `password` 字段，由服务端与 `operationPassword` 比对；不能用登录密码代替。错误为 400 `{success:false,message:'授权码操作密码不正确'}`。
- 镜像模式（`deploymentMode: "mirror"`）：不注册设备授权、ADB/Telnet、PID 分发开关、生产计数启动/取消路由；`DistributionService` 在服务层也拒绝分配；不上报、不执行自动归档。只读接口、授权码/批量导入/记录/导出等仍可用。登录与会话响应均带模式字段。

## 4. 记录、归档、批次与导出（当前接口）

> 全部位于 `/api/admin/*` 鉴权之后。契约类型在 `shared/contracts.ts`；记录配置在 `shared/record-config.ts`。错误格式同 §1（400 参数校验、404 不存在、409 唯一冲突、401 未登录）。接口路径不带兼容别名：`page_size`、单数 `action` 均不被读取（§6.6）。

### 4.1 `GET /api/admin/record-schema`

无参数。返回 `{success:true,data:{version:1, resources:{allocations,codes,logs}, auditActions}}`（`RecordSchemaResponse`）。`resources` 的每个配置包含 `key/title/columns/filters/formFields?/detailFields/exportFields/batchDetailFields?/batchRowColumns?/batchRowFilters?/defaultSort?/pageSizes?/selectable?/sequenceWidth?/emptyText?/searchPlaceholder?`；`auditActions` 为 `{key,label,tone,filterable?}[]`。字段定义与渲染器见 [data-and-records.md §4](data-and-records.md#4-记录模型单一配置源)。

### 4.2 `GET /api/admin/records/allocations`

只返回 `status='assigned'` 的记录；默认 `assigned_at DESC, id DESC`。

| 参数 | 说明 |
|---|---|
| `page` / `pageSize` | 默认 1 / 20；`pageSize` 上限 100；**只读 `pageSize`**（`page_size` 被忽略，回默认 20） |
| `search` | 匹配 `pid/did/assigned_mac/payload_json/source_batch`（LIKE，通配符转义） |
| `pid` / `sourceBatch` | 精确匹配；为空则不过滤 |
| `sortBy` | `assignedAt`（默认）\| `createdAt` \| `pid` \| `did` \| `sourceBatch`；其他值 400 `不支持的排序字段：…` |
| `sortDir` | `asc` \| `desc`（默认 `desc`）；其他值 400 `sortDir 仅支持 asc 或 desc` |

返回 `PageResult<AuthCodeRecord>`：`{id,pid,pidRemark,did,license,payload,sourceBatch,status,assignedMac,assignedAt,createdAt,updatedAt}`；排序字段后始终以 `id` 同向决胜。

### 4.3 `GET /api/admin/records/allocations/facets`

无参数。返回 `{pids:[{pid,remark}], batches:[{sourceBatch,count}]}`：`pids` 来自 `auth_codes` 中全部 PID（不只已分配），按 PID 不区分大小写升序，`remark` 为生效备注（云端 > 本地 > 空，见 §6.8）；`batches` 仅统计已分配且 `source_batch` 非空的记录，按批次名排序，`count` 为已分配数量。

### 4.4 `GET /api/admin/records/logs`

实时操作记录：非 `imported` 审计 + 每个导入批次一行累计摘要（`UNION ALL`，数据库层过滤/排序/分页/`total`）。`imported` 的原始 `audit_logs` 行不出现在本接口；**没有查询原始日志列表的接口**（需要行级追溯用批次明细或数据导出/审计归档）。

| 参数 | 说明 |
|---|---|
| `page` / `pageSize` | 默认 1 / 20；上限 100；只读 `pageSize` |
| `search` | 审计：`pid/mac/did/message/产品备注`；批次：`source_batch/file_name/actor` 及明细 `pid/did` |
| `actions` | 逗号分隔或重复参数；`all`/空=全部；选中含 `imported` 才并入批次分支；否则只查匹配的普通审计。**单数 `action` 已移除，传了视为未过滤** |
| `archive` | 归档文件名（如 `audit-2026-08.db`）；给了则只读查归档，名称非法/不存在 → 400 `指定的日志归档数据库不存在` |
| `sortDir` | `asc` \| `desc`（默认 `desc`）；其他值 400。`sortBy` 对日志排序无效（忽略） |

返回 `OperationRecordPage`：`{items:OperationRecord[], total, page, pageSize, refreshedAt}`（`refreshedAt` 为服务端 UTC 时间）。`OperationRecord` 字段：`key,numericId,kind('audit'|'import_batch'),action,entityType,entityId,createdAt,pid,pidRemark,mac,did,clientIp,message,sourceBatch,snapshotJson,batch?`。非归档审计行的 `pidRemark` 与备注搜索使用当前生效备注（云端优先）；归档行使用归档时保存的 `pid_remark` 历史快照。批次行的 `batch` 为 `ImportBatchSummary`，`key='batch:<id>'`、`action='imported'`、`createdAt=COALESCE(last_imported_at,created_at)`；审计行 `key='audit:<id>'`。归档行规则见 [data-and-records.md §6](data-and-records.md#6-操作记录查询与导出)。

### 4.5 `GET /api/admin/records/log-archives`

无参数。返回 `{success:true,data:{items:[{file,label,count,oldestAt,newestAt}]}}`；扫描 `dataDir/audit-archives/audit-YYYY-MM.db`（只读打开，按文件名降序）。无归档时 `items` 为空数组（200，不是 404）。原 `GET /api/admin/log-archives` 已移除。

### 4.6 `GET /api/admin/records/logs/archive-import-rows`

按归档历史批次懒加载原始逐条导入行（只读）。

| 参数 | 必需 | 说明 |
|---|---|---|
| `archive` | 是 | 归档文件名；缺失 400 `缺少归档参数 archive` |
| `date` | 是 | `YYYY-MM-DD`（按 `created_at` 前 10 位）；缺失或格式错 400 |
| `message` | 是 | 归档中原始 `imported` 日志的 `message`；缺失 400 `缺少归档批次参数 message` |
| `page` / `pageSize` | 否 | 默认 1 / 20；上限 200 |
| `search` | 否 | 在 `pid/did` 中搜索；**不改变行号** |

返回 `PageResult<ImportBatchRow>`：`rowNumber` 是归档原始顺序中的位置（先 `ROW_NUMBER()` 再过滤，搜索命中最后一行仍显示 2000 这类原始行号）；`outcome='inserted'`、`reasonCode='legacy_archive'`、`reason='历史归档导入记录'`、`recordId` 为原实体 ID、`legacyAuditLogId` 为归档 `source_id`。

### 4.7 导入批次

| 方法与路径 | 参数 | 返回 / 说明 |
|---|---|---|
| `GET /api/admin/import-batches` | `page`（默认 1）、`pageSize`（默认 20，≤100；只读 `pageSize`）、`search`（`source_batch/file_name/actor/batch_key` 及明细 `pid/did`）、`status`（`all` 或 `completed/partial/failed`；非法 400） | `PageResult<ImportBatchSummary>`；按 `COALESCE(last_imported_at,created_at) DESC, id DESC` |
| `GET /api/admin/import-batches/:id` | 路径 `id` 正整数（否则 400 `导入批次 ID 无效`） | `{batch:ImportBatchSummary, runs:ImportBatchRun[]}`（runs 按 id 升序）；不存在 404 `导入批次不存在：<id>` |
| `GET /api/admin/import-batches/:id/rows` | `page`（默认 1）、`pageSize`（默认 50，≤200）、`outcome`：`all`（默认）\| `inserted` \| `skipped` \| `error`（非法 400 `outcome 参数无效：…`）、`search`（`pid/did/reason`） | `PageResult<ImportBatchRow>`；按 run 顺序与 `id` 升序；批次不存在 404 |

**`ImportBatchSummary`**：`id,batchKey,sourceBatch,fileName,status,legacy,runCount,totalRows,validCount,insertedCount,skippedCount,duplicateCount,errorCount,durationMs,firstImportedAt,lastImportedAt,createdAt,updatedAt,actor,clientIp`，归档摘要另带可选 `archiveFile,archiveDate,archiveMessage`。**`ImportBatchRun`**：`id,batchId,runKey,fileName,totalRows,validCount,insertedCount,skippedCount,errorCount,durationMs,auditLogId,legacyAuditLogId,actor,clientIp,createdAt`。**`ImportBatchRow`**：`id,batchId,runId,rowNumber,pid,did,outcome,reasonCode,reason,recordId,createdAt`，另带 `license?`、`legacyAuditLogId?`。

### 4.8 导出（当前路径）

| 方法与路径 | 参数 | 文件 / 说明 |
|---|---|---|
| `GET /api/admin/exports/allocations` | 同 §4.2（`search/pid/sourceBatch/sortBy/sortDir`），另可 `ids=1,2,3`（正整数逗号列表；非法 400 `ids 参数无效：…`）；**不分页**；`ids` 与筛选同时生效（AND） | XLSX `allocations-<yyyyMMdd_HHmm>.xlsx`；列/格式来自 `allocations.exportFields`（10 列） |
| `GET /api/admin/exports/assigned` | 无参数 | XLSX `assigned-auth-codes.xlsx`；全部已分配记录，配置驱动 10 列（等同 `allocations` 的无筛选快照）；原 `/export/assigned` 已移除 |
| `GET /api/admin/exports/pid-remarks` | 无参数 | JSON 附件 `pid-remarks.json`（`content-type: application/json; charset=utf-8`）；`[{pid,remark}]` 按 PID 不区分大小写升序（pretty JSON）；导出**生效备注**（云端 > 本地 > 空），因此包含仅云端维护的 PID，且不再重复导出被云端覆盖的本地值；无云端数据时与旧行为一致；原 `/pids/remarks/export` 已移除 |
| `GET /api/admin/exports/logs` | `search`、`actions`（**只读 `actions`**；单数 `action` 忽略）、`archive`、`sortDir`；不分页 | XLSX `logs-<yyyyMMdd_HHmm>.xlsx`；与页面同一聚合（每批次一行），列来自 `logs.exportFields`（13 列）；支持归档范围（页面禁用归档导出，接口保留能力）；原 `/export/logs` 已移除 |

- 文件名时间戳用显示时区 `batchStamp` 生成；导出中的 `datetime` 字段从 UTC 转显示时区，`json` 序列化，动作/批次状态转中文，数字/耗时格式化（`formatExportCell`）。
- XLSX 响应头：`content-type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`、`content-disposition: attachment; filename="…"`；参数错误在发送文件前返回 JSON 错误。
- 模板不在 `/export/*` 下：见 §5 的 `GET /api/admin/imports/template`。

## 5. 导入与模板

| 方法与路径 | 请求 | 成功 `data` |
|---|---|---|
| `POST /api/admin/imports/preview` | multipart：`file`、`sourceBatch?`（空→当前 `yyyyMMdd_HHmm`）、`defaultPid?`、`environment?`；**只读这三个文本字段** | `ImportPreview`：`totalRows,validCount,duplicateCount,sourceBatch,batchKey,environment,existingBatch,duplicates[]`；`duplicates` 项 `{row,pid,did,duplicateWith:'available'\|'assigned'\|'file',duplicateLabel:'未分配'\|'已分配'\|'导入文件内'}` |
| `POST /api/admin/imports` | multipart：`file`、`sourceBatch?`、`defaultPid?`、`environment?`、`runKey?`、`batchKey?`、`fileName?` | `ImportResult`：`ok:true,totalRows,inserted,skipped,sourceBatch,duplicates,batchId,batchKey,runId,runCount,durationMs,status` |
| `GET /api/admin/imports/template` | 无参数 | XLSX `auth-codes-template.xlsx`：仅 `pid/did/license` 三列，含示例行 `P1001/DID-DEMO-001/LICENSE-DEMO-001` |

- **只接受 camelCase 字段**：`sourceBatch`、`defaultPid`、`environment`、`runKey`、`batchKey`、`fileName`。旧 snake_case（`source_batch`、`default_pid`、`run_key`、`batch_key`、`file_name`）**静默忽略，不报 400**：例如只传 `default_pid` 时，无 `pid` 列的工作簿仍会以“缺列”失败；只传 `source_batch` 时批次名回退自动生成。
- `environment`：缺省或空为 `prod`（正式环境，PID 不变）；`test`（测试环境）在所有最终 PID 后追加 `_test`，`dev`（开发环境）追加 `_dev`；也接受中文标签“正式环境/测试环境/开发环境”。后缀在解析阶段生效，`preview` 的重复判断、`import_batch_rows` 与 `auth_codes.pid`（含 `defaultPid`）都使用追加后的最终 PID；`preview` 响应回显解析后的 `environment`。未知值返回 400 `{success:false,message:'导入环境无效：仅支持 prod（正式环境）、test（测试环境）、dev（开发环境）'}`，`imports` 不会因此创建批次。最终 PID 仍需满足 `normalizePid`（非空且 ≤100 字符）。配置文件 `importEnvironmentEnabled` 默认为 `false`：此时 `preview`/`imports` 忽略请求中的 `environment` 并强制按 `prod` 处理（`preview` 回显 `prod`），批量导入页面也不显示环境选择；只有显式设为 `true` 才启用测试/开发环境选项。
- `fileName`：显式值优先（trim 后为空视为未提供）；缺省或空白时回退 multipart 上传文件名。`runKey` 写入 run；`batchKey` 可隔离同名批次（缺省 `batch:<sourceBatch.trim()>`）；`preview` 只返回默认 `batchKey`，不读取 `runKey/batchKey`。
- `preview` 只读，不创建批次/行/审计；`imports` 在单事务内写入（见 [data-and-records.md §5](data-and-records.md#5-导入与批次聚合)）。校验失败（缺列、空表、空 DID/License、坏文件等）→ 400 `{success:false,message,errors?:string[]}`；`imports` 失败时可能已记录 failed 批次/run/错误行与一条失败摘要（业务数据回滚分开），重试请换新 `runKey`。
- 同 `sourceBatch` 默认合并批次；`runKey` 幂等（已存在则返回既有 run 结果；旧 run 为失败时返回 `ok:true,status:'failed'`，不写入新文件）。`ImportResult` 字段与 v2.0.x 相同，但**旧端点 `/api/admin/import*` 不再存在**。

## 6. 当前其他管理接口

> 下列接口是当前唯一实现（不是兼容承诺）：路径/鉴权/字段仍以源码与测试为准；不会为旧调用方保留旧路径或别名。`POST /api/admin/pids/remarks/import` 保留在原路径；备注导出已迁到 `/api/admin/exports/pid-remarks`。旧接口错误同样走 `{success:false,message,errors?}`。

### 6.1 总览与生产计数

| 方法与路径 | 请求 | 成功 `data` / 说明 |
|---|---|---|
| `GET /api/admin/overview` | — | `{summary:{totalCodes,pidCount,availableCodes,assignedCodes,distributionRequests}, activeProductionCounters:[ProductionCounter]}`；`distributionRequests` = `audit_logs` 中 `assigned/reused/exhausted/distribution_stopped` 的总数 |
| `GET /api/admin/production-counters` | — | `{items:[{pid,remark,count,targetCount,note,active,startedAt,stoppedAt,updatedAt}]}`；`remark` 为生效备注（云端优先）；按活动优先、PID 排序 |
| `POST /api/admin/production-counters/start` | JSON `{pid,targetCount,note}` | 返回新任务；`targetCount` 为 >0 且 ≤10,000,000 的整数、`note` 必填 ≤200 字符、PID 必须在 `auth_codes` 存在且尚无计数任务；违反则 400 对应中文消息；写 `production_counter_started` |
| `DELETE /api/admin/production-counters/:pid` | 路径 PID（URL 编码） | 删除任务及进度并写 `production_counter_cancelled`；返回 `{pid}`；不存在 400 `生产计数不存在` |

### 6.2 PID、备注与分发

| 方法与路径 | 请求 | 成功 `data` / 说明 |
|---|---|---|
| `GET /api/admin/pids` | `page`、`pageSize`、`search`（PID/生效备注） | `PageResult`，项含 `pid,remark,remarkSource('cloud'|'local'|'none'),distributionActive(0/1),totalCodes,availableCodes,assignedCodes,lastDataAt,remarkUpdatedAt`；`remark` 与 `remarkUpdatedAt` 取生效值及其来源时间，`search` 只匹配生效备注；仅列出存在授权码的 PID，PID 不区分大小写升序；分页由 `numberParam` 宽松夹取 |
| `PUT /api/admin/pids/:pid/distribution` | JSON `{active:boolean}` | `{pid,distributionActive:boolean}`；非布尔 400 `active 必须是布尔值`；写 `updated` 审计（`entityType='pid'`） |
| `GET /api/admin/pids/options` | — | `[{pid,remark}]`（存在授权码的 PID，`remark` 为生效备注，供筛选/表单下拉） |
| `PUT /api/admin/pids/:pid/remark` | JSON `{remark}` | `{pid,remark,remarkSource,localRemark}`：仍只校验并写入本地 `pid_metadata`；`localRemark` 是刚保存的本地值，`remark`/`remarkSource` 是保存后的**生效值/来源**（该 PID 有云端备注时返回云端备注与 `'cloud'`）；trim 后 ≤200 字符；写 `updated` 审计（快照仍记录本地 before/after）；本地写入不会覆盖云端值 |
| `POST /api/admin/pids/remarks/import` | multipart `file`：JSON 数组 `[{pid,remark}]`（可带 BOM） | `{total,created,updated,unchanged,cloudOverridden?}`：仍只写本地 `pid_metadata`；`cloudOverridden` 仅当被导入的 PID 中存在云端备注时出现，值为被云端覆盖的 PID 数；无云端覆盖时保持 `{total,created,updated,unchanged}` 精确结构；校验失败 400 `{message:'产品备注文件校验失败',errors:[...]}`；重复 PID/超 200 字/字段类型错误给出行级错误 |

> 备注导出：`GET /api/admin/exports/pid-remarks`（§4.8）；原 `GET /api/admin/pids/remarks/export` 已移除。
> 本地编辑与导入永远不写 `cloud_pid_remarks`；云端备注只由 §6.8 的拉取服务在成功拉取后整表替换。

### 6.3 授权码

| 方法与路径 | 请求 | 成功 `data` / 说明 |
|---|---|---|
| `GET /api/admin/codes` | `page`、`pageSize`（**只读 `pageSize`**；`page_size` 忽略）、`search`（PID/DID/MAC/载荷）、`status`（仅 `available`/`assigned` 生效）、`pid` | `PageResult<AuthCodeRecord>`，按 `id DESC`；`pid` 精确、`status` 其它值不筛选；分页 `numberParam` 宽松夹取（`page_size=1` 会得到默认 `pageSize=20`） |
| `POST /api/admin/codes` | JSON `{pid,did,license,sourceBatch?,payload?}` | 新建授权码（`status='available'`，payload 合并 did/license）；写 `created`；空 DID/License 等 400 |
| `PUT /api/admin/codes/:id` | JSON `{pid,did,license,sourceBatch?,payload?,password}` | 编辑；`password` 必须是**操作密码**；已分配 → 400 `已分配的授权码不允许编辑，请先解除绑定`；同 PID 下 DID 冲突 → 400/409 可读提示；写 `updated`（快照 before/after） |
| `POST /api/admin/codes/:id/unbind` | JSON `{password}` | 解除绑定（清空 `assigned_mac/assigned_at`，恢复 `available`）；操作密码错误 400；写 `unbound` |
| `POST /api/admin/codes/delete` | JSON `{ids:number[],password}` | `{deleted}`；先校验操作密码，再逐条删除并写 `deleted` 审计（不要求先解绑，不存在的 ID 跳过）；删除不可恢复 |

### 6.4 ADB / Telnet

| 方法与路径 | 请求 | 成功 `data` / 说明 |
|---|---|---|
| `GET /api/admin/adb/devices` | — | `{installed,devices:[{serial,state,model,product,transportId,ready}],error}`；`installed:false` 表示宿主机无 `adb`（不抛错） |
| `POST /api/admin/adb/write` | JSON `{serial,pid,networkInterface,targetPath,template}` | `{serial,networkInterface,targetPath,pid,mac,did,license,mode,content,output}`；校验网卡格式/绝对路径/3 个模板槽位；读设备 MAC → 常规分配 → `adb push` → `adb shell sync`；分配后失败授权码保持已分配并在错误消息中说明，写 `adb_write_failed`/`adb_write_succeeded` |
| `POST /api/admin/adb/reboot` | JSON `{serial}` | `{serial,rebooting:true}`；需页面二次确认；**不写审计** |
| `POST /api/admin/telnet/check` | JSON `{host,port?,username?,password?}`（端口默认 23） | `{connected:true,host,port}`；校验 host（非空、无空白/斜杠/反斜杠/NUL）与 1–65535 整数端口 |
| `POST /api/admin/telnet/write` | JSON `{host,port?,username?,password?,pid,networkInterface,targetPath,template}` | `{host,port,networkInterface,targetPath,pid,mac,did,license,mode,content,output}`；读 MAC → 常规分配 → base64 写入 → `sync`；失败语义同 ADB；审计快照不含密码 |
| `POST /api/admin/telnet/reboot` | JSON `{host,port?,username?,password?}` | `{host,port,rebooting:true}`；不写审计 |

ADB/Telnet 只接受 `pid` 是非空字符串；分配/复用仍走冻结设备接口同源的 `DistributionService`（复用不重复消耗库存）。模板必须同时包含 `{{pid}}`、`{{did}}`、`{{license}}`。

### 6.5 已移除的旧管理端接口（一律 404）

以下 9 条路径在 v2.1.0 已从路由表移除：**没有任何处理函数，也没有旧别名，不会返回旧 payload**。行为按登录态区分：**已登录**访问 → **404** `{success:false,message:'接口不存在'}`（托管静态资源时；未托管时为 Fastify 默认 404）；**未登录**访问 → 仍先被 `/api/admin/*` 全局 `preHandler` 鉴权拦截返回 **401** `{success:false,message:'未登录或登录已失效'}`（不是 404）。自动化测试 `tests/records-api.test.ts` 在登录后断言 9 条旧端点全 404；独立可执行包冒烟另验证“带 Cookie 旧路径全 404、未登录 `GET /api/admin/allocations` 返回 401”。

| 方法 | 已移除路径 | 当前替代 |
|---|---|---|
| GET | `/api/admin/allocations` | `/api/admin/records/allocations` |
| GET | `/api/admin/logs` | `/api/admin/records/logs`（聚合；原始日志无接口） |
| GET | `/api/admin/log-archives` | `/api/admin/records/log-archives` |
| GET | `/api/admin/pids/remarks/export` | `/api/admin/exports/pid-remarks` |
| POST | `/api/admin/import/preview` | `/api/admin/imports/preview` |
| POST | `/api/admin/import` | `/api/admin/imports` |
| GET | `/api/admin/export/template` | `/api/admin/imports/template` |
| GET | `/api/admin/export/assigned` | `/api/admin/exports/assigned` |
| GET | `/api/admin/export/logs` | `/api/admin/exports/logs` |

### 6.6 已移除的参数别名与兼容字段（当前约定，不是兼容）

| 旧写法 | 当前行为 |
|---|---|
| `page_size=1`（`/api/admin/codes`、`/api/admin/records/*`、`/api/admin/import-batches`） | 不读取；`pageSize` 回默认 20（不是 1）。`/api/admin/pids` 从未读取 `page_size` |
| `action=deleted`（`/api/admin/records/logs`、`/api/admin/exports/logs`） | 不读取；只认 `actions`。`action=deleted` 视为无动作过滤（返回全部），`actions=deleted` 才过滤 |
| `source_batch` / `default_pid` / `run_key` / `batch_key` / `file_name`（导入） | 静默忽略（不报 400）；只认 §5 的 camelCase 字段 |
| 旧管理端路径与旧导出/template 路径 | 无路由：已登录 404；未登录仍先 401（§6.5） |

### 6.7 数据联动与镜像（v1）

> 以下接口均在管理员会话之后注册；`/api/admin/mirror/preview` 的原始 gzip 流解析器位于 `server/app.ts`，不会把大包缓存在内存。契约类型见 `shared/data-link.ts`，完整包格式与 Casdon 端上报接口见 `casdon_service/docs/api.md` §5。

#### 数据上报（常规模式）

| 方法与路径 | 请求 | 成功 `data` / 说明 |
|---|---|---|
| `GET /api/admin/data-upload/status` | — | `{available,mirrorMode,configured,url,intervalMinutes,running,lastAttemptAt,lastSuccessAt,lastError,nextScheduledAt,lastSnapshotId,archiveCount}`；`url` 只在已配置的常规模式返回，绝不含 token；镜像/未配置时 `available:false,configured:false` |
| `POST /api/admin/data-upload/run` | 无 body | 立即执行一次上报（先归档变化同步、后主库快照），返回 `{status: 上面的状态对象, result:{snapshotId,receivedAt,archivesUploaded}}`；镜像 400 `镜像模式已禁用数据上报`，未配置 400 `未配置数据上报`，正在运行 409 `上报正在进行中`，网络/校验失败 502 `{success:false,message:'上报失败：…'}` 并记录 `lastError` |

- 配置：`authDataUpload.url`（到 `/api/device/auth_code/auth_data/v1` 的绝对 http/https 前缀，无 query/hash）、`authDataUpload.token`、`authDataUpload.intervalMinutes`（1..1440，默认 300）。`url` 缺失/null/空串时完全禁用上报（即使 token 有值），不建定时器、不发请求；`url` 非空而 token 为空/非法时启动失败。镜像模式即使保留配置也不上报。
- 常规模式启动后约 100ms 先执行一次，之后每 `intervalMinutes` 分钟一次；定时器 `unref`，`onClose` 清理。单飞互斥同时覆盖定时与手动；一次失败只写状态与日志，不阻塞业务，下一周期使用最新数据重试。归档按内容哈希变化上传并记录在 `<dataDir>/auth-data-upload-state.json`；同一数据源重复上传幂等；服务端 422（缺少归档引用）会清空本地已上传记录并重传全部归档后重试快照一次。令牌不进入状态文件、状态接口、错误或日志。
- 上报包：`{format:"macauth.snapshot",formatVersion:1,snapshotId,generatedAt,appVersion,schemaVersion,uploadIntervalMinutes,mainDatabase:{fileName:"main.db",bytes,sha256},archiveSet:[{file,bytes,sha256,rows}]}`；上传包只含 `manifest.json` 与 `main.db`，归档用 Casdon 的 `/archives` 端点单独上传。

#### 本地镜像导入（仅镜像模式）

| 方法与路径 | 请求 | 成功 `data` / 说明 |
|---|---|---|
| `GET /api/admin/mirror/status` | — | `{mirrorMode,current,history}`；常规模式返回 `{mirrorMode:false,current:null,history:[]}`。`current` 为当前快照摘要，`history` 最近 30 次导入（newest-first，含当前） |
| `POST /api/admin/mirror/preview` | `Content-Type: application/gzip`，请求体为 Casdon 下载的完整 `.tar.gz` | 校验并暂存后返回 `{previewId,expiresAt,incoming,current,warnings}`；`incoming` 含 `snapshotId,generatedAt,appVersion,schemaVersion,mainSha256,mainBytes,archiveCount,archives,summary`；`warnings` 至少含 `将清除本地全部数据`；`previewId` 默认 30 分钟有效 |
| `POST /api/admin/mirror/import` | JSON `{previewId}` | 仅镜像模式；自动备份当前库/归档 → 在当前连接单事务内替换全部表数据并同步 `sqlite_sequence`、校验外键 → 替换活跃归档目录与 `mirror-state.json`；返回 `{current,history}`。预览不存在/过期 404；正在导入 409；失败不改当前数据 |

- 包内 `archiveSet` 必须与实际 `archives/<file>` 完全一致（文件、大小、哈希、`audit_logs` 行数）；`main.db` 必须与清单哈希/大小/schema_meta 一致；所有 SQLite 做 `quick_check`。旧 schema（v1/v2/v3）只在暂存副本迁移到当前版本后导入；高于本程序 `LATEST_SCHEMA_VERSION` 的包 400 并提示升级。
- 当前 `LATEST_SCHEMA_VERSION = 4`：旧 v1/v2/v3 包只在暂存副本升级到 v4（v1/v2 补齐 v2 计数列、v3 导入台账与 v4 云端备注表/视图）后导入；`CORE_TABLES` 不包含云端备注新表，因此 v3 快照仍能通过核心表校验并预览升级。导入按当前 schema 动态替换全部表，`cloud_pid_remarks` 与 `cloud_pid_remarks_meta` 随快照替换（状态与数据一致）；v3 旧包升级后云端备注表为空。
- 本地数据库结构不新增迁移表；镜像状态/历史保存在 `<dataDir>/mirror-state.json`；安全备份为 `<dataDir>/backups/pre-mirror-import-<stamp>.db` 与 `<stamp>-archives/`。导入成功后不重启、当前会话继续有效；旧归档不留在活跃目录。上传暂存位于 `<dataDir>/mirror-staging/`，过期后清理。
- 镜像模式不会自动归档，也不会把导入的数据再次上报。本地镜像中的编辑只作用于本地，并在下次导入时整体替换。

### 6.8 云端产品备注拉取（schema v4）

> 契约来源：`shared/device-remarks.ts`（类型/常量）、`server/config.ts`（`parseDeviceRemarksPull`）、`server/services/device-remarks-pull-service.ts`、`server/routes/device-remarks-routes.ts`。Casdon 侧只读拉取接口为 `GET /api/device/auth_code/device_remarks/v1/remarks`（Bearer 令牌），响应 `{success:true,data:{version,items:[{pid,remark,updatedAt?}]}}`。

#### 配置 `deviceRemarksPull`（仅 JSON 配置文件）

```json
"deviceRemarksPull": {
  "url": "https://casdon.example.com/api/device/auth_code/device_remarks/v1",
  "token": "<与 Casdon modules[\"device-remarks\"].pullToken 相同>",
  "intervalMinutes": 30
}
```

- 只在 `config.json` 读取，无 CLI/环境变量覆盖。`url` 缺失/null/空白（且为字符串）时彻底禁用拉取（token 丢弃），但仍校验 `intervalMinutes`；非字符串 `url`/`token` 分别报 `deviceRemarksPull.url`/`.token` 错误。
- 配置后 `url` 必须是绝对 http/https 地址，不允许空白、query、hash、用户名/密码；去掉尾部 `/` 后路径必须以 `/api/device/auth_code/device_remarks/v1` 结尾（允许反向代理子路径前缀）。`token` 去首尾空白后必须非空。`intervalMinutes` 默认 30，整数 1–1440。所有错误信息均指明 `deviceRemarksPull.url` / `.token` / `.intervalMinutes`。
- 拉取在 **normal 与 mirror 模式都启用**；未配置时不创建定时器。令牌只存在于配置对象中，不进入数据库、状态接口、日志或错误消息（错误信息会脱敏并截断）。`config.example.json` 默认禁用（url/token 空串、intervalMinutes 30）。

#### 管理接口

| 方法与路径 | 请求 | 成功 `data` / 说明 |
|---|---|---|
| `GET /api/admin/device-remarks/status` | — | `DeviceRemarksPullStatus`：`{configured,url,intervalMinutes,running,lastAttemptAt,lastSuccessAt,lastError,nextScheduledAt,version,count}`。`url` 仅在 `configured:true` 时返回且绝不含 token；`running` 为当前进行中的拉取；`lastAttemptAt/lastSuccessAt/lastError/version/count` 从数据库 `cloud_pid_remarks_meta` 实时读取（mirror 导入后也准确）；`nextScheduledAt` 来自内存定时器（未配置/未调度时为 null）；未配置且尚无同步记录时返回安全默认值 |
| `POST /api/admin/device-remarks/sync` | 无 body | 与定时任务共用单飞锁执行一次全量拉取；成功返回 `{status:<上面的状态对象>, result:{count,version}}`。未配置 → 400 `{success:false,message:'未配置云端备注拉取'}`；正在运行 → 409 `{success:false,message:'云端备注拉取正在进行中'}`；失败 → 502 `{success:false,message:'拉取失败：<脱敏 message>'}`。管理路由在所有模式下注册（mirror 允许手动同步），两者均需管理员 Cookie（未登录 401） |

#### 拉取行为

- 配置后启动约 100ms 先拉取一次，之后每 `intervalMinutes` 分钟一次；定时器 `unref()`，`onClose` 清理。定时失败只记录（状态 + `console.error`），不抛出、不阻塞业务。
- 请求：`GET ${url}/remarks`，头 `Authorization: Bearer <token>`、`Accept: application/json`；默认超时 30s（配置 `requestTimeoutMs: 0` 可禁用，测试可注入）；响应体上限 2 MiB，最多 5000 条。
- 响应校验（任一失败即整次失败，不写部分数据）：HTTP 2xx；JSON `{success:true,data}`；`data.version` 为非空字符串且 ≤128；`data.items` 为数组；每项为对象且 `pid`/`remark` 为字符串、`updatedAt` 可选字符串；`pid` 经 `normalizePid`（去空白、非空、≤100）；`remark` 去空白后非空且 ≤200；同一 PID 重复即失败。`updated_at` 取非空 `updatedAt`，否则当前时间。
- 每次尝试先写 `last_attempt_at = now ISO`。成功时在**一个事务**内 `DELETE FROM cloud_pid_remarks` → 逐条插入 → 更新 meta（`version`、`last_success_at`、`last_error=NULL`、`item_count`、`updated_at`）；拉取到空数组同样清空全部云端备注并回退本地。失败时只更新 `last_error`/`updated_at`，**保留已有云端备注、版本、上次成功时间与数量**；错误去掉令牌与 `Bearer` 片段并截断后持久化。
- 单飞互斥：`runOnce()` 返回 `{status:'ok',result:{count,version}} | {status:'busy'} | {status:'disabled'} | {status:'error',message}`；手动与定时共享同一锁。

#### 云端优先语义（`effective_pid_remarks`）

- 迁移 v4 新建 `cloud_pid_remarks(pid,remark,updated_at)`、`cloud_pid_remarks_meta(id=1,version,last_attempt_at,last_success_at,last_error,item_count,updated_at)` 与视图 `effective_pid_remarks(pid,remark,source,updated_at)`；优先级 **云端 `cloud_pid_remarks` > 本地 `pid_metadata` > 空**，`source` 为 `'cloud'|'local'`。
- 统一读取该视图的入口：`AuthCodeRepository`（`list`、`listAllocations`、`listAllocationPage`、`listAllocationsForExport` 的 `pid_remark` 子查询与 `allocationFacets`）、`AuditArchiveService`（`archiveMonth` 写入的 `pid_remark` 与 `queryLogs` 非归档实时查询；已归档日志使用存档里的 `pid_remark` 快照，不改写）、`PidService`（`list`/`options`/`exportRemarks`）、`ProductionCounterService`（`list`/`get`）、`RecordService.liveLogUnion`（实时操作记录 join/搜索/返回；归档分支保持存值）。
- 本地写入仍只写 `pid_metadata`（`updateRemark`、`importRemarks`）；云端表只由拉取服务在成功拉取后替换。`exportRemarks()` 导出生效值并包含仅云端存在的 PID；云端删除后下一次拉取即回退本地值或空。导入/导出与云端的交互见 §4.8 与 §6.2。
- 管理端与前端：PID 清单页仅在 `configured:true` 时显示云端状态条（云端备注数、已同步时间、失败原因、“立即拉取”），云端行展示备注文本 + “云端”徽标且不可本地编辑；导入提示在 `cloudOverridden > 0` 时追加“N 条由云端备注优先”。测试见 `tests/device-remarks-{config,pull,priority,ui}.test.ts` 与 `tests/db-migration.test.ts`、`tests/mirror-import.test.ts`。

## 7. 前端适配层（无旧后端回退）

- 所有页面请求经 `web/api/*` 适配器；`client.ts` 统一处理 JSON 内容类型、错误归一（`ApiError{message,status,details?,code?}`）、401 → `auth:expired`（登录请求与会话探测除外）、下载。
- **v2.1.0 起不再做旧后端 404 探测/回退**：`recordsApi` 直接请求当前路径（`/record-schema`、`/records/allocations`、`/records/allocations/facets`、`/records/logs`、`/records/log-archives`、`/exports/allocations`、`/exports/logs`）；`importApi` 直接请求 `/imports/preview`、`/imports`，不再为旧后端补默认字段；`legacyLogToRecord` 已删除。任何 404 都按普通 `ApiError` 走错误态。
- 当前适配映射：`pidsApi` → `/pids*`、`/pids/remarks/import`、设备接口；`codesApi` → `/codes*`；`countersApi` → `/production-counters*`；`hardwareApi` → `/adb/*`、`/telnet/*`；`exportsApi` → `/imports/template`、`/exports/assigned`、`/exports/pid-remarks`；`deviceRemarksApi` → `/device-remarks/status`、`/device-remarks/sync`；`recordsApi` / `importApi` 如上。
- 元数据：页面以随包的 `shared/record-config.ts` 作为初始元数据渲染，并在 `GET /api/admin/record-schema` 成功后替换为服务端响应；schema 请求失败时保留随包元数据（同一份共享配置，不是旧后端兼容回退）。其他数据请求失败按页面错误态/重试处理（例如最近批次加载失败显示错误与重试，不再返回空列表）。
- 401：页面收到 `auth:expired` 清空会话并跳转 `/login?redirect=…`；路由守卫在进入前调用 `/api/admin/session`。`downloadFile` 保留 Cookie 鉴权并解析 `Content-Disposition`。

## 8. 验证与变更规则

- **冻结接口**：修改 `server/app.ts` 中相关路由/hook/`devicePayload`/`parseDeviceText`/`logDeviceExchange` 或 `server/services/distribution-service.ts`、`server/domain/normalize.ts`、`server/services/auth-service.ts` 会破坏冻结边界；改前先读 [../.agents/business-rules.md](../.agents/business-rules.md)，改后至少执行：

```bash
yarn typecheck
yarn test                                   # 30 文件 / 209 用例；含 device-remarks-config(7) / device-remarks-pull(10) / device-remarks-priority(9) / device-remarks-ui(9) / data-upload(18) / mirror-import(17) / mirror-routes(7) / auth-mode(14) 等
node scripts/verify-frozen-endpoints.mjs    # 基线 tests/fixtures/frozen-endpoint-baseline.json；结果写 artifacts/
yarn build
```

- 新增管理接口：放进 `server/app.ts`（鉴权 hook 之后）或 `server/routes/record-routes.ts`；`shared/contracts.ts` 定义契约；页面通过 `web/api/` 适配；错误用 `HttpError`/`badRequest`/`notFound` 或让 UNIQUE 冲突走统一映射。
- 参数校验返回 400、资源不存在 404、唯一冲突 409；不要泄露堆栈/内部路径；管理接口不要新增无鉴权路由。**不要恢复已移除的旧路径、旧别名或旧后端回退**；接口变更同步 `tests/records-api.test.ts`（含旧端点 404 断言）、前端适配层、本文件与 `.agents/`。
- 新增接口后同步相应测试、前端适配层与文档。当前测试基线：`records-api.test.ts` 14 项、`db-migration.test.ts` 11 项、镜像导入 17 项、云端备注配置/拉取/优先级/前端 7+10+9+9 项、数据上报 18 项、镜像/常规路由守卫 7 项等共 30 文件 / 209 项；干净克隆无 `data/` 时 207 passed + 2 skipped。

**快速自测（PowerShell / curl 均可）**：

```bash
# 设备授权（无 Cookie）
curl -s -X POST http://127.0.0.1:8080/api/device/authorize -H "Content-Type: application/json" -d '{"mac":"aa-bb-cc-11-22-33","pid":"P1001"}'
curl -s -i http://127.0.0.1:8080/healthz

# 登录并保存 Cookie（Windows PowerShell 用 Invoke-WebRequest -SessionVariable 或 curl -c cookie.txt）
curl -s -c cookie.txt -X POST http://127.0.0.1:8080/api/admin/login -H "Content-Type: application/json" -d '{"username":"admin","password":"<登录密码>"}'
curl -s -b cookie.txt "http://127.0.0.1:8080/api/admin/records/logs?page=1&pageSize=20&sortDir=desc&actions=imported"
curl -s -b cookie.txt "http://127.0.0.1:8080/api/admin/records/log-archives"
curl -s -b cookie.txt -o allocations.xlsx "http://127.0.0.1:8080/api/admin/exports/allocations?pid=P1001"
curl -s -b cookie.txt -o assigned.xlsx "http://127.0.0.1:8080/api/admin/exports/assigned"
curl -s -b cookie.txt -o remarks.json "http://127.0.0.1:8080/api/admin/exports/pid-remarks"
curl -s -b cookie.txt -o template.xlsx "http://127.0.0.1:8080/api/admin/imports/template"
curl -s -b cookie.txt -F "file=@codes.xlsx" -F "sourceBatch=20261224_0900" -F "runKey=retry-001" http://127.0.0.1:8080/api/admin/imports

# 已移除的旧路径：登录后返回 404（不会返回旧数据）
curl -s -o /dev/null -w "%{http_code}\n" -b cookie.txt http://127.0.0.1:8080/api/admin/logs
```

## 9. 相关文档与代码入口

| 主题 | 入口 |
|---|---|
| 文档总览 / AI 路由 | [docs/README.md](README.md) · [AGENTS.md](../AGENTS.md) |
| 冻结接口与业务规则 | [../.agents/business-rules.md](../.agents/business-rules.md) · `server/app.ts` · `tests/device-api.test.ts` · `tests/endpoint-contract.test.ts` |
| 当前管理路由与契约 | `server/app.ts` · `server/routes/record-routes.ts` · `shared/contracts.ts` · `shared/record-config.ts` · `tests/records-api.test.ts` |
| 数据联动与镜像 | `shared/data-link.ts` · `server/services/{data-upload-service,mirror-service,tar-gzip,snapshot-utils}.ts` · `server/routes/data-link-routes.ts` · `tests/{data-upload,mirror-import,mirror-routes,tar-gzip,data-link-config}.test.ts` |
| 云端产品备注 | `shared/device-remarks.ts` · `server/services/device-remarks-pull-service.ts` · `server/routes/device-remarks-routes.ts` · `web/api/deviceRemarksApi.ts` · `tests/device-remarks-{config,pull,priority,ui}.test.ts` |
| 导入/批次/归档数据语义 | [data-and-records.md](data-and-records.md) · `server/services/excel-service.ts` · `server/services/import-batch-service.ts` · `server/services/record-service.ts` |
| 前端适配与回归 | `web/api/*.ts` · `tests/records-api.test.ts` · `tests/import-batch.test.ts` |
| v2.1.0 接口变更（旧接口移除） | [page-redesign/README.md](page-redesign/README.md) 顶部“后续变更（2026-12-24，v2.1.0）”· [page-redesign/01-规范与改造清单.md](page-redesign/01-规范与改造清单.md) §7（历史） |
| 配置/部署/测试 | [operations.md](operations.md) · [development.md](development.md) · [../deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md) |
