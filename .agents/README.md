# `.agents/` — 按需阅读的项目指引

本目录是项目给 AI / 维护者的**模块化规则与细节**。根 [AGENTS.md](../AGENTS.md) 只做路由；本目录按主题拆分，避免每次把全部细节塞进上下文。

> 这些是**当前规则**，不是历史快照。2026-12 页面重构的当时的规范、验收与测试报告在 [docs/page-redesign/](../docs/page-redesign/README.md)（顶部有 **v2.1.0 后续变更**补记：旧管理端接口/别名/404 回退移除、发行包 `DEPLOYMENT.md`、E2E 第 4 轮与 `QA_LEGACY_DATA_DIR`）。若本目录与源码/测试冲突，以源码与测试为准，并回来同步。

## 模块索引

| 文件 | 里面有什么 | 什么时候读 |
|---|---|---|
| [business-rules.md](business-rules.md) | 产品边界、冻结设备接口、库存/PID、生产计数、导入、ADB/Telnet、日志归档、密码与权限等**不可随意改的业务规则** | 改任何业务行为、接口、页面文案或校验前 |
| [architecture.md](architecture.md) | 技术栈、运行形态、目录职责、前后端分层、关键流程、依赖与扩展边界 | 第一次读代码、加模块/文件、判断逻辑该放哪时 |
| [frontend.md](frontend.md) | 前端页面/组件/样式/Tokens/FA 图标/API 适配/URL 状态/可访问性/响应式等**开发约定与禁止项** | 改 `web/`、样式、组件、交互、图标或前端测试时 |
| [backend-data.md](backend-data.md) | 数据库、v1–v4 迁移、备份/恢复、记录模型、云端备注与云端优先、导入批次聚合、日志 UNION、归档、导出、当前真实库状态与陷阱 | 改 `server/`、`shared/record-config.ts`、`shared/device-remarks.ts`、数据库/导入/日志/导出/迁移/备注读取时 |
| [configuration.md](configuration.md) | 配置优先级、CLI/环境变量/JSON、默认值、端口回退、时区、日志、数据目录、部署与独立打包、随包 `DEPLOYMENT.md` 与 workflow 校验 | 改启动参数、配置、部署、打包或排查端口/时区时 |
| [development.md](development.md) | 安装/构建/测试（30 文件 / 209 用例，含数据联动、镜像与云端备注）/旧 E2E 与 `QA_LEGACY_DATA_DIR`/baseline 退役/几何回归/文档维护、最低验证集、Windows 细节 | 写代码之后、跑测试、QA/E2E 失败、改文档结构时 |
| [pitfalls.md](pitfalls.md) | 高发回归点与排查清单（症状 → 根因/规则 → 证据/测试）；含旧接口/别名不得回归、imports camelCase、`DEPLOYMENT.md` 随包、E2E 基线源 | 任何修改前后快速自检；排查“以前修过”的问题 |
| [git-release.md](git-release.md) | 分支、版本/标签与自动构建、提交前检查、忽略文件/产物边界、文档重组约定 | 提交、发版、打包、清理仓库、改文档/`.gitignore` 时 |

## 推荐读取组合

- **只做小前端改动**：`frontend.md` → `pitfalls.md` → 对应组件/样式与 `tests/design-system.test.ts`。
- **改后端数据/接口**：`business-rules.md` → `backend-data.md` → `docs/api.md` / `docs/data-and-records.md` → 对应测试。
- **跑 E2E / 处理测试失败**：`development.md`（尤其“E2E 基线”）→ `pitfalls.md` → `tests/e2e/README.md`。
- **第一次接手**：根 [AGENTS.md](../AGENTS.md) → [README.md](../README.md) → `architecture.md` → `business-rules.md` → `pitfalls.md`。
- **维护文档 / 归档 / 提交**：根 `AGENTS.md` §5 → 本页 → [docs/README.md](../docs/README.md) → [git-release.md](git-release.md)。

## 维护这张地图

- 新增/重命名 `.agents` 文件：同步根 `AGENTS.md` 路由表与本页索引。
- 规则变更先改这里与当前 `docs/`；`docs/page-redesign/` 作为历史档案只追加日期补记，不静默改写。
- 不要把长代码片段或大段规范复制到这里；给路径与要点，让读者按需打开源码/规范。
