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
- 有：基本拉丁、é è ê ë ï î ô ö ü ç à â ñ 等常用带符号字母、弯引号 ‘ ’ “ ”、– —、…、•。
- 缺字（两款相同）：U+00A0 不换行空格、U+2009 细空格、U+202F 窄不换行空格、
  ¡ ¢ ª ¯ ± ² ³ µ ¹ º ¼ ½ ¾ ¿ Æ Ð Ø Þ ß æ ð ø þ、Œ œ、™、连字 ﬁ ﬂ。
- 缺字处理（字帖统一，`shared/copybook/copybookFonts.mjs`）：排版前用 `normalizeCopybookText`
  把三种空白换成普通空格；其余缺字回退到斜体无衬线（`COPYBOOK_FALLBACK_STACK`，元素设
  `font-style: italic`，`@font-face` 对每款同时登记 normal 和 italic，衡水体本身不会被再斜一次）。

## 使用

- 键名、CSS 名、URL 前缀和字体栈：`shared/copybook/copybookFonts.mjs`。
- 浏览器：`/fonts/copybook/hengshui-gel.woff2`（静态资源，不需登录），或引用本目录的 `fonts.css`。
- 服务端读字节：`new URL('../app/public/fonts/copybook/hengshui-gel.woff2', import.meta.url)`
  （写法同 `server/paper-fonts.mjs`）。Chromium 直接认 woff2。
- 校验：在本目录运行 `sha256sum -c SHA256SUMS`。
