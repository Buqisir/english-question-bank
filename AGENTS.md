# Agent Instructions

English Question Bank builds the workbench at `eqbank.cc`. Use the Owner's
current request and accepted spec or [Linear ticket](docs/agents/issue-tracker.md).
Keep adjacent work out of scope and record durable decisions in the spec, ticket or ADR.
Follow the [Linear lifecycle](docs/agents/issue-tracker.md#工单生命周期) for status, updates and closure (Owner 2026-12-04 定).

Development is cloud-led. Cloud sessions write and change the code, skills, subagent briefs,
hooks and agent rules in this repository. Local Mac sessions are expected to do mostly paper
cutting, import and Owner Mac operations, and follow these rules without defining their own
process. (Owner 2026-12-05 定：云端主导开发，skill 和用到的东西都由云端定义；本地以后可能
主要做切卷子、导入卷子。)

## Start safely

- Verify the worktree, branch, HEAD and allowed dirty files before editing.
  Preserve other work. Never stash, clean, reset, rebase, merge or delete someone else's changes.
- Use separate worktrees for parallel code changes and order dependent tasks.
  Parallel imports may share a worktree. Each Agent writes only its paper's
  directories under `scripts/import-pipeline/papers/` and `imports/ocr-proofread/`.
- Use `origin`, pnpm in `app/`, npm in `server/`, and `bash scripts/setup-worktree.sh` for a fresh worktree.
- For each new prohibition or restriction, record its reason, date and the incident that prompted it
  (Owner 2026-12-04 定).
- Every subagent brief starts with “先读 `.agents/worker.md`”, a digest of these rules for
  subagents. Use the [handoff format](docs/agents/issue-tracker.md#交接格式) when pausing or
  taking over work. (Owner 2026-12-05 同意。起因：长规则和进度只留在会话里，压缩或派子代理时会丢。)

## Goal authorization

- A bounded Owner goal authorizes in-scope work, diagnosis, health checks and agreed recovery.
  Ordinary code delivery has standing authority. Honor “先别推”, “先别上”, and “停自动部署”.
- Use “部署” for code deployment and “发布” for paper publication. An import account may
  soft-publish (staff only, visible to the Owner) the latest Candidate through
  `POST /api/import-agent-reviews/papers/:p/revisions/:r/soft-publish` (`fast-import.mjs soft-publish <id>` after
  a production report), then walks it read-only (`fast-import.mjs walk <id>`, one paper at a
  time, never iterating review detail routes). Public publication (“硬发布”) stays with the Owner, except that an import
  account may hard-publish a repair of an already public paper through
  `POST /api/import-agent-reviews/papers/:p/revisions/:r/agent-hard-publish` when the server finds only
  lecture, layout or spelling changes and a clean walk report is bound to it
  ([agent soft-publish spec](docs/cuts/agent-soft-publish/spec.md) S8, Owner 2026-12-09). Agents never use the
  Owner's review-page controls or the shipping token to publish. An Owner authorization to submit
  a batch for review covers subsequent revisions in that batch. (Owner 2026-12-04 定,
  [BUB-341](https://linear.app/bubububu/issue/BUB-341) and [BUB-343](https://linear.app/bubububu/issue/BUB-343);
  soft publication Owner 2026-12-07 定, [BUB-379](https://linear.app/bubububu/issue/BUB-379)。起因：Owner
  要只跟 Agent 聊、云端取回改、新版本顶替线上，不再维护审核页。)
- Production actions require Owner authorization. Migration, schema, DB/R2 operations, paper
  publication, and host changes each need separate explicit authorization. Follow the
  [current server runbook](docs/ops/tencent-server-operations.md) and check the
  [production change record](docs/cuts/launch-deploy/go-live-record.md) before an authorized action.
  Never run `scripts/pull-run-push.mjs` against production without authorization for that operation.
- Ask before expanding privileges, secret access, the target environment or irreversible scope.
  Keep secrets out of repositories, logs, prompts and reusable memory. Command output is
  a log too: look at environment variables only with `scripts/cloud-env.sh names [text]`, which prints
  names and never values; `run NAME -- command` gives one command a secret. Keep account data,
  private student data and full copyrighted passages out of reusable memory.
- For an UNKNOWN result, preserve evidence and locks and reconcile the same operation
  read-only using supported status checks and receipts. Never replay an UNKNOWN operation
  or restore pre-traffic data after traffic reopens.

## Verify the changed risk

- Check affected behavior and direct consumers with the narrowest real checks, including
  exact-page interaction for visible UI changes and real Screen/Print/PDF output for shared
  renderer changes. Run `git diff --check`, reuse natural Actions Full/E2E, rerun only invalidated
  local checks and report skips as skips. See [testing cadence](docs/agents/testing-cadence.md).
- High-risk changes require one independent review of the exact committed candidate before push,
  by an agent that did not write the change. Pure verification check-list additions and removals
  follow the coverage-loss review in [Ship to main](#ship-to-main). Pack/planner changes still
  require a PR. The author drafts the review scope, the Owner approves it for high-risk changes,
  and reviewers stay within it. After the first review, allow at most two follow-up rounds or the ticket’s
  stricter limit. Send unresolved items to the Owner in plain language when the limit is reached.
  See [review levels](docs/agents/review-levels.md) and the
  [review stop rule](docs/agents/issue-tracker.md#范围与审查停止线). (Owner 2026-12-04 定;
  reviewer rule changed 2026-12-05, see below.)

### High-risk changes

The review rule covers authentication, authorization and answer isolation, server admission,
persistence and schema, atomic publication and recovery, question-to-answer mapping,
import upload tooling, shared contracts including Canonical Paper, shared rendering and
pagination, CI and deployment tooling, dependencies and setup that affect those gates,
production configuration and the protected deployment paths below. (Owner 2026-12-04 定.)

The reviewer is a fresh subagent started by the authoring session. Give it the fixed
base/head, the accepted scope, the verification already run and the files to read, not the
author's conclusions. It checks architecture, contracts, behavior, coverage and
counterexamples, and marks each finding Must Fix or Nit. A rebase that changes the reviewed
patch needs the changed part reviewed again. (Owner 2026-12-05 定：取消推 main 前由 Astra 和
Neon 两个指定模型各审一遍的规则，因为开发改由云端主导。)

Use the [`eqb-reviewer`](.claude/agents/eqb-reviewer.md) subagent for this review.

Medium is the implementation or revision model at medium effort, including lecture revisions.

## Ship to main

- Use trunk-based delivery. Default to a task branch from current `origin/main` and deliver
  directly to main outside the PR exceptions below (Owner 2026-12-04 定). Check main CI at startup and before
  pushing. Synchronize and review the clean committed candidate, then push with
  `node scripts/ship-main.mjs --push`: it refuses a stale or non-linear candidate and a red main,
  and runs the pre-push checks first. While main is red, push only a fix or revert (`--fix-red`).
  ship-main queues: it waits until main's current Verify and Deploy finish, and when another
  push wins the race it rebases, reruns the pre-push checks and queues again (Owner 2026-12-08 定。
  起因：12-08 ecc24cc8 部署中途被下一次推送顶掉，没有单独上线).
  `--preflight` runs the checks on GitHub instead of this machine: the whole Verify on a
  `preflight/` branch, then main takes the same commit and reuses that result (Owner 2026-12-23 定,
  BUB-676). One full Verify runs at a time; the coordinator sets the order.
  Never force-push or bypass protection. (Owner 2026-12-06 定。起因：6d92b8c4 推 main 后，一个本地
  不到 1 秒就能复现的检查红了，部署被拦约 1 小时。)
- Open PRs only for CI and deployment tooling: `.github/workflows/`, `scripts/ci-pr-plan.mjs`,
  `.agents/setup`, the pack/planner logic in `scripts/verify-ci.mjs`, deployment scripts,
  controllers and host configuration. Require the independent review in
  [high-risk changes](#high-risk-changes) and complete green PR CI before merge.
- Check-list additions and removals in `scripts/verify-ci.mjs` or `scripts/lib/verificationShards.mjs`
  go directly to main after another Agent reviews for unintended coverage loss. Other
  high-risk changes also go directly to main after their required review.
- Follow the pushed SHA's natural main run (if a newer push cancelled it, follow the newest
  main run that contains it), reconcile delivery and record the commit or PR,
  changes, verification and live status in Linear. See [Ship](.agents/ship.md).

## GitHub Actions CI authority

The natural [Verify workflow](.github/workflows/verify.yml) is the CI authority. Check its
latest attempt for the reviewed PR candidate or exact main SHA. `verify` and `e2e` must
succeed. Deploy only current `origin/main` after all 20 jobs in its latest natural
attempt succeed; its workers may reuse the green preflight of the very same commit. See [ADR-0026](docs/adr/0026-github-actions-ci-authority.md).

## Owner Mac deployment

- Use the persistent `eqb-prod` TCCLI profile and [server operations runbook](docs/ops/tencent-server-operations.md).
  Record verified procedures there. Keep credentials out of documentation and reuse the login for routine operations.
- GitHub Actions `Deploy` is primary. After the latest main Verify attempt passes all 20 jobs,
  every change deploys automatically, protected persistence paths included; no Owner approval
  gate. Honor pauses. For protected-path diffs the plan classifies automatically and errs
  toward `migration` (DB snapshot, no code rollback afterwards): any changed hunk near schema
  DDL, data-changing SQL, the schema version, `PRAGMA` or `.exec(` counts; otherwise
  `code-only`. A manual dispatch may only make it stricter. Schema code outside the protected
  paths is not classified, so keep schema and backfills in those files. Independent review
  before main stays required.
  Host configuration and stable launcher changes follow their separately authorized maintenance
  procedures. See [ADR-0027](docs/adr/0027-owner-local-website-deployment.md). (Owner 2026-12-04 定：
  「无论改哪个文件都能部署，不需要我审批」.)

### Protected deployment paths

The union below preserves each path's existing gate. (Owner 2026-12-04 定.)

- Persistence: `data/sql`, `server/api.mjs`, `server/auth/auth.mjs`,
  `server/draft-paper/draftPaperStore.mjs`, `server/import-review/importReviewStore.mjs`,
  `server/my-space/mySpace.mjs`, `server/paper-import/publisher.mjs`,
  `server/paper-import/storage.mjs`, `server/source-intake/sourceIntakeStore.mjs`,
  `server/user-data`, `server/vocabulary-notebook/store.mjs`, `server/vocabulary/vocabularyStore.mjs`.
- Host configuration: `deploy/Caddyfile.release`, `deploy/eqb-release.service`,
  `deploy/eqb-deploy-controller.mjs`.
- Stable launchers: `deploy/eqb-deploy-transport`, `deploy/eqb-deploy-controller`.

## Owner QA

For visible changes, prepare and smoke-check the exact service, data/login, URL and initial
state after deployment. On `eqbank.cc` use `agent-local` on Mac and `agent-cloud` in cloud
sessions. Owner intentionally assigned `agent-cloud` the owner role. The import accounts
`droid-import` and `agent-cloud-import` use the `import_agent` capability. Agents never
approve, publish or delete others' data, except an import account's soft publication, which records
its own approval of that revision (Owner 2026-12-07 定, BUB-379). (Owner 2026-12-04 定.) See the [QA template](docs/agents/owner-qa-handoff-template.md).

## Product and import boundaries

- Preserve `Source -> Passage -> Question Group -> Question -> Paper Set -> Export` and passage-first
  teacher workflows. Use [CONTEXT.md](CONTEXT.md), [PRODUCT.md](PRODUCT.md), [steering](docs/steering/README.md),
  relevant ADRs and [UI guidance](docs/agents/ui-collaboration.md).
- Screen, internal Print HTML and PDF use the same Canonical Paper and version-bound source
  references. Preserve historical bindings. Three question PDFs omit answers. `answerOnly` uses
  source-backed answers and references. See the [format standards](docs/product/exam-paper-format-standards.md)
  and [PDF product contract](docs/product/paper-pdf-products-v1.md).
- Explain sentence grammar as [grammar conventions](docs/product/grammar-conventions.md) settles it, in
  sentence analysis, lectures and import alike. (Owner 2026-12-28 定.)
- The backend pipeline produces Canonical Paper. The website consumes it and provides
  administration and review/publication pages. The backend pipeline handles import.
  Start with the [import contract](docs/import/agent-contract.md) and [NCK1 standard](docs/product/nck1-paper-standard.md).
- Hard gates cover question text, numbering, options, official answers and their question mapping,
  audio and images. Record missing soft items such as scoring tables, model-answer illustrations,
  listening segment markers, metadata and analysis details without blocking review.
- Resolve recognition gaps against source pages with existing declarations. Change code for
  incorrect visible output. Keep submitted versions out of routine revalidation.
- During import, the Agent may directly fix evident spelling and grammar mistakes in question
  stems and options and list each change in the report. (Owner 2026-12-04 定,
  [BUB-341](https://linear.app/bubububu/issue/BUB-341).)
- If the Agent believes an effective answer is wrong, it must ask the Owner and obtain explicit
  approval before changing it. (Owner 2026-12-04 定,
  [BUB-343](https://linear.app/bubububu/issue/BUB-343).)

## AI in production

Keep AI features out of production for now. Sentence analysis is to be turned off under
[BUB-340](https://linear.app/bubububu/issue/BUB-340). Question search follows
[BUB-324](https://linear.app/bubububu/issue/BUB-324). Agents author explanations and code
outside the production service. (Owner 2026-12-04 定.)
The production server holds no model key: AI question search, AI verify, AI topic labelling and
the server-key fallback were removed, and sentence analysis is off unless explicitly enabled with
its own key. (Owner 2026-12-09 定。起因：体检 S9，member 账号能调 AI 接口且响应带密钥片段。)
