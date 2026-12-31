# 云端讲评

新卷的讲评在送生产前写好、复核、装回，线上只出一版（Owner 2026-12-23，BUB-625）：
走 `fast-import.mjs lecture <id>`，步骤见 [云端导题](../../.agents/skills/importing-papers-cloud/SKILL.md) 第 2、5 节。
模拟卷一位复核、真题两位独立复核，由脚本派单并核对每条意见都有结论。
听力讲解不论什么卷都由两位独立复核，由 `finish` 派单，复核完才放行本机预览和送审（BUB-680）。
本文其余部分用于**已经送审或上线的卷**补讲评、改讲评。

## 已送审版本抽查

按工单给出的 `paperId`、`revisionId` 和审卷链接，用 `agent-cloud`（`owner` 角色）登录
[eqbank.cc](https://eqbank.cc)，逐卷、逐题读完该 revision 的全部讲评，翻完该批解析 PDF。
记录看过的题号、漏印、错印及新出现的版式问题。内容按[讲评审阅标准](lecture-review-standard.md)核对。

- 审卷页 `https://eqbank.cc/?view=ops-review&paper=<paperId>&rev=<revisionId>`。网页预览打开「讲评」，PDF 菜单选「解析 PDF」。
- 同一登录会话、同一 revision，按实际题型逐文件读取 `GET /api/import-review-preview/revisions/<rev>/asset/analyses/<file>.json`。`/asset/paper-assets.json` 返回 404。
- 用 `GET /api/import-review-preview/revisions/<rev>/asset/paper-asset.json` 的 `answerKey.answers` 按 `questionNo` 核对。`answer` 是生效答案，`officialAnswer` 保留原官方答案。[审卷路由](../../server/import-review/importReviewRoutes.mjs#L1154-L1181) · [文件名](../../server/import-review/revisionProjection.mjs#L1764-L1769)

| 题型 | 文件名 |
| --- | --- |
| 听力 | `listening-analysis-v1.json` |
| 阅读四选一 | `reading-choice-analysis-v1.json` |
| 七选五 | `seven-choices-analysis-v1.json` |
| 完形填空 | `cloze-analysis-v1.json` |
| 语法填空 | `grammar-fill-analysis-v1.json` |
| 应用文与读后续写 | `writing-analysis-v1.json` |

在工单逐条记卷名、题型或篇章、题号、原句、实质错误及改法，评论末尾署名。
全批无问题时写「本批无问题」，同样署名。完成后将标签由「待云端抽查」换成「云端已审」。
云端对题库和审卷页只读，写入限于上述 Linear 评论和标签。
需修订时由本地处理；适用双审的卷先按下文补齐双审，由 Medium 修订、重新合稿，再在获授权后送新 revision 并回报处置结果。此前仅 Neon 审过的模拟卷沿用下文豁免。

## 云端写稿与本地送审

- 两边使用同一个 main 提交并在工单记录。固定 work 目录 `/tmp/eqb-lecture/<paperId>`，
  merge 会逐字比较请求中的 `draftPath`。本地交接后，等云端交回才继续修改该卷。
- 孤立交接分支 `claude/lecture/<paperId>`（`git checkout --orphan`）只传包和草稿，禁止合进 main。
- 云端只写讲评，题文、官方或生效答案、听力音频和图片保持原样。批准、发布和删除由 Owner 负责。

**1. 本地：prepare 并交出**

```bash
paperId=<卷号>; work=/tmp/eqb-lecture/$paperId
node scripts/import-pipeline/lecture-redo.mjs prepare --paper "$paperId" --work "$work"
tar -C /tmp/eqb-lecture --exclude='.hydrate-*' -czf work.tgz "$paperId"
split -b 90m work.tgz work.tgz.part-   # 单个文件超过 90 MB 时
```

核对 `$work/requests/INDEX.md` 首行的 revision。把包提交到孤立分支 `claude/lecture/$paperId` 并推送。在工单写明 paperId、基线 revisionId、main 提交号、分支名和包大小。

**2. 云端：写讲评、merge、看 PDF**

拉分支，合并分片（`cat work.tgz.part-* > work.tgz`），解包到 `/tmp/eqb-lecture/`。按 `requests/` 里的请求和[讲评审阅标准](lecture-review-standard.md)写草稿，保存到请求中的 `draftPath`。

```bash
node scripts/import-pipeline/lecture-redo.mjs merge --work "$work"
pdftoppm -r 120 -png "$work/ready/bundle/products/analysis.pdf" "$work/analysis-page"
```

旧听力解析的中文译文有个别错字（人名写错等）时，merge 加 `--listening-translation fix.json`，内容为 `{materialId, before, after, reason}`，一次只改一处中文，听力其余文字不变；逐句时间会按现在的对法更新，改了哪几句会印出来，存着的分句和现在的对不上就停。回执的 `relabelConnectedSpeech` 列出文字或第一遍时间变了的段（`unmarkable` 是改完没有逐句、标不了的），发完要重跑这些段的连读标注，不然标注会悄悄不显示。逐句译文里也有同样的字时会拒绝；要改几处，或改讲解、大意、逐句译文、带英文的句子，写成 `{paperId, edits: [{target, field, before, after, reason}]}`：`target` 是段号（`listening-text-6`）或题号（`question:listening:9`），`field` 是 `translationZh`、`summaryZh`、`sentences/<句号>`、`reasonZh`、`stemTranslationZh`、`optionTranslationsZh/B` 或 `distractors/A`；有逐句译文的，整段和逐句要一起改到相同；原句在字段里要正好一处，引的英文要在原文或题面里，一处不合格就全不改；线上缺着的逐句译文用 `sentences/<句号>` 补，`before` 写空，`after` 要和整段译文里的字一样；整段都没有逐句的，现在能对出时间就可以一次补齐：每句一条，句号和英文看 merge 报的清单，连起来要和整段译文逐字相同，缺一句、有一句对不上词都会停；原来有译文的句子改完没有了，合稿会停；只改这些、没有别组草稿时加 `--only ''`；要和 `--only` 选中的别组草稿一起合，不能与重写的听力草稿同用。

逐页核对题号、解析和排版。通过后只把 `drafts/` 目录提交到同一分支的 `drafts/` 下并推送（不推整个 work，不推 `ready/`）。分支推不上时推到自己的会话分支，在工单写明分支名。在工单回报改过的题组和检查结果。

**3. 本地：合稿、双审、修订、送审**

1. 核对基线 revision、main 提交和交回的 `drafts/`，用交回的草稿替换 `$work/drafts`，运行
   `node scripts/import-pipeline/lecture-redo.mjs merge --work "$work"`。
2. 将同一份合稿同时交 Astra 6.2（`astra62-architect`，high）与 Neon（`gemini-4-neon-high`）逐套独立审。
   两家只报会让老师讲错、学生学错的问题。审阅交接写明范文字数只看现有写作词数门禁，
   不报长短或与题面「约 80／150 词」不符的意见。
3. 主会话采纳两家都提出的问题（凡针对范文字数的意见一律不采纳），单方意见对照原文判断，分歧写明取舍。Medium 只改采纳项并重跑 merge，明确不采纳的意见简记理由。未完成双审与采纳项修订前不得送审；完成后无需再送复审。
4. 仅在已获送审授权且 `$work` 无 `upload-attempt.json` 时运行
   `node scripts/import-pipeline/lecture-redo.mjs push --work "$work"`。已有记录先只读核对同一次尝试。
   push 重新核对最新 Candidate 和每个文件的哈希。失败即停，保留证据并记工单。成功后记录新
   `revisionId`、审卷链接和处置结果，再删除交接分支。

BUB-286 第 6 批起双审。此前仅 Neon 审过的模拟卷免补审。全部真题讲评（含已送审的真题）
须补齐双审，修订后送新 revision。逐卷在 BUB-287 记录问题数量、每条一句话及类别、改动结果。
同类错误在多卷反复出现时，汇总并建议改写稿提示词或本手册引用的讲评标准。
