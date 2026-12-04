# Ticket 33 · 当前精确重放期望

Ticket 33 原验收 [历史记录](ticket-33-shared-surface-proof-v1.json) 保留原字节，文件 SHA-256 为 `00c538f1d67407ac82c05985be58d3cf6fe6970c24fe60fab6ac3c1a8f91fe0c`。本文件所附的 [当前期望](ticket-33-shared-surface-proof-current-v1.json) 仍使用 Ticket 33 v1 证据格式。验证器以当前期望做完整的逐字段比较。

BUB-322 归因对照重放了历史提交 `23845457a7d7d655d7f9feac84c115af51ae9882`、BUB-322 前基线 `55e8272fa29bcf781abfe70444863d0bb2bc1b26`、候选 `02b31c0ac914522b504a67cce5933e7ef83d5669` 加组 ID 提取器 blob `64d03565a5521ea10aab03edacfbd7a5f17bc232`。归因和复现依据记录于本地 `.scratch/bub322-ticket33-replay-attribution.md` 与 `.scratch/bub322-ticket33-print-selector-check.log`。

| 卷 | Screen plain / lecture 历史值 | 当前值 |
| --- | ---: | ---: |
| 2025-I | 18,144 / 18,080 | 18,257 / 18,263 |
| 2022-II | 17,025 / 16,961 | 17,128 / 17,134 |
| 浙江 2021-06 | 14,950 / 14,895 | 14,929 / 14,930 |
| 2023 乙 | 14,894 / 14,838 | 14,893 / 14,894 |

2025-I 每种模式各有 2 字符来自本单封存 DOCX 夹具的两处标题显示。其余 Screen 长度变化在基线已经出现。2023 乙教师版 PDF 的 7→8 页也已在基线复现，基线和候选使用相同打印输入、字体及浏览器，打印 HTML 和末两页像素一致。当前期望只更新上表八项长度、该教师版页数和派生摘要。
