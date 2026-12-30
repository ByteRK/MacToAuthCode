# 前端规则与注意事项

> 范围：`web/**`、`shared/record-config.ts` 的渲染相关部分、前端测试。
> 深度设计规范（含 HIG 引用、对比度实算与审查）：[docs/page-redesign/02-design-system.md](../docs/page-redesign/02-design-system.md)；本次设计历史背景见 [docs/page-redesign/README.md](../docs/page-redesign/README.md)。

## 1. 视觉与样式集中化（硬约束）

- 视觉语言：apple-design 指导的 **Porcelain & Pine**（暖灰画布、瓷白表面、松墨主色、低饱和语义色）；支持系统暗色与 `prefers-reduced-motion`；桌面固定 244px 侧栏，≤1024px 收为顶栏 + 离屏抽屉，≤768px 记录切换为卡片。
- **所有样式只在 `web/styles/`**：
  - `tokens.css`：Design Tokens，唯一原始视觉值来源（颜色、字号、间距、圆角、阴影、动效、z-index…）。
  - `base.css`：reset、全局排版/焦点、工具类；`components.css`：共享组件与壳；`element.css`：Element Plus 变量映射与内部控制/图标桥接；`fontawesome.css`：本地 FA 子集；`pages-*.css`（含 `pages-snapshots.css`：数据快照页、数据上报卡与镜像徽标）：页面布局与领域样式；`index.css` 汇总入口。
  - **页面与组件禁止 `<style>` / `<style scoped>`**；禁止散落 hex/rgb/hsl 与随意字号（直接用 token 或 `color-mix()` 派生）；禁止静态内联视觉样式；禁止恢复旧 `web/styles/design-system.css`。
- 改颜色/字号/间距/圆角前先读 `tokens.css`；新值必须同时考虑浅色/深色、对比度、`prefers-contrast: more` 与 reduced-motion。改 token 或共享组件后必须更新规范/测试并按需复跑视觉。
- 新页面样式按领域追加到对应 `pages-*.css`；页面顶层沿用 `PageHeader → ContentCard → StatePanel / RecordTable / AppPagination` 结构；不要复制一套卡片/表格/按钮。

## 2. 表单对齐（D-15，务必保持）

- 字段纵向结构统一 `.field-stack`：`display:flex; flex-direction:column; align-items:stretch; justify-content:flex-start; gap:6px`；顺序为 标签 → 控件 → `.field-hint` / `.field-error`。
- 多列表单外层 `.form-grid`（SchemaForm）与 `.import-fields`（批量导入）必须 `align-items:start`；行高由最高字段决定，剩余高度留在字段底部。
- **不要把 `.field-stack` 改回 `display:grid` 自动行**：Grid 自动行 + 父级 stretch 会把多余高度分配到控件行，单侧 hint/error 会使相邻输入框下移或变高（2026-12-24 用户反馈修复）。
- 守卫：`tests/design-system.test.ts` 第 5 项；真实 Chrome 几何回归 `scripts/verify-form-alignment.mjs`（1848×918，13 项断言 top/height delta=0，覆盖 Telnet/ADB/Import/库存弹窗及 host error 场景）。改表单样式/布局后复跑。
- 新增成对字段时保留 label/hint 结构；不要用固定高度/绝对定位“补丁”来对齐。

## 3. 图标（FontAwesome 7 Pro 本地子集）

- 只用 `web/assets/fontawesome/` 中的本地 FontAwesome 7 Pro 子集（仅 Solid classic face），来源 `D:\HelloWorld\HTML\FontAwesome\font_awesome_7_pro`（商业授权）；`web/styles/fontawesome.css` 是生成/映射样式，当前 `APP_ICONS` = 100 语义键（82 主注册 + 18 别名，83 唯一 glyph）。
- 通过 `AppIcon`（`web/components/AppIcon.vue`）+ `web/components/icons.ts` 的语义键使用；Element Plus 内部可视图标已在 `element.css` 用 FA 桥接（包括按钮 loading spinner、下拉/清除/分页/复选框等）。
- **禁止**引入 `lucide-vue-next`、`@element-plus/icons-vue`、heroicons、iconify、font-awesome-vue 等图标包；禁止在 `.vue` 写业务内联 `<svg>`；禁止在 `icons.ts` 之外写 `fa-*` class。
- 新增语义图标：补齐本地子集 glyph 与 `icons.ts` 映射，运行 `tests/design-system.test.ts`（会检查 APP_ICONS 是否全部存在于本地 FA 子集）。

## 4. 数据访问与状态

- 视图**禁止直接 `fetch` / 拼 `/api/...` 字符串**；统一调用 `web/api/*` 领域适配器（`authApi/dashboardApi/pidsApi/codesApi/countersApi/importApi/recordsApi/hardwareApi/exportsApi/dataUploadApi/mirrorApi/deviceRemarksApi`）。`mirrorApi.preview` 必须以 Blob/File body + `Content-Type: application/gzip` 发送 `.tar.gz`，不能手工改 multipart；`deviceRemarksApi.status()/sync()` 只走 `/api/admin/device-remarks/status|sync`，令牌不在前端出现。
- `client.ts` 归一错误为 `ApiError`（`status`、`code`、`message`、`details`）；字符串 JSON body 自动带 `Content-Type: application/json`（不要破坏）；非 FormData/URLSearchParams/Blob 之外的下载与 401 逻辑集中处理。
- 401（除 login/session/logout 外受保护请求）→ 全局 `auth:expired` → 清会话、Toast「登录已失效，请重新登录」、`/login?redirect=当前页`；重登回原页。登录失败只做 inline `role=alert`，不弹全局 Toast。
- 登录页“记住账号和密码”：仅在用户显式勾选且登录成功后，把管理员账号和密码写入当前浏览器 `localStorage`（键 `auth-platform:remembered-login`），下次进入登录页自动填入并回显勾选；登录失败不写入，取消勾选立即清除。实现集中在 `web/utils/rememberedLogin.ts`，禁止把凭据写入 Cookie、URL、日志或其它表单；操作密码仍不得预填。该本地便利选项已在登录页提示“公用设备请勿勾选”，守卫为 `tests/remembered-login.test.ts`、E2E `AUTH-09` 与 `A11Y-02`。
- 会话与权限：`stores/session.ts` 缓存 `deploymentMode/distributionEnabled`（登录/会话接口下发，旧 payload 缺失按 `normal/true` 回退）；`router.ts` 的 `meta.modes` 守卫与 `navigation.ts` 的 `modes`/`allowsDeploymentMode` 过滤；`/snapshots` 仅镜像模式，`/adb-writer`、`/telnet-writer` 仅常规模式，直接访问不匹配时重定向 `/`。登录后跳转只允许站内路径（`utils/authRedirect.ts` 校验，拒绝 `//`、`/\`、登录循环；sessionStorage 记住被拦截的站内深链，登录成功/退出时清除）。
- 视图禁止 `ElMessage` / `ElMessageBox` / 原生 `confirm/alert`；统一使用 `useToast`、`ConfirmDialog`、`AppDialog`、`AppDrawer`。
- **没有旧后端 404 回退（v2.1.0 起）**：`recordsApi` / `importApi` 直接请求当前路径，404 按普通 `ApiError` 走错误态；核心列表不再回退 `/api/admin/allocations`、`/logs`、`/export/*`，`schema()` 不再 404 回退本地配置，`listBatches` 不再 404 返回空列表，`importApi.commit` 不再为旧后端补默认字段，`legacyLogToRecord` 已删除。
- **当前路径约定**：记录 `/api/admin/records/{allocations,allocations/facets,logs,log-archives,logs/archive-import-rows}`；批次 `/api/admin/import-batches*`；导入 `/api/admin/imports/preview`、`/imports`、`/imports/template`；导出 `/api/admin/exports/{allocations,assigned,pid-remarks,logs}`；数据联动 `/api/admin/data-upload/{status,run}`、`/api/admin/mirror/{status,preview,import}`；其余沿用 `/pids*`、`/codes*`、`/production-counters*`、`/adb/*`、`/telnet/*`。旧 `/api/admin/allocations`、`/logs`、`/log-archives`、`/pids/remarks/export`、`/import*`、`/export/*` 已移除（404），不要在适配器或页面里加回；查询只传 `pageSize`/`actions`，不要传已移除的 `page_size`/单数 `action`，导入字段只传 camelCase。
- 页面渲染元数据以随包 `shared/record-config.ts` 为初始值，`GET /api/admin/record-schema` 成功后替换；schema 请求失败时保留随包元数据（同一份共享配置，不是旧后端兼容回退）。其他数据请求失败显示错误/重试（例如最近批次失败显示错误，不再回退空列表）。

## 5. 页面状态、列表与交互约定

- 列表页遵循统一状态机：首次加载 skeleton → 空态/错误态（可重试）→ 有数据；后台刷新不闪骨架、失败保留旧数据并给 inline 失败提示 + 重试；请求用序号/同 key 合并防竞态。
- **URL 状态**：授权码管理 PID/状态/搜索/页码/每页数量；分配记录筛选/排序/分页；操作记录筛选/归档/排序/批次；批量导入批次/默认 PID 等按页面既有约定同步；编辑/解绑/删除/刷新后尽量保留筛选上下文，浏览器返回不产生多余历史。
- **表格首列“序号”**：分页表跨页连续 `(page-1)*pageSize + index + 1`；无分页按当前展示顺序；记录页移动端卡片同样显示序号。
- 选择：桌面/卡片选择状态用 key 集合同步，切换断点时按现有实现清空/同步；翻页后清空选择；**删除等弹窗打开时锁定 ID 快照**，不能读后续会变的选中状态。
- 排序：默认降序，首次点击切换升序；非默认列可回默认；排序变化回第 1 页，并与 `aria-sort`/URL 一致。
- 分页：`AppPagination` 封装 Element 分页；默认 20，记录/批次常用 20/50/100；每页数量变化的控件必须可访问（`AppPagination` 自动给内部下拉加 `aria-label="每页条数"`）。`AppPagination` 内部分页下拉不能回退为无名称控件。
- 自动刷新：`useAutoRefresh` 默认 5 秒，`throttleMs` 从**请求开始**计时（不能从结束计时，否则隔拍跳过）；标签页隐藏/抽屉打开/归档只读/编辑中等场景通过 `pause` 暂停；操作记录用 `mergeOperationRecordPage` 同 key 就地合并，不能追加重复批次行；其余列表在翻页/筛选变化时重置状态。
- 批量导入的环境选择：默认“正式环境”；可选项/后缀来自 `shared/import-environment.ts`（测试环境 `_test`、开发环境 `_dev`）。切换环境时必须让旧预览失效并自动重新检查（重复校验按最终 PID），确认导入必须使用生成该预览时的 `environment`；预览/结果需展示环境，默认 PID 也适用后缀规则。显示开关来自会话的 `importEnvironmentEnabled`（`session.state`，由登录/会话接口下发，未下发按 `false`）：只有 `true` 才渲染选择器与环境徽标；为 `false` 时不渲染，请求强制 `prod`，并把页面内记忆的测试/开发选择复位为正式环境；不要把该选择写入 localStorage 等持久存储。
- 详情/弹层：`AppDrawer` / `AppDialog` 封装焦点陷阱、Esc、返回触发焦点、body 滚动锁；关闭后 Element Plus 的隐藏抽屉 DOM 可能仍在，**测试/脚本必须用 `.app-drawer.open, .el-drawer.open` 或 `:visible`，不要裸 `.app-drawer`**；`RecordFilters` 的 `/` 快捷键只被**真正可见**的 overlay/drawer/dialog/移动导航阻断（不能简单 `querySelector('.el-drawer')`）。
- 移动端：≤768px 记录表格切卡片（`RecordTable` 输出 `.record-card`，桌面表不同时渲染）；移动导航抽屉打开后 `main` 需 `inert`、Tab 焦点锁在侧栏、Esc/关闭按钮/遮罩关闭并还焦点到菜单按钮、释放滚动锁。

## 6. 可访问性与反馈

- 唯一 `h1`（PageHeader），登录/404 同样；按钮/图标按钮/输入/选择/表格/分页有可访问名称；`RecordTable` 可接受 `tableLabel`（未传时默认“数据表格”，新页面建议传具体名称）。
- 表单必须有 `<label for>` 或 `aria-label`；错误用 `role="alert"` + `aria-invalid` + `aria-describedby`；空态/错误/加载/成功反馈不能只靠颜色。
- 焦点可见（`:focus-visible` 2px ring + 偏移）；skip-link 首 Tab 可见并可跳 `#main-content`；弹层焦点陷阱/关闭归还；键盘可达：Tab 顺序、Enter/Esc、`/` 聚焦当前页搜索框（输入框/可编辑元素内不劫持；抽屉/弹窗/移动导航打开不劫持）。
- 最近批次卡等“整个按钮内含丰富可见文本”的控件**不要再加不一致的 `aria-label`**（会触发 axe `label-content-name-mismatch`）；需要说明时让可见文本完整，或把补充词放进可见/sr-only 内容使可访问名称包含全部可见文字。
- 镜像模式界面：侧栏/移动顶栏显示“镜像模式”标记，隐藏 ADB/Telnet、上报区、设备接入卡与分发按钮；`SnapshotsView` 必须保留“预览 → 确认（含将清除本地全部数据的明确警告）→ 导入”两步，成功后刷新 `current/history`，历史含当前并标“当前”；不提供 URL/token 编辑，不显示令牌。常规总览“数据上报”卡只通过适配器读取状态/触发立即上报，不改配置。
- 云端产品备注界面（PID 清单页增强，不新增页面/导航/路由）：仅当 `status.configured === true` 时在内容卡片工具栏附近显示云端状态条（`云端备注 N 条`、`已同步：<formatDateTime 或 尚未同步>`、失败时简短错误可截断/加 title、“立即拉取”按钮）；同步中按钮禁用并显示 spinner，成功用返回 status 更新并重新加载 PID 列表，失败用 `errorMessage` Toast 且刷新状态显示错误；刷新列表同时刷新状态。`row.remarkSource === 'cloud'` 的行只展示备注文本 + “云端”徽标（`database` 图标，不新增 glyph），**不可点击/不可编辑**，桌面与移动卡片都处理；title 说明“云端备注优先，请在 Casdon 设备备注页修改”。提交本地备注后按返回的 `remark/remarkSource` 更新行；若保存后返回来源为 cloud 且与本地保存值不同，Toast 提示云端优先并刷新列表（不再撤销）；正常仍保留“撤销”，撤销时同步 `remarkSource`，云端来源跳过撤销。导入 Toast 在 `result.cloudOverridden > 0` 时追加“N 条由云端备注优先”。样式只追加在 `web/styles/pages-workbench.css`，只用 tokens/`color-mix()`，无原始 hex/rgb/hsl、无 `<style>`、无内联视觉样式、无直连 API。
- 日期时间只能经 `web/utils/time.ts`（`formatDateTime*` / `formatDate` / `formatTimeOfDay`）转换；UTC+8 显示由服务端时区下发，不得模板直出后端 UTC。

## 7. 前端验证与测试

```bash
yarn typecheck
node ./node_modules/vitest/vitest.mjs run tests/design-system.test.ts tests/record-config.test.ts tests/merge-records.test.ts
yarn build:web
# 浏览器回归（需启动应用；见 scripts/verify-form-alignment.mjs / tests/e2e/README.md）
node scripts/verify-form-alignment.mjs
node tests/e2e/run.mjs --suite=full --port=18081    # 先设置 QA_LEGACY_DATA_DIR 指向只读旧基线源；见 .agents/development.md §3
```

- 静态约束在 `tests/design-system.test.ts`（6 项）：无 Lucide/其他图标包、APP_ICONS 均在本地子集、无 `<style>`/内联静态样式、样式文件齐全且新样式表无原始色值、视图无原始 `/api/`/fetch/ElMessage、`/` 遮罩守卫、skip-link/inert/aria-current、表单对齐、快照页约束；`tests/auth-mode.test.ts`（14 项）覆盖模式会话/路由/导航/适配器；`tests/device-remarks-ui.test.ts`（9 项）覆盖云端备注适配器行为、PID 页云端状态条/只读云端行/徽标/导入提示静态约束与 `pages-workbench.css` 仅 tokens/`color-mix()`。新增页面/弹窗已用真实 Chrome 冒烟与 axe（`.qa/tmp/` 结果，不提交）；本次 PID 页改动未重跑旧全量 E2E。
- 真实浏览器 E2E 覆盖布局/断点、键盘/axe、主题、表单状态、异常等；测试代码在 `tests/e2e/`，隔离依赖/临时现场在 `.qa/`（忽略），产物在 `artifacts/`（忽略）。详细运行与基线陷阱见 [development.md](development.md)、[pitfalls.md](pitfalls.md)。
- 设计规范与视觉变更：同步 `docs/page-redesign/02-design-system.md`（它是历史快照，重要补丁可追加复审记录）与当前 `.agents/frontend.md`/测试；不要把规范细节搬回 README。
