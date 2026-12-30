# 运维与部署

> **文档定位**：当前版本（`2.4.0`）的配置、启动/停止、数据目录、迁移与恢复、日志、独立打包与发布（含发行包随附的最终用户部署指引）、故障排查；面向“把服务稳定跑起来并安全升级”。
> **适用读者**：部署/运维管理员、发版负责人、需要排查运行问题的维护者与 AI 代理。
> **最后更新**：2026-12-30（v2.4.0，新增云端产品备注拉取与 schema v4；数据上报、镜像模式与数据快照是 v2.3.0）。命令与行为以 `package.json`、`server/config.ts`、`server/db/cli.ts`、`tools/build-standalone.mjs` 与 `.github/workflows/build-on-tag.yml` 为准；最终用户部署见 [deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md)，历史验收证据见 [page-redesign/04-使用测试报告.md](page-redesign/04-使用测试报告.md)。

## 1. 部署形态与前置条件

| 项 | 要求 / 说明 |
|---|---|
| Node.js | `>= 22.5.0`（`package.json#engines`；验收环境 22.20.0）。使用内置 `node:sqlite`，启动/运行时出现 SQLite experimental warning 属正常 |
| 包管理 | Yarn 1.22.22（`packageManager: yarn@1.22.22`）；不要用 npm/pnpm，不要提交 `package-lock.json` |
| 操作系统 | Windows、Linux、macOS；独立发行包必须在**目标操作系统**上分别构建（CI 三平台矩阵） |
| 网络 | 本地仅 HTTP，面向可信局域网；设备与管理后台共用监听端口；常规模式向 Casdon 上报数据、拉取云端产品备注时应经 HTTPS 反向代理或受控私网；管理后台本身**没有 HTTPS** |
| 实例 | 单进程、单实例；不要多个进程共享同一 `dataDir`；恢复备份前必须停止服务；镜像模式应使用独立 `dataDir`（推荐仅回环监听） |
| 磁盘 | `dataDir` 可写；需为数据库（含云端备注与同步状态）、WAL、`backups/`、`audit-archives/`、`mirror-state.json`、`mirror-staging/` 与备份留空间；审计归档按月增长 |
| 宿主机工具 | ADB 写入需 `adb` 在服务进程 `PATH` 中；Telnet 仅需网络可达；两者不需要在浏览器安装插件 |
| 时区 | 存储始终 UTC；显示时区默认取系统时区，可用 `--timezone`/`AUTH_PLATFORM_TIMEZONE`/配置 `timezone` 指定 IANA 名称 |
| 验证环境 | Windows 10.0.26300 + Node 22.20.0 + Yarn 1.22.22 + Chrome 159；Linux/macOS 有 CI 三平台构建配置，但本轮未实机验收（详见 `page-redesign/04` §2/§7） |

**三种运行方式**（同一份代码，入口均为 `server/main.ts`）：

```bash
# 开发：先构建 Web，再 tsx watch 服务端（前端改动需重新 build:web）
yarn install
yarn dev

# 构建产物：dist/server/main.js + dist/public；从仓库根目录执行
yarn build
yarn start                      # = node --experimental-sqlite dist/server/main.js

# 独立发行：Node SEA 单文件 + public/ + deploy/ + DEPLOYMENT.md + config.example.json
yarn package:standalone         # 输出 release/AuthCodePlatform/（脚本内部先执行 yarn build）
```

- `yarn build` = `yarn typecheck && yarn build:web && yarn build:server`；Web 产物在 `dist/public/`，服务端在 `dist/server/`（`tsc -p tsconfig.server.json`）。
- 由源码运行（`yarn start`）时，默认 `publicDir` 为 `cwd/dist/public`、`dataDir` 为 `cwd/data`、配置为 `cwd/config.json`；**应从仓库根目录启动**，否则需显式 `--public-dir`/`--data-dir`。
- 独立可执行文件（SEA）下，默认 `config.json`、`data/`、`public/` 均相对**可执行文件所在目录**，与服务工作目录无关，适合注册为系统服务。
- **发行包携带部署指引**：`yarn package:standalone` 现在会把 `deploy/DEPLOYMENT.md` 复制到发行包**根目录**，与 `AuthCodePlatform(.exe)`、`public/`、`deploy/`、`config.example.json` 同级；tag workflow 在 `Build Standalone Package` 之后执行 `Verify Deployment Guide In Package`，`release/AuthCodePlatform/DEPLOYMENT.md` 缺失或小于 1,000 字节即构建失败，之后才归档 zip/tar.gz。`deploy/` 源目录保留服务模板（Windows 服务脚本、Linux systemd）与 `DEPLOYMENT.md`；最终用户（不装 Node.js）看根目录 `DEPLOYMENT.md` 即可完成启动、改密、验证、注册服务、备份升级回滚。
- **本机打包与冒烟（2026-12-24 01:36）**：已在 Windows 本机执行 `yarn package:standalone` 成功：`release/AuthCodePlatform/` 含 `AuthCodePlatform.exe`、`public/`、`deploy/`、`config.example.json` 与包根 `DEPLOYMENT.md`（11,206 B）；单文件 exe 冒烟 `/healthz` 200、`/login` 200、管理员登录 200；带 Cookie 的 9 条旧管理端路径全 404、未登录 `GET /api/admin/allocations` 返回 401。打包过程重建 `dist/`（01:36:09/01:36:11，同源码）；E2E 第 4 轮报告基于 01:28 构建（同源码、2.1.0），结论不变。Linux 与 macOS x64 由 tag workflow 构建（见 §6.2）；macOS x64 包可在 Apple Silicon 上通过 Rosetta 2 运行。

## 2. 配置

### 2.1 优先级与来源

**命令行参数 > 环境变量 > JSON 配置文件 > 内置默认值**（`server/config.ts` → `loadConfig`）。

- 配置文件：显式 `--config <路径>`（缺失、非 JSON、非对象或已知字段类型错误 → **拒绝启动**）；未指定时读取 `<runtimeDir>/config.json`（不存在则忽略）。`runtimeDir` 在 SEA 下为可执行文件目录，否则为 `cwd`。`--config` 后无取值也拒绝启动。
- 相对路径：`dataDir`/`publicDir` 来自**配置文件**时相对配置文件所在目录解析；来自 CLI/环境变量时相对 `cwd`；默认值相对 `runtimeDir`。
- `databasePath` 不可单独配置，固定为 `<dataDir>/auth-platform.db`。字段示例见 `config.example.json`；`readJsonConfig` 只读取下表已知字段并校验类型，未知字段被忽略。
- **独立发行示例**：`config.example.json` 的 `publicDir: "./public"` 面向 `release/AuthCodePlatform/`（`public/` 与可执行文件同级）。若把示例复制为仓库根目录 `config.json` 用于 `yarn start`，需将 `publicDir` 改为 `./dist/public`（或不配置该项，走默认 `cwd/dist/public`）。
- 最终用户只需看发行包根目录 `DEPLOYMENT.md`（源：`deploy/DEPLOYMENT.md`）；本文件保留完整技术细节、源码部署与迁移/恢复机制。

### 2.2 配置项速查

| 配置键 | 命令行 | 环境变量 | 默认值 / 说明 |
|---|---|---|---|
| — | `--config <file>` | — | 默认 `<runtimeDir>/config.json`；显式指定必须存在且合法 |
| `appName` | `--app-name` | `AUTH_PLATFORM_NAME` | `授权码分发平台`；启动日志中的应用名，不能为空（页面品牌/标题当前为固定文案，不读取该配置） |
| `host` | `--host` | `AUTH_PLATFORM_HOST` | `0.0.0.0`；非空；`0.0.0.0`/`::` 时启动日志列出所有可访问 IP |
| `port` | `--port` | `AUTH_PLATFORM_PORT` | `8080`；必须是 1–65535 整数；被占用或 Windows 保留时顺序上探 |
| `adminUser` | `--admin-user` | `AUTH_PLATFORM_ADMIN_USER` | `admin`；不能为空 |
| `adminPassword` | `--admin-password` | `AUTH_PLATFORM_ADMIN_PASSWORD` | **源码内置默认值存在**（`server/config.ts`）；生产必须覆盖 |
| `operationPassword` | `--operation-password` | `AUTH_PLATFORM_OPERATION_PASSWORD` | **源码内置默认值存在**，与登录密码独立；生产必须覆盖为不同强密码 |
| `dataDir` | `--data-dir` | `AUTH_PLATFORM_DATA_DIR` | `runtimeDir/data`；启动时自动 `mkdir -p` |
| `publicDir` | `--public-dir` | `AUTH_PLATFORM_PUBLIC_DIR` | SEA：`runtimeDir/public`；否则 `runtimeDir/dist/public`；不存在则不注册静态页 |
| `debug` | `--debug` / `--debug=<bool>` | `AUTH_PLATFORM_DEBUG` | `false`；接受 `1/true/yes/on` 与 `0/false/no/off`（不区分大小写），其他值报错 |
| `importEnvironmentEnabled` | — | — | `false`；**仅配置文件**（布尔值或 `1/true/yes/on`、`0/false/no/off` 字符串）。默认关闭：批量导入隐藏环境选择并强制按正式环境导入（PID 不追加后缀）；显式设为 `true` 才显示测试/开发环境选项；非法值拒绝启动 |
| `timezone` | `--timezone` | `AUTH_PLATFORM_TIMEZONE` | 系统时区；IANA 名称（如 `Asia/Shanghai`）；空串=跟随系统；非法名称拒绝启动 |
| `deploymentMode` | — | — | `normal`（默认）或 `mirror`；仅配置文件。`mirror` 禁用授权码分发/ADB/Telnet/分发开关/计数启停，不上报、不自动归档，提供“数据快照”导入页；非法值拒绝启动 |
| `authDataUpload.url` | — | — | 仅配置文件；可留空以彻底禁用上报。非空时必须为绝对 http/https 前缀（到 `/api/device/auth_code/auth_data/v1`，无空白/query/hash，尾部 `/` 会去掉） |
| `authDataUpload.token` | — | — | 仅配置文件；`url` 为空时忽略（可为空）；`url` 非空时必填。来自 Casdon“数据管理 → 数据源”一次性显示的令牌；不得写入日志/状态/文档 |
| `authDataUpload.intervalMinutes` | — | — | 仅配置文件；1–1440 整数，默认 300（5 小时）。启动后先执行一次再按周期；手动“立即上报”随时可用 |
| `deviceRemarksPull.url` | — | — | 仅配置文件；可留空以彻底禁用云端备注拉取（token 丢弃，`intervalMinutes` 仍校验）。非空时必须为绝对 http/https 地址，无空白/query/hash/用户名密码；去掉尾部 `/` 后路径必须以 `/api/device/auth_code/device_remarks/v1` 结尾（允许反向代理子路径前缀） |
| `deviceRemarksPull.token` | — | — | 仅配置文件；`url` 为空时忽略；`url` 非空时去首尾空白后必须非空。必须与 Casdon 配置 `modules["device-remarks"].pullToken` 相同；不得写入数据库/日志/状态接口/工单 |
| `deviceRemarksPull.intervalMinutes` | — | — | 仅配置文件；1–1440 整数，默认 30；启动后约 100ms 先拉取一次，之后按周期；normal 与 mirror 模式都启用；手动“立即拉取”随时可用 |

> **默认凭据只用于本地开发**：`adminUser` 默认 `admin`；登录密码与授权码操作密码在 `server/config.ts` 中都有内置默认值（见该文件 `loadConfig` 的 `adminPassword`/`operationPassword` 行）。生产部署必须通过环境变量、受限权限的配置文件或服务环境文件分别覆盖两者，且两者不相同；不要把默认值写进 README、日志或工单。登录密码只保护管理后台，操作密码用于编辑/解绑/删除授权码，二者均由服务端校验。
>
> 凭据通过启动参数传入时可能出现在进程列表/服务定义中；Linux 建议用 `EnvironmentFile`，Windows 服务脚本会把密码写入 `binPath`，需限制主机管理员权限。凭据不入库，也没有后台修改入口。

### 2.3 端口回退与访问地址

`listenWithPortFallback` 从请求端口向上尝试到 65535，只在 `EADDRINUSE` 或 `EACCES` 时继续；其他错误直接失败。发生切换时日志会打印 `端口 X 不可用，已自动切换到端口 Y。`，随后打印 `应用名 已启动，可通过以下地址访问：` 及全部 URL（`0.0.0.0`/`::` 时包含 `127.0.0.1` 与非 internal 的 IPv4/IPv6 地址）。管理后台和设备接口使用**同一个最终端口**。

```powershell
# 查看 Windows 保留端口范围（保留端口占用也可能报 EACCES）
netsh interface ipv4 show excludedportrange protocol=tcp
```

防火墙/安全组需按**实际监听端口**放行；若依赖固定端口，启动后核对日志。管理端若只允许本机访问，可设 `--host 127.0.0.1`（此时只打印该地址）。

### 2.4 日志开关

- 默认：Fastify 访问日志关闭；只对 `POST /api/device/authorize` 格式化打印 `[设备授权请求]`，包含时间（显示时区）、请求方法/URL/IP/头/query/解析后的 body、响应状态/头/body。
- `debug` 按 CLI > 环境变量 > 配置文件的优先级取生效值，为真时启用 Fastify 全量请求日志；设备授权日志仍打印。
- 设备授权日志含 MAC、完整载荷与授权码内容；生产终端/服务日志应按敏感数据保护，不要公开上传。

### 2.5 数据联动配置（常规模式 / 镜像模式）

**常规模式向 Casdon 上报**（`config.json` 片段）：

```json
{
  "deploymentMode": "normal",
  "authDataUpload": {
    "url": "https://casdon.example.com/api/device/auth_code/auth_data/v1",
    "token": "由 Casdon 数据源页生成",
    "intervalMinutes": 300
  }
}
```

- `url` 缺失/null/空串时不启用上报：不建定时器、不生成临时快照、不发任何网络请求（即使配置了 token）。`url` 非空而 token 缺失、周期非法或地址格式错误时启动失败。`config.example.json` 默认留空禁用，避免误上报。
- 运行总览显示上报状态与“立即上报”；状态接口不返回 token。一次上报先按内容变化上传归档，再上传只含 `manifest.json` 与 `main.db` 的快照包；归档不会每 5 小时整包重复传。失败只记录，不阻塞授权码业务，下一周期用最新状态重试。
- 公网反代必须终止 TLS，允许上传路由的请求体大小与合理超时；仅需暴露 `/api/device/auth_code/auth_data/v1/*` 上传路径，管理员页面与下载使用 Casdon 自己的地址。

**本地镜像模式**（独立部署、独立 `dataDir`，建议 `host: 127.0.0.1`）：

```json
{
  "deploymentMode": "mirror",
  "host": "127.0.0.1",
  "port": 8080,
  "dataDir": "./mirror-data"
}
```

- 镜像模式即使保留 `authDataUpload` 也不会上报；不注册设备授权、ADB/Telnet、PID 分发开关、生产计数启停路由，服务层也拒绝分配；不运行自动审计归档。数据库/归档只由“数据快照”页的预览确认导入更新。
- 导入只接受 Casdon 下载的完整 `.tar.gz` 包；先校验、暂存、预览，确认后在单事务内替换数据并替换当前归档目录，同时写入 `<dataDir>/backups/pre-mirror-import-<stamp>.db` 与 `<stamp>-archives/` 安全备份。导入无需重启，旧会话保持有效。
- **不要把 `deploymentMode` 改回 `normal` 并复用同一数据目录对外服务**；镜像库来自供应商快照，如需恢复正常分发请使用新的部署与数据目录。

### 2.6 云端产品备注拉取配置（normal / mirror 都可用）

在 Casdon 服务台“设备备注”页维护全局 PID 产品备注，并在 Casdon 配置文件 `modules["device-remarks"].pullToken` 设置拉取令牌后，在 Mac 侧 `config.json` 增加：

```json
{
  "deviceRemarksPull": {
    "url": "https://casdon.example.com/api/device/auth_code/device_remarks/v1",
    "token": "<与 Casdon modules[\"device-remarks\"].pullToken 相同>",
    "intervalMinutes": 30
  }
}
```

- **仅 JSON 配置文件**，无 CLI/环境变量覆盖。`url` 缺失/null/空白时彻底禁用拉取（不建定时器、不发请求，token 丢弃）；`url` 非空而 token 为空、地址不合规或周期非法时启动失败，并给出指明 `deviceRemarksPull.url`/`.token`/`.intervalMinutes` 的错误。`config.example.json` 默认留空禁用。
- 配置后启动约 100ms 先拉取一次，之后每 `intervalMinutes` 分钟自动全量拉取（`GET <url>/remarks`，Bearer 令牌，默认 30s 超时，响应上限 2 MiB / 5000 条）；定时失败只写状态与日志（`[云端备注] 定时拉取失败：…`），不阻塞业务。**normal 与 mirror 模式都启用**，不依赖上报配置或 `deploymentMode`。
- PID 清单页仅在 `configured:true` 时显示云端状态条（`云端备注 N 条`、已同步时间、失败原因、“立即拉取”）；接口 `GET /api/admin/device-remarks/status` 与 `POST /api/admin/device-remarks/sync` 见 [api.md §6.8](api.md#68-云端产品备注拉取schema-v4)。
- **令牌安全**：只存在于配置对象中，不进入数据库、状态接口、日志或错误消息；`last_error` 与日志中的错误均去掉令牌与 `Bearer` 片段并截断。拉取路径只读，不提供任何写入 Casdon 的能力；URL 建议 HTTPS 反向代理或受控私网，反代需放行 `GET /api/device/auth_code/device_remarks/v1/remarks`。
- 云端拉取的备注保存在主库 v4 表 `cloud_pid_remarks`，同步状态在 `cloud_pid_remarks_meta`；不新增状态文件。首次以本版本启动旧 v3 库时自动迁移到 v4（迁移前备份 `backups/pre-migration-v3-*.db`），既可用于新部署，也支持升级既有常规/镜像实例。
- **镜像模式**：导入完整快照会整体替换 `cloud_pid_remarks` 与 `cloud_pid_remarks_meta`（状态与数据一致），状态接口随后立即反映导入快照的云端备注；若镜像实例也配置了 `deviceRemarksPull`，下一次定时/手动拉取会以 Casdon 当前数据替换导入的云端备注。不需要云端备注时把 `url` 留空即可。

## 3. 启动、停止与健康检查

- 启动顺序：加载配置 → 打开数据库并自动迁移（失败即退出）→ 注册服务/路由/归档定时器 → 端口回退监听 → 打印访问 URL。启动失败时 `main.ts` 打印错误并 `process.exit(1)`。
- 健康检查：`GET /healthz` 无鉴权返回 200 `{"success":true,"message":"ok"}`（不读写业务数据）；可用于负载/服务探活，不能替代数据库/磁盘检查。
- 登录检查：浏览器打开启动日志中的 URL → `/login`；或 `POST /api/admin/login` 后调用 `GET /api/admin/session`（见 [api.md](api.md#3-管理端鉴权与会话)）。
- 停止：由服务管理器（Windows 服务 / systemd）或结束进程。程序未注册自定义信号处理器；SQLite WAL 保证已提交事务持久化。**恢复备份前必须先确认服务已停止**（SQLite 无法跨平台可靠检测空闲连接）。
- 服务模板：
  - Windows：`deploy/windows/install-service.ps1`，参数 `-ServiceName`（默认 `AuthCodePlatform`）、`-Port`、`-AdminUser`、`-AdminPassword`（必填）、`-OperationPassword`（必填）、`-TimeZone`；内部用 `sc.exe create/start` 注册为自动启动服务，exe 路径相对脚本 `../../AuthCodePlatform.exe`（即发行目录内）。脚本把密码写入服务 `binPath`。
  - Linux：`deploy/linux/auth-code-platform.service`（`WorkingDirectory=/opt/auth-code-platform`、`ExecStart=... --host 0.0.0.0 --port 8080`、`EnvironmentFile=/etc/auth-code-platform.env`、`Restart=on-failure`）与 `deploy/linux/auth-code-platform.env.example`（登录/操作密码、可选时区）。模板**未设置 `User=`**，默认以服务管理器默认用户运行；生产建议改用专用低权限用户并确保其对 `/opt/auth-code-platform/data` 有读写权限。参考 `/etc/auth-code-platform.env` 权限设为仅 root/服务用户可读。
- 修改 `package.json` 的 `version` 后必须重新构建 Web，页脚版本号才会更新（构建时注入 `__APP_VERSION__`）。

## 4. 数据目录、迁移与恢复

### 4.1 数据目录内容

| 路径（相对 `dataDir`） | 说明 |
|---|---|
| `auth-platform.db` | 主数据库（SQLite，WAL 模式）；另有同名 `-wal`、`-shm` 运行时文件 |
| `backups/` | 自动迁移前快照 `pre-migration-v{from}-{UTC时间}.db`、恢复前安全快照 `pre-restore-{UTC时间}.db`、镜像导入前安全快照 `pre-mirror-import-{UTC时间}.db` 及归档目录备份 `pre-mirror-import-{UTC时间}-archives/` |
| `migration.log` | 迁移/恢复追加日志（`[ISO UTC] INFO/ERROR ...`），也记录恢复操作 |
| `audit-archives/audit-YYYY-MM.db`（`-wal`/`-shm`） | 超过 90 天的审计日志按月归档库；只读查询，归档文件不要手工修改 |
| `auth-data-upload-state.json` | 常规模式上报状态（最近尝试/成功/错误、最近快照 ID、已上传归档哈希/大小/行数）；原子写，不含令牌 |
| `mirror-state.json` / `mirror-staging/` | 镜像模式当前快照与最近 30 次导入历史；待确认的快照预览暂存（默认 30 分钟过期）。仅镜像导入会替换这些内容 |
| 配置/备份/日志 | `config.json` 默认在可执行文件/`cwd` 旁，不在 `data/` 内；`data/` 已被 `.gitignore` 忽略 |

**业务备份不是自动的**：程序只在“已有库需要迁移”、`restore` 前与镜像导入前生成一致性快照，**没有定时备份任务**。生产请定期做停服冷备（同时保存 `auth-platform.db` 与 `-wal`/`-shm`）或使用 SQLite 在线备份/`VACUUM INTO` 生成一致性单文件快照并异地保存；不要在服务运行时只复制主库文件而丢弃 WAL。完整备份还应包含 `audit-archives/`、`mirror-state.json` 与镜像相关的备份目录。备份含有授权码、MAC 与审计数据，应按敏感文件保护。

### 4.2 自动迁移与手动迁移

- 每次 `new Database(...)`（服务启动、`yarn db:migrate`）自动检查并执行待迁移；已是最新则不改动、不新建备份。
- 存在旧库且有 pending 时：先 `VACUUM INTO <dataDir>/backups/pre-migration-v{from}-{UTC yyyyMMdd-HHmmss}.db`，校验文件非空、`PRAGMA quick_check = ok`、至少一张表；备份失败即中止迁移（pending 迁移的 DDL/DML 均未执行，仅写 failed 台账与 `migration.log`）。
- 每个 pending 迁移在单独 `BEGIN IMMEDIATE` 事务中执行；成功后写 `schema_migrations` 的 `applied`、checksum、耗时，并更新 `schema_meta.schema_version`；失败回滚，写 `failed` 行（含错误与备份路径）、追加 `migration.log`，抛 `MigrationError` 中止启动，旧结构与数据保持不变。
- 校验：已应用迁移的 checksum 与当前程序不一致、台账含未知版本、`schema_meta` 版本超前、台账版本高于实际结构 → 拒绝启动。**已发布的 v1–v4 迁移不可修改**；后续结构变化只能新增版本号并重新构建。当前 `LATEST_SCHEMA_VERSION = 4`：交付时的 v3 库首次启动会自动升级到 v4（先 `VACUUM INTO` 备份为 `backups/pre-migration-v3-<UTC>.db`，仅新增云端备注表/视图/meta 行，不改写旧表）。

```bash
yarn db:status                      # 只读：有效版本、台账、pending、备份、日志路径、checksum
yarn db:status --json               # 机器可读；checksum 异常时退出码 1
yarn db:migrate                     # 手动迁移（与启动自动迁移同一实现）；旧库先自动备份
yarn db:restore <backup.db> --force # 恢复备份（先停服；见 4.3）
```

- 等价于 `node ./node_modules/tsx/dist/cli.mjs server/db/cli.ts <cmd>`；构建后也可用 `node dist/server/db/cli.js`。CLI 支持 `--db <file>`、`--data-dir <dir>`、`--json`、`--force`、`--help`；退出码 `0` 成功、`1` 失败/校验错误、`2` 用法错误。
- **CLI 不读取 `config.json`**：`dataDir` 取 `--data-dir`，否则 `AUTH_PLATFORM_DATA_DIR`，否则 `cwd/data`；`--db` 直接指定数据库（未给 `--data-dir` 时备份/日志写到数据库所在目录）。若生产用配置文件/启动参数指定了自定义数据目录，执行 CLI 时必须显式传 `--data-dir` 或 `--db`，否则会操作错误的库。
- 幂等：重复 `migrate`/启动返回 `applied: []`、无新备份；旧日志回填由 `legacy_audit_log_id UNIQUE` 保证不重复。`failed` 历史行保留，重试成功后追加新的 `applied` 行。

### 4.3 恢复备份（Runbook）

`yarn db:restore <backup.db> [--force]`（或 `... restore <backup> --db <file> --force`）按 `server/db/restore.ts` 执行：

1. **先校验备份**：存在、非空、可只读打开、`quick_check = ok`、含 `auth_codes` 表、`schema_meta` 版本不高于当前程序支持（v4）；不合格不触碰目标库。
2. **WAL 保护**：目标存在且 `-wal` 非空且未加 `--force` → 拒绝并提示先停服。即使 WAL 为空，也**必须先停服**（`--force` 只是确认已知情，不能保证运行中的服务不写入）。
3. **安全快照**：目标存在时用 `VACUUM INTO` 生成 `backups/pre-restore-{UTC}.db` 并校验；失败即中止，不覆盖目标。
4. **原子替换**：复制备份到临时文件，移除目标 `-wal`/`-shm` 后 `rename` 覆盖（Windows 下必要时先删目标再改名）；随后重新校验恢复结果。
5. **失败回滚**：恢复后校验失败时尝试用安全快照回滚并给出说明；结果与错误写入 `migration.log`。返回 `backupPath/databasePath/safetyBackup/schemaVersion/restoredAt`。

操作步骤：

```bash
# 1) 停止服务（Windows 服务 / systemctl stop；确认无进程占用数据库）
# 2) 查看可用备份与当前状态；注意自定义 dataDir 要显式传入
yarn db:status --data-dir <dataDir>
# 3) 恢复（建议先做一份当前库的冷备/异地备份；恢复流程自身也会生成 pre-restore 安全快照）
yarn db:restore <dataDir>/backups/pre-migration-v2-20261223-163155.db --force --data-dir <dataDir>
# 4) 验证并重启服务
yarn db:status --data-dir <dataDir>
# 启动服务后检查 /healthz、登录、数据计数；必要时 tail migration.log
```

- 恢复旧版本备份（如 v2/v3）是受支持的降级路径：恢复后的库没有新表；**下次启动会自动重新迁移并再次备份**（v2→v4 回填旧 `imported` 日志；v3→v4 创建云端备注表并以空表开始），不要手工补表。
- 恢复后应重启服务；重启后旧登录会话失效（进程级会话密钥），需要重新登录。
- 不要手工编辑 `schema_migrations`/`schema_meta`/checksum；校验失败时优先使用匹配版本的程序或从备份恢复。

### 4.4 当前真实数据状态（动态；2026-12-24 快照）

- `data/` 已于 **2026-12-24 00:31:55（Asia/Shanghai，UTC 16:31:55）** 首次自动迁移到 v3；`data/migration.log` 有备份与 `migration applied v3` 记录；备份为 `data/backups/pre-migration-v2-20261223-163155.db`（241,664 B，v2 全量快照）。
- 截至 **00:50:53** 的只读快照（`artifacts/live-data-state.json`，本地验收产物）：`auth_codes=297`、`audit_logs=33`、`pid_metadata=3`、`pid_distribution_controls=3`、`production_counters=0`、`import_batches=2`、`import_batch_runs=2`、`import_batch_rows=22`。旧基线 297 授权码 / 91 已分配 / 2 个 legacy 批次 / 22 行保留；操作员于 00:43:14 与 00:44:01 启动并取消一次生产计数（PID `123456`、目标 100、备注“测试”），新增 2 条审计（31→33）。
- `data/` 是**生产运行数据**且仍在被业务持续使用：`audit_logs` 等计数会继续变化（00:50 快照为 33；后续最新观测为 35，曾测试生产计数/分发开关），**不要写死 33/logs 13，也不要删除、重置、覆盖或用于测试**。查看现状请用只读 `yarn db:status`/只读查询（勿在服务运行时直接复制单文件）。
- 完整 E2E 不再直接复制 live `data/`：使用 `QA_LEGACY_DATA_DIR` 指向由 `data/backups/pre-migration-v2-20261223-163155.db` + `data/audit-archives/` 重建的只读基线源（旧基线 297/31/91/22/2、logs 11、归档 2310），见 [development.md §5.5](development.md#55-当前-e2e-基线与-qa_legacy_data_dir必读)。
- 旧归档 `data/audit-archives/audit-2026-08.db` 未被修改：4,309 行在查询层聚合为 2,310 行（2,001 条旧 `imported` → CIOT 2,000 + Excel 1 两条摘要），只读。
- **本版本首次启动会迁移到 v4**：交付时真实主库仍是 v3（`schema_meta=3`）；启动后自动升级并生成 `data/backups/pre-migration-v3-<UTC>.db`，新增 `cloud_pid_remarks`/`cloud_pid_remarks_meta`/`effective_pid_remarks`（云端表为空、meta 为默认行），既有 5 张业务表与导入台账数据不变。云端备注配置默认禁用，未配置时不会有拉取请求。

## 5. 日志与可观测性

| 来源 | 位置 / 行为 |
|---|---|
| 启动与运行日志 | stdout/stderr：应用名与访问 URL、端口回退警告、`已自动归档 N 条审计日志。`、归档失败 `审计日志自动归档失败，主库数据未删除：...`；由服务管理器或重定向保存，程序不自动轮转文件 |
| 设备授权日志 | 每次 `POST /api/device/authorize` 打印 `[设备授权请求]` JSON（含时间显示时区、请求/响应头、解析后 body、状态码）；含授权码载荷，敏感 |
| Fastify 调试日志 | 仅 `debug: true` 时开启；生产保持关闭 |
| `migration.log` | 迁移/恢复的 INFO/ERROR 追加记录（UTC ISO 时间），位于 `dataDir` |
| 业务审计 | `audit_logs`（主库保留最近 90 天）→ `audit-archives/audit-YYYY-MM.db`（只读）；后台“操作记录”页（`/api/admin/records/logs`）与归档列表（`/api/admin/records/log-archives`）可查；v2.1.0 已移除原始日志读接口 |
| 云端备注拉取 | 定时拉取失败打印 `[云端备注] 定时拉取失败：<脱敏错误>`（不含令牌）；成功/失败/最近尝试时间、版本、数量与脱敏错误持久化在 `cloud_pid_remarks_meta`，通过 `/api/admin/device-remarks/status` 查看 |
| 数据库状态 | `yarn db:status` 查看版本、台账、pending、备份、checksum；无需启动服务 |

- 审计归档：启动时检查一次，之后每 24 小时一次；按 **UTC** 截止时间与 UTC 月份归档；先写归档库并逐行校验，再从主库事务删除，失败不删除主库。归档失败不会中止服务，日志中可见错误；重启可再次触发检查。
- 健康监控建议：`/healthz` 存活、监听端口、`dataDir` 磁盘余量与 WAL 体积、`db:status` 版本/checksum、日志目录可写。没有内置 Prometheus/指标端点。

## 6. 升级、独立打包与发布

### 6.1 版本与标签

- 页面版本号来自 `package.json#version`（当前 `2.4.0`，tag `v2.4.0`），`vite.config.ts` 构建时注入 `__APP_VERSION__`；服务端快照清单的 `appVersion` 来自 `server/version.ts` 的 `APP_VERSION`，必须同步更新（测试会校验与 `package.json` 一致）。**改版本后必须重新构建 Web 与服务端**，否则页脚/快照版本仍是旧值；当前 `dist/` 已重建。
- 标签名必须与 `package.json` 版本一致（当前 `2.4.0` ↔ `v2.4.0`；历史 `2.3.0` ↔ `v2.3.0`、`2.2.0` ↔ `v2.2.0`、`2.1.0` ↔ `v2.1.0`、`2.0.4` ↔ `v2.0.4`）。工作流本身**不校验**二者是否一致，发布前人工核对。`v2.4.0` 新增云端产品备注拉取、云端优先与 schema v4；`v2.3.0` 新增数据上报、归档同步、本地镜像模式与数据快照导入；`v2.2.0` 为登录“记住账号和密码”与可配置的导入环境 PID 后缀；`v2.1.0` 含管理端旧接口/别名/回退移除的**破坏性接口变更**，旧脚本迁移需指向 [api.md §1](api.md#1-总览与约定) 与 [§6.5](api.md#65-已移除的旧管理端接口一律-404)。

### 6.2 自动构建与发布（`.github/workflows/build-on-tag.yml`）

- 触发：推送**任意 tag**（`on.push.tags: ["*"]`）；`permissions: contents: write`。
- 构建矩阵：`windows-2025`（windows-x64，zip）、`ubuntu-latest`（linux-x64，tar.gz）、`macos-15-intel`（macos-x64，tar.gz）；Node 22 + Yarn 缓存；`yarn install --frozen-lockfile` → `yarn test`（CI 干净克隆无 `data/`：预计 **207 passed + 2 skipped**；本地含 `data/`：**30 文件 / 209 用例**）→ `yarn package:standalone` → **`Verify Deployment Guide In Package`**（`release/AuthCodePlatform/DEPLOYMENT.md` 必须存在且 ≥1,000 字节）→ 归档为 `AuthCodePlatform-<tag>-<artifact>.(zip|tar.gz)` → 上传 workflow artifact。**macOS 为何用 Intel runner**：GitHub 托管 `macos-latest`/arm64 runner 容量紧张，排队 15 分钟未启动会被取消（2026-12 实测连续 3 次）；因此选用支持到 2027-08 的 `macos-15-intel` 构建 macOS x64 包，Apple Silicon 通过 Rosetta 2 运行。不要改回 `macos-latest` 除非确认 arm64 容量恢复且需要原生包。
- `release` job 下载全部 artifact，用 `gh release create` 或 `gh release upload --clobber` 创建/更新 Release 并附带资产。
- 标签发布前提：`package.json` 版本已更新并提交、全量测试通过、仓库处于可构建状态；构建是 `yarn test`（不含 E2E）加独立打包。`v1.1.x` 及更早标签属于重构前历史序列。

### 6.3 本机独立打包

`yarn package:standalone`（必须在目标 OS 执行）：先 `yarn build` → esbuild 将 `server/main.ts` 打成 CJS（`node:sqlite`/`node:sea` 外置）→ 生成 SEA blob → 复制当前 Node 可执行文件并注入 blob（`postject`）→ 输出 `release/AuthCodePlatform/`：`AuthCodePlatform(.exe)`、`public/`、`deploy/`、`config.example.json`，并**把 `deploy/DEPLOYMENT.md` 复制到包根目录**。发行包**不包含 `README.md`**，但**必须包含 `DEPLOYMENT.md`**（tag workflow 会校验；本地打包/发版前也要核对 `release/AuthCodePlatform/DEPLOYMENT.md` 存在且非空）。`release/`、`build/` 不入 Git。Windows 打包时可能出现签名相关警告，不影响未签名内部发行。**本机验证**：2026-12-24 01:36 Windows 打包成功并完成单文件 exe 冒烟（见 §1）；Linux 与 macOS x64 由 tag workflow 构建验证（macOS 用 `macos-15-intel`，产物 `macos-x64`，Apple Silicon 经 Rosetta 2 运行）。

升级步骤：备份 `data/` 与配置 → 停止服务 → 替换可执行文件与 `public/`（保留数据目录与配置）→ 启动（自动迁移；v3 库首次启动升到 v4 并生成 `pre-migration-v3-*` 备份）→ 检查启动日志、`/healthz`、登录与数据 → 如需回退，停服后用迁移前备份 `yarn db:restore ... --force`。旧版数据兼容由 v2/v3→v4 迁移承担；不要恢复已删除的旧 Python 项目文件（仅历史分支保留）。

## 7. 故障排查

| 现象 | 可能原因 / 核查 | 处理 |
|---|---|---|
| 启动即退出 `时区配置无效` | `timezone` 非 IANA 名称 | 写 `Asia/Shanghai` 等合法名称，或留空跟随系统 |
| 启动即退出 `配置文件不存在/JSON 格式不正确/必须是 JSON 对象` | 显式 `--config` 路径错误或文件非法 | 修正路径/JSON；不给 `--config` 时默认 `config.json` 缺失会被忽略 |
| 启动即退出 `数据库迁移校验失败` | 已应用迁移被改动、台账未知版本、结构矛盾 | 不要手改台账；用匹配版本程序，或停服后恢复备份（`db:status` 可看细节与 checksum） |
| 启动提示 `数据库版本 ... 高于当前程序支持` | 用旧程序打开已被新版本迁移的库 | 升级到对应新版本程序；或停服后恢复旧版本备份 |
| 启动提示 `迁移前备份失败，已中止迁移` | 磁盘满/无写权限/备份校验失败 | 修复 `dataDir/backups` 权限与空间后重试；期间未执行 pending 迁移的 DDL/DML（仅写 failed 台账） |
| 启动提示 `数据库迁移失败：v3 ...` | 迁移执行异常（已回滚） | 查看 `data/migration.log` 与台账 `failed` 行；修复原因后重试，或恢复备份 |
| 端口不是 8080 | 请求端口被占用/Windows 保留 → 自动上探 | 看启动日志的实际端口与 URL；防火墙按实际端口放行；`netsh interface ipv4 show excludedportrange protocol=tcp` |
| 页面 404/无样式 | `publicDir` 不存在或路径错；未构建 Web；在错误 cwd 启动 | 执行 `yarn build`；源码运行从仓库根目录启动或将 `publicDir` 设为 `dist/public`（独立包为可执行文件旁 `public/`） |
| 登录一直失败 | 配置了非默认密码但输入默认凭据；配置来源优先级不符 | 核对 `--admin-user/--admin-password`/环境变量/配置文件；环境变量优先于配置文件 |
| 重启后需重新登录 | 会话签名密钥为进程级随机值（预期） | 重新登录；不是数据丢失 |
| `restore` 报目标可能仍在使用 | 存在非空 `-wal` 且未加 `--force` | 先停服；确认已停止后再加 `--force`；仍不确定则重启主机后重试 |
| `restore` 找错库/无 pending | CLI 不读 `config.json` | 用 `--data-dir` 或 `--db` 显式指向生产库 |
| 操作记录少了逐条 `imported` | 页面按批次聚合，唯一导入摘要行来自 `import_batches`；v2.1.0 已移除原始日志读接口 | 查看批次明细或导出；旧 `audit_logs` 行仍在主库/归档中，但不再有 `/api/admin/logs` 原始读接口（详情见 [data-and-records.md](data-and-records.md)） |
| 旧脚本/旧书签调用管理接口返回 404 或未登录 401 | v2.1.0 移除了 9 条旧管理端路径、旧导出别名与前端 404 回退（仅冻结设备接口/`/healthz` 保留兼容）；旧路径无路由：已登录访问 404 `{success:false,message:'接口不存在'}`，未登录访问仍先被 `/api/admin/*` 全局鉴权拦截返回 401 | 按 [api.md §1](api.md#1-总览与约定) 与 [§6.5](api.md#65-已移除的旧管理端接口一律-404) 迁移到当前路径：`records/*`、`imports/*`、`exports/*`、`records/log-archives` 等 |
| 归档加载失败/提示归档不存在 | `archive` 文件名不合法或不在 `audit-archives/` | 仅接受 `audit-YYYY-MM.db`；通过 `/api/admin/records/log-archives` 或操作记录页范围下拉选择 |
| 发行包缺少 `DEPLOYMENT.md` / tag 构建在 Verify 步骤失败 | 打包未复制部署指引或文件过小（<1,000 字节） | 确认 `deploy/DEPLOYMENT.md` 存在且非空、`tools/build-standalone.mjs` 复制到 `release/AuthCodePlatform/DEPLOYMENT.md`；重新 `yarn package:standalone` 后核对包根目录 |
| 审计归档失败提示 | 归档库写失败/磁盘/权限 | 看日志错误；主库数据未被删除；修复后重启触发检查 |
| 启动提示 `配置项 deploymentMode 必须是 normal 或 mirror` | 配置值拼写错误/非字符串 | 改为 `normal` 或 `mirror`；镜像模式使用独立 `dataDir` |
| 启动提示 `authDataUpload.token 不能为空` / `intervalMinutes` 错误 | 配了 `url` 但 token 缺失，或周期不在 1–1440 | 在 Casdon 数据源页重新生成令牌后填配置；周期改为合法整数；只禁用上报就把 `url` 留空 |
| 运行总览显示“未配置数据上报”/“数据陈旧” | `authDataUpload.url` 为空、令牌/反代错误、服务器网络不可达，或超过两个周期加宽限未收到新快照 | 核对配置、反代 HTTPS/大小/超时、Casdon 数据源状态；在运行总览点“立即上报”查看 `lastError`；中心侧“数据陈旧”阈值约为 `2 × intervalMinutes + 60 分钟` |
| 数据上报返回 422“引用的归档尚未上传” | Casdon 端归档资产缺失/数据被重置；本地上报状态仍认为已上传 | 上报服务会自动清空已上传归档记录并重传全部归档后重试一次；若仍失败，检查网络/归档文件可读性，下一周期继续重试 |
| “数据快照”页不存在/重定向回首页 | 当前是常规模式（不是镜像模式）或登录会话未准备好 | 仅 `deploymentMode: "mirror"` 显示 `/snapshots`；确认配置后重启服务并重新登录 |
| 镜像导入提示表单结构不一致/版本过高 | 快照来自不同 schema 结构，或高于本程序 `LATEST_SCHEMA_VERSION` | 升级 MacToAuthCode 或用 `normal` 模式同版本导出的快照；不要在旧程序上改库结构 |
| 镜像导入失败/中断 | 备份空间不足、暂存被篡改、外键/行数校验失败等 | 查看返回错误与 `backups/pre-mirror-import-*`；当前活跃数据/归档/状态会回滚，重新下载完整包并预览后重试 |
| 启动提示 `配置项 deviceRemarksPull.url ...` / `.token` / `.intervalMinutes` | `url` 不是绝对 http/https、含空白/query/hash/凭据、路径未以 `/api/device/auth_code/device_remarks/v1` 结尾；或配了 `url` 但 token 为空；或周期不在 1–1440 | 按错误修正配置；只禁用云端备注拉取就把 `url` 留空（token 可一并清空，`intervalMinutes` 仍须为 1–1440 整数） |
| PID 清单不显示云端状态条 | 未配置 `deviceRemarksPull.url`/`token`，或状态接口尚未加载成功 | 核对配置并重启；访问 `/api/admin/device-remarks/status` 确认 `configured:true`；未配置时按设计不显示、不拉取 |
| “立即拉取”失败/状态条显示拉取失败 | 令牌不匹配（Casdon 返回 401）、地址/反代错误、Casdon 未启用拉取（503）、网络不可达、响应校验失败或超时 | 查看状态条/`lastError`（已脱敏，不含令牌）与日志 `[云端备注] 定时拉取失败：…`；核对两边令牌与 URL、反代 TLS/路径；失败不会清空已有云端备注，修复后重试即可 |
| 云端备注行不可编辑 / 本地修改看不到 | `remarkSource='cloud'` 时云端优先（设计如此）；本地值已保存为兜底 | 在 Casdon 设备备注页修改；删除云端备注或下一次拉取返回空后会自动回退本地值；`GET /api/admin/pids` 可看 `remarkSource` |
| 升级后首次启动出现 `pre-migration-v3-*` 备份 | v3→v4 自动迁移（新增云端备注表/视图） | 属预期；确认 `yarn db:status` 为 v4，保留该备份直至稳定；不要手工删表或改 `schema_meta` |

## 8. 安全清单（部署/变更后核对）

- [ ] 已覆盖 `adminPassword` 与 `operationPassword`，两者不同且非默认值；未在 README、日志、工单中泄露默认值。
- [ ] `debug` 关闭；设备授权日志、服务日志、`migration.log` 与备份受控访问（含授权码/MAC）。
- [ ] 仅监听可信网卡或由防火墙限制来源；对外只有 HTTP；不在不可信网络暴露管理后台。
- [ ] 常规模式上报已配置 HTTPS，只有 `authDataUpload.token` 被按要求限制在配置文件中；日志/状态/页面未泄露令牌。
- [ ] 若启用云端产品备注：`deviceRemarksPull.token` 仅存在于配置文件中且与 Casdon 一致；状态接口/日志/错误消息未泄露令牌；拉取地址经 HTTPS 反向代理或受控私网。
- [ ] 镜像模式使用独立数据目录；已确认不把镜像数据目录切回常规模式对外服务；如需局域网访问已配置认证/受控访问。
- [ ] 数据目录/配置/备份权限最小化，服务以专用低权限账号运行。
- [ ] 已停服做一次恢复演练（使用备份副本，不直接拿生产库试验）；保留 `pre-migration` 备份直至新版本稳定。
- [ ] 发版前核对 `package.json` 版本与 tag、重新构建 Web、重新执行 `package:standalone` 并冒烟。
- [ ] 独立发行包根目录包含 `DEPLOYMENT.md`（与 `public/`、`deploy/`、`config.example.json` 同级；tag workflow 会校验存在且 ≥1,000 字节）。
- [ ] 浏览器本地保存 Telnet 凭据（`localStorage`）为既有设计；共用管理终端时注意退出/清理浏览器存储与账号会话。

## 9. 相关文档与代码入口

| 主题 | 入口 |
|---|---|
| 技术文档总览 / AI 路由 | [docs/README.md](README.md) · [AGENTS.md](../AGENTS.md) · [.agents/configuration.md](../.agents/configuration.md) |
| 配置解析与端口回退 | `server/config.ts` · `server/runtime/network.ts` · `tests/config.test.ts` · `config.example.json` |
| 迁移、备份、恢复实现 | `server/db/migrations.ts` · `server/db/restore.ts` · `server/db/cli.ts` · `tests/db-migration.test.ts` |
| 数据模型与记录 | [data-and-records.md](data-and-records.md) |
| 云端产品备注配置与排查 | [api.md §6.8](api.md#68-云端产品备注拉取schema-v4) · `server/services/device-remarks-pull-service.ts` · `tests/device-remarks-pull.test.ts` |
| 接口与鉴权 | [api.md](api.md) |
| 独立打包与工作流 | `tools/build-standalone.mjs` · `.github/workflows/build-on-tag.yml` · `deploy/` · [.agents/git-release.md](../.agents/git-release.md) |
| 最终用户部署指引（随包） | [deploy/DEPLOYMENT.md](../deploy/DEPLOYMENT.md)（源文件；构建复制到发行包根目录） |
| 验收证据与已知风险 | [page-redesign/04-使用测试报告.md](page-redesign/04-使用测试报告.md) · [page-redesign/03-验收清单.md](page-redesign/03-验收清单.md) · [page-redesign/README.md](page-redesign/README.md)（v2.1.0 后续变更） |
