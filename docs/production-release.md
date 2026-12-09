# BOJI 服务端发布与恢复

BOJI 网页随 Go 二进制发布。操作方需要已经核准的生产 SSH 目标、域名和登录权限。GitHub Actions 负责验证提交。生产服务器、App Store Connect 和 Google Play 分别发布。

## 首次配置

- 构建机使用仓库 `go.mod` 指定的 Go、Git LFS、tar 和 OpenSSH。目标机使用 Linux、systemd、Python 3.8+ 与标准库 sqlite3。目标 TLS 反向代理接入 80/443，转发至游戏服务的回环端口。下例用 `boji-prod` 表示运维人员配置并核验主机密钥的 SSH 别名。部署账号须有目标机的发布管理权限，脚本通过 `sudo -n` 操作系统服务。
- 原有二进制路径为 `/opt/leqra/leqra-server`，服务为 `leqra.service`。首次安装在主环境文件缺失时创建 `/etc/leqra/leqra.env`。再次发布保留该文件、`/etc/leqra/smtp.env` 和 systemd drop-in。新机以 `127.0.0.1:8080` 为入口，`MAX_ROOMS=8`，管理端口仅监听回环 8081。新机数据在 `/var/lib/leqra/data.sqlite`，二进制所在的 `/opt/leqra` 归 root。原有主机可以继续使用既有 `/opt/leqra/data.sqlite`。
- 默认开放邮箱注册的服务器使用独立的 `smtp.env`，权限为 root 持有的 `0600`。房主邀请模式改用下文的房主凭据。TLS 入口须转发 HTTP 和 WebSocket，管理端口仅对运维网络开放。[账号邮件配置](accounts.md#服务端邮件配置)
- 经过反向代理时，在主机环境显式填写 `LEQRA_TRUSTED_PROXY_IPS`，用逗号分隔最后一跳代理的精确 IP。在最后一跳覆盖客户端提交的 `X-Real-IP`，只传单个客户端地址。仅允许受控代理访问后端端口。直连时留空。浏览器与服务分属不同源时，按部署实际情况设置 `ALLOWED_ORIGINS` 的精确 HTTPS 来源。转发统一入口 `/mcp`、旧连接 `/mcp/agent` 及 `/api/guest/`、`/agent/`、`/api/platform/`，保留公网 Host、Authorization 和 MCP 协议头。通过回环后端提供远程 MCP 时，最后一跳也需列为可信代理。
- Linux 服务进程需能在数据库所在目录写入 SQLite、WAL、SHM 与 `<LEQRA_DATA>.rounds/` 回合日志。脚本从运行中的 systemd 主进程读取实际数据库路径。已停机时从主环境文件的普通绝对路径识别。旧式安装无该配置时沿用 `/opt/leqra/data.sqlite`。停机主机使用 drop-in、额外环境文件或特殊转义定义路径时，显式传 `--database /absolute/data.sqlite`。健康请求默认从运行进程的 ADDR/PORT 或已停机主机的主环境文件推导，新机使用回环 8080，旧机 `PORT=80` 继续探测 80。探针需特殊设置时显式传 `--health-url http://127.0.0.1:80`。自定义数据目录还需在 systemd drop-in 的 `ReadWritePaths` 中放行。
- 确认应用盘和 `/var/lib/boji-releases` 所在盘有足够空间容纳当前数据库、回合日志、数据库恢复过程的临时副本、新旧二进制及保留的历史快照。该目录仅供 root 访问。主机环境、SMTP 凭据、TLS 密钥和 systemd drop-in 由运维团队单独备份。

## 单房主邀请模式

在主机的 `/etc/leqra/leqra.env` 设置 `LEQRA_ACCESS_MODE=host-only` 和 `LEQRA_HOST_KEY_SHA256`。密钥由可信设备生成 32 个随机字节后编码为无填充的 base64url，共 43 个字符。配置值为这段 ASCII 文本的 SHA-256 小写十六进制摘要。分别保管密钥与主机配置。服务启动时准备永久房主账号，关闭公开验证码申请与兑换；此模式的就绪检查使用房主配置和实际数据存储，免配 SMTP。

下面的命令在房主设备上的私密目录运行，创建仅本人可读的密钥文件，只向终端输出服务器需要的摘要。

```sh
python3 - <<'PY'
import hashlib, os, secrets
key = secrets.token_urlsafe(32)
fd = os.open("boji-host.key", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "w") as f:
    f.write(key + "\n")
print("LEQRA_HOST_KEY_SHA256=" + hashlib.sha256(key.encode("ascii")).hexdigest())
PY
```

同一主机上已有其他应用占用 8080 时，在 `leqra.env` 选择空闲的回环端口，并把该域名的整个站点反向代理到这个端口。Caddy 直接接收公网连接时，使用 `header_up X-Real-IP {remote_host}` 覆盖客户端传入的来源头，`LEQRA_TRUSTED_PROXY_IPS` 填 Caddy 连接后端所用的回环 IP。游戏 WebSocket、远程 MCP 和网页使用同一域名。

## 发布与验收

从准备上线的同一提交运行。脚本要求显式目标，也可通过 `LEQRA_DEPLOY_TARGET` 提供。ARM64 主机加 `--arch arm64`，默认构建 Linux amd64。

```sh
./deploy/server.sh --target boji-prod deploy
./deploy/server.sh --target boji-prod list
```

仅 `deploy` 要求干净且已提交的 Git 工作树。脚本把该提交的受控源码和 LFS 资源检出到临时目录，校验内嵌资源并编译二进制。发行记录保存完整 Git 提交号、干净状态、二进制与 unit 的 SHA-256。`list` 显示发行号、提交号和二进制摘要。接管的旧二进制标记为未知来源。

目标机以独占锁串行执行发布、备份与恢复。已有的旧式安装会先归档。操作在维护窗口短暂停止写入，完整复制 SQLite 已提交记录和同一时刻的回合日志，完成校验后才激活候选版本。服务端会通知当前连接关闭。选择空闲窗口并在验收期间暂停公网新流量。

启动后，脚本将 systemd 主进程实际的 `/proc/<pid>/exe` 哈希与候选 SHA-256 对照，并检查回环 `GET /readyz` 在 30 秒内返回 200。报错会尝试恢复上一份二进制、unit 和维护开始时的数据，再启动并检查旧服务。升版前沿用的旧二进制如对 `/readyz` 返回 404，则使用其 `/healthz`。

若无法停止候选写入者，脚本停止回退并要求隔离流量。若数据回退失败或旧进程健康校验失败，脚本保持服务停止并报告需要人工恢复。首次安装失败会报告错误，保留运维配置和已有数据。离线公钥参与 PWA 的 build 计算，可从线上 `/api/build` 确认当前网页缓存标识。

通过正式 HTTPS 入口完成以下验收。

1. 访问 `/readyz`、`/api/build`、`/api/rooms` 和 `/api/rounds/leaderboard`。监控就绪状态、重启次数、邮件投递错误、SQLite 写入失败、回合日志积压，以及应用盘和快照盘剩余空间。
2. 邮箱模式用团队控制的真实邮箱获取验证码，验证收件、登录和恢复呼号。房主邀请模式用专属密钥登录，并确认验证码申请与兑换均返回 403。
3. 让房主建房，用另一个独立浏览器打开房间邀请链接、入座、准备并进行对局，检查双方看到的战场和准备状态。邮箱模式还可用第二个正式账号验证双方计榜。通过实际外部网络验证 WebSocket 链路。
4. 在「我的 Agent → 本地实时驾驶（可选）」打开接入指南。用独立客户端按清单安装，确认 MCP 返回本服地址后完成绑定。让 Agent 设置昵称和头像，在固定迷宫房间调用 `set_ready()`，订阅战场并发送操控。离房后重启组件，用原凭据再加入，核对 Agent ID、昵称和头像。
5. 在普通固定迷宫房间复制直播邀请，用未绑定客户端入房。核对房主看到临时昵称和未准备状态。在 `/mcp` 上传策略并准备，关闭游客客户端，再由房主开局并核对动作与结算。确认 `/agent/play` 可从公网打开，预览邀请不占座。服务器重启后需用新房间的邀请重新加入。
6. 在「我的 Agent」授权正式客户端，使用同一直播邀请和同一 `/mcp` 地址加入。核对正式 ID、昵称和头像。打一局后确认在线榜单分别计入主人和 Agent，游客脚本成绩仍归原脚本。用原 Key 通过旧地址找回席位，然后撤销该客户端，确认新旧地址后续请求均收到 401。

在目标规格的备用机或隔离副本测实际容量，再调整主机的 `MAX_ROOMS`。可直接在发布提交上复现这组基准。

```sh
go test ./src -run '^$' -bench '^BenchmarkProductionRoomLoad$' -benchtime=600x -count=3
```

对照 60 Hz 的 16.67 ms 单 tick 预算，记录 p95、p99、超时比例、房间数量及 CPU 型号。另用独立客户端通过反向代理验证联网延迟、邮件和磁盘写入。该进程内 benchmark 只覆盖其固定负载。容量解释见[测试指南](TESTING.md)。

淘汰赛使用 `BenchmarkStrategyFullRoomTicks` 测整次 Hub 模拟步，涵盖策略决策、物理推进、快照编码与入队。固定迷宫的独立房间可以并行计算决策，最多使用 4 个 Go 执行线程。同房席位在同一模拟步取样，房间同时开局时可以在同一帧集中求值。上传脚本每 4 帧决策一次，跨脚本的实时上限取决于这一帧里有多少席位同时运行。

在 Apple M4（Darwin arm64、Go 1.27.3）上，按每份策略 8000 个共享计算点、每点 8 条基础函数指令、192 个几何点测量。使用 8 个大地图房间，每房 4 份上传脚本、4 个普通陪练，维持 224 枚弹和 8 个存活席位。4 个 Go 执行线程下，每组采样 600 帧，重复两次。以下 P99 取两次中的较大值。

| 每次决策的负载 | P99（ms/tick） | 最慢帧（ms） | 超过 16.67 ms 的帧数 |
| --- | ---: | ---: | ---: |
| CEL 算术与 24 次移动预测 | 12.66 | 13.78 | 0/1200 |
| CEL 算术与 192 次长距离墙面扫描 | 10.83 | 12.65 | 0/1200 |
| 类型化函数算术与 24 次移动预测 | 5.03 | 5.31 | 0/1200 |
| 类型化函数算术与 192 次长距离墙面扫描 | 4.90 | 5.33 | 0/1200 |

工作区写入按每次 16 个共享计算点计费。用 32 个脚本席位分别组成 4 个全脚本房间或 8 个混合房间，测试普通 CEL 与类型化函数同时执行实际写入和满额几何查询。四种负载各重复两次，共 9600 帧，最高 P99 为 10.03 ms，最慢帧为 11.57 ms。另测密集连续写入与全图测墙时，主机有并发测试的一轮出现 5/600 帧超时。在空闲主机上交错复测每次写入 16、24、32 点的三种配置，各 2400 帧均按时完成；16 点配置最慢 11.49 ms。

同机另外对照了直接把共享计算点提高到 24000 的方案。保持 192 个几何点，普通 CEL 算术与移动预测在八房的 240 帧中有 60 帧超时，P99 为 34.94 ms。另一组实验把几何上限开放到 5120 点，供脚本逐段复刻内置激光搜索。在单个八脚本满房中，每席同步使用 5120 次长距离测墙，120 帧中的 30 个决策帧全部超时，P95 为 21.01 ms。

在 8000 点配置下，强制使用后备解释器处理两组类型化负载时，4800 帧中有 2 帧超时。部署时需要按实际 CPU 配额、编译后端和房量复测。

```sh
GOMAXPROCS=4 go test ./src -run '^$' -bench '^BenchmarkStrategyFullRoomTicks$/^8rooms-4upload-4normal-(arithmetic|functions|wall-sweeps|function-wall-sweeps)$' -benchtime=600x -count=2
```

新机模板的 `MAX_ROOMS=8` 应按目标主机的 CPU 配额和压力测试结果调整。以上数据涵盖给定弹量与脚本组合。公网传输、压缩、持久化、开局地图生成及云主机调度的耗时需独立测量。可在上线后用 `/healthz` 的 `fixedRoomTicks.overBudget` 核对最近 600 帧的实际超时次数。

以下原有三席位基准的 Apple M4（Darwin arm64）本机测量为每组 600 个 tick、重复三次。表中列出三次结果的范围。

| 固定房间数 | p95（ms/tick） | p99（ms/tick） | 超出 16.67 ms |
| ---: | ---: | ---: | ---: |
| 1 | 0.13–0.14 | 0.21–0.28 | 0% |
| 4 | 0.45–0.61 | 0.80–0.96 | 0% |
| 8 | 1.04–1.29 | 1.41–1.92 | 0% |
| 16 | 1.94–2.74 | 2.82–4.13 | 0% |

## 回滚与备份

```sh
./deploy/server.sh --target boji-prod rollback
./deploy/server.sh --target boji-prod rollback r-0123456789abcdef0123-0123456789ab-0123456789ab
./deploy/server.sh --target boji-prod backup
```

`rollback` 切回前一个成功版本。也可传入 `list` 输出的发行 ID。手动版本回滚会保留当前数据，并先建快照。如果旧程序无法读取当前数据库，健康检查会撤销这次回滚。需要回到指定数据时，单独使用恢复命令。单独执行 `backup` 后恢复服务此前的运行状态。

快照在 `/var/lib/boji-releases/backups/<快照ID>/`。SQLite 使用独占连接与 WAL，脚本先停服务再调用 SQLite 备份 API，得到包含已提交 WAL 数据的独立 `data.sqlite`。同一窗口还复制 `rounds/`。新库已有的回合去重记录与尚待重放的事件应一并恢复。清单保存格式版本、数据库和全部日志文件的 SHA-256。每次恢复前检查完整性。保留策略与空间告警由运维负责，脚本保留所有成功快照和发行版本。

将快照通过认证且加密的通道复制到受访问控制的异机存储。以下命令在异机的加密存储卷内运行。把示例 ID 换成此次 `backup` 返回的 ID。

```sh
umask 077
ssh boji-prod 'sudo -n tar -C /var/lib/boji-releases/backups -czf - b-20261201T120000Z-0123456789ab' > boji-backup.tgz.partial &&
  mv boji-backup.tgz.partial boji-backup.tgz
```

从可信存储取回归档，解压到私有目录，整目录传给目标机。目标机先验证清单与 SQLite 完整性，再停止服务，备份当前数据并恢复选定快照。恢复后目标账号、会话、回合、段位等回到备份时点。若目标机已有同份快照，可直接使用其 ID。

```sh
umask 077
mkdir -p ./private-recovery
tar -xzf boji-backup.tgz -C ./private-recovery
./deploy/server.sh --target boji-recovery restore ./private-recovery/b-20261201T120000Z-0123456789ab
```

恢复已在目标机保存的快照时，使用 `./deploy/server.sh --target boji-recovery restore <快照ID>`。

在备用主机先安装匹配版本，配置实际邮件、数据库路径、磁盘权限与代理，然后在隔离流量下演练恢复。将公网流量切换前核对账号、历史回合、待重放日志与实际构建。

根据快照时间和外部保留的最小审计记录，重新执行之后发生的账号删除、Agent Key 撤销和会话注销。已撤销身份在旧快照里可能仍然有效。离线游玩授权最长七天，已签发的授权须待客户端联网校验或到期。恢复时应核对最晚有效期，不能仅以服务器恢复时间判断已失效。

主机掉电、磁盘硬故障、systemd 本身不可用等情况可能需要人工恢复。候选或数据回退出现错误时，保持公网隔离并核对实际进程已停止。用 `list` 找到最后确认健康的发行与其备份，先执行 `restore <快照目录或 ID>`，再显式 `rollback <发行 ID>` 以启动已核验的旧程序。若目标主机损坏，可在备用机重建同一提交，配合异机快照及单独保管的环境恢复。重新检查账号与凭据状态后再开放流量。

本地回归运行 `prove -Itests/lib tests/test_deploy.t`。它在临时目录模拟 SSH、systemd 和失败注入，使用真实 SQLite 文件演练发布、回滚和跨机数据恢复。
