# Agent Instructions

English Question Bank builds the workbench at `eqbank.cc`. Use the Owner's
current request and accepted spec or [Linear ticket](docs/agents/issue-tracker.md).
Keep adjacent work out of scope and record durable decisions in the spec, ticket or ADR.

## Start safely

- Verify the worktree, branch, HEAD and allowed dirty files before editing.
  Preserve other work. Never stash, clean, reset, rebase, merge or delete someone else's changes.
- Use separate worktrees for parallel code changes and order dependent tasks.
  Parallel imports may share a worktree. Each Agent writes only its paper's
  directories under `scripts/import-pipeline/papers/` and `imports/ocr-proofread/`.
- Use `origin`, pnpm in `app/`, npm in `server/`, and `bash scripts/setup-worktree.sh` for a fresh worktree.

## Goal authorization

- A bounded Owner goal authorizes in-scope work, diagnosis, health checks and agreed recovery.
  Ordinary code delivery has standing authority. Honor “先别推”, “先别上”, and “停自动部署”.
- Production actions require Owner authorization. Migration, schema, DB/R2 operations, paper
  promotion and publication, and host changes each need separate explicit authorization.
  Check [production records](docs/cuts/launch-deploy/go-live-record.md) before an authorized action.
  Never run `scripts/pull-run-push.mjs` against production without authorization for that operation.
- Ask before expanding privileges, secret access, the target environment or irreversible scope.
  Keep secrets out of repositories, logs, prompts and reusable memory. Keep account data,
  private student data and full copyrighted passages out of reusable memory.
- For an UNKNOWN result, preserve evidence and locks and reconcile the same operation
  read-only using supported status checks and receipts. Never replay an UNKNOWN operation
  or restore pre-traffic data after traffic reopens.

## Verify the changed risk

- Check affected behavior and direct consumers with the narrowest real checks, including
  exact-page interaction for visible UI changes and real Screen/Print/PDF output for shared
  renderer changes. Run `git diff --check`, reuse natural Actions Full/E2E, rerun only invalidated
  local checks and report skips as skips. See [testing cadence](docs/agents/testing-cadence.md).
- Auth, server admission, persistence, question-to-answer mapping, import upload tooling,
  the shared Paper contract and other high-risk changes require an independent Astra + Neon
  review of the candidate before push. See [review levels](docs/agents/review-levels.md).

## Ship to main

- Default to a task branch from current `origin/main`. Check main CI at startup and before
  pushing. Synchronize and review the clean committed candidate before
  `git push origin HEAD:refs/heads/main`. While main is red, push only a fix or revert.
  Never force-push or bypass protection.
- Open PRs only for CI and deployment tooling: `.github/workflows/`, `scripts/ci-pr-plan.mjs`,
  `.agents/setup`, the pack/planner logic in `scripts/verify-ci.mjs`, deployment scripts,
  controllers and host configuration. Require independent Astra + Neon review and
  complete green PR CI before merge.
- Check-list additions and removals in `scripts/verify-ci.mjs` or `scripts/lib/verificationShards.mjs`
  go directly to main after another Agent reviews for unintended coverage loss. Other
  high-risk changes also go directly to main after their required review.
- Follow the pushed SHA's natural main run, reconcile delivery and record the commit or PR,
  changes, verification and live status in Linear. See [Ship](.agents/ship.md).

## GitHub Actions CI authority

The natural [Verify workflow](.github/workflows/verify.yml) is the CI authority. Check its
latest attempt for the reviewed PR candidate or exact main SHA. `verify` and `e2e` must
succeed. Deploy only current `origin/main` after all eight jobs in its latest natural
attempt succeed. See [ADR-0026](docs/adr/0026-github-actions-ci-authority.md).

## Owner Mac deployment

- Use the persistent `eqb-prod` TCCLI profile and [server operations runbook](docs/ops/tencent-server-operations.md).
  Record verified procedures there. Keep credentials out of documentation and reuse the login for routine operations.
- Actions `Deploy` is primary after latest main is green. Honor pauses and use `production-reviewed`
  with Owner approval for protected persistence-path changes. See [ADR-0027](docs/adr/0027-owner-local-website-deployment.md).
- Owner Mac backup procedure is in ADR-0027 and the runbook above. Use `--code-only` only after
  confirming the complete production-to-target diff requires no migration, schema or data operation.

## Owner QA

For visible changes, prepare and smoke-check the exact service, data/login, URL and initial
state after deployment. On `eqbank.cc` use `agent-local` on Mac and `agent-cloud` in cloud
sessions. Agents never approve, publish or delete others' data. See the [QA template](docs/agents/owner-qa-handoff-template.md).

## Product and import boundaries

- Preserve `Source -> Passage -> Question Group -> Question -> Paper Set -> Export` and passage-first
  teacher workflows. Use [CONTEXT.md](CONTEXT.md), [PRODUCT.md](PRODUCT.md), [steering](docs/steering/README.md),
  relevant ADRs and [UI guidance](docs/agents/ui-collaboration.md).
- Screen, internal Print HTML and PDF use the same Canonical Paper and version-bound source
  references. Preserve historical bindings. Three question PDFs omit answers. `answerOnly` uses
  source-backed answers and references. See the [format standards](docs/product/exam-paper-format-standards.md)
  and [PDF product contract](docs/product/paper-pdf-products-v1.md).
- The backend pipeline produces Canonical Paper. The website consumes it and has no import UI.
  Start with the [import contract](docs/import/agent-contract.md) and [NCK1 standard](docs/product/nck1-paper-standard.md).
- Hard gates cover question text, numbering, options, official answers and their question mapping,
  audio and images. Record missing soft items such as scoring tables, model-answer illustrations,
  listening segment markers, metadata and analysis details without blocking review.
- Resolve recognition gaps against source pages with existing declarations. Change code for
  incorrect visible output. Keep submitted versions out of routine revalidation.
