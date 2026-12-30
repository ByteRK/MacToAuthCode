# Git、版本、发版与仓库卫生

> 适用：提交、打包、发版、清理工作区、改 `.gitignore` / 文档结构前。

## 分支与当前状态

- 日常开发与更新在 `master`；`python-refactor` 仅保存重构前 Python 实现（不要恢复旧 Python 文件），`node-vue-refactor` 是历史分支。
- 当前 `package.json` 版本 **2.4.0**（tag `v2.4.0`）；`master` 上的提交、推送与标签状态以 `git log`/`git status` 为准（不要在文档里写死“未提交/已提交”）。不要把 HEAD 当作当前实现；提交前完整 review diff，避免把 live `data/`、`.qa/`、`artifacts/`、构建产物带进去。
- 不要凭记忆 `git reset --hard`/清理未跟踪业务文件；工作区可能有用户数据/备份（`data/` 已忽略）和交付物。

## 版本与自动构建

- 版本号唯一来源：`package.json` 的 `version`（当前 **2.4.0**），跟随 2.x；`v1.1.x` 及更早是重构前历史序列。`2.4.0` 新增云端产品备注拉取、云端优先与 schema v4；`2.3.0` 含数据上报、归档同步、本地镜像模式与数据快照导入；`2.2.0` 含登录“记住账号和密码”与可配置的导入环境 PID 后缀；`2.1.0` 含旧管理端接口/别名/404 回退移除（破坏性管理 API 变更）与发行包 `DEPLOYMENT.md`。服务端 `server/version.ts` 的 `APP_VERSION` 必须与 package.json 同步。
- `vite.config.ts` 构建时把版本注入 `__APP_VERSION__`（页脚显示）与构建时间；**改版本后必须重新 `yarn build`/`build:web`**，否则运行时仍是旧版号。
- 推送**任意 Git tag** 触发 `.github/workflows/build-on-tag.yml`：Windows/Linux/macOS 分别构建独立包并创建/更新对应 GitHub Release。构建步骤：`yarn install --frozen-lockfile` → `yarn test`（CI 干净克隆无 `data/`：预计 207 passed + 2 skipped）→ `yarn package:standalone` → **`Verify Deployment Guide In Package`**（`release/AuthCodePlatform/DEPLOYMENT.md` 存在且 ≥1,000 字节，否则失败）→ 归档 → Release。**macOS 用 `macos-15-intel` 产 `macos-x64`**：`macos-latest`/arm64 runner 容量紧张，排队 15 分钟未启动会被取消（2026-12-24 实测）；`macos-15-intel` 支持到 2027-08，Apple Silicon 经 Rosetta 2 运行。不要改回 `macos-latest`，除非确认容量恢复并且确实需要原生 arm64 包。
- **tag 名必须与 `package.json` 版本一致**：当前 `version=2.4.0` → `v2.4.0`（历史 `2.3.0` → `v2.3.0`、`2.2.0` → `v2.2.0`、`2.1.0` → `v2.1.0`、`2.0.4` → `v2.0.4`）。发版前先提交版本更新，再打同版本 tag；不要用不一致的 tag 触发构建。工作流不校验版本一致性，需人工保证。
- 发版前至少：`yarn typecheck`、`yarn test`（30 文件 / 209 用例）、`yarn build`（重建 Web 使 `__APP_VERSION__` 为 2.4.0）、`yarn package:standalone`（在目标系统或 CI 上）并核对 `release/AuthCodePlatform/` 内容：`AuthCodePlatform(.exe)`、`public/`、`deploy/`、`config.example.json`、**`DEPLOYMENT.md`**（包根）与页脚版本；设备/迁移/数据联动/云端备注相关再跑冻结基线与相关测试（`node scripts/verify-frozen-endpoints.mjs`、`tests/device-api`/`endpoint-contract`/`mirror-routes`/`data-upload`/`mirror-import`/`device-remarks-*`），完整旧 E2E 仅在需要时用 `QA_LEGACY_DATA_DIR` 基线源。
- 本机验证（2026-12-24 01:36，Windows）：`yarn package:standalone` 成功；`release/AuthCodePlatform/` 的 `DEPLOYMENT.md` 为 11,206 B；单文件 exe 冒烟 `/healthz` 200、`/login` 200、管理员登录 200；带 Cookie 9 条旧管理端路径全 404、未登录 `GET /api/admin/allocations` 返回 401。打包过程重建 `dist/`（01:36:09/11，同源码），E2E 第 4 轮报告仍对应 01:28 构建，不改变结论。Linux/macOS 尚未本机验证，由 tag workflow 三平台构建负责。

## 提交前检查

1. `git status --short` + `git diff --stat`：只含预期源文件/测试/文档；确认 `.agents/`、`docs/`、`scripts/`、`tests/fixtures/`（冻结基线）、`deploy/DEPLOYMENT.md` 等当前改动已纳入（新文件可能显示为 untracked）；`.qa/`、`artifacts/`、`data/`、`dist/`、`release/`、`build/`、`config*.json`（示例除外）、日志应被忽略。
2. `git diff --check`：无空白错误（Windows CRLF warning 可接受，只要无真实错误）。
3. 按 [development.md](development.md) 的验证矩阵执行；代码改动至少 `yarn typecheck` + `yarn test`；涉及构建产物/UI 时 `yarn build`；必要时跑 E2E 与几何回归。
4. 确认没有临时文件：`.work/`、`.inspect/`、`.tmp/`、调试脚本/输出、`.admin-api-pretty.ts` 等；`docs/` 中没有旧路径（`docs/0[1-4]`）残留。
5. 不要提交 `data/`（数据库、WAL/SHM、备份、归档、迁移日志）、`node_modules/`、`dist/`、`build/`、`release/`、日志、`.qa/`、`artifacts/`、`.env*`、本地配置、`.tsbuildinfo`、IDE/OS 垃圾。
6. 提交说明写清业务/技术改动与验证；不要声称跑过没跑的测试。

## `.gitignore` 约定（2026-12-24 重新梳理）

- 依赖：`node_modules/`。
- 构建：`dist/`、`build/`、`release/`、`coverage/`、`*.tsbuildinfo`、`.vite/`、`.cache/`。
- 运行数据/密钥：`data/`、`config*.json`（`!config.example.json`）、`.env*`（`!.env.example`）、`*.db`/`*.db-wal`/`*.db-shm`/`*.sqlite*`。
- 本地 QA 与验收产物：`.qa/`（隔离依赖/临时数据/日志/现场）、`artifacts/`（E2E 报告、截图、a11y、几何报告、迁移日志；可重新生成）、`.work/`、`.inspect/`、`.tmp/`、`playwright-report/`、`test-results/`。
- 日志与临时：`*.log`、`*.pid`；编辑器/OS：`.idea/`、`.vscode/`、`.fleet/`、`.history/`、`*.swp`、`.DS_Store`、`Thumbs.db`、`Desktop.ini`、`~$*`。
- **要提交**：`README.md`、`AGENTS.md`、`.agents/`、`docs/`（含 `docs/page-redesign/` 档案）、`deploy/`（含 `DEPLOYMENT.md` 与服务模板）、`tests/`（含 `tests/e2e/` 代码与 `tests/fixtures/` 冻结基线）、`scripts/`、`web/`、`server/`、`shared/`、`tools/`、`config.example.json`、`package.json`、`yarn.lock`、配置文件、`.github/`、`.gitignore`。
- 正式测试/验收结论沉淀在 `docs/page-redesign/` 与当前 `docs/development.md` 的 Markdown；`artifacts/` 不入库，文档中指向它的路径是本地证据索引，可由测试命令重生成（E2E 第 4 轮报告、截图等以最新本地产物为准）。
- 修改忽略规则后运行 `git check-ignore -v <path>` 核对（如 `.qa/package.json`、`artifacts/e2e-report.json`、`data/auth-platform.db` 应命中）；不要误忽略 `docs/`、`.agents/`、`tests/e2e/`、`config.example.json`。

## 文档结构维护（本次重组后的约定）

- **README.md**：只写产品功能/流程/业务规则 + 底部文档指引；技术内容不进 README。
- **docs/**：当前技术文档 + `page-redesign/` 重构档案；根目录技术文档由 `docs/README.md` 索引；`page-redesign/README.md` 说明档案边界、证据策略与 v2.1.0 后续变更。
- **deploy/DEPLOYMENT.md**：最终用户部署指引，随发行包根目录交付；由 `tools/build-standalone.mjs` 复制、tag workflow 校验；与 `docs/operations.md` 同步维护。
- **AGENTS.md**：AI 路由入口（红线 + 任务路由 + 最小验证 + 维护规则）；不堆长细节。
- **`.agents/`**：当前可执行规则/细节/注意事项；根 `AGENTS.md` 路由到这里。
- 移动/重命名文档后：全仓搜索旧 `docs/0x` / `AGENTS.md §` / 旧文件名并更新相对链接；更新三个索引（`docs/README.md`、`docs/page-redesign/README.md`、`.agents/README.md`）与根 `AGENTS.md`；只提交源码/测试/文档与必要的脚本，不提交本地证据目录。
- 历史快照不静默改写；交付后重要变更追加日期记录（D-15 追加到 `docs/page-redesign/02` §11 与 `04` §4.4；v2.1.0 旧接口清理/部署指引/E2E 第 4 轮追加在 `page-redesign/README.md` 顶部与 01/03/04 顶部“后续变更”注记，旧正文结论保留为当时交付状态）。
