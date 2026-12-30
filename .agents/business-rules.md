# 业务规则与不可随意改变的行为

> 适用：改接口、服务、页面文案、表单校验、审计或任何会影响用户可见业务结果之前。
> 更细的接口/数据说明：[docs/api.md](../docs/api.md)、[docs/data-and-records.md](../docs/data-and-records.md)；功能面的叙述见 [README.md](../README.md)。

## 1. 产品边界与角色

- 只有**一个管理员账号**；用户名、登录密码与授权码操作密码由启动配置提供，后台不提供账号管理/改密。
- 登录密码与授权码操作密码**互相独立**；编辑、解除绑定、删除必须校验操作密码，不得回退校验登录密码；新增与批量导入不需要操作密码。
- 无窗口 HTTP 服务，不使用 Electron；管理后台与设备接口共用同一端口；本地不包含 HTTPS，定位是可信局域网；向 Casdon 上报时应经 HTTPS 反向代理或受控私网。
- 不维护设备白名单：设备提交哪个 PID，就从该 PID 的库存或既有分配记录返回。
- PID 被编辑后不需要与原 PID 保持关联。
- 串口/USB 等本地分发暂未实现；预留边界在 `server/hardware/adapter.ts`。
- 目标平台 Windows/Linux（并尽量跨平台）；对旧系统的兼容承诺只覆盖设备领取接口行为，后台与内部结构可重构。
- **接口兼容边界（v2.1.0）**：只有冻结设备接口与 `/healthz` 保留兼容承诺；管理端只保留当前一套接口。旧管理端路径、旧导出/template 路径、`page_size`、单数 `action`、导入 snake_case 字段与前端旧后端 404 回退已全部移除，**不得以“兼容”为名加回**。
- **镜像模式例外**：显式 `deploymentMode: "mirror"` 是本地快照查看专用部署，不注册设备授权、ADB/Telnet、PID 分发开关与生产计数启停路由，`DistributionService` 在服务层拒绝分配，不上报、不自动归档。常规模式冻结接口/行为保持不变；不要为了让镜像模式通过而改动常规模式错误码/响应/时序。镜像导入前必须预览确认，自动备份当前库/归档，失败回滚，成功后不重启；本地镜像编辑不回传供应商并在下次导入时被替换。
- **数据上报规则**：常规模式只有配置了 `authDataUpload.url` 才上报（未配置/空串完全禁用；有 url 必须有 token；默认 5 小时，启动后先执行一次，手动可立即执行）。归档按内容变化单独上传，主库快照清单固定引用当时的归档版本；令牌不进入状态/日志/错误或页面；422（归档引用缺失）时清空已上传记录并重传归档后重试快照一次。数据上报失败不阻塞发码业务。

## 2. 冻结的设备领取接口（最高优先级）

仅以下两个接口的路径、方法、参数、响应、鉴权、错误码与时序**必须保持不变**：

- `POST /api/device/authorize`
- `OPTIONS /api/device/authorize`（CORS 预检）
- `GET /healthz` → `{success:true,message:"ok"}`，200、无鉴权

设备接口的关键行为（由 `tests/device-api.test.ts` 与 `tests/endpoint-contract.test.ts` 锁定）：

- 接收 `mac`、`pid`；兼容 JSON、URL encoded form、multipart form、URL 查询、纯文本键值对、简单 XML，以及非标准 Content-Type 下的 JSON；**请求体字段覆盖 query**。
- `mac` 标准化后参与匹配；缺少 `mac`/`pid` 或 MAC 非法 → 400；错误文案与 data 结构按测试。
- 库存不足 → 409；停止分发时新分配被拒（已有同 PID+MAC 记录仍返回原记录）。
- 同一 PID + MAC 已分配过 → 返回**原记录**，不消耗库存；首次分配按记录 ID FIFO 取该 PID 可用库存。
- PID 之间库存严格隔离；CORS 保留 `Access-Control-Allow-Origin: *`。
- 成功响应包含兼容字段：`pid`、规范化 `mac`、`display_code`、完整 `payload`、`assigned_at`、`source_batch`、`mode`。
- 设备接口调用会进入审计/请求记录（分配、重复返回、库存不足、分发停止）；日志行为见 `server/services/distribution-service.ts` 与既有测试。
- 修改前先读 `server/app.ts` 中冻结路由、`server/services/distribution-service.ts`、`server/domain/normalize.ts`、`server/services/auth-service.ts` 与相关测试；改后运行：
  `node scripts/verify-frozen-endpoints.mjs`（读取 `tests/fixtures/frozen-endpoint-baseline.json`，报告写 `artifacts/`）与相关 Vitest。

### 2.1 管理端接口（v2.1.0 清理后，当前唯一一套）

- **仍保留的当前路径**：auth（`login/logout/session`）、`time`、`overview`；`codes*`、`pids*`（仅备注导入留 `/api/admin/pids/remarks/import`）、`production-counters*`、`adb/*`、`telnet/*`；`record-schema`、`records/allocations`、`records/allocations/facets`、`records/logs`、`records/log-archives`、`records/logs/archive-import-rows`、`import-batches*`、`imports/preview`、`imports`、`imports/template`、`exports/allocations`、`exports/assigned`、`exports/pid-remarks`、`exports/logs`、`device-remarks/status`、`device-remarks/sync`。完整字段见 [docs/api.md](../docs/api.md)。
- **已移除（无路由、不返回旧 payload）**：`GET /api/admin/allocations`、`GET /api/admin/logs`、`GET /api/admin/log-archives`、`GET /api/admin/pids/remarks/export`、`POST /api/admin/import/preview`、`POST /api/admin/import`、`GET /api/admin/export/template`、`GET /api/admin/export/assigned`、`GET /api/admin/export/logs`。**已登录访问 → 404 `{success:false,message:'接口不存在'}`；未登录访问 → 仍先被 `/api/admin/*` 全局 preHandler 拦截返回 401**（不是 404）。替代：`records/allocations`、`records/logs`（聚合）、`records/log-archives`、`exports/pid-remarks`、`imports/preview`、`imports`、`imports/template`、`exports/assigned`、`exports/logs`。
- **别名/字段约定（不是兼容）**：分页只读 `pageSize`（`page_size` 忽略 → 回默认 20）；日志/日志导出只读 `actions`（单数 `action` 忽略 → 视为未过滤）；导入只读 camelCase `sourceBatch/defaultPid/environment/runKey/batchKey/fileName`，snake_case 静默忽略（不报 400），`fileName` 缺省/空白回退上传文件名。旧管理端没有原始日志读接口。

## 3. 库存、授权码与 PID

- 核心库存表 `auth_codes`：PID + DID 唯一；状态 `available` / `assigned`；已分配记录绑定 MAC、分配时间、来源批次与完整载荷。
- 已分配授权码禁止直接编辑，必须先解除绑定；解除绑定、删除、编辑都要操作密码 + 服务端强制校验。
- 编辑时服务端预检 PID + DID 唯一关系；编辑弹窗高亮相对原记录变化的字段，可重置；只有相对原记录有变化才允许提交编辑。
- 删除不可逆；已分配记录**可以直接删除**，其分配关系一并删除（仅“编辑”要求先解绑）；删除弹窗打开时必须**锁定待删除 ID 快照**，不能依赖后面会变化的表格选中状态；当前页删空时回退到有效页。
- PID 清单只展示存在授权码数据的 PID，按 PID 不区分大小写升序；库存 `>10` 绿、`1–10` 黄、`0` 红。
- 产品备注：本地备注存独立表 `pid_metadata`，与授权码数据隔离；支持行内编辑、`[{"pid":"...","remark":"..."}]` JSON 增量导入（`POST /api/admin/pids/remarks/import`）、全量备注导出（`GET /api/admin/exports/pid-remarks`）；提前导入的备注在对应 PID 有授权码后显示。配置 `deviceRemarksPull` 后从 Casdon 拉取云端产品备注并**云端优先**（云端 > 本地 > 空，统一读取视图 `effective_pid_remarks`）：有云端备注的 PID 在 PID 清单/授权码/记录/计数/导出中显示云端值，PID 清单带“云端”徽标且不可本地编辑（需在 Casdon 设备备注页修改）；本地编辑与导入只写 `pid_metadata` 作为兜底，不覆盖云端值；云端备注删除或拉取为空时自动回退本地；`updateRemark` 返回 `{pid,remark,remarkSource,localRemark}`，`importRemarks` 有云端覆盖时追加 `cloudOverridden`，导出为生效值（含仅云端 PID）。拉取失败保留上一次成功结果；状态/手动拉取见 `/api/admin/device-remarks/{status,sync}`，normal/mirror 都可用，令牌不落库/不返回。
- PID 可启动/停止新授权码分发（持久化在 `pid_distribution_controls`）；停止后同 PID+MAC 已有记录仍返回原记录，新分配拒绝。
- 可按 MAC 调设备领取接口申请授权码；“查看数据”跳 `/inventory?pid=...` 并自动筛选。

## 4. 生产计数

- 可同时为多个 PID 启动独立计数；启动必须填目标数量与生产备注；状态与进度存 `production_counters`，重启不丢。
- **只在首次成功分配授权码时 +1**；重复请求不计数；达到目标后继续累计并显示超出数量。
- 任务只提供“取消计数”：二次确认，取消删除任务及全部进度；启动/取消的审计说明保留操作发生时的实时数量、目标数量与备注。
- 独立页面每 2 秒刷新；运行总览展示活动计数摘要；不得在轮询/刷新时重建正在编辑的内容。

## 5. 批量导入与操作记录聚合

- 模板固定 `pid`、`did`、`license` 三列；其他列进入自定义载荷；文件完全无 `pid` 列时才使用页面默认 PID。
- 批次名可填；留空按显示时区 `yyyyMMdd_HHmm` 自动生成。导入固定走 `POST /api/admin/imports/preview`（只读）→ `POST /api/admin/imports`（camelCase 字段，`fileName` 缺省回退上传文件名）；流程固定“选文件 → 检查预览 → 明确确认导入”（无重复也要确认）；确认前不得写库。导入环境可选正式环境（默认，PID 不变）/测试环境（最终 PID 追加 `_test`）/开发环境（追加 `_dev`），检查后可切换且必须按新环境重新检查；后缀同时作用于文件 `pid` 与默认 PID，预览去重、批次行和库存均用最终 PID。配置文件 `importEnvironmentEnabled` 默认 `false`：不显示环境选择，且必须强制按正式环境导入；显式设为 `true` 才启用测试/开发环境。旧 `/api/admin/import/preview`、`/api/admin/import` 已移除。
- 预检查重复并区分：文件内重复、现有未分配、现有已分配；错误行、空表、缺列、损坏/非 xlsx 等须给可读错误与明细，且 **0 写入**（非 `.xlsx` 前端先拒绝，不发 preview）。
- **同 `sourceBatch` 默认合并**为同一业务批次：`batch_key='batch:'+sourceBatch`；累计 run 次数与新增/跳过/失败数量，保留首次/最近导入时间；`batchKey` 可显式隔离同名批次；`runKey` 幂等。
- **每次 run 只写一条摘要审计**（`audit_logs.action='imported', entity_type='import_batch'`），**禁止再逐条写 `imported`**；逐行结果/原因/错误在 `import_batch_rows`，按需懒加载。
- 旧库迁移时旧 `imported + entity_type='auth_code'` 行保留并回填为 legacy 批次/run/row；legacy 批次 `runCount=1`，不显示“合并 N 次”；后续对同一 legacy `sourceBatch` 追加导入可继续合并。
- 旧归档只读：不修改归档库；查询时把归档逐条 imported 按 `(date,message)` 聚合成历史摘要，并可懒加载原始行；归档行号必须保持原始归档序号（先 `ROW_NUMBER()` 后过滤，搜索最后一行仍显示 2000）。
- 归档只读：页面不自动刷新、不提供导出按钮、不可筛选导入结果（后端 `exports/logs?archive=` 仍可用，见 `docs/api.md`）；归档历史行无新结构的错误类型/源批次字段，不要伪造。
- 日志主库保留最近 90 天，程序启动检查一次 + 每 24h 检查；按月份写入 `data/audit-archives/audit-YYYY-MM.db`，确认归档写入完整后才删主库记录。

## 6. ADB / Telnet 授权写入

- 两种情况都必须走与设备领取相同的 `DistributionService` 分配流程（按读取到的网卡 MAC + PID）；分配后推送/写入/同步失败，**不得退回授权码**，必须说明保持已分配并记录失败原因；成功与失败都写审计。
- ADB：宿主 `PATH` 需有 `adb`；每 3 秒检测设备、可多选；网卡可下拉或自定义；`adb push` 后必须执行所选设备的 `adb shell sync`；重启需二次确认、不要密码、不写审计。
- Telnet：IP/端口（默认 23）/可选用户名密码；整份设置含密码存浏览器 `localStorage`；用 `base64` 保真写入 + `sync`；审计快照**不得包含密码**；重启二次确认、不要求密码、不写审计。
- 模板槽位固定 `{{pid}}`、`{{did}}`、`{{license}}`；ADB/Telnet 设置仅存浏览器本地，不存服务端配置。

## 7. 记录、导出与界面行为（业务层）

- 分配记录只显示成功分配；默认 `assigned_at DESC, id DESC`；支持搜索/PID/批次/排序/分页/选择导出/当前筛选导出/详情；分配记录与操作记录默认 5 秒节流自动刷新，抽屉打开/标签页隐藏/归档时暂停。
- 操作记录 `imported` 只来自批次汇总（同批一行），普通审计来自 `audit_logs`；动作多选只认 `actions`、搜索、分页、服务端排序；导出与查询使用同一聚合（13 列，每批 1 行带累计值）；当前路径 `GET /api/admin/records/logs`、`GET /api/admin/exports/logs`，归档列表 `GET /api/admin/records/log-archives`；旧 `/api/admin/logs`、`/log-archives`、`/export/logs` 已移除。
- 所有表格首列“序号”；分页表格跨页连续；授权码管理 PID/状态/搜索/页码/每页数量必须同步 URL，编辑/解绑/删除/刷新不丢上下文。
- 时间统一“存储 UTC、展示/导出/批次名按服务端显示时区”；前端必须经 `web/utils/time.ts`，不得直出后端 UTC 字符串。
- 不可逆操作（删除、解绑、取消计数、设备重启、导入/写入）必须二次确认并说明后果；不使用原生 `confirm/alert`。
- 任何失败（网络、HTTP、校验、导入行错误）必须有可读反馈、可重试或明细；不能静默吞错或假装成功。

## 8. 改业务行为时怎么确认

- 先找对应测试：`tests/device-api.test.ts`、`endpoint-contract.test.ts`、`admin-api.test.ts`、`records-api.test.ts`（14 项：含旧端点 404、别名忽略、imports camelCase、新导出/归档/模板）、`import-batch.test.ts`、`excel-import.test.ts`、`production-counter.test.ts`、`adb-service.test.ts`、`telnet-service.test.ts`、`db-migration.test.ts`。
- 不要通过改旧断言“让测试通过”来改变冻结行为；业务规则确需变化时，先让用户确认，再同步契约、测试、`.agents/`、docs 与页面文案。
- 页面/样式执行细节见 [frontend.md](frontend.md)；数据与迁移实现见 [backend-data.md](backend-data.md)。
