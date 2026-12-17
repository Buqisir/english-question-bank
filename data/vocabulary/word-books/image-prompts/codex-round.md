# 给本地 Codex 的提示词（第 003 批，按轮画）

第 002、003 批已画完。现在画第 001 批剩下的 31 张，见文末那一节（12-16 PT 改，规矩有变，务必先读）。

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

## 第 001 批剩下的 31 张（12-16 PT 改：像从现实里挑来的图）

第 1 轮（12-16 PT，旧前缀）31 张已画完，但正是 Owner 不要的套路，除 amount 外 30 张写进了 batch-001-redo.json，按下面的新规矩全部重画（覆盖原文件名，重画完从 redo 删掉，并在 done 那条 note 写「v3 已重画」）。条目用 batchIndex 编号；画面、避免、文件名在同一条的 scene、avoid、outputFile 字段，prompt 字段已拼好新前缀（v3），直接用。画完记进 batch-001-done.json（已有 5 条，格式：batchIndex、outputFile、note）往后追加；联系表叫 review/batch-001-round-NN.png；退回的写 batch-001-redo.json。

**Owner 的新要求，比上面所有规矩都优先：** 图要像是从现实里本来就有、从图库里挑来的一刻，碰巧就是这个意思；不要为了解释这个词专门摆拍，也不要套固定模式。具体：
1. 不默认画人。31 张里有 6 张整张不画人（type、account、issue、spot、rate、range），5 张只画手（tend、amount、aspect、material、memory）。照 scene 来，不要自己加人。
2. 有人的时候，人在做自己的事：侧面、背影、3/4 侧，不看镜头，不摆姿势，不举着东西给看画的人，也没人指着关键东西讲解。
3. 不加任何解释用的装置：牌子、卡片、图表、屏幕上的符号、想法泡、箭头、声音线、动作线、图标、前后对比格，一律不要。
4. 构图要轮换：远景、物件特写、只有手、背影、空无一人的场所，交替着来。每张都是「人物半身居中 + 道具」就是错的。
5. 风格参考：除了上面 8 张人物参考，再加 5 张原装的无人图当构图参考：eqb-original-svg-v1 里的 gaokao-frequency-0097-little.svg、0149-through.svg、0180-off.svg、1428-absorb.svg、0546-everything.svg。

自查时多问一句：这张图如果不配单词，单独放进一个插画图库，看起来像一张普通的生活插画吗？像示意图就重画。
