# 给本地 Codex 的提示词（第 003 批，按轮画）

第 002 批 723 张已画完（12-16 PT），现在画第 003 批 163 张。

Owner 每轮只发一句话（例：「按 codex-round.md 画 25 张」）。张数由 Owner 定，前几轮 25 张，没问题后会加大。

---

在仓库 Buqisir/english-question-bank 的分支 claude/project-thread-owy4ad 上工作。先 git pull 到最新。

本轮：按 data/vocabulary/word-books/image-prompts/batch-003.json 里 drawQueue 的顺序，从 batch-003-done.json 里还没记的第一个开始，画 Owner 说的张数（没说就 25 张）。画够就停，不要往下画。

开工前必读：
1. data/vocabulary/word-books/image-prompts/style-guide-v2.md 全文，尤其是「人物要像原装图」和「交付」两节。
2. 打开 style-guide 里列的 8 张原装参考图（eqb-original-svg-v1 里的 romantic、slice、key、however、later、local、dream、expect），渲染成 PNG，作为每张图的风格参考。

每张图的做法（一张一张来，不要批量套模板）：
1. 读这一条的 sentence（例句）、draw.scene（画面）、draw.avoid（避免）。画面必须让人一眼看出例句里高亮的那个词的意思。
2. 用图像模型（gpt-image / ChatGPT 画图）按这一条的 prompt 字段出 PNG，横版，至少 1536×1024，带上参考图。
3. 自己看一遍再交：人和原装图像不像（3/4 侧脸、钩线鼻子、小黑椭圆眼、头发一整块黑）；人和道具是不是够少；有没有字；看图能不能猜到这个词。不合格就重新生成，不要手改路径，也绝不手写 SVG。
4. 用 potrace 转成 SVG：viewBox 0 0 1024 768，四周留约 48 边距，只用黑白两色，不带 width/height，没有文字、<image>、外部字体，每个文件不超过 60 KB。
5. 存到 app/public/vocabulary-assets/gaokao-frequency-v1/visuals/eqb-original-svg-v2/，文件名用这一条的 draw.outputFile。

本轮做完后：
1. 在 data/vocabulary/word-books/image-prompts/batch-003-done.json 里追加本轮画的条目（格式同 batch-001-done.json：seq、outputFile、note；没把握的写进 note）。
2. 把本轮的图拼成一张联系表 PNG（每格下面写序号和单词），放进提交里：data/vocabulary/word-books/image-prompts/review/batch-003-round-NN.png（NN 是轮次，按已有文件往后数）。
3. 提交一次，提交信息写「词图第 003 批第 NN 轮：drawQueue 第 X–Y 张」，推到同一分支。不要推 main，不要开 PR。
4. 回报：画了 drawQueue 第几到第几个、几张、哪几张没把握、文件大小范围、提交号。

## 第 1 轮验收后补充（12-15 PT）

- 开工先看 batch-003-redo.json：里面有条目就先按 reason 重画这些（覆盖原文件名），再接着画新的；重画的张数算在本轮张数里。重画完把对应条目从 redo 文件删掉，并在 done.json 那条的 note 写「已重画」。
- 背景要更空：不要每张都加门、书架、盆栽、杯子当填充。只画例句需要的人和物，背景最多一两根线（地面、桌沿）。人最多 3 个，能 1–2 个就 1–2 个。
- 文件尽量 ≤40 KB；超过 45 KB 多半是画面太满，先减东西再重出。

## 第 003 批画完以后：补画第 001 批剩下的 31 张（12-16 PT 加）

第 003 批 163 张都记进 batch-003-done.json 以后，接着按 batch-001.json 的 drawQueue（31 个 batchIndex）顺序画，做法和上面一样。区别只有三处：
- 条目用 batchIndex 编号（不是 seq），画面、避免、文件名在同一条的 scene、avoid、outputFile 字段里，prompt 字段已拼好前缀；
- 画完记进 batch-001-done.json（已有 5 条，格式：batchIndex、outputFile、note），往后追加；
- 联系表叫 review/batch-001-round-NN.png，退回的写 batch-001-redo.json。
