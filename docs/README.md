# 技术文档

> 产品功能说明在仓库根目录 [README.md](../README.md)。本目录只放**当前项目的技术文档**（当前版本 `2.4.0`）；2026-12 页面重构的规范、验收与测试档案已迁到 [page-redesign/](page-redesign/README.md)（历史快照，顶部有 v2.1.0 后续变更补记）。
>
> AI 协作入口是 [AGENTS.md](../AGENTS.md)；按任务拆分的开发规则与注意事项在 [.agents/](../.agents/README.md)。

## 当前技术文档

| 文档 | 讲什么 | 适合谁 / 什么时候 |
|---|---|---|
| [architecture.md](architecture.md) | 技术栈、运行形态、目录职责、前后端分层、关键业务流程、边界与扩展点 | 第一次读代码；设计新模块；确认逻辑该放哪 |
| [operations.md](operations.md) | 启动配置优先级、CLI/环境变量、端口回退、时区、数据目录、迁移/备份/恢复运维、独立发行（含 `DEPLOYMENT.md` 校验）、部署与安全边界 | 部署、启停排查、改配置、备份恢复、构建发行包 |
| [data-and-records.md](data-and-records.md) | 数据库结构与 v1–v4 迁移、云端备注表/视图与云端优先读取、记录模型配置、导入批次聚合、操作记录查询、审计归档、导出、当前真实库状态（动态）与 E2E 基线源；数据上报/归档同步与镜像导入数据语义 | 改数据库/导入/日志/导出/迁移/镜像/备注读取；理解记录与快照数据流 |
| [api.md](api.md) | **唯一保留兼容承诺**的冻结设备接口/健康检查；当前唯一一套管理端接口（记录/归档/批次/导入/导出/数据联动/云端备注）；v2.1.0 已移除旧管理端接口、旧别名与 404 回退 | 对接设备/管理 API；改接口或前端适配层 |
| [development.md](development.md) | 开发环境、脚本命令、30 文件 / 209 用例测试地图（含数据上报/镜像/云端备注）、旧完整 E2E 80/80 历史结果、baseline 套件退役、表单对齐回归、验证矩阵、文档维护与 Windows 注意 | 日常开发、写测试、排查失败、改文档结构 |
| [deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md) | **最终用户部署指引**（独立发行包根目录随附）：包内容、运行要求、启动/改密、验证、Windows 服务/Linux systemd、备份升级回滚、常见问题、安全清单 | 拿到独立发行包后部署/升级；不要求 Node.js 源码环境 |

## 2026-12 页面重构档案

这次管理后台重构的完整交付档案保存在 [page-redesign/](page-redesign/README.md)，属于**带日期的历史快照**：

> **后续变更（2026-12-24，v2.1.0）**：旧管理端接口、旧导出/template 路径、旧别名与前端旧后端 404 回退已全部移除，当前接口见 [api.md](api.md)；E2E 第 4 轮在 `2.1.0` 构建与 `QA_LEGACY_DATA_DIR` 只读基线源上重跑 **79/79 通过**（0 defects，1 条非阻断 A11Y-09 warning；axe 5 页 0 violations；含 D-15 的 2.1.0 构建）；独立发行包新增根目录 `DEPLOYMENT.md` 并由 tag workflow 校验。档案正文保留当时交付状态，相关结论以顶部补记与当前 `docs/` 为准。

> **后续变更（2026-12-28）**：导入页新增环境选择（默认正式环境；`importEnvironmentEnabled` 默认关闭）；登录页新增“记住账号和密码”复选框（`AUTH-09`，凭据仅在用户勾选且登录成功后保存于当前浏览器 `localStorage`，取消勾选立即清除）。当前 Vitest 为 **20 文件 / 100 用例**，完整 E2E 为 **80/80 PASS、0 defects、1 条非阻断 warning**（axe 5 页 0 violations；报告 `artifacts/e2e-report.json`）。

> **后续变更（2026-12-30，v2.3.0 数据联动）**：新增数据上报与本地镜像模式：常规模式可定时/手动向 Casdon 上报主库快照与按内容变化的归档；镜像模式（`deploymentMode: "mirror"`）禁用分发、不上报/不自动归档，通过 `/snapshots` 预览并导入完整离线包（自动备份、单事务替换数据与归档）。常规模式冻结设备接口不变，镜像模式不注册设备/分发相关路由（显式例外）。当时 Vitest 为 **26 文件 / 171 用例**；真实双服务端到端联调通过，新增页面浏览器冒烟与 axe 结果为本地 QA 记录，未重跑旧全量 E2E。

> **后续变更（2026-12-30，v2.4.0 云端产品备注 / schema v4）**：配置 `deviceRemarksPull` 后按周期（默认 30 分钟）或手动从 Casdon 拉取云端产品备注（normal/mirror 都启用；未配置禁用）；迁移 v4 新增 `cloud_pid_remarks`、`cloud_pid_remarks_meta` 与视图 `effective_pid_remarks`，所有备注读取改为云端 > 本地 > 空，本地编辑/导入仍只写 `pid_metadata` 作为兜底；新增管理接口 `/api/admin/device-remarks/{status,sync}`；PID 清单页新增云端状态条、“立即拉取”、云端只读徽标与导入 `cloudOverridden` 提示。当前 Vitest 为 **30 文件 / 209 用例**（干净克隆 207 passed + 2 skipped）；`yarn typecheck`/`yarn build`/冻结脚本/文档链接检查通过，真实双端 HTTP 联调与 PID 页浏览器冒烟通过，未重跑旧全量 E2E。

| 文档 | 内容 |
|---|---|
| [page-redesign/01-规范与改造清单.md](page-redesign/01-规范与改造清单.md) | 设计摘要、页面与交互改造、记录模型、导入批次聚合、迁移、接口适配、关键代码与扩展手册 |
| [page-redesign/02-design-system.md](page-redesign/02-design-system.md) | `Porcelain & Pine` 设计系统详版：HIG 引用、Tokens、对比度实算、组件/布局/交互/可访问性/图标/响应式、设计审查与残留项 |
| [page-redesign/03-验收清单.md](page-redesign/03-验收清单.md) | 逐项验收核对与证据索引 |
| [page-redesign/04-使用测试报告.md](page-redesign/04-使用测试报告.md) | 范围、环境、Vitest、迁移/聚合、三轮 E2E（v2.0.4 历史）、axe、缺陷与修复（含 D-15）、当时的兼容结论（旧接口保留等已被 v2.1.0 取代）、遗留风险与复现命令 |

> 日常改代码先看当前源码、测试与 `.agents/`；档案用于理解“当时为何这样设计/验收了什么”。若档案与现状冲突，以源码、测试和 `.agents/` 为准，并更新当前文档。档案中的 `artifacts/...` 是本地验收产物索引（已忽略、可重生成），正式数字与结论在 Markdown 中。

## 阅读路线

- **第一次接触项目**：根 [README.md](../README.md)（功能）→ 本文 → [architecture.md](architecture.md) → [.agents/business-rules.md](../.agents/business-rules.md) → [.agents/pitfalls.md](../.agents/pitfalls.md)。
- **准备开发**：根 [AGENTS.md](../AGENTS.md) → 任务对应的 `.agents/*.md` → [development.md](development.md) → 相关源码/测试。
- **部署/运维**：本文 → [operations.md](operations.md) → [.agents/configuration.md](../.agents/configuration.md)；迁移/恢复再读 [data-and-records.md](data-and-records.md)。
- **拿到独立发行包部署/升级**：直接看 [deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md)；需要了解配置/迁移/恢复原理再看 [operations.md](operations.md)。
- **接口对接**：本文 → [api.md](api.md)；设备冻结行为再读 [.agents/business-rules.md](../.agents/business-rules.md)。
- **接手前端/设计**：[.agents/frontend.md](../.agents/frontend.md) → [page-redesign/02-design-system.md](page-redesign/02-design-system.md) → [development.md](development.md) 的测试/几何回归 → 对应源码。
- **查当前测试结果**：[development.md](development.md)（Vitest 30 文件 / 209 用例；旧完整 E2E 80/80 仅作历史记录，报告 `artifacts/e2e-report.json`；第 4 轮 79/79 为历史记录）；**历史缺陷与沿革**：[page-redesign/04-使用测试报告.md](page-redesign/04-使用测试报告.md)（§4.5 为 v2.1.0 复跑）与 [page-redesign/README.md](page-redesign/README.md)。

## 文档与产物边界

- **入库存档**：`README.md`、`AGENTS.md`、`.agents/`、`docs/`（含 `page-redesign/`）、`deploy/DEPLOYMENT.md`（及 deploy 模板）、`tests/`（含 E2E 代码）、`scripts/`、源码与配置示例。
- **本地生成、不入库**：`.qa/`（隔离 QA 依赖/临时数据/日志）、`artifacts/`（E2E 报告、截图、axe JSON、迁移/对齐验证、live 数据快照等）、`data/`（运行数据库与备份）、`dist/`、`build/`、`release/`、日志与本地配置。详见根 [.gitignore](../.gitignore) 与 [.agents/git-release.md](../.agents/git-release.md)。
- 归档文档里的 `artifacts/...` 链接指向本地验收产物；可按 `development.md` 的命令重新生成。
- 最后整理：2026-12-30；项目版本 `2.4.0`（tag `v2.4.0`）。真实 `data/` 仍在被业务使用、计数会变化（以只读观测和 E2E 基线源为准）；测试/迁移/接口状态以当前源码、最新 `artifacts/` 与本文档为准，后续变更请同步本文与相关文档。
