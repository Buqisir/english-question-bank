# 讲评课件导出小试（BUB-472）

只放测量和试验代码，不进 main。两条路线用同一份讲评数据（仓库测试夹具 paper-zj-2024-jan 阅读 B + 语法填空）各导出一份讲评课件 pptx：

- 路线一：`@openmaic/dsl` + `@openmaic/exporter`（`route-a-slides.mjs` 排版；`patch-pptx.mjs` 补「点击出现」和 DEFLATE 压缩）
- 路线二：网页排版 + `dom-to-pptx`（`route-b-page.mjs`）

```bash
npm i
./build.sh                      # 生成 out/deck.json，打包 dist/，打印包体积
node route-a-node.mjs           # 路线一在 Node 里导出并计时
node run-browsers.mjs           # 三条路线在 Chromium/WebKit（电脑、手机模拟、6 倍降速）里导出并计时
python3 inspect.py out/browser/*.pptx   # 数形状、图片、表格、备注、点击动画
```

WebKit 要先装：`node /opt/node-tools/node_modules/playwright/cli.js install webkit` 和 `install-deps webkit`。
产物和报告不进 git，在项目文件 openmaic-research/bakeoff/。
