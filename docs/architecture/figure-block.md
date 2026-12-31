# 图形块（figure-block-v1）

一张卷面图拆成一批有编号的构件（方框、文字、线、描线、图片），讲解按编号引用，能高亮、能引线、文字能标到词。
代码：格式 `shared/paper-canonical/figureBlock.mjs`，画法 `shared/papersurface/figureBlockTree.mjs` + `figureBlock.css`，
卷面组件 `app/src/shared-ui/papersurface/FigureBlock.tsx`。六张样例在 `scripts/fixtures/figure-block/`，
防回归检查 `scripts/verify-figure-block.mjs`。

## 放在哪

- 挂在材料的 `media[].figureBlock`，跟着编译一直带到卷面和打印。同一张图不能再有 `textRegions`。
- 原图照旧封存，字节和摘要不变。去掉 `figureBlock` 就退回原图；引用了它构件的讲解要一起去掉引用。
- 坐标是原图像素。`canvas` 的长宽比和原图相差不能超过 1%，打印时占的地方和原图一样。
- 导题时怎么画、怎么核对原卷：[题图做法](../import/figure-drawing.md)。
- 只收声明式数据。SVG、HTML 源码、没列出的键一律拒收。

## 格式

`{ schemaVersion, canvas: {width, height}, fontSize, parts, stack }`，`fontSize` 也是原图像素。

| 构件 `kind` | 自己的键 | 用途 |
| --- | --- | --- |
| `box` | `rect`、`paragraphs` 或 `label`、`shape`（rect / rounded / ellipse）、`border`（none / single / double / hatch / stripes / cross）、`fill`、字的几个键 | 有框的格子 |
| `text` | `rect`、`paragraphs`、字的几个键 | 没有框的字 |
| `line` | `points`、`from`、`to`、`arrow`（start / end / both）、`outline`、`fill`、`label` | 连线、箭头 |
| `path` | `rect`、`viewBox`、`layers: [{d, fill}]`、`label`、`areas` | 描成矢量的线条画；`d` 只收绝对坐标的 M、L、C、Z |
| `image` | `rect`、`crop`、`label`、`areas` | 从同一张原图里截的一块（照片） |

- 字的几个键都可以不写：`align`（center / left / right）、`lineHeight`（1 到 2）、`color`（字色，框线仍是黑的）、
  `size`（这个构件的字号，原图像素，不写就用全图的 `fontSize`）、`rotate`（-90 到 90 度，不收 0，花边框不能转）。
  转角度时 `rect` 写转完以后占的那块地方，字以它的中心为轴，不折行；手机上下排时不转，字号也一律和正文一样。
- `fill` 是框的底色。颜色只收 `#rgb` 和 `#rrggbb`。框里的字和底色对比度至少 3；原卷本来更低的，字色取看得清的最近一档，并在做图清单里说明。
- 手机上下排以后，框外的字都落在白纸上：要上下排的图里，压在色块上的浅色字写进带 `fill` 的框，单独的浅色 `text` 会被拒收。
- 箭头写成 `line` 加 `arrow`，不要画成 `path`，也不要用线一圈圈拼出来，不然手机上看不出方向。`points` 从 `from` 走到 `to`，`arrow: "end"` 指向 `to`。
  粗箭头、空心箭头再写 `outline`（外形一圈的点，至少 3 个），电脑和 PDF 就照这个外形画；`fill` 是里面的颜色，不写就是空心。
- 要上下排的图里，每条带箭头的线都要写 `from`、`to`，而且手机上画得出来，画不出来就拒收。画得出来的有三种：
  上一项和下一项各是一个构件；上一项是一个构件，下一项是 `row`，每一格都和它相连；几个构件一个接一个排在它们共同用箭头连着的那个构件下面，彼此之间没有连线。
  一行几格汇到下面一个、同一行里左右相连、`fan`，都画不了箭头，改顺序或整张不拆。
- `border: "none"` 又没有字、没有底色的框拒收。
- `paragraphs` 是 `[{ runs: [{ text, marks? }], indent? }]`，`marks` 收 bold、italic、underline。
- `areas` 是图里的小部位：`{ id, label, outline: [[x, y], …] }`，和构件一样能被引用。
- `id` 全图唯一，小写字母、数字和连字符。有字的构件之间不能重叠。
- `stack: "whole"` 表示整张不拆：手机上也按原位置缩小，先后照 `parts`，先写的画在下面。只给位置本身带意思的图用
  （坐标图、饼图、地图）；框线图、流程图、海报要写上下顺序。柱子、扇区画成 `path`，每一根、每一块都要在 `areas` 里有编号。
- 其余的 `stack` 是手机上的上下顺序，除线以外的每个构件恰好出现一次。每项是构件 `id`，或
  `{ row: [id, …], framed? }`（并排一行，`framed` 是表格的一行），或 `{ fan: id, part: id }`（从上一排的 `fan` 那格展开），
  或 `{ card: [上面三种, …], shape? }`：一组构件共用一个外框，里面照样上下排；`shape: "rounded"` 是圆角框。不能套两层。
- 原图里一个框圈着几个构件（卡片、海报、分区），框照旧画成 `line`，`stack` 里把这几个写成一个 `card`，不然手机上框就没了。
  箭头不跨 `card` 的外框：两头要在同一组里，或都在组外。没有箭头的线跨过外框时，校验不拦，手机上不画。
- 椭圆标题写成 `box` 加 `shape: "ellipse"`，不要画成一圈 `line`，手机上才留得住；椭圆只能用单线框或不画框，只放短标题（手机上最多三行，再多就压线）。

## 讲解怎么引用

`{ figureId 或 mediaId, regionId, quote? }`。`regionId` 是构件或小部位的编号。
`quote` 只能用在有字的构件上，而且在那个构件里只能出现一次；几段之间用 ` / ` 连。编号不存在、引文对不上，一律拒收。

- 正确答案的依据：`answer-evidence` 的 `sourceRanges`。
- 错误选项的依据：annotation `kind: "distractor-evidence"`，`questionIds` 恰好一题，`optionLabel` 是一个错误选项，
  `sourceRanges` 只收图里的引用，`translationRanges` 为 `[]`。

## 画出来的规矩

- 电脑：按原图位置摆，图里的字太小就放大到约 13px，最多撑满版心。
- 手机：按原位置摆时字会小于 11px，就改成上下排，字和正文一样大，图下有「看原图」。`whole` 的图不改排法，图下除了「看原图」还有「放大看」：
  同一张图连同此刻的高亮放大到字 16px，左右滑着看，有标记就先滑到标记处；开着时转屏也留着；放大的那份不带构件编号，引用和点题只认卷面上那一张。
- 没做成图形块的普通插图，手机上（版心窄于 575px）照电脑上那么大，最宽到版心；版心窄于 480px 时图下也有「放大看」，用的是同一个按键和弹层，
  放大到电脑上的两倍、最宽 765px，图上的标记框一起放大。电脑、PDF 和打印不变。A–D 图片选项和表格格子里的图不在内。
- 只有版心窄于 480px 才上下排；电脑上字小于 11px 的图仍按原位置摆，图下也有「看原图」。
- 出 PDF 时图里面按 8 倍大小排好再缩回，字和边不受整像素取整影响；手机上下排的图直接打印时不这样排。字仍能选中，线仍是矢量，外面占的地方不变。
- 打印：没有编号、高亮、引线和按钮。没有图形块的卷，打印 HTML 一个字不变。
- 手机上下排时连线不照原位置画，相邻两项之间补一小段线；原图里那条线有箭头，这一小段也有，朝同一头。
  几个框都用箭头连着上面同一个构件时，左边共用一条竖线。
- 要让学生看到的依据，引用线两头的构件，不要只引用线。
- 特别高的图和原图一样缩进一页。表格单元格里的图和当选项用的图（A–D 图片选项）不能用图形块，会被拒收。
- 照片以外的小图从重截的清晰图描；灰影照轮廓画成一块均匀的浅灰，不要留斑点。
- 花边、描线进 PDF 都要是矢量。带透明的渐变会被压成糊的位图，不要用。

描线工具（potracer，GPL）只在外部用，仓库和网站里不带。
