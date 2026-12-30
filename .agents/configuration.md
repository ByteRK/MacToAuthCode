# 启动配置、端口、时区、发行与运行运维

> 完整运维说明：[docs/operations.md](../docs/operations.md)；最终用户部署指引：[deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md)。本页给改配置/部署时最需要记住的规则。当前版本 `2.4.0`（tag `v2.4.0`）。

## 配置来源与优先级

**命令行参数 > 环境变量 > JSON 配置文件 > 内置默认值**。默认读取“程序运行目录”的 `config.json`；`--config <path>` 可显式指定。示例见 `config.example.json`；配置文件中的相对 `dataDir`/`publicDir` 以配置文件所在目录为基准（见 `server/config.ts` 与 `tests/config.test.ts`）。显式指定但不存在/格式错误应拒绝启动，不要静默忽略。

### 关键 CLI 参数 / 环境变量

| CLI | 环境变量 | 说明 |
|---|---|---|
| `--host` | `AUTH_PLATFORM_HOST` | 监听地址，默认 `0.0.0.0` |
| `--port` | `AUTH_PLATFORM_PORT` | 默认 8080；占用/Windows 保留端口时顺序上探 |
| `--admin-user` | `AUTH_PLATFORM_ADMIN_USER` | 单管理员用户名，默认 `admin` |
| `--admin-password` | `AUTH_PLATFORM_ADMIN_PASSWORD` | 管理员登录密码；**生产必须改掉默认值** |
| `--operation-password` | `AUTH_PLATFORM_OPERATION_PASSWORD` | 授权码操作密码，必须与登录密码独立；编辑/解绑/删除校验，不回退登录密码 |
| `--data-dir` | `AUTH_PLATFORM_DATA_DIR` | 数据/备份/归档/迁移日志目录，默认 `./data` |
| `--public-dir` | `AUTH_PLATFORM_PUBLIC_DIR` | Web 静态资源目录（开发默认 `dist/public`，独立包为 `./public`） |
| `--app-name` | `AUTH_PLATFORM_NAME` | 启动日志中的系统名称（当前页面品牌/标题为固定文案，不读取该配置） |
| `--timezone` | `AUTH_PLATFORM_TIMEZONE` | IANA 时区名（如 `Asia/Shanghai`）；空值表示跟随系统时区；非法时区拒绝启动 |
| `--debug`（布尔开关） | `AUTH_PLATFORM_DEBUG` | 开启全部 HTTP 访问日志；默认仅格式化打印设备接口完整请求/响应 |
| `--config <path>` | — | 指定 JSON 配置文件 |

- 配置文件另有 `importEnvironmentEnabled`（默认 `false`，**仅配置文件**，无 CLI/环境变量）：`false` 时批量导入隐藏环境选择，登录/会话接口下发 `importEnvironmentEnabled:false`，服务端强制 `prod`；前端把页面内记忆的测试/开发选择复位为正式环境（当前没有 localStorage 等持久记忆）。只有显式设为 `true` 才显示测试/开发环境选项。非法值拒绝启动。
- 配置文件另有 `deploymentMode`（`normal` 默认 / `mirror`；非法或非字符串拒绝启动）与 `authDataUpload`（仅配置文件）：`url` 缺失/null/空串时彻底禁用上报（即使有 token），不为空时必须是绝对 http/https 前缀（到 Casdon 的 `/api/device/auth_code/auth_data/v1`，不能含空白/query/hash，尾部 `/` 自动去掉），此时 `token` 必填；`intervalMinutes` 默认 300、整数范围 1–1440，非法拒绝启动。镜像模式即使保留配置也不上报、不自动归档。
- 配置文件另有 `deviceRemarksPull`（仅配置文件，**无 CLI/环境变量覆盖**；normal 与 mirror 都启用）：`url` 缺失/null/空白（且为字符串）时彻底禁用拉取（不建定时器、不发请求，token 丢弃），此时 `intervalMinutes` 仍校验；配置后 `url` 必须是绝对 http/https 地址，不能含空白/query/hash/用户名/密码，去掉尾部 `/` 后路径必须以 `/api/device/auth_code/device_remarks/v1` 结尾（允许反向代理子路径前缀，尾部 `/` 自动去掉）；`token` 去首尾空白后必须非空；`intervalMinutes` 默认 30、整数 1–1440。非字符串 `url`/`token`、非法 url/token/interval 均拒绝启动，错误信息必须指明 `deviceRemarksPull.url` / `.token` / `.intervalMinutes`。`config.example.json` 默认禁用（url/token 空串、intervalMinutes 30）。
- 上报令牌与云端备注拉取令牌都只存在于配置对象中：不进入数据库、状态文件、状态接口、错误消息或日志（云端备注错误会去掉令牌与 `Bearer` 片段并截断）；不要把令牌写进 URL/README/测试/工单。`deviceRemarksPull.token` 必须与 Casdon `modules["device-remarks"].pullToken` 相同。新增配置测试时必须覆盖禁用/校验/镜像分支（`tests/device-remarks-config.test.ts`）。
- `package.json` 启动：`yarn dev`（先 build:web 再 tsx watch server）；`yarn start`（`node --experimental-sqlite dist/server/main.js`）；独立可执行文件 `AuthCodePlatform`。
- `AUTH_PLATFORM_*` 环境变量在测试/E2E 中可能残留：`tests/e2e` 启动应用时显式传 CLI 并清理 env；本地手动跑时注意命令行覆盖。
- 管理员默认值仅用于本地开发；**README 不展示默认密码**；生产必须在启动配置中分别设置强登录密码与操作密码。

## 端口与监听

- 默认 `0.0.0.0:8080`；管理后台/管理 API/设备接口/health 共用同一监听端口与最终 URL。
- 若端口被占用或落在 Windows 保留区间（`EADDRINUSE`/`EACCES`），服务从请求端口开始顺序上探并监听，在启动日志打印本机所有可访问 IP + 最终端口；不要硬编码最终端口到外部脚本，读取启动日志/配置。
- 可用 `netsh interface ipv4 show excludedportrange protocol=tcp` 查看 Windows 保留端口。当前完整 E2E 固定用 `18081`、几何回归默认 `18112`、开发 `8080`；`18080` 属于已退役的 baseline 套件，仅历史记录。不要占用 8080 做自动化。

## 时区与时间

- 常规存储统一 UTC 文本 `YYYY-MM-DD HH:MM:SS`（数据库、归档、设备接口、Excel 存储字段）；不得写入本地时间。例外：v4 云端产品备注的 `cloud_pid_remarks_meta` 同步时间与 `cloud_pid_remarks.updated_at` 使用 ISO 8601 UTC（与 Casdon 拉取协议一致），`GET /api/admin/device-remarks/status` 同；`remarkUpdatedAt` 云端来源为 ISO、本地来源仍为 `YYYY-MM-DD HH:MM:SS`，前端统一经 `web/utils/time.ts` 展示。
- 显示/导出/批次名统一按服务端显示时区（`--timezone`/env/config；默认系统时区）；`GET /api/admin/time` 下发 `{timeZone, offsetMinutes, now}`；前端只经 `web/utils/time.ts` 格式化。改时间逻辑需跑 `tests/time.test.ts`、记录/导出/E2E 时间断言。
- 批次自动名 `yyyyMMdd_HHmm` 使用同一显示时区；不要用进程本地时间的裸 `toISOString()` 拼批次名。

## 数据目录与日志

- `<dataDir>/auth-platform.db` + `-wal`/`-shm`；`<dataDir>/audit-archives/audit-YYYY-MM.db`；`<dataDir>/backups/pre-migration-*.db`、`restore` 的 `pre-restore-*.db`；`<dataDir>/migration.log`；常规模式 `<dataDir>/auth-data-upload-state.json`（原子写，不含令牌）；镜像模式 `<dataDir>/mirror-state.json`（current+最近 30 次导入历史）、`mirror-staging/`（30 分钟过期暂存）、`backups/pre-mirror-import-*.db` 与 `pre-mirror-import-*-archives/`（导入前安全备份）。
- 镜像模式必须独立部署、独立 `dataDir`，建议 `host: "127.0.0.1"`；导入会在不重启的情况下替换当前库数据与活跃归档目录，禁止指向真实供应商目录，也不要将镜像目录切回 `normal` 模式对外分发。恢复备份仍需停服；镜像导入使用独立事务与安全备份，不调用文件级 `restore`。
- 交付时真实 `data/` 已迁移 v3 并持续有业务使用（计数会变化，00:50 审计 33、后续观测 35；不要写死）；本版本首次以真实 `data/` 启动会自动升级到 v4（先 `VACUUM INTO` 备份 `backups/pre-migration-v3-*.db`，新增云端备注表/视图/默认 meta 行，不改旧表）；不要删除 WAL/SHM/backups 或将其加入 `.gitignore` 以外的误提交；测试只操作副本/`QA_LEGACY_DATA_DIR` 基线源，参见 [backend-data.md](backend-data.md)。
- 默认日志：仅设备接口完整请求/响应格式化打印；`debug` 模式启用全部 Fastify 访问日志。错误响应/迁移错误/失败审计必须可读、可追溯，不能静默。

## 构建、打包与部署

```bash
yarn build                 # typecheck + build:web + build:server
yarn package:standalone    # → release/AuthCodePlatform/（当前系统构建）
```

- 独立发行包包含可执行文件、`public/`、部署示例（`deploy/`）、`config.example.json` 与包根 `DEPLOYMENT.md`；不包含 `README.md`；Windows/Linux/macOS 需分别在对应系统上构建。tag workflow 的 macOS 构建使用 `macos-15-intel` 产 `macos-x64`（`macos-latest` arm64 runner 容量紧张，排队 15 分钟会取消；Apple Silicon 用 Rosetta 2 运行 x64 包），Windows x64 / Linux x64 / macOS x64 三资产；详见 `docs/operations.md §6.2`。
- **发行包根目录携带 `DEPLOYMENT.md`**：源文件 `deploy/DEPLOYMENT.md`（面向最终用户：包内容、运行要求、CLI/config 启动、改默认密码、验证 `/healthz`、Windows 服务/Linux systemd、备份升级回滚、常见问题、安全清单）；`yarn package:standalone` 复制到 `release/AuthCodePlatform/DEPLOYMENT.md`（与可执行文件、`public/`、`deploy/`、`config.example.json` 同级）；tag workflow 在 `Build Standalone Package` 后执行 `Verify Deployment Guide In Package`，缺文件或 `<1000` 字节即失败，之后才归档 zip/tar.gz。`deploy/` 源目录同时保留服务模板与 `DEPLOYMENT.md`。
- 服务示例：`deploy/windows/install-service.ps1`、`deploy/linux/auth-code-platform.service` + `auth-code-platform.env.example`；修改启动参数/环境变量时两份示例与 `config.example.json`、`docs/operations.md`、本文件同步。
- 改发行包内容、启动方式、服务安装、备份/升级/回滚步骤时同步 `deploy/DEPLOYMENT.md` 与 `docs/operations.md`；不要把 `DEPLOYMENT.md` 漏出包外或绕过 workflow 校验。**2026-12-24 01:36 已在 Windows 本机 `yarn package:standalone` 成功**：`release/AuthCodePlatform/` 含 exe、`public/`、`deploy/`、`config.example.json`、包根 `DEPLOYMENT.md`（11,206 B）；单文件 exe 冒烟 `/healthz` 200、`/login` 200、管理员登录 200；带 Cookie 旧路径全 404、未登录旧路径 401。**Linux/macOS 尚未实机打包**，由 tag CI 三平台验证；打包重建 `dist/` 为 01:36（同源码），E2E 报告基于 01:28 构建，结论不变。
- 版本号来自 `package.json`（当前 `2.4.0`），Vite 在构建时注入 `__APP_VERSION__`/`__BUILD_TIME__` 显示在页脚；服务端快照清单使用 `server/version.ts` 的 `APP_VERSION`，必须与 `package.json` 同步（测试已约束）。改版本/发版前必须重建 Web（详见 [git-release.md](git-release.md)）。
- 本地服务仅 HTTP、面向可信局域网；常规模式向 Casdon 上报、拉取云端产品备注应经 HTTPS 反向代理或受控私网；上报路由只暴露 `/api/device/auth_code/auth_data/v1/*` 并放开足够大小/超时，拉取路由需放行 `GET /api/device/auth_code/device_remarks/v1/remarks`（只读）；镜像模式仅用于本地查看，但云端备注拉取在 mirror 也可启用。修改部署文档与 `deploy/DEPLOYMENT.md` 时要同步这些边界。
