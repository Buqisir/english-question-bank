# 进程内状态盘点（体检 B4，2026-12-09）

目的：公测先按单进程跑（2 核 4 GB 够 500 人），但以后要能平滑加进程、再加机器。
这里列出 API 进程里所有跨请求的状态，按「多开一个进程会不会出错」分三类，
写明各自现在怎么处理、以后怎么升级。改动或新增这类状态时同步更新本表。

## 一、协调状态：多进程下必须共享（已迁到 `server/runtimeState.mjs`）

| 状态 | 位置 | 多进程下的问题 | 现在 |
| --- | --- | --- | --- |
| 生词打印任务 `jobs` | `server/vocabulary/vocabularyPrintJobs.mjs` | 生成 PDF 的请求写入，Chromium 页面自己的请求读取；读请求被分到另一个进程就 404 | 存 runtime state，2 分钟过期，按用户隔离 |
| 查词限流窗口 `rateWindows` | `server/paper-dictionary/runtime.mjs` | 每个进程各数各的，N 个进程额度变 N 倍 | API 传入 runtime state，所有进程共用一个窗口 |

`runtimeState` 生产（`NODE_ENV=production`）默认用用户数据库旁边的
`runtime-state.sqlite`（WAL），也可用 `QUESTION_BANK_RUNTIME_STATE_DB` 指定；
开发和检查脚本默认每进程一份内存库，行为和以前一样。文件打不开时退回内存库并记
`runtime-state-fallback` 日志，单进程照常工作。文件里只有几分钟内过期的行，不用备份。
`server/runtimeState.mjs` 是生产 SQLite 的新写入方，但还不在部署控制器的
`PERSISTENCE_AUTHORITY_PATHS` 里；改它的表结构前先和部署负责人确认要不要加进去。
跨机器时把这个模块的后端换成 Redis 或 Postgres，调用方不用改。
检查：`scripts/verify-runtime-state.mjs`（4 个真实进程抢同一额度，恰好放行上限数）。

## 二、协调状态：暂不迁，靠「写入集中在一个进程」保证

| 状态 | 位置 | 为什么暂不迁 | 多进程时的做法 |
| --- | --- | --- | --- |
| 审卷上传/定稿锁 `revisions` | `server/import-review/reviewUploadLocks.mjs` | 先进先出排队 + 同文件互斥，大文件上传可持续数分钟，跨进程要租约 + 心跳，出错代价是导题数据 | 导题、审卷、发布等写路由固定交给一个「管理进程」（反向代理按路径分流）；学生端只读路由随意扩 |
| 草稿渲染合并 `inFlightDraftProductRenders` | `server/draft-paper/draftPaperStore.mjs` | 只是把同一份渲染合并成一次，分到两个进程最多各渲染一次，结果相同 | 不迁 |
| Agent 令牌限流 `windows` | `server/agent-api/agentTokens.mjs` | 安全线程正在改鉴权相关代码，避免冲突；Agent 调用量小 | 安全改动上 main 后，换成 `runtimeState().admit('agent-token', …)` |
| AI 每日计数 `aiDailyLimitCounter` | `server/api.mjs` | 安全线程负责（句子分析仍在用），本线程不动 | 由安全线程决定 |
| 句子分析限流 `windows` | `server/paper-sentence-analysis/runtime.mjs` | 属 AI 功能，去留由安全线程定 | 同上 |
| 升级包单飞 `upgradePackBusy`（BUB-524） | `server/import-review/importReviewRoutes.mjs` | 一次只做一份卷的三款新 PDF（约 40 秒 Chromium），量小、由 Agent 单卷调用 | 写路由交给管理进程即可；要多进程时改成 `runtimeState()` 租约 |
| 发布队列的执行者（BUB-755）：一次一份、两份的间隔、网站卡过和判义写过的时刻 | `server/import-review/publishQueue.mjs` | 任务和「正在发」那一行在 `publish-queue.sqlite`，库里只许一份在发，但判断能不能发的那几项是本进程看到的 | 队列只在管理进程里开（别的进程设 `EQB_PUBLISH_QUEUE=off`） |
| 发布后失效的索引缓存：`similarQuestionsStore`、`teachingFacetIndex`、`paperSurfaceAnalysisAvailability` | `server/api.mjs`（`afterPublish` 里 `invalidate()`） | 只有执行发布的进程会失效；单进程没问题 | 发布放在管理进程后，学生端进程要能收到失效通知（如 runtime state 里存一个发布代次，读时比较），否则重启前看不到新卷 |

## 三、每进程一份也正确的状态（缓存、资源池、观测）

多进程下各自一份只多占内存，不影响正确性：

- 缓存：开卷校验缓存（`publication.mjs` `createCanonicalValidationCache`）、审卷
  主题校验记忆 `trustedSubjectRows`、音频校验记忆 `verifiedIdentities`/`verifiedEtags`
  （`blobStore.mjs`）、查词 `lexicalCache`、翻译/句子分析缓存、`webFontHtmlByProduct`、
  `servedSubsets`（字体子集只给本进程的 Chromium 用，走假域名拦截，不经网络）、
  `pagedjsSource`、各类只读词表 Map。
- 资源池：Chromium 常驻浏览器与排队（`chromiumPool.mjs`，每进程上限 16 排队），审卷列表
  worker（`runReviewListWorker.mjs`）。多进程时总并发 = 进程数 × 每进程上限，按机器内存调。
- 观测：`observability.mjs` 的 `inflight`、请求计时。日志带进程号即可汇总。
- 单飞合并：`paper-translation/singleFlight.mjs`、生词本 `inflight`、听力分享
  `pending`：跨进程最多重复算一次。
- 后台建索引的排队（`server/search/backgroundTurns.mjs`，BUB-559）：重启或发布后要在主线程上
  分片建的东西（`BACKGROUND_TASKS`：獭獭词典、相似篇章、找题、题组列表等）一次只跑一个，每片
  （约 8 ms）让一次；有请求在等的那个下一片就插到最前。新加的后台构建走 `runSliced`，不自己写
  `setImmediate` 循环，`verify-library-scans.mjs` 会拦。排队只管主线程：下面这些在 worker 或子进程里跑，
  不进队列，但会占另一个核——渲染版本号（启动即跑，生产 14–24 秒）、开卷校验（一次一个）、审卷列表、
  审卷详情、收稿、送审版本身份、词典写入、词典第二档、找原卷索引（建库和查询），以及发布、旧卷兼容、升级包和每日清理的子进程。

## 升级路径

1. 单进程（现在）：什么都不用做。
2. 同机多进程：设好 `QUESTION_BANK_RUNTIME_STATE_DB`（或依赖生产默认），写路由分流到管理进程，
   学生端路由多开进程；Chromium 排队上限按进程数下调。
3. 多机器：`runtimeState` 换 Redis/Postgres 后端；SQLite 业务库迁到网络数据库或只留在
   管理机、学生端走只读副本；上传锁改租约。
