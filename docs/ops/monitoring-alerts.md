# 监控与告警（体检 B2 / S7 / D7）

Owner 2026-12-09 定：外部拨测和心跳用 Better Stack 免费版（告警发 Owner 邮箱），规则告警另推 ntfy 手机 App。
方案与调研：https://claude.ai/artifact/8WRZtwYbfnGjVso7WgmZKw

## 三层

1. **外部拨测**（Better Stack 控制台，Owner 账号）：Keyword 监控打 `https://eqbank.cc/api/health/ready`（上线前先用 `/api/health/deep`），关键字 `"ok":true`，每 3 分钟；Status 监控打首页。
2. **心跳**：`server/monitoring/alertWatcher.mjs` 在所有规则安静时每分钟向心跳地址发一次空 POST。进程卡死、反复重启或主机失联，心跳断，Better Stack 自己报警。
3. **规则告警**：同一个巡检器每分钟按滑动窗口算聚合数，越线时向心跳地址报 `/fail`（开 Better Stack 事故，发邮件）并推一条 ntfy；全部恢复后推「已恢复」并恢复心跳（关事故）。同一规则 2 小时内不重复，升级为紧急时立即再推。

## 规则（初始阈值，公测一周后按实测回调）

| 规则 | 窗口 | 越线 | 紧急 |
| --- | --- | --- | --- |
| 各盘水位（按设备去重：数据库、试卷资源、导题文件、用户文件所在盘） | 每 5 分钟采样 | ≥80% | ≥90% |
| 盘增长 | 最近 3–26 小时样本（重启后重新累计） | 7 天内写满 | 2 天内 |
| 409 写冲突 | 15 分钟 | ≥5 | — |
| 主线程卡顿 | 5 分钟 | 累计 ≥60 s 或单次 ≥10 s | 单次 ≥30 s |
| 5xx | 5 分钟 | ≥10 | ≥50 |
| 登录失败（登录接口 400/401/403） | 15 分钟 | ≥30 | — |
| 其他 401/403 | 15 分钟 | ≥200 | — |
| 429 限流 | 15 分钟 | ≥50 | — |

发出去的只有规则名、次数、百分比和 GB 数，不含账号、令牌、Cookie、卷号、路径或请求号（S7）。服务日志里每次触发和恢复记一行 `{"ev":"alert","rule":…,"state":"firing|resolved"}`。

## 配置

写在生产 `/opt/eqb/shared/.env`（密钥，不进仓库、不进日志），服务启动时读取；两项都没有时巡检器不启动，日志记 `alert-watcher` `disabled`。

| 变量 | 说明 |
| --- | --- |
| `EQB_ALERT_HEARTBEAT_URL` | Better Stack 心跳地址，必须 https |
| `EQB_ALERT_NTFY_TOPIC` | ntfy 主题名（字母数字、`-`、`_`，主题名即密码） |
| `EQB_ALERT_NTFY_SERVER` | 可选，默认 `https://ntfy.sh` |
| `EQB_ALERT_DISK_WARN_PCT` / `EQB_ALERT_DISK_CRIT_PCT` | 可选，演练时临时调低 |

## 演练

- 通知链路：在主机上以 eqb 用户运行 `node --env-file=/opt/eqb/shared/.env scripts/send-test-alert.mjs`，发一条测试告警、5 秒后发恢复。不制造故障。
- 规则链路：在预览环境把 `EQB_ALERT_DISK_WARN_PCT` 设为 1 启动，下一分钟应收到盘水位告警；停服务应在心跳周期加宽限（10 分钟）内收到心跳缺失告警。
- 验收：Owner 手机 ntfy 和邮箱都实际收到，记录从触发到收到的分钟数。
