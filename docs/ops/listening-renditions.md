# 省流量听力音轨（Opus 24k / AAC 32k）运维说明

## 是什么

导题时从 `playback.mp3` 多转两条轻量音轨，播放器按设备挑一条，出错退回 MP3：

| 音轨 | 文件 | 给谁 |
| --- | --- | --- |
| `opus24` | `listening/playback-opus24.webm`（Opus 24k 单声道） | 苹果 WebKit 以外的浏览器 |
| `aac32` | `listening/playback-aac32.m4a`（AAC-LC 32k 单声道，faststart） | 苹果 WebKit（iPhone/iPad/Mac Safari） |

- 存储：侧库 `data/listening-rec/renditions/<playback sha256>.<id>.<webm|m4a>` + 同名 `.json`，按录音内容绑定，不改发布摘要、不重发卷。
- 上传：导题账号 `PUT /api/listening-renditions/:paperId/:renditionId`，服务器只校验不转码（容器/编码/单声道、时长和 MP3 差 ≤0.1 s、大小上限）；已有音轨返回 `unchanged`，只有 Owner 带 `?replace=1` 才换。仅 Owner 可见的卷（软发布）也能传：只有这一个请求按 Owner 可见的范围找卷，导题账号仍打不开、听不了那份卷（BUB-667）。
- 读取：开关打开时 `listeningAudio.renditions` 才出现；静态路由和 MP3 同样支持 Range/206/HEAD、同缓存头。
- 代码：`shared/listening-renditions/format.mjs`、`server/listening-renditions/`、`scripts/import-pipeline/lib-listening-opus.mjs`、`app/src/features/paper-browse/listeningAudioSource.ts`。

## 开关

`QUESTION_BANK_LISTENING_OPUS`，默认关。关着时页面和以前完全一样（没有「⋯」、不显示大小）。

## 打开开关前的清单（三条都齐了再向 Owner 申请）

1. Owner 用 iPhone 在题本页走 AAC 轨点几句精听：逐句起止正常、句首不吞（苹果起播补偿 AAC 0.17 s、MP3 0.2 s，见 `sentencePlayback.ts` 的 `sentenceLeadSeconds`）。
2. 安卓真机走一遍 Opus 轨：整卷放、拖进度、精听逐句、切省流量开关。
3. 旧卷两条音轨补转：经 Owner 同意后，在导题机器上做（不在生产主机转码），按卷串行、有间隔，完成到约定的比例。

## 实测依据

- Owner iPhone（2026-12-11，各 20 次）：AAC 32k 20/20，句首少 160.8 ms（中位）/ 161.6 ms（最大）；MP3 96k 19/20，173.5 / 184.3 ms。
- Owner 试听 MP3 96k / Opus 24k / Opus 32k / AAC 32k，听不出差别。
- iPhone 上 WebM Opus 放不出、Ogg Opus 跳转误差大，所以苹果走 AAC。

## 退回与排查

- 浏览器放不了轻量音轨时自动退回 MP3 并接着放，本会话内不再试（`sessionStorage` 键 `eqb-listening-opus-failed-v1`）；网络错误不记。
- 退回会 `POST /api/listening-renditions/fallback` 记一条前端日志（带 UA 和失败的音轨 id），限速。
