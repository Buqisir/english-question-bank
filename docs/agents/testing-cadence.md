# Testing cadence

## 推前 L1

交付分流、审查和部署条件见 [AGENTS.md](../../AGENTS.md#ship-to-main)。先同步
`origin/main`，按当前 SHA 查最新自然 Verify 的 20 个 job 和仍影响该 SHA 的失败。
红灯期间只推修复或撤销。

- 推 main 一律经 `node scripts/ship-main.mjs --push`。它先跑推前小检，只选和改动相关的检查：
  源码里引用了改动文件的检查（≤120 秒）、`scripts/lib/frequentlyRedChecks.json` 里 ≤30 秒的常红检查、
  下一条的页面浏览器检查，改了 `app/` 或 `shared/` 再加 app build/typecheck；慢检查列为留给 CI，
  和改动无关的检查全交给 CI。失败的检查会在 origin/main 上复跑，main 上也失败的算本机环境问题，不拦。
  不加 `--push` 只检查不推，`--plan` 只看会跑哪些。（Owner 2026-12-06 定：改哪里先小检，常红的重点关注。
  Owner 2026-12-15 定：不再每次跑「CI 中位 ≤5 秒的全部检查」，那一项约 190 个，连同页面检查和复跑让
  预检涨到 13–55 分钟；代价是 main 偶尔红一次再修。）
- 量时间、动画帧、CPU 的检查（名单 `scripts/lib/timingChecks.json`）在并发里失败时，ship-main 等别的检查跑完、
  CPU 空下来，自动单独重跑一次再决定拦不拦；过了会写明「重跑后通过」。其他检查不重跑，`--fix-red` 要修的那盏灯
  也不重跑。名单只收断言里真有时间、帧或 CPU 的检查，不因为「常偶发」就加；CI 不读这份名单。（BUB-581，2026-12-22）
- 检查自己启动 `server/api.mjs` 时，环境变量里在 `...process.env` 后面展开 `checkDataRoots(临时目录)`
  （`scripts/lib/checkDataRoots.mjs`），否则数据会落进仓库的 `data/`，影响同时或之后跑的检查；
  `verify-architecture-housekeeping.mjs` 会拦。（BUB-582，2026-12-22）
- 检查里起 Vite 不用管依赖缓存：预检和 CI 的运行器给每个检查一个单独的缓存目录（`EQB_VITE_CACHE_DIR`，`app/vite.config.ts` 会读），
  用完就删；`verify.yml` 里直接用 `node` 跑的没有这层，但它们是依次跑的。只有写了 `configFile: false` 的要自己设 `cacheDir`。手动同时跑几个检查时没有这层隔离，要各设一个目录，
  不然页面可能收到 504 白屏。（BUB-659，2026-12-23）
- 失败的检查在 origin/main 上复跑，只有同一条断言也失败才算本机环境或原有问题、不拦。main 上因为别的原因失败要拦；
  没真的跑起来的（缺包、缺程序、缺浏览器、端口被占、服务没起来、内存或磁盘不够、中途被杀）两边一样也拦，因为什么都没测到。
  跳过的会在结尾列出名字。（BUB-614，2026-12-23。起因：没装依赖的工作树 78 项里 43 项缺包，全被放行。）
- 预检没过、又不用改代码时，加 `--resume` 只重跑还没通过的。提交、main、依赖、环境变量或被 git 忽略的本地文件
  （数据库、`app/dist`、`.env`）有一样变了、有未跟踪文件、或超过 6 小时，就全部重跑，会打印变的是哪样。检查自己在运行中写的不算变：`data/`、`output/`、`reports/` 里的，和别处新出现的文件（会打印文件名；`app/`、`.env*`、`rclone*`、`*.local*` 除外）；云端容器休眠后换掉的本机代理端口和 PATH 里的会话目录也不算（BUB-614，2026-12-23）；两次之间单独跑别的检查写的仍算。`--fix-red` 要修的那盏灯每次都重跑。上次「重跑后通过」的，沿用时照样写明。
- ship-main 一开始就核对 Node 版本（`.nvmrc`）、`app/` 和 `server/` 的 `node_modules` 与锁文件是否一致、`ops-mcp/` 的装没装，
  不对就报错退出并给出要跑的命令（`--plan` 不核对）：这样跑出来的结果不能信，也记不下来。（BUB-590，2026-12-22）
- 改动碰到的页面浏览器检查（启动浏览器、打开应用页面的检查，含 verify.yml 里 e2e-seams 直接跑的脚本）
  不论多慢都本地跑，不留给 CI。ship-main 按导入图自动判断：改了应用外壳（main.tsx、App.tsx、AuthGate
  及其静态导入、index.html、Vite 配置）就跑全部页面检查；改了按需加载的页面只跑打开那个 view 的检查；
  改了服务端就顺着导入方找到路由模块和它的地址前缀（如 `/api/my-space`），再找调用这些地址的前端文件；
  `data/` 下服务端运行时读的数据、导入图走不到的应用或服务端文件也全跑；认不出来就全跑并打印原因。逻辑在 `scripts/lib/shipMainPageChecks.mjs`。（Owner 2026-12-11 定，
  BUB-486。起因：新首页改个人空间地址、词典第二档首页 503 不读完响应，两次 main 红灯本地都没拦住。）
- `ship-main --push` 排队：main 当前提交的 Verify 或 Deploy 还在路上（含刚推送、run 还没创建）时先等
  它们结束再推；几个线程同时推时由 fast-forward 决定先后，被拒的自动变基、重跑推前小检、再排队，最多
  5 轮；变基有冲突、等超过 40 分钟或等到红灯就停下报告。`--no-wait` 只在 Owner 要求急推时用。
  （Owner 2026-12-08 定。起因：12-08 9:52 PT ecc24cc8 部署中途 af154c75 被推上来，部署失败，
  ecc24cc8 没有单独上线。）
- `ship-main --preflight --push` 把预检搬到 GitHub：提交先推到 `preflight/<提交号前 12 位>`，跑和 main 一样的整套 Verify，
  本机只做 app build；20 个 job 全绿才把同一个提交推上 main，main 的 Verify 认这次结果，不跑第二遍（24 小时内；在 GitHub 上
  手动重跑 main 的 Verify 就一定全跑）。红了会列出是哪些检查；要改代码就修好再跑，确认是偶发才重跑失败的 job，再运行同一条命令接着等。
  提交变了或 main 前进要变基，就是新提交，重新验。叠在前一笔上的提交可以先不加 `--push` 跑预检，前一笔原样进 main 后直接推。
  整套 Verify 占 18 台机器，一次只跑一套，脚本会等别的跑完；先后由协调排。`preflight/` 分支的内容是公开的，和 main 一样不能带私密数据；
  分支用完留着，脚本不删。预检期间 main 前进了，脚本会停掉这一跑、变基后重来。（Owner 2026-12-23 定，BUB-676。起因：本机一次只能跑一个浏览器检查，一轮预检约 1 小时，换一次版本就重来。）
- 推前小检之外，改动风险大时仍可用 `node scripts/verify-ci.mjs --changed --base-ref origin/main --plan-json`
  看档位；非 `all` 时去掉 `--plan-json` 执行。
- 跑 `git diff --check origin/main...HEAD`，实际操作受影响行为。检查改动和直接调用方，改共享 token 时按实际使用页面选检查。
- 可见改动在目标页面和准确状态实点，部署后交 Owner QA。句子解析、讲评交互的 CSS 或颜色变量可用 `node scripts/verify-sentence-analysis-browser.mjs`。
- 已知形态加卷沿用现有适配器、schema、发布和渲染路径。严格校验输入、不可变来源和 Candidate 身份、同 Candidate 的 Teacher Confirmation、确定性数据、原子发布和重载，并做轻量 canary。单纯加卷无需叠加独立代码审查、Full、提权或逐卷深查三面产物，新增题型或改共享行为时重新评估。
- [高风险改动](../../AGENTS.md#high-risk-changes)检查受影响的公共接缝，按根规则审查。共享 renderer 要打开真实 Screen、Print HTML 和 PDF 检验输出。
- 记录实际命令、结果、耗时与跳过项。修复、变基或基线前移后只重跑失效的本地检查。有范围不明的影响时说明为什么扩大检查。产物证据绑定到准确 revision。

## 试行验证地图

### 从题组详情加入草稿卷，再下载指定版本 PDF

- 用同一份本地临时库、测试账号和 Canonical fixture，初态可参考 [金路径](../../scripts/smoke-golden-path.mjs)。
- 从找题结果行的「更多操作」打开题组详情，点「加入草稿卷」后进入 `?view=draft-paper`，核对目录里的 `groupId`。
- 在该草稿选一个可用的目标 PDF 版本，点「导出 → 下载 PDF」，捕获浏览器下载并打开文件，核对题组和所选版本的[内容边界](../product/paper-pdf-products-v1.md)。
- `smoke-golden-path.mjs` 只检查菜单可见，并直接 POST `largeNoListening` 验证 200 和 `%PDF`。下载交互和卷内内容需要实看。
- `smoke-c8-draft-paper-composer.mjs` 已过时（造数据和界面都是旧的），要整段重写。`verify-paper-export-flow.mjs` 只检查模块结构。
- 未打开下载文件时将内容核对报为未验证。共享渲染器变更还需核对该行为的三面输出。

## 自然 CI

推后跟进该 SHA 的自然 main `push`，复用有效的 L1 和 Actions Full/E2E。
main 和 PR 上新的推送都会取消正在跑的旧 Verify，旧提交由包含它的最新一次运行覆盖；
被取消的 Verify 不触发部署，也不算失败。Deploy 只排队、从不取消，只部署 Verify 全绿的最新 main。
（Owner 2026-12-05 定。起因：main 连推时新提交要等旧 Verify 跑完才开始，部署也跟着排队。）
工具链 PR 在触发 CI 前同步 main，完整 PR CI 通过后 squash 合并。此后 main
前进本身无需重跑 PR。部署仍以当前 main 的最新自然尝试为准。

## 检查的去留

增改检查时，在脚本开头或提交说明说明它独立防住的错误，已有事故则附 SHA 或 issue。
遇到重复覆盖可以随手合并或删减，在提交说明记明理由。

新检查必须登记进 `scripts/verify-ci.mjs`（或由工作流直接跑），并在 `scripts/README.md` 写一行防住的错误。
只能手动跑的写进 `scripts/lib/manualChecks.json`，说明原因。`verify-architecture-housekeeping.mjs` 会查。
（BUB-589：2026-12-22 发现 155 项没登记，能跑的 112 项里 27 项早就不过，没人知道。）

## 不稳定测试登记表

| Job | 失败签名 | 已知原因与记录 |
| --- | --- | --- |
| `e2e-seams-2` | `persistent overlay button clusters render in A3 mode` | A3 切换后卷面再次重排，断言在 iframe 重载期间运行的竞态。近期 3 次（runs 43612487119、43792168923、43824750536）。修复 `aa413f1e0` 在 `claude/dreamy-thompson-296ayb`，待合入；合入后连续两周未再出现则移除登记。 |
| `verify-2` | `scripts/verify-import-review-ocr-worker.mjs`：`OCR confirmation event-loop delay must stay below 1 second` | CI 上一次性停顿：run 46342258919（`8883fcd69`）最大间隔 3791.96 ms，此前 18 次 main 通过为 16–157 ms，本地 5 次约 11.8 ms；1 秒门槛不变。再出现就对比同规格 runner 单跑与并跑，再定是否隔离调度；两周未再出现则移除登记。 |

诊断后若有理由判断为偶发失败，可重跑一次。在工单或提交说明记录检查名称、
失败现象和判断为偶发的理由。对 workflow 同时记 SHA、run/attempt 与结果。
（试行，Owner 2026-12-04 同意，到期 2026-12-18，见 [BUB-344](https://linear.app/bubububu/issue/BUB-344)。）
云端回看时检查是否曾把真实故障重跑至绿。发生一次当天恢复原规则并在 BUB-344 记录。
试行到期由 Owner 决定去留，未决定则不自动转正。晚于 12 月 4 日生效时从实际生效日
算两周，在 BUB-344 记实际起止。第二次仍失败按真红处理。保留失败记录，
暂停普通推送，由首个失败 SHA 的推送者在发现后 30 分钟内推出修复或撤销，缺席时
由先发现的 Agent 接手。撤销前评估依赖和数据兼容性。
