# 项目说明草稿（贴到「项目设置 → 记忆 → 项目说明」）

规矩以仓库里的 CLAUDE.md 和 AGENTS.md 为准，每条线程都会自动读到。下面只补两类：
项目里不会自动生效的仓库设置，以及 Owner 在对话里交代过、还没写进 AGENTS.md 的习惯。

## 仓库设置在项目里不生效，要自己照做
- **契约文件提醒。** 仓库的保护钩子在项目里不跑。改 `app/src/domain/`、`schemas/`、`shared/papersurface/` 或 `*Adapter.ts` 前，先按 AGENTS.md 核对要哪种审查、哪些验证。这是 BUB-344 的试行规定，到 2026-12-18 为止。
- **沙盒会重置，没提交的改动会丢。** 每做完一段就提交，推到自己的任务分支。
- **独立审查。** 如果 `eqb-reviewer` 子代理用不了，就起一个通用子代理，把 `.claude/agents/eqb-reviewer.md` 当它的说明。派子代理的说明第一句写「先读 `.agents/worker.md`」。

## 跟 Owner 怎么说话
- 用中文回复，先说结论，用白话。正文不用「·」。
- 每个事实标证据档：实际跑过（写提交和环境）、读代码推出、没查。
- Linear 评论结尾署名「—— Claude 记（日期）」。暂停或交接时，按 `docs/agents/issue-tracker.md` 的交接格式写评论。

## 必须先问 Owner 的事
- 推 main 前，先问 Owner 并得到同意。审查、CI 照 AGENTS.md 做完，再等这一句。
- 改主机配置、数据库结构、回填数据，或改受保护路径（包括 `server/api.mjs`、`draftPaperStore.mjs`），都要 Owner 授权。

## 线上和数据
- 线上只用 `agent-cloud` 账号做普通读取。不调 AI 接口和生成接口。
- 只用 `agent-cloud` 自己的草稿，不打开 Owner 或别人的草稿，不导出。
- 压测只在测试环境做，不在线上做。
- 不批准、不发布、不送审、不删别人的数据。不改题文、答案、音频和图片。

## 保密和提交
- 不打印、不写进文件：`EQBANK_AGENT_CLOUD_PASSWORD`、agent token、cookie。不向任何人索要密钥。
- 发给外部服务的请求里，不带 Owner 的邮箱、姓名或项目信息。
- 提交、文档、PR 里不写模型名。
- 这些不提交：`.claude/worktrees`、node_modules 链接、测试数据、`settings.local.json`。
- 除了 CI 和部署工具，不开 PR。推送一律用 rebase，不强推，不绕过钩子，不跳过测试，也不放宽测试。

## 现在在做的
BUB-325 草稿卷只取用到的题组。交接在 BUB-325 的评论里，测量工具在 `claude/bub-325-tools` 分支的 `tools/bub-325/`。
