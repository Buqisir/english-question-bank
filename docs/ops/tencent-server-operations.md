# EQB 生产服务器运维手册

2026-11-30 更新 · `eqbank.cc` · Owner Mac

## 下次从哪里开始

1. 先读部署专用仓库 `/Users/huangxuewei/Projects/eqb-deploy` 的 [AGENTS.md](../../AGENTS.md)、[生产实况记录](../cuts/launch-deploy/go-live-record.md) 和 [ADR-0027](../adr/0027-owner-local-website-deployment.md)。实况记录开头的规格是早期资料，下面列的是本次交接快照。涉及本次上线时再读 [BUB-301](https://linear.app/bubububu/issue/BUB-301) 和 [完整生产差异](https://linear.app/bubububu/issue/BUB-301)。
2. 按任务选入口。网站版本、服务状态和发布回退用部署控制器。正常上线从 GitHub Actions `Deploy` 进。需要查看生产主机的实际依赖、系统状态或执行已授权的主机维护时，用本机 TCCLI 的 `eqb-prod`。云账户、实例续费和防火墙由具备相应权限的 Owner 账号处理。云助手不可用时按 [ADR-0027 的带外恢复说明](../adr/0027-owner-local-website-deployment.md#主机-ssh-加固2026-10-18) 使用腾讯云控制台的 TAT 免密终端或 VNC。
3. 先确认 Owner 授权包含要做的动作和生产范围。迁移、schema、DB/R2、试卷发布和主机变更分别以明确授权为准。保留 `RequestId`、`InvocationId` 或部署 run 与回执，便于下一次接手对账。

| 项目 | 当前记录 |
| --- | --- |
| 生产实例 | 腾讯云 Lighthouse `eqb-hk-1` · `lhins-ifm2s9fx` |
| 地域、公网地址 | 香港 `ap-hongkong` · `43.129.215.118` |
| 规格、到期日 | 2 CPU / 4 GB RAM / 70 GB · 2027-01-04 |
| 首选程序 | `/Users/huangxuewei/.local/bin/tccli`，由 `uv` 隔离安装，锁定 `tccli==3.1.211.1` |
| 本机 profile | `eqb-prod`，地域 `ap-hongkong` |
| CAM 身份 | `eqb-local-ops`，仅编程访问，绑定 `EQBLocalOpsHongKong`（策略 ID `296037688`） |

## BUB-335 首迁已结案（2026-12-04 UTC）

后续工作的生产基线为
[`4617d9aa861e9e16a0c02dbc52f3518f56175a9a`](https://github.com/Buqisir/english-question-bank/commit/4617d9aa861e9e16a0c02dbc52f3518f56175a9a)，
主机配置仍为 `416d30c1643a3a39c94360459ee73d9ab3bf3c9d`。
详见[本次上线实况](../cuts/launch-deploy/go-live-record.md)和
[BUB-335](https://linear.app/bubububu/issue/BUB-335)；不要再次触发首迁。

本次经授权及双审，从现有 root TAT 与 `deploy.lock` 执行固定的一次性离线
维护，未升级长期控制器。实际资产权威根是
`/var/lib/eqb/paper-assets-9b9f842a`，当前九套卷精确版本及重算 digest 均匹配；
不能用 release 的缺省链接 `/opt/eqb/shared/paper-assets` 替代。
本次 CLI、ensures 与消费探针不写资产根，在同锁排除发布/恢复 writer 后原位保留。
vdb 上的 Review、published blobs 及历史维护留档在窗口内整盘只读保护，
结案已恢复原 rw 和两处 backing bind；这不等于另有一份 vdb 灾备。

操作目录 `/opt/eqb/deployments/bub335-a-295d485a58b3400ab75351aec2bc176f`
保留 `baseline`、`baseline-check` 和同操作事件。原执行
`inv-wc0a1xgu2f` 成功，独立终态回验为 `inv-uc0a76gsur`，
盘状态为 `inv-uc0a7vg60g`，备份保留状态为 `inv-gc0a9a0xiw`。
eqb、Caddy 和 `eqb-paper-backup.timer` 均已恢复 active/enabled，
QA 会话已撤销，barrier 已清。开放流量后禁止用此次冷备回灌。
后续部署检查真实生产到目标的完整差异和 schema 状态；UNKNOWN 只核原
O/InvocationId，不重派。BUB-336 未随本次执行。

## 导题口令轮换

经 Owner 明确授权后，在生产主机受限配置 `/opt/eqb/shared/.env` 更新
`QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN` 或保留给历史兼容的 `QUESTION_BANK_IMPORT_OPS_SHIP_TOKEN`。
两个口令使用独立值，保留其他配置，按已批准的主机维护窗口重启 `eqb`，同时在授权的
Agent 端私有配置更新对应值。用健康检查和已授权的只读 Review/收件请求核对，记录证据
与版本，报告不含任何口令值。生产发布仍由 Owner 在审卷页执行。

## TCCLI 登录和查询

本机程序使用 profile 中的 API 密钥签名，日常 TAT 调用可直接运行，无需逐次扫码。首次建 CAM 用户时，Owner 已完成一次图片人机验证。新建密钥、轮换时登录控制台或触发云端风控，仍可能需要 Owner 人工验证。

```sh
TCCLI=/Users/huangxuewei/.local/bin/tccli
"$TCCLI" --version
"$TCCLI" tat DescribeAutomationAgentStatus \
  --InstanceIds '["lhins-ifm2s9fx"]' --profile eqb-prod
```

`DescribeAutomationAgentStatus` 已实测返回 `Online`、Agent 版本 `1.2.4`、Linux。API 名以此为准，部分资料写成了 `DescribeAutomationAgents`。这个查询验证签名、地域、该动作的权限和 Agent 状态。

### CAM 权限范围

| 动作 | 资源 |
| --- | --- |
| `name/tat:DescribeAutomationAgentStatus` | `qcs::lighthouse:ap-hongkong::instance/lhins-ifm2s9fx` |
| `name/tat:RunCommand`、`name/tat:DescribeInvocationTasks` | `qcs::lighthouse:ap-hongkong::instance/lhins-ifm2s9fx` 和 `qcs::tat:ap-hongkong::command/*` |
| `name/tat:DescribeInvocations` | `qcs::tat:ap-hongkong::command/*` |

Owner 同意保留这台生产实例的读写运维能力，以减少反复进控制台扫码。`RunCommand` 已实测能以 `root` 执行，具备在这台主机读写文件、安装依赖和管理服务的能力。省略 `Username` 会默认使用 `root`，普通诊断可显式指定 `eqb`。实际写入按 Owner 批准的范围执行。现有策略已覆盖日常主机运维，无需升级为全账户管理员。CAM 管理、实例生命周期、续费、防火墙和其他实例的命令执行仍由具备相应权限的身份处理。

### 凭据位置、故障诊断和轮换

- CLI 配置文件为 `~/.tccli/eqb-prod.configure`，凭据文件为 `~/.tccli/eqb-prod.credential`。后者含真实密钥。只看文件元数据，目录权限 `0700`、凭据权限 `0600`。不要读取或打印凭据，不运行 `tccli configure list`，也不把密钥放进命令参数、日志、请求 JSON、文档、仓库或 Agent 对话。
- CLI 找不到或 profile 加载失败时，先核对程序路径、版本、运行用户及文件权限。新 Mac 缺 CLI 时用 `uv tool install 'tccli==3.1.211.1'` 恢复。已有配置报错时先保留现状，收集错误码和 `RequestId`。
- 签名或认证失败时，核对命令显式使用 `--profile eqb-prod`，进程没有额外设置覆盖该 profile 的云凭据，Mac 时钟准确，并请 Owner 在控制台核对专用密钥是否仍启用。权限拒绝时核对 API 名、`ap-hongkong`、请求实例、CAM 策略绑定和动作对应资源。`Online` 只证明状态查询可用。Agent 离线时先核对实例和 Agent 的实际状态，使用获授权的带外恢复入口。
- 正常轮换由 Owner 或授权的 CAM 管理员为 `eqb-local-ops` 建新密钥。Owner 在私有、无录制的本机终端用 `tccli configure --profile eqb-prod` 交互录入新值，地域填 `ap-hongkong`、输出填 `json`。重新核对 `0700` 和 `0600`，运行上面的只读状态查询，再由管理员停用旧密钥。若怀疑旧密钥已泄露，先由管理员停用并启动恢复。交接只记录完成时间和验证结果。

```sh
stat -f '%Lp %N' "$HOME/.tccli" "$HOME/.tccli/eqb-prod.credential"
```

## 用 TAT 查生产主机

下面的例子只读取服务、内网健康和音频依赖状态。用本次工单或时间生成唯一 `CommandName`，再将请求 JSON 写入本机临时文件。`Content` 是 UTF-8 脚本的 Base64 字符串，`SaveCommand` 是 JSON 布尔值 `false`。TAT 仍会保留执行记录和输出，脚本及输出都应避开 `.env`、进程环境、密钥和用户数据。`Timeout` 控制主机命令的运行时限。

```sh
(
  set -eu
  umask 077
  TCCLI=/Users/huangxuewei/.local/bin/tccli
  EQB_TAT_REQUEST="$(mktemp /tmp/eqb-tat-request.XXXXXXXX)"
  trap 'rm -f "$EQB_TAT_REQUEST"' EXIT
  EQB_TAT_NAME="eqb-prod-check-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  printf 'CommandName=%s\n' "$EQB_TAT_NAME" >&2
  python3 - "$EQB_TAT_NAME" >"$EQB_TAT_REQUEST" <<'PY'
import base64
import json
import sys

script = r"""#!/bin/bash
set -eu
systemctl is-active eqb caddy
curl --fail --silent --show-error --max-time 10 --output /dev/null \
  --write-out 'local_health_http=%{http_code}\n' \
  http://127.0.0.1:8787/api/health
if command -v ffmpeg; then
  ffmpeg -hide_banner -encoders 2>/dev/null |
    awk '$2 == "libmp3lame" { found=1 } END {
      print "libmp3lame=" (found ? "available" : "missing")
    }'
else
  printf 'ffmpeg=missing\n'
fi
"""
json.dump({
    "InstanceIds": ["lhins-ifm2s9fx"],
    "CommandName": sys.argv[1],
    "CommandType": "SHELL",
    "WorkingDirectory": "/tmp",
    "Username": "eqb",
    "Timeout": 30,
    "SaveCommand": False,
    "Content": base64.b64encode(script.encode("utf-8")).decode("ascii"),
}, sys.stdout)
PY
  "$TCCLI" tat RunCommand --cli-input-json "file://$EQB_TAT_REQUEST" \
    --output json --profile eqb-prod
)
```

`RunCommand` 只提交一次。别给这条命令加 `--waiter`，该选项会循环调用同一个提交接口。保存返回的 `InvocationId`、`CommandId` 和 `RequestId`。下面用已实测的音频预检 ID 演示。新操作先用 `DescribeInvocations --InvocationIds` 查该次活动，取得返回的 `InvocationTaskId`，再用 `DescribeInvocationTasks --InvocationTaskIds` 查任务。后一个接口没有 `--InvocationId` 参数。

```sh
TCCLI=/Users/huangxuewei/.local/bin/tccli
"$TCCLI" tat DescribeInvocations \
  --InvocationIds '["inv-ebssfugb5j"]' --output json --profile eqb-prod
"$TCCLI" tat DescribeInvocationTasks \
  --InvocationTaskIds '["invt-ebssfugb5k"]' --HideOutput true \
  --output json --profile eqb-prod
```

需要看本次已知命令的输出时，才用 `--HideOutput false`。下面只展示同一次执行的任务状态、退出码和输出，不回显命令正文。

```sh
"$TCCLI" tat DescribeInvocationTasks \
  --InvocationTaskIds '["invt-ebssfugb5k"]' --HideOutput false \
  --output json --profile eqb-prod |
python3 -c '
import base64
import json
import sys

response = json.load(sys.stdin)
for task in response["InvocationTaskSet"]:
    result = task.get("TaskResult") or {}
    print(task["InstanceId"], task["TaskStatus"],
          "exit=", result.get("ExitCode"), "dropped=", result.get("Dropped"))
    if result.get("Output"):
        print(base64.b64decode(result["Output"]).decode("utf-8", errors="replace"))
'
```

`PENDING`、`DELIVERING`、`RUNNING` 等状态继续查同一 ID。确认 `InstanceId`、`TaskStatus=SUCCESS`、`ExitCode=0`，并读实际输出后再记录结论。`Dropped` 大于 0 表示输出有截断。提交超时或断连且拿不到 `InvocationId` 时，可用 `DescribeInvocationTasks --Filters '[{"Name":"instance-id","Values":["lhins-ifm2s9fx"]}]' --HideOutput true --profile eqb-prod` 查该实例的近期任务，按此次唯一 `CommandName`、时间和有无 `CommandId` 核对。空结果或多条匹配都不足以确定动作没有执行，继续按同一操作对账，保留原错误与记录。

## 想看某句的分析（BUB-739）

- 单独关掉：经授权后在 `/opt/eqb/shared/.env` 写 `QUESTION_BANK_SENTENCE_WISHES=off` 并重启服务。两个入口和个人空间的回音都不出，
  提过的句子留着；去掉这一行再重启就接着用。
- 退回旧版本不用动表。要彻底删：先 `DROP TRIGGER trg_sentence_wishes_user_deleted`，再 `DROP TABLE sentence_wishes`，倒过来中间删不了账号。

## 找原卷侧库（passage-locate.sqlite）

首页「贴一段英文找原卷」（F1，2026-12-10）用的片段指纹侧库。内容全部从当前发布的卷子推出来，
删掉会自动重建，不进主库、不需要备份。

- 位置：`<rootDir>/data/search/passage-locate.sqlite`（生产即 `/opt/eqb/shared/data/search/`），
  可用 `QUESTION_BANK_PASSAGE_LOCATE_PATH` 改。约 350 套卷时 30 MB 上下。
- 开关：`QUESTION_BANK_PASSAGE_LOCATE_ENABLED=1` 才建库和对外查询；默认关，关着不建文件，
  首页长英文仍走原来的找题。打开要 Owner 点头，经授权后写进 `/opt/eqb/shared/.env` 并重启服务。
- 打开后：服务启动 60 秒后逐套读本机发布文件建库（每套间隔 300 ms，350 套约 2 分钟），之后每次发布
  和每 5 分钟对账。首建和一次要建超过 20 套时（比如一次发布很多套），建完之前首页长英文照旧走原来的找题。
- 建库、对账和查询都在自己的线程（`passageLocateWorker.mjs`，BUB-650），主线程不碰这个文件；线程连续退出 5 次就停下，
  告警键 `passage-locate`，首页走原来的找题，重启服务恢复。
  线程停下时每次查询都记一个 503，`server-errors` 告警可能跟着响，原因相同。每次写入的日志 `[passage-locate]` 带写入用时和线程堆大小。
- 关掉或重建：去掉开关重启即可；要强制重建就停服务后删掉这个文件（连同 `-wal`、`-shm`）。
- 接口：`GET /api/passage-locate?q=`，登录后可用，每人每分钟 30 次，最多读 2000 个字符。

## 网站发布、回退和结果对账

### GitHub Actions 主入口

1. 核对远端当前 `main` 的完整 SHA、该 SHA 的自然 `Verify` 最新一次 attempt。八个 job 全部成功才可部署，包括 `verify`、`e2e` 和各自分片。查看现网 SHA、完整 `生产 SHA → 目标 SHA` 差异、部署暂停 issue 和 Owner 授权。可用下文 Mac `preflight` 读现网 SHA。公共 `https://eqbank.cc/api/health` 用于验证健康，运行版本以控制器证据为准。 [ADR-0026](../adr/0026-github-actions-ci-authority.md)
2. 所有差异都走 `Deploy` 的 `auto` 和 `production`，不再等 Owner 批准（Owner 2026-12-04 定）。发现受保护持久化路径时，计划脚本自动判定：判定偏向 `migration`：受保护差异的改动块及前后 8 行里出现建表改表、写数据的 SQL、schema 版本、`PRAGMA` 或 `.exec(` 的按 `migration`（先做数据库快照，上线后不能一键回退代码），其余按 `code-only`。手动选模式只能改得更严。计划绑定目标 SHA、生产基线和受保护持久化路径摘要，任一项变化就停止并重做计划。主机配置与稳定 launcher 走单独维护授权。 [根部署规则](../../AGENTS.md#owner-mac-deployment) · [Deploy workflow](https://github.com/Buqisir/english-question-bank/actions/workflows/deploy.yml)
3. 跟到部署 job 和控制器回执读回。`plan=success`、`deploy=skipped` 只在部署暂停时出现。核对目标 SHA、生产 SHA、`eqb` / `caddy` 状态和对外健康，再记录到对应 Linear。
4. 需要且已授权紧邻上一版回退时，在 Actions 打开「回退到上一版」，输入 `ROLLBACK`。控制器依可信 activation 回执决定是否有可用 `previousSha`。迁移上线、历史不明或上一版 release/marker 缺失时该入口拒绝。成功默认开 `deploy-paused` issue，确认要恢复上线后关闭全部打开的暂停 issue，再手动跑 `auto` 或等下一次 main 全绿。关闭 issue 本身只解除 Actions 暂停。回退成功但暂停 issue 创建失败时，先补暂停 issue，保留原回执。 [回退 workflow](https://github.com/Buqisir/english-question-bank/actions/workflows/rollback.yml)
5. 重启前控制器让服务器不接新的长任务，等手上的做完（BUB-677，Owner 2026-12-23 授权）：最多 5 分钟；有发布在跑就等到它结束，合计 16 分钟还没完，这次部署以 `PUBLICATION_STILL_RUNNING` 失败，什么都没改，等发布结束再重跑 Deploy。API 若在发布途中彻底起不来，这时直接重跑即可：新一轮读不到发布，很快就放行。结果看部署输出里的 `EQB_DEPLOY_YIELD`。要不等直接部署（会切断正在做的任务），在主机上 `touch /opt/eqb/deployments/yield-off`，用完删掉。回退也会等：急着回退、等不及发布结束时，先放这个文件再跑回退。

### Owner Mac 受限控制器备用

使用 `/Users/huangxuewei/Projects/eqb-deploy` 的干净 `main`。本机 Keychain 项 `eqbank-deploy-ssh-private-key`（账户 `eqbank`），本机部署配置 `~/.config/eqbank/deploy/env` 和固定主机公钥 `known_hosts` 由 wrapper 使用。SSH 通道只收控制器命令，主机 shell 请用授权的 TAT 入口。Actions 暂停和 Actions 部署正在进行时先协调，Mac 入口不会替你检查 Actions 暂停 issue。历史 TAT bootstrap、barrier、rebind、旧 `deploy-remote.sh` 和旧 UUID status 都已退出日常部署。 [ADR-0027](../adr/0027-owner-local-website-deployment.md) · [控制器运维记录](../cuts/controlled-ssh-maintenance/plan.md)

```sh
cd /Users/huangxuewei/Projects/eqb-deploy
git status --short --branch
# 确认 main 干净后同步，再核对 HEAD、origin/main 和已批准的完整 SHA。
git fetch origin main
git merge --ff-only origin/main
git rev-parse HEAD origin/main
scripts/local-deploy.sh plan
scripts/local-deploy.sh preflight --owner-said-preflight
```

`plan` 核对当前 main 和 CI。`preflight` 读取生产 SHA、受限控制器版本、布局和服务状态。SSH 握手失败时可核对 `EQB_DEPLOY_DIRECT_INTERFACE`（默认 `en0`）和固定主机公钥，保留密钥在 Keychain。下面的 Mac 命令会重新解析最新 main，接受的是部署最新版授权。Mac 备用入口不做自动分类，按 Actions 计划结果里的 `mode` 选下面的命令。

```sh
# 普通网站部署
scripts/local-deploy.sh deploy --owner-said-deploy-latest
# Actions 计划判为 code-only 时
scripts/local-deploy.sh deploy --owner-said-deploy-latest --code-only
# Actions 计划判为 migration 时
scripts/local-deploy.sh deploy --owner-said-deploy-latest --migration
```

### 响应丢失或 UNKNOWN

超时、断连或回执不明时，用同一次 Actions run、部署目标 SHA、批准基线、服务健康及受支持的只读 `preflight` 对账。需要主机证据时在原授权范围内只读核对 `/opt/eqb/deployments/receipts/` 内与该目标和时间匹配的控制器回执。区分生产实际选中的 release、回执里的结果以及当前服务健康。对 TAT 则查询原 `InvocationId` 和该实例的任务。保持 locks、admission 标记和原始证据，UNKNOWN 不重放，流量重开后不得用流量关闭前的快照覆盖生产数据。迁移和主机维护各走对应的受审恢复流程。

## 最近验证

2026-11-30 已验证专用身份的状态查询、RunCommand 和执行结果查询。音频预检 `inv-ebssfugb5j` / `invt-ebssfugb5k` 为 SUCCESS、ExitCode 0、Dropped 0。Ubuntu 24.04.4 上已有 `/usr/bin/ffmpeg` 6.1.1-3ubuntu5 和 libmp3lame，以应用账号 `eqb` 实际生成 MP3 通过。操作记录见 [BUB-302](https://linear.app/bubububu/issue/BUB-302)。

后续新增服务器操作、变更入口或完成密钥轮换时，将经过验证的命令、适用范围、日期及工单链接更新到本文；密钥值和用户数据不入文档。运行版本与未完成事项以控制器回执和对应 Linear 工单为准。
