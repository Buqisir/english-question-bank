# 给本地 Codex 的提示词：阅读小卡配图样张（12 张，12-24 PT）

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作，先 git pull。只做下面这一件事，不碰词图的批次文件。

**任务：** 读 `design/reading-card-images/sample-12/prompts.json`，按 items 画 12 张图，SVG 存到 `design/reading-card-images/sample-12/out-12/`，文件名用 outputFile。

这些图放在阅读小卡的标题下面，讲的是「这是什么」。显示时只有约 280×140 像素，所以主角要大，细节要少。

## 每张的做法
1. 先读 oneThing（学生看完要明白的那一件事），再读 scene、avoid、checkNote。画面已经定好，照着画。
2. 直接用 prompt 字段，图像模型出 PNG，横版，至少 1536×1024。每张出 3 个版本，挑最好认的一个。人物脸照 eqb-original-svg-v1 里的 romantic、slice、key、however、later、local、dream、expect 画，和词图同一张标准脸；第 6、7 张是从前的人，衣服照 scene 画，脸也用标准脸，第 7 张不照真人长相画。
3. 绝不手写 SVG，也不手改路径。potrace 转 SVG：viewBox 0 0 1024 512（注意比词图扁），先裁掉 PNG 四周的空白，再等比缩放居中放进去，四周约 24 边距；只用黑白两色，不带 width/height，没有文字、<text>、<image>，最多 60 KB。
4. 第 1、3、7、11 张的 scene 点名了整块涂黑的地方（树冠、壶里、夜空、乌云），照着涂黑，亮的地方留白。
5. 自查：把图缩到 280×140，盖住标题，看能不能猜出 oneThing 说的意思；再对照 checkNote。猜不出就重画，重画两次还不行就留最好的一版，在 done.json 的 note 里写哪里没画好。

## 记录和提交
- `design/reading-card-images/sample-12/done.json`，每张一条 {"seq", "outputFile", "note"}。
- 拼一张联系表 `design/reading-card-images/sample-12/contact.png`：12 张都按 280×140 放，每格写 seq 和标题。
- 12 张画完提交一次，提交信息「阅读小卡配图样张：12 张」，推到同一分支。不要推 main，不要开 PR。
- 回报：画了几张、哪几张没把握、文件大小范围、提交号。
