# 给本地 Codex 的长期提示词：第 007 批起连续画（画满所有义项，v3 画风，12-19 PT 起）

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作，先 git pull。

**任务：** 从第 007 批开始，一批接一批画下去，不用停下来等 Owner。
1. 当前批：data/vocabulary/word-books/image-prompts/ 下编号最小、还没画完的 batch-NNN.json（三位批号，先是 batch-007.json；009 之后是 batch-010.json）。按 items 的 seq 顺序画；中断后从 batch-00N-done.json 里还没记的第一个接着画。
2. 批次文件是分段写的：stats.complete 为 false 时，后面还会追加 seq。每画满 100 张提交、推送后先 git pull，按最新文件接着画。画到当前末尾、但 stats.complete 还是 false 时，每 10 分钟 git pull 一次，等新条目。
3. 一批画完（stats.complete 为 true，且每个 seq 都记进了 done.json）后 git pull，接着画下一批（批号三位数，加 1：batch-009.json 之后是 batch-010.json、batch-011.json……）。还没有下一批时，每 10 分钟 git pull 一次等它出现。
4. draw.redraw 为 true、但之前已经画过的条目，在这一批末尾回头重画。
5. 每次 git pull 后，也看一眼已经画完的前几批（从 batch-006 起）：凡是 draw.outputFile 在那批 done.json 里找不到的条目（批尾追加的新 seq，或 draw.redraw 为 true、画面改了、文件名改成 --b00Nr--v3.svg 的重画），先把它们补上，done.json 照样追加一条（同一个 seq 可以有两条），再接着画当前批。重画的旧文件不用删。
6. 第 002–005 批（12-20 起）：只看 draw.redraw 为 true、draw.outputFile 不在该批 done.json 里的条目（12-20 起 23 张；12-21 晚又加 8 张：002 的 172、306、317、674、778、810，004 的 317、501），照第 5 条补画，done.json 追加一条；这几批的其他条目不要动。

画风要求、每张的做法（读 sentence / draw.scene / draw.avoid / draw.people，直接用 prompt 字段，图像模型出图，绝不手写 SVG，potrace 转 SVG 的规格、存放目录、参考图）都和下面第 004 批完全一样。另外：

- 文件名用 draw.outputFile（以 --b00N--v3.svg 结尾，带义项号）。同一个词有好几张（不同义项）时，画面一定要分得开：先看这个词在本批和上一批里的其他条目，不要画成同一个场景。
- people：none 整张不画人；hands 只画手；person 只画一个人；people 画多人。不给 none/hands 加人。
- 光和声音（12-20 抽检发现）：模型不会自己画光，猫躺在「阳光」里常常画成没有光的地板。scene 里写了亮斑、投影、窗框影子、人的反应（捂耳朵、转身去接电话）时，一定要画出来：光用投影或亮斑的边线表示，不画排线、不画放射线（scene 里明确点名的一处除外）。
- 第 019 批是圈一补画的小批（31 张，排在 018 之后，之后是 020）：letter 字母那张只画冰箱上散放的单个 A、B、C 磁贴形状，不拼成词；America、north（北美）两张的地球仪只画大陆轮廓，不写任何字。
- 第 017 批起：批次文件 stats.cluesReady 为 true 才开始画这一批（每条都补好了 draw.clue）；还不是 true 就每 10 分钟 git pull 一次等，不要先画。
- 看得出词义的那样东西（12-21 起）：条目有 draw.clue 时，它写的是「图里靠哪样东西或哪个动作看出这个义项」，scene 里也包含这句。clue 是这张图的主体，必须画得清楚、占画面主要位置，不能被背景挤掉或画成别的动作（例如 over 俯身要画成膝盖伸直、腰向前弯，不能画成蹲下）。
- 016 抽检（12-20 PT）定的三条：①画面主体必须是例句里高亮的那个词（写批次的人挑真题句时，高亮词必须是句子主干——主语、谓语或宾语的核心，不能只是修饰别的词的定语或从句里一笔带过的词；画的时候如果 scene/clue 围绕的东西和高亮词对不上，在 done.json 的 note 里写「主体对不上」并跳过，不要硬画）。②黑白线稿画不出颜色区别：scene 里写了颜色词的，只按形状、大小、图案、位置画，不靠颜色区分（颜色词本身的义项除外）。③数字、平均、倍数、百分比这类义项不画（已判 N，批次里不会再出现）。
- 写批次的人（12-21 起，每批写完固定自查两项，查过的批次提示词不再送指导线程预审，画完照常抽检）：①逐条把例句和这个词的兄弟义项对照，确认句子里的用法正是标注的义项（时长/长度、随机/随便挑的、组织方式/构造这类最容易混）；②新写句按「母语者会不会这么说」过一遍，重点看动词和名词的搭配（harvest、pursue、achieve、gain、witness 这类），拿不准就换成更常见的说法。clue 要写成完整的名词短语，不以 their、its、it 开头，单独拿出来也看得懂。画的人发现例句和标注义项对不上时，在 done.json 的 note 写「义项对不上」并跳过。
- 017 抽检（12-21 PT）定的两条画后自查：①clue 和 scene 里点名的每个人、每个群体（观众、人群、孩子、球迷、婴儿……）都要能在图里数到，draw.people 是 people 时不能只画一个人；②气体、蒸汽、雾、气味、沸腾这类看不见的东西，要画 scene 写的看得见的载体（壶嘴冒白汽、起雾的镜子、呼出的白气、翻滚的气泡、捂鼻子的人），不能省掉。
- 重画期间显示什么（12-21 PT，写批次的人和登记用）：重画条目记了 draw.replaces（旧图本身没画错，只是要补强）时，新图画好前照常显示旧图；这张旧图如果已经升成了主图，重画期间它继续当主图，不退回 Koboyo 图标。旧图画错了的（画成别的意思）不写 draw.replaces，新图画好前这张不显示，已升的主图退回 Koboyo。画的人照常按 outputFile 画新图，旧文件不删。
- 018–021 抽检（12-21 晚 PT）后补的规则，写批次的人照做：①例句要用肯定句，高亮词说的事要在图里真的发生：否定句（not / no / never / without / ended / instead of）的画面往往只剩反面（conventional 配了山顶婚礼）。检查脚本报 negated-highlight 时换句；词本身仍看得见的（needle、smog、tolerate），看过后写 draw.reviewed 免报。②真题句用 It / They / This 开头时，它指的东西必须在图里看得到，否则换句。③clue 里有两种人（救生员和跑动的男孩）时 people 写 people，不写 person；另一个人只露手或在屏幕里的除外。④升主图不默认取第 1 张：一批画完后，看着真图在同卡几张里挑「盖住例句也最能看出词义」的那张，再改 promotesToPrimary。
- 025 抽检（12-21 晚 PT）后补的规则，写批次的人照做：①没有 not、但说目标词不在了的句子也算否定（忘带、丢了、缺、用完、在……之外，few / little / rarely / hardly 这类「几乎没有」也算：「忘带钓竿」的图里没有竿），换成看得见这个词的句子；失去的那一刻本身看得出词义的（失去平衡快摔倒）可以留。②口头语 I bet / I guess / I mean / you know 不能配动词本义（I bet the cat… 是「我敢说」，不是打赌）。③合成词会把义项带偏（tree surgeon 是修树的人）。前两条脚本会报 negated-highlight、spoken-filler 警告。
- 画的人：同一张 clue 点了两种人，两个都要画出来。12-21 晚改过的条目（002–022，共 75 张，outputFile 末尾多了 r）照第 5 条在各批里补，按新的 scene 画，不要参考旧图；其中包括之前记了「义项对不上 / 主体对不上」和标签没核的 6 张，例句和画面都已重写。
- 零散的补图（occasion、cotton、context）都已收到，合格。015–031 批都已画完。025 批 seq 266–268（sew「缝纫工作」）撤掉不画。然后接着画第 032 批（341 张）→ 第 033 批（327 张）→ 第 034 批（350 张）→ 第 035 批（356 张）→ 第 036 批（350 张）→ 第 037 批（332 张）→ 第 038 批（334 张，seq 1–335） → 第 039 批（328 张，seq 1–328 连号） → 第 040 批（334 张，seq 1–334 连号） → 第 041 批（350 张，seq 1–350 连号） → 第 042 批（342 张，seq 1–342 连号） → 第 043 批（353 张，seq 1–356，空号 57、91、312） → 第 044 批（353 张，seq 1–353 连号） → 第 045 批（139 张，seq 1–139 连号）。**每批开画前先 git pull**，只画 items 里现有的 seq（空号跳过；pendingMerge、pendingShare 里的不画；12-22 0:50 PT 从 032–038 撤下 48 条，已经画了的留着，不用删）。这几批都是圈三：只在模拟卷考过的义项，都是主图，例句和 clue 都已写全，可以一口气画完。带 draw.colourWord 的几条（032 的 green、pink、yellow 雨衣，033 的 grey、purple、gold，034 的 yellow、orange、red 门，035 的 orange 猫和 paint 的湖面，036 的 silver 鱼，037 的 brown 熊、041 的 deep green 窗帘、042 的 light blue 墙、043 的 283 red carpet）只画黑白线稿，主物体留成大块闭合的白色形状，不要自己上色。带 draw.allowText 的条目（034 的 65 character、230 email，037 的 46 negative、79 plus、81 positive、238 arrow、328 capital，042 的 49 help wanted、142 Japanese（只写一个「の」），044 的 17 Russian（只写一个「Я」））图里要写出它指定的那几个字符或符号，此外不出现任何文字。圈三的提示词到第 045 批为止已经全部写完（032–045 共 4,589 张）。另有第 046 批（42 张，seq 1–42 连号）：常用词的第一个意思，单词纸急用，**画完第 035 批就先画它**，再接着画 036；带 draw.allowText 的 3 条（24 pound 只写一个「£」、27 zero 只写一个「0」、28 north 只写一个「N」）照指定写，gold 的 25 只画黑白线稿，金块留成大块闭合的白色形状，不要自己上色。画完一批就 git pull 再画下一批，因为前面的批次可能有小改。
- 并行画（12-22 PT 起，第 032–045 批适用；和上面「按 seq 顺序、一批接一批」不一致时以这条为准）：①几批同时开，每个并行任务认领一批，或一批里连续的一段 seq，互不重叠；同一个词的几个义项分在不同任务时，画前先看其他条目的 scene，不要撞画面。②出图、potrace 转换、自查三步流水进行，等图时先处理已经出来的，不要一张做完才开始下一张。③并行数从 4 起，没有限流就往上加；遇到限流或报错就减半，过几分钟再加回来。④自查可以约 20 张拼一张小图一起看，但每张都要对照 scene 和 clue，看不清的放大单独看；只重画不合格的，重画一次还不行，按下一条换构图再试一次；仍不行才先不记 done.json，在提交信息里写明 seq 和原因，接着画别的。⑤各任务只写自己的临时记录，由一个主任务统一合进 batch-0NN-done.json、拼联系表、提交、推送；凑满约 100 张（可以跨批）或每 20 分钟推一次，推之前先 git pull。⑥画风、自查标准、SVG 规格都不放宽。
- 重画一次仍不合格时换构图（12-22 6:4x PT 起，032–034 里 24 张没过的多半是手指、手臂接错、动物腿、细小接线）：意思、例句和 clue 说的主体不变，只把模型老画错的部位避开，再画一次——手指数不对就戴连指手套或厚手套、手插口袋、长袖盖住手，或改成背面、侧面、远一点；动物腿、脚踏板画不清就换角度，或让草、水、桌沿挡住；人头太多文件超大就只画前排五官，后排画成简单的圆脸。clue 的主体不能挡掉。换过构图的在 done.json 的 note 写「换构图」。
- 数目怎么算合格（12-22 8:1x PT 起）：例句里没说这个数的，scene 写的 a dozen、eight、ten 只是「好多」的意思，差一两个照样合格，不要为数目重画（035 的 114 抬船，11 个人就可以，已改成「一长排人」，git pull 后补上）。只有例句或词义靠数的才要数准：040 的 190（每盒 12 个蛋），041 的 347（八等分缺一块），042 的 246（7 只小狗）、341（10 枚硬币），043 的 156（8 根绳）、205（12 颗扣子排 3 行），044 的 29（9 只狗）、152、180（9 颗石子）、304（10 个苹果坏 1 个）。
- 看成图后要重画的（12-22 10:5x PT）：036 的 36 换了画面要重画（牢房里不画人，也不画手）；035 的 178、328，046 的 13、16、42 已补完，合格；更早的 034 的 6、34、152、215、277，035 的 42（032–034 和 035 的 42 都已补完，合格），draw.redraw 为 true，outputFile 多了 r，照第 5 条补画。同类的也注意：①骑摩托车、电动车、小轮摩托的人和后座的人都要戴头盔；②脸上、身上不要压大块黑影子；③躺着的人要看得出地面，不要像站着的画转了 90 度；④例句说灯亮、发光的，周围涂黑、亮的地方留白，灯不能看着像没开。⑤人物衣服一律完整，不画补丁、破洞（例句说的就是破外套的 037 的 21 除外）；⑥杯子一律画直筒水杯或马克杯，不画高脚杯、酒瓶（画面说明点名要的除外）。⑦黑头发特写时要露出耳朵、脖子或脸的轮廓，不要只剩一团黑；⑧clue 里的主角（猫、鸟、人）缩到手机卡片大小也要一眼看见，不能画成远景里的小点。
- 第 032 批 264、295，第 033 批 12、58、151、298，第 034 批 52、145、156、209、213、246、269、294、302、303、304、311、329、332、334、339、348、356：画面已改写成好画的（有几条连例句也换了），git pull 后按新的 scene 画，outputFile 不变。
- 每张画完先自查再记进 done.json：对照 scene 和 clue，主体和关键动作在不在图里、是不是 clue 说的那个样子；不在、不像或画成了无关的场景（例如该画「斑点」却画成看书），就重画，合格了才提交。
- 很多是抽象义或虚一点的意思，画面就是例句里的一个现实场景，图注会显示例句。照 scene 画，不要加符号、箭头、对比格来解释意思。
- 记录：batch-00N-done.json 追加 {"seq", "outputFile", "note"}。每画满 100 张，拼一张联系表 review/batch-00N-NN.png（每格写 seq 和单词），提交信息「词图第 00N 批：第 X–Y 张」，推到同一分支。不要推 main，不要开 PR。
- 每画完一整批，在提交信息里写上：画了多少张、无人/只画手各多少张、哪几张没把握、文件大小范围。

---

# 给本地 Codex 的提示词：第 006 批（画满所有义项·圈一第一批，666 张，v3 画风，12-19 PT）

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作，先 git pull。

**任务：** 按 data/vocabulary/word-books/image-prompts/batch-006.json 里 items 的顺序（seq 从 1 起）一口气画完，不用停下来等 Owner。中断后从 batch-006-done.json 里还没记的第一个接着画。

**这批文件还会更新：** 每画满 100 张提交后先 git pull，再按最新的 batch-006.json 接着画。12-19 已追加 seq 544–666（123 条），以后可能还有；个别条目的例句或画面被改（只要还没画，就照新的画；已经画过的条目，如果 batch-006.json 里它的 draw.redraw 是 true，画完全部后再回头重画）。

画风要求、每张的做法（读 sentence / draw.scene / draw.avoid / draw.people，直接用 prompt 字段，图像模型出图，绝不手写 SVG，potrace 转 SVG 的规格、存放目录、参考图）都和下面第 004 批完全一样。这批不同的只有：

1. 文件名用 draw.outputFile，以 --b006--v3.svg 结尾，带义项号（otter-<词>--s<N>--b006--v3.svg）。同一个词有好几张的（不同义项），画面一定要互相分得开：先看这个词在本批里的其他条目，别画成同一个场景。
2. 这批无人或只画手 202 张（30.3%）：people 是 none 的 126 张整张不画人，hands 的 76 张只画手；person 是一个人，people 是多人。draw.sceneCategory 是场景类别，照 scene 画就自然符合，不用另外处理。
3. 这批很多是抽象义（C 档 360 个里能画的部分），画面是「一句话里的一个现实场景」，图注会显示例句；照 scene 画即可，不要为了表达抽象意思加符号、箭头、对比格。
4. 记录：batch-006-done.json 追加 {"seq", "outputFile", "note"}；每画满 100 张拼一张联系表 review/batch-006-NN.png（每格写 seq 和单词），提交一次，提交信息「词图第 006 批：第 X–Y 张」，推到同一分支。不要推 main，不要开 PR。
5. 画完回报：画了多少张、无人/只画手各多少张、哪几张没把握、文件大小范围、最后的提交号。

---

# 给本地 Codex 的提示词：第 005 批（词书教学义新卡补图，96 张，v3 画风，12-18 PT）

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作，先 git pull。第 004 批还没画完的话，先把 004 画完再画这批。

**任务：** 按 data/vocabulary/word-books/image-prompts/batch-005.json 里 items 的顺序（seq 1–96）一口气画完，不用停下来等 Owner。中断后从 batch-005-done.json 里还没记的第一个接着画。

画风要求、每张的做法（读 sentence / draw.scene / draw.avoid / draw.people，直接用 prompt 字段，图像模型出图，绝不手写 SVG，potrace 转 SVG 的规格、存放目录、参考图）都和下面第 004 批完全一样。这批不同的只有：

1. 文件名用 draw.outputFile，以 --b005--v3.svg 结尾，带义项号（同一个词有两张，如 strike、bound、trial、bet、lie、fine）。两张不要画成同一个画面。
2. 这批无人或只画手 39 张（40.6%）。
3. 只有一张例外：seq 90（lie n.）画面里售票员要笑着指一指墙上的身高线，表示少年的谎被识破了；这是有意的，照画。其余每张仍然没人指着东西讲解。
4. 记录：batch-005-done.json 追加 {"seq", "outputFile", "note"}；画满 50 张和画完时各拼一张联系表 review/batch-005-NN.png（每格写 seq 和单词），提交信息「词图第 005 批：第 X–Y 张」，推到同一分支。不要推 main，不要开 PR。
5. 画完回报：画了多少张、无人/只画手各多少张、哪几张没把握、文件大小范围、最后的提交号。

---

# 给本地 Codex 的提示词：第 004 批（过生词补图，505 张，v3 画风，12-17 PT）

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作，先 git pull。

**任务：** 按 data/vocabulary/word-books/image-prompts/batch-004.json 里 items 的顺序（seq 1–505）一口气画完，不用停下来等 Owner。中断后从 batch-004-done.json 里还没记的第一个接着画。前 494 张是初中查漏词，最后 11 张（tail 字段）是旧原装图里带了字的，按新画面重画。

## Owner 的画风要求（最优先）

图要像从现实里本来就有、从插画图库里挑来的一刻，碰巧就是这个意思；不要为了解释这个词专门摆拍，也不要套固定模式。
1. 不默认画人。people 是 none 的整张不画人，hands 的只画手不画脸，people 的才画人。这批无人或只画手 156 张（31%）。
2. 有人时，人在做自己的事：侧面、背影、3/4 侧，不看镜头，不摆姿势，不举东西给看画的人，没人指着关键东西讲解。
3. 不加解释装置：牌子、卡片、图表、屏幕上的符号、想法泡、箭头、声音线、动作线、图标、前后对比格，都不要。
4. 构图轮换：远景、物件特写、只有手、背影、空无一人的场所，交替来。
5. 没有字、字母、数字、标志。数字词（fifteen、twelfth 这类）也不画数字，靠画面里的东西表达，数不准没关系。

自查：这张图不配单词、单独放进插画图库，看起来像一张普通的生活插画吗？像示意图就重画。

## 每张的做法

1. 读这条的 sentence（例句，图注会显示它，图要和这句话对得上）、draw.scene、draw.avoid、draw.people。画面都已写好，照着画，不要自己改构思。
2. prompt 字段已经拼好（promptPrefix + Example sentence + Scene + Avoid），直接用。图像模型出 PNG（横版，至少 1536×1024），风格参考图：
   - 人物：eqb-original-svg-v1 里的 romantic、slice、key、however、later、local、dream、expect；
   - 无人构图：gaokao-frequency-0097-little、0149-through、0180-off、1428-absorb、0546-everything。
3. 不合格就重新生成；绝不手写 SVG，也不手改路径。
4. potrace 转 SVG：viewBox 0 0 1024 768，四周约 48 边距，只用黑白两色，不带 width/height，没有文字、<text>、<image>、外部字体，≤40 KB（最多 60 KB）。
5. 存到 app/public/vocabulary-assets/gaokao-frequency-v1/visuals/eqb-original-svg-v2/，文件名用 draw.outputFile（以 --b004--v3.svg 结尾）。旧图不要删、不要改。

## 记录和提交

- 每画完一张，在 batch-004-done.json 追加：{"seq", "outputFile", "note"}。没把握的写 note。
- 每画满 100 张：拼一张联系表 review/batch-004-NN.png（每格写 seq 和单词），提交一次，提交信息「词图第 004 批：第 X–Y 张」，推到同一分支。不要推 main，不要开 PR。
- 全部画完后回报：画了多少张、无人/只画手各多少张、哪几张没把握、文件大小范围、最后的提交号。

---

（以下是上一轮的提示词，已画完，留作参考）

# 给本地 Codex 的提示词：第 002、003 批按 v3 画风全部重画（12-16 PT）

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作，先 git pull。

**任务：** 按 data/vocabulary/word-books/image-prompts/redraw-v3.json 里 items 的顺序（v3Index 1–864）一口气画完，不用停下来等 Owner。中断后从 redraw-v3-done.json 里还没记的第一个接着画。

## Owner 的画风要求（最优先）

图要像从现实里本来就有、从插画图库里挑来的一刻，碰巧就是这个意思；不要为了解释这个词专门摆拍，也不要套固定模式。
1. 不默认画人。东西、地方、状态类的词优先不画人或只画手；只有句子讲的是人在做什么、感受什么才画人。整体上无人或只画手的图至少占三成。
2. 有人时，人在做自己的事：侧面、背影、3/4 侧，不看镜头，不摆姿势，不举东西给看画的人，没人指着关键东西讲解。
3. 不加解释装置：牌子、卡片、图表、屏幕上的符号、想法泡、箭头、声音线、动作线、图标、前后对比格，都不要。
4. 构图轮换：远景、物件特写、只有手、背影、空无一人的场所，交替来。连续几张都是「人物半身居中 + 道具」就是错的。
5. 没有字、字母、数字、标志。

自查：这张图不配单词、单独放进插画图库，看起来像一张普通的生活插画吗？像示意图就重画。

## 每张的做法

1. 读这条的 sentence（例句，图注会显示它）、scene、avoid、people。864 条的画面都已写好，照着画，不要自己改构思。
2. people 是 none 的整张不画人；hands 的只画手，不画脸；people 的才画人，而且按上面第 2 条画。
3. prompt = redraw-v3.json 的 promptPrefix + "Example sentence: <sentence> Scene: <scene> Avoid: <avoid>"。用图像模型出 PNG（横版，至少 1536×1024），风格参考图：
   - 人物：eqb-original-svg-v1 里的 romantic、slice、key、however、later、local、dream、expect；
   - 无人构图：gaokao-frequency-0097-little、0149-through、0180-off、1428-absorb、0546-everything。
4. 不合格就重新生成；绝不手写 SVG，也不手改路径。
5. potrace 转 SVG：viewBox 0 0 1024 768，四周约 48 边距，只用黑白两色，不带 width/height，没有文字、<image>、外部字体，≤40 KB（最多 60 KB）。
6. 存到 app/public/vocabulary-assets/gaokao-frequency-v1/visuals/eqb-original-svg-v2/，文件名用这条的 outputFile（以 --v3.svg 结尾）。旧图（replacesFile）不要删、不要改。

## 记录和提交

- 每画完一张，在 redraw-v3-done.json 追加：{"v3Index", "outputFile", "note"}。没把握的写 note。
- 每画满 100 张：拼一张联系表 review/redraw-v3-NN.png（每格写 v3Index 和单词），提交一次，提交信息「词图 v3 重画：第 X–Y 张」，推到同一分支。不要推 main，不要开 PR。
- 全部画完后回报：画了多少张、无人/只画手各多少张、哪几张没把握、文件大小范围、最后的提交号。
