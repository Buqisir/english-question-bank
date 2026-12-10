# 字帖（copybook）手写体

Owner 2026-12-10 定：字帖（原「练字纸」）用两款自带 MIT 声明的衡水体，替换原来的
`server/vocabulary/assets/shuyao-hengshui.ttf`（舒窈衡水体，文件里没有许可文字）。
手写体只用在字帖纸面上（DESIGN.md 字道例外）。

| 键 | 文件 | CSS font-family | 上游字体名 | 界面叫法 |
| --- | --- | --- | --- | --- |
| `gel`（默认） | `hengshui-gel.woff2` | `EQB Hengshui Gel` | 衡水中性笔体 / hengshui_gelpen | 中性笔 |
| `pen` | `hengshui-pen.woff2` | `EQB Hengshui Pen` | 衡水钢笔体 / hengshui_fountainpen | 钢笔 |

## 来源与许可

- 上游：https://github.com/pollybird/Hengshui_Fonts
- 固定提交：https://github.com/pollybird/Hengshui_Fonts/commit/8f6cd35ecc78a492142607101f9c39626a55ab7a
  （2026-11-08），2026-12-10 下载。
- 两个文件是上游同名 `衡水中性笔体.woff2`、`衡水钢笔体.woff2` 原样改名，未改字体表。
  `fonts.css` 里以 `EQB` 开头的名字只是浏览器别名。
- 许可：MIT。`LICENSE.txt` 是上游 `LICENSE` 原文（Copyright (c) 2026 pollybird）。
  字体 name 表自身也写着 MIT 全文，版权方 Taizhou Jiangyan Zhongyu Information
  Technology Co., Ltd.（nameID 0/13/14）。分发字体时保留 `LICENSE.txt`。

## 已实测的字体事实（2026-12-10，fontTools 4.x）

- 两个 woff2 和上游同名 TTF 逐字形比对：轮廓坐标、前进宽度、cmap、name 表完全一致。
  只放 woff2（58 KB / 62 KB），不放 TTF（各 1.38 MB，每款约 66.5 万个轮廓点）。
- unitsPerEm 2048；hhea 上伸 1716、下伸 −420、lineGap 0（OS/2 typo/win 相同）。
- 两款的 408 个码位前进宽度完全相同，排版可共用一张宽度表。
- 字母和数字的前进宽度与旧舒窈衡水体完全相同；标点比旧字体窄。
- 不含 U+00A0（不换行空格）、ß、æ、ø、™、连字 fi/fl 等，排版时不要依赖它们。

## 使用

- 浏览器：`/fonts/copybook/hengshui-gel.woff2`（静态资源，不需登录），或引用本目录的 `fonts.css`。
- 服务端读字节：`new URL('../app/public/fonts/copybook/hengshui-gel.woff2', import.meta.url)`
  （写法同 `server/paper-fonts.mjs`）。Chromium 直接认 woff2。
- 校验：在本目录运行 `sha256sum -c SHA256SUMS`。
