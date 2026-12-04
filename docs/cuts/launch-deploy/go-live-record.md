# 生产上线实况记录（含 M1 历史基线）

现行操作以[服务器运维手册](../../ops/tencent-server-operations.md)为准。本页保留完成的生产
变更和历史基线。执行前另取当前环境证据与适用授权。（Owner 2026-12-04 定。）

## 2026-12-04：BUB-340 生产句子分析关闭

据主会话 t29q 的生产验收记录，生产代码为 `b39f7f894f569631f7f0dbc40a195a8b5da91557`。
在排他 `deploy.lock` 内向 `/opt/eqb/shared/.env` 新增
`QUESTION_BANK_SENTENCE_ANALYSIS_ENABLED=off` 并重启，其他配置原字节保留。
TAT `inv-nc0f1cgnu4` / `invt-nc0f1cgnu5` 为 SUCCESS、exit 0、Dropped 0，
健康检查 200。agent-local 在实际整卷 `paper-gaokao-2020-i` 选完整句并点击分析，
页面显示「句子分析暂不可用」，可见 busy 为 0，AI 额度 used 12 → 12、`serverKeyAvailable` 仍为 true。

恢复由 Owner 另行决定。经授权后在同一配置入口调整句子分析开关，按同一生产锁和
重启流程操作，并复核健康、真实整卷交互和额度。本轮按关闭状态交付。

## 2026-12-04（UTC）：BUB-335 首次归属迁移完成

[BUB-335](https://linear.app/bubububu/issue/BUB-335) 已部署并结案。
生产由 `8b53650eec1c4817bbc39322a22cbbc6cacb45e3` 切换至
[`4617d9aa861e9e16a0c02dbc52f3518f56175a9a`](https://github.com/Buqisir/english-question-bank/commit/4617d9aa861e9e16a0c02dbc52f3518f56175a9a)，
主机配置仍为 `416d30c1643a3a39c94360459ee73d9ab3bf3c9d`。
目标的 [Verify 47259177514](https://github.com/Buqisir/english-question-bank/actions/runs/47259177514)
attempt 1 精确八项成功。经 Owner 授权与 Astra、Neon 双审，采用固定 v3
一次性离线维护，未安装新的长期控制器。

- 唯一操作：`bub335-a-295d485a58b3400ab75351aec2bc176f`；
  root TAT `inv-wc0a1xgu2f` / `invt-wc0a1xgu2g`，SUCCESS、exit 0、Dropped 0。
  原调用为 05:34:55Z 至 05:40:08Z，无重派或恢复。
- 同操作先有完整 native 冷备，再写 `WRITE_INTENT`；
  `migrate → backfill → check` 依序通过。独立只读确认归属三表齐、
  source/verified epoch 一致、93 coverage、196 claims。
- 单只 QA 会话的真实 staff 消费 GET 200，精确响应绑定通过；撤销后同凭证
  GET 401。`SESSION_REVOKED`、`OPEN_INTENT`、`TERMINAL` 均属同操作。
- 独立回验 `inv-uc0a76gsur` 确认 current 与实际 MainPID provenance 均为目标，
  `/api/health` 和 `/` 均 200，barrier 已清；eqb、Caddy 和备份 timer
  均恢复 active/enabled。`inv-uc0a7vg60g` 确认 vdb 及两个原 backing bind 恢复 rw。
- Caddy systemd Stopped → Started 为 05:35:00.706717Z 至 05:40:05.268658Z，
  共 304.562 秒；这是服务日志计时，不是公网精确不可用区间。
- 冷备 `baseline`、逻辑核验副本 `baseline-check` 和事件保留在
  `/opt/eqb/deployments/bub335-a-295d485a58b3400ab75351aec2bc176f`。
  `inv-gc0a9a0xiw` 确认 manifest 506 项、三库在，无 restore 记录。
  **流量已开放，不得用本次维护前冷备覆盖在线数据。**

固定 payload SHA-256 为
`939b89782b9f0ef566deeb1d02d624a1209dee3ca489dd277c635ef816ac3327`；
runner 为 `695598f39d94268feb11a54b534b1a2855bd732f6b3fb6ccf998a89728f0df46`。
未运行 BUB-336 SQL。BUB-322 提速尚未上线，本次不代表其性能验收通过。

## M1 历史基线（2026-07-07）

`runbook.md` 是"计划怎么做"；本文件记录"实际做成了什么样"。
2026-07-07 小川经腾讯云轻量应用服务器「执行命令（TAT）」对生产机做
**只读**核实（未改动任何生产配置），补齐本记录。核实前的红线
（"补齐之前不要在服务器上跑 `pull-run-push.mjs` 或改生产配置"）自本次
起解除——但下面「仍需注意」两条在动生产前仍要过一遍。

## 服务器基础事实（TAT 只读核实）

- 实例：`eqb-hk-1`（腾讯云轻量应用服务器），香港三区，公网
  `43.129.215.118`，内网 `10.5.0.7`，2 核 / 2GB（swap 5GB）/ 40GB SSD，
  到期 2026-08-04。
- OS：Ubuntu 24.04.4 LTS，内核 `6.8.0-124-generic`。
- Node：`v24.18.0`（`/usr/bin/node`）。`sqlite3` CLI 在
  `/usr/bin/sqlite3`。
- `eqb.service`：`active` + `enabled`（开机自启）。Caddy：`active`，
  v2.11.4。
- 仓库：`/opt/eqb/english-question-bank`，属 `eqb` 用户（root 直接跑
  git 会触发 dubious-ownership，需 `runuser -u eqb`）。

## 逐项核实

- **[x] go-live 部署 commit / 分支**：`ec23627`（Merge PR #261
  `Buqisir/ui/teal-alpha-cleanup`），分支 `main`，commit 时间
  2026-07-05T21:46（-07:00）。**生产落后于本地 `main`**：本地 HEAD 已到
  `cd142f3`（#267），即 7-06 的导题 UI 退役三刀（#263-265）、7-07 的
  process-slim（#266）与 guard-hook deny 升级（#267）都尚未部署到生产。
  对 M1「owner 独用」无功能影响（owner 走后台导题），但下次 `deploy.sh`
  会把这些一起带上，属预期。
- **[x] FG-1（`--experimental-sqlite`）**：**不需要**。实际
  `ExecStart` = `/usr/bin/node --env-file-if-exists=<repo>/.env
  server/api.mjs`，无该 flag；服务在 Node v24.18.0 上 `active`，
  `/api/health` 返回 200 → `node:sqlite` 无需 flag 即可用。
- **[x] FG-2（argon2 编译依赖）**：间接确认可用。`users` 表有 owner
  账号、`sessions` 表有 3 条真实会话、`/api/auth/me` 返回 401（而非
  500）→ argon2 原生模块编译成功且登录链路正常。（未单独查
  build-essential/python3，登录能跑即证明够用。）
- **[x] FG-3（DNS + Caddy 证书）**：公网 `https://eqbank.cc/` 返回
  HTTP/2 200、`server: Caddy` → DNS 指向 + Caddy 自动签发 HTTPS 均正常。
  （本地 `dig` 得到 198.18.0.43 是本机 DNS 代理的假地址，以公网 curl
  为准。）
- **[x] FG-4（远端 `user-data.sqlite` 服务器自建）**：确认。该库里是
  生产运行时产生的数据——1 个 owner 账号 + 3 条真实 session——说明是
  服务器 `ensureUserDatabaseShape()` 自建自用，非本地文件推入。
- **[x] R2 备份 cron + 可恢复性**：**cron 已装并在跑**。root crontab：
  `30 3 * * * cd /opt/eqb/english-question-bank &&
  ./scripts/backup-to-r2.sh >> server/logs/backup-to-r2.log`（03:30 北京
  时间）。rclone remote `r2:` + `/home/eqb/.config/rclone/rclone.conf`
  （属 eqb，600，285B）都在。R2 桶 `eqb-backup` 实测 **1016 个对象 /
  50.2 MiB**，`backup-to-r2.log` 最近修改 2026-07-07 03:31 →
  **备份每天成功推送**。⚠️ 唯一报错：每天备份里
  `paper-2024-jslk-english/paper-asset.json` 复制失败（status 501），
  正是下面「仍需注意 #1」的那个数据孤儿；两个 sqlite 库和其余 1000+
  文件均成功。**可恢复性尚未做过恢复演练**（有对象，未验证 restore）。
- **[x] `.env` / `rclone.conf` 位置**：`.env` 在仓库根
  `/opt/eqb/english-question-bank/.env`（含 `DEEPSEEK_API_KEY` 等，
  值不记）。`rclone.conf` 在 `/home/eqb/.config/rclone/rclone.conf`
  （remote 名 `r2`）。`/root/.config/rclone/` 为空。
- **[x] 首批账号 / 模式**：**1 个 owner 账号**（`id=user-8be7f10c…`，
  `role=owner`），`users` 表非空 → **enforced 模式已开**（开放模式已
  关）。member 账号 **0 个**（尚未进 M2）。
- **[x] 与 runbook 的偏差**：无重大偏差。`ExecStart` 与 `eqb.service`
  模板一致，未加 `--experimental-sqlite`（Node 24 不需要）。

## 仍需注意（动生产前过一遍）

1. **数据孤儿 `paper-2024-jslk-english`**：磁盘上有
   `app/public/paper-assets/paper-2024-jslk-english/`（扁平结构、不在
   任何 DB 表），是一次没跑完的测试导入残留。它在生产**天天让备份报
   501**，也是数据一致性缺口的一部分。清理它（生产 + 本地）能同时消掉
   备份报错和 DB↔assets 不一致。属独立 small cut，owner 拍板后做。
   另有 `paper-fe8e7a65` / `paper-ee10da87` 两个 DB 标 published 但
   assets 缺失的孤儿，需一并核实。
2. ~~备份可恢复性未演练~~ **✅ 已演练（2026-07-13）**：最新前缀
   `20260712T193001Z/` 两库拉回 /tmp → `PRAGMA integrity_check` 双 ok →
   临时端口 18787 用恢复库起服务 health ok + auth/me 401 正常 → 清理。
   恢复库 273/273 篇、users/sessions/drafts 3/25/3 与生产吻合；体裁列
   仍旧题型名（快照早于当日真值同步，时点正确）。R2 现存 10 个日期前缀
   （retention 14）。

## 追记 2026-07-09：导出线运行时系统依赖（事故补档）

owner 实测「导出 PDF」在生产 500（前端只显示"没成功，可以再试一次"，
服务端日志无痕迹）。根因：DOCX/PDF 导出线依赖两个**系统级**外部命令，
生产机从未安装过——这条路自 go-live 起就不通，E2E 冒烟走的是
vivliostyle print-pdf 线所以未暴露。

- `zip`（`server/exports/docxRenderer.mjs` 打包 .docx 用）→ `spawnSync zip ENOENT`
- `soffice`（LibreOffice，DOCX→PDF 转换）→ `LibreOffice soffice not found`
- 中文渲染还需 CJK 字体，否则导出成功但中文成方块

已装（2026-07-09，apt）：`zip unzip libreoffice-writer fonts-noto-cjk`
（--no-install-recommends）。QA 账号实测 `/api/exports/pdf` 200、
61KB、%PDF-1.7、中文正常、单题组 ~2.2s（soffice 冷转换）。

**重建服务器 checklist 必带**：`apt-get install -y --no-install-recommends
zip unzip libreoffice-writer fonts-noto-cjk`。候选改进（挂账）：启动时
预检 zip/soffice 并在 /api/health 暴露导出线就绪状态，避免静默断路。

## 追记 2026-07-09（二）：精排 PDF 线（vivliostyle）的 Chromium 系统库

owner 复报导出仍失败——上一条追记修的是 DOCX→LibreOffice 线（组卷篮
「导出 PDF」），owner 点的是**草稿卷工作台「精排 PDF」**（vivliostyle→
无头 Chromium），另一条线另一个断点：playwright 的 chromium-1194 二进制
在 /home/eqb/.cache/ms-playwright，但 9 个系统共享库缺失，浏览器 exit 127。

`ldd chrome | grep "not found"` 精确清单已装（apt，--no-install-recommends）：
libxcomposite1 libxdamage1 libxfixes3 libasound2t64 libatk1.0-0t64
libatk-bridge2.0-0t64 libatspi2.0-0t64 libgbm1 libpango-1.0-0

QA 实测 owner 原路径（建草稿→加题→POST /api/draft-papers/:id/print-pdf）
200、80KB %PDF、拉回目检版式正常。**流程教训：验修复必须走用户报障的
原按钮路径——两条 PDF 线各有断点，修一条测一条会漏。**

重建服务器 checklist（合并两条追记）：
`apt-get install -y --no-install-recommends zip unzip libreoffice-writer
fonts-noto-cjk libxcomposite1 libxdamage1 libxfixes3 libasound2t64
libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libgbm1 libpango-1.0-0`

挂账不变：health 暴露两条导出线的就绪状态（zip/soffice/chromium 预检）。
新挂账：print-pdf 面的空题干渲染成「1. 56」裸题号行（屏幕面已治，打印
面未同步，小刀）。

## 追记 2026-07-09（三）：导出字体保真（owner 报「PDF 字体不对」）

症状：print-pdf 导出的 PDF 英文是 DejaVu Serif（非 Times 形制）、中文
回落不定（宋体名全部 miss）。根因：排版标准字体栈里的名字
（Times New Roman / SimSun / Songti SC / STSong / SimHei）在 Ubuntu 上
一个都不存在，fc-match 全部落到 DejaVu（无汉字字形，中文字形按 glyph
级随机回落）。

已修（2026-07-09）：
- `apt-get install -y fonts-liberation`——fontconfig 标准
  30-metric-aliases 自动把 Times New Roman 映射到 Liberation Serif
  （公认等宽度替身）。
- 新增 `/etc/fonts/conf.d/65-eqb-paper-fonts.conf`：宋体族名
  （SimSun/宋体/Songti SC/STSong）→ Noto Serif CJK SC（思源宋体，
  fonts-noto-cjk 自带）；黑体族（SimHei/黑体/Heiti SC/STHeiti）→
  Noto Sans CJK SC。`fc-cache -f`。
- 验证：同一草稿卷 before/after 导出对比，嵌入字体
  DejaVu* → LiberationSerif*，目检版面与真题气质一致。vivliostyle
  按次启动读 fontconfig，无需重启服务；LibreOffice（DOCX→PDF 线）
  同样受益于别名。

**重建服务器 checklist 必带**：`apt-get install -y fonts-liberation` +
恢复 `/etc/fonts/conf.d/65-eqb-paper-fonts.conf`（内容见本仓
`deploy/` 若已收编，或按上述别名重写）。

## 追记 2026-07-13：draft-desk-b + r1-genre-truth 部署（含刀B上线前置实测）

部署 `2c01e2b`（deploy-remote.sh 一键，eqb+caddy active、health ok、
eqbank.cc 200），随后两项部署节点动作：

- **r1 体裁真值同步生产库**：停服 → `node scripts/genre-truth-apply.mjs
  --write`（dry-run 先行 273 changed/0 missing；自动备份
  `question-bank.sqlite.bak.genre-r1`）→ 起服 → 生产跑
  `verify-genre-truth.mjs` **12/12 绿**。分布与本地一致：记叙101/说明116/
  议论9/应用31/新闻16。
- **刀B Chromium 前置**：`cd server && npx playwright-core install chromium`
  （eqb 用户）+ `sudo npx playwright-core install-deps chromium`。注意：
  池子 `channel:'chromium'` 实际用**全量 chromium-1194**（vivliostyle 线
  已装过、rev 恰好相同，进程路径实证）；headless_shell-1194 本次新下载
  但未被池子使用。**重建 checklist**：两个 install 命令都跑（rev 由
  server/ 的 playwright-core 锁定）。
- **刀B 实测（重启后干净测，QA 走临时 session、测毕销毁）**：
  冷启动（spawn+5页渲染）**2.54s**；暖渲染（常驻浏览器、9页教师卷）
  **2.12s——超 ≤1s 预算约 2 倍**（本地 ~700-800ms，2核 VM 差距合理）；
  缓存命中 0.41s。常驻 Chromium **~590MB RSS**（7 进程），机器
  available ~1.3GB。**两项均入 watch**：延迟超预算如实报 owner（编辑
  触发重渲 ~2s，重复查看走缓存 0.4s，可用不丝滑）；内存占 2GB 机 30%，
  若出现压力候选换 headless_shell 或按需启动。

## R2 恢复演练（2026-07-14，小川执行，全程只读+/tmp 自清扫）

- 档位：`r2:eqb-backup/20260713T193001Z`（每日 cron 03:30 北京准点，
  近四天档齐全，单档 289 对象）。
- 双库 rclone 拉回 /tmp → `PRAGMA integrity_check` 双双 **ok**；
  行数与生产实库**逐表一致**（sources/passages/question_groups =
  273×3，questions = 1530；user-data users = 3）。
- 抽样资产（paper-2026-i/latest/paper-asset.json）与生产磁盘
  **字节级一致**（cmp）。
- 结论：**备份可恢复性已机器证明**。附注：最新档含 jslk 夹具 3 对象
  （历史留存无害）；fixture-move 刀清掉生产源目录后，后续档自然不含，
  501 报错随之消失。演练脚本模式：restore→integrity→对帐→抽样→trap
  自清，可复用。
