# 给本地 Codex 的长期提示词：阅读小卡配图，一批接一批画（12-24 PT 起）

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作，先 git pull。只做小卡配图，不碰词图的批次文件。

**任务：** `design/reading-card-images/` 下 batch-01 到 08（真题）已经画完；现在画模拟卷 batch-09 到 batch-46，共约 2,150 张。提示词边写边推，按批号一批接一批连着画完，不用停下来等 Owner。
1. 当前批：编号最小、`prompts.json` 里 ready 为 true、还有图没画完的 batch-NN。按 items 的 seq 画。
2. 画完一批就提交、推送，再 git pull，接着画下一批。手上的批次画完了、下一批还没推上来时，每 10 分钟 git pull 一次等它，别结束。batch-46 画完后，再等 2 小时看有没有要重画的（见第 3 条），没有再结束。
3. 每次 git pull 后，先看前面几批有没有要补的：outputFile 在那批 done.json 里找不到的，先补上。重画的图会换新文件名（末尾多 -r2）。

这些图放在阅读小卡的标题下面，讲的是「这是什么」。卡里显示成 240×120 像素，所以主角要大，细节要少。

## 每张的做法
1. 先读 oneThing（学生看完要明白的那一件事），再读 scene、mainSubject、avoid、checkNote。画面已经定好，照着画。
2. 直接用 prompt 字段，图像模型出 PNG，横版，至少 1536×1024。先出 1 张，自查不合格再出。人物脸照 eqb-original-svg-v1 里的 romantic、slice、key、however、later、local、dream、expect 画，和词图同一张标准脸；从前的人衣服照 scene 画，脸也用标准脸，真人不照长相画。画风和粗细参考已经通过的 `sample-12/out-12/`。
3. 绝不手写 SVG，也不手改路径。potrace 转 SVG：viewBox 0 0 1024 512，先裁掉 PNG 四周的空白，再等比缩放居中放进去，四周约 24 边距；只用黑白两色，不带 width/height，没有文字、<text>、<image>，最多 60 KB。存到当批的 `out/`，文件名用 outputFile。
4. 骑自行车、骑摩托车的人都戴头盔。不要整张大面积涂黑，sample-12 的 crown shyness 是上限。夜景只涂一部分背景，能用线条说清就用线条。
5. 自查：把图缩到 240×120，盖住标题，看能不能猜出 oneThing 说的意思；再对照 checkNote。手指、手臂、动物腿、车轮放大看一眼。猜不出或画错就重画；重画两次还不行就换构图再试一次，仍不行先留最好的一版，在 done.json 的 note 里写哪里没画好。
6. 图里不出现文字、字母、数字、旗帜、地图、地球仪。scene 里写字的地方只画波浪线。

## 并行
几张、几批都可以同时画，每个任务认领不重叠的 seq；并行数从 4 起，没有限流就往上加，遇到限流减半。各任务写自己的临时记录，由一个主任务合进 done.json 并提交。

## 记录和提交
- 当批的 `done.json`：每张一条 {"seq", "outputFile", "note"}。
- 当批的联系表 `contact.png`：每张按 240×120 放，每格写 seq 和标题。
- 每画完一批提交一次，提交信息「阅读小卡配图第 NN 批：X 张」，推之前先 git pull，推到同一分支。不要推 main，不要开 PR。
- 每批回报：画了几张、哪几张没把握、文件大小范围、提交号。
