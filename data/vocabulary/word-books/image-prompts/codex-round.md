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

1. 读这条的 sentence（例句，图注会显示它）。有 scene / avoid 就照着画。
2. **没有 scene 的条目（v3Index 101 起）由你自己写画面**：先想现实中哪个场景里这句话自然会发生，写一句英文画面描述（地点、谁或什么、在做什么、取景远近），守上面五条；写进 done 那条的 scene 字段。好例子：redraw-v3.json 前 100 条，以及 batch-001.json 里 drawQueue 那 31 条（styleVersion 3）。
3. prompt = redraw-v3.json 的 promptPrefix + "Example sentence: <sentence> Scene: <scene> Avoid: <avoid>"。用图像模型出 PNG（横版，至少 1536×1024），风格参考图：
   - 人物：eqb-original-svg-v1 里的 romantic、slice、key、however、later、local、dream、expect；
   - 无人构图：gaokao-frequency-0097-little、0149-through、0180-off、1428-absorb、0546-everything。
4. 不合格就重新生成；绝不手写 SVG，也不手改路径。
5. potrace 转 SVG：viewBox 0 0 1024 768，四周约 48 边距，只用黑白两色，不带 width/height，没有文字、<image>、外部字体，≤40 KB（最多 60 KB）。
6. 存到 app/public/vocabulary-assets/gaokao-frequency-v1/visuals/eqb-original-svg-v2/，文件名用这条的 outputFile（以 --v3.svg 结尾）。旧图（replacesFile）不要删、不要改。

## 记录和提交

- 每画完一张，在 redraw-v3-done.json 追加：{"v3Index", "outputFile", "scene", "people": "none" | "hands" | "people", "note"}。没把握的写 note。
- 每画满 100 张：拼一张联系表 review/redraw-v3-NN.png（每格写 v3Index 和单词），提交一次，提交信息「词图 v3 重画：第 X–Y 张」，推到同一分支。不要推 main，不要开 PR。
- 全部画完后回报：画了多少张、无人/只画手各多少张、哪几张没把握、文件大小范围、最后的提交号。
