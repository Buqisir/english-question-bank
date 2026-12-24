# 题图做成原生或高清

Owner 2026-12-24 定：「不许重新截清楚，而是变高清……要不就我们原生做表格，做不了的就变高清」。起因是 76 张旧卷题图里 64 张只重截就算处理完。
从原卷重截的图只当底图和核对依据，不能当成品。`fast-import.mjs` 在 `figure-recut` 后面的 `figure-block` 步停下，每张图都做好、
对过原卷、有人看过，才往下走；没做完的卷不能完工，也不能送审。

## 选哪条路

从上往下选第一条走得通的：

1. **原生表格**：行列规整的表。改校对底稿录成表格，用 `--redo-from compile` 重跑，这张图就没有了。
2. **图形块**（`block`）：正文里的图表、流程图、框线图、标签、地图、线条插画。格式见 [图形块](../architecture/figure-block.md)。
3. **矢量**（`vector`）：A–D 选项图和表格里的图不能用图形块，画成 SVG，程序输出 600 ppi 的 PNG。
4. **模型重出**（`picture`）：噪点多、描线会糊的插画。要花积分，先写 `waiting`，攒成一批报价，Owner 看过前后对照点头后再写 `ownerRef`。
5. **照片**：只用放大模型，关掉人脸增强，不让模型重画，也走 `picture`。脸和原图对不上就保留重截图，请 Owner 点头，
   在 `signals/figure-owner-refs.json` 里写 `keepCut`（见下）。

## 画的时候

- 工作目录 `imports/ocr-proofread/<id>/` 里的 `fast/figure-block/request.json` 列出每张图的底图、底图摘要、能走的路、校对过的字（`words`）和每处字的像素坐标（`places`，识别结果，只用来定位）。
  没有 `words` 的图要自己对着底图逐字读。
- 字、数字、单位逐字照原卷。原卷印错或截断的照原样画，报上来，不自己补。
- 信息在形状里的（弧长、柱高、散点、地图底纹），从底图像素量坐标，不按感觉画，也不写出原卷没印的数值。
- 选项图里不画 A、B、C、D：网页和 PDF 会在图外印字母。四张的画布一致。
- 旧图已经补全的边、收掉的残字，新图照样保留。

## 交什么

每张图一个文件，放在 `imports/ocr-proofread/<id>/figure-drawings/`，文件名照 `request.json` 的 `writeTo`：

```json
{
  "schemaVersion": "figure-drawing-v1",
  "mediaId": "照抄 request.json",
  "baseSha256": "照抄 request.json",
  "route": "block",
  "figureBlock": {},
  "notes": [{ "about": "线 新图少了：x 120–135，y 40–55", "reason": "原图这里是脏点" }]
}
```

| `route` | 另外要写 |
| --- | --- |
| `block` | `figureBlock`。里面贴了原卷截图（`image` 构件）的，要 Owner 点头并写 `ownerRef` |
| `vector` | `svg`：同一目录里的 `.svg` 文件名，长宽比和底图一致。只收线条和文字，不收 `<image>`、`<style>`、脚本和外部链接。描成线条的字用 `words` 补写 |
| `picture` | `file`（同一目录里的 `.png`）、`sha256`、`words`（图里的字，一行一项）、`ownerRef`；还没点头只写 `waiting`（中文理由） |

底图换了（框改过），旧文件不再算数，要照新底图重做，改 `baseSha256`。`ownerRef` 只写 Owner 本人那条消息的编号或链接。

## 机器查什么，人看什么

- 字：新图的字和校对稿逐字比；图形块里字写进了别的格子会指出来，矢量图和重出的图靠人看位置。
- 线：新图和底图叠在一起，偏过 2 个扫描像素的地方逐处列出。
- 色：整块颜色和底图不同的地方逐处列出，比如两种颜色的柱子接错了位置。字旁边不比。
- 每一处要么改图，要么在 `notes` 里照抄这一处并写中文理由。`about` 可以是数组，几处同一个理由写一次。模型重出的图不比线和色。
- 都有交代后再停一次，给出 `fast/figure-block/drawing-N.png`：左边原页，中间新图，右边叠图（红是少了，蓝是多了，橙是颜色不同）。
  **换一个没画这张图的人看**，字、数字、形状、位置和理由都对，才运行带 `--drawings-checked` 的命令。图或理由变了会再停。
- 机器看不出很浅的线（如网格线）少了、相近的颜色弄混、图例和柱子配错，也看不出校对稿本身的错字，这些靠人看。

## 没有底图的

以前批准过放宽框或盖过标记的截图，没有记下在原页上的范围，程序对不了。按新框重做：把校对底稿的 `figureRegion` 改成要的范围，
用 `--redo-from compile` 重跑，再照上面的办法画。

## 保留重截图

只有 Owner 对这一张点了头才行。在 `signals/figure-owner-refs.json` 这张图的那一条里写
`"keepCut": "中文理由"` 和 `"ownerRef": "cmsg_…"`，再重跑。没有这两样，`figure-decisions.json` 记 `pending`，
理由「只重截，还没做成原生或高清」。
