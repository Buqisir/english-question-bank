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
| 主线程单次长卡顿（stall-long，只是提醒） | 5 分钟 | 单次 ≥1 s（且没到上面的卡顿线） | — |
| 组件自报问题（component:*，如 `component:otter-wal` 词典库 WAL checkpoint 失败、超 256 MB 或连续 3 次拷不完） | 组件设上到清掉为止 | 设上即越线 | 组件决定 |

stall-long 是提醒：只推 ntfy（同一规则 2 小时最多一条），不报心跳 `/fail`、不开 Better Stack 事故；卡的是什么看服务日志里同一时刻的 `loop-stall` 行（`inflight`、`background` 写明请求和后台阶段，100 ms 起记）。`background` 只说谁开着，可能只是在等；真正跑了多久看 `ran`（每个有名字的后台工作在这次卡顿里占的毫秒，≥10 ms 才记）。`ran` 加起来远小于 `ms`，就不是这些后台工作，去看 `inflight`、`finishedDuringStall` 和 `gc`。有名字的一段自己满 100 ms 时另记一行 `slow-segment`（BUB-712；一段可以套着另一段，如 `review-finalize` 里的 `import-ops:write`，两行和 `ran` 里的两项都算了同一段时间，不要相加）：`stage`、`db`、`ms`、所在请求，`parts` 是其中几步各占多久（`beginMs` 等写锁、`commitMs` 提交、`checkpoint` 提交里带了 WAL checkpoint），`thread` 是这一段自己的 CPU 和读盘，`memory` 是整个服务的文件缓存和换入，从 `sinceMs` 毫秒前那次读数算起（平时不读，没有紧挨着的起点）。component:* 和其它规则一样开事故。

收尾（BUB-712）由子进程写审卷库，每次一行 `review-finalize-write`：`by` 是 `worker` 或 `server`（带 `reason`），`waitMs` 等别的进程的锁，`lockMs` 占锁，`commitMs` 提交，没写成时有 `failed`。它写的时候接口进程自己的写排队：排了 1 秒以上记 `review-write-queued`；没排队就去写记 `review-write-ungated`（是代码漏了，要修），排了仍报忙记 `review-write-busy`。后两种加起来一天满 3 次，就在审卷库所在目录（线上 `/opt/eqb/shared/data`）放一个空文件 `finalize-write-on-server`，下一次收尾起改回接口进程写，不用重启；删掉文件恢复。

发出去的只有规则名、次数、百分比和 GB 数，不含账号、令牌、Cookie、卷号、路径或请求号（S7）。服务日志里每次触发和恢复记一行 `{"ev":"alert","rule":…,"state":"firing|resolved|notice"}`。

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

## 每日向量体检（BUB-384）

Owner 2026-12-10 同意（方案「检索、相似篇章与听力推荐算法完善方案」第二节第 2 项）。`server/monitoring/vectorHealth.mjs` 每小时看一次，距上次检查满 24 小时才真正检查（状态存 `data/logs/vector-health-state.json`，重启不重置），在发布读者上下文里建相似篇章向量快照，日志记一行 `{"ev":"vector-health","kinds":{"passage":{…}}}`：有画像的卷数、组数、新鲜、过期、缺失、待补卷数、坏文件、缺大意或检索 metadata 的卷数、孤儿侧库文件数（孤儿 = 侧库文件对应的卷没有当前发布；有发布只缺画像来源的卷算在前一项，不算孤儿；孤儿只记数，不删）。体检只管向量覆盖，不管排序分数线；相似篇章切到新排法后，影子和展示日志靠 `ranker` 字段区分新旧排法（缺 = 旧排法）。

| 提醒 | 条件 | 发到 |
| --- | --- | --- |
| 向量待补 | 过期 + 缺失 > 0，且连续两次检查相隔 ≥ 23 小时；持续时每天一条 | ntfy（普通优先级，不开 Better Stack 事故） |
| 算不了画像的卷数变了 | 和上次检查不同（首次只记基线） | ntfy |

收到「向量待补」后，在能跑模型的地方（Mac 或云端，先 `npm ci --prefix scripts/similar`）运行 `node scripts/similar/fill-pending.mjs --all`。它只算服务器 `GET /api/similar-vectors/pending` 列出的组，`PUT ?merge=1` 合并上传，再跑一次应为 0。听力材料的话题向量是另一种（`--kind listening`，侧库 `similar-vectors/listening/`，体检里单独计数、按段计），提醒里会带上这个参数；软发布后的自动补算篇章和听力都跑。导题（`fast-import.mjs`）和返修（`repair.mjs`）软发布并记完回执后，会自动对该卷跑一次（`scripts/similar/after-publish.mjs`，`EQB_SKIP_SIMILAR_FILL=1` 跳过）；失败只告警，不挡发布。

搜法（BUB-382，kind `search-phrases`）用同一套计数和提醒，待补清单是 `GET /api/similar-vectors/pending?kind=search-phrases`（带 `cursor` 翻页，每页 ≤200）。搜法要 Haiku worker 写，服务器和脚本都不跑模型：收到「搜法待补」后按 `scripts/search-phrases/backfill.mjs` 开头的步骤补（`review.mjs search-phrases-pending` 取清单 → 两个 worker 写 → `assemble` → `review.mjs backfill-search-phrases` 逐卷 `PUT ?merge=1`）。返修软发布后 `repair.mjs` 会取该卷的待补组、切好 worker 输入并打印这几步（`EQB_SKIP_SEARCH_PHRASES_FILL=1` 跳过）；失败只告警。
