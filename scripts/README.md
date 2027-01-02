# Verify Script Index

以下 Review 检查独立分片，仅 security/Full 包包含：

| Verifier | Distinct failure caught |
| --- | --- |
| `verify-agent-api.mjs` | Agent Bearer 认证、Owner 令牌管理与已发布试卷只读边界失效 |
| `verify-import-review-upload-reuse.mjs` | 私有上传重复使用与重试丢失原字节 |
| `reviewFileParts.test.mjs` | 捕获服务端分片续传在请求超时或重启后丢失已确认偏移、错误分片污染暂存文件，以及整文件摘要不符仍被接纳 |
| `import-pipeline/lecture-short.test.mjs` | 讲评短稿补齐时猜错引文或编号、漏掉写错的字段，或没开开关就改了派工词 | yes |
| `import-pipeline/lecture-go.test.mjs` | DeepSeek 写讲评时把密钥或本机路径发出去、改动套错字段、坐标没重算、断线当成写坏，或没过检查的稿子也放进去 | yes |
| `import-pipeline/review-upload.test.mjs` | 捕获上传 CLI 在响应丢失后跳过状态核对、从错误偏移续传、重复上传已确认文件，或在文件未传完整时发起封存 |
| `import-pipeline/review-soft-publish.test.mjs` | 捕获导题账号软发布带错版本（非最新、OCR 版、渲染过期）或缺摘要仍发出请求，或请求体自带可见性字段 |
| `import-pipeline/repair.test.mjs` | 捕获返修命令未经 Owner 同意改答案、讲评答案位置对不上仍硬改、讲评说明仍写旧答案、非大小写或非语法填空的答案更正自动同步讲评、没装向量依赖仍软发布、补向量没做完却没写进回执 |
| `import-pipeline/lecture-render.test.mjs` | BUB-629：捕获合段跨过空格号的完形解析整组显示不出来、高亮落在别的词上，或「有解析但页面渲染不出来」没在送审前拦下（用太原 2025 二模完形的结构，字母已打码） |
| `import-pipeline/lib-clean-picture.test.mjs` | BUB-616：捕获题图重截或换重画图时丢掉画面、浅色底或原卷文字，没有 Owner 依据就盖标记或换图，或印出的宽度算错；截图换成表格时换绑了答案册或选项图那一页，或没声明就多印一页 |
| `import-pipeline/lib-figure-text-check.test.mjs` | BUB-616：捕获导题时表格、页脚或别人的公众号标记被截进题图却没有停下来问 |
| `import-pipeline/lib-grammar-label.test.mjs` | BUB-663：捕获改考点标签时只改了检索元数据或讲评一边、现有标签对不上还照改、没写 Owner 批准也放行 |
| `import-pipeline/lib-line-restore.test.mjs` | BUB-607：捕获校对时一行原文被上一行盖掉没有拦下，或返修补回了原卷没有的字 |
| `import-pipeline/lib-heading-role.test.mjs` | BUB-640：捕获返修把篇名、小标题标到了别的行、别的题型或一篇的最后一段，改角色时动了文字或丢了绑定，或没有 OCR 确认稿的卷让整次返修中断 |
| `import-pipeline/lib-figure-block.test.mjs` | BUB-619：捕获返修把题图换成图形块时没核过字、比例不对也放行，讲评指到图里没有的部分，或改动了讲评原话 |
| `import-pipeline/lib-stray-underline.test.mjs` | BUB-664：捕获把题目要考的画线、通知里的链接、续写给定词当成多余下划线，漏掉通知里只误画了一次的小标签，或去掉画线时动了字、丢了绑定 |
| `import-pipeline/lib-source-marks.test.mjs` | BUB-787：捕获题干说画线、文章没画线或只加粗的漏报或误报，或补线、补粗、去粗时标错字、盖掉已有标记，拿不准的行也照改 |
| `import-pipeline/lib-unmarked-headings.test.mjs` | BUB-640：捕获像篇名、小标题的行没人说明就放过去，写了 titles、subtitles 或 notHeadings 仍反复停，或停下时没写怎么重跑 |
| `import-pipeline/lib-stray-text.test.mjs` | BUB-612：捕获返修删题干、短文开头混进的中文提示时，删到了英文正文、已有更正的字，或删掉独占一段的提示后下面各段的位置没跟着挪 |
| `import-pipeline/lib-misplaced-essay.test.mjs` | BUB-612：捕获返修把放重的参考范文换回原卷那篇时，换掉了不重的范文，或换上了和登记范文不一致的几行 |
| `import-pipeline/lib-transcript-tail.test.mjs` | BUB-635：捕获返修截听力原文末尾错接的答案解析时，删掉了录音里真有的话，或删的字和原卷确认稿对不上 |
| `import-pipeline/lib-table-image.test.mjs` | BUB-616：捕获截成图片的表格改回原生表格后，格子和原卷 OCR 对不上，或误改了不该改的图 |
| `import-pipeline/lib-text-table.test.mjs` | BUB-616：被存成几段正文的表格改回原生表格时，多字、少字、重复、切断单词、次序颠倒、只用半行或引文跨两格却没有拒收，或动了封存的确认稿 |
| `import-pipeline/repair-from-walk.test.mjs` | 捕获走查返修改动了字母或数字、覆盖已封存更正、讲评引文或偏移没跟着原文移动、选项句号按少数改，或换绑改到了不相关的摘要 |
| `import-pipeline/repair-from-walk-whole.test.mjs` | BUB-743：拿自造的封存卷把走查返修从头跑到尾（只假装出 PDF，不上传），捕获改字、改答案、合段、换标签后有文件没跟着改，返修过的卷再返修时更正和合段记录没跟着改绑，改到了不该改的文件或 PDF 页数变了却不停，或新加的返修规则没有整套跑过 |
| `import-pipeline/repair-from-walk-whole-source.test.mjs` | BUB-743：拿自造的封存卷把走查返修从头跑到尾（只假装出 PDF，不上传），捕获删误收的字、挪错行、还原表格、换回范文后卷面不对，没有范文的卷丢了独立复核，或早年的参考资料没写明制作程序 |
| `import-pipeline/repair-from-walk-whole-pictures.test.mjs` | BUB-743：拿自造的封存卷把走查返修从头跑到尾（只假装出 PDF，不上传），捕获表格图、重截的图、图形块没换上或旧图没拿掉，或应用文给定行没挪对、再返修时记录没跟着改绑 |
| `import-pipeline/repair-from-walk-whole-listening.test.mjs` | BUB-743：拿自造的封存卷把走查返修从头跑到尾（只假装出 PDF，不上传），捕获改听力原文、重切、补一遍、补切点后讲解和译文没跟着改，和录音对不上、逐句译文丢了却不停，或没提示重标连读 |
| `import-pipeline/lib-repair-finish.test.mjs` | BUB-743：返修命令共用的收尾（`lib-repair-finish.mjs`），每条兜底核对喂一份只坏一处的自造封存卷，捕获该停不停：PDF 款式、页数、题目结构、源稿、动了没申报的文件、答案没换上、校对回执、文件清单、内容封存 |
| `import-pipeline/repair-commands-whole.test.mjs` | BUB-743：拿自造的封存卷把 `repair`、`mark-redo`、`lecture-redo`、`search-metadata-redo` 照命令行从取卷跑到待上传（审卷站是本机假的，只假装出 PDF，不上传），捕获改答案后讲评和搜索资料没跟着改、补画线后哪份记录没改绑、改了讲评解析 PDF 没重出，或动了不该动的文件 |
| `import-pipeline/repair-commands-whole-listening.test.mjs` | BUB-743：同一套跑法用在有录音的卷上，捕获 `repair-listening-transcript` 改听力原文后讲评、逐句时间、各份记录没跟着改，或改成录音没说的话却不停，补画线后听力复核没改绑，改听力译文或听力答案时动了别处 |
| `import-pipeline/fast-import-whole.test.mjs` | BUB-745：拿自造的卷把导题主程序从校对之后跑到完工单（审卷站和线上站都是本机假的，浏览器、识别引擎和向量模型换成替身，连外网就红），捕获哪一步没去叫该叫的检查：听力讲解没复核、没独立做题、排版自检有问题就预览，不能按题组拆开存的卷照样上传（BUB-759），讲评草稿不合格或引了卷面没有的话没当场交回写稿的人，讲评没装就送审，送审和软发布后该传的向量、搜法、连读、标签、音轨、小卡漏传，没写报告就软发布，完工单缺东西却说齐或该补不补 |
| `import-pipeline/fast-import-whole-faults.test.mjs` | BUB-745：同一份卷埋进漏标的小标题、当成篇名的图片说明、听力错字、写作框缺字、断开的句子、抄错的答案，捕获校对之后有哪一样没停下，或重做、合段后旧的摘要、讲评、写作框补字没有移开 |
| `import-pipeline/lib-lecture-quotes.test.mjs` | 逐词试改每一类正文和续写材料：捕获讲评里抄的原文既没跟着改也没报出来，或跟改后被送审检查拦下 |
| `import-pipeline/lib-structure-repair.test.mjs` | 捕获返修把原卷真分段的两段合并（下段首行缩进、上段句号结束且下段大写、不在相邻两页），或把只有首行缩进的长段判成漏分段 |
| `import-pipeline/lib-reviewed-note.test.mjs` | BUB-597：卷面改了事实、中文跟着改时，捕获讲评里还留着旧说法、引文位置没跟着移，或不相干的说明也被改动 |
| `import-pipeline/lib-line-order.test.mjs` | BUB-693：捕获返修把存错位置的一行放到了原页以外的地方、没有原页依据也照挪，或把原卷另起的一行和上一行合成一段 |
| `import-pipeline/lib-recapture-essays.test.mjs` | BUB-693：捕获返修补回参考范文时，封存的范文重放不出来也照补、丢了已有的更正，或还有写作内容没收进来却算补完 |
| `import-pipeline/lib-spliced-text.test.mjs` | BUB-635：捕获截掉误接在听力原文、参考范文首尾的文字时多删了一行录音或范文、没截干净，或讲评的原文、分句、听力更正没跟着移动；BUB-675 服务器重放原文的卷改动了源稿 |
| `import-pipeline/lib-listening-repair.test.mjs` | 捕获返修重切听力时改了中间遍的边界、首末词对不上 ASR 证据仍装进去，或原审查被就地改动 |
| `import-pipeline/lib-listening-text-edits.test.mjs` | 捕获改听力讲解中文时改到原文、引文或别的字段，或在句子对不上时仍写入 |
| `import-pipeline/lib-listening-lost-reading.test.mjs` | 捕获补回听力漏切的一遍时起点切进说话声或停在题号前仍放行、没漏的段也改、逐句时间不足两遍，或识别稿改名让听力更正失去依据 |
| `import-pipeline/lib-listening-owner-heard.test.mjs` | 捕获重切时盖掉 Owner 听着定的切点、动了没点名的段或旧证据，新起点落在说话声里、题号前或离开正文仍放行，或机器重切的段被当成 Owner 听过 |
| `import-pipeline/lib-listening-new-clip.test.mjs` | 捕获给放不出的听力段补播放范围时动了别的段或旧证据、切进说话声或题号、少一遍仍放行、盖掉 Owner 听过的段，或新卷有一段放不出又没写理由仍能送审 |
| `import-pipeline/lib-listening-sentence-times.test.mjs` | 捕获识别没对上的句子又被平分时间、两遍不是同一段录音却互相推时间、录音没念的句子没标出来，或旧卷存着的时间重放时被拒 |
| `import-pipeline/lib-listening-words-under-speakers.test.mjs` | 捕获改过说话人的听力段再改单词时位置错开、标签丢失或挪动，或插在换人处的词归错了人 |
| `import-pipeline/backfill-listening-speakers.test.mjs` | 捕获老卷补说话人时，两人音高分不开或句子落在对方一侧仍硬标男女，或改动了说话人标签以外的文字 |
| `import-pipeline/repair-listening-transcript.test.mjs` | 捕获改一句听力原文就静默丢掉整段独白的译文、没列出要补译的句子，或加了说话人后误沿用旧译文 |
| `agentHardPublish.test.mjs` | 捕获走查 Agent 硬发布把改答案、增删题或选项、改数字、增删词或改范文误判成讲评/排版/拼写修改，或接受未绑定本卷本版、有挡发布或排版失败、摘要不符的走查报告 |
| `verify-import-review-finalize-worker.mjs` | 收尾进程阻塞主线程或错误接纳，把整卷字节带回主进程（BUB-662），超时、超内存后有残留进程，文件清单算不出来却没把原因带回来（BUB-767），或收尾后第一次看卷又在主线程重建 |
| `verify-import-review-finalize-write.mjs` | BUB-712（约 2 分钟）：收尾子进程自己写审卷库后，写出的行和接口进程写的逐表不同，写到一半被杀留下半套，提交后被杀却报失败，接口进程自己的写不排队（报忙或卡住全站），写的时候卡死不放，或新加的写库调用没走 `whenReviewWritable` |
| `verify-import-review-detail-memory.mjs` | 卷详情及审核预览接口（教学页、分页、打印、源参考、源图）在主线程同步重建整份投影（卡事件循环）、投影缓存无上限常驻（2026-12-07 OOM 事故），或响应与旧路径不一致 |
| `verify-import-review-list-worker.mjs` | The owner Review list is built in a worker (B8): equal to the in-process list with/without metadata and with a pending target identity, the main event loop stays responsive, identical lists share a run, excess ones get a retryable 503, an overrun worker is replaced, and one damaged stored review subject does not take the list down, while whoever acts on that paper still refuses it | yes |
| `verify-review-evidence.mjs` | BUB-681（约 50 秒）：审卷基线、产品预览（各可到 5 MB）和修订文件的校验又回到接口主线程；挪到线程后的批准、发货锁、授权、重传、看审卷版、重复定稿，结论或错误码和原地校验不一致（好的、改坏一个字节、改摘要列、缺行、文件被改各比一次）；校验期间别的连接提交、文件被换成同大小同修改时间、线程被杀时放行了不该放行的；审卷校验、词典写入、贴文找卷这三个随用随起的线程又带上整套卷面投影，第一次请求多等半秒（BUB-758）。`--measure` 报最大一份卷各操作的卡顿和占写锁毫秒数 |
| `verify-preview-cells.mjs` | BUB-692（约 15 秒）：审卷状态、审卷列表、发布闸门又去读排在 5 MB 预览内容后面的列（按生产的列序建库，数主线程读了多少字节；新建的库列序不同，别的检查看不出来）；补基线进度的全库统计回到接口主线程，或每次读状态都重算；没有小字段索引、或索引刚被删掉时接口报错；索引在服务启动时建。建索引用 `build-preview-cells-index.mjs`（默认只看，`--apply` 建，占写锁满 4.5 秒就中断、什么都不留，`--drop` 撤） |
| `verify-import-review-bundle-reuse.mjs` | 重复 bundle 创建错误 revision |
| `verify-import-review-file-hash.mjs` | 上传文件哈希验证漂移 |
| `verify-import-ops-prune.mjs` | 清理（BUB-378）误删最新/进行中/发布在用的修订或 blob、硬链接共享文件，长查询占库锁挡住服务写入或整表进内存，已清理修订返回 500 而非 410 |
| `sourceCaptureAtRest.test.mjs` (`server/paper-canonical/`) | 存储规则 ADR-0028：捕获 Source Capture 拆开存（at-rest）后读时拼回不逐字节一致、证据缺失或被改仍放行、整份文件不优先、非 source-capture 路径被误改 |
| `playbackBinding.test.mjs` (`server/paper-canonical/`) | BUB-481：捕获音频请求又去全量校验整份 publication（读 Source Capture）、播放描述被替换或与数据库所选版本的摘要不符仍放行 |
| `verifiedReviewFile.test.mjs` (`server/import-review/`) | BUB-584：捕获审卷取文件又在主线程一口气读完或算完哈希、没核完就发响应头、文件被改过仍发出正文或换了错误、核完到发出之间被换文件、Range 行为改变、对方断开后漏关句柄，或请求处理函数又调用同步整版核对 |
| `promotionMemoryGate.test.mjs` (`server/import-review/`) | BUB-532：捕获发布在 cgroup 匿名内存没留出一个发布进程的余量时照样起进程、把页缓存算进占用、等不到余量时不报可重试的 503，或开关关着仍去读 cgroup |
| `slowSegments.test.mjs` (`server/`) | BUB-712：主线程上满 100 ms 的一段没记 `slow-segment`、短的也记、没写清哪个库和哪一步，事务的等锁、提交、checkpoint 混在一起，或计时改了连接原来的行为 |
| `deployYield.test.mjs` (`server/`) | BUB-677：捕获部署让路时长任务照样开始、过期或重启前留下的让路记录还在挡人、读不到记录时误挡、长任务清单被站外请求读到 |
| `startupLocks.test.mjs` (`server/`) | BUB-764：服务器启动要改题库、导题库或用户库的表结构时，别的程序正在写同一份库，不等锁就报 database is locked 退出 |
| `reviewProcessTree.test.mjs` (`server/import-review/`) | BUB-651：捕获按命令行找残留发布进程时漏认活着的进程，或进程列表不完整、有读不懂的行时当成「没有残留」（会误放发布位） |
| `canonicalValidationWorker.test.mjs` (`server/paper-canonical/`) | BUB-503：冷卷 canonical 校验又回到主线程同步做、worker 结果与同步校验不一致（consumption、来源记录）、校验期间版本文件被改仍写进缓存、worker 失败后不退回同步校验、看不到卷的人也触发校验 |
| `answerSourceWorker.test.mjs` (`server/paper-import/`) | BUB-554：草稿卷答案版的册子和同步核对出来的不一样、改过的答案没被拒绝、没核过的答案源跳过核对，或后台线程排满、超时、崩溃后不可重试 |
| `validatedConsumptionCache.test.mjs` (`server/paper-canonical/`) | BUB-504：开卷校验落盘缓存在版本文件字节/增删/inode/ctime 变了、缓存被改坏、换了校验器身份时仍被命中；2 秒内刚改过或校验期间被改的目录照样写缓存；值经 JSON 往返有变仍写；需要原卷字节的调用拿到没核过哈希的字节；删缓存后行为不同；每日清理不删过期/超预算/旧身份/临时文件、抽检不出不一致的条目 |
| `validatedCacheWarm.test.mjs` (`server/paper-canonical/`) | BUB-577：换了校验代码后，后台先校验常用卷时不按最近打开的先后、把预先校验算成一次打开、同时起两个进程、主线程有活或发布/词典重建/负载高/内存紧时照样起、已撤下的卷反复试、一份坏卷挡住后面的卷、数据库锁住时让服务退出、关掉开关仍运行 |
| `draftCanonicalPrepare.test.mjs` (`server/draft-paper/`) | BUB-495：草稿卷详情和当前草稿卷打开前没有先把来源卷放进 worker 预校验（print_pdf）、摘要读取也去预校验、列来源卷失败时打不开草稿卷 |
| `routeCanonicalTargets.test.mjs` (`server/paper-canonical/`) | BUB-554：捕获服务端 beforeHandle 在门禁之前就列出或预热路由声明的卷（被拒的人也触发校验）、canonicalTargets 或预热出错时改变了接口行为、没声明的路由也去预热 |
| `verify-route-canonical-targets.mjs` | BUB-554（静态）：捕获有路由同步开卷（withReadablePaperGroupWorkset / loadCanonicalConsumption / resolveCanonicalConsumption，含跨文件调用）却既没在 defineRoute 声明 canonicalTargets、也不在写了理由的「handler 首行自己预热」白名单里；或某文件的同步开卷处数目变了没重新归类（新开卷点要先归类再改 OPENER_SITES）；多层路由工厂（route → notebookRoute → defineRoute）注册的路由、把开卷函数当参数传下去的开卷也要认出；白名单条目对不上现有路由也报 |
| `verify-heavy-routes-main-thread.mjs` | BUB-554（运行时）：真起接口、冷进程、空校验缓存，先用一份单独的卷出一次答题卡付掉进程首次加载 Playwright 和启动 Chromium 的一次性开销（B 上线后去掉），再确认「先备好」接口（BUB-326）正忙就不排队，并依次打答题卡、consumption、草稿卷分页、草稿卷学生卷 PDF、整卷打开、语法单空质检清单、看审卷版的整卷内容和分页（BUB-681，各带 7 MB 审卷证据，卡顿 >100 ms 且 cpu ≥60 ms 就算失败）；捕获任一请求期间主线程卡顿 >200 ms 且该次主线程 cpu ≥150 ms（只超 200 ms 的打警告）、出现 `canonical-sync-cold`（冷卷在主线程同步校验），请求里一口气扫全库（`library-scan-sync`），或接口没返回 2xx |
| `verify-library-scans.mjs` | BUB-559（静态）：捕获 `server/` 里新增的「列出整个卷库目录」的循环没有归类、标成分片的循环里没有 yield、标成有日志的一口气重建没走 `syncLibraryScan`、后台建索引绕开排队自己让路、启动时新加的预热没排队，请求里一口气重建的后备路径没写明请求在哪等、读整库快照的接口不在 `LIBRARY_STORE_ROUTES` 里（12-23 质检清单、题组列表两处，BUB-554），或归类清单已经过时 |
| `verify-review-revision-list.mjs` | BUB-554：一份卷的送审状态又把每一版 OCR 确认的全文（确认过的每一行、整份更正报告，一份卷可到 3.5 MB）读进主线程，或少了别的字段；查询和索引写法对不上、SQLite 又去读全文；索引在服务启动或请求里建（要占写锁）。建索引用 `build-review-list-index.mjs`（默认只看，`--apply` 建，`--drop` 撤） |
| `verify-startup-turns.mjs` | BUB-559（约 12 秒）：真的启动一次服务，捕获启动时绕开后台排队、自己在主线程上分片干活的文件（不靠人工归类；线上词典加载从 6 秒变 25 秒就是归类写错漏掉的） |
| `paperFacetIndexes.test.mjs` (`server/search/`) | BUB-559：捕获相似检索索引和一口气重建的结果不一致、发布后重读了没变的卷、几个请求各建一份、建索引途中发布却留下旧索引、撤下或仅员工可见的卷从旧索引里搜出来、建失败后不能重试、一次读盘失败让这卷一直搜不到、向量建不出来时不退回规则结果、向量重建沿用旧版本的卷、等索引没有上限或超时没回「稍后再试」、草稿卷打印不先看题组来源那份卷就翻全库 |
| `backgroundTurns.test.mjs` (`server/search/`) | BUB-559：捕获两个后台建索引同时占主线程、有请求在等的索引没有在下一片插队、被打断的任务丢步骤或重做、一个任务失败或卡住让后面的都不跑、任务等文件时不让路 |
| `blockStudentPdf.test.mjs` (`server/draft-paper/`) | BUB-524：捕获新三款 PDF 分块规划让写作排法压过行距档、续写不单独起块、分页计划格式或行距档位越界、有听力小字在最小框排坏时不试大框就降行距、17pt 以上仍拿框换行距仍被接纳；应用文框减去已印的称呼、首句、落款后不足 9 mm 却没让行距、让过头或没记 `applicationGivenTight`；写作页页底有空白却没还给答题框、加高后题组换了页仍被接纳、框比加高前矮，或换行距时没按加高后的框比；一次溢出记下的高度直接判死一个没在本档最小行距排过的块，或溢出过的块没有升回排得下的行距；BUB-734 有听力大字重排正文时又算进卷头高度，多出一页 |
| `pdfUpgradePack.test.mjs` (`server/paper-import/`) | BUB-524：捕获升级包开关关着或 disabled 时仍对外提供、旧发布的包被登记、字节被改的 PDF 仍放出、页数表坏了让开卷失败、建包/回退接口放过非 Agent 或跨站 Owner、核查下载不校验字节；BUB-553 子进程出包丢了错误字段或临时目录、子进程做出的学生打印 HTML 和投影线程版不一致、堆超限时卡住不报 500；主进程启动时没有先把内存记到 main 子组、memory.low 没配也写了或配得放不下仍写、没有委派的环境启动报错；BUB-734 小标题后面的表格被分页库当成不显示、整篇被推到下一页，或制作失败后子进程不退出、占锁到总时限 |
| `paperPdfProducts.test.mjs` (`shared/`) | BUB-524：捕获有升级包时旧三款没被替换、超 8 页的有听力小字没排到有听力大字后面或没写「用纸同上」 |
| `rendererBuildIdProvider.test.mjs` (`server/import-review/`) | BUB-476：捕获生产进程渲染版本号又在请求里同步哈希、后台哈希算出两个不同值、后台失败后不能重试或同步兜底失效 |
| `reviewUploadMetrics.test.mjs` (`server/import-review/`) | BUB-492：捕获导题上传、定稿分段日志丢了每段自己的主线程 CPU 和读盘，以及卡顿日志认不出正在跑哪一段 |
| `questionGroupListCache.test.mjs` (`server/question-bank/`) | BUB-477：捕获题库写入后整份题组列表仍用旧缓存（WAL 和普通日志两种模式、同一时刻连续写、WAL 检查点后重用）、题库没变时不重建、缓存条目数、BUB-487 同一份同一时间只建一次（建的时候来的请求等它）和建的时候发布不进缓存、草稿卷按钮状态和按草稿重建的结果不一致；员工和普通读者分开缓存的 HTTP 检查在 `verify-user-scope.mjs` |
| `questionGroupOrder.test.mjs` (`server/question-bank/`) | BUB-488：捕获题组列表排序（按卷、按卷内位置）又去读篇章正文、试卷和题组的整行（冷启动时一片就要把这几张表读一遍）：查询计划必须走 `idx_passages_id_source`、`idx_question_groups_list_order`、`idx_sources_list_order` 三个覆盖索引，有没有这些索引排出来都和原来的连表排序同一个顺序（含按年份/地区筛选），`schema.sql` 里有这三个索引 |
| `topicLabels.test.mjs` (`server/question-bank/`) | BUB-711：捕获保存题组话题标签时报错（曾用了没定义的 `clampConfidence`），以及置信度没压到 0 到 1 之间 |
| `reviewFileRegistry.test.mjs` (`shared/import-storage/`) | 存储规则 ADR-0028：捕获送审文件未登记仍收、超预算或内嵌长 base64（≥64 KiB）不拦、旧格式 rule.json 被新预算误拦 |
| `sharedVersionFiles.test.mjs` (`server/paper-import/`) | BUB-527：同一份卷发新版时，相同的大文件没和旧版共用一份（存储盘涨得快），内容、大小或权限不对的却共用了，以及维护脚本改一个版本时连带改了别的版本 |
| `share-version-files.test.mjs` (`scripts/maintenance/`) | BUB-527：旧版本之间共用文件的维护工具动了线上版本、改了内容、在备份或发布期间动手，中途停下留了残余，或退不回去 |
| `backup-r2-content.test.mjs` | BUB-752：每日异地备份把同一份内容重复上传、旧文件在备份途中多了硬链接就被放过、R2 没给校验值或内容不对仍算备份完整、本地坏文件盖掉 R2 上好的那份，或一键退回后不是原来的做法 |
| `lib-review-file-cache.test.mjs` (`scripts/import-pipeline/`) | BUB-752：取审卷原件时没变的文件又重下一遍（占满服务器出口）、缓存坏了或内容不对仍拿来用、线路慢时下到一半被掐断重来 |
| `sourceReferenceFigureFiles.test.mjs` (`server/paper-import/`) | BUB-493 存储规则 S1/S2：写作配图分离存（`source-references/figures/<sha>.png`）后读回不逐字节一致、文件缺失/被改/改名仍放行、答案页 dataUrl 变化、登记表不收配图或仍收内嵌 base64、送审前没分离或误改已封存原样的 sidecar、发布目录多写/少写配图 |
| `verify-figure-block.mjs` | BUB-619 图形块：坏数据或对不上的构件引用没被拒收、编译时丢了构件、卷面或手机上字出框、打印占的地方和原图不一样、打印带出高亮层，以及没有图形块的卷打印被改动 |
| `verify-review-compatibility.mjs` | Review 兼容性判定错误 |
| `verify-review-build-identity.mjs` | 构建身份失配仍可复用 |
| `verify-review-compatibility-store.mjs` | 兼容性状态与持久化不一致 |
| `verify-review-subject-backfill.mjs` | 历史 Review 归属回填错误 |
| `verify-review-subject-backfill-automatic.mjs` | 自动回填越界或并发失效 |
| `verify-review-eligibility.mjs` | 不合格 revision 进入发布 |
| `verify-review-recovery.mjs` | 中断恢复重复写入或丢状态 |
| `verify-review-process-isolation.mjs` | Review 子进程失去隔离 |
| `verify-review-memory.mjs` | Review 内存回归 |
| `verify-review-publication-content.mjs` | 封存内容与发布内容不一致，或 PDF 产品混入不属于该款的内容 |
| `verify-review-publication-content-main.mjs` | CI part of `verify-review-publication-content.mjs`: native NCK1 publication content checks and source-reference figures, without the per-version re-runs |
| `verify-review-publication-content-v2.mjs` | CI part of `verify-review-publication-content.mjs`: `--v2-references --references-only` run |
| `verify-review-publication-content-v3.mjs` | CI part of `verify-review-publication-content.mjs`: `--v3-figures --references-only` run |
| `verify-review-publication-content-v4.mjs` | CI part of `verify-review-publication-content.mjs`: `--v4-scoring-figures --references-only` run |


听核包只读命令：`node scripts/import-pipeline/listening-owner-review-pack.mjs --help`。
标准操作见 `docs/import/listening-review.md`「出听核包」。

| Focused check | Distinct failure caught | CI |
| --- | --- | --- |
| `node --test scripts/import-pipeline/ocr-option-emphasis.test.mjs` (`import-pipeline/ocr-option-emphasis.test.mjs`) | 捕获源强调越界、选项不存在、伪造文字/marks、跨选项或标签、错误/重复 question anchor、编辑跨强调边界，以及旧 authority 冒用 v11；正向验证封存 OCR → 原始 UTF-16 选项范围 → Canonical compile → Review projection → live admission，并保留逐节点 source spans。 | yes, registered next to `verify-nck1-ocr-source-evidence.mjs` |
| `node --test scripts/import-pipeline/in-image-option-labels.test.mjs` (`import-pipeline/in-image-option-labels.test.mjs`) | 捕获图内 A–D 缺失/重复、标签越出父图或对应子图、child/option/crop/SHA 不符、封存 evidence/confirmation/PDF 或题目 anchor 漂移、父图冒用、重复消费、未核读原图、降版绕过与听力冒用；正向证明 v9 reader → Canonical compile → Review projection → live admission 保留四张原裁图，不改 OCR。 | yes, registered next to `verify-nck1-ocr-source-evidence.mjs` |
| `node --test scripts/import-pipeline/ocr-page-top-figures.test.mjs` (`import-pipeline/ocr-page-top-figures.test.mjs`) | 捕获 compile 丢失页顶边界（imageOnly 与 OCR 文本两种）、imageOnly 范围/唯一性/词重叠/答案源限制失守，以及空锚点或题号漂移。 | yes, registered next to `verify-nck1-ocr-source-evidence.mjs` |
| `node --test scripts/import-pipeline/listening-cut-padding.test.mjs scripts/import-pipeline/listening-segment-pipeline.test.mjs scripts/import-pipeline/listening-owner-edge-rule.test.mjs scripts/import-pipeline/listening-boundary-safety.test.mjs` | 捕获默认剪到长静音中点而非词边 ±0.8 秒、短于 1.6 秒停顿吞入邻语音、录音首尾越界、跨引擎静音并集扩大缓冲、历史 attempt 被改写，以及装入 Owner 最终切点时二次加缓冲；合成数据只证明导航切点规则，不证明真实词级定位准确。 | focused/manual; existing listening rule/pipeline checks remain in daily packs |
| `node --test scripts/import-pipeline/listening-owner-review-pack.test.mjs` | 合成音频证明逐遍精切不会重复整段，0.8 秒缓冲不跨相邻停顿中点，上下文从精切扩 3 秒且受整录音端点约束；捕获缺首尾/停顿、音频 SHA 改变、错误段/遍选择、经符号链接写回卷目录、输入被改写、中文页面首末句/绝对时钟遗漏，以及 manifest 缺规则/SHA 或误称 Owner 已审。需本机 ffmpeg/ffprobe；此检查不证明真实录音内容与原文一致。 | manual; not in daily packs |

`materialization-option-emphasis.mjs --paper-dir <只读卷目录> --output <新的外部文件>`
在拼写审阅前显式选择 v11 / adapter15 / registry30 / manifest77。它只改变
Materialization envelope 版本，复用已确认 OCR 的下划线/加粗范围；
不更改封存确认、不增加内容决策、不自动升级历史卷。支持阅读题的文字选项，
不把图像选项、表格或其他题型强行当成文字选项。新文件必须通过精确源顺序
回放；卷写者装入后，针对新字节重新 prepare-spelling 并逐项核验审阅，
不能修改旧审阅收据的 SHA 来跳过复核。输出已存在、写回源卷目录或存在拼写
overlay 时拒绝；旧 authority 继续拒绝选项强调。

`listening-source.mjs plan/apply` 是显式、有界的听力来源作者入口。只选择
答案 PDF 中的完整标题/起点/排他终点，以及 example / cue / speech 原件角色；
混合 item 允许 UTF-16 slice，所有受影响 item 必须逐字完整覆盖。
公共 resolver 先对 cue fragment 做 NFKC 校验视图，片段必须含中文；每个
字母（`\p{L}`）只允许 Han 或孤立的原始 ASCII 大写 A–G 标签，标签两侧
不得有非汉字字母（`\p{L}` 且不是 `\p{Script=Han}`）或数字（`\p{N}`）；
汉字、中文标点、空白和片段边界允许相邻，并检查原 item
的规范化邻字符与组合字符边界。数学字母、全角标签、西里尔/希腊同形字、
变音字母及 M:/W: 均拒绝；规范化不能让兼容字符获得 ASCII 标签许可。
原文、UTF-16 偏移和证据字节不变。
与 speech 同 item 的 cue/example 排除范围遵循同一字符限制，按原 item 合并
相邻片段检查：须位于 item 首尾，并以中文句末标点或 item 边界闭合为既有识别器
可证明的完整中文报幕句。完整例题仍须在 Text 1 前闭合。
`--request` 提供 `documentId`、`headingItemId`（可 null）、`startItemId`、
`endItemId`（null 表示文档末尾）、`reason`、`roles`。每个 role 提供
`role`、`nextTextNumber`、`questionNumbers`、`fragments`；fragment 提供
`itemId` 和可选 `start/end`（省略表示完整 item）。
两步均强制新的 `--output`，禁止写入源卷目录或其 OCR work 目录；
apply 另需 `--plan`、`--agent-confirmed`。输出只是隔离作者产物，`publicReplay`
如实记录 admission/compile 的独立阻塞，绝不是发布通过凭证。
原写者安装前必须通过既有 redo 从 spelling 起失效下游，保留封存 OCR、
原 producer receipt 与 materialization-edits；再重新执行完整公共流程。
新决策仅在 Materialization v10 / authority v76 生效，旧 schema/authority 不接收新字段，
无决策 producer 的输出保持原路径。已存在的段落合并应先于本入口完成。

| New verifier | Distinct failure caught | CI |
| --- | --- | --- |
| `materialization-listening-source.test.mjs` | Catches examples or scoring appendices leaking into transcript, whole-heading rewriting, overlapping/gapped/skipped source slices, surrogate splits, stale PDF/evidence/confirmation/materialization/receipt plans, short speech-tail loss, multiple short cues or split speaker prefixes, punctuation-only speech loss and incomplete mixed-item Chinese announcements. Public resolver/admission/compile reject whole-item mathematical speech, fullwidth labels, Cyrillic/Greek lookalikes, accented and compatibility letters through an NFKC letter whitelist; accept native ASCII labels next to Han, including `的A、B、C三` and `从A到G`; reject non-Han letter or number adjacency such as `aA`, `Аb`, `A1`, combining-sequence slice tricks and fragments without Chinese. Retains next Text/question/section checks, forged transcript/older-authority rejection and atomic no-clobber outputs outside immutable input directories. | yes, registered next to `verify-nck1-ocr-source-evidence.mjs` |

图内字母只为 Reading 既有 A–D figure options 提供显式来源证明。先核读原 PDF，
作者在 `selection.json` 明确填写 `groupId`、`questionId`、`parentMediaId`、
`parentRegionId`、`parentSource`、`anchorItemId`、`labels`、`reason`。
`parentSource` 是原 PDF 的 `{kind:"page_region",documentId,page,region}`；
`labels` 必须按 A–D 各含一条 `{label,childMediaId,childSha256,childRegion,labelRegion}`。
所有 region 为原 PDF 页面的归一化坐标，`labelRegion` 须位于对应 child 和 parent 内。
字母和 child 的对应关系由作者声明，框的几何位置不识别字母。

```sh
node scripts/import-pipeline/in-image-option-labels.mjs plan <paperId> --paper-dir <source-dir> --selection <selection.json> --output .scratch/image-labels-plan.json
node scripts/import-pipeline/in-image-option-labels.mjs apply <paperId> --paper-dir <source-dir> --plan .scratch/image-labels-plan.json --output .scratch/image-labels-materialization.json --agent-confirmed
node scripts/generate-in-image-option-labels-authority.mjs --check
```

plan/apply 均只创建源目录外的新文件，拒绝覆盖及经符号链接写回源目录。
apply 重读绑定，验证原 materialization/evidence/confirmation/PDF 字节并重放公共 adapter。
输出是显式 v9 materialization 预览工件，须由调用者作为新输入走通常的 import/compile；
该命令不安装回原卷、不修改封存 OCR、已有 edits、crop 或下游 receipt。
旧版本及未提供 decision 的空标签仍被拒绝；Listening/B2 不在支持范围。

`source-references-v4` 的评分图只进入显式 `includeScoring` 的答案册；范文仍用
v3 的 `figures` / `afterParagraphId`。既有 publication/receipt 继续绑定原 sidecar
bytes，不重写旧版，不提升未变的 OCR confirmation/Materialization producer。

| New verifier | Distinct failure caught | CI |
| --- | --- | --- |
| `source-reference-exclusion.test.mjs` | Catches undeclared explanation-image omission, stale PDF/crop/anchor/OCR bindings, duplicate/forged confirmations, essay or scoring images (including labels consumed inside the image) laundered as explanation, multi-image first-declaration deadlock or cross-bound figure options, missing admission closure, and stale reference drafts/requests/products surviving redo; Candidate/UNKNOWN must reject without writes and unmodified source evidence/essay/scoring content must survive. | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `dataText.test.mjs` (`shared/paper-qa/`)、`scan-library.test.mjs` | BUB-679 走查和导题各写一份选项句号、长段、标题判定而走样；页边标记混进听力原文放行；全库扫描读了旧版本、没用更正后的原文和答案，或把没查的卷当成没问题；答案卷印着范文、库里没存、或存了却没有出处，听力里同一人连说两轮或一个人的话被拆开、说话人标签后面是空的都没报 | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `listeningAnalysis.test.mjs` (`shared/paper-qa/`) | BUB-682 听力译文漏了整句、讲解把男士的话说成女士说的、给内部看的注留在译文里都没报；或把书上印的词语注释、人名、「女士让男士说明」误报 | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `paragraphNumbers.test.mjs` (`shared/paper-qa/`) | BUB-679 阅读讲解里手写「第 N 段」没被拦下；七选五、完形、语法写的段号和同一小句引的英文不在一段、或超过总段数时没报，或把写对的也报了 | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `printedNotes.test.mjs` (`shared/paper-qa/`) | BUB-675 听力原文里印的停顿、播报、词注、题型说明删不掉，或删它们的通道能碰到英文句子、句中词义括注、说话人，以及题干、选项、短文、范文 | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `splicedText.test.mjs` (`shared/paper-qa/`) | BUB-673 听力原文、范文里接进中文解析、答案串、占位文字、别的部分的整句，或长度、词数超过录音能读的量仍放行；括号注释、引号里的中文名、「范文一」标签被误拦 | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `verify-source-reference-scoring-v4.mjs` | p03 标题/段落及 p04 续段的评分图在 compile → capture → admission → answerOnly 分页/PDF 丢失或乱序；伪造区域、重复 ID、越界归属、图片预算漏算，以及旧 v3 bytes/SHA 漂移。表→图的 v4 序列可表达和渲染，但现有 confirmation v3 的 consumed-anchor 拒绝必须保留（方案 A 不在本次范围）。 | yes |

既有 `verify-review-publication-content.mjs` 增加 `--v4-scoring-figures`
子场景：独立捕获“已审评分 PNG/crop/order 被替换或删除”、冻结 sidecar 承诺失效，
并验证所有学生产品不含答案图；发布读取只消费冻结 PNG，不重新裁源 PDF。

讲解图声明可在 `ocr-proofread.mjs exclude-explanation-figure <paperId>` 后重复
`--figure <id> --figure-sha256 <digest> --anchor <itemId> --reason <原页理由>`，
每组绑定各自的图，共用一次 `--agent-confirmed`。完整集合通过 producer/admission
后才原子安装 draft；单图声明仍须满足整卷图像闭合，不能依靠未验证的中间 draft 累积。

This directory contains many cut-specific verify scripts. Prefer the
smallest script that proves the current risk. Do not run every script
just to create confidence theater.

Three local entrypoints share `scripts/verify-ci.mjs`:

- `pnpm -C app verify:changed` selects the smallest pack from the diff;
- `pnpm -C app verify:import-paper` exercises one paper's import/admission/surface/recovery seams;
- `pnpm -C app verify:paper` exercises shared Canonical Paper/Print seams;
- `pnpm -C app verify:all` is the release/fallback suite used by CI.

Owner decision (2026-09-17): the personal “过生词” feature is frozen. Its 13
dedicated vocabulary verifiers are manual-only, excluded from Full and all
daily packs. Their files and functionality remain; run a specific check with
`node scripts/verify-vocabulary-rendered-behavior.mjs` (or another vocabulary
script below) when needed. Shared build/typecheck, auth/user isolation and the
six independent Actions E2Es remain required. This trades automatic detection
of vocabulary-only regressions for lower daily CI cost.

Two corpus-dependent audits are also manual-only, outside Full and every daily
pack. Their former exit-2 SKIPs supplied no coverage on clean CI checkouts:

- `verify-i16a-teaching-dimension-search.mjs` requires the original local
  `app/public/paper-assets/paper-960d0f8d/versions/v1/` paper asset and analysis
  sidecars. The entire `versions/` directory is gitignored; CI does not restore
  it. With those original files present, run
  `node scripts/verify-i16a-teaching-dimension-search.mjs`. This retains the
  independent four-type extractor/index/query/cache audit against that real
  paper; no replacement CI coverage is claimed.
- `verify-list-groups-perf.mjs` requires a populated real question-bank database
  and its matching local served paper assets. Run
  `QUESTION_BANK_DB=/absolute/path/to/question-bank.sqlite node scripts/verify-list-groups-perf.mjs`
  from the checkout containing those assets. It opens the DB read-only and
  retains whole-corpus batch/single judgment parity, list-card N+1 source
  guards, and the 1500ms batch ceiling. `init-db.sh` only creates the
  nine-passage V0 development seed; it cannot substitute for this corpus-scale
  audit. Existing daily print-ready and draft batching checks remain, but do
  not prove the real corpus's parity or timing.

Missing inputs still return exit code 2 (`SKIP`), never `PASS`. Restore the
original inputs before relying on either manual audit's result.

Verifier scripts use bounded parallel execution. The default is half the
available CPU count, capped at 8 jobs (8 jobs on the 16-core Orb). Browser,
Chromium, Vivliostyle, and LibreOffice checks share one render lane; each fixed
port has its own collision lock; official-evidence checks run exclusively.
Each job spools output privately and the runner prints those logs in registry
order, while still collecting all PASS/SKIP/FAIL results. Use `--jobs 1` or
`VERIFY_CONCURRENCY=1` for exact serial fallback; use `--jobs N` to override
the bounded default.

Actions partitions the selected pack across its two existing, independent
runner workspaces with `--lane verify` and `--lane e2e`. The latter owns six
whole render-heavy scripts (NCK1 publish, image-source bundle, legacy opaque
writing, seven-choices and application-writing surfaces, and figure rendering)
in addition to its six
unchanged E2E steps. The lanes are disjoint and together execute exactly the
selected pack. Both use the same immutable-event, trusted-base selection;
both must succeed. A failed E2E does not suppress the transferred pack lane.
Each nonempty lane retains build/typecheck and its own resource locks. For a
reduced pack with no transferred scripts, `e2e` runs only its original six
seams: it skips the extra system packages and empty-lane build. The actual
lane plan supplies this decision, not a duplicate pack-to-resource map.
No local command uses a lane by default: `verify:all` still runs the entire registry.
Inspect either partition with `--plan-json --pack all --lane verify` (or `e2e`).

This reuses existing runners rather than raising same-workspace browser
concurrency. The initial four-script split's natural PR #472 run
[35241038654](https://github.com/Buqisir/english-question-bank/actions/runs/35241038654)
measured 21m08s for `verify` and 15m40s for `e2e`. Moving the whole seven-choices
(87.688s) and figure-render (78.816s) checks balances that observed gap. Fixed
duration arithmetic projects roughly 18m22s/18m27s, not a measured speedup;
subsequent natural runs must include installation, builds and all six E2Es.
Full still covers 170 scripts, partitioned 164/6 without omissions or duplicates.
OCR fixture generation alone measured 16.6s locally, so removing that setup
would not eliminate the full OCR verifier's cost. No OCR validation or real
surface assertions are removed in this change. Historical checks and weak
assertions remain separate work; cheap checks are not deleted for their use
of regex.

Every registered row below is its one-line named failure: the distinct fault
the verifier catches or the independent layer it supplies. A verifier without
such a row is not registrable. `--list-json` shows the registry and packs;
`--plan-json --changed-file <path>` explains routing without running tests.
Install app dependencies with `pnpm install --frozen-lockfile` from `app/` and
server dependencies with `npm ci` from `server/` before a clean release run.

### Local paper group ownership maintenance

Run against a bank and its matching paper-assets directory while both are isolated
from service traffic, publishers, and file changes.

Before installing ownership tables, `migrate` scans the supplied asset root for
pending Canonical and paper-import journals, including papers with no registry
entry. If it lists journals, use the corresponding supported publication recovery
entry for each listed operation, then retry `migrate`. Keep the journals and their
referenced files available for recovery.

```bash
node scripts/paper-group-ownership.mjs migrate --db=/path/to/bank.sqlite --assets=/path/to/paper-assets --exclusive
node scripts/paper-group-ownership.mjs backfill --db=/path/to/bank.sqlite --assets=/path/to/paper-assets --exclusive
node scripts/paper-group-ownership.mjs check --db=/path/to/bank.sqlite --assets=/path/to/paper-assets --exclusive
```

For a file repair, run `invalidate --db=/path/to/bank.sqlite --exclusive` before
changing files. After replacing the bank, invalidate and reconcile the final
bank in the same maintenance window. Service startup does not run these commands.

### 改动单（BUB-768）

改一份线上的卷，只交一张改动单，服务器照它备卷，不来回传整包。单子就是走查结果 `walk-findings-v1`，`revisionId` 写按哪一版改的；每条 `route` 都是 `repair`，附件用「内容的 sha256.扩展名」做名字。

    node scripts/change-sheet/prepare-one.mjs <任务文件.json>

任务文件：`sheetFile`、`baseDirectory`（现在线上那一版，用 `base-folder.mjs` 摆好）、`askedDirectory`（单子按的那一版，不是现在这一版时才要）、`attachmentsDirectory`、`workDirectory`（要不存在）、`pdf`（`now` 或 `later`）。结果写在旁边的 `result.json`，备好的卷在 `workDirectory/ready`。

- 怎么改仍由 `repair-from-walk.mjs` 定。有几条改不成，退掉它们，其余从头再套；认不出是哪一条、或单子里有 N1 说明，整张不套。
- 底稿换过版：每条都要套得上，而且动的地方从那一版到现在没有别人动过，才接着套。动答案、动听力的一律退回。
- 会变到答案和范文的，要有批准记录，按改前改后的内容比，不看单子怎么说。
- `later` 只对正文错字有效，还要打开 `EQB_PDF_FOLLOWS`；不行时停下，结果是 `print`，写明原因，什么都没备。要出 PDF 就用 `now` 重来：出 PDF 占的内存多得多，服务器要先等到。
- 同样的内容只算一遍，规矩在 `server/paper-canonical/contentReuse.mjs` 开头。怀疑它出错时设 `EQB_CONTENT_REUSE=off`，每一遍都从头算。
- 改完按题组比一遍，不该变的不许变。这份卷分不成题组时照改、不比，`notApart` 写明是哪个文件的哪个字段；要让它分得成，把那个字段登记进 `loose-leaf/ownership-table.mjs`。

### SQLite verification authority

`init-db.sh` creates the nine-passage V0 development seed, not a mirror of the
tracked served corpus. Daily `verify-similar-v2`, `verify-paper-assets-consistency`
and `verify-genre-truth` therefore use isolated SQLite regressions built with
`data/sql/schema.sql`; the latter two also check the real tracked assets/artifact.
They neither replace nor migrate an existing database. A daily PASS is not a
deployment inventory audit or proof that reviewed genres were applied to a DB.

Explicit corpus audits are read-only and fail closed on missing inputs:

```bash
node scripts/verify-similar-v2.mjs --db /path/to/question-bank.sqlite
node scripts/verify-paper-assets-consistency.mjs --db /path/to/question-bank.sqlite --paper-assets /path/to/paper-assets
node scripts/verify-genre-truth.mjs --db /path/to/question-bank.sqlite
```

Assets retains strict bidirectional DB/disk checks without an allowlist. Genre
requires every historical decision row and its applied value, permits newer
passages outside the reviewed batch, and rejects old question-type genre values
across the entire DB. Similar uses the actual schema CHECK (including self-made
and other sources), with behavioral tests that only `real_exam` earns the boost.
The historical two-value source sample and 273-row whole-DB equality are not
current domain contracts. The V0 seed still fails a complete-corpus assets/genre
audit; do not remove or populate it merely to manufacture a green audit.

The one-time Tencent maintenance-controller cutover uses the exact merged
`deploy/inspect-eqb-maintenance-host.sh` as a standalone root/TAT, read-only
pre-install probe. It emits one strict target/payload-bound marker and is rerun
by `deploy/install-eqb-maintenance-controller.sh` on the installer's inherited
production lock after six-file commit verification, immediately before lock
normalization, backup, or installed-controller mutation. The repository-owned
`scripts/lib/tencentTat.mjs` adapter signs one direct Tencent API request,
polls its exact invocation/task, and requires complete output plus the remote
exit code; an ambiguous `RunCommand` is never retried automatically. This
deliberately avoids requiring the old static
forced controller to expose a command that does not exist until after
installation; operational steps and authorization boundaries remain in the
launch/deploy runbook.

## Vocabulary audio Owner QA

Run `node scripts/vocabulary/serve-audio-owner-qa.mjs --port 5417` to open the
local 1600-word listening pass against the frozen formal audio assets. The tool
binds only to `127.0.0.1`, stores progress in
`.scratch/vocabulary-audio-owner-qa-state.json`, and exports the full decision
ledger plus the problem-word list. It never overwrites formal MP3 assets or the
audio manifest.

Displayed IPA is supplied by the versioned General American overlay at
`server/vocabulary-data/wanwei-american-phonetics-v1.json`; the source-book British
IPA remains unchanged in the shared database and source ledger. Rebuild the
overlay from the pinned official CMUdict and `ipa-dict` alignment file with
`node scripts/vocabulary/build-wanwei-american-phonetics.mjs --dictionary /absolute/path/to/ipa-dict-en_US.txt --cmudict /absolute/path/to/cmudict.dict`.

After a completed first pass, build the frozen repair batch with
`node scripts/vocabulary/build-audio-repair-batch.mjs`. Generate the four
non-formal candidates per failed word with `generate-qwen-audio-repair.py`
from an `mlx-audio==0.4.7` environment, using the pinned Base model cache and
the approved voice profile. Then run
`node scripts/vocabulary/serve-audio-repair-qa.mjs --port 5418` for the
original/A-D comparison pass. Its batch, candidates, and state all live under
`.scratch/vocabulary-audio-repair-v1/`; neither pass changes formal MP3 assets
until the owner has selected the replacements.

High-risk PRs retain their required review, Full verification, and E2E. The sole
target CI authority is the native GitHub Actions `verify` and `e2e` pair from
`.github/workflows/verify.yml`, bound to the current natural PR/main run and its
latest successful attempt. Base-classified PR packs (Full for shared/high/unknown)
and seven browser E2E seams run on separate hosted runners; main always runs Full.
Normal Ship follows the natural run directly in GitHub. See [Ship](../.agents/ship.md).
Deployment validates the exact-main natural
workflow and both jobs, failing closed for missing, pending, failed, wrong-SHA,
wrong-workflow or ambiguous evidence. See ADR-0026 and
the [historical cutover record](../docs/archive/agents/github-actions-cutover.md). Current deployment follows
[AGENTS.md — Owner Mac deployment](../AGENTS.md#owner-mac-deployment) and
[ADR-0027](../docs/adr/0027-owner-local-website-deployment.md). Retained Amp-specific
verifiers test historical libraries and do not require a live Orb controller.

## Stable CI entrypoint

| Script | Scope | Runs in CI? |
| --- | --- | --- |
| `verify-ci.mjs` | Selects changed/Paper/all packs, runs bounded resource-aware parallel jobs with registry-ordered logs, and reports PASS/SKIP/FAIL without hiding later failures | yes |
| `ship-main.mjs` | 推 main 的唯一入口：查直线历史和 main 的 Verify 红灯，跑 `git diff --check`、按需 app build、推前小检只选和改动相关的（源码引用了改动文件的检查 + 改动碰到的页面浏览器检查 + `lib/frequentlyRedChecks.json` 里 ≤30 秒的常红检查；慢的列为留给 CI，无关的全交给 CI），失败项在 origin/main 上复跑以排除本机环境问题；`--push` 才推送，推前排队等 main 上一次的 Verify 和 Deploy 跑完，推送被拒时自动变基重来（`lib/shipMainQueue.mjs`）。失败时打印是哪一条和实际、期望值，完整输出存成文件；`lib/timingChecks.json` 里量时间、动画帧、CPU 的检查在并发里失败，等 CPU 空下来单独重跑一次，过了标「重跑后通过」；`--resume` 只重跑同一候选里还没通过的（`lib/shipMainFailures.mjs`） | no (pre-push tool) |
| `cloud-run.py` | 云端容器里按 CI 的环境跑一条命令：立刻回收孤儿进程（1 号进程要等一两秒，清理类检查会误判还有残留），没设 UTF-8 时补 `C.UTF-8`。ship-main 在云端自动套上；单独跑 smoke-c8-my-space、verify-a3-imposition 这类检查时写 `python3 scripts/cloud-run.py node scripts/<检查>`。ship-main 跑检查前还会在云端补装缺的外部程序（`lib/cloudCheckRuntime.mjs` 的 `CHECK_TOOLS`），装不上就列出来 | no (tool) |
| `verify-ship-main-queue.mjs` | ship-main 推送排队：在跑/待创建就等、红灯和取消放行给调用方判断、超时停下、两个进程同时推只有一个成功、被拒的变基后能推、变基冲突会撤回；`--fix-red` 从 main 的 CI 读红灯名单，读不全就返回 null（全拦） | yes (Full only) |
| `verify-ship-main-failures.mjs` | ship-main 遇到失败时的做法：认出失败的那条和它的值；只有名单内的计时检查重跑、只一次、先等空闲、要修的红灯不重跑、中断不算通过；名单都已注册；提交、main、依赖、环境变量、被 git 忽略的本地文件任一变了，`--resume` 就不沿用并说出是哪样，检查自己写的本地数据不算变，后来的失败会取消先前的通过，6 小时过期 | yes (Full only) |
| `ci-reuse-preflight.mjs` | verify.yml 每个 worker 的第一步（只在 main 第一次跑时）：这个提交在 `preflight/` 分支上已经整套全绿、不超过 24 小时，就写 `hit=true`，其余步骤跳过；查不到或不全一律全跑 | no (CI step) |
| `verify-ship-main-preflight.mjs` | 预检 Verify（BUB-676）：只有同一提交、`preflight/` 分支、最新一次尝试的 20 个 job 全绿才算过；`ship-main --preflight` 用假 GitHub 走一遍等机器、全绿才推同一个提交、红了不推并点名、main 前进后换新提交重验；main 只认 24 小时内的同一提交；预检跑次触发不了部署；推上去之前先在本机查漏登记，缺了就不开预检、说清补在哪，main 上同样失败的不拦（BUB-757） | yes (Full only) |
| `verify-verification-retry.mjs` | verify-ci 对 `lib/retryOnceChecks.json` 名单里的偶发浏览器检查只重跑一次：在分片最后单独跑、重跑过算绿但留 VERIFY PROGRESS retried 事件和 `EQB retried check` 注解、名单外/跳过/已通过的不重跑；名单只有 Owner 同意的 3 个且都已注册 | yes (Full only) |
| `update-frequently-red-checks.mjs` | 每周刷新 `lib/frequentlyRedChecks.json`：用 gh 读 2026-10-15 起所有失败的 Verify（main 和 PR）job 日志，按 `VERIFY PROGRESS settled` 非 0 状态每 run 每检查计一次，拆开的检查计到父检查，未注册的丢掉，累计 ≥3 次进清单，另记最近 7 天的 `lastWeek`；2026-12-08 起还按 `EQB retried check` 注解把「重跑才过」也算一次失败，并单列 `retriedLastWeek`（一周超过 3 次要修根因）；`--cache <file>` 复用已拉过的 run | no (weekly maintenance tool) |
| `fetch-paper-dictionary.sh` | 下载钉死 sha256 的 Open Dictionary v2.0 `distribution.sqlite.gz`（代码 MIT、数据 CC BY-SA 4.0，见 `server/paper-dictionary/ATTRIBUTION.md`），用 `build-paper-dictionary.mjs` 建 `data/paper-dictionary/eqb-dictionary.sqlite`，删掉 906 MB 的解压文件；已建且构建脚本未变时跳过。云端 `cloud-import-setup.sh` 调用，让云端走查的 T8 错字检查不再跳过（2026-12-10）。数据在 git 忽略的 data/ 下，不进仓库 | no (setup tool) |
| `ensure-deps.mjs` | 比对 `server/`、`app/` 的 package.json + 锁文件 + Node ABI 与 node_modules 里的安装戳，过期才 `npm ci` / `pnpm install --frozen-lockfile`，装完重启正在跑的本机 Review；`--check` 只报告。云端会话启动钩子 `.claude/hooks/session-start.sh` 和 `local-review.mjs up` 自动调用（缺口 #7，2026-12-10） | no (setup tool) |
| `verify-ensure-deps.mjs` | ensure-deps 的过期判定：没装/没戳/锁文件或 package.json 变了/Node ABI 变了都算过期，只重装变了的那棵；戳在 node_modules 里；local Review 记录启动时的戳、戳不同就重启 | yes |
| `verify-ci-pr-plan.mjs` | Rejects unsafe PR reduction for protected/shared/persistence paths, malformed identities, candidate-controlled policy, renamed/deleted files, and classifier failure; proves exact test-merge and existing-pack selection | yes |
| `verify-ship-check-watcher.mjs` | Rejects duplicate or false-positive registration, stale-head or wrong-target notification, missing failure summaries, duplicate claims, and cancelled-startup overwrites without calling GitHub or messaging a real thread | yes |
| `verify-amp-orb-ci.mjs` | Rejects non-natural or HMAC-invalid deliveries, delivery/merge drift, candidate-secret exposure, duplicate execution, receipt/Check create-PATCH ambiguity, failed lane aggregation, or diagnostic authority without registering a webhook or calling GitHub | yes |
| `verify-amp-orb-ci-coordination.mjs` | Retired control plane, manual only: serialized eligibility/wake compatibility against fake private state; run `node scripts/verify-amp-orb-ci-coordination.mjs` when changing those historical contracts. Current Actions coverage lives in ci-pr-plan, verification-scheduler and ship-check-watcher | no (manual) |
| `verify-amp-orb-deploy.mjs` | Proves the deployment CLI/controller contract without production access: clean exact-main resolution, native Actions evidence and fail-closed revalidation, code-only versus reviewed-persistence classification (with a replay of 34 real deploys, `fixtures/deploy-mode-replay.json.gz`), atomic release switch, shared-data isolation, and healthy rollback; retained App Check/bootstrap cases cover historical contracts | yes |
| `verify-cloud-env.mjs` | Prevents a cloud session's secrets from being printed into its transcript: no command can list their values, the scripts that need them still read them, and no script reads them straight from the environment | yes |
| `verify-verification-command-runner.mjs` | Prevents completed or concurrently interrupted verifiers from leaving their own Vite/Chromium/test descendants alive, and bounds oversized single-line diagnostics while retaining their head, tail, and digest | yes |
| `verify-verification-scheduler.mjs` | Proves exact disjoint lane coverage for every pack, invalid-lane rejection, bounded concurrency, render/port resource locks, exclusive barriers, ordered result flushing, collect-all statuses, abort stop-dispatch, and jobs=1 serial fallback | yes |
| `verify-ship-main-selection.mjs` | ship-main 推前小检的挑法：引用了改动文件（全路径或有辨识度的文件名）的检查被选中，慢检查列为留给 CI 而不是悄悄丢掉，拆开的检查整组选或整组留，常红清单里不存在的检查报错；并用真实注册表确认改 DraftPaperWorkbench.tsx 会选中 verify-similar-workbench-swap（6d92b8c4 红灯）；页面浏览器检查（shipMainPageChecks.mjs）按导入图、view 和路由地址前缀挑，慢也本地跑，并回放 12-10/11 两次漏检（BUB-486） | yes |
| `verify-copybook-layout.mjs` | 字帖配方校验放过坏配方、四线格偏离字体度量（只有基线实线）、断行越出版心或一行跨页、默写行距不再取答题卡常量，或共享 HTML 的页类名、姓名、转义和每人一份外层不对（屏幕和服务端 PDF 共用） | yes |
| `verify-copybook-bank-text.mjs` | 字帖二期把答案填回完形、语法填空、七选五原文时填错位置、漏空不报、大小写或标点出错、答案词序号对不上，听力原文说话人合并不对，整段正文指纹把只改写法当成原文更新，或配方丢了来源 anchor | yes |
| `verify-vocabulary-closed-loop.mjs` | Validates the 1600-entry Wanwei source/content/unique Koboyo visual, formal American and Owner-approved Cori British audio contracts, plus isolated progress, frozen-set, share/revoke, and temporary-scope persistence | no (manual) |
| `verify-vocabulary-dictation-review.mjs` | Verifies frozen multi-set dictation tasks, global share isolation, teacher-confirmed result editing/voiding, pending/stubborn/improved derivation, manual flags, suggestions, library search/statistics, and user/student isolation | no (manual) |
| `verify-vocabulary-meaning-recall.mjs` | Verifies frozen multi-set meaning-recall records, same-day evidence collapse, cross-day repeated/recovered derivation, dictation-correct contribution without fabricated meaning errors, task linkage, suggestions, and user/student isolation | no (manual) |
| `verify-gaokao-vocabulary-source.mjs` | Rejects any 高考课标 3000 source ledger whose exact entry count, frequency order, stage/day/week/group partition, or source receipt contract has drifted | no (manual) |
| `verify-gaokao-vocabulary-golden-content.mjs` | Rejects an incomplete or unreviewed 90-entry golden content slice, duplicate examples, or learning content that leaves its independently reviewed source contract | no (manual) |
| `verify-gaokao-vocabulary-golden-visuals.mjs` | Rejects missing, reused, hash-drifted, or inaccessible Koboyo SVGs and visuals without Chinese alternative text in the 90-entry golden slice | no (manual) |
| `verify-gaokao-vocabulary-golden-audio.mjs` | Rejects missing, hash-drifted, wrong-codec, or incomplete American/British MP3 pairs for any entry in the 90-entry golden slice | no (manual) |
| `verify-gaokao-vocabulary-full-audio.mjs` | Rejects any full-course Google Neural2 audio set whose 3000 American C or 3000 British D entries drift from source order, approved spoken text, selected voice, hashes, MP3 format, duration, level, or silence bounds | no (manual) |
| `verify-gaokao-vocabulary-full-audio-qa.mjs` | Rejects a full 3000-word Owner QA page with missing dual-audio assets, duplicate entries, broken per-accent verdicts, or missing resume/search/export and keyboard contracts | no (manual) |
| `verify-gaokao-vocabulary-golden-import.mjs` | Rejects a golden import that weakens the 3000-entry authority gate, accepts source-meaning drift, publishes by default, or damages coexistence with an existing vocabulary course | no (manual) |
| `vocabulary/build-wanwei-american-phonetics.mjs` | Rebuilds the pinned 1600-entry learner-facing General American IPA overlay without rewriting source-book evidence | no |
| `vocabulary/build-wanwei-audio-golden-set.mjs` | Builds the fixed 56-word isolated-pronunciation gate from reviewed Wanwei content | no |
| `vocabulary/generate-qwen-audio.py` | Generates resumable local Qwen3-TTS Base MP3 assets from the approved synthetic British teacher reference, with model/reference hash checks and a manifest receipt | no |
| `vocabulary/build-audio-repair-batch.mjs` | Freezes the 70 first-pass Owner-QA failures into an ordered repair batch without changing formal MP3 assets | no |
| `vocabulary/generate-qwen-audio-repair.py` | Generates four cue-protected Qwen repair candidates per failed word under `.scratch/`; formal MP3 assets remain unchanged | no |
| `vocabulary/serve-audio-repair-qa.mjs` | Serves the isolated 70-word original/A-D comparison QA and saves second-pass progress separately from first-pass QA | no |
| `verify-vocabulary-migration.mjs` | Replays the legacy vocabulary-entry constraint migration and proves successful row/index/FK preservation plus full rollback and FK restoration on a rejected legacy row | no (manual) |
| `verify-vocabulary-match-game.mjs` | Verifies the pure 10-word round builder and flip/mismatch/confirmation/match state machine for the frozen-set matching game | no (manual) |
| `verify-vocabulary-rendered-behavior.mjs` | Uses real Chromium to verify one-audio playback timing/cancellation/retry/end behavior, matching-game interaction, vocabulary cards, dictation/answer/handwriting PDFs, download filenames, and the hidden-answer auto-dictation flow | no (manual) |
| `verify-ops-mcp.mjs` | EQB read-only Ops MCP: Cloudflare Access JWT fail-closed auth, four read-only tools, runningCommit proof vs checkout HEAD, health field filtering, log redaction/omission, recent_errors 500/timeout, query limits, loopback bind, install destinations not Caddy/eqb.service, cloudflared version/token permissions, Access extra-policy fail-closed, missing ChatGPT callback zero Cloudflare writes | yes |
| `verify-architecture-housekeeping.mjs` | Prevents missing CI entrypoints, undocumented verifier registration, Chromium dependency drift, and changed-risk routing regressions | yes |
| `verify-motion-tokens.mjs` | motion-pass gate: `app/src/**/*.css` (excluding PaperSurface.css contract file) has no `ease-in`, no `transition: all`, and no bare hand-written transition/animation durations outside `token-exempt`-tagged loading or signature moments | yes |
| `verify-lecture-panel-css.mjs` | lecture-css-restore gate: 讲评五解析面板 (pi-ps-analysis/cloze/gf/seven/writing) 活 TSX 用到的每个类必须有 CSS 定义或在 hook-only 白名单（含白名单防陈旧 + paperBrowsePage.css @import 加载链断言）——retire 刀样式陪葬事故的可执行形态 | yes |
| `verify-unused-css.mjs` | BUB-670：捕获删了组件没删样式，或新写的样式里 class 拼错、从没人用（2026-12-23 清出约 3,600 行，App.css 占一半多）。例外写进脚本里的 KEEP 名单并注明理由。也查 `var(--x)` 用了没定义的变量（没有后备值时整条声明不生效）。顺带查 `App.css` 只有 `@import`，不写规则 | yes |
| `verify-undefined-names.mjs` | BUB-711：捕获 `server`、`shared`、`scripts` 的 `.mjs` 用了没定义的名字（漏 import、删了函数没删调用）。这些目录没有类型检查，要走到那一行才报错；2026-12-26 查出 3 处，其中一处让旧格式的回滚记录永远恢复不了。用 app 里的 ESLint 只跑 `no-undef`，约 20 秒 | yes |
| `verify-solid-button-hover.mjs` | BUB-699：捕获鼠标指着主键、「答对」「答错」这类实心键时，底色被同一个样式文件里普通键的淡灰悬停底盖掉（`button:hover:not(:disabled)` 权重比主键高）。只比同一个文件里外层对得上的键；跨文件的、带 class 的普通键不查 | yes |
| `verify-ipa-font.mjs` | BUB-790：一条音标由同一个字体画。词典里每个音标符号 EQB IPA 都有字，印音标的地方都标了 `lang="en-fonipa"`，别的样式不给音标另定字体 | yes |
| `verify-radius-family.mjs` | design-canon-v2 gate: every `border-radius` in `app/src/**/*.css` is in the DESIGN.md radius ladder {0, 4, 8, 12, 16, 999px, 50%}; historical off-family literals grandfathered per file×value as a shrink-only ratchet (the 77 `6px` removed from the family 2026-11-13 were migrated the same day; one print-only rule remains) | yes |
| `verify-page-width.mjs` | 版心 gate (DESIGN.md §5, Owner 2026-12-07): any `width` / `max-width` / `min-width` literal ≥ 640px in `app/src/**/*.css` must be in the per-file baseline (paper pages, popovers, table min-widths; shrink-only ratchet), and every `AppTopbar` outside the paper pages must pass `pageWidth` so the topbar shares the page column | yes |
| `verify-no-ui-emoji.mjs` | design-canon UI icon gate: `app/src` interface source contains no hard-coded Emoji/Dingbat pictographs used as icons, and DESIGN.md retains The No-Emoji-Icon Rule; imported paper/user content remains outside this source-level gate | yes |
| `verify-h1-router-skeleton.mjs` | H1-A minimal route registry contract | yes |
| `verify-h1d-analysis-availability.mjs` | H1-D PaperSurface analysis availability owner contract | yes |
| `verify-i0e-seven-choices-entry.mjs` | I0-E 七选五 PaperSurface entry availability and label gate | yes |
| `verify-h1e-export-routes.mjs` | H1-E export route dispatch contract | yes |
| `verify-h5a-export-implementation.mjs` | H5-A export implementation extraction contract | yes |
| `verify-h5c-json-extraction.mjs` | H5-C AI-completion JSON / verify-verdict extraction leaf contract | yes |
| `verify-h5d-completion-runner.mjs` | H5-D AI-completion transport: provider routing + retry + thinking-mode fallback + flash-default + re-import guard (stub fetch) | yes |
| `verify-h5j-reading-difficulty.mjs` | H5-J reading-difficulty normalizer: golden T-card override matrix + six-dimension scoring/floor + surfaceQuestion correction + invocation smoke + file-private/seam guard (no provider) | yes |
| `verify-h5k-synonym-difficulty.mjs` | H5-K synonym-difficulty local-Qwen classifier: invocation smoke (stub callLocalQwenCompletion + fixed fake reading question-group) asserting per-group envelope + cardId white-list enforcement (invalid-card-replaced + retry-once) + deepseek/review trigger composition + knowledgeVersion/latency keys; gate-OFF exact-throw path; REAL knowledge file -> formatSynonymDifficultyKnowledgeForReadingPrompt stable (always-on reading path) + per-question-prompt-at-indent-0 (byte-sensitive Chinese template) + factory/6-named-export surface + used-but-undefined/file-private/no-cycle guards | yes |
| `verify-h5l-question-group-parse.mjs` | H5-L question-group parse owners (4 DeepSeek per-type owners: reading/cloze/grammar-fill/seven-choices): invocation smoke (stub callDeepSeekWithFallback + fixed fake per-type question-group detail) driving all 4 parse*ByQuestionGroup owners and asserting each envelope (persisted payload_json shape: questionGroupId/title/questionCount/parsedCount/matchedCount/unmatchedQuestionNos/keySource/keyMask/requestId/model/thinkingMode/provider/totalLatencyMs/questions) byte-stable; wrong-group-type + missing-key exact-throw paths; same-name 4-prompt inject + byte-sensitive inline Chinese template at column 0 (no factory re-indent); factory/4-owner return surface + 8 file-private helpers; used-but-undefined/no-cycle guards; api.mjs import+inject integration | yes |
| `verify-h1g-question-group-routes.mjs` | H1-G question-group route dispatch contract | yes |
| `verify-h10a-paper-set-routes.mjs` | H10-A paper-set CRUD + paper-workflow route dispatch contract (status codes, create-vs-merge, no-shadow) | yes |
| `verify-h11a-http-client.mjs` | Runtime same-origin addressing across loopback/remote/SSR, header decoding and server-error/fallback behavior; no source-shape or historical alias constraints | yes |
| `verify-h12a-entry-modal.mjs` | H12-A EntryModal `addEntryQuestion` duplicate-`questionNo` guard: source — `EntryModal.tsx` imports + calls the extracted pure `nextQuestionNumber(form.questions)` helper (no `form.questions.length + 1` residue in code anywhere under app/src; `removeEntryQuestion` still does not renumber so `max+1` is load-bearing); behavioral — the exact repro `["1","2","3"]` → delete middle → `["1","3"]` → next number is `"4"` not the colliding `"3"` (the bug), exhaustive non-collision sweep over every non-last deletion from sequential 2..8 groups, boundary/gap/multi-digit/large/empty/non-integer/whitespace/decimal/already-corrupted cases, structural-type acceptance of the broader `EntryQuestionForm` shape through the public seam, `handleEntrySubmit` `stem`-filter persistence gate pinned | yes |
| `verify-restart1-local-search-intent.mjs` | Restart cut ① local search: tokenize() CJK bigram production, parseLocalIntent() year/section/groupType/region extraction, weighted ranking (topic label > section/place > generic fields, year DESC tiebreak), hard-filter dimensions, non-regression on plain-English/empty queries | yes |
| `verify-restart3-teacher-analysis.mjs` | Restart cut ③ teacher-version real analysis (paper-assets join): print-renderer isMetaStub() hides the publisher.mjs metadata stub note (source + behavioral); analysisText.mjs four-family degrader (reading/cloze/grammar-fill/seven-choices) against real tracked paper-zj-2026-jan fixtures, writing excluded; graceful no-throw on missing-analysis paper (paper-2024-jia) and unmatched groupId; findPaperAssetGroup additive paperId field + existing call-site regression; draftPaperStore teacher-only wiring + never-overwrite-existing-explanation + no-DB-write guard | yes |
| `verify-home-default-feed.mjs` | Cut ⑥ home-default-feed: buildDefaultFeed (year DESC + paperName tiebreak sort, reuses aggregatePaperResults bucketing, empty-corpus no-throw, real_exam + mock_exam both included); ConciergeDesk feed render gate (empty + true-vacuum only, not loading/results/clarification/error), 8-paper cap + "显示全部 N 套卷" expander, empty-corpus import-guidance copy, feed rows reuse ConciergePaperRow wiring unchanged; STARTER_CHIPS retired for the structured filter row (cut ai-mode-filter-chips C7) with submit(intentOverride) path preserved + submit keeps query after firing (P1 same-face fix; triggerSimilar retired by similar-entrypoints E3 — 配相似 is now a plain deep-link, not a hook action); `.eyebrow` re-scoped off slate inside `.home-mode-ai` only, `:root` untouched | yes |
| `verify-concierge-filters.mjs` | Cut ai-mode-filter-chips: `filters.ts` pure functions — buildFilterOptions (four dimensions/fixed business order for groupType+sourceType/year DESC/region by count DESC, correct counts), applyConciergeFilters (single-dimension, multi-dimension AND, empty filters = full corpus unchanged, impossible AND = `[]` with no throw/no fallback), composition with buildDefaultFeed (filtered feed only matching papers, sort order preserved) | yes |
| `verify-paper-series.mjs` | 找题页特色分类（BUB-570）：对照表 paperId 不重复、格式对，每项有判断规则和图标；按系列筛选；新卷建议的反例和 322 份线上卷名回放（固定样本，不连生产）；卷名开头「届 / 学年 / 年份段」的年份不去 | yes |
| `verify-genre-truth.mjs` | Historical 273-decision artifact: uniqueness, controlled genre/confidence/rationale and tracked-passage coverage; publisher no-overwrite/NULL-insert guards; real-schema SQLite positive/negative coverage, applied-value and all-row stale-genre regressions. Explicit `--db` requires the reviewed batch as a subset and checks applied values plus all-row residue, without treating newer passages as reviewed. See SQLite verification authority above. | yes |
| `verify-generated-docx-disconnected.mjs` | Ticket 16：公共 UI/客户端/路由无生成 DOCX 与旧 DOCX 转 PDF；真实 API 断言三条退休路由 404，并验证学生/教师 `/print-pdf` 直接返回 Chromium PDF 且不写输出文件 | yes |
| `verify-generated-docx-output-deleted.mjs` | Ticket 17：生成 DOCX renderer、OOXML 打包、输出侧 LibreOffice、DOCX Consumer Contracts 与 compatibility exports 已删除；live canonical consumers/authority schema 只保留 Screen 和 Print/PDF | yes |
| `verify-file-save-as.mjs` | 所有本地下载入口共享“下载 / 另存为…”协议；浏览器实测文件选择器写入、批量文件夹写入、取消不下载、不支持时回退普通下载，并钉住草稿卷/个人空间/生词/听写/卷面导出的另存为入口 | yes |
| `verify-shared-menu-scroll.mjs` | 共用菜单 `shared-ui/Menu.tsx` 的位置和遇到滚动的行为，真浏览器真构件：样式表按最坏顺序加载（App.css、paperBrowsePage.css 排在 menu.css 后面）时面板仍是 `position: fixed`、在视口里、贴着触发键、宽不到 400px，听写「下载」下拉仍是 absolute 且在视口里；每 16ms 一次 0.5px 滚轮（Mac 触控板惯性滚动）时点开的菜单不关；页面 / 滚动容器滚动、改窗口大小后面板仍贴着触发键；触发键整个滚出视口或滚动容器才关；面板里面滚动不关；Esc 关并还焦点、点外面关、一次只开一个照旧 | yes |
| `verify-shared-checkbox-action-bar.mjs` | 共享勾选框和吸底操作条（真浏览器）：半选写进 DOM 且读屏念 mixed、不带字的框点击区 44×44、带字点字能勾、禁用点不动；always 任何宽度吸底、narrow 只在窄屏吸底、底色跟 surface、打印不吸底 | yes |
| `verify-shared-workbench-primitives.mjs` | 草稿卷工作台用的共用构件（BUB-376），真浏览器真构件：Tooltip 第一次 400ms 才出、相邻立刻换不淡入、键盘焦点立刻出、Esc 关；Popover 是非模态 dialog、贴触发键右侧、不锁滚动、Esc 还焦点、菜单开着时 Esc 只关菜单、点外面关、键盘打开无动效；选中框静止不显示、悬停 1px 雾蓝 30%、选中雾蓝 1.5px 不透明线无光圈且只渐变透明度；对象工具条 role=toolbar、只占一个 Tab 停点、←→ Home End 走、菜单里的 Home/End 不被抢、busy 淡出点不了、用 transition 不用 keyframes；菜单项快捷键提示和 aria-keyshortcuts；可排序列表指针拖动让位、键盘拎起挪放、Esc 回原位、Alt+↑↓ 直接移一格且拎起时不另挪、disabled 拖不动且不念成不可用 | yes |
| `verify-draft-shell-primitives.mjs` | 草稿卷第二轮新共享构件（2026-12-10），真浏览器真构件：SidePanel 宽屏钉住（sticky、占一列）、窄了变抽屉（fixed）、抽屉 Esc 收起而钉住的不收、收起键写明收起什么、钉住的关上下一帧就还出那一列；ViewDock 是 toolbar、当前档位 aria-pressed、−/+ 带 aria-keyshortcuts 和缩放比例、到头 aria-disabled 点了不动、写「第 n / N 页」；BottomTabs 是 tablist、只当前项能 Tab 到、←→ Home End 换项且焦点跟着、贴底且每项至少 44 高；ObjectToolbar 操作带 busy 时照样看得见、点得到 | yes |
| `verify-docked-sheet-snaps.mjs` | 共享 DockedSheet 的可选 snaps / onDismiss（草稿卷手机端操作面板，BUB-466），组件级、iPhone 13 触屏：不传时把手还是按钮、点一下 收起→半屏；只给 ['peek'] 时把手不是按钮（aria-hidden）、点了不变档、轻拖 20 弹回不关、拖 160 调 onDismiss、Esc 调 onDismiss、没有收起键；给 ['half','full'] 时点把手只在半屏↔全屏间切；内容比面板长时，半屏、全屏都能用手指划到最后一行 | yes |
| `verify-draft-phone.mjs` | 草稿卷手机端（≤640，BUB-466，iPhone 13 触屏，合成接口）：三个底部标签默认「结构」、没有页轨/操作带/视图条、不横滚、顶栏一行、结构行 ≥56；点行选中升操作面板（在标签上面、按钮 ≥44、首组上移不可点）；下移发新顺序且面板不关；×、拖走取消选中、轻拖不关；移除发 DELETE、不自动选下一组、撤销提示在标签之上；在卷面上看切到卷面、选中框无名字、角上 n / N、适合页宽；卷面上拖 30px 和双击缩放都不选中，单击选中框立刻出、面板过双击窗口才升；撤销、重做在结构概况行（44 高）、顶栏不放；设置有纸型和学生、刷新记住标签；641 宽回电脑骨架；加题（BUB-822）：键 44 高、面板里搜和加不离开草稿卷、Esc 收起焦点回键、「整卷未上线」只写在没上线的卷上且和首页一致；整卷加入草稿卷（BUB-326）：按卷面先后一次请求、没法组卷的点名、再点不重复加、撤销一次移出 | yes |
| `verify-detail-redesign.mjs` | detail-page-redesign (2026-07-15 owner approved spec, 原型 `?detailVariant=paper-peek` 实点通过): source assertions — `QuestionGroupDetailView.tsx` 零 `AnalysisDisclosure` 挂载（负空间①结构性保证）；唯一 `PaperSurface` 挂载钉死只读形态（`lectureFocus={null}` + no-op `onFocusIntent` + `mode="lecture"`）；原型三件（`DetailPaperPeekPrototype.tsx`/`detailPaperPeek.css`/`?detailVariant=` 接线）app/src 下代码零残留（历史说明性注释豁免）；语法填空 facetKey→registry 全命中（对真实 paper-960d0f8d 的 `grammar-fill-analysis-v1.json`，schemaVersion `grammar-fill-analysis-v2`，复用 D1 registry 完备性）；阅读 chips 走 questionType 真值计数 + 缺失「未标注」分支（无 parse 结果时 0 chips，不造假占位）；完形/七选五 chips 一期只显示题数 | yes |
| `verify-reading-analysis-retire.mjs` | Also rejects any `groupChrome` reference in the live PaperSurface (merged solo-surface guard); reading-analysis-retire (2026-07-16): 孤儿支退役证——`features/reading-analysis/` 整目录 + `paper-intelligence/` 内 14 个孤儿文件 + `adapter/`/`evidence/` 目录 + 两个 route 文件 + `app/public/reports/paper-intelligence/` 静态镜像全部不存在；`App.tsx`/`main.tsx` 源码零 `paper-intelligence` 路由挂载分支；存活面（`PaperBrowsePage.tsx` 仍 import `paperIntelligence.css` + evidence 动线两文件、7 个活 `*Adapter.ts` 的 `PaperSurfaceData` import 指向新落点 `paperIntelligenceTypes.ts`，tsc 全量证实际可解析）；`main.tsx` 静态自愈改写断言（行为证据见同刀 DP-2） | yes |
| `verify-r2-trap-audit.mjs` | r2-trap-audit (2026-07-16): 干扰项机审+摘牌——`trap-audit-lib.mjs`（scan/apply 共用判据）对全库 33 卷 `latest/analyses/reading-choice-analysis-v1.json` 的 1395 条 trap 实时重扫，逐条与已提交 `docs/cuts/r2-trap-audit/scan-findings.json` 比对（复算一致）+ 报告总数比对；自动摘牌批（rogueType/labelExplanationContradiction/structuralIncompleteness）在真实语料上逐条核 suspension.level/reason 合法且与 finding 一致，evidenceFieldLeak 桶确未被摘牌；零 rogueType 漏摘（`primaryType` 本身从不改写）；`versions/` 零触碰；`buildPaperAssetSurfaceModel`（真模块，自建 fixture）badge/row/控制组三态行为断言 + 对真实语料里唯一 rogueType/badge 记录（`paper-2023-i` q-2023-i-025/B）二次实证；`loadGroupAnalysisTexts`（真模块，临时磁盘 fixture）row 摘项排除、badge/未摘项照留 | yes |

## Core data and import

| Script | Scope | Runs in CI? |
| --- | --- | --- |
| `import-pipeline/analyzed-package.mjs` | Offline producer/worker entrypoint: `validate` runs strict archive/content/Canonical/analysis replay; `export` requires one exact sealed Review revision and emits/rechecks normalized directory or ZIP; `kit` snapshots the real prompt/schema/style/taxonomy/type contracts. No OCR/AI fallback | no |
| `verify-paper-asset-v1.mjs` | `paper-asset-v1` fixture and source-faithfulness contract | yes |
| `verify-paper-browser-contracts.mjs` | Browser contract projection, full app bundle isolation, and six authority mutation checks on Vite API and CLI | yes |
| `verify-paper-canonical-foundation.mjs` | Canonical Foundation A: digest-closed authority, immutable Source Capture and exact ledger, complete-only compiler/Plan/Group envelope, rich-content, projection, and all four blocked dispositions | yes |
| `verify-paper-canonical-publication.mjs` | Canonical Foundation A: immutable Publication seal/load, byte-pinned historical v13 reload through the real filesystem store and Consumption loader, whole-family Consumer Contract selection, corruption closure, retry identity, and pre/post-commit recovery | yes |
| `verify-publication-reuse.mjs` | 一次发布里同样的内容只整套核一遍 (BUB-755)：核过一遍之后某样文件又坏了，却沿用上次结论放行，或报的错和整套核对不一样 | yes |
| `verify-content-reuse.mjs` | 备一份卷、定稿一份卷时完全相同的内容只算一遍 (BUB-768、BUB-767)：算过一遍之后录音、原卷、答案图、底稿或选项又变了，却沿用上次的结论，或报的错和从头算不一样；或者备卷进程和定稿进程以外的地方打开了它 | yes |
| `verify-publish-queue.mjs` | 服务器自己排队发卷 (BUB-755)，配真的发布服务：网站进程在动手前、正在发、发完没记下时被强杀，或部署让路时，漏发、重发或不接着发；连着 3 份发的时候进程都没了还往下发；发布进程自己重算排版程序的版本号（每份多读约 800 MB） | yes |
| `verify-change-sheet-queue.mjs` | 服务器收改动单、自己备卷、定稿、发布 (BUB-767)，配真的备卷进程、定稿和发布服务：开关没开也收；同一张单做两遍；备到一半、登记到一半或排队前网站进程被杀后漏做、重做或留下半截的一版；备卷和发布同时跑；单子套不上还发 | yes |
| `verify-paper-canonical-import-admission.mjs` | Ticket 18 public new-import latch: compile-first canonical-only admission, four blocked dispositions with byte-identical store state, in-memory/staged/committed Consumer Contract validation, and exact reload | yes |
| `verify-paper-canonical-registered-confirmation-admission.mjs` | Rejects unregistered or proof-mutated historical confirmation authorities before publication and proves v41/v42/v37 recovery remains atomic | yes |
| `verify-paper-canonical-import-recovery.mjs` | Ticket 19 public canonical import recovery: byte-exact pre-commit restoration, committed-target restart recovery, idempotent retry, digest-identity conflict rejection, strict stale/corrupt load failure, and validated whole-Publication rollback without legacy or generated-DOCX fallback | yes |
| `verify-paper-group-ownership.mjs` | Real SQLite and asset fixtures for registered group ownership, visibility, publication journals, bank snapshots, and bounded reads | yes |
| `verify-universal-nck1-publish.mjs` | Universal NCK1 analysis and Seven Choices role closure: nine staged analysis bytes bind immutable Review and five authenticated sidecars; incomplete/question/blank/answer/role joins fail closed; source-bound title/body roles remain identical across Review, publication, Screen, Student/Teacher Print HTML, and Chromium PDF; shared DB/version/latest/Canonical commit rolls back and recovers without mixed assets | yes |
| `verify-universal-nck1-publish-analyses.mjs` | CI part of `verify-universal-nck1-publish.mjs`: public teaching analyses, historical authority replay, header title publication and waveform retirement | yes |
| `verify-universal-nck1-publish-fixtures.mjs` | CI part of `verify-universal-nck1-publish.mjs`: top-level publication fixtures (historical audio, Screen right rail, public-only, native replay, legacy, happy path, pre-commit) | yes |
| `verify-universal-nck1-publish-publication.mjs` | CI part of `verify-universal-nck1-publish.mjs`: source-reference publication, Owner HTTP/browser promotion, CLI promotion and hydration | yes |
| `verify-promotion-worker.mjs` | Independent bounded promotion supervisor/executor: durable receipts, cache invalidation, exact replay, host-slot exclusion, same-lease retained native-group admission, and named independent exit/forged/truncated/out-of-order/native deadline/RSS/OOM failures with exact durable reasons and process-group death before cleanup | yes |
| `verify-promotion-worker-pre.mjs` | CI part of `verify-promotion-worker.mjs`: everything before the fault matrix (receipts, cache invalidation, exact replay, slot exclusion, native-group admission, process-exit sampling, migrations) | yes |
| `verify-promotion-worker-faults-1.mjs` | CI part of `verify-promotion-worker.mjs`: fault-matrix slice 1 of 6 (trials 1, 7, 13, …) from the seed DB and seed-time files snapshot; fails if the slice selects no trial | yes |
| `verify-promotion-worker-faults-2.mjs` | Fault-matrix slice 2 of 6, as above | yes |
| `verify-promotion-worker-faults-3.mjs` | Fault-matrix slice 3 of 6, as above | yes |
| `verify-promotion-worker-faults-4.mjs` | Fault-matrix slice 4 of 6, as above | yes |
| `verify-promotion-worker-faults-5.mjs` | Fault-matrix slice 5 of 6, as above | yes |
| `verify-promotion-worker-faults-6.mjs` | Fault-matrix slice 6 of 6, as above | yes |
| `verify-paper-header-title.mjs` | Subject-free first-page title: suffix/bracket/adjacent-grade rules and lexical counterexamples; opt-in only via import config; Publication `paperHeader` binding rejects invalid, digest-recomputed or compatibility-asset injected titles; historical papers keep their title | yes |
| `verify-paper-cover-name.mjs` | 卷头卷名（BUB-524）：真题只印「英 语」，非真题一行卷名 18→15pt、先轻删、再用 Owner 过目的对照表（按 paperId，原卷名对不上就报错）；对照表每条都放得下且必要；真实字体在 Chromium 里排成一行且宽度与字宽表一致；导题送审对放不下的卷名给不阻塞提示 | yes |
| `verify-nck1-analyzed-package-candidate.mjs` | Trusted NCK1 analyzed-package import: candidate keeps its historical authority distinct from the current raw-materialization authority; analysis-member changes invalidate confirmation; unrelated JSON pointers and fake MP3 bytes are rejected | yes |
| `verify-scoped-publication.mjs` | Rejects missing Owner grants, cross-paper capabilities, expired/revoked or replaced approvals, concurrent revoke/redeem overwrites, lost-response renewal and implicit publication retries; preserves exact v2/v3 public identity and reloadable two-step confirmation | yes |
| `verify-agent-soft-publish.mjs` | Import-account soft publication (BUB-379): only import_agent sessions, staff only, exact latest Candidate, idempotent; a public paper is refused; the Owner-only pending-publication endpoint reports a newer Candidate and the Owner promotes it; the shipping token refuses a staff-only approval. A failure means an Agent could publish public or a staff approval could ship public. | yes |
| `verify-soft-publication-reads.mjs` | Soft-publication read gate over real HTTP (BUB-565): a staff-only paper stays hidden from members and agent tokens in discovery, search, canonical reads, drafts, saved PDFs, assets and audio, a dictionary example from it shows its sentence and source label but no id, title or locator (BUB-479, intended), the import account can upload its 省流量 rendition but still not open it (BUB-667), a role change during a PDF render stops the save, and paper-browse opens the bank once per request and closes it before remote file I/O. A failure means a member could open or identify soft-published content, or a request holds or repeats bank connections. | yes |
| `verify-listening-audio-intake.mjs` | Rejects undecodable MP3, reversed-conversation false matches (including digest-valid old receipts), missing ASR, unsafe review, and changed audio bytes; synthetic fixtures do not measure real ASR accuracy | yes |
| `verify-listening-signal.mjs` | Exercises real signal-only encode/decode and segmentation CLI; catches missed short repeats, substituted audio false matches, nondeterministic warning bindings, invalid segment bounds, changed playback bytes, and stale or wrongly retired staging blockers; preserves raw diagnostics and unverified candidate status without ASR or semantic approval | yes |
| `verify-listening-audio-serving.mjs` | Exercises real HTTP 200/206/416 and HEAD, byte bounds, private-artifact denial, traversal/symlink containment, and historical JSON fallback; API authentication is independently covered by `verify-auth-gate.mjs` | yes |
| `verify-listening-stored-playback-stream.mjs` | New-storage playback is served by byte range from the blob store (local and R2): byte-exact Range/HEAD/416, whole-blob sha256 proven once per stored identity and again after the file changes, corrupt blobs fail closed; `--bench` compares 50 classroom clients against the old whole-read path (B1) | yes |
| `verify-published-products-storage.mjs` | Rejects unbound or missing four-product storage/source references, invalid actual PDF pages, corruption and ambiguous CAS writes; proves disposable Review/publication, exact SHA/length readback, and export GET/HEAD parity without remote R2 | yes |
| `verify-companion-analysis-export.mjs` | Rejects companion-analysis export drift in authoritative answer joins, two-column A4 publisher layout, complete Reading distractor explanations, source translations, selected long-sentence analysis, sparse exact-source underlines, and student-facing omission of internal metadata or workflow prose | yes |
| `verify-companion-analysis-snapshots.mjs` | Rejects any unannounced change to the teacher-analysis HTML: every in-repo paper fixture with analyses is rebuilt and compared by digest with `test-fixtures/companion-analysis-snapshots.json`; an intended layout change re-pins with `--update` | yes |
| `verify-nck1-docx-materialization-producer.mjs` | Rejects NCK1 DOCX parsing drift across nine groups, 45 source-backed answers including glued labels, one-to-one paragraph locators, semantic tables, fail-closed exceptions, and digest-bound non-overwriting resume | yes |
| `verify-nck1-pdf-materialization-producer.mjs` | Runs a synthetic text-layer question/answer PDF pair through the public Universal CLI; proves nine groups, 45 source-backed answers, replayable page regions, one border-confirmed semantic table, answer-explanation exclusion, and fail-closed image-only, incomplete, embedded-raster, multi-column, overlap, unbordered side-by-side, and ambiguous source shapes | yes |
| `verify-nck1-answer-source-shapes.mjs` | Proves DOCX/PDF detailed answers, key-only answers, and one-file question-plus-answer sources converge on the same 45 authoritative values; excludes source explanations/model essays and rejects missing, duplicate, or ambiguous answer boundaries through Candidate preview and the Universal CLI | yes |
| `materialization-paragraph-joins.test.mjs` | Catches cross-page paragraph joins accepting stale or forged digest-bound plans, nonadjacent or wrongly owned fragments, altered OCR text/observations or visuals; preserves sealed inputs, legacy closed schemas and v8 writing/presentation support | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `materialization-paragraph-joins-redo.test.mjs` | Catches paragraph-join redo losing sealed OCR/producer receipts or archives, stale/Candidate guards writing before rejection, and old authored summary parts or metadata surviving unchanged IDs and being rebound to new digests; real request/split/finish must stop for fresh summaries while ordinary redo retains reuse | yes, via `verify-nck1-answer-source-shapes.mjs` |
| `materialization-paragraph-joins-public.test.mjs` | Catches public scanned-PDF import/compile/live admission losing original inline IDs/emphasis or either source fragment, accepting tampered joins, or admitting the relation through an older authority | yes, registered next to `verify-nck1-ocr-source-evidence.mjs` |
| `verify-nck1-reading-figure-options.mjs` | Rejects missing, duplicate, mixed-mode and altered Reading A–D images through Canonical/Review, Screen and Student/Teacher Print/PDF; pictures not listed A to D in one phone column, and phone tables that break words, shrink pictures or widen the page (BUB-696); words cut in half in an A4-wide table on the page or in the PDF, and a table of over-long words growing past its column (BUB-697); optional `EQB_SHENZHEN_QUESTION_PDF` replays original Q33 images and rejects wrong source/crop/order and fabricated label measurements, without claiming full-paper import | yes |
| `verify-nck1-ocr-source-evidence.mjs` | Runs a synthetic scanned-PDF question/answer pair through immutable page-raster evidence, fixed OCR observations, explicit confirmation, the shared ordered-item parser, and the public stage/confirm/materialize CLI; rejects low confidence, ambiguous order, missing pages, unclassified visuals, raster drift, and stale confirmation | yes |
| `nck1ListeningBroadcast.test.mjs` | Catches wrapped listening section broadcasts being misread as dialogue, standalone 英语试卷 analysis titles leaking into Text 10, and unproven independent tail paragraphs being published as speech; requires exact ordered markers and whole-paragraph titles, preserves answer sources, and keeps ambiguous tails for author review | yes |
| `nck1FigureOptions.test.mjs` | Catches labelled A–D figure options failing to bind, and stem/option boundary errors that drop stem continuation lines or merge unspaced option labels into the stem; incomplete structures keep their ambiguity | yes |
| `ocrPageRasterCache.test.mjs` | BUB-745: catches the shared page-raster cache being read where the setting is absent (a server would then trust a digest it did not draw), a damaged, foreign or half-written file being believed, or a folder that cannot be written stopping an import |
| `carriedFiles.test.mjs` | BUB-663：捕获新一版悄悄少了上一版有的讲评、摘要、检索元数据或复核记录仍被收下，或检索元数据不合格时没说清是哪个题组、哪个字段 | yes |
| `paragraphJoinReview.test.mjs` | Catches a paragraph-join review overlay (ADR-0031) accepting a non-body, non-adjacent, already-joined or out-of-order fragment, content left between the halves, or a stale materialization/OCR binding, and a join that loses inlines, separators or source refs | yes |
| `writingGivensReview.test.mjs` | Catches writing-box text the prompt does not settle (ADR-0032): a recipient, title or writer the prompt does not name, a task that is no letter, a notice without a promise, hand-typed text, a stale materialization binding, or a box that already has givens | yes |
| `publisherGroupType.test.mjs` | Catches a paper group type (such as 短文改错 errorCorrection) mapping to a value the bank `question_groups.group_type` CHECK rejects, which failed a whole publication mid-transaction; every importer type must map to an allowed value | yes |
| `derive-option-figures.test.mjs` | Catches derived option crops staying on unsupported v2, overlapping or missing crops, and crop derivation clearing unresolved stem/option ambiguity | yes |
| `ocr-semantic-tables.test.mjs` | Catches semantic table regions failing containment by a few pixels, while rejecting fits beyond 5px or fits that use words bound to other tables | yes |
| `verify-universal-nck1-image-source-bundle.mjs` | Runs an anonymous ordered PNG/JPEG/WebP question-and-answer bundle through exact page replay, OCR confirmation, nine-group/45-answer Materialization, Canonical build, real Screen, Student/Teacher Print and PDF; rejects page gaps, duplicates, unsupported media and digest drift | yes |
| `verify-universal-nck1-source-only-intake.mjs` | Captures synthetic question-only DOCX, PDF and ordered image pages into digest-closed gitignored records; proves original bytes, page order and source metadata replay without answer or Canonical fields | yes |
| `verify-universal-nck1-source-only-boundaries.mjs` | Proves awaiting-answer records cannot materialize, build, upload to Review or publish; rejects question drift, mismatched binding and duplicate attachment, then creates a new complete PDF/image source set without rewriting the old capture | yes |
| `verify-paragraph-summaries-v1.mjs` | Rejects stale bindings, foreign/misassociated/duplicate/missing paragraph summaries, ambiguous continuation material, blank summary text, and listening-supplement reuse while preserving the public-paper intake profile | yes |
| `verify-public-search-metadata-v1.mjs` | Exercises complete-source request and CLI preparation, strict authored-field rejection, deterministic finalization, taxonomy/facet/identity coverage and source bindings without teaching analyses; rejects forged derived fields and dropped blank/option context | yes |
| `verify-public-paper-review-consumer.mjs` | Rejects public-paper Owner Review drift that loses source/summary pairing, Screen paragraph location, or narrowed approval scope, while preserving the existing analyzed-paper review UI | yes |
| `verify-import-review-ocr-confirmation.mjs` | Uses authenticated `/ops/` browser actions to edit OCR text/order/classification and submit exact source/evidence-bound confirmation; rejects stale confirmation, unsupported content and every Candidate/approval/shipping seam on a pre-Canonical OCR revision; the Agent's page lists the corrections that the status answer leaves out (BUB-554) | yes |
| `ocr-generation.test.mjs` | Catches explicit OCR generation accepting a stale base at registration or finalize, source/evidence/plan drift or any Candidate; preserves legacy digest bytes, old receipts and downstream archives, and blocks upload replay after UNKNOWN | yes |
| `verify-cove-scene.mjs` | 小海湾花田：每类事一株、同一天只添一次肥、满 15/31 天撒种、一轮里花不重样；碰巧才有的两株看见时已经长好、不动别的花，白鲁冰花只从鲁冰花自己撒的种子里来；改名单顺序让老用户的花换种；名单上的花没有画法；种子随机数不稳定；海湾物件和品牌定稿不一致 | yes |
| `sealed-ocr-resume.test.mjs` | Catches ordinary fast resume uploading over an existing or ambiguous remote OCR when local receipts are missing; requires exact approved remote and installed digests for reuse, and explicit remote absence for initial upload | yes |
| `verify-import-review-ocr-worker.mjs` | Compares synchronous and worker OCR proofreading receipts through the authenticated POST with a cold projection cache; concurrently probes HTTP health and event-loop delay below 1s. `--sync-baseline` must fail the responsiveness assertion. Registered in Full only, outside the bounded import-paper pack | yes |
| `verify-import-review-media-derivation.mjs` | Rejects source/candidate digest, dimension, deterministic-recipe or prior-Owner-receipt drift; proves latent AI stays out of publication and one selected rendition plus layout intent reaches real Screen, Student/Teacher Print, Chromium PDF and authenticated media Review endpoints | yes |
| `verify-import-environment-preflight.mjs` | Fails before import work when magick, ffmpeg, soffice, PDF raster/text/image-inventory tools, unzip, or macOS magick/ffmpeg dynamic-link health is unavailable | yes |
| `verify-import-review-target.mjs` | Executes the Review CLI with fake fetch; missing import-origin binding or a login-environment host/port mismatch must send zero requests, while exact binding succeeds with redirects forbidden | yes |
| `verify-nck1-source-materialization.mjs` | Rejects incomplete nine-slot/45-answer Source Materialization, invalid source coverage/listening/writing boundaries, misplaced blanks, unresolved media, or digest instability | yes |
| `verify-nck1-writing-notice-numbering.mjs` | Proves the full producer→validator→adapter pipeline accepts all four NCK1 writing-notice numbering styles (ASCII digits, Chinese numerals, full-width digits, circled digits) and that `wordCountRuling.target` is 80; includes a regression guard confirming raw-text detection yields `blockCount: 1` (the bug) while NFKC-normalized detection yields `blockCount: 3` (the fix) | yes |
| `verify-nck1-pdf-crop-recipe-replay.mjs` | Rejects PNG tIME/date:* metadata drift across delayed pdf_crop replays, preserves original pixels/color/density, and rejects changed page/region/density recipes; runs in Paper and import-paper packs | yes |
| `verify-paper-canonical-nck1-materialization-candidate.mjs` | Proves Source Materialization derives one digest-bound Candidate with strict DOCX paragraph fidelity, source locators, media extraction, source-bound Reading/Seven Choices title roles, Teacher Confirmation, immutable prior authority resolution, and fail-closed admission | yes |
| `verify-import-paper-routing.mjs` | Keeps one-paper materialization changes on the narrow import-paper pack while mixed, shared producer, and unknown changes fail closed to all | yes |
| `verify-production-canonical-publication-backfill.mjs` | Reproduces an empty production publication index, then proves the accepted 4+29 store merge restores 33/33 Screen and Print/PDF consumption, is idempotent, preserves bank row counts, and leaves existing latest paper assets byte-identical | yes |
| `verify-paper-canonical-import-pilot-fixes.mjs` | Ticket 20 focused review closure: no synthetic ready semantics or default answers at the public compiler seam; complete source-bound inactive Listening; structured Reading table lineage; exact Profile/Plan order; and strict PaperBrowse rejection of Plan-external active groups | yes |
| `verify-paper-canonical-import-pilot.mjs` | Historical Ticket 20 macOS visual pilot; retained for explicit reproduction, not a default gate. Current family-specific rendered-behavior and publication/recovery verifiers remain in Full | explicit only |
| `verify-paper-canonical-docx-source-adapter.mjs` | Ticket 25 trusted DOCX seam: versioned v37 candidate authority, immutable-byte Import Candidate derivation, deterministic diagnostics/source spans, exact candidate/source-bound Teacher Confirmation, no caller-authored groups/questions/answers/profile semantics, inactive non-rendered `not_supplied` Listening with zero Groups, and non-DOCX `paper-2026-i` fail-closed proof without publication | yes |
| `verify-paper-canonical-trusted-docx-request.mjs` | Format ① trusted-DOCX producer: NCK1 identity (national 一卷 / 浙江 1 月), byte-reproducible `canonical-import-request.json` that `loadCanonicalImportRequest` can load, and Teacher-Confirmed publication into `latest/` without a missing-request publish | yes |
| `verify-paper-canonical-docx-pair-request.mjs` | Format ③ DOCX-pair producer: owner-asserted paperId wins, mock titles never become `paper-YYYY-i` / `paper-zj-YYYY-jan`, reserved exam ids are rejected, and Teacher-Confirmed pair admission writes isolated `latest/` | yes |
| `verify-nck1-new-paper-locks.mjs` | NCK1 new-paper locks: Format ③ rejects glued word-count or incomplete Application Writing chrome/ReviewCard publication, while Format ② keeps Shenzhen Reading A as `framed_columns` and keeps Reading D/Application out of that block kind | yes |
| `verify-paper-canonical-legacy-source-capture-adapter.mjs` | Prevents the frozen legacy corpus from bypassing immutable source capture, exact group accounting, or deterministic candidate identity | yes |
| `verify-paper-canonical-legacy-opaque-application.mjs` | Prevents opaque legacy Application Writing evidence from inventing structured semantics while preserving its source-bound public payload | yes |
| `verify-paper-canonical-legacy-opaque-continuation.mjs` | Prevents opaque legacy Continuation Writing evidence from inventing starter/material structure while preserving its source-bound public payload | yes |
| `verify-paper-canonical-legacy-opaque-writing-rendered-behavior.mjs` | Proves both legacy opaque writing families render through shared Screen/Print consumers without semantic reconstruction or teacher leakage | yes |
| `verify-paper-canonical-import-pilot-qa-server.mjs` | Historical Ticket 20 HEAD-scoped artifact-server/seal reproduction, including macOS-only pilot cleanup. Default plans and results no longer depend on old scratch, HEAD, seals or ledgers | explicit only |
| `verify-paper-canonical-cloze-grammar-publication.mjs` | Hash-bound real Cloze/Grammar Fill reference evidence through compile, atomic Publication, reopen, whole-family loader, projection, and family-specific fail-closed cases | yes |
| `verify-paper-canonical-cloze-grammar-consumption.mjs` | Ticket 05 whole-paper Cloze/Grammar consumption across actual Screen payload and Print HTML/PDF source; shared semantic/A–D placement signatures, student/teacher isolation, alignment regression, and hard failure for partial or unavailable canonical selections | yes |
| `verify-paper-canonical-seven-choices-publication.mjs` | Ticket 06 hash-bound real Seven Choices evidence through compile, atomic Publication, reopen, whole-family loader, projection, and malformed bank or pair fail-closed cases | yes |
| `verify-paper-canonical-seven-choices-rendered-behavior.mjs` | Ticket 07 one shared A–G bank across actual PaperSurface and Print/PDF artifacts; five pair anchors, seven option anchors, cross-mode signatures, and retained repeated-bank regressions | yes |
| `verify-paper-canonical-reading-publication.mjs` | Ticket 08 canonical-only and hash-bound real Reading evidence through compile, atomic Publication, reopen, whole-family loader, shared projection, native tables, PDF page-region transcription lineage, and exact fail-closed dispositions | yes |
| `verify-paper-canonical-reading-rendered-behavior.mjs` | Ticket 09 canonical Reading semantics across actual PaperSurface and Print/PDF artifacts; ordered prose/title/table/Figure identities, answers, and shared A–D placement signatures | yes |
| `verify-paper-canonical-framed-columns.mjs` | Reading `framed_columns` contract: exactly two columns, paragraph/table-only children, valid per-column heading identity, shared projection parity, and fail-closed figure/nesting/question/shape cases, including the Shenzhen Reading A typed-block producer | yes |
| `verify-paper-canonical-framed-columns-rendered.mjs` | Shared `framed_columns` Screen/Print/PDF rendering: two hairline columns, true paragraph/table content, explicit heading styling, atomic print placement, and cross-surface semantic parity without raw figure-marker fallback | yes |
| `verify-paper-canonical-application-writing-publication.mjs` | Ticket 10 canonical-only and hash-bound real Application Writing evidence through compile, Publication, reopen, whole-family loader, projection, closed prompt/word-ruling/Given Skeleton/response semantics, and exact fail-closed dispositions | yes |
| `verify-paper-canonical-continuation-writing-publication.mjs` | Ticket 12 hash-bound real Continuation Writing evidence through compile, Publication, reopen, whole-family loader, projection, exact two-starter and Profile-compatible plot-led zero-starter contracts, fail-closed pollution/profile/boundary/ruling cases, and supplement independence | yes |
| `verify-paper-canonical-listening-inactive-closure.mjs` | Ticket 14 hash-bound real `paper-2026-i` listening questions/answers/transcript/source inventory through compile, Publication, reopen, and all three shared loaders; exact 5+15 A–C/answer/ten-segment/timing/no-audio closure, zero listening Groups, and fail-closed missing/unsupported/conflict/ambiguous/reference cases | yes |
| `verify-paper-canonical-listening-zero-occurrence.mjs` | Ticket 15 complete inactive listening Plan closure with zero current-surface occurrence across whole-paper PaperSurface plain/lecture and student/teacher Print HTML plus actual PDF | yes |
| `verify-paper-canonical-listening-first-section-playback-slot-gating.mjs` | Gates the materialization-level `section1_playback` ("仅读一遍") timing marker to the `listening.short-dialogue` occurrence only; the `listening.long-form` occurrence and its `projectedOccurrenceDigests` entry must not carry the section-1-only `firstSectionPlayback` field, and the short-dialogue occurrence/digest must still reflect the marker | yes |
| `verify-paper-canonical-continuation-writing-rendered-behavior.mjs` | Ticket 13 canonical Continuation Writing across authenticated Screen and Print/PDF artifacts; exact NCK1 one-part/two-section 40/15/25-point Profile chrome with source-digest-bound instruction admission and Transformation Record replay, exact NCK1/Zhejiang instruction placement/ref closure, schema descriptor/`$id` parity, complete Zhejiang v4 source-backed Application + Continuation hierarchy/material, identical two/zero-starter semantic and occurrence signatures, unique response regions, poisoned legacy/Analysis/supplement rejection, invalid order/declaration rejection, and three-entry fail-closed proof | yes |
| `verify-paper-canonical-application-writing-rendered-behavior.mjs` | Ticket 11 canonical Application Writing across actual PaperBrowse/PaperSurface and Print/PDF artifacts; present/absent/full fixed-part variants, one response identity, student/teacher supplement isolation, and poisoned-legacy rejection | yes |
| `verify-paper-canonical-abcd-layout.mjs` | Shared renderer-only A–D whole-set selector: digest-closed primary/fallback fonts and shaping metrics, integer-twip 4/2/1 fallback, hard-break and overflow closure, hash-bound accepted-reference 4/1/2 measurements, the exact 33-paper/1035-set 641/330/64 corpus census, 15-row hash-bound Cloze proof, cross-renderer placement signatures, and canonical-semantic immutability. The stable suite runs the deterministic seam; `--actual-artifacts` additionally verifies full option content in browser and real PDF within the 1pt/0.5pt gates and fails when the host lacks the pinned font closure. | yes |
| `verify-paper-font-advance-table.mjs` | The browser's compact A–D advance table (default width plus exceptions, ~8 KB) equals the full `termes-source-han-metrics-v1.json` for all 31,540 glyphs and for unknown characters; the precomputed `fontMetricsDigest` is the real digest; no browser-reachable code imports the full table or the server-only `abcdFontClosure.mjs`. `--write` regenerates the table. | yes |
| `verify-paper-normalization-cloze.mjs` | Ticket 01 pure `normalizePaperGroup` cloze compiler: real `paper-2026-i` identity/prose/options/source-map/fingerprint facts, numeric-only stem conditions, immutability/determinism, optional blank records, and structured fail-closed malformed-marker matrix | yes |
| `verify-paper-normalization-grammar-fill.mjs` | Ticket 04 pure `normalizePaperGroup` grammarFill compiler: real `paper-2026-i` embedded-marker and `paper-960d0f8d` label-marker dialects, canonical hint merge, identity/source-map/fingerprint/digest stability, protected prose numbers, input immutability, and structured fail-closed malformed/ambiguous marker matrix | yes |
| `verify-paper-normalization-cloze-surface.mjs` | Ticket 02 public canonical cloze adapter + SSR PaperSurface: real `paper-2026-i` TextMap/semantic-node identity, no raw marker or duplicate slot number, compatibility fail-closed fallback diagnostics, and shared blank ruling | yes |
| `verify-paper-normalization-cloze-analysis.mjs` | Ticket 03 public cloze analysis model + SSR PaperSurface: real `paper-2026-i` canonical plain/analysis digest parity, all 15 blank-to-question anchors, fail-loud analysis/evidence anchors, TextMap range validity, active evidence paint, and lecture focus lifecycle stability | yes |
| `verify-paper-normalization-grammar-fill-surface.mjs` | Ticket 05 public canonical grammarFill adapter + plain/analysis PaperSurface: both real proof dialects, semantic DOM/hint/null-hint behavior, digest parity, blank focus/evidence ranges, protected prose, and explicit compatibility fallback diagnostics | yes |
| `import-pipeline/verify-source-doc-types.mjs` | DOCX/PDF source-input admission and magic-byte validation through the public paper-import validator | yes |
| `verify-import-ops.mjs` | 导题 Agent 八态 preflight（本地 Source/Materialization/收据 + Review 当前 revision）、自动触发 skill、不可变 revision / 陈旧认可恢复、ready_to_ship / shipped / ship_failed、只读无生产按钮，以及无当前上线授权时拒绝 push | yes |
| `verify-source-intake.mjs` | Rejects source-ledger auth, upload-integrity, immutable-revision, claim-lease, initialization-receipt, or handoff regressions through the real Owner and Agent HTTP seams plus the official source-intake CLI | yes |
| `verify-source-intake-frontend.mjs` | Renders synthetic queued, Orb-created, claimed, failed, Owner-needed, and handed-off rows; proves Amp thread links, Paper ID/command copy controls, non-flashing background refresh, and active-only polling | yes |
| `verify-source-intake-webhook.mjs` | Rejects wakeup-plugin payload, HMAC, feature-gate, runner-routing, or fixed-prompt drift without activating the plugin or creating an Amp thread | yes |
| `verify-nck1-analysis-agent-plugin.mjs` | Pins the one-group analysis worker to GPT-5.6 Sol medium with no tools, proves one-shot child isolation and provenance envelopes, and rejects whole-paper, mismatched-group, oversized, or non-JSON boundaries without calling a real model | yes |
| `verify-import-review-source-pairing.mjs` | 匿名 PDF 原卷局部与真实 Screen 的精确配对：revision-bound source crop、digest/locator fail-closed、表格/媒体定位、Print 切换保留以及 source issue 刷新回放 | yes |
| `verify-import-pagination-qa.mjs` | Rejects stale pagination identity, invalid edition/slots/geometry, non-exact explicit targets, and missing/tampered version-bound plans; checks single-render replay and legacy automatic fallback | yes |
| `verify-student-product-pdf.mjs` | Rejects premature small-font fallback, lost valid fits after overflow, unrestored writing boxes, ceiling violations and replay diagnostic drift; measures caption/table typography and option reflow in Chromium | yes |
| `verify-paper-open-validation.mjs` | Bench network-weighted dependency paths, complete paper groups, business-request windows, and text-based font faces | yes |
| `verify-paper-font-request-race.mjs` | Font request identity and retry sharing after delayed cleanup | yes |
| `verify-paper-font-assets.mjs` | Pinned paper font checksums and actual glyph providers on Screen, Print HTML and PDF; the headless renderer loads the six faces by URL from verified bytes, returns standalone embedded HTML, and fails closed on a broken font URL, an undeclared or missing face, or a stalled font request; characters shared by the published papers (BUB-577 census) need no fallback file, within a byte budget for the files every paper loads | yes |
| `verify-paper-font-subset.mjs` | Per-paper font subsets (BUB-375) change nothing: real papers rendered with full faces and with subsets give the same page count, paginated DOM, text line boxes, PDF words and boxes and standalone HTML layout; characters no face has fall back the same way, and text the collector cannot see makes the render reload with full faces (`--full`, `--all` for more papers) | yes |
| `verify-import-pagination-ui.mjs` | Real browser checks exact student PDF8/10 URLs, source-specific edition availability, revision/edition/page feedback, natural compatibility, metadata failure and narrow toolbar layout | yes |
| `verify-publication-outcome-notices.mjs` | BUB-630: real whole-paper page, fake API. Promote, withdraw and rollback notices across lost, broken, 5xx, unknown and refused replies: only a definite refusal may say the public version is unchanged or offer a retry. Optional argument: screenshot directory | yes |
| `verify-create-once-ui.mjs` | BUB-630: real pages, fake API that honours the request id. Seven create actions, each with the reply lost once (resent by itself) and twice (clicked again): the server ends up with exactly one. `BASELINE_REF=<commit>` runs the older front end | yes |
| `verify-copybook-autosave-ui.mjs` | BUB-630: real copybook editor and list, pages really closed, fake API that honours revisions and request ids. Leaving, refreshing, closing offline (saved and new copybooks), lost replies, a body too large to send on close, changes made elsewhere, another user, sign-out, full local storage, deletion: nothing is lost, doubled or wrongly reported. `BASELINE_REF=<commit>` runs the older front end; `SHOTS=<directory>` saves screenshots; an argument picks cases by name | yes |
| `verify-copybook-header-browser.mjs` | BUB-641: copybook sheets printed the way the server prints them, with a 60-character title and three long paper names. Fails when the ellipsis cuts the weekly date and its two fill-in lines or the answer page's 「· 答案」, when the title runs into 班级/姓名, or when the page number wraps. | yes |
| `verify-docx-source-media-input.mjs` | Ticket 17：由真实 FODT 经 LibreOffice 生成 DOCX，在 document.xml 与 header1.xml 放置真实形状；经 public publisher 走输入侧 LibreOffice PDF、逐形状裁图、digest-bound figures manifest/body 关联，再由真实 Screen 与 Print/PDF consumer 解析；同时覆盖 splitter、ZIP 内嵌位图、不可变 versioned Source Capture 与输入模块不得依赖已删除输出实现 | yes |
| `verify-paper-normalization-grammar-fill-browser.mjs` | Ticket 05 Phase A owner-QA regression: real Chromium renders the actual canonical PaperSurface for both proof assets in plain/lecture states at 1440px and 1004px; measures blank-edge to hint-glyph geometry and computed text-indent for every hinted blank, preserves q56 null-hint word spaces, and rechecks cloze 3.3em / sevenChoices 4.6em | yes (E2E seam) |
| `verify-paper-normalization-import-gate.mjs` | Ticket 06 public import validation/publish gate: all supported groups ready, additive sidecar schema/runtime checks, needs_review zero-write behavior, version/sidecar/DB/latest forced-failure rollback and retry sequencing, byte-stable latest, and stale version/fingerprint consumer rejection | yes |
| `verify-c7-paper-import-contracts.mjs` | C7 schema / offline validator contracts; historical task-path allowlist retired, mixed import/renderer risk is enforced by `verify-import-paper-routing.mjs` and the all-pack/review gate | yes |
| `verify-c7-paper-import-publish.mjs` | C7 publish atomicity and storage protocol | yes |
| `verify-i1-paper-import-analysis.mjs` | I1 owner-only analysis / publish endpoints, provider seam, JSON preview, and C7 package bridge contract | yes |
| `verify-i2-seven-choices-ai-import.mjs` | I2 七选五 AI 导题接入：splitter / analysis / package / route contracts | yes |
| `verify-i3-cloze-ai-import.mjs` | I3 完形填空 AI 导题接入：splitter / package / route contracts | yes |
| `verify-i4-grammar-fill-ai-import.mjs` | I4 语法填空 AI 导题接入：splitter / package / route contracts | yes |
| `verify-i5-writing-ai-import.mjs` | I5 应用文写作 + 读后续写 AI 导题接入：splitter / package / publish path contracts | yes |
| `verify-application-model-answer-prompt.mjs` | 应用文参考范文生产护栏：运行时加载正式 V4 Prompt 并附完整重建题面，staged 合同为 V4 加 V2 封装，保留历史 V3 的单篇范文长度校验 | yes |
| `verify-continuation-analysis-v1.mjs` | 记叙型读后续写历史 V2 合同及 V1 读取兼容（现行 V3 见下列专用检查）：四区 schema / tracked Prompt / provider seam 同形；段序、段二反约束证据、全局约束 ID、原文摘录、条件情绪与开放路线边界受检；退役字段不得回流 | yes |
| `verify-application-analysis-v4.mjs` | 应用文 V4 合同和校验器：五套试写结果全过；D3 每条规则各有一个失败样例并报出字段和规则；schema 不允许 V4 和旧审题卡并存、V4 必须带 modelAnswer 且等于标准版；分阶段投影、回填候选和落盘保留 applicationAnalysis，V2 审题卡路径不变 | yes |
| `verify-continuation-analysis-v3.mjs` | 读后续写 V3 合同和校验器：15 份试写结果全过，第 2 轮两份 beyondStandard 写了 4 条按 D3.9 报错；D3 每条规则各有一个失败样例并报出字段和规则；新人名和直接引语只警告不报错；schema 接受 V3、对象封闭，V1/V2/I19 照旧；分阶段投影、回填候选和落盘保留 V3，modelAnswer 必须等于标准版 | yes |
| `verify-teaching-analysis-style.mjs` | 配套解析讲解力护栏：六类正式 Prompt 运行时只加载一次共享讲解规范，题型专项动作存在，固定 25 题 benchmark 数量正确且全部指向已跟踪原题和解析 | yes |
| `verify-i6-writing-render.mjs` | I6 写作卷面版面还原：从 content.blocks 派生写作页模型（题面外壳归属 / 续写开头句折叠进答题框 / 应用文空框 / 不串味） | yes |
| `verify-i7-application-given.mjs` | I7 应用文给定上下格式解析：末尾纯英文 + 正向信号守卫切给定骨架（信件/标题/无给定/负向守卫/称呼型），情境剔除、夹注不误判 | yes |
| `verify-i8-cloze-analysis.mjs` | I8 完形填空 AI 解析生成：prompt 合约、validate 校验器成功与阻断用例（stub provider）、路由 + 包构建 + 存储接线、磁盘 latest/analyses/cloze-analysis-v1.json 断言 | yes |
| `verify-reading-locate.mjs` | 阅读题定位（BUB-255）：原文分句、校验器的定位规则、定位补全合并只写定位字段不动其他字段 | yes |
| `verify-trap-name-tail.mjs` | 干扰项不印类型名：解释末尾「，属X。」类标签尾巴剥掉、讲清手法或非标签的句子原样保留、校验器给出提示 | yes |
| `verify-i9-cloze-analysis-surface.mjs` | I9 完形填空解析 render 面：adapter 映射 + 多次出现证据 + 空白标记排除 + option-side 标记；panel 必要结构；harness fetch→fallback dispatch；availability 完整性 vs 不完整（blanks 键） | yes |
| `verify-i10-blank-rendering.mjs` | I10 空格渲染：paperBlankPattern 提取（刀⑤ Chunk B 起从 `shared/papersurface/blankPattern.mjs` 提取，PaperSurface.tsx 只 import）+ 行为测试（完形 `__41__` / 七选五 `_____36_____` / 语法填空 2空格变体）；重命名符号存在 + 旧名称不存在；MF-3 已接受误匹配记录 | yes |
| `verify-relay-json-format.mjs` | Chat-completions request body sends response_format json_object on every provider (incl. openai-compatible gpt relay); `thinking` stays native-only | yes |
| `verify-i11-symbol-normalization.mjs` | I11 符号归一 2a：normalizePassageText 纯函数表驱动用例（规则 1 半角化 / 规则 2 标点后空格 / 规则 3 生词括号空格）；mixed seam 边界；C2 空格标记字节完整哨兵；语法填空两阶段 compose 顺序；完整幂等性 | yes |
| `verify-i13-grammar-fill-analysis.mjs` | I13 语法填空 AI 解析生成（第一刀）：prompt + 16 叶 facet 注册表合约；validateGrammarFillShape 成功与所有阻断用例（stub provider）；C1 冻结 4-op 归一化（whether/if✓、worn-for-wore✗、were worn 多词✓）；C2 16 叶成员、父节点拒绝、blank_type 不匹配、role/path 条件约束；C3 evidence 精确子串 + SW-2 空格标记排除（  56   + (wear)）；MF-2 发布后磁盘 analyses/grammar-fill-analysis-v1.json 存在；MF-3 强制发布 guard | yes |
| `verify-i14-grammar-fill-analysis-surface.mjs` | I14 语法填空解析 render 面 + 入口（第二刀）：Step 0 facet 框架注册表漂移守卫（16 key == 服务端 JSON）+ non-finite 形变表；Step 1 GATE-1 空白容差匹配（plain indexOf 失败但容差命中、偏移映射回存储字节、3+空格折叠）+ MF-1 每个 range.sentenceId 存在于 textMap + 多次出现 + 空白标记排除 + 10 空映射 + framework/labelZh 解析 + role/path 仅 non-finite + unknown facetKey/schemaVersion 抛错；Step 2 panel 必要结构；Step 3 harness fetch→fallback dispatch + 各 cloze 触点镜像；Step 4 availability 完整 vs 不完整（blanks 键，语法解析） | yes |
| `verify-i15-grammar-fill-blank-focus.mjs` | I15 语法填空点正文空格聚焦 + 退数字排（第三刀）：blankFocusMode 在 types.d.ts 声明（默认 rail）；rail 两处渲染点被 !blankFocus 门控；grammarFillBlankPattern 必需点号区分（匹配 56._____ / 57._____(absorb)，排除 cloze __41__ / 七选五 _____36_____ / 数字噪声 2026·800g·3-5g·25-30g；64._____ 3-5g→["64"] 不取 3）；paperBlankPattern 字面量零改动守卫（刀⑤ Chunk B 起指向 `shared/papersurface/blankPattern.mjs`）；空格渲染为带 aria-label/aria-pressed 的 <button>、未匹配→非交互 span（SW-2）；harness 仅 grammarFillAnalysisModel 时传 in-passage | yes |
| `verify-i16a-teaching-dimension-search.mjs` | I16·A 教学维度检索层：extractor 四类（语法/七选五/完形/阅读）真实 960d0f8d 样本断言；MF-1 完形 signatureFacet 稀疏（13/15 缺失不崩）；reading 多组 join 3+4+4+4 无孤儿；MF-2 未解析题组（jslk grammar-fill/cloze）缺席索引；查询行为（bridge/noun/skill/多维 AND）；MF-3 路由注册 + invalidate 清缓存。需仓库外原始 v1 样本，见上方手动运行说明 | no (manual corpus audit) |
| `verify-grammar-facets-v2.mjs` | D1 语法填空解析字段 v2 落库迁移 + I16·C 谓语 sidecar 退役收编：330 空 v2 完备性（schemaVersion/facetKey/role/tense/voice/agreementSensitive/form）；22 叶词表白名单（未知 facetKey/role/tense/voice 即红）；facetKey/role 分布对 step1 实测表 ±2；全站旧 facetKey 零残留含前端（含 similarQuestions.mjs 硬白名单排除）；v2 每个新 key 在 grammarFillFacetRegistry.ts 有条目；旧 verb-profile sidecar 文件/路由/teachingFacets 合并逻辑零残留；行为断言 teachingFacets 三轴直接从 v2 blank 取值、`?tense=`/`?voice=`/`?agreement=` 过滤参数名不变（agreement 值域换新）；负例 validator.mjs 拒绝 v1 形态 grammar-fill-analysis 上传 | yes |
| `verify-similar-v2.mjs` | E5 fixture-driven similar-passages and similar-questions: topic gate, position tiers, authenticity/year ordering, reading skills, grammar branches, unsupported/mixed seeds, poolStats, determinism, zero-AI and real route round-trips. Source domain uses schema.sql CHECK, rejects unknown values, and exercises real_exam/mock_exam/self_made/other with only real_exam boosted; optional read-only `--db` domain audit. | yes |
| `verify-similar-vectors.mjs` | Similar passages v3 (vector recall + rule rerank): profile text and hash binding, float16 codec, upload validation, store drops stale/missing vectors and falls back to the published file, ranking floor/dedupe/micro bonuses/MMR, 3000-group latency, rules/shadow/vector engine modes and fallback, feedback log validation and 180-day prune, upload route auth; plus the import-time search phrases side store (BUB-382): phrase format and cleaning, profile-hash binding, stale drop and upload auth. A failure means vectors or search phrases could be served for a changed profile or the fallback to rules broke. | yes |
| `verify-listening-rec.mjs` | Listening 「再练同类」: labels v2 bound by content fingerprint (question = normalized stem + sorted option texts, trap = option text), v1 labels migrated once in the snapshot build, labels kept after a republish and dropped for a changed question, stem types computed from the published stems (rule v3, same as the offline Python), evidence pairs checked against transcript and correct option, upload auth (v2 import account or Owner, v1 Owner only), import-side builder, scoring, new/seen modes, attempts table. A failure means a recommendation could miss a new paper, lose labels on republish, or put a trap on the wrong option. | yes |
| `verify-learner-resume.mjs` | 换设备不丢 (my-space N5): learner_resume_items merge rule (newer touchedAt, then server receipt), notebook drafts only (check / redo write a tombstone that an older late draft cannot revive, a locally checked answer is never reverted), kind and value whitelist, 12 recent groups, 90-day answer expiry, per-learner isolation, signed-in same-origin routes, the client queue (offline keeps, reconnect pushes, 400 drops) and two-device hand-over. A failure means one device can bring back an answer another device cleared, or leak or lose a learner's trail. | yes |
| `verify-listening-today.mjs` | 今日听力 (listening notebook plan part E): the weakest stem type needs enough answers and ignores today's answers, the new material is unpractised and of the weakest type, the re-listen material is the latest missed one at least a day old, picks stay the same within a day and are marked done once practised today, learner time zone day boundary. A failure means today's bundle could change mid-day, repeat practised material, or count the wrong day. | yes |
| `verify-connected-speech.mjs` | Listening connected-speech marks (连读标注, Spec v2): upload validation and Owner/import-agent-only upload, marks bound per sentence (text hash + first-pass cut) to the published listening analysis, plus the labelling rules (tiers, accent voting, UTF-16 offsets) with a fixed dictionary, and the check after a soft publish that names sentences whose marks a repair left behind (BUB-704). A failure means a mark could land on the wrong words after a repair, a weak guess could be shown as a mark, or a repaired paper could lose marks unnoticed. | yes |
| `verify-listening-dictation.mjs` | 听句填词听写单 (BUB-483, dict-1 rules + a real server on synthetic public/staff papers): blanks follow dict-1 (answer → connected-speech → info tiers, word caps, function-word cap); play payloads for teachers and the public code carry no transcript, answer or source text; a staff, mixed, deleted or unknown code gives the same 404; another member cannot see a sheet; the clip plays (200/206/HEAD) and its length matches the plan; ffmpeg runs one at a time; sentence cuts land in pauses, not on speech; a segment stored with its last word cut plays to the end of the word on the paper page, notebook and share alike, an already-open share keeps its old clip, and with `QUESTION_BANK_LISTENING_EDGES=off` every field is as stored (BUB-740). A failure means answers could leak to students or the audio cuts mid-word. | yes |
| `verify-clip-player.mjs` | 录音播放模块 (BUB-632, fake `<audio>` in Node + the two dictation play pages, 今日听力 dictation, 连着听, the textbook unit listening list and the whole-paper / notebook player bars in Chromium with audio that can be cut): every `play()` settles as ended / stopped / failed; a clip that never loads or breaks midway says so and plays again on the next press; a short network drop shows 正在缓冲 and resumes by itself without a reload and without moving the player controls; a broken Opus track falls back to MP3 in place; seeking after a failure, or undoing a double-click before the audio has loaded, plays from the right place. A failure means a listening page can get stuck, or stop without a word, until the page is refreshed. | yes |
| `verify-dictionary-clip.mjs` | 词条页「原声」只取一句 (BUB-669, the real playback module in Chromium against a fake audio server): a click asks only for that sentence, the same sentence again is not downloaded again, a second click while it is still loading still plays, only one sentence sounds at a time, and a sentence the server cannot cut falls back to the whole recording. A failure means 原声 downloads a whole paper's recording for one sentence, stays silent, or two sentences sound together. | yes |
| `verify-listening-edges.mjs` | 听力每句从哪放到哪 (BUB-669, synthetic recordings through real ffmpeg): a sentence marked too early still plays its last sound and never the next sentence; the stop inside a final t/p/k is not taken for the end of the sentence; a mark that is plainly wrong is left alone; the paper page (`?sentences=5`), 听写 cuts and the word page all get these times (the notebook projection and an already-open 听写 page are covered by `verify-listening-dictation.mjs`), while the stored analysis and the plain address keep the original times (connected-speech labels match on them); a republished paper is recomputed; a segment whose stored end cuts its last word plays on to the end of that word (BUB-740), at most 1 s and never into the next segment; a segment with no usable time for its last sentence is extended only when sound is still going at the stored end, to the first silence, and stays put (with the reason kept) when there is none within 1 s or before the next segment. A failure means 原声、精听 or 听写 cut off the end of sentences again, or connected-speech marks disappear. | yes |
| `verify-grammar-single-blank.mjs` | Grammar-fill single-blank bank (语法单空题库, cut-2): cutting rules (blank sentence only, papers without per-blank analysis, line-break mending, quote splitting), fine categories, content-fingerprint item ids, QC side store validation and import-agent/Owner-only write-back, blind + unique-answer QC tool, and the student routes (off by default, QC-ready only, publication visibility, rate limit). A failure means a single-blank item could leak its answer before checking, show a fragment too short to decide the answer, or expose a paper the reader cannot see. | yes |
| `verify-unit-pack-store.mjs` | Textbook unit packs (教材单元包, BUB-385): upload validation, Owner/import-agent-only upload, staff-only packs hidden from members, and every sentence, exercise, listening line and topic pick filtered by its source paper's current publication visibility. A failure means a member could see soft-published sentences through a unit page. | yes |
| `verify-listening-renditions.mjs` | Listening Opus renditions (省流量音轨, F2): WebM/Opus header parsing, upload validation bound to the visible publication's playback sha (duration within 0.1 s, mono, size cap, Owner/import-agent only), switch-off by default, and Range/206/HEAD streaming with the WebM type and caller cache header. A failure means a wrong or mistimed track could be served in place of the MP3. | yes |
| `verify-member-reports.mjs` | Member reports (成员纠错, community T3): also the 想看某句的分析 list (BUB-739: only real sentences of a public paper, one row per person and sentence, 20 a day, echo once written, staff-only writing list); report input validated per kind; same member + question + kind merges while open; 20 a day; inbox buckets with notes are readable only by the Owner and import agent (a member never reads another member's report); reports only on public papers; `fixed` echoes wait until the fixed version is live; thanks count; walk→repair candidate rows. A failure means a member could read others' notes, spam a paper, or be told a fix that is not live yet. | yes |
| `verify-deck.mjs` | 课件台一期 A（BUB-473）：只有 `app/src/features/deck/openmaic/` 能 import `@openmaic/*`、shared/deck 不 import 第三方包、编辑器依赖版本写死、编辑器样式无 preflight 带 `source(none)` 不引站外字体、别的 CSS 没有 Tailwind 指令；夹具 paper-zj-2024-jan 阅读 B 篇和语法填空生成的课件元素都在画布内、生成块不重叠、答案元素在页上、配方通过校验（元素 id 放宽、80 页 / 512 KB 上限）；导出的 pptx 页数和备注对、文本框自动换行没有硬换行、有答案的页带点击出现、语法空位是带下划线的文字；对形状的硬规矩（调层级、几何相同、表格、旋转、删答案框、一个元素两个形状）。A failure means a deck could ship overlapping or overflowing slides, a click-reveal on the wrong shape, or the editor packages could leak into other pages. | yes |
| `verify-deck-browser.mjs` | 课件台一期 A：真浏览器（Chromium；装了 WebKit 也跑）里生成页文字不溢出框；编辑画布元素 id 带冒号时点选后工具条锚在该元素上、藏答案生效、复制粘贴出来的是 `u:` id、改字撤销重做、改到换行后撤销再重做、连改几步后撤销和重做的框高都配得上那一步的字、改过的字导出到 pptx；全程没有站外请求。A failure means the OpenMAIC editor no longer works with EQB's element ids or the deck page would call an outside host. | yes |
| `verify-deck-workbench.mjs` | 课件台一期 B（BUB-474）：真浏览器（Chromium；装了 WebKit 也跑）里开放模式打开 `?view=deck`，生成、改字、撤销重做、藏起和显示答案、加一页、删一页要确认、放映先出答案再翻页、导出（页数、备注、改过的字、点击出现）、刷新后接着上次的改；窄屏只读预览不下载编辑器；首页不下载课件台代码；member 开地址是「暂不可用」且整卷页没有「做成课件」；全程没有站外请求。A failure means the deck page broke for teachers, leaked to non-staff, or called an outside host. | yes |
| `verify-deck-bundle.mjs` | 课件台一期 B（BUB-474）：构建一次，按 Vite manifest 查首页入口、题组详情页、课件页（开始页和窄屏预览）的静态依赖里没有编辑器代码；编辑器代码块 gzip ≤ 350 KB，点「导出 PPT」才加载的导出代码块 gzip ≤ 220 KB。A failure means the home or detail page would download the OpenMAIC editor, or the deck chunks grew past the agreed budget. | yes |
| `verify-community-usage.mjs` | Community「N 人用过」base (ADR-0029): one member counts once per paper and group, import accounts, agent-* QA accounts, deleted and disabled accounts never count, nothing below 3 members and no user id leaves `GET /api/community/summary`, staff-only papers and their groups give members no count, the startup backfill waits for the ownership index and never duplicates rows, and a whole-paper PDF GET (not HEAD) records use. A failure means the summary could leak a member's activity or show inflated counts. | yes |
| `verify-used-groups.mjs` | 找题「不看用过的」 (BUB-807): only exported groups and downloaded whole papers count as used, a draft that was never exported does not, nobody sees another person's list, and drafts exported before launch are backfilled once | yes |
| `verify-concierge-url.mjs` | 找题页 (BUB-807, real Chromium, mocked API): filters, sort and the search words live in the URL, and the page matches it after refresh, back and forward; the search resumes after the bank reconnects; another person signing in never inherits the previous "used" list | yes |
| `verify-unit-practice.mjs` | Unit-pack one-click worksheet (单元包一键出纸, BUB-386): item selection (pack value order, at most two items per word, no sentence twice, one-page A4 line budget), refs-only draft block payload, print (first-letter blanks, base-word hints, Chinese line above English, `word (释义)` glosses, 「（改编）」, answer page with sources, teacher copy), items gone after a rebuild skipped with a notice, staff packs and answers never leaked, and the POST practice route. A failure means a teacher's worksheet could show wrong blanks, leak answers or soft-published sentences, or spill onto a second page. | yes |
| `verify-similar-workbench-swap.mjs` | E7 工作台⇄换篇（`docs/cuts/similar-workbench-swap/plan.md`）：静态源码断言——⇄ 入口 gate 恰好四题型（reading/cloze/seven_choices/grammar_cloze），writing 隐藏；组件内没有旁路 fetch，换篇、加入走 services/draftPapers.ts 的既有路由；退役的排序建议撤销快照没回来；抽屉复用 similarPassagesRecipeSummary。替换、撤销替换、加入按下去怎么样，由 `verify-draft-save-reconcile.mjs` 在真浏览器里看（BUB-628） | yes |

## PaperSurface and Paper Intelligence

| Script | Scope | Runs in CI? |
| --- | --- | --- |
| `verify-canonical-paper-group-surface-adapter-declaration-parity.mjs` | Canonical Paper Group surface adapter and consumer projection `.d.ts` / `.d.mts` declaration parity | yes |
| `verify-paper-surface-mjs-declaration-parity.mjs` | `.mjs` declaration parity | yes |
| `verify-i0e-seven-choices-entry.mjs` | I0-E 七选五 PaperSurface entry availability and label gate | yes |

## Draft paper / export

| Script | Scope | Runs in CI? |
| --- | --- | --- |
| `verify-basket-persistence.mjs` | Basket persistence | yes |
| `verify-paper-draft.mjs` | Draft paper model / behavior | yes |
| `verify-concierge-desk.mjs` | Concierge desk behavior used by draft entry points; similar-passages-entry (E6, was E3): 找类似/triggerSimilar/buildSimilarIntent retired, ConciergeGroupCard's 相似篇章 is a toggle button opening the in-place shared candidate panel, gated on the four v2-supported groupTypes | yes |
| `verify-c8-draft-paper-contracts.mjs` | C8 draft-paper API/search/workbench contract | yes |
| `verify-print-pdf-error-classification.mjs` | `POST /api/draft-papers/:id/print-pdf` error classifier + sibling-parity with `GET /:id/pagination`: the per-item data error `questionGroupId not found: <id>` (thrown by `resolveDraftExportItems` when `getQuestionGroupDetail` returns null, e.g. under `identityConflict`) maps to **400** on both routes (was misclassified 503 on print-pdf by a broad `message.includes('not found')` substring match); the renderer-missing lane (`RENDERER_MISSING` / `ENOENT` from `resolvePagedjsPolyfillPath` / `chromium.launch`) stays **503**; `NOT_FOUND_MESSAGES` sentinels stay **404**. Hermetic — imports `createDraftPaperRoutes` and invokes the route handlers directly with a stubbed `context.draftPaperStore`; no HTTP server / no Chromium | yes |
| `verify-server-observability.mjs` | BUB-323 server logs and restart behavior: request log line (route template, status, ms, bytes, request id; never cookies, tokens, query strings or bodies), event-loop stall attribution (`ran`: how long each named background job really ran, BUB-650), the shared transient render-error classification, Chromium lifecycle and `/api/health/deep` with a real Chromium killed (SKIP when none launches), event lines stay off stdout outside the API server, and a spawned `server/api.mjs`: 500 with the original error in the log, keep-alive 130 s, SIGTERM finishing an in-flight request before exit 0, and a request answered before the router (checked with the 503 of a restart) logged under its route template instead of `unmatched` | yes |
| `verify-server-timers.mjs` | 服务端每个带 setTimeout / setInterval 的文件都用 runNamed 给它做的事起名，或在名单里写明为什么不用（BUB-650）：防主线程卡住时日志认不出是谁。只读源码，从 verify-server-observability 拆出来（BUB-757） | yes |
| `verify-deploy-yield.mjs` | BUB-677 a deploy waits for the long job in hand: real `server/api.mjs` on empty temp databases plus the deploy controller's own `yieldLongJobs`. New long jobs get 503 `SERVER_YIELDING` before they start, ordinary requests are answered, the job in hand gets its answer, and a refused script carries on after the restart | yes |
| `verify-alert-watcher.mjs` | 体检 B2/S7/D7 alert watcher with a fake clock, statfs and fetch: disabled without `EQB_ALERT_*`, green heartbeat while quiet, each rule (disk level and growth, 409, stalls, 5xx, login failures, 401/403, 429) fires at its line, re-notifies only after 2 h or on escalation, recovery note + green ping, outbound text is aggregate only, a failed delivery logs no secret | yes |
| `send-test-alert.mjs` | B2 drill: one test alert + recovery through the real delivery (`node --env-file=/opt/eqb/shared/.env scripts/send-test-alert.mjs`); creates no fault | no |
| `verify-dependency-audit-judge.mjs` | 体检 S5/B6: offline check that `check-dependency-audit.mjs` parses npm/pnpm audit JSON and flags new, past-reviewBy and no-longer-reported advisories; every allowlist entry has scope, package, reason and reviewBy | yes |
| `check-dependency-audit.mjs` | Weekly dependency audit (`.github/workflows/dependency-audit.yml`): npm audit of server/ and pnpm audit of app/ against `docs/ops/dependency-audit-allowlist.json` | no |
| `verify-c8-my-space-contracts.mjs` | Guards My Space storage, user isolation, and the artifact save and folder migration transaction contracts. Run with `--scope-bub330` to include the six protected-path checks against the fixed BUB-330 base. | yes |
| `smoke-c8-my-space.mjs` | Detects browser regressions in My Space file and folder management, listening navigation, and vocabulary deletion, including stale responses, account isolation, and unchanged PDF bytes. | yes |
| `verify-my-space-shelf.mjs` | my-space-shelf + dossier-cabinet: MySpacePage rebuilt as a token-only, month-grouped card shelf — zero hardcoded palette hex in MySpacePage.css (empty allowlist; `--paper-*` tokens sanctioned for the miniature-A4 card thumb), no `window.confirm` (custom `role="alertdialog"` confirm modal with upgraded copy: "删除草稿卷 PDF" title + "删除 PDF" confirm action instead), `.my-space-grid` card grid (`repeat(auto-fill, minmax(200px, 1fr))`), primary action class filled with `var(--eqb-color-primary)`, danger action class referencing `var(--eqb-color-danger)`, old triple-heading text gone, folder filter chips gated on `folders.length > 0`, artifacts grouped into month-archive sections | yes |
| `verify-my-space-overview.mjs` | Personal space home (`GET /api/my-space/overview`): learner is self only (others 403), an empty account returns no shelf keys, deleted drafts are not counted, 「今天」 keeps one row per module ordered by last touched (max 3), listening goes resume → due dictation → weakness, PDF and vocabulary counts match the shelf. Also runs the 小海湾 keepsake store (`server/my-space/keepsakes.test.mjs`): one grant per source key, daily limits by the user's local day, clams only for site attempts wrong on an earlier day, per-user lists without totals, scallop follow-up only after the fix is public; the lucky finds (`luckyFinds.test.mjs`: whale, clover, moonflower, sea thrift, each only on its own condition and never twice); and its routes (`keepsakesRoutes.test.mjs`): the list is only the caller's own, others cannot mark it seen, the home still answers when granting fails, a merged report hands no scallop. A failure means the home could show another learner's data, count deleted drafts, put the wrong next step first, or hand out keepsakes twice or to the wrong person. | yes |
| `verify-site-transitions.mjs` | Detects site-wide page-change regressions (BUB-499, real build with page chunks delayed 700ms, desktop + phone): the topbar disappearing or moving on any frame while switching pages, no visible response (veil or new shell) within 100ms, the browse filter row or a clicked home row shifting, the home page scrolling itself when a row expands, rapid clicks not landing on the last target, back not restoring the list scroll position, the new-page shell staying after going back, and the veil/progress cursor left on the page; also the draft-paper zoom presets (BUB-508, group 30, classic scrollbars 1470×801 A4/A3, reduced motion, phone 390 double-tap): late start, a frame jump or bounce, the focal point drifting over 1px, movement after landing, the view dock/page rail/band/side panels moving, round trips not restoring scroll (`SITE_TRANSITIONS_ONLY=draft-zoom` runs only that group) | yes |
| `verify-topbar-back.mjs` | Detects topbar back-key regressions: a page with no in-app origin calling `history.back()` (could leave the site), labels longer than 返回个人空间, pushes that skip recording the origin, the fallback to 个人空间 pushing instead of replacing, and pages that own their back (draft, dictation, opened mistake, ops review) losing `backLabel` | yes |
| `verify-site-basics.mjs` | BUB-803 (real browser, mocked API): the logo no longer links home or leaves the search behind, tabs all share one title, top-bar entries and 看整卷 stop opening in a new tab on middle/Ctrl/⌘ click, 跳到正文 or the nav landmark disappears, 回到顶部 missing or covering the draft chip, no show-password key, `/` not reaching the search box or hijacking typing, a half-typed draft title lost when leaving by the logo. `--prove` removes each feature in turn and requires the matching check to fail | yes |
| `verify-c8-draft-paper-render-model.mjs` | C8 draft paper render model；print-renderer.mjs 曾冻结 rendering logic（H9/C8），restart-cut-③ 与刀⑤ render-fidelity Chunk B 是已授权的两次例外，diff 级冻结校验已随刀⑤ Chunk B 退役（见脚本内注释） | yes |
| `verify-draft-paper-numbering.mjs` | DP2-SPEC-3 草稿卷题号：真实草稿卷 store（`getDraftPaperProduct`）对发布的含听力/无听力合成卷出学生卷和答案，失败时指出哪一题学生卷题号（含文中空号）与答案不同、没从 1 连续编、听力「回答第 X 至 Y 题」没跟新题号走、听力短/长段头不再按原卷槽位，或写作出了小题号 | yes |
| `verify-draft-paper-copy-new.mjs` | 草稿卷第二轮线程 3（BUB-467）卷名菜单「新建空白卷」「复制一份」的存储层，临时库：失败时指出新建卷没成当前卷、没沿用最近纸型、默认/给定卷名不对或重名没加序号；复制件没成当前卷、卷名不是「X 副本 / X 副本 2」、题组顺序分页不对或 id 没换新、带了软删的内容块或只复制了别人的卷 | yes |
| `verify-draft-history.mjs` | 草稿卷撤销重做栈纯逻辑（BUB-467，draftHistory.ts）：失败时指出记一步没清重做、超过 50 步没丢最早的、撤销/重做的反向意图不对（移动、移除、加入、换篇、按题型排、分页）、提示条撤销拿走的移除步没进重做，或按题型排的顺序不稳定 | yes |
| `verify-draft-session.mjs` | 草稿保存模块纯逻辑（BUB-628，draftSession.ts）：失败时指出换草稿后旧的写动了新的一份、排着的写照样发了出去、一笔没成功堵住后面的、改题组表的还没落定就放开导出或落定后没放开、每种改动（卷名、学生姓名、纸张、前置分页、移动、移除、撤销移除、换篇、撤销换篇、换篇栏加入、右栏加题）丢了回信就误报或丢了、连着移动没合成一次或丢了哪一下、别处改过的卷子（409）被硬套、待核实时压着的没接着发、换篇 / 加入 / 放回没成时后面针对那一组的没跟着作废、换不过去时没先核实原来那份，或随机换来换去后画面和服务器不一致 | yes |
| `verify-draft-preview-history.mjs` | 草稿卷提速第 3 步（BUB-368）：工作台预览留住每份草稿最近几版的网页字体版。真实草稿卷 store 对发布的合成卷：改回之前的顺序、用 store 自己的移出和恢复做撤销（恢复后题组换了新编号）都直接出预览、不再排版，且和重新排版的结果一致（paged.js 每次随机的编号除外）；分页提示用当前题组编号；导出仍是完整排版带 PDF；每份草稿最多留 4 版；别人读不到；答案册预览也走历史。另有历史模块的单元检查（跨草稿按大小淘汰、字节数准确、已有版本不重做、每条历史不再连带留住整份排版结果：BUB-365 压测发现的 64 MB/条）和路由检查（只有 `product` 加 `fonts=web` 读历史，Server-Timing 记 `product-history`）。失败时指出哪一条。 | yes |
| `verify-canonical-validation-cache.mjs` | 草稿卷提速第 2 步（BUB-361）：进程内的正式卷校验缓存。失败时指出哪一套卷、哪个用途的缓存结果和重新校验的结果不一样，重复读取没有命中缓存或缓存对象没冻住，同一题组的投影没有共用，或者版本目录里文件改了、坏了、多了一个之后仍然拿出了旧的缓存结果。 |
| `verify-draft-optimistic-remove.mjs` | 草稿卷提速第 2 步（BUB-362）：移出题组和撤销不再等服务器。真浏览器、假接口，六种情况：移出后左栏顺序（页轨 data-draft-order）和「撤销」提示是否在服务器回话前就变；移出失败题组是否回来、报错（顶栏保存状态 .draft-save-status.error）；移出途中撤销是否立即回来并在移出落定后补发恢复；恢复失败题组是否再次移出、提示回来；移出已生效但回话丢了时是否跟服务器走；移出途中撤销、后续恢复失败时是否再次移出。失败时打出写请求序列和左栏当时的题组。 |
| `verify-draft-workbench-selection.mjs` | 草稿卷工作台「选中一组」（BUB-376 第 2 步；2026-12-10 第二轮：操作带 placement="band" 和纸同一条中线、没选中只写概况不放键，带上写「n 题 · 第 1 页」，卷面选中框上不写字（2026-12-11 去掉小签）、框线离上一行字至少 3px，选中线 1.5px 不透明雾蓝无光圈，结构栏没有「跨页」签和「第 n 页」头）：真浏览器、假接口、A4 打印面。打开时没有工具条、没有「建议前置分页」，跨页的组左栏写「跨页」；点一组只有它的选中框亮、只有一条工具条贴在它那页右边，「更多」里上移 / 下移 / 前置分页（可勾选）/ 移除、不写快捷键；悬停另一组是悬停框、跨页的组每块一个框；第一组在一页最上面的组工具条放进组里；点空白、Esc 取消选中；卷面里 Alt+↓ 挪一格仍选中；Delete 移除并选中下一组，⌘Z 撤销回原位并选中；Tab 到组就选中；目录里点一行、页轨点一块都选中；连删两组提示「已移出 2 组」、一次撤销都放回；组块 Tab 进工具条再到下一组、工具条里 Esc 焦点回组块；批量撤销失败后两组仍可再撤销 | yes |
| `verify-draft-workbench-motion.mjs` | 草稿卷工作台「两拍」和排版失败退回（BUB-376 第 3 步；2026-12-10 起落地不闪：挪过的、撤回的组都不再闪，框上没有 data-flash 也没有 CSS 动画）：真浏览器、假接口、A4 打印面。下移时那一组在旧页上压到 60%、工具条淡出；新页换上时旧页盖在上面淡走再卸掉，挪过的组闪一下仍选中；Alt+↑ 挪不闪；删时那一组压到 30%，选中的下一组在屏幕上位置不变、不闪；撤销删的组落地闪、在屏幕里；挪或删以后排版失败，题组表退回原样、左栏回原样、提示「没排成，已恢复」不自己消失带「重试」，重试再做一遍 | yes |
| `verify-draft-form-flip.mjs` | 草稿卷 A4 ⇄ A3「原页归位」（BUB-496，Owner 2026-12-12 真机定稿）：真浏览器、假接口、A4 打印面 + 前端真 A3 拼版，走位放慢到 1600ms。走位中段连拍 2 倍屏真截图，桌面上页还没到的地方不许有比桌面亮的像素（A3 纸底、白缝提前冒出来）；逐帧查没有一帧屏幕上没有不透明的页、半透明的页不和别的页叠。场景：进页面是 A3 再来回、隔 0.3 秒连切、两页交界在屏幕中间时换 A3；落定后纸底和面签回来 | yes |
| `verify-draft-page-rail.mjs` | 草稿卷工作台 72px 页缩略栏和可钉住的「结构」栏（BUB-376 第 4/5 步；2026-12-10 目录浮层换成 248 结构栏：/ 打开并钉住、缩略栏让位、焦点进筛选框，行尾写页码不分「第 n 页」段、每行有话题或开头几个词，Enter 选中后栏留着，Esc 先清空再收起、焦点回「结构」、滚动位置不丢）：真浏览器、假接口、A4 打印面，7 组三页。一页一个缩略图、标 1 2 3、每组一块，第一页「正在看」；点缩略图下半截选中那页最下面的组（卷面选中框、页轨那一块都亮），「正在看」跟过去；缩略图上 Enter 选中那页第一组；悬停提示只写字、同名的组一组一行；卷面上按 / 直接开目录、焦点在筛选框、行按页分段、选中行 aria-current；筛选只剩对得上的行并写「清空筛选后可拖动」，Enter 跳到第一条并关上；对不上写「没有对得上的题组。」，Esc 先清空再关、焦点回「目录」按钮；↓ 进列表、Alt+↓ 挪一格、Delete 移出且焦点留在目录；没有页面报错和 React 重复 key；点了缩略图以后鼠标停在纸上往下滚，页面不被拽回去（滚轮进的是 iframe） | yes |
| `verify-draft-block-only.mjs` | 只有内容块的草稿卷（单元练习、单句语法填空；12-15 Owner 报「做成草稿卷后打开是空的」）：真浏览器、真 services/draftPapers.ts、假接口自编数据。打开写「1 组 · 5 题」、不出「还没有题组」、要分页预览、导出能点；结构栏 Delete 移出走 DELETE /blocks/:id；撤销走 POST /blocks/:id/restore 带原位置；题组和块按 orderIndex 合成一个列表、合并可重复。失败说明老师做成的单元练习卷又会打开是空的，或移出/撤销打到题组接口上。 | yes |
| `verify-draft-save-reconcile.mjs` | 草稿卷「存上了却说没成功」和「连按丢一步」（BUB-628 第 2–5 次）：真浏览器、真 services/draftPapers.ts、假接口自编数据。前置分页、纸张、学生姓名、卷名、移动、移除、撤销移除、换篇、撤销换篇、换篇栏加入、右栏加题每种 × 回信丢了但存上了（不报错、屏幕和服务器一样）/ 没送到 / 被拒绝（说没成功、屏幕退回）/ 回信丢了又读不到（写「待核实」给「核实保存结果」，点了恢复），每种只发一次；另查前置分页连点、两组连着点、学生姓名没存完就改回、改了别的「撤销替换」收起、移除、换篇、加入还在路上时接着按别的每一下都算数、换篇和撤销各只发一次并带当时的编辑指纹、换篇没存上时选中退回、卷子变动过不硬撤、改完卷名马上返回 / 换草稿 / 关网页不丢、移除没成功时选中框不圈错组、一笔没存上而后一笔存上时没成功的话和「重试」还在（老师再按才清）、换篇没成时对新那篇按的移除和前置分页一起作废、没存上的那一步从撤销栈和「已……」提示里收回（前面的照样撤得到，撤销 / 重做没存上可以再按）、滚到下面时每种没存上和待核实底部都有一条、底部那条没有键的 8 秒收而带「重试」「核实」的不收、「重试」只放回没放回的那一组、卷子又变动过时按「重试」会说一声、移除被拒绝时那一组还在收拢也不和后一组叠字、手机宽度。`--shots <目录>` 存截图，`--only <字>` 只跑名字里有它的（几个用 \| 隔开），`--part 1/3` 分几份同时跑。失败说明老师会看到假的「没成功」、照着重做，或按下的改动丢了。 | yes |
| `verify-c8-print-ready-gate.mjs` | C8 print-ready gate | yes |
| `verify-print-form.mjs` | print-form: `draft_papers.print_form` additive lazy-ALTER (idempotent, mirrors `verify-draft-student-field.mjs`'s pattern) + 记住上次 default inheritance; `evaluatePageBreakAcrossPages`/`derivePageBreakSuggestions` pure judgment (a4 breaks every boundary, a3 breaks only on an even first-page — 翻面/换张 wording by mod-4 position — odd never breaks) against a contract-shaped HTML fixture; `print_form` excluded from `draftPaperPaginationSignature` (裁点2: toggling form alone never invalidates the render cache) | yes |
| `verify-error-copy-mainline.mjs` | Cut ⑧ error-copy-mainline: `describeError` human-copy helper contract, MySpacePage + DraftPaperWorkbench zero raw `error.message`/`String(error)` residue, my-space failure-state retry button + single-render de-dup, draft-paper workbench errors don't clear in-progress work | yes |
| `verify-write-outcome.mjs` | BUB-630: one rule for a write without a success reply. Only a definite 4xx refusal (not 408, not `*_UNKNOWN`) or a registered not-done code counts as refused; lost replies, 5xx and unreadable bodies are unknown | yes |
| `verify-create-requests.mjs` | BUB-630: one request id creates one copybook, listening notebook, draft paper (blank, copied) or saved PDF. Real routes and user database, front-end services on top with lost replies: resend, concurrent sends, deleted original (409), wrong kind (409), 30-day cleanup, PDF rollback leaves no file, and when a kept id is reused or replaced | yes |
| `verify-autosave.mjs` | BUB-630: the shared autosave module on a fake clock and server. One request at a time, newest content only, no false 已保存 or conflict, retries that back off, leaving and closing the page, plus 3000 fixed-seed random runs. An argument replays one seed | yes |
| `verify-auth-gate.mjs` | M0-2 invite-login plus Import Review least privilege: spawns the real server against temp DBs; proves bootstrap-open/enforced auth, secure stdin account creation, login/logout/disable, `import_agent` isolation from teacher/Owner APIs, Agent token upload/inbox scope, a distinct ship token as the only credential that can reach shipping guards, and restart-based rotation where old tokens return 401 | yes |
| `verify-login-throttle.mjs` | Health check S2/S7/B7: failure budgets per source (right-most X-Forwarded-For behind loopback, IPv6 /64), per account and source, and a site-wide budget that only tightens sources, the argon2 hash-slot cap with fast LOGIN_BUSY, the count-only `security-counts` event, and batched expired-session purge | yes |
| `verify-security-headers.mjs` | Health check S3/S4: spawns the real server; every Node response carries the security header set (enforced `frame-ancestors 'self'`, Report-Only CSP), grants no CORS, `/api/csp-report` answers 204 and is only counted, `/api/health` has no storage path, and 500 bodies never carry raw SQLite/path errors | yes |
| `verify-render-session-isolation.mjs` | Health check S12: real Chromium and the real vocabulary PDF renderer against a fake site; two renders for two accounts share no localStorage, each sends only its own `eqb_session` cookie, and no cookie reaches another host | yes |
| `verify-capability-table.mjs` | Admin capability table page (docs/cuts/capability-table/spec.md, on ADR-0030): with no adjustments the flattened packs give exactly the default capabilities and limits; cell-change rules (locked baseline, internal, includes, implied, reset deletes the row); `explainAccountAccess` matches `computeAccountAccess` (drift guard); adjustment rows and the append-only change log, reset-all and revert; the real server: only a human Owner reaches the routes, a member sees a changed cell on the next request, the preview-tier cookie works only for the Owner and drives `/api/auth/me` and `requires`, account lookup reports sources | yes |
| `verify-account-capabilities.mjs` | ADR-0030 account types and capability packs: the pure `computeAccountAccess` (pack contents, limits, owner/import_agent, grant windows, withdraw, deny with implies, locked capabilities, pack overrides); user DB v3→v4 migration backfills every human account to teacher once and `account_grants` refuses UPDATE/DELETE; `create-user.mjs` requires `--account-type` for members and `grant-account.mjs` as real child processes; the `requires` route gate (same hook as `ownerOnly`, 403 `capability_required`); the real server's `/api/auth/me` reflects a grant, withdraw or type change on the next request | yes |
| `verify-owner-gate.mjs` | M0-3 owner/member role gate: spawns the real server against temp DBs — owner + member accounts (real `create-user.mjs` CLI) each hit all `ownerOnly` routes (question-group and paper-set per-route gates; legacy-import/paper-import/paper-import-ai routes retired, see ADR-0016); member gets 403 `{ error: 'forbidden' }` on every one (never a different body shape), owner never sees 401/403 on any of them; member allowed-surface sample (question-groups/paper-sets/my-space/draft-paper-items/auth-me) never 403; bootstrap-open mode (empty users table) leaves a gated-route sample un-403'd (ADR-0013 decision 2, positive-authMode-check regression guard per PA MF-3) | yes |
| `verify-user-scope.mjs` | M0-4 user data isolation: hermetic (all 4 path envs + port -> temp dirs, no vivliostyle — artifact rows are inserted directly via `saveMySpaceArtifact` against the running server's temp user-data DB file). Three fixtures: (1) open-mode regression — empty users table, full draft/my-space CRUD + `in_current_draft` button state, then a direct DB check that every touched row is `user_id='local'`; (2) two-user isolation — CLI-created owner A + member B, each add-to-draft without a composite-index collision, cross-user 404 on draft GET/PATCH/items PATCH+DELETE/print-html, owner has no private-data privilege (A 404s on B's draftId too), same folder name succeeds for both users but collides within one user, cross-user artifact download/delete 404s, PA MF-3's "B borrows A's draftId via `POST /api/my-space/artifacts`" 404s before the paged.js/Chromium pipeline is ever invoked (draft-desk-b step4: `exportDraftPaperPdf` now routes through `getDraftPaperPagination`'s own ownership-gated lookup), and B filing into A's folderId is rejected by `saveMySpaceArtifact`'s ownership check; (3) migration — hand-built v2-shape DB -> `ensureUserDatabaseShape` -> column/backfill/composite-index/`user_version=3`/`foreign_key_check` assertions + idempotent re-run, plus a hand-built half-migrated DB (PA MF-2 crash-reentry: `draft_papers`/`my_space_artifacts` already have `user_id`, `my_space_folders` does not, `user_version` still 2) converging to v3 with folder data intact | yes BUB-477: after warming the question-group list cache as owner and member, a paper flipped to staff stays listed for the owner (with `private, no-store`) and never reaches the member, on both the miss and the hit read; once the startup prewarm has reported, the first list request and the next one are cache hits (`QUESTION_BANK_QUESTION_GROUPS_PREWARM_MS=0`). BUB-487: the list builds in slices yielding at every step (`QUESTION_BANK_QUESTION_GROUPS_SLICE_MS=0`, WAL bank: a rollback-journal bank builds unsliced), and the owner and member miss reads run at the same time. |
| `verify-classic-retire-2.mjs` | Rejects retired per-question/group analysis markers (merged analysis-layering guard); detail-consume-only (ADR-0015, formerly classic-retire-2-detail-view): source assertions (no duplicate API behavior checks; verify-owner-gate.mjs already covers the questionGroupRoutes 403/200 gate). Asserts `QuestionGroupDetailView.tsx` is props-driven (zero internal `useState`), keeps 编辑/删除 owner-gated, and no longer contains any retired 现场生产 control (verify/AI-parse/topic-label generate-bind/difficulty rating) or AI ops-trace field, while member-visible surfaces (加入草稿卷, passage text, 已绑定话题标签, 答案对比统计, AI 答案验证 verify-list) stay unconditional; App.tsx no longer defines the retired WRITE handlers but still defines the READ-only parse/verify state, and `runAiEnhancementAnswerParse`; `onOpenDetail` is threaded through all three ConciergeDesk render points (2x `ConciergePaperRow` + `ConciergeGroupCard`) and wired in App.tsx; `ConciergeGroupCard` no longer shows a difficulty dot | yes |
| `verify-classic-retire-3.mjs` | classic-retire-3-cleanup: source assertions deleting the last classic-mode dead code from App.tsx/App.css — homeMode state machine, classic list view, filter bar, classic sidebar (basket-panel incl. steward-chat-panel), and the print-preview viewMode branch. Asserts App.tsx has zero `homeMode`, no `className="basket-panel"`, no `steward-chat-panel`, `viewMode` no longer has a `'preview'` value, no `openPreview`; ConciergeDesk renders unconditionally under the `viewMode === 'list'` branch only; the app-shell className is the fixed literal `"app-shell home-mode-ai"`; App.css still carries `.version-toggle`/`.paper-page`/`.paper-meta`/`.basket-item`/base `.eyebrow`/`.app-shell.home-mode-ai` as negative-deletion sentinels (these have live users outside the deleted classic UI); `handleBuildObjectivePaperSet` no longer jumps to print preview | yes |
| `verify-launch-deploy.mjs` | Complements the independently registered H11 browser/SSR HTTP helper checks; retains service/bundle old-origin guards and public bootstrap isolation; Caddy routing, systemd and Node/deploy syntax; local-only backup dry-run with SQLite integrity; fake-remote pull/push proving user-data isolation, stop-before-swap, atomic rename, backups and temp cleanup. No HTTP variable-name, declaration-shape or unused-alias existence constraints. Does not deploy | yes |
| `verify-paper-assets-consistency.mjs` | Always checks tracked assets: renderability, JSON/identity, swap/backup residue. Real-schema SQLite regressions reject both orphan directions, failed-publication references and unrenderable known assets. Explicit read-only `--db` plus optional `--paper-assets` performs the strict complete-corpus bidirectional audit, with no allowlist and no missing-input fallback. See SQLite verification authority above. | yes |
| `verify-paper-browse.mjs` | paper-browse (刀B 整卷预览页 v1): App.tsx `paperBrowseRoute` state boot-read from `view=paper-browse`, `openPaperBrowse` push-state wiring (no reload), `paperBrowseOnBackToWorkbench` replace-state (no reload), the early-return `<PaperBrowsePage>` branch ordered with the other route branches, mutual exclusion with draft-paper/my-space routes, and the detail-page `onOpenPaperBrowse` handler resolving `paperId` from `paperSurfaceHref` (no new server field); `QuestionGroupDetailView.tsx` gains exactly one prop + one 看整卷 button gated on `paperSurfaceHref`, existing member-visible surfaces untouched; `PaperBrowsePage.tsx` reuses the paper-intelligence per-groupType adapters read-only (`lectureFocus={null}`, `onFocusIntent` no-op), renders `content.blocks` in document order with a case per known block type plus a default placeholder, no 移出/整卷加入 affordance; cross-checked against the real `paper-2026-i` paper-asset fixture (all five group types present + an unhandled block type falling through to the placeholder); similar-rail (E2, items 53-59): `similarView`/`similarSeed` state, the 配相似 CTA gate (4 E1-supported groupTypes), `/api/similar-questions` request shape, add-to-draft reuse; similar-entrypoints (E3, items 44-48ish extended): `similar=1` URL contract threaded through `openPaperBrowse`'s options bag + `paperBrowseRoute` + popstate + `paperBrowseOnBackToWorkbench` param-strip, the replaceState sync effect also syncing `similar` (E6: the E3-era `buildPaperBrowseSimilarHref` deep-link helper is retired — entries open the in-place shared panel; legacy `similar=1` URLs still handled by PaperBrowsePage's deep-link effect) | yes |
| `verify-answer-sheet.mjs` | 练习用答题卡 (2026-12-10): the model read from paper assets (listening from the paper, none for Guangdong, standard 1–20 otherwise; teacher override; sources region over title), 广东式 columns per section, two A4 faces without dropping a writing line (compact first, then 10 → 9.5 → 9.0 → 8.5 mm), 续写 breaks only between paragraphs, the 「请勿作答」 zone on the Guangdong second face, ink default and opt-in red, no answers or official wording, and one real two-page A4 PDF render | yes |
| `verify-paper-region-raw-roundtrip.mjs` | P0 region-source-leak: real API server on temp DBs; opening and saving a group in EntryModal without touching 地区 keeps the stored `sources.region` byte-for-byte (including an import note and a doubled-space real region), typing a new region still saves it, and the detail view hides import notes via `displayPaperRegion` | yes |
| `verify-paper-selection-source.mjs` | Paper selection translation (#486): source streams, adjacent-v1 context, UTF-16 ranges, prompt DATA JSON, cache-key occurrence isolation, and lecture-focus arbitration | yes |
| `verify-paper-translation-cache.mjs` | Paper translation cache/budget (#486): temp SQLite persistence, single-flight, restart hits, feature-off/no-key zero upstream, truncated output not cached | yes |
| `verify-paper-translation-routes.mjs` | Paper translation HTTP (#486): status booleans without key leakage, CSRF, sourceRevision tamper, client prompt rejection, Flash request shape, SSRF endpoint allowlist | yes |
| `verify-paper-selection-browser.mjs` | Paper selection browser (#486): drag-select and double-click do not lecture-focus; ordinary click still does; Escape and print hide the overlay | yes |
| `verify-reading-cards.mjs` | 阅读小卡 (BUB-647): upload validation (unknown shared concept refused, changed one needs an explicit overwrite), Owner / import-agent-only upload and stored read-back, a card follows its unchanged sentence after a repair and disappears when that sentence changed (BUB-694), reading never sends sources or, without the paper's answers, any answer line or any card on an option; pictures (BUB-695) are drawing-only SVG, change only when named, and go with an explanation; then the real page hook on a synthetic paper in Chromium: marks leave `textContent` unchanged, survive React rewriting a paragraph, stay on the line of their phrase at 250–420 px, are absent from print, and a closed lecture or a hidden projector answer never shows an answer or a mark in an option; an evidence quote that crosses a mark still highlights only that quote. A failure means look-up or highlights could land on the wrong words, or an answer could show early. | yes |
| `verify-long-sentences.mjs` | 预制的长难句分析 (BUB-723): upload validation, Owner / import-agent-only upload and stored read-back, a sentence is found by its words after punctuation repairs and disappears when a word changed, sentences with blanks never leave the server or show before the answers do; building and uploading the per-paper files; then the real selection hook on a fixture paper in Chromium: the pen after each long sentence leaves `textContent` unchanged and shares a text node with reading cards, opens the card without a model call, holds the colours of the paper while the card is open, gives focus back, and is absent when the switch is off, in print, or when nothing is loaded. A failure means a pen on the wrong sentence, an answer shown early, or a card that cannot be opened or closed. | yes |
| `verify-sentence-wishes.mjs` | 「想看某句的分析」(BUB-739): on the real paper page and personal space in Chromium with faked APIs. Picking a sentence with the mouse, keyboard or a finger saves exactly that sentence and can be undone; a sentence with an analysis opens its card, and one with blanks opens the lecture first; repeats, the daily limit and failures say what happened; the selection toolbar offers the same; nothing appears when signed out. Personal space shows one row when a sentence is written or a report is settled, and following it lands on that sentence or question group. A failure means a wish on the wrong sentence, an answer shown early, or an echo that never goes away. | yes |
| `verify-listening-vocab.mjs` | 听力的词汇显色 (BUB-776): made-up sentences in Chromium, desktop and phone. A word is coloured at its first place in the questions and options of a section and again at its first place in each recording; a tap on a coloured word in the transcript opens its card without playing, anywhere else still plays; question numbers inside a sentence do not shift the colour; nothing in a folded transcript; the counts add up; no switch until the listening words are judged. A failure means a colour on the wrong word, or a tap that plays when it should look up. | yes |
| `verify-sentence-analysis-contract.mjs` | Sentence analysis contract (#494): fixture compile/validate, tokenizer and UTF-16 ranges, derived capsules/relations/restorations, target resolution from a selection, and rejection of malformed or overlapping authoring | yes |
| `verify-sentence-analysis-server.mjs` | Sentence analysis server (#494): auth/CSRF/body caps, canonical-source mismatch, rate and daily AI limits, model span conversion (main clauses, split predicates, inversion, cleft focus), repair/lenient retry, SQLite reply store restart hits, stale-reply re-ask, store-unavailable fallback, and eviction | yes |
| `verify-sentence-analysis-interaction.mjs` | Sentence analysis interaction (#494): one click answers one question, capsule/relation selection state, underline and annotation layout without collisions | yes |
| `verify-sentence-analysis-browser.mjs` | Sentence analysis browser (#494): 分析所在句 toolbar → card flow on a real paper, glide/insert animations, card width matches the outside-click boundary, and no browser errors | yes |
| `verify-vocabulary-notebook.mjs` | Vocabulary notebook (#490): save one circled word's sentence, keep the same occurrence idempotent, separate passages, reject half words and client user ids, enrich with one sense plus the sentence translation, and bold a Chinese gloss only when it matches once | yes |
| `verify-word-review.mjs` | Word review (student review): notebook places become FSRS two-button cards, daily new and review caps in the learner's time zone, one card per sense a day, answers saved once per client id and never across users, recognize cards promote to cloze, deleted notebook words drop their cards, listening dictation cards stay separate, and mastery-by-word reads | yes |
| `verify-word-review-client.mjs` | Word review client: cloze blanks show the right number of letters | yes |
| `verify-word-review-senses.mjs` | One review card per notebook sense: example sentences rotate, and schedule plus answer log survive a deleted place, a late sense, merged entries, relinked words, folded places and the old one-card-per-place rows; repeats do not use up the daily review cap | yes |
| `verify-word-review-session.mjs` | Word learning (BUB-698): what today's session holds (time budget, review-first, coming back after idle days, one sense per word a day, notebook and word book mixed), course cards created on the first answer, one card shared with the notebook, undo, settings that old pages cannot reset, due dates spread out, local midnight across DST, short glosses, and the word book file reader | yes |
| `verify-study-outbox.mjs` | Study record outbox (`app/src/services/studyOutbox.ts`, BUB-654), module only: offline answers, dictations and review ratings are sent later with their original time; one refused or failing record never blocks the rest; captive-portal pages, 401, 429 and 5xx keep the record; records stay with their account; a dictation is followed by its review card, after the attempt; saving a dictation again edits the same record; the two older local queues are adopted | yes |
| `verify-study-outbox-pages.mjs` | Study record outbox on the pages (Chromium, real word-review runtime): 单词复习 and 今日听力 offline at desktop and phone width, resend from another page, remembered cards stay away, forgotten cards come back at the end of the round, two tabs resending at once record each answer once, account switch. An optional directory argument saves screenshots | yes |
| `verify-listening-republish.mjs` | Listening answers sent after the paper was published again (BUB-654), two synthetic publications through `POST /api/listening-attempts`: an unchanged question counts on the current version and its current answer, reordered options change the letter by text, a changed question is skipped alone and logged, an unknown version is refused, 自记错题 still refuses the whole batch | yes |
| `verify-server-routes-reachable.mjs` | No registered server route is shadowed by an earlier route with the same method and address; two differently written patterns that overlap are not detected (BUB-654) | yes |
| `verify-workshop-documents.mjs` | 字帖 documents and PDF: per-user isolation (another user's id is 404), quota and 128 KB limit, optimistic-lock 409, one PDF per user lease, roster skips other teachers' students, 60-student/200-page limits refuse before rendering, and a real Chromium print with JavaScript off and outside requests blocked | yes |
| `verify-docked-sheet-mobile.mjs` | Docked sheet on a phone (listening notebook, iPhone 13 Chromium, synthetic fixture): touch drags on the handle never stay in dragging state and settle on the nearest snap (including a slow release just short of half), pulling up from peek shows one player, and 上一段/下一段 stay above the sheet at half and peek | yes |
| `verify-otter-index.mjs` | Otter dictionary occurrence index (otter.sqlite): offsets agree with the lookup path, ambiguous and shared-form candidates, staff-only soft-published papers and answer-only rows stay hidden, sense annotations re-apply by anchor and block hash, deferred recomputes survive restarts, the server reconcile waits for the backfill and follows soft publish, Owner publish and withdrawal; form-bases.json (found → find) is not stale; senses that can only show a cut-off sentence or one full of blanks never grow in number (`paper-dictionary/otter-index/better-examples.mjs` finds them better ones; `missing-examples.mjs` beside it fills senses that have none) | yes |
| `verify-otter-stat-deltas.mjs` | Otter dictionary counts by position deltas: publishing, withdrawing, revising a paper and sense write-backs move entry_stat, sense_stat and the representative flags only for that paper's places (and the same text in other papers), and the result equals a whole-library recompute, also after 200 random steps; the drift audit finds and fixes an edited count | yes |
| `verify-otter-stat-deltas-random.mjs` | CI part of `verify-otter-stat-deltas.mjs`: builds the library paper by paper, then the 200 random publish/withdraw/revise/visibility/twin/sense steps against a whole recompute | yes |
| `verify-otter-stat-deltas-rest.mjs` | CI part of `verify-otter-stat-deltas.mjs`: every step but the random 200 (publish/withdraw/revise, same-text twins, sense write-back, drift audit, negative counts, fast lists, writer, backfill, worst-case slices) | yes |
| `verify-otter-incremental.mjs` | Otter dictionary incremental rebuild: an entry change rebuilds only the papers whose text holds its tokens, and every table (occurrences, strays and their lemmas, stats, representatives, sense annotations) equals a full rebuild with the new entries; the one-time switch keeps every paper; a needed full rebuild is held by default | yes |
| `verify-otter-blank-lookup.mjs` | 带空段落查词 (BUB-585)：28 份真实卷用真的索引器建侧库，完形、语法填空、七选五每个词和短语都要从页面位置对上侧库的行，反过来也要对上；空的几种写法、合段的两半、改过字的段落（必须仍算 stale）各有样例；词汇报告按卷面取的每篇正文和侧库的指纹相同（BUB-634） | yes |
| `verify-otter-joined-paragraphs.mjs` | 合段和切句 (BUB-603)：卷面合成一段的几截按一块进索引，重建时判过的义项和误配标记跟着换位置，一处不丢不错，拆回去也对；点词在重建前后的两种库上结果一样；旧链接和生词本锚点还落在原来的词上；切句的正反例 | yes |
| `verify-otter-reworded.mjs` | 改字重发 (BUB-720)：没改到的词的判义跟到新原文，改了的、紧挨着改动的、重复认不准的留在原处写日志，改回原字又显示；以前的存量按旧版原文或同一句别的判义挂回，新判的不让位，能撤回原样 | yes |
| `verify-otter-phrase-recall.mjs` | 短语召回的金标 (BUB-509)：otter-data/occurrences 里判过义的约 1.9 万处短语，用当前词条和匹配器在原句上重跑；没匹配上（nomatch）和被别的短语抢掉（beaten）的数目只许降，变多就列出词条和句子。另有 Agent 判过的 9,215 处逐行对账（BUB-568）：丢一行就报错并列出来，全部金标在项目共享目录，仓库里只放一部分 | yes |
| `verify-otter-entry-sources.mjs` | 词条页例句出处 (BUB-479): the publication reader reports each paper as open, closed (not in production, or soft-published to a non-staff reader) or gone (withdrawn), so an entry example links only to a paper the reader can open; example-less senses get at most one index sentence each, skipping ambiguous rows, closed papers and too-short sentences, and nothing while the index is not ready | yes |
| `verify-otter-insights.mjs` | Otter dictionary tier 2 (passage vocabulary difficulty, collocations, cloze co-options, heard-in-listening clips): known words follow the shared stray classifier (textbook-only entries stay off-syllabus, compulsory-education list words count as known); group types with a quartile spread under 3 points get no band; per-paper band cache never serves a staff paper to the public, even when a paper is rebuilt mid-run, and one paper blocks the event loop under 50 ms; an ordinary judgement recomputes no band and starts no scan, settling an ambiguous place recomputes only its paper, papers judged during a run keep their label (BUB-563); collocations dedupe reused passages and skip existing phrases; clip URLs stay on the whitelist; soft-published papers stay staff-only | yes |
| `verify-otter-insights-worker.mjs` | Otter tier-2 worker (12-11 production stall): on a 300-paper synthetic library with the real entry directory, the routes hand off to the worker within 50 ms on a cold start and on the first word-page request after a restart; bands are computed in the worker, written to disk (temp file then rename) and read back after a restart without recomputing; a damaged or foreign cache file is recomputed in the worker; after a restart the first run starts without a visitor and old results are served until it ends (BUB-563) | yes |
| `verify-vocab-report.mjs` | 词汇报告 (BUB-634)：「词表」正文的超纲词和报告标红的词逐词相同；真的完形和语法填空建索引，选项、答案的位置和义项都不返回，去掉答案重建报告一字不差；没登录 401，软发布卷、版本对不上、算的时候撤下的卷 404；没判的词和义项都报数；六类合计 100%；换对照来源不动归类和比例；真题区间表按规则选卷、不和自己比、分档和端点对得上，没核完或正文不全的不比，题库里有符合规则的真题不在表里只提示；三张判断表里没有考题句子、定义原文和课本释义。页面显示待核的篇和报缺命令报的篇两个方向都相同；带 `--judgments <原料>` 时 37 份真题和离线判定逐词对（原料不在仓库） | yes |
| `verify-vocab-report-page.mjs` | 词汇报告页和三个共享组件 RangeStrip、PeerDots、SegmentBar（1470 宽和 390 手机，造的数据）：读屏念「原文词数 417 词，真题 267 到 344，超出 73 词」；超纲词写个数和「多于百分之几的真题」，小 i 里有口径，同一家并成一条；从「本篇词汇」进来那一篇开着；点词的链接带齐段、句、句内位置；没核完的篇不出占比，正文没录全的不比；打印一张 A4，放不下写「还有 N 处见网页」；手机不横向滚动，出界多时略微出界的收起 | yes |
| `verify-passage-locate.mjs` | Paste-a-passage source finder (passage-locate.sqlite): winnowing finds any 8 shared consecutive words, blanks/filled answers/typos still match without leaking answers, same passage clusters with gaokao first, listening transcripts unquoted, members see only public current versions, soft-published shown to staff as unpublished, stale versions and rate limit refused, index stays building until a full pass, flag off by default; the index is built and queried in its own thread (BUB-650): same content as a one-thread build, papers withdrawn or made staff-only are gone before the reconcile, a slow, crashed or stopped thread answers 503 and the home search falls back to the old search | yes |
| `verify-otter-sense-queue.mjs` | Otter sense-judging queue and write-back (synthetic otter.sqlite): per-paper pending items with ambiguous groups, Agent budget and the mock-only single-sense shortcut; write-back rejects unknown senses, non-candidates, empty or stale block hashes and settles ambiguous groups; a paper's list is built in steps in the worker: a word lookup sent halfway is answered within 100 ms and before the list, whose bytes equal the unstepped one (BUB-567); routes admit only Owner humans and import accounts and answer 503 before the index is enabled; shared-forms.json covers every homograph in the entry data | yes |
| `verify-otter-name-marks.mjs` | 专名标记 (contract §7.9, BUB-564): only Owner humans and import accounts, dry run first, a stale plan is refused, a batch is revoked by ruleVersion; stats and generation stay put and the marked places leave the sense queue; a reworded paper carries a mark, or leaves it hidden and logged when the name or the words beside it changed; `replace` turns a wrongly judged word into a name in one transaction and its undo restores every row; the listening pages find a mark by the words around it; the weekly export carries the marks | yes |
| `verify-otter-sense-switches.mjs` | 换词条 (contract §7.10, BUB-401): a judged place moves to the other entry of a shared spelling in one transaction, `agent` judgements included, only when the old sense still matches and both entries are registered in shared-forms.json; both entries' counts equal a full recount; a rebuild, a repair and a reissue keep the new entry; the undo restores every row as it was | yes |
| `verify-shared-form-review.mjs` | 共有词形变了，旧判要重看 (contract §8.1, BUB-401): fails when shared-forms.json differs from the reviewed copy, naming the spellings; also tests which old judgements get listed for a new spelling, an added, withdrawn or merged entry | yes |
| `verify-otter-sense-misfits.mjs` | Otter misfit marks (contract §7.5, synthetic otter.sqlite): only Owner humans and import accounts, dry run first and read-only, a stale plan is refused; a marked row leaves counts, passage hits, stem_hits and occurrence lists and comes back on revoke plus re-match, with a whole recompute finding no difference; already-judged rows are refused; clear touches only automatic senses; revoke/clear cap the papers waiting for a re-match at 15 and writes go a few papers per transaction | yes |
| `verify-otter-sense-moves.mjs` | BUB-561 withdrawn homograph senses (contract §7.8, synthetic otter.sqlite): every annotation moves to the target entry, merges in place, or goes back to pending, and the counts balance; dry run and refused runs write nothing; after the re-match every table equals a full build and a stats audit finds no difference; undo restores every table, refuses when an old sense is gone, keeps places judged since; a stop before the re-match is caught up; click lookup and review cards follow a moved sense and never show the first sense for one without a target; `requeue` takes back only the places the caller names, all or none (BUB-714) | yes |
| `otterAsyncLoad.test.mjs` (`server/paper-dictionary/`) | BUB-491：捕获服务器又在主线程上一次同步读完整个词条目录（冷启动卡 0.7 s、判义首读卡 0.5 s）：异步打开和同步打开对全部真实词条逐字段相等（词条、查找、搜索、卷名、判义投影、课标档），判义队列和看板读到的和各自原来读的一样，打开时事件循环单次不超过 100 ms，加载失败会报告并按间隔重试，词典关掉时不加载也不等；请求拦截只拦词典路由和生词本、听写的 POST，加载中等待后回 503、失败立即回 503，监听方抛错不打断重试，关闭后不再重试 | yes |
| `wordAudio.test.mjs` (`server/paper-dictionary/`) | BUB-785：单词录音挂错读音、对不上的还给播放键、挂接表没跟着词典重算；重录用后一份，held 的不挂；录音接口只给目录里的文件，支持分段，404 不缓存；核对音频目录能认出缺的、坏的 | yes |
| `verify-sense-assets.mjs` | BUB-519：捕获义项资产表（词典和背词共用的词图、图注）和下一批词图排队与生成脚本不一致、资产表校验出问题（义项不存在或被并走、定了不配图却有图、场景图没图注、文件不在），以及词条接口给了不能显示的图或在表没读好时阻塞 | yes |
| `verify-teaching-example-senses.mjs` | BUB-566：捕获教学例句没判过义项或改过没重判、判到或教学义对照表指到已撤的义项，以及背词卡和出卡规则重算的不一致、某张卡一句例句都没有；上线用的精简词书（BUB-698）里有已撤的词义、标不出目标词的例句、取自选项或题干的真题句、不成句的真题句、目标词后面紧跟中文注释的例句、重复的选项或缺的图和录音 | yes |
| `sense-assets/verify-image-batches.mjs` | 词图批次共性检查：捕获 020 起缺 draw.clue 或 clue 不在画面说明里、例句缺中文或句末标点、小写开头、粘连词、真题句和词典漂移、020 起同句挂两个义项，以及整个撤图的义项还在别批出图、定了保图例外的义项又出轮换图；数值义项、颜色词、声音和光、指点动作只报警告 | yes |
| `verify-release-data-paths.mjs` | BUB-520：捕获 server/、shared/ 代码读 data/vocabulary 或 data/sql 下的仓库文件（生产 release 的 data/ 是共享目录的链接，部署不更新，读到的是 2026-08 的旧副本），以及服务端读的六个词表文件回到 data/vocabulary/ 或 .gitignore 新放进仓库的 data/ 子目录没登记 | yes |
| `verify-vocabulary-program-response.mjs` | 词汇课程接口的回包（BUB-706）：每批不超过 50 个词条、只存压缩字节、第二次不读词条、同时来的只拼一次、内容和一口气拼的逐字相同；重新导入后马上是新的，拼到一半换词表不出半新半旧，让出时别的连接能写库；出错不留；收不收 gzip 内容都一样、没有这本是 404、中途走掉的不算出错。过生词冻结，不进日常 CI，改这个接口或 getVocabularyProgram 时本地跑 | no |
| `verify-vocabulary-visual-overrides.mjs` | 过生词配图覆盖：捕获 server/vocabulary/visual-overrides-v1.json 和词书（build-vocabulary-visuals）不一致、覆盖的图文件不在、读库时没换图或没改成 direct-sense（单词纸会略掉图），以及没覆盖的词条被误改。过生词冻结，不进日常 CI，改过生词读路径时本地跑；表的一致性由 verify-sense-assets 带上 | no |
| `verify-otter-3000-program.mjs` | 獭獭 3000 词和獭獭阅读关键词（BUB-793）：名单条数、不重复、编号，以及新模拟卷按卷名归到哪一类、按超纲词数收不收 | yes |
| `verify-otter-phrases-program.mjs` | 獭獭短语（BUB-793）：801 条的例句和图对得上，例句填空挖得出空、拼回去还是原句、听写答案的词不粘连 | yes |
| `verify-stray-word.mjs` | Off-syllabus (超纲) classification and extra entries: contractions, inflections, derivations and compounds of curriculum words are told apart from off-syllabus words; junior-school list marks count as known; ecdict-lemmas.json and extra-entries.json match their content hashes (no hand edits) and never duplicate a w: entry; extra entries sync into otter.sqlite by version and stray lemmas refill when the classifier version changes | yes |
| `verify-off-syllabus-stable.mjs` | 超纲口径前后对比 (BUB-596)：补词条、改释义后，仓库样卷的本卷超纲词、篇章难度档位和单元包超纲词跟基线（scripts/paper-dictionary/off-syllabus/baseline.json）逐词比；失败说明多了、少了超纲词或难度变了档，会列出卷子和词。确实该变的逐条看过再 `--update` 重写基线 | yes |
| `verify-otter-frozen-bands.mjs` | 冻结的阅读难度 (BUB-596，临时)：补词条后，冻结时已有的阅读篇仍显示原来的覆盖率和档位（otter-data/frozen-bands.json，先按正文指纹认）；重发改错字、补表格的篇按题组编号沿用旧档（BUB-732），换了文章或旧档只按小半篇算的现算，分界线换版本时冻结作废。推词条或全量重建之前，先在服务器上用线上那一版跑 `paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --check`：只有题组编号换了、丢了旧档才算没过，沿用和按现算的篇会列出来；要补就用 `--add <输出>` 写进文件再推。切换口径时删掉那个文件 | yes |
| `verify-listening-precision.mjs` | 看原文听 + 精听播放器 (listening notebook review, Chromium, synthetic notebook + silent WAV): each transcript sentence's text equals the source exactly and mark pieces never nest; tapping a word with connected-speech marks lists every mark on it and plays only that clip; ← → ↑ space R move between sentences and cycle the loop 3/5/always/off, ignored while typing; a 3-time loop and 句末停 stop at the sentence end; rate and layer toggle are remembered; a paper without marks shows no legend | yes |
| `verify-listening-line-wraps.mjs` | 听力句印刷折行 (shared/listening-sentences, BUB-478): a printed line wrap is not a sentence boundary on import, already split sentences are merged on read (head id + mergedIds, both passes, translations, connected-speech marks shifted), a long pause or speaker change keeps them apart, the paper-asset route serves listening-analysis-v1.json merged, and re-merging a stored analysis carries translations by range while authored ones match by id | yes |
| `verify-listening-printed-marks.mjs` | question numbers printed in a listening transcript (`[6] Sorry…`, `[8]②`, BUB-638; `…attention. (5)`, `(8,9)`, `(Q5)`, `⑥I just…`, BUB-665): removed on read only for questions of that segment whose quote the page numbers itself, other brackets and circled footnotes kept, the translation follows, sentence offsets, quotes and connected-speech marks move with the text, the stored analysis is untouched, and the paper-asset route and the companion PDF use the same rule | yes |
| `verify-essay-paragraphs.mjs` | the paper's own model essay on a writing lecture (BUB-667): line breaks inside a paragraph declared in source-references are joined on read, wording and marks never change, a paragraph not found exactly once keeps its lines, unofficial essays are ignored, the stored file is untouched, and the paper-asset route and the teacher print of a draft give the same text | yes |
| `verify-listening-share-page.mjs` | Public listening notebook share page (iPhone 13 and 1440 desktop Chromium, synthetic fixture): answers, transcript and lecture stay hidden until a whole material is submitted, the review request carries exactly that material's choices, a failed review can be retried, a reload in review re-fetches with stored choices, a revoked share shows no retry, and only `/api/public/` is called (plus connected-speech marks, never before submit) | yes |
| `verify-material-practice-machine.mjs` | Pure transitions of the listening material practice state machine (`materialPracticeMachine.ts`): opening phase, pick/check/skip/redo and which answers get re-saved, exam-style single play, select/dictation/sheet snaps, share-page unlock flags, question results | yes |
| `verify-listening-mistakes-route.mjs` | 我的错题 on its own address (1440 desktop Chromium, synthetic fixture): the old `notebookId=mistakes` address is rewritten to `?view=mistakes` keeping the 去听一遍 target, which opens in review with the recorded choices; 回到错题列表 and the topbar back close the item first, then go to the notebook list whose 我的错题 row links to `?view=mistakes`; the 弱点概览 (shared SkillBar, `GET /api/listening-skills`) starts collapsed, lists stem types seen ≥3 weakest first, gives only the weakest 只看这类错题 (filters the list, chip clears it) and remembers being open | yes |
| `verify-listening-phone.mjs` | 听力手机端（BUB-648，iPhone 13，合成数据）：新学生的听力首页先给一段短对话，也能直接找题；找题断网能重试、能翻页、练完回到原处；整理时几段一次换到别的题本并能撤销；今天重练只练到期的，不露上次的答案，顶栏说第几段；进度格没练过空、上次有错半格、上次全对整格，超过 20 段的长条也一样 | yes |
| `verify-listening-notebook-progress.mjs` | Listening notebook progress and practice records (1440 desktop Chromium, synthetic notebook): 题单 rows show 练过 N 次 · 上次错 M 题 from `GET /api/listening-progress/units?notebookId=` (没练过 otherwise); a check sends one attempts batch through the outbox right away (also when the outbox was empty at page load) with client ids and the practice session, and the row counts it at once; a failing progress endpoint leaves rows without progress and the page working | yes |
| `verify-paper-dictionary.mjs` | Paper dictionary lookup (#486): word-token classification, form-index lookup and ambiguous entries, audio license/author/dialect rules, same-origin mirrored Commons audio (no direct Wikimedia URL served, mirror files exist and stay under the 60 MB budget), gaokao badge and synthetic-audio fallback, learner-IPA notation, 本文义 sense-pick (the circled word only, not the following words; qwen-mt-flash must copy one listed gloss of that word or the card stays unmarked; shares the translation key/ledger/rate limits, cache and budget paths), lookup+sense route CSRF/auth/rate-limit/byte caps, browser harness for the 查词 toolbar → dictionary card flow incl. 本文义 gating and sense-pick-off | yes |
| `verify-word-breakdown.mjs` | Word breakdown cards and lookup fallbacks (BUB-518): runs the paper-dictionary unit tests CI would skip (wordBreakdown, wordGuess, numberCompound, formSense, segment, otterSearchFallback, exampleMark): derivation/compound breakdowns only for words judged transparent, rootOf rows link the related entry, stray-gloss side-table senses merge in context order and opaque side-table words show no breakdown, number/measure compounds, spelling-variant and phrase-start fallbacks; stray-gloss daily increment (ledger exclusion, answer checks, blind-review settling, -ise/-ize forms, candidate filter) | yes |
| `verify-paper-vocabulary.mjs` | 本卷词汇（獭獭第五期）：六类归类规则（熟词生义、完形/语法填空考点、低频课标词、短语、超纲词；判完的篇跟着词汇报告，没判完或要不到报告照旧）、虚词和初中词默认不勾、听写只收课标非虚词、空号标记与答案填回、考点只给有答案权限的人、读不了的卷被拒、底座就绪时按 viewer 取行并用 git 判义和答案补空、缓存随底座代次失效；一次要几百个词条时不读词条文件（小卡和词条文件凡是读到的字段都一样），接口分步算：底座中途换代就重算、卷中途撤下就不给、同时来的只算一次；词汇报告和开卷同时开始，报告先回来也要等判过能不能读 | yes |
| `verify-paper-canonical-detail-screen-consumption.mjs` | Prevents the detail Screen from falling back to caller-shaped paper meaning instead of the confirmed Canonical consumer projection | yes |
| `verify-list-groups-perf.mjs` | list-groups-perf: `GET /api/question-groups` N+1 fix — parity of `getPrintReadyByGroupId(db, ids)` batch judgments vs. calling `isGroupPrintReady(db, id)` per id over every question group in the real local `data/question-bank.sqlite`; `selectQuestionGroupCards` no longer contains a per-row `isGroupPrintReady(` call and uses the batch function instead; batch call over all question groups completes in <1500ms. Requires the real local corpus; see manual instructions above | no (manual corpus audit) |
| `verify-add-to-draft-feel.mjs` | add-to-draft-feel: client `addGroupsToBasket` no longer `await refreshQuestionGroups()` (source assertion) and does patch `draftPaperButtonState`/`currentDraftPaperId` optimistically before the add request resolves; server `getDraftPaper`/`getDraftPaperItems` calls the injected `selectQuestionGroupCards`/`getPrintReadyByGroupId` exactly once for a 5-item draft (behavioral, real `ensureUserDatabaseShape` user DB + real store, was once per item before) | yes |
| `verify-draft-student-field.mjs` | draft-student-field (E4): `draft_papers.student_label` additive column — source backstop proving `buildDraftPaperExportInput`/`buildDraftPaperBlocks`/print-renderer.mjs never read it (paper-face hard boundary); behavioral against a real `ensureUserDatabaseShape` user DB confirming the shared migration does NOT add the column (store-owned, lazy `ensureStudentLabelColumn` ALTER); a hand-built pre-existing column-less `draft_papers` row survives the lazy migration with `studentLabel: null` and an untouched title; create/update/get/list round-trip (with label, without label, whitespace-only normalizes to null); idempotent against a re-run of the shared migration | yes |
| `verify-draft-workbench-visual-unify.mjs` | draft-workbench-visual-unify (design review 26/40): `DraftPaperWorkbench.css` has zero non-whitelisted palette hex (only `#ffffff` foreground-on-accent/dark, matching App.css's own `.primary-button` convention, is exempt); `.draft-a4-sheet` carries a real ink-tinted Resting-tier `box-shadow` (D1); `.draft-workbench-shell` background resolves through `var(--surface)` (D3); the export menu is a custom floating panel — no `<details>`/`<summary>` JSX, `aria-expanded` wired to state, Escape + outside-click dismiss, right-anchored panel with a Floating-tier shadow and `max-width: calc(100vw - 32px)` so it can't clip past the viewport (D5); the save-space dialog's submit button carries `className="primary-button"` and the shared ghost-button selector explicitly excludes `.primary-button` so specificity doesn't clobber it (D2) | yes |
| `verify-paper-blocks-numbering.mjs` | Paper block numbering | yes |
| `verify-paper-export-flow.mjs` | Export flow | yes |
| `verify-paper-export-payload.mjs` | Export payload | yes |
| `verify-print-renderer.mjs` | Print renderer；刀⑤ Chunk B 起含 @page 边距/页脚页码/行距/字体栈 token 化断言 + paperBlankPattern 挖空样式与写作答题区断言 + 真实 paper-2026-i 资产行为级挖空计数与真 PDF 字节冒烟（PA F2，非合成样例） | yes |
| `verify-figure-render.mjs` | figure-render cut (fig-token P0): manifest-driven (zero hardcoded figure id), scans every published `figures/manifest.json` and exercises the live Screen/detail/Print-PDF paths on real paper-2026-i data — paperAssetSurfaceAdapter.ts textMap figure resolution + PaperSurface.tsx source-structure branch, the detail-page `<pre>` path (`passageFigureSegments.ts`), and print-renderer.mjs (`imageMode: 'web'`/`'file'`) covering PDF/A4 预览/草稿卷预览. Plus: MF-4 paragraph-initial invariant re-asserted against published data, a whole-library anti-pattern sweep (all 33 papers, zero raw `[表: fig-`/`[图: fig-` in any rendered output), the "no manifest hit → placeholder card" path on a real no-manifest paper-asset group, and backward-compat controls (omitting the new optional params reproduces pre-cut byte-identical output) | yes |
| `verify-draft-pagination-renderer.mjs` | draft-desk-b step1 (MF-2): same synthetic multi-page fixture rendered three times through the shared pinned full Chromium; asserts stable page count/group landing, normalized paginated HTML determinism, script removal, and real PDF bytes. Runs as a dedicated `e2e` step outside the `verify-ci` registry. | yes (E2E seam) |
| `verify-draft-pagination-perf.mjs` | Local-only warm-render latency and event-loop probe against the shared full Chromium; excluded from CI because an absolute timing ceiling would be noisy on shared runners. | no |
| `verify-draft-pagination-dom-contract.mjs` | draft-desk-b step2 (MF-3): real shared-Chromium proof of page-count/group mapping, split-fragment merging, no marker leakage, fail-loud mismatch, real figure pixels after data-URI inlining, and (BUB-325) that the web-font preview swap lays text out identically to the paginating OTF faces via `verify-paper-web-fonts-layout.mjs`. Runs as a dedicated `e2e` step. | yes (E2E seam) |
| `verify-paper-web-fonts-layout.mjs` | BUB-325: lays 20k+ characters in all four Latin styles and both Han weights out under the embedded OTF faces and under the workbench preview's font URLs, requires identical glyph boxes, and caps a typical paper's font download. Called from `verify-draft-pagination-dom-contract.mjs`; also runnable alone. | via dom-contract |
| `verify-draft-pagination-cache-trigger.mjs` | draft-desk-b step2/3 (MF-4 / DP-title): `draftPaperPaginationSignature`'s field sensitivity (the pagination cache's entire hit/miss decision) — layout edits (reorder/add/remove item, toggle `pageBreakBefore`, swap `groupId`, `versionType`) AND **`title`** (DP-title Option B, owner ruling 2026-07-12 — title is baked into every page's printed footer) change the signature; non-layout edits (`studentLabel`, an item's `updatedAt`-only bump) do not. No Chromium needed (plan.md step2: "行为断言,不用浏览器") — the cache-hit decision inside `getDraftPaperPagination` is this one signature-equality check. Also a source-structure backstop confirming `getDraftPaperPagination` actually wires to `draftPaperPaginationSignature` (not `draftPaperPrintSignature`, retired in step4 along with the old Vivliostyle-line 30s cache — `exportDraftPaperPdf` now goes through `getDraftPaperPagination`/`draftPaperPaginationSignature` too) | yes |
| `verify-draft-chromium-pool-lifecycle.mjs` | chromiumPool `getContext()` lifecycle guard (Detail #368): a connection-preserving `newContext()` failure must close the live browser instead of leaving it reachable-but-contextless for the next acquire to overwrite and orphan; next acquire relaunches exactly once and recovers. Stubbed playwright-core at the module-cache seam — no real Chromium | yes |
| `verify-chromium-queue-limits.mjs` | Shared Chromium queue limits (B9): a full queue refuses at once, a ticket waiting past its limit gives up and never renders, a ticket whose client disconnected (request signal or explicit) is dropped, a started render finishes, refusals map to a retryable 503 in Chinese, counters return to zero | yes |
| `verify-runtime-state.mjs` | B4 host-wide coordination state (`server/runtimeState.mjs`): four real processes share one request budget and admit exactly the limit, fixed windows restart, a vocabulary print job written by one process is read by another (owner-bound, expiring, deletable), development runs stay private per process, production defaults beside the user-data database, and an unusable file falls back to memory. See `docs/architecture/in-process-state.md`. | yes |
| `verify-reorder-suggest.mjs` | Live shared-Chromium proof of draft-paper-v2 step 1 (the name is kept for the CI wiring; the `reorderSuggestion.mjs` module is deleted): the reorder-suggestion and pdf-editions routes are gone, stale `?edition=` / `?check=economy8` / `{ edition }` requests get a refresh message, `pagination?product=student` is one cached zero-write 小四 render whose PDF carries `x-paper-page-count`, 前置分页 moves a mid-page group to the top of a new page in a single-source and a mixed-source draft, and the workbench shows no reorder card or 「PDF 版本」 control. Runs as a dedicated `e2e` step. | yes (E2E seam) |
| `verify-friendly-export-warning.mjs` | Draft export route and workbench notices on a mocked API: the print-pdf route takes `{ product }` and reports the page count; the 导出 menu offers only 学生卷 / 答案; a finished notice clears on a content change and stays gone after changing back; an export finished after a same-draft edit still reports its file or its error with 重试; a draft switch drops the previous draft's export result; 重试 hands focus to 导出. Runs as a dedicated `e2e` step. | yes (E2E seam) |
| `verify-a3-imposition.mjs` | Shared-Chromium proof of A4 zero-diff, A3 face/sheet pairing and seam mapping, then real live UI clicks for movement, pagination, rail/scrollspy, responsive overflow, and A4 restoration; the workbench must not request the retired reorder, pdf-editions, economy-check or edition endpoints. Runs as a dedicated `e2e` step. | yes (E2E seam) |
| `smoke-golden-path.mjs` | Golden path browser smoke in the natural Verify workflow. | yes (E2E seam) |

## Process / workflow gates

| Script | Scope | Runs in CI? |
| --- | --- | --- |
| `verify-cut-artifacts.mjs` | Multi-session contract check: `node scripts/verify-cut-artifacts.mjs <cut-dir> <tier>` requires a non-empty `spec.md` or legacy plan for medium/large work; Matt-native flow has no standing CR/RM/cut-note artifact gate | no |
| `verify-c8-forbidden-scope.mjs` | C8 cut-specific forbidden-scope audit (historical) | no |

## 补登记的检查（BUB-589，2026-12-22）

这些检查以前没登记进 CI。没登记的检查改了页面也没人知道它已经过时，所以现在每个检查都要么登记，要么写进 `lib/manualChecks.json` 并说明为什么只能手动跑（`verify-architecture-housekeeping.mjs` 会查）。

| Verifier | Distinct failure caught |
| --- | --- |
| `import-pipeline/answer-only-coverage.test.mjs` | 捕获答案页版面核对漏掉折到下一行的答案、把空格子的题号当答案吃掉，或把相邻列当成同一列 |
| `import-pipeline/batch-agent-isolation.test.mjs` | 捕获批量导题起的 Agent 又能连上 MCP |
| `import-pipeline/batch-agent-timeout.test.mjs` | 捕获批量 Agent 超时后只杀父进程、不记截止时间或丢了重试回执 |
| `import-pipeline/batch-no-listening.test.mjs` | 捕获批量备料没把「原卷无听力」的声明传给单卷入口，改靠有没有音频来猜 |
| `import-pipeline/batch-rework.test.mjs` | 捕获返工复查只答一部分、SHA 不对或交空稿时，原来的疑点被悄悄放行 |
| `import-pipeline/blind-solve.test.mjs` | 捕获独立做题的请求带出官方答案、两遍都不同的题没停给人看，或改了题面却沿用旧结果 |
| `import-pipeline/fast-products.test.mjs` | 捕获无听力卷的产品种类改由音频文件有无决定，或有听力卷少出产品 |
| `import-pipeline/finish-owner-listening.test.mjs` | 捕获收尾步骤在校验失败或缺切分绑定时覆盖 Owner 已判的听力切分 |
| `import-pipeline/lib-text-gate.test.mjs` | 捕获断开的段落、断词、破折号没拦在第二轮派工前，几项问题没合成一张停单，或合并后的续跑命令丢了某一项的参数 |
| `import-pipeline/lib-figure-recut.test.mjs` | 捕获题图框画窄没停下、重截没用原卷分辨率、换了框或图却沿用上次的看图确认，或只重截的图被记成定稿 |
| `import-pipeline/lib-figure-drawing.test.mjs` | 捕获新题图的字、数字、线条或位置和原卷不同却没指出来，重截图又被贴回图里，或选项字母印了两遍 |
| `import-pipeline/inline-blank-gloss.test.mjs` | 捕获空格旁的中文注释、引号被误判成缺空格，或英文单词贴着空格被放过 |
| `import-pipeline/asr-slot.test.mjs` | 捕获语音识别的占位锁提前释放、丢掉退出码，或先建了识别器要求独占的目录 |
| `import-pipeline/lib-listening-cut-snap.test.mjs` | 捕获听力切点落在提示音里、切掉尾音，或把本来就在静音里的切点挪走 |
| `import-pipeline/lib-listening-speakers.test.mjs` | 捕获同性别或独白被硬标男女，或句数对不上仍套用说话人标签 |
| `import-pipeline/listening-cut-padding.test.mjs` | 捕获切点缓冲不是 1 秒、越过相邻停顿的中点，或移动了首末词 |
| `import-pipeline/listening-draft-cuts.test.mjs` | 捕获十段材料切分漏掉听错的「Text N」报幕、接受乱序报幕，或长材料没切在第一遍 |
| `import-pipeline/listening-equivalences.test.mjs` | 捕获序数、钟点、年份、金额读法的等价表越界（把不同的数当成同一个） |
| `import-pipeline/listening-verdict.test.mjs` | 捕获听力报告只印机器规则的待核数，不印 Agent 已逐条判过的结论 |
| `import-pipeline/writing-givens-replay.test.mjs` | 捕获合段或改拼写后，写作框补的称呼、落款对不上原文仍被沿用，或对不上时原来那份丢了 |
| `import-pipeline/listening-owner-review-pack.test.mjs` | 捕获 Owner 听力审核包的句子、切点或试听片段和封存证据对不上 |
| `import-pipeline/listening-page-join.test.mjs` | 捕获跨页断开的英文话轮没接上，或把句末、冒号后和中文也接在一起 |
| `import-pipeline/listening-recut.test.mjs` | 捕获重切时把报幕和中文当成边界词，或切点越过相邻材料仍被给出 |
| `import-pipeline/listening-replay.test.mjs` | 捕获只看切片的重放把「顺序不可知」当成真失败，或顺带放行播放 |
| `import-pipeline/listening-evidence.test.mjs` | 捕获听力证据瘦身后丢了失败观察，或缺失、损坏、越界的诊断文件仍被接受 |
| `import-pipeline/listening-segment-rule.test.mjs` | 捕获切分规则把缺尾巴当成错、三遍读法漏判，或外侧边界有争议仍放行 |
| `import-pipeline/listening-silence-replay.test.mjs` | 捕获停顿不是来自 FFmpeg 静音检测仍被采信，或改过的停顿重放后仍通过 |
| `import-pipeline/listening-segment-pipeline.test.mjs` | 捕获切分产物不符服务端契约、重编码动了 Owner 的改判，或证据不足仍硬切（BUB-181） |
| `import-pipeline/listening-transcribe-routing.test.mjs` | 捕获两个转写入口发的参数不一致，或读到旧参数的缓存 |
| `import-pipeline/listening-transcript-check.test.mjs` | 捕获转写核对在重复短语处改错位置、丢了说话人，或换人处的疑点没送听审 |
| `import-pipeline/lib-listening-recording-check.test.mjs` | 捕获听力原文和录音对不上却放行、改了原文或切点仍认旧记录，或没碰听力的旧卷返修被误拦（BUB-687） |
| `import-pipeline/listening-window.test.mjs` | 捕获识别时间的边界取整误差被判失败，或真正的时长漂移被放过 |
| `import-pipeline/local-review.test.mjs` | 捕获本地审核台在持锁进程被杀后起不来、重复起监听，或几份运行目录串了 |
| `import-pipeline/listening-submit-numbering.test.mjs` | 捕获听力原文里的中文编号条目没报出来，或误伤英文引文 |
| `import-pipeline/listening-boundary-safety.test.mjs` | 捕获听力边界越过别的已计时语音（如「Text Two」），或把同一次发音当成两次 |
| `import-pipeline/listening-fuzzy-anchor.test.mjs` | 捕获模糊锚点放过增删词、两处替换，或题目选项里的关键词被换 |
| `import-pipeline/listening-owner-edge-rule.test.mjs` | 捕获边上孤立词的放行超过三词、1.5 秒，或两台识别都听到时仍放行 |
| `import-pipeline/listening-spoken-projection.test.mjs` | 捕获「原文」标记、停顿秒数没从朗读文本里去掉，或顺手去掉了别的括号内容 |
| `import-pipeline/mark-redo.test.mjs` | 捕获补画划线词时改了别的标记、和当前回执对不上仍推送，或词的位置映射错 |
| `import-pipeline/nck1-producer-version-cache.test.mjs` | 捕获换了生产版本后仍命中旧缓存（会带回旧的错误原文） |
| `import-pipeline/next-queue.test.mjs` | 捕获 next.json 没给下一条命令、失败时丢了日志路径，或派给子代理的活没写 effort |
| `import-pipeline/ocr-figure-crosscheck.test.mjs` | 捕获插图覆盖率算错、豁免没绑全五个字段，或图片过期仍算过 |
| `import-pipeline/ocr-join-decisions.test.mjs` | 捕获换行、连字符、缩进的拼接决定丢了来源位置，或该送审的没送审 |
| `import-pipeline/ocr-line-roles.test.mjs` | 捕获解析分隔行、范文标题、评分标准标题被认错角色 |
| `import-pipeline/ocr-proofread.test.mjs` | 捕获 OCR 校对稿拼行、粗体、释义、图注或表格处理退化，或把疑点悄悄丢掉 |
| `import-pipeline/lecture-redo.test.mjs` | 捕获讲评返工缺稿、文件名或身份不符、答案过期仍合并，或听力卷四份 PDF 不齐 |
| `import-pipeline/lib-lecture-install.test.mjs` | 捕获新卷缺一组讲评仍能送审、装回时题面答案或题卷 PDF 变了没停，或重做时丢掉没变的旧稿 |
| `import-pipeline/lib-lecture-mark-quotes.test.mjs` | 捕获完形、语法、七选五点开后标亮的词和解析引文对不上却放行，或跨空格、带单引号、省略号、题图的对的标注被拦（BUB-825） | yes |
| `import-pipeline/lib-lecture-wide-marks.test.mjs` | 捕获讲评把译文或原文的整段都标上却放行，问整段、全文的题也被拦，或草稿格式坏了让检查先崩（BUB-824） | yes |
| `import-pipeline/lib-takes-apart.test.mjs` | 捕获不能按题组拆开存的新卷照样上传，或改已上线的卷也被这一步拦下（BUB-759） |
| `import-pipeline/lib-done-sheet.test.mjs` | 捕获线上少一个向量、一组解析、一款新 PDF 或一段听力资料仍算导完，返修后没标过期，或查不到被当成齐了；词汇报告没判的篇没点名、挡了发布，或没查成被当成不缺 |
| `paper-dictionary/vocab-report/pending.test.mjs` | 捕获词汇报告待判清单丢了发现日期、判完了还挂着，本机检出的判断表和 main 不同时加错删错，返修只改一句却要把整篇的人名重判一遍，或听力从卷面取的文字和底座的不一样 |
| `import-pipeline/lib-source-compare.test.mjs` | 捕获送审前的并排图把原卷页配到没有这段文字的产品页，或原卷有一页没配上却没说 |
| `import-pipeline/lib-source-headings.test.mjs` | 捕获校对员标的篇名没写成 title、写到了首段以外或写作题上，或标的字和段落对不上却没停（BUB-667） |
| `paper-walk/block-pdf.test.mjs` | 捕获没出或停用的新三款 PDF 被当成查过、读了别的版本的包，或核查结果没写明查的是哪个包 |
| `paper-walk/check-pack.test.mjs` | 捕获标题单独留在页底、表格或图跑到下一页的新三款 PDF 被当成没问题，正常的页尾被误报，或违反排版规则的分页方案通过 |
| `import-pipeline/lib-pdf-upgrade-pack.test.mjs` | 捕获自动出的新三款 PDF 核查没过或没跑成却留在线上，停用不成没说明，别的版本的包被停用，或判过的包又重出 |
| `import-pipeline/pdf-follow.test.mjs` | BUB-766：补落后的旧款 PDF 的命令；捕获线上不是最新一版也开做、除 PDF 外还有内容变了仍送出、多一页没等点头就送，或做失败、等点头没告诉服务器 |
| `paper-walk/look.test.mjs` | 捕获走查截图没看、只看了一部分、看的是上一次的图，仍算「Agent 看截图」跑成 |
| `import-pipeline/lib-lecture-review.test.mjs` | 捕获给复核人的阅读稿漏了题面或讲解的字、真题少一位复核、意见没有结论、采纳了没改或没写明改了哪句就放行，或复核后又改过的草稿没有重看 |
| `import-pipeline/lib-listening-lecture-review.test.mjs` | 捕获听力讲解没复核或少一位复核就建预览、采纳的意见没改或改了没重新装回就放行，或只改推荐标签也被要求重看 |
| `import-pipeline/ocr-reference-continuation.test.mjs` | 捕获参考答案跨页续行用错页边距，或缩写、人名处接错行 |
| `import-pipeline/ocr-reference-figures.test.mjs` | 捕获参考范文认错标题、多篇范文混成一篇，或缺图片字节仍截图 |
| `import-pipeline/materialization-presentation.test.mjs` | 捕获旧卷重做版式时丢了听力说明，或把长对话说明填进短对话 |
| `import-pipeline/page-limit-tiers.test.mjs` | 捕获页数上限接受没批准过的放宽档 |
| `import-pipeline/pagination-timing.test.mjs` | 捕获分页诊断改了候选顺序、吞掉错误或把整份 HTML 留在内存里 |
| `import-pipeline/proofread-ocr.test.mjs` | 捕获送审断网重试时重复提交，或版本对不上仍重放 |
| `import-pipeline/recording-transcript.test.mjs` | 捕获两份录音转写合并时改错金额，或三方不一致没留给 Agent |
| `import-pipeline/ocr-region-reobserve.test.mjs` | 捕获局部重识别坐标换算错、和旧识别重叠，或能从请求里塞进文字 |
| `import-pipeline/roster.test.mjs` | 捕获试卷名册把状态、考试年月排错，或把未知状态冒充审核通过 |
| `import-pipeline/search-metadata-redo.test.mjs` | 捕获补搜索资料时改了别的文件，或没变的文件被重新审计 |
| `import-pipeline/lib-essay-absence.test.mjs` | 答案册一行认不出就把整题范文写成「没有提供」却不停下，停单没指到那一行，或「略」和写了依据的也被拦 |
| `import-pipeline/source-reference-roles.test.mjs` | 捕获源参考的角色声明没逐字引用原文，样文标题下没抓到正文仍通过，或「【答案】」同一行的正文没拆出来 |
| `import-pipeline/timing-report.test.mjs` | 捕获导题耗时报告遇到旧回执或半行日志就报错 |
| `import-pipeline/publish-queue.test.mjs` | 捕获排队命令放进录音没念的句子还印着的卷，或发后几项没做成、搜法还没写好也勾掉（BUB-755） |
| `import-pipeline/dual-answers.test.mjs` | 捕获两套识别读得不一样的答案行没交给人核，同一题印了两个答案却自己挑一个，或核好的行没按页序拼回、漏词重词（BUB-784） |
| `publishQueue.test.mjs` | 捕获发卷队列把没弄清结果的卷重发，连着失败、弄没进程或内存超限后还接着发，或在备份、部署、判义写库时照发（BUB-755） |
| `changeSheets.test.mjs` | 捕获改动单和卷子不按先后做，同一张重复做，单子的毛病算成服务器的失败，连着做不成还接着做，别人刚定稿的版本被盖掉，附件缺了或被换过还收，备卷进程拿到密钥，或没等到出 PDF 要的内存就出 PDF（BUB-767） |
| `startMemoryAccounting.test.mjs` | 捕获网站进程启动时没有定下「堆涨四成就回收」、写错的设置把它关掉、设成 0 退不回去，或之后建的工作线程不跟着走，内存又一路涨着不还（BUB-774） |
| `loose-leaf/loose-leaf.test.mjs` | 捕获整包拆成活页再装回时，改了、丢了或挪错了内容却没拦下（BUB-756） |
| `loose-leaf/frozen.test.mjs` | 捕获导题或装订代码改了以后，已经存在服务器上的活页读不了，或同一份卷拆出不同的页（BUB-759）。红了别重新冻结样卷 |
| `loose-leaf/background.test.mjs` | 捕获后台拆活页时，每日清理删掉活页要用的内容，小库丢了还照删；装回对不上却不推手机，或在发卷、部署、备份时照跑（BUB-759） |
| `change-sheet/change-sheet.test.mjs` | 捕获改动单套到换过版的底稿上却没拦下同一处的改动，没批准的答案放行，改不成的条目当成改好，「PDF 后跟」没写明落后，或没写源参考版本的旧卷当成出错而不是去出 PDF（BUB-768、BUB-767） |
| `paper-dictionary/dict-update/verify.mjs` | 捕获词典增量更新把旧标注挂到错的位置、漏卷，或改动了没变的词条 |
| `verify-python-units.mjs` | 捕获语音识别占位锁、卷库去重、近邻判义按词形停用这三组 Python 单测退化（verify-ci 只跑 Node 文件，由它代跑） |
| `import-pipeline/verify-national-format.mjs` | 捕获全国卷新旧题型（完形 20 空 × 阅读篇数）认错格式，或没见过的组合不报错 |
| `tableCellEvidence.test.mjs` | 捕获审核页表格格子的来源证据对不上 |
| `nck1ErrorCorrectionAnswers.test.mjs` | 捕获短文改错的无标签答案没按编号拆开，或在别的标题下误收 |
| `sourceReferenceAlternateAnswerScope.test.mjs` | 捕获备用答案区段缺 OCR 字节仍接纳，或把后面的写作和评分标准重新打开 |
| `groupLexicalSearch.test.mjs` | BUB-502：捕获找题词面检索的词尾归并、单字查询、条件放宽顺序退化 |
| `groupMeaningSearch.test.mjs` | BUB-800：捕获换说法检索失效（没对上字的搜不到）、应用文被挤下去、越过条件或可见范围 |
| `groupSearchIndex.test.mjs` | BUB-502：捕获题目、选项、答案的词进了检索索引或接口返回，或不同读者看到不该看的卷 |
| `improvementLog.test.mjs` | 改进日志（查词、删篇、页面报错）写进账号、地址、分享码或题目原文，没登录的上报不限量，写满或写不进去时影响页面 |
| `verify-improvement-log-browser.mjs` | 真页面上报错、断网、查词、删篇没记进改进日志，或上报失败、总开关关掉时影响页面 |
| `searchQueryLog.test.mjs` | 找题搜索记录写进账号、手机号、邮箱或贴来的英文原文，没登录也能写，过期不删，导出把内部试搜混进老师说法 |
| `searchSidecars.test.mjs` | 捕获搜索侧库不验 Agent 身份、写到别的版本，或盖掉其他版本的数据 |
| `groupSummaryPlaceholder.test.mjs` | 捕获题组代号（占位文字）被当成概要发布，或真概要被当占位删掉 |
| `verify-agent-token-admin-browser.mjs` | 捕获管理台在服务器回的权限不符时仍显示新令牌，或报告列表翻页漏掉、重复 |
| `verify-analysis-text-ranges.mjs` | 捕获 Print/PDF 讲评的线索划线和题号位置与屏幕规则不一致 |
| `verify-analyzed-package.mjs` | 捕获整卷包校验放过不严格的 JSON、不安全路径或目标不符 |
| `verify-analyzed-package-producer-kit.mjs` | 捕获离线生产包缺文件（schema、prompt）导致自带校验器跑不起来，或缺附件、改答案仍通过 |
| `verify-analyzed-package-review-e2e.mjs` | 从 CLI 上传到审核页批准整条链（真 Chromium、合成包）：捕获登录后审核页打不开、三面内容缺段，或未批准就能发布 |
| `verify-application-review-card-v2.mjs` | 捕获应用文复盘卡 v2 的生产、校验、旧版兼容或讲评页渲染不一致 |
| `verify-draft-pagination-renderer-falsepositive.mjs` | 捕获分页结果把正文里的 pagedjs_page 字样算进页数，误报分页失败 |
| `verify-draft-paper-blocks.mjs` | 捕获草稿卷内容块和题组的混排序号、软删恢复、归属出错，或显示信息带出答案 |
| `verify-eqb-icons.mjs` | 捕获共享图标的线宽、闭合、尺寸变体画错（真 Chromium 逐个量） |
| `verify-friendly-bank-rendered.mjs` | 捕获七选五选项框在真实分页里被拆开，或超出页面仍放行 |
| `verify-friendly-fixed-page-planner.mjs` | 捕获固定页数规划搜不到可行分页、为凑页数加白页，或删掉正式封面 |
| `verify-historical-listening-playback-source-binding.mjs` | 捕获旧卷「第一节播放次数」没从原文绑定，或改动了 Canonical 本体 |
| `verify-listening-golden-layout.mjs` | 捕获听力段落提示语、分值小标题和可见题组顺序算错 |
| `verify-objective-preparation.mjs` | 捕获客观题备稿的位置（重复答案、emoji、段内偏移）标错，或覆盖已有输出 |
| `verify-inline-figure-enoent-classification.mjs` | 捕获草稿卷缺图片文件时三个接口报成 500 或排版失败，看不出缺哪张图 |
| `verify-pa-only-add-detail-consistency.mjs` | 捕获找题列表说能加、详情页或加入接口却说不能加（只有 paper-asset 的题组） |
| `verify-paper-browse-prefetch.mjs` | 捕获整卷页预取在滑过时就发请求、同一份卷重复取，或把别的账号的结果拿来用；整卷加入的先备好（BUB-326）连着展开时每套都去问，或服务器忙时问个不停 |
| `verify-paper-browse-bootstrap.mjs` | 捕获整卷页打开时重复读、登录身份变了仍显示旧卷，以及换页时在途的加题丢失、旧页提前消失（真 Chromium） |
| `verify-lecture-otter-board.mjs` | 捕获整卷页讲评栏里关不掉、关了卷面跳走、跟随卡片打开的不是正在看的组，獭獭的黑板不跟滚动换组、教鞭不指悬停的那道题、小题的键打不开那道题、没有讲评的组还写「看讲评」，以及手机上跟随卡片折行、黑板上的键太小（真 Chromium） |
| `verify-paper-dock-marks.mjs` | 捕获跟随卡片的「词汇显色」两类一起亮、展开时键挪了或矮窗口里出界、亮着的词单击不出词卡或顺带开了讲评、没亮的词单击出了卡、没有报告的卷也出开关、颜色带进打印，以及「小卡」关不掉正文里的标记、手机「⋯」里勾选不互斥（真 Chromium） |
| `verify-pdf-behind.mjs` | BUB-766：只改正文错字、正文先上 PDF 后跟的整条流程（备好、子进程定稿、发布、读出、补好换上）；捕获没写记录或记录写错、少写、多写仍能定稿，夹带改题干选项讲评，记录写成从中间落后那版出的 PDF，出 PDF 那一版的文件或预览坏了仍放行，换掉 PDF，第二次改只记上一次，连改凑成另一个词，开关关着仍放行，发布前没再核一遍，补好以后标记不消失或旧地址拿不到新 PDF；新三款沿用旧包时不标落后、改到选项还沿用、多一页不等点头就换上、做到一半发了新正文还登记；下载处、整卷页、试卷审核三处的清单漏标落后，落后的卷只刷新讲评 PDF |
| `pdfFollow.test.mjs` (`server/import-review/`) | BUB-766：正文先上了、PDF 还没补的卷怎么记：等的时间从第一次缺的正文算起，满一天推一次手机，做失败或等点头时页面不说「制作中」，已经补上的不误报 |
| `pdfBehind.test.mjs` (`server/paper-import/`) | BUB-766：哪些改动算正文错字（数字连小数点、负号、百分号一起比）、没见过的差别是不是一律当成不行、「有记录」和「对不上」是不是同时成立才放行、累计是不是从 PDF 上印的字算起 |
| `verify-pdf-behind-line.mjs` | 捕获改过错字、PDF 还没跟上时，下载处那行灰字写错或漏写、停了还说正在制作、写到答题卡下面、自动播报、换上新的以后不消失，以及整卷页和试卷审核两处不一样（真 Chromium） |
| `verify-paper-browse-projector-similar.mjs` | 捕获整卷页投屏的换题、显示答案、翻页笔和 Esc 不按约定走，抢了输入框和按钮的键，或配相似深链接取错接口、重复取、没加入时丢了勾选（真 Chromium） |
| `verify-paper-canonical-mixed-table-media.mjs` | 捕获图文混排表格的合并格、格内图片从来源到三面输出丢失 |
| `verify-paper-canonical-ticket-33-docx-print-source-binding.mjs` | 捕获 DOCX 来源的语法填空在 Print/PDF 里丢失，或没有听力的卷冒出听力版块 |
| `verify-paper-cover-v56.mjs` | 捕获 v56 封面的字号、注意事项缩进和裁切线退化 |
| `verify-paper-directory-metadata.mjs` | 捕获目录资料缺失时编造主题标签，或用了别的卷的资料 |
| `verify-paper-format-authority-v54.mjs` | 捕获 v54 冻结的版式标准文件被改动 |
| `verify-paper-format-authority-v55.mjs` | 捕获 v55 冻结的版式标准文件被改动，或整卷包的 schema 不在闭包里 |
| `verify-question-marks.mjs` | 捕获正文和译文里的题号规则退化（答案题号在前加粗、线索题号在后、同处不重复） |
| `verify-reading-stem-figures.mjs` | 捕获阅读题干里的图从来源、接纳到三面输出丢失或串到别的题 |
| `verify-source-reference-answer-booklet.mjs` | 捕获源参考答案册漏页、答案表格串行 |
| `verify-trailing-heading-guard.mjs` | 捕获题组正文末尾粘上下一部分标题没报出来 |
| `verify-unit-pack.mjs` | 捕获单元包的已学词口径、分级、改编检查出错，或对照表里有考点表没有的条目 |
| `verify-error-handling-unified.mjs` | BUB-332：捕获各页在 500、断网、返回 HTML 时把英文原话给老师看，或没有「重试」 |
| `verify-icon-motion.mjs` | 捕获复制、下载、发音、展开、加入草稿等图标动效脱离真实状态，或键盘和减少动态效果时仍有位移 |
| `verify-listening-analysis-v1.mjs` | 捕获听力讲评漏讲由录音原词拼成的错误选项，或缺官方答案仍通过 |
| `verify-ocr-figure-guard.mjs` | 捕获分片校对时跨页插图、附图声明没被核对 |

## 改进日志怎么读（BUB-639）

`node scripts/improvement-log/export.mjs` 在服务器上只读汇总，不逐条列。用法见文件开头。

线上报错的位置是压缩后的 `assets/xxx.js:行:列`。要找回源码：检出当时上线的提交，在 `app/` 里跑
`npx vite build --sourcemap hidden --outDir /tmp/eqb-maps`（文件名和线上一样，旁边多出 `.map`），再查位置：

```sh
node -e 'const {SourceMap}=require("node:module");const [f,l,c]=process.argv.slice(1);const e=new SourceMap(JSON.parse(require("fs").readFileSync(f+".map"))).findEntry(l-1,c-1);console.log(e.originalSource,e.originalLine+1)' /tmp/eqb-maps/assets/xxx.js 行 列
```

## Miscellaneous / older Paper Intelligence cuts

| Script | Scope |
| --- | --- |
| `verify-i0c-seven-choices-analysis-v1.mjs` | I0-C 七选五 analysis v1 asset contract |
| `verify-i0d-seven-choices-surface.mjs` | I0-D 七选五 surface render contract |
| `verify-paper-surface-interaction-model-doc.mjs` | PaperSurface interaction model doc |
| `verify-paper-surface-textmap-adapter-plan.mjs` | Text-map adapter plan |
| `verify-paper-surface-tokens.mjs` | Token contract |
