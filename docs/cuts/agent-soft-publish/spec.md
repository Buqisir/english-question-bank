# Agent 软发布、软发布区走查与 Owner 转正 规格

Status: Accepted（Owner 2026-12-07 07:34 PT「可以，你可以开干了」，四个待定问题按推荐定）。未实现、未部署。
Ticket: [BUB-379](https://linear.app/bubububu/issue/BUB-379)
Owner 决定来源：2026-12-07 项目线程「让 Agent 软发布返修版本」（时间均为太平洋时间）。
方案与调研：[方案文档](https://claude.ai/artifact/7pc2ob6uj2xyzs26FPYE9m)。
相关：[BUB-300](https://linear.app/bubububu/issue/BUB-300)（软发布读侧，2026-11-29）、
[试卷远端接管](../paper-remote-handoff/spec.md)（hydrate 取回）。

## Problem

Owner 的目标（2026-12-07 06:54）：以后只跟 Agent 聊，Agent 从云端取回卷子改，改完的新版本能替换线上任何东西，包括冻结 PDF；
不再依赖本机或临时工作区的原材料，也不想维护审核页。

现在卡在三处（证据：读 main `15d8444c` 代码，未实测）：

1. **Agent 不能软发布。** staff 和 public 发布都只走 Owner 审核页
   `POST /api/import-reviews/papers/:p/revisions/:r/publish`（Owner 人类会话 + 同源）。
   发布令牌 `/api/import-agent-reviews/papers/:p/promotions` 只能发 public，且要 Owner 批准记录。
   AGENTS.md 写着「Agents never publish」。
2. **已公开的卷挂不上 staff 新版。** `canonical_paper_publications` 每卷只有一行 `is_current = 1`。
   `assertPaperImportVisibility` 对已公开卷发 staff 报 `IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT`
   （「已有公开版本，修订请留在审卷预览」），这是 BUB-300 决定 1 的实现。
3. **软发布区要 Owner 一个人逐卷查。** 软发布区现有很多卷，Owner 说一个人查太累（2026-12-07 07:10）。

已有、可以复用的：

- 文件层：staff 发布是 `version_only`，只装 `versions/vN`，不动公开的 `latest`（`server/paper-import/storage.mjs`）。
- staff 转 public：`promote_public` 同版晋级，核对版本和 digest 后换 `latest`，不重建，可回滚（`importReviewStore.mjs`、`runPromotionWorker.mjs`）。
- 读侧：所有老师侧入口都经过 `createPublicationReader`（`server/paper-canonical/visibility.mjs`），
  只有 role=owner、accountKind=human、非 Agent 令牌的会话能读 staff。
- 线上号 `agent-cloud` 是 owner 角色、accountKind=human，已能读软发布版本；
  [云端讲评抽查](../../agents/cloud-lecture-review.md)已在用它逐卷读讲评。

## User outcome

- Agent 取回、改完、送审后自己软发布。Owner 不用打开审核页。
- 已公开的卷：老师继续看公开旧版；Owner 打开同一张卷看到软发布的新版（Screen、四款 PDF、听力、讲评）。
- 走查 Agent 用 `agent-cloud` 替 Owner 逐卷走查软发布区，报告只把需要 Owner 判断的事交给 Owner。
- 硬发布（public）的放权范围由 Owner 定（见待定问题 2）。转正复用同版晋级，不重建，可一键回滚。

## User stories

1. 作为 Owner，我在聊天里提出改卷需求，Agent 改完就软发布，我在真实页面里看新版。
2. 作为 Owner，我打开一张已公开的卷，顶部有一条只有我看得到的提示：有 Agent 软发布的新版，可看改动、转正或撤回。
3. 作为老师，Agent 软发布期间我看到的一直是公开旧版，搜索、整卷、PDF、听力、草稿卷都不受影响。
4. 作为 Owner，我不用自己逐卷查软发布区。走查 Agent 按固定清单走完，报告里标好每个问题属于哪类、谁来修。
5. 作为 Owner，发布出错时我能一键回滚，记录里能看出是哪个 Agent 发的。

## Accepted decisions

| # | 决定 | 来源 |
| --- | --- | --- |
| D1 | Agent 改完就软发布（staff，仅 Owner 人类会话可见） | Owner 2026-12-07 06:58 |
| D2 | 硬发布（public）先由 Owner 来；放权范围见待定问题 2 | Owner 2026-12-07 06:58、07:06 |
| D3 | 要一个走查 Agent，用线上号查软发布区的呈现问题（第一批上线那类），不审代码改动 | Owner 2026-12-07 07:10 |
| D4 | 不把原材料放 Google Drive；返修从云端封存版本取回 | Owner 2026-12-07 06:54 |
| D5 | 讲评由 Opus 写（导题线程已定）；走查中需判断的部分同样用 Opus | Owner 2026-12-07（导题线程）；本线程提议 |
| D7 | 已公开卷：新版走现有预览、卷详情页一键转正（S2/S3）；取代 BUB-300 决定 1。07:47 改定：不加预览指针、不动数据库 | Owner 2026-12-07 07:34、07:47 |
| D8 | 硬发布分级放权：讲评、解析、重出 PDF、拼写排版由走查 Agent 核对后硬发布，每天给 Owner 清单、可一键回滚；改答案、新卷首发、增删题仍由 Owner 转正 | Owner 2026-12-07 07:34 |
| D9 | 走查先做 1 张样板卷给 Owner 看报告格式，满意后一张一张走完 | Owner 2026-12-07 07:34 |
| D10 | 硬发布后出重问题，只由 Owner 回滚或转回 | Owner 2026-12-07 07:34 |
| D6 | 严禁批量遍历生产接口；走查一次一卷、卷间留间隔、只读 | 项目规则，2026-12-07 03:55–05:35 PT 生产 502 事故 |

### S1 Agent 软发布入口

- 新路由 `POST /api/import-agent-reviews/papers/:p/revisions/:r/soft-publish`。
- 只认导题账号会话（`accountKind === 'import_agent'`）。导题令牌、发布令牌、普通账号、Owner 会话都返回 401/403。
- 服务端固定 `targetVisibility = 'staff'`；请求里出现 public 返回 403 `IMPORT_REVIEW_PROMOTION_VISIBILITY_FORBIDDEN`。
- 门槛同 Owner 发 staff：必须是该卷最新 Candidate，bundle 和渲染构建一致，硬门通过。
  复用现有发布槽位、leader 锁和幂等；同一张卷同时只跑一个发布。
- 不需要 Owner 批准记录：发布时由导题账号记下对这个 revision 的批准，批准回执带 `approvalTarget: 'staff'`；
  发布令牌（ship / retry_ship）拒绝这类批准，不能借它发 public（独立审查 Must Fix）。卷已公开时在记批准前就拒。
- 操作复用 `owner_publish` 模式（不改操作表的 CHECK 约束，免迁移），
  审计靠 actor：操作、批准和回执都记导题账号名（如 `agent-cloud-import`），与 Owner 账号区分。
- 卷从没公开过：走现有 staff 当前版逻辑。已公开：走 S2。

### S2 已公开卷：新版待转正（Owner 2026-12-07 07:47 PT 改定）

原方案（`is_staff_preview` 列 + 预览读者）不做。原因（读 `server/paper-import/publisher.mjs` 约 864 行）：题库表
`question_groups`、`questions`、`options`、`passages`、`sources` 每张卷只存一份，发布原地覆盖，公开旧版和 staff 新版
无法同时入库；能做到新旧并存的只有读版本文件的部分（整卷页、PDF、听力、讲评），而现有审卷预览已用同一个整卷页组件
（`PaperBrowsePage` + `reviewRevision`）做到。Owner 选「改用现有预览，不动数据库」。

- 已公开卷：Agent 送审新 Candidate 即可，不再软发布（软发布接口对已公开卷仍返回 409，且在记批准前就拒）。
- 新接口 `GET /api/import-reviews/papers/:p/pending-publication`（仅 Owner 人类会话，只读一张卷、不读投影）：
  返回当前发布、`pending`（当前是 public 且最新 Candidate 不是当前发布的 revision）、`publishable`
  （无未解决问题且兼容性 equal）、未解决问题数、待转正 Candidate 的 revision 和绑定摘要。
- 预览：现有 `?view=paper-browse&paper=<p>&reviewRevision=<r>`。
- 转正：现有 Owner 公开发布（`POST /api/import-reviews/papers/:p/revisions/:r/publish`，`intent: 'publish'`），
  写题库表、换 latest，旧版留档，可用现有单卷回滚退回。
- 从没公开过的卷：照 S1 软发布成 staff；转公开用现有同版晋级 `promote_public`。
- 搜索、找题、题组详情、草稿卷在转正前都是公开旧版（两种方案都一样）。
- 发布记录读不到时接口回 503，不当作「没有待转正」。没有发布回执的老公开卷读不出当前版本，不出提示条；
  这类卷的新版仍可在审核列表里发布（第二轮审查 Nit 4）。
- 软发布记下的批准只对 staff 有效：发布令牌不能拿它发公开；Owner 用它发公开失败后，从 Owner 自己的入口重试，
  不走令牌的 retry_ship（第二轮审查 Nit 3）。

### S3 Owner 转正提示条

- 卷详情页（整卷页，非预览模式）顶部，只有 Owner 人类会话可见，`pending` 为真时出现。用共享组件
  `app/src/shared-ui/Notice.tsx`，不另写一套。
- 内容：「有新版待转正：第 N 次送审」、送审时间（太平洋时间）、「看新版」（进预览）、「转正」两个操作；
  `publishable` 为假时说明原因（未解决问题或需重新核验），不给转正。
- 预览模式顶部同样一条：「你在看待转正的新版」、「转正」（点一下变「确认转正」，再点才发）；转正后出「已转正」和「回到公开版」。
  共用 Notice 一次只放一个键，所以公开页只放「看新版」、预览只放「转正」，预览里回公开版用左上角返回（Owner 2026-12-08 认可截图）。
- 实现：`app/src/features/paper-browse/PaperPendingPublication.tsx`，挂在 `PaperReviewControls` 顶部；接口 403 或读不到就不出。
- 「撤回」不做：不转正就是不动，有问题在聊天里告诉 Agent 返修，送新 Candidate 后自动替换待转正版本。
- 先录屏给 Owner 看样式，Owner 点头后再跑全量验证和提交（Owner 2026-12-06 偏好）。

### S4 软发布区走查 Agent

- 账号：`agent-cloud`（线上号，owner 角色）。只读；写入只限 Linear 报告和标签。
- 范围：一次一张卷；卷间留间隔（初定 ≥ 2 分钟，按服务器负载调）；只请求这张卷自己的页面和资产。
  要拿软发布区的卷名列表，只读一次列表，不逐卷调用详情接口统计。
- 机械检查用 Playwright 脚本，不用模型：页面能打开、无 404、无「试卷字体加载失败」、听力每段能播、
  三款题目 PDF 不含答案、PDF 能下载。
- 需要判断的用 Opus：看截图判断排版、逐题读讲评（按[讲评审阅标准](../../agents/lecture-review-standard.md)）、核对答案和题号对应、
  有公开旧版时只有预期的地方变了。
- 走查清单（来自第一批上线暴露过的问题）：

| 位置 | 查什么 | 来源 |
| --- | --- | --- |
| 整卷页（桌面） | 能打开，无字体加载失败；下标、音标等特殊字符正常 | BUB-372 |
| 整卷页（手机 390 宽） | 导航面板不盖正文 | BUB-373 |
| 整卷页 | 不外露英文内部代号；没有 404 资源 | BUB-331 |
| 题面 | 跨页无误分段；篇章标题在且居中 | BUB-239、BUB-227 |
| 题面 | 图片选项 A/B/C/D 没印两遍 | BUB-349 |
| 题面 | 表格是原生表格，不是整图 | BUB-190 |
| 七选五 | 「全部隐藏」后没有残留色块 | BUB-239 |
| 听力 | 每段能播，首尾不截字；选项排版正常；原文稿与录音一致 | BUB-221、BUB-212、BUB-237 |
| 答案 | 每题有答案，题号对得上；有勘误的显示勘误 | BUB-236、BUB-308 |
| 讲评 | 逐题读；不空、不串题 | 讲评审阅标准 |
| 解析 PDF | 页眉题型正确；段落标签、项目符号、日期行没认错；引文引号完整 | BUB-291、BUB-297、BUB-288、BUB-299 |
| 其他 PDF | 三款题目 PDF 不含答案；能下载，页数合理 | PDF 产品规范 |
| 新旧对照 | 有公开旧版时，只有预期的地方变了 | 新增 |

- 2026-12-23 起（BUB-627，Owner「三样都加」）走查另查三样，并取代 12-08「走查不查讲评」：
  - 解析栏：电脑和手机逐题点开，只查显示和高亮（没出来、串题、依据没标在原文上），讲得对不对不判。
  - 新三款 PDF（`scripts/paper-walk/check-pack.mjs`）。还没出包的写「还没有」，不算查过，也不算没跑成。
  - Agent 看截图：题图、图形块、写作框、解析栏和 PDF 总览。走查先出 `look-request.json`，看完写 `look-result.json`，
    `walk-report.mjs` 合进报告；没看之前走查不算通过。
  - 和原卷对内容放在送审前：`finish` 出「原卷页 | 我们的页」并排图给 Agent 看，线上走查不对原卷。
- 全站问题另列：`paper-qa-code-issues.json` 登记的版面规则记在 `siteLayoutFailures`，报告放「全站的问题」表，不算这张卷不合格
  （`clean` 只看这张卷自己）；`layoutFailures` 的意思不变，仍挡转正（S8）。
- 报告：每张卷一条 Linear 评论，写卷名、位置、截图、类别、严重程度（挡发布 / 可先发）；全卷无问题写「本卷无问题」。

### S5 问题分类与修复

| 类别 | 例子 | 怎么修 | 谁拍板 |
| --- | --- | --- | --- |
| A 卷内容 | 错字、分段、讲评讲错、听力切段 | 云端返修：hydrate 取回 → 改 → 送新 Candidate → 软发布 → 走查 Agent 只复查该项 | Agent；**改有效答案先问 Owner**（AGENTS.md，BUB-343） |
| B 渲染代码 | 字体、手机布局、PDF 页眉逻辑 | 同一问题一张工单，改代码上线；需要时统一重出受影响卷的冻结 PDF | 按 AGENTS.md 推 main 流程 |
| C 拿不准 | 原卷看不清、可能是原卷就这样 | 不改，配截图汇总给 Owner，一次看完 | Owner |

当前云端返修能力（[远端返修评估](https://claude.ai/artifact/UXNVmC5GSWaVKAJP2AkvHV)，2026-12-07 实测一张卷）：
讲评重写、听力重切、追补、重出 PDF 可做；文字、答案、表格类返修取回后缺起步状态种子，由另一线程补齐。

### S7 硬发布后发现问题

现状（读代码推断）：单卷回滚已有，`POST /api/import-agent-reviews/papers/:p/rollbacks/:operationId`
（`server/import-review/paperRollback.mjs`）把一次发布退回上一个公开版，换回 `latest` 和当前指针，带日志和中断恢复。
但它只认发布令牌，Owner 网页上没有按钮。新卷首发没有上一版可退；表里有 `withdrawn` 可见性，但没有操作入口。

按严重程度处理：

| 严重程度 | 例子 | 处理 |
| --- | --- | --- |
| 轻 | 错字、讲评措辞、排版小毛病 | 不回滚。走 S5 返修：取回 → 改 → 软发布 → 走查 → 转正替换。老师期间看旧版 |
| 重 | 答案错、听力放错段、题目 PDF 漏出答案、整卷打不开 | 先止血再修：有上一公开版就一键回滚；首发卷转回仅 Owner 可见。然后走 S5 返修，修好再转正 |
| 代码 | 渲染、字体、布局 | 不动卷，修代码上线（S5 类别 B） |

要补的能力：

- S3 提示条旁加 Owner 的「回滚到上一版」，调用现有回滚服务（Owner 人类会话 + 同源），不分发发布令牌。
- 首发卷的「转回仅管理可见」（S7b，Owner 2026-12-10 实现）：题库库内一个事务把当前行 public 改 staff（连同归属索引），
  不写 `latest`、不占发布槽、不建发布操作，断电只有撤了或没撤两种结果；staff 行从不读 `latest`，旧 `latest` 等下次转正被换掉。
  Owner 路由 `POST /api/import-reviews/papers/:p/withdraw`（Owner 人类会话 + 同源），审计表 `import_review_paper_withdrawals`。
  入口收在卷页「⋯」菜单（只首次公开卷），撤回后常显「vN 已撤回，老师看不到」。老师侧 404、列表与相似题不出现；
  老师草稿卷里这张卷的题组标「原卷已下线」，其余照常，导出前需移除或替换（不出不完整的卷）。
  撤回的版本不能同版再转正（`IMPORT_REVIEW_PROMOTION_WITHDRAWN`）：返修后软发布新版，再转正。
- 回滚、转回都是 Owner 操作。Agent 只能在报告里建议，并写明理由和影响范围。
- 老师草稿卷和题本绑定的历史版本按现有规则保留（AGENTS.md「Preserve historical bindings」）；回滚后的具体表现需实测。

### S8 走查 Agent 分级硬发布（D8 细则，2026-12-09）

Owner 2026-12-09 定顺序 S6 → S7 → D8，并认可第一版收紧（经协调转达）。首发卷「转回仅 Owner 可见」后移，
D8 不依赖它：D8 只发已公开卷的返修，这类卷都有上一公开版，可用 S7 回滚。

第一版只放行同时满足下面四条的新版，其余一律留给 Owner 在 S3 提示条转正：

1. **已公开卷的返修**：当前公开版存在，新版是这张卷最新、渲染构建一致、没有未解决问题的 Candidate。新卷首发不走这里。
2. **类别由服务端判定**：服务端读当前公开版和新版的 `paper-asset.json` 逐项比较，不信请求方自报。
   - 锁定项（任何不同都转 Owner）：`answerKey`；题组的 id、类型、顺序；每组题号和小题 id；每题选项个数和标号；
     空格 id；写作任务；`sources` 里的音频和图片摘要。
   - 允许项：讲评 `analysis`；版面 `layoutTree` 和 PDF；题面文字（`text`/`stem`/`title`/`instruction`）的拼写修正——
     同一字符串词数不变，最多改 2 个词，每词编辑距离不超过 3，不碰数字；全卷不超过 20 处。
     增删词、改写整词、改范文都转 Owner。一字之差改了词义（如干扰项 book→look）答案键仍锁定，由走查和每日清单兜底。
3. **走查要干净**：请求必须带走查报告（卷号、新版 revision、0 条「挡发布」、0 条「排版失败」，全站已登记的排版问题也算在内）和它的 sha256；
   服务端存进收据。走查脚本跑在 Agent 侧，服务端只核对报告绑定的卷和版本，所以类别判定是硬门，走查是记录。
4. **身份**：只认导题账号（import_agent）会话；不收发布令牌，不收 Owner 会话（Owner 走 S3）。

入口 `POST /api/import-agent-reviews/papers/:p/revisions/:r/agent-hard-publish`，请求体
`{ bundleDigest, rendererBuildId, walkReport, walkReportSha256 }`（摘要用 `digestJson`）。
放行后复用现有 Owner 公开发布路径（同一发布位、幂等和中断恢复），收据记 `actor`、类别判定结果和走查报告摘要
（表 `import_review_agent_hard_publications`，每个版本一行，先记 requested 再记结果）。
比较对象是当前公开版对应的审核版本与新版的预览载荷（卷文件、讲评附件、consumption 含听力音频摘要和分段），
原始源文件摘要（`sourceDigest`）必须相同；听力讲评附件（带原文稿）和写作讲评附件（带范文 modelAnswer）整份锁定。已是当前公开版的修订再调用直接拒（ALREADY_PUBLIC），已发布的回执不再改写。发布前在发布准入锁内再核一次
当前公开版仍是判定时那一版，Owner 在这之间回滚则拒绝。发布会以导题账号名义记下公开批准；中断后令牌可用它重发，
发出的仍是判定过的同一版本。
Owner 有每日清单：`GET /api/import-reviews/agent-hard-publications?since=` 列出 Agent 硬发布的卷、版本、类别和报告摘要，
卷详情页照常给 S7「回滚」按钮。结果不明时不重发，报 operationId 给 Owner。

调研：Renovate 按更新类型自动合并（[automerge](https://docs.renovatebot.com/key-concepts/automerge)，
只放行 patch/minor 且检查通过）；MediaWiki FlaggedRevs 对可信编辑自动接受、其余进待审
（[FlaggedRevisions](https://www.mediawiki.org/wiki/Extension:FlaggedRevisions)）；Weblate 的已审/待审工作流
（[workflows](https://docs.weblate.org/en/latest/workflows.html)）。借鉴：按变更类别而不是按身份放权、
类别由系统判定、放行后可一键撤回。不选「信任 Agent 自报类别」和「按改动行数放行」：前者无法核实，
后者把一字之差的改答案当成小改。

### S6 规则

- AGENTS.md「Agents never publish」改为：Agent 可以软发布（只发 staff，经 S1 入口）；硬发布按待定问题 2 的结论；
  写明日期、起因（Owner 2026-12-07 要求只跟 Agent 聊、不维护审核页）。
- 云端导题和返修 skill 在送审后加一步软发布。与线程「从取回卷起步」的编排入口对齐后只加一个调用，不改其结构。

## Test seams

- S1：路由测试覆盖导题会话成功；令牌、普通账号、Owner 会话被拒；public 被拒；非最新 Candidate 409；重复请求幂等。
- S2：`pending-publication` 在公开后为假、新 Candidate 送审后为真、转正后为假；非 Owner 403；已公开卷软发布 409 且不留批准；Owner 转正后当前发布换成新 revision。
- S3：真实页面交互检查（Owner 可见、非 Owner 不可见、转正和撤回按钮状态），先录屏。
- S7：Owner 回滚按钮回到上一公开版、普通账号随之看到旧版；首发卷转回后老师侧 404、Owner 仍可见、可再次转正；非 Owner 调用被拒。
- S4：走查脚本在本地测试库跑通一张卷；对生产只在 Owner 同意节奏后跑。
- 所有验证在云端容器的本地测试库做，不请求生产。

## Out of scope

- 删除或改造审核页（保留，只是不再是必经之路）。
- 搜索索引包含预览版。
- 文字、答案、表格类云端返修的起步状态种子（另一线程）。
- 原材料云端存储方案变更（D4 已定不用 Drive）。
- 自动下架、自动回滚。

## QA

- 本地：S1–S3 测试通过；`git diff --check`；受影响检查按 testing-cadence 重跑。
- 高风险：S1、S2 各自推 main 前由新开的 eqb-reviewer 独立审查，审查范围先经 Owner 认可。
- 生产：不改表结构；`importReviewStore.mjs` 是受保护路径，部署分类以计划为准；第一次 Agent 软发布、第一次走查各需 Owner 单独授权，都只做一张卷。

## Open questions

无。原四项已由 D7–D10 定下。分级硬发布（D8）需要一个走查 Agent 专用、带类别校验的硬发布入口，不借用 Owner 审核页按钮，排在 S1–S3 之后另写细则。
