# 授权码分发平台 · 部署指引

本文件随独立发行包一起分发（位于程序本体同目录）。它面向直接使用发行包的管理员/运维人员，不要求安装 Node.js。

> 源码开发、接口、数据与测试文档见仓库 `docs/`；本文件只讲「拿到发行包后怎么跑起来」。

## 1. 发行包里有什么

```text
AuthCodePlatform.exe（Windows）或 AuthCodePlatform（Linux / macOS）   程序本体
public/                管理后台静态页面（必须与程序本体保持相对位置）
deploy/                服务安装示例（Windows 服务脚本、Linux systemd 模板）
DEPLOYMENT.md          本部署指引
config.example.json    配置示例（复制为 config.json 后按需修改）
```

首次启动会在数据目录自动创建 `data/`（数据库、备份、归档、迁移日志）。发行包按操作系统/架构分别构建；请下载与目标机器匹配的版本（Windows x64 / Linux x64 / macOS x64）。macOS x64 包可在 Apple Silicon 上通过 Rosetta 2 运行；没有对应平台/架构时需在目标系统按仓库文档重新打包。

## 2. 运行要求

- 操作系统：Windows 10/11 或 Windows Server、主流 Linux 发行版、macOS（Intel x64；Apple Silicon 使用 Rosetta 2）；具体以发行包构建平台为准。
- 架构：与发行包标注一致（Windows x64 / Linux x64 / macOS x64）。
- 网络：管理后台与设备接口共用同一个 HTTP 端口（默认 `8080`），默认监听 `0.0.0.0`；请放行实际使用的端口。启用数据上报或云端产品备注拉取时，宿主机还需能经 HTTPS 访问配置的 Casdon 地址。
- 数据目录：程序所在目录必须可写（默认 `./data`），或通过配置指定其他可写目录。
- 可选组件：使用 ADB 写入需要宿主机安装 Android SDK Platform Tools 且 `adb` 在服务进程 `PATH` 中；使用 Telnet 写入需要目标设备网络可达。不使用的功能无需准备。
- 本程序仅提供 HTTP，不含 HTTPS，设计用于可信局域网；不要直接暴露到公网。需要跨网访问时，应在反向代理层终止 TLS 并限制来源。

## 3. 首次启动

### 方式 A：命令行参数（推荐先这样验证）

Windows（PowerShell，在发行包目录执行）：

```powershell
.\AuthCodePlatform.exe --host 0.0.0.0 --port 8080 `
  --admin-user admin --admin-password "<请替换为管理员登录强密码>" `
  --operation-password "<请替换为另一个独立的授权码操作强密码>" `
  --data-dir .\data --timezone Asia/Shanghai
```

Linux / macOS（在发行包目录执行）：

```bash
chmod +x ./AuthCodePlatform
./AuthCodePlatform --host 0.0.0.0 --port 8080 \
  --admin-user admin --admin-password '<管理员登录强密码>' \
  --operation-password '<另一个独立的授权码操作强密码>' \
  --data-dir ./data --timezone Asia/Shanghai
```

- **管理员登录密码**与**授权码操作密码**必须不同。源码内置了开发默认值；生产环境必须通过参数/环境变量/配置文件覆盖，且不要把密码写进公开文档或日志。
- 授权码编辑、解除绑定、删除时需要输入“授权码操作密码”；不要把它与登录密码混用。
- 首次启动会创建数据库并自动执行结构迁移；若数据目录中已有旧版数据库，会先自动备份到 `data/backups/`，再迁移。**旧库升级前建议先手动复制整个 `data/` 目录留档。**
- 启动成功会打印访问地址（本机/局域网多个 IP + 实际端口）；浏览器打开该地址进入管理后台。若端口被占用，程序会自动尝试更大的可用端口，请以启动日志中的最终端口为准。

### 方式 B：配置文件（更适合长期运行）

1. 复制 `config.example.json` 为 `config.json`（或任意 `.json` 文件）。
2. 按实际环境修改并保存，例如：

```json
{
  "appName": "授权码分发平台",
  "host": "0.0.0.0",
  "port": 8080,
  "deploymentMode": "normal",
  "debug": false,
  "importEnvironmentEnabled": false,
  "adminUser": "admin",
  "adminPassword": "替换为管理员登录强密码",
  "operationPassword": "替换为独立的授权码操作强密码",
  "dataDir": "./data",
  "publicDir": "./public",
  "timezone": "Asia/Shanghai",
  "authDataUpload": {
    "url": "",
    "token": "",
    "intervalMinutes": 300
  },
  "deviceRemarksPull": {
    "url": "",
    "token": "",
    "intervalMinutes": 30
  }
}
```

3. 在发行包目录启动：`.\AuthCodePlatform.exe`（Windows）或 `./AuthCodePlatform`（Linux/macOS）；也可用 `--config <文件路径>` 指定其他配置文件。

- 配置优先级：**命令行参数 > 环境变量 > JSON 配置文件 > 内置默认值**。
- `config.json` 里的相对 `dataDir` / `publicDir` 以配置文件所在目录为基准；发行包请保留 `"publicDir": "./public"`。
- 常用环境变量（与命令行一一对应）：`AUTH_PLATFORM_HOST`、`AUTH_PLATFORM_PORT`、`AUTH_PLATFORM_ADMIN_USER`、`AUTH_PLATFORM_ADMIN_PASSWORD`、`AUTH_PLATFORM_OPERATION_PASSWORD`、`AUTH_PLATFORM_DATA_DIR`、`AUTH_PLATFORM_PUBLIC_DIR`、`AUTH_PLATFORM_TIMEZONE`、`AUTH_PLATFORM_DEBUG`、`AUTH_PLATFORM_NAME`。
- 显示时区用 IANA 名称（如 `Asia/Shanghai`）；数据库/归档按 UTC 存储，页面、导出与批次名按该时区显示。不指定时跟随系统时区；填错时区名会拒绝启动。
- 调试：默认只打印设备授权请求/响应；需要完整 HTTP 调试日志时设置 `--debug` 或 `"debug": true`。设备请求日志含授权码与载荷，请按敏感日志保护。
- 批量导入的“导入环境”选择由配置文件的 `"importEnvironmentEnabled"` 控制：默认 `false`，不显示该选择，所有导入固定按正式环境处理（PID 不追加 `_test`/`_dev`）；设为 `true` 后才显示正式环境/测试环境/开发环境选项。修改后需重启服务。
- **数据上报（可选，常规模式）**：在 `config.json` 设置 `deploymentMode: "normal"`，并把 `authDataUpload.url` 填为 Casdon 数据接口前缀（到 `/api/device/auth_code/auth_data/v1`），`token` 填 Casdon 后台“授权码 → 数据管理 → 数据源”生成的一次性令牌，`intervalMinutes` 默认 300（5 小时）。`url` 留空或删除即完全不上报；`url` 非空而缺 token/周期非法会拒绝启动。启动后先上报一次，之后按周期执行；运行总览可点“立即上报”。上报令牌只保存在配置文件中，不要写入工单/日志/页面，也不要提交到 Git。
- **云端产品备注（可选，常规/镜像模式都可用）**：在 Casdon 后台“授权码 → 设备备注”维护 PID 产品备注，并在 Casdon 配置 `modules["device-remarks"].pullToken` 设置拉取令牌；在 Mac 侧 `config.json` 填 `deviceRemarksPull.url`（到 `/api/device/auth_code/device_remarks/v1`，可带反代子路径前缀，不要带 query/hash 或账号密码）、`token`（与 Casdon 的 `pullToken` 相同）与 `intervalMinutes`（默认 30）。`url` 留空或删除即完全禁用（不发起请求、页面不显示云端状态条）；`url` 非空而 token 为空、地址不合规或周期非法会拒绝启动。启用后启动约 100ms 先拉取一次，之后定时拉取，也可在“PID 清单”页点“立即拉取”。云端备注优先于本地备注，带“云端”标记的行不能在本地编辑（请在 Casdon 设备备注页修改）；本地备注仍可维护，在云端备注删除或拉取为空时自动回退。拉取失败会保留上一次成功的云端备注，并在状态条显示脱敏后的失败原因。拉取令牌只保存在配置文件中，不写入数据库、页面、状态接口或日志，也不要提交到 Git。
- **本地镜像模式（查看供应商快照专用）**：使用独立部署目录与独立 `dataDir`，把 `deploymentMode` 改为 `"mirror"`，建议 `"host": "127.0.0.1"`、并移除/留空数据上报配置。镜像模式禁用设备授权、ADB/Telnet、PID 分发开关与生产计数启停，不上报、不自动归档；登录后在“工作台 → 数据快照”选择从 Casdon 下载的完整 `.tar.gz` 包，预览并确认后才会清空本地数据并应用快照。替换前会自动备份到 `data/backups/pre-mirror-import-*.db` 与对应 `-archives` 目录，失败会回滚；导入无需重启。不要把镜像数据目录改回 `normal` 模式对外服务。

## 4. 验证服务

1. 浏览器打开启动日志中的地址，应出现登录页并可用管理员账号登录。
2. 健康检查：
   - 浏览器打开 `http://<主机>:<实际端口>/healthz`，应返回 `{"success":true,"message":"ok"}`；或
   - `curl -i http://127.0.0.1:<实际端口>/healthz`
3. 常规模式启用数据上报时：运行总览应出现“数据上报”区域并显示“已配置”；点击“立即上报”后应显示最近成功时间与归档文件数，失败原因会显示在卡片中。
4. 启用云端产品备注时：“PID 清单”页顶部出现云端状态条（云端备注条数、已同步时间、“立即拉取”）；点击“立即拉取”后应显示最新同步时间与数量（若 Casdon 尚无备注则为 0 条）；失败原因会显示在状态条中。
5. 镜像模式：侧栏应显示“镜像模式”标记，ADB/Telnet 入口隐藏；打开“数据快照”可看到当前快照与导入区域，导入前会先显示完整预览与清空本地数据警告。
6. 如无法访问：确认进程仍在运行、端口与防火墙、`public/` 是否与可执行文件同目录（或 `publicDir` 配置正确）；查看启动日志中的最终端口与错误。

## 5. 注册为系统服务（长期运行）

### Windows

`deploy/windows/install-service.ps1` 为示例脚本（以管理员 PowerShell 运行）：

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\deploy\windows\install-service.ps1 -ServiceName AuthCodePlatform -Port 8080 `
  -AdminUser admin -AdminPassword "<管理员登录强密码>" -OperationPassword "<操作强密码>" `
  -TimeZone Asia/Shanghai
```

- 脚本会用 `sc.exe` 注册自动启动服务，并把密码写入服务启动命令行；请限制主机管理员权限，不要共享服务配置。
- 若服务未启动或立即退出，检查 `sc.exe query AuthCodePlatform`、Windows 事件查看器与服务 `binPath` 路径（发行包请整体保留在同一目录，不要只移动 `.exe`）。
- 升级：先停止服务，替换程序本体与 `public/`、`deploy/`、`DEPLOYMENT.md`，保留 `data/` 与 `config.json`，再启动。

### Linux（systemd）

发行包内 `deploy/linux/` 提供 `auth-code-platform.service` 与 `auth-code-platform.env.example`；示例假设安装在 `/opt/auth-code-platform`：

1. 将发行包内容放到 `/opt/auth-code-platform`（保留可执行权限），数据目录如 `/opt/auth-code-platform/data`。
2. 复制环境文件示例为 `/etc/auth-code-platform.env`，设置 `AUTH_PLATFORM_ADMIN_PASSWORD`、`AUTH_PLATFORM_OPERATION_PASSWORD` 等；把权限限制为仅服务用户可读（如 `chmod 600`）。
3. 参考模板调整 `WorkingDirectory`、`ExecStart`、`User`（建议专用低权限用户）与数据目录权限。
4. `sudo cp deploy/linux/auth-code-platform.service /etc/systemd/system/`，然后 `sudo systemctl daemon-reload && sudo systemctl enable --now auth-code-platform`。
5. `sudo systemctl status auth-code-platform`、`journalctl -u auth-code-platform -f` 查看状态与日志。

> 模板仅为起点；不同发行版的用户/权限策略不同，请按实际环境调整。

## 6. 备份、升级与回滚

- **备份**：停机后复制整个 `data/` 目录（包含 `auth-platform.db`（含云端产品备注与同步状态）、`-wal`、`-shm`、`backups/`、`audit-archives/`、`migration.log`，以及镜像模式的 `mirror-state.json`、`mirror-staging/` 和常规模式的 `auth-data-upload-state.json`）；或至少复制主库与 WAL/SHM。不要在服务运行时只复制单个数据库文件。
- **升级**：停止服务 → 备份 `data/` 与 `config.json` → 替换程序本体、`public/`、`deploy/`、`DEPLOYMENT.md`（不要覆盖 `data/` 和 `config.json`）→ 启动。程序会自动检查并迁移数据库（旧 v3 库会升级到 v4 并新增云端备注表/视图）；迁移前会自动备份到 `data/backups/`（如 `pre-migration-v3-*.db`），日志写入 `data/migration.log`。
- **回滚程序**：停止服务 → 换回旧程序本体/`public/` → 启动（若旧程序不识别新结构，请按下一行恢复数据备份）。
- **回滚数据**：停止服务 → 用 `data/backups/pre-migration-v2-*.db` 或你手动留档的旧库替换 `data/auth-platform.db`，并删除同目录 `auth-platform.db-wal`、`auth-platform.db-shm` → 启动（新程序会自动重新迁移）。若使用源码部署，仓库还提供 `yarn db:status`、`yarn db:migrate`、`yarn db:restore <backup> --force` 等安全维护命令；独立可执行发行包不包含该 Node CLI，使用文件级备份/恢复即可。
- **不要**删除 `data/backups/`、`audit-archives/` 或修改正在使用中的数据库；恢复前必须确认服务已停止。

## 7. 常见问题

| 现象 | 排查 |
|---|---|
| 打开页面 404 / 白屏 | 确认 `public/` 与可执行文件保持相对位置，或 `publicDir` 指向正确的 `public/`；确认访问的是启动日志中的最终端口 |
| 登录失败 | 核对实际生效的管理员账号/密码（命令行 > 环境变量 > 配置文件 > 默认值）；确认没有沿用示例占位密码 |
| 端口被占用或启动报 `EACCES` | 换端口，或查看 Windows 保留端口范围（`netsh interface ipv4 show excludedportrange protocol=tcp`）；程序可能已自动切换端口，请查启动日志 |
| 页面时间不对 | 设置 `--timezone` / `AUTH_PLATFORM_TIMEZONE` / `timezone`（IANA 名称，如 `Asia/Shanghai`）；保存后重启 |
| ADB 写入提示找不到设备/命令 | 宿主机安装 Platform Tools，确保运行服务的进程 `PATH` 包含 `adb`；先在终端执行 `adb devices` 验证 |
| Telnet 写入失败 | 确认设备 IP、端口、可选用户名/密码正确，且设备支持交互式登录提示符及写入/同步所需命令；分配后写入失败不会自动退码，请查看操作记录的失败原因 |
| 升级后旧数据看不到 | 确认升级没有覆盖/移动 `data/`；查看 `data/migration.log` 与 `data/backups/`；旧库应自动迁移，迁移失败时程序会拒绝启动并写日志 |
| 杀毒/防火墙拦截 | 放行实际监听端口与程序本体；管理后台只使用 HTTP，仅在可信局域网使用 |
| 运行总览显示“未配置数据上报” | `authDataUpload.url` 为空、`deploymentMode` 不是 `normal`，或 `url` 已配置但启动时报配置错误（看日志） |
| 数据上报失败/数据陈旧 | 核对 Casdon 数据接口前缀、令牌、HTTPS 证书/反代大小与超时，以及宿主机到 Casdon 的出站网络；在运行总览点“立即上报”查看失败原因 |
| 镜像模式找不到“数据快照” | `deploymentMode` 不是 `mirror`（或重启后未生效）；确认使用独立镜像配置与数据目录后重启并重新登录 |
| 导入提示不兼容/失败 | 确认使用 MacToAuthCode 支持的 schema（当前最高 v4，旧 v1/v2/v3 包会先在暂存副本升级）；升级程序后重试。快照包应从 Casdon 下载完整包，不要手工改包；失败时当前数据不会被替换 |
| PID 清单不显示云端状态条 | 未配置 `deviceRemarksPull.url`/`token`，或配置有误导致启动失败；核对配置并查看启动日志与 `/api/admin/device-remarks/status` 的 `configured` |
| “立即拉取”失败或状态条显示拉取失败 | 核对 Casdon 的 `modules["device-remarks"].pullToken` 与 Mac 的 `deviceRemarksPull.token` 是否一致、Casdon 是否启用拉取（未配置令牌返回 503）、URL/反代路径与 HTTPS、网络连通性；查看状态条中的脱敏失败原因。失败不会清空已有云端备注，修复后重试即可 |
| 云端备注行不能编辑 / 本地备注不显示 | 云端备注优先是设计行为（带“云端”标记）；请在 Casdon“设备备注”页修改，删除云端备注或下次拉取为空后会自动回退本地备注 |

## 8. 安全清单（上线前）

- [ ] 已替换默认管理员密码与默认操作密码，且两者不同、足够强。
- [ ] 只监听在受控网络接口/防火墙内；没有直接暴露公网；如需跨网已加 TLS 反向代理与访问控制。
- [ ] 已明确 `dataDir` 位置并制定备份策略；备份文件访问权限受控。
- [ ] 如启用 ADB/Telnet：宿主机/设备访问范围受控，操作密码只告知授权人员。
- [ ] 如启用数据上报：Casdon 地址使用 HTTPS/受控私网，数据源令牌仅保存在受控配置中；已确认运行总览的状态与“立即上报”可用。
- [ ] 如启用云端产品备注：Casdon 地址使用 HTTPS/受控私网，`deviceRemarksPull.token` 仅保存在受控配置中且与 Casdon 一致；状态条与“立即拉取”可用，令牌未出现在日志/页面/工单中。
- [ ] 如部署镜像模式：使用独立目录与数据目录，未把设备/管理后台暴露给不可信网络，也未将镜像目录切回常规模式对外服务。
- [ ] 升级/恢复前已停机并留存 `data/` 整目录备份。
- [ ] 记住：平台不维护设备白名单，设备领取接口按 PID + MAC 规则公开提供；请通过网络边界控制来源。

更完整的配置项、迁移/恢复机制、接口与运维说明见仓库 `docs/operations.md` 与 `docs/README.md`。
