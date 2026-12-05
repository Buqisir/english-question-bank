# BUB-325 草稿卷切片：测量和复核工具

这是 BUB-325 第 2 步用的临时工具，只放在 `claude/bub-325-tools` 分支，不进 main。
代码在 `claude/bub-325-trial` 分支。进展和数字见 Linear BUB-325 的评论。

## 本地试验台

```bash
node tools/bub-325/rig.mjs            # 第一次：建本地库、导入样卷、建 owner 账号，API 9922、Vite 5309
node tools/bub-325/rig.mjs --reuse    # 之后：沿用已建的数据
```

- 数据目录默认是 `tools/bub-325/data`，可以用 `BUB325_DATA` 换地方。数据目录不要提交。
- 账号：`owner` / `bub325-owner-pw-1`，`member1` / `bub325-member-pw-1`。只在本地试验台里用。
- `gzproxy.mjs` 在 API 前面加一层和 Caddy 一样的 gzip（9933），测传输量时用。

## 整卷页逐像素复核（止线：整卷页必须逐像素一致）

```bash
node tools/bub-325/baseline.mjs <输出目录>
node tools/bub-325/cmp.mjs tools/bub-325/baseline-after-3 <输出目录>
```

- 拍 5 套卷，每套拍 1440 和 390 两个宽度，共 10 张，比较截图哈希和 DOM。
- 最后一行打印 `ALL IDENTICAL` 才算过。
- 基准 `baseline-after-3` 是试验分支 0220b89fc 上拍的，和试验开始前 main 上拍的那份完全一致。7e3243d21 上重拍的也和它完全一致。

## 切片和整卷等价对比

```bash
node tools/bub-325/sliceequiv.mjs allgroups.txt local
```

- 用切片建出的题组模型，和用整卷建出的模型，逐项比较。
- 写作有一处已知差别：只切续写时，续写前面多出一个部分标题。
- 线上数据那一轮用的是 agent-cloud 只读取回的 9 套卷。那批数据没有提交，要重取就照只读规矩来。

## 计时

```bash
node tools/bub-325/timing3.mjs
```

- 要先起好：试验台、`gzproxy.mjs`、两份生产构建的 `vite preview`。5311 是切片版，5312 是对照的旧版；`QUESTION_BANK_API_PORT=9933`。
- 网络两档，每档 3 次取中位数。同一轮里测四样：
  - 带等待规则的切片版；
  - 去掉等待规则的切片版；
  - 去掉等待规则的旧版；
  - 预览，分已排过和第一次排。
- 「去掉等待规则」只在测试浏览器里把 `--wait-show-delay` 调大（`ungate.js`），不改代码。
- 结果在 `results/timing-step2b.json`。`results/timing-step2.json` 是没去掉等待规则的那轮。
- `prof3.mjs` 看单次的请求时间线、灰块出现和消失、长任务。`mediacheck.mjs` 查切片带没带媒体。
- 本地听力样卷没有音频，所以带媒体的切片没计过时。

## 卷面和学生卷逐项对照（第 2 步收尾）

```bash
node tools/bub-325/sheetcheck.mjs 'paper~group,paper~group,...' <输出目录>
node tools/bub-325/sheetfallback.mjs <输出目录>
node tools/bub-325/sheetplayers.mjs
```

- `sheetcheck`：把 owner 的当前草稿设成这些题组，取服务器学生卷 HTML，再打开 `?sheet=` 卷面，逐项比部分标题、题组顺序、阅读字母、题号和空格号。最后一行 `SAME n items` 才算过。会改 owner 当前草稿，整卷页像素复核前要把草稿恢复成拍基准时的样子，否则「已在草稿卷」剪刀和「草稿 · n」会让截图不同。
- `sheetfallback`：来源卷打不开、注入缺字（U+2082）两种情况下，占位是否出现、其余组是否照画、后面题号是否连续、占位链接能否打开原卷那一组。
- `sheetplayers`：草稿卷上没有听力播放器，坏的 sheet 网址显示无效目标页。
- 整卷页像素基准要在同一台机器、同一个 Chromium 下拍：另起一个父提交的 worktree，Vite 开在 5310，用 `baseline.mjs` 改端口后拍，再 `cmp.mjs`。换了机器直接比 `baseline-after-3` 会全部 PNG 不同（DOM 相同）。
- 本机 Playwright 要 chromium-1223，下载被挡时把 `/opt/pw-browsers/chromium-1243` 软链成 1223 才能跑服务器排版；`verify-paper-canonical-cloze-grammar-consumption` 在这种环境下 main 上也会报 `flow-end`，不算改动引入。
