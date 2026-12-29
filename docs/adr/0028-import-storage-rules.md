# ADR-0028 导题大文件存储规则

状态：已采纳（Owner 2026-12-09 定，线程「设计导题大文件的存储规则」）。方案与调研见
[方案文档](https://claude.ai/artifact/Am216BRcgdeeAWYh95mgSm)。

## 起因

2026-12-09 生产只读统计（导题盘 99G，已用 42G）：每卷封存版 `canonical/source-capture-v1.json`
共 11.7 GiB，其中 11.4 GiB 是把原卷 PDF、OCR 证据等原件再以 base64 内嵌一遍；这些原件在
`source-evidence/*.bin` 和修订原文件里本来就各存了一份。旧格式听力 `*-rule.json` 103 个共 3.7 GiB
（现行 `listening-rule-evidence-v2` 只传摘要，200 个共 22 MiB）。公测从 500 人起步，以后按需扩到
对象存储或多机，规则不能绑死在本机路径上。

## 规则

- **S1 字节只存一份。**二进制和大文本只作为独立文件（blob 存储按 sha256 寻址）；JSON 只放名片
  `{sha256, byteLength, mediaType}`。已有格式（source-capture-v1）按 S6 用存储层“拆开存、读时拼回”。
- **S2 按哈希引用，不按路径或机器。**换本机盘、R2 或多机只换 blob 后端，规则不变。
- **S3 文件登记表。**送审包每类文件在 `shared/import-storage/reviewFileRegistry.mjs` 登记层级
  （publication / review / debug / derived）、保留、预算；导题送审时未登记的路径直接拒收。
- **S4 调试层文件的存放形态可压缩/外置，身份永远按原文哈希。**结论永远在场；明细怎么存都行，读出来必须逐字节等于原文哈希（借 Git 对象、restic、OCI diffID、BagIt fetch.txt）。第 3 步实现压缩一种形态。
- **S5 保留期。**最新修订、已发布和回退目标按根保留（BUB-378 每日清理）；被替换修订 14 天宽限；
  调试明细发布后 90 天可归档。活页要用的内容记在 `loose-leaf.sqlite`，也是根；凡是删 blob 的脚本，都要从
  `scripts/loose-leaf/ledger.mjs` 的 `looseLeafBlobRoots` 把它加进要翻的库（BUB-759）。
- **S6 旧格式只读、不改写。**已封存字节永不原地改；新存法必须能逐字节还原旧字节并核对哈希，写时试拼失败就整份存。
- **S7 护栏。**送审时拒收超预算文件和内嵌大段 base64 的 JSON（≥64 KiB 连续 base64，登记的旧 image-bundle 除外）；
  每日清理日志带各类占用（`storage.byCategory`），空闲低于 20 GiB 置 `lowFreeSpace`。

## 第 1 步实现（本 ADR 同批）

- `server/paper-canonical/sourceCaptureAtRest.mjs`：封存版和发布目录写 `canonical/source-capture-v1.at-rest.json`
  （去掉与旁边 `source-evidence/*.bin` 完全一致的 `encodedBytes`），读取时拼回并核对原 sha256。
  格式、摘要、Candidate、发布清单、历史权威重算和回退都不变。线上内存本步不变（仍拼回整份）。
- 读口：`restoreSealedReviewPublication`（封存版）、`validateCanonicalPublicationBundle`（所有发布目录读取都经它）。
- 旧卷不动；旧 rule.json 和旧卷 source-capture 脱水放第 2 步，需 Owner 单独授权。

## 第 2 步：旧卷原卷记录迁移（Owner 2026-12-09 同意“给卷子瘦身”）

- 生产只读实测（inv-uc7gr3g17q）：旧原卷记录 334 份在封存版里（多数与 blob 去重副本共用一个 inode，约 11.2 GiB），
  30 份在已发布版本目录（约 0.6 GiB）。
- `server/import-review/sourceCaptureMigration.mjs` + `scripts/migrate-source-capture-at-rest.mjs`：默认只读预演；
  `--apply` 持 BUB-378 清理锁，逐目录写 at-rest、从盘上拼回核对与清单 sha256 一致后，才删 blob 去重链接和整份文件。
  不改 manifest.json、数据库承诺摘要或任何摘要；异常（摘要不符、证据缺失、已有不同 at-rest、符号链接）跳过并报告。
- 封存版读取（`restoreSealedReviewPublication`）：清单列整份、盘上只有 at-rest 时读 at-rest，拼回后必须等于清单的 sha256 和长度。
- blob 去重副本只供后来相同封存复用 inode，没有读者按摘要取原卷记录，删掉不影响任何读取。
- 旧格式听力规则文件（`*-rule.json`，约 3.7 GiB）和 S4 见第 3 步。

## 第 3 步：旧听力规则文件透明压缩（Owner 2026-12-10 选方案 A）

- 生产只读实测（inv-tc7xweg7b0）：旧格式 `listening-review-evidence/*-rule.json` 92 份共 3,688 MiB，gzip 后约 197 MiB；
  89 份属等审最新修订，5 份属被替换修订，1 份孤儿。
- 只有这一类路径（`listening-review-evidence/*-rule.json`）可以以 `<path>.gz` 形态存放；修订清单、数据库登记、
  摘要和 blob 地址都不变，身份仍是原文 sha256。整份文件在场时总是读整份，只有整份不存在才看 `.gz`。
- 统一读取：`server/import-review/reviewFileAtRest.mjs`（解压上限为清单长度 +1）。读口：封存快照
  `sealedReviewFiles`、`importReviewStore` 存储核对与下载、`revisionProjection` retained 读取、`listeningReview` 证据核对、
  `publisher`、正式存储 `archiveReviewFiles`。每个读口都核对原文 sha256，`.gz` 内容不符按文件被改处理。
- 迁移：`server/import-review/reviewFileCompression.mjs` + `scripts/compress-legacy-listening-rules.mjs`，默认只读预演，
  `--apply` 持清理锁：写 `.gz` → 解压核对 → 删同 inode 的 blob 去重链接 → 删整份。只处理 ≥1 MiB 的文件。
  blob 若被发布回执、主库或导题库其他记录引用（以前发布时复用了上传的 blob），就是正式存储，整份跳过不压（`skip_blob_recorded`）。
- 已知：旧卷正式发布时 `archiveReviewFiles` 会把原文重新写进正式存储（每卷约 40 MiB），本步不改。

## 写作配图按哈希另存（BUB-493，协调 2026-12-11 定，不开豁免）

- 起因：写作评分带原卷配图的卷，`source-references-v1.json` 的 `figure.raster` 内嵌 PNG base64（约 575 KB 一段），
  送审时 S7 拒收，这些卷任何返修都传不上去（苏北八市 2025-05、成都零诊）。
- 存放：PNG 存成 `source-references/figures/<sha256 hex>.png`（登记 `source_reference_figure`，publication 层，单图 2 MiB），
  raster 只留 `profile/mediaType/sha256/byteLength/pixelWidth/pixelHeight/path`，`path` 必须等于由 sha256 推出的名字。
  身份仍是图片字节的 sha256，sidecar 字节的 sha256 仍是答案承诺。
- 谁来拆：`answer-products finalize`、`freeze-products` 冻结 PDF 前、`prepareReviewPush` 送审前（`restSourceReferenceFigures`），
  所以任何改写过 sidecar 的返修工具都不会再带 base64 送审；与恢复出的封存基线逐字节相同的旧 sidecar 原样保留（retained，不是新上传）。
- 统一取字节：`sourceReferenceFigureBytes(raster, readFile)`（新版按 path 读并核对 sha256/长度，旧版解码 base64）。
  读口一律先 `hydrateSourceReferenceFigures` 还原成历史内嵌形态（只在内存，不写回），所以 schema、准入回放、
  比对、答案页 dataUrl 走原来的代码；准入、发布读取（版本目录）、审卷投影都只经由这个函数拿字节。
- 发布：配图和 sidecar 一起进版本目录与 latest，发布前核对“sidecar 点名的图恰好这些、字节一致”，多一张少一张都拒。
  返修 sidecar 只是拆图（拼回后与封存字节相同）时，仍用封存基线回执回放。
- 旧格式（schema v3–v6、producer ≤ v26，以及已封存的 v27 内嵌版）只读，不改写、不迁移生产数据；返修自然换新格式。
- 送审豁免：`prepareReviewPush` 没给 retainedFiles 时，默认把与封存基线路径、sha256 都相同的文件当 retained（不限 sidecar，
  适用所有返修工具和 review submit）；这些字节服务端已有，审计只省掉重复检查。
- 回滚：拆图格式的修订一旦上传或发布，旧代码读不了没有 base64 的 raster，这次提交不能无损代码回滚，只能向前修。
- 回执重放：工作区里只剩拆开的 sidecar，所以由拆开的 sidecar 和配图重新拼回 `stableStringify(...)+换行`，
  长度和 sha256 与封存基线的描述一致才按封存回执重放（历史无版本号 v3 也能过）；拼不回就走完整准入。
  内容相同、只是缩进等序列化不同的 sidecar 也因此能重放（有意为之：内容与封存字节等价）。
- 配图是打印输入：拆图后 PDF 的输入摘要会变，返修要重新冻结 PDF（`freeze-products` 会先拆图）。
- 上线前已卡在 uploading 的候选：重提时会拆图、bundleDigest 改变，无法续传；作废这个候选后重新提交。

## 开卷校验结果落盘缓存（BUB-504，2026-12-12）

拆开存以后，冷打开最大卷要在校验 worker 里把证据拼回、哈希、解析、投影，约 2.6 s CPU、多占约 410 MB，
每次重启都重来一遍。做法是把「完整校验通过后的 consumption」存到本机磁盘，属于派生层：

- 位置 `data/cache/canonical-validated/<paperId>/<version>/<键摘要>.json`（`QUESTION_BANK_CANONICAL_VALIDATED_CACHE`
  可改路径或设 `off`）。目录 0700、文件 0600。不进版本目录、不进备份、不上 R2；随时可删，删了就回到完整校验。多机各存各的。
- 键 = 进程内校验缓存的键 + 校验器身份。身份是从 `publication.mjs`、校验 worker 和缓存模块出发的静态导入图
  （含 `new URL(…, import.meta.url)` 读的文件、图中模块同目录的数据文件）加 `schemas/`、`standards/` 全树、package-lock、引入包版本、Node 版本的 sha256，
  进程里自动算（启动 20–40 秒在校验 worker 里预算），不用部署号、不手改版本号。按 12-12 的文件集合，近 5 天 main 50 次提交里有 7 次动到这些文件（多为 package-lock）。
- 指纹 = 版本目录及其下每个条目的相对路径、类型、dev、ino、size、mtime_ns、ctime_ns；目录里有符号链接就不缓存。
  校验只读版本目录，所以这覆盖了 manifest 引用的全部文件。racy 规则：任一条目 mtime/ctime 离取指纹不到 2 秒就不写。
- 只在完整校验成功、校验前后指纹不变、值经 JSON 往返不变时写；临时文件再 rename，首行带正文 sha256 和身份。
  读时首行、正文哈希、身份、键、引用、当前指纹任一不符都当没缓存，走完整校验，不报错。
- 需要原卷字节的调用（开卷 includeSource）照旧读 `source-asset` 并核对 sha256，缓存只省 Source Capture 那条线。
- 命中在服务线程上直接读盘（读条目、核指纹、需要时读原卷字节并核哈希，生产最大卷约 10 ms），不起 worker：
  生产实测一个新起的校验 worker 光导入校验模块就要约 2 s、2.6 s CPU。条目或原卷字节超过 4 MiB 的仍交给 worker。
  身份只在启动后的预热里由 worker 算一次（约 0.5–1 s；第 20 秒起等启动任务做完，最迟第 40 秒），服务线程只用这个值，并随任务交给 worker；
  预热完成前的冷打开不读也不写盘缓存，照今天完整校验，请求路径上从不等身份计算（CI 里首页→整卷 2.5 s 内要出卷面）。
- 每日清理（API 子进程，nice 19）：删坏首行、旧身份、30 天没用、版本目录已不在、1 小时前的临时文件；
  超 1 GiB 按最久没用删；每天轮流抽 2 条做完整校验，文件没变但结果不同或失败就删并 ntfy 告警（不带卷号）。
- 后台先校验常用卷（BUB-577，2026-12-22）：换了校验代码后旧条目全部作废，每份卷第一次打开又要完整校验。启动 3 分钟后，
  按旧条目最近使用的先后（有条目就说明有人开过，30 天没用的已被每日清理删掉）逐份校验读者现在看到的版本（只有老师能看的旧版本有了新版就跳过），最多 20 份；写回时保留原来的使用时间，预先校验不算一次打开。
  每份一个子进程（nice 19，做完内存就还），间隔 20 秒；每份之前先看：主线程后台任务、发布、PDF 升级包（含预演）、词典对账在跑，1 分钟负载超过每核 0.35，
  或内存留不出 450 MB 加 350 MB 页缓存，就 1 分钟后再看；75 分钟还没做完就放弃（90 分钟时每日清理会删旧条目）。
  某一份出错、超时或内存不够就跳过它，连续 2 份才停这一轮。
  开关 `QUESTION_BANK_CANONICAL_CACHE_WARM=off`；每次启动记一行 `canonical-validated-cache-warm`。
- 信任边界：缓存目录和版本目录同属 eqb 用户；能写缓存目录的人也能改版本目录，自洽的伪造条目只有抽检能发现。
  缓存防的是误改和腐坏（自哈希、指纹、身份），不防同一用户的恶意篡改，所以不另加签名（规划线程 12-12 同意）。
- 身份完整性靠测试守：`validatedConsumptionCache.test.mjs` 在新进程里跟踪一次完整校验的全部文件读取，
  版本目录以外读到的每个文件都必须在身份文件集合里（server/、shared/ 下模块旁的 json/md 等数据文件也算进身份；跟踪含 stat/exists 探测；
  首次跑就抓到了 `paper-import-ai/grammar-fill-*.json`）。以后在样卷走到的校验路径上加了身份看不到的读取，CI 会红；只在别的题型或带库时才走到的读取，这条测试抓不到，靠代码审查。

## 借鉴

OCI 镜像 descriptor 与仓库 GC、Git LFS 指针与 clean/smudge、BagIt（RFC 8493）、Nix GC roots、
restic forget/prune、Sentry 调试文件与 GitHub Actions 产物保留期。详见方案文档。
