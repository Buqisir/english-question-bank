# 讲义台分页小试（BUB-533，只是测量工具，不进 main）

三种分页做法的小试页 + 测量脚本。报告和证据在 /mnt/project-files/handout-editor/spike/。

```bash
cd tools/handout-pagination-spike && npm i && npx vite        # http://localhost:5199/{a,b,c}.html?n=4|12|20
node bench/run.mjs a,b,c 4,12,20 1,4 10   # 改字耗时、连打长帧、插删拖块 → out/results.jsonl；node bench/table.mjs 出表
node bench/cross.mjs a 12                 # 跨页光标/拖选/输入法/撤销重做，截图+录像 → out/cross/
node bench/pdf.mjs a,b,c 4,12,20          # 屏幕 vs 服务端 PDF 逐页对比 → out/pdf/
node bench/hidden.mjs                     # 做法 2 被裁掉的段落数
```

- a = 做法 1 按块量高度摆放（src/a.js，ProseMirror 原件，每个正文片段一个视图）
- b = 做法 2 整篇 Tiptap + hugs7/tiptap-extension-pagination 2.1.4（src/b.js）
- c = 做法 3 流式编辑 + Paged.js 0.4.3 整篇重排预览（src/c.js）
- 字体软链到 app/public/fonts/paper（Termes + 思源宋体 CN）。
