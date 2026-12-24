# ADR-0026: Restore native GitHub Actions CI authority

- Status: Actions authority active after PR #460; risk routing and notification refinement retain that authority
- Supersedes: ADR-0024/0025 CI authority and deployment CI-evidence selection only
- Current delivery: trunk-based under [ADR-0027](0027-owner-local-website-deployment.md#trunk-based-delivery); this ADR defines CI evidence.

## Decision

Use `.github/workflows/verify.yml` on natural PR and main push events. GitHub
Actions owns execution, logs, attempts and the `verify`/`e2e` checks. Together
the workers run the base-classified pack on PRs and the complete registry on
main; `verify` aggregates two workers and `e2e` four, including all seven
existing browser seams across `e2e-seams-1` and `e2e-seams-2`. There is no Amp CI webhook,
queue or serialized selection prerequisite. A read-only watcher can notify the Ship
thread, but neither a notification nor its absence changes the Checks.
PRs still need current-main ancestry and strict/up-to-date protection.

The selected pack is partitioned into disjoint `verify` and `e2e` lanes.
Eighteen independent runner workspaces (Owner 2026-12-06: use the free
20-job concurrency, leave two for rollback/deploy) resolve the same immutable
event through the same trusted-base planner; lane/shard selection never changes
risk or pack selection. The worker list lives in
`scripts/lib/verifyWorkflowJobs.mjs`: `verify-1`..`verify-12`, `e2e-seams-1`,
`e2e-seams-2` and `e2e-render-1`..`e2e-render-4`. `scripts/lib/verificationShards.mjs`
packs each lane's full registry into those shards by longest-processing-time
first, using measured medians in `scripts/lib/verificationDurations.json`
(refresh with `node scripts/update-verification-durations.mjs`; unknown scripts
count 30s). A shard's cost counts its two slots, and its browser-render and
exclusive scripts serially. New scripts need no shard registration. Before
selecting a pack, the runner generates the full allocation and asserts no
duplicates or omissions against the entire registry for each lane; shard keys
other than exactly 1..N fail closed. Each shard runs its scripts longest first.

Two long checks are registered as parts so that LPT can place them
(`splitChecks` in `scripts/verify-ci.mjs`): `verify-promotion-worker` runs as a
pre-matrix part plus six fault-matrix slices (each slice starts from the same
seed database and seed-time files snapshot), and the page-boundary node:test
files of `verify-nck1-ocr-source-evidence` run as their own registered entries. `verify-universal-nck1-publish` runs as
three parts (analyses, top-level fixtures, publication functions) in the e2e
lane. `verify-review-publication-content` runs as its main checks plus one
part per reference version (v2, v3, v4).
Packs and classification still name the parent; every pack that selects the
parent selects all its parts.
All verify/render shards retain `--jobs 2`, existing resource locks, setup and diff/build
preflight. Local Full remains unpartitioned.

`e2e-seams-1` runs renderer + reorder + draft export notices; `e2e-seams-2` runs DOM contract + A3 +
grammar-fill + golden path. All seven fixed seams execute exactly once for every
pack. `e2e-render-*` share the registered render scripts by the same LPT packing. Render workers retain `--jobs 2` and resource locks, and run their scripts longest first.
Browser seams install Chromium with its OS dependencies; only a nonempty render
shard installs the broader render toolchain and runs its existing diff/build
preflight. A legitimate empty render shard succeeds with an explicit selected-pack
empty-set message (`scripts=0`), never a skipped job. Seams workers do not add
another pack preflight.

The `verify-N` and `e2e-render-N` workers are `strategy.matrix` jobs with
`fail-fast: false`. The required `verify` job uses `needs: [verify-shard]`; `e2e` uses
`needs: [e2e-seams-1, e2e-seams-2, e2e-render]`. Both use `always()` and explicitly require each
worker result to be `success`. Failed, cancelled, skipped or missing worker
results fail that check. Required names remain `verify` and `e2e`; no
branch-protection change or matrix skip is introduced.

#### Shard timing basis

The v4 basis below is historical. v5 packs by the measured medians file; the
expected critical worker and the natural PR run measurement are recorded with
the v5 change.

Main [run 39213815569](https://github.com/Buqisir/english-question-bank/actions/runs/39213815569)
at `9eb492a165dd94c28ce731a5c8061ca5bdaaa9b2` took 817s overall. The original
verify scripts took 543.464s / 349.451s; render scripts took 705.309s and the six
fixed seams 714s. Replay uses actual per-script durations, registry order, two
slots and existing resource locks; durations are planning data, not runtime policy.

Move foundation, published-products-storage, nck1-answer-source-shapes,
nck1-reading-figure-options, paper-canonical-import-pilot-fixes and print-renderer
from verify shard 1 to 2. Each move retains the entire script and all checks.

| Worker | Scripts | Simulated script wall |
| --- | ---: | ---: |
| verify-1 | 52 | 435.052s |
| verify-2 | 129 | 434.170s |
| e2e-seams-1 | 2 | 357.000s |
| e2e-seams-2 | 4 | 357.000s |
| e2e-render-1 | 1 | 354.440s |
| e2e-render-2 | 5 | 350.869s |

Setup remains unchanged and duplicated on isolated runners. With approximately
12s build and 76–103s other verify overhead, the estimated critical worker is
about 9–10 minutes. Hosted runner variance and changed CPU contention require
confirmation on the natural PR run; replay does not establish actual savings.

The Deployment reader validates the fixed repository/workflow, native App,
natural main push, exact current main SHA and latest attempt. It accepts only
the exact v5 topology `VERIFY_REQUIRED_JOBS` (`verify`, `e2e` and every worker in
`scripts/lib/verifyWorkflowJobs.mjs`, 20 jobs).
Every job must complete successfully; unknown, missing or duplicate jobs fail
closed. The reader and workflow ship together; historical v1–v4 compatibility
would permit missing workers. Deployment always resolves latest main, so the
six-job main `9eb492a165dd94c28ce731a5c8061ca5bdaaa9b2` uses its old reader
before v4 lands, and latest main uses the new reader/workflow after merge (v5
follows the same rule).
Historical-main deployment is not required. A whole-change revert restores the
matching old reader. The reader rechecks main before dispatch. The read-only
Ship watcher requires the same exact v5 topology and reports unsuccessful
workers. A manual diagnostic, same-name foreign workflow, old success, skipped
job or pending attempt is not authority.

### Preflight reuse (BUB-676, Owner 2026-12-23)

`verify.yml` also runs on pushes to `preflight/**`. `ship-main --preflight` pushes the exact
candidate commit there, waits for all `VERIFY_REQUIRED_JOBS` to succeed, and then pushes the
same commit to main. Main still gets its own natural run with the same 20 jobs, and the
Deployment reader is unchanged. On the first attempt of a main push, the first step of every
worker (`scripts/ci-reuse-preflight.mjs`) looks for that preflight. It skips the remaining steps
only when the run belongs to this workflow, a push, the same commit and its own preflight branch,
and its latest attempt has exactly the 20 required jobs, all successful, the oldest of them
finished at most 24 hours ago (re-running one job does not refresh the others). Any other answer, including an API error, leaves the full verification on. Re-running
main's Verify always runs everything.

The commit identity covers the tree and its history, so the reused result tested the same files
with the same workflow. What it does not repeat is the environment (runner image, apt mirror,
clock), hence the 24-hour limit. Preflight runs cannot deploy: `deploy.yml` starts only for Verify
runs on main (`branches: [main]`), and the Deployment reader accepts only main's own push run.
To undo this, remove the `preflight/**` trigger and the reuse step; main then verifies everything
as before.

### Risk routing and notification

`ci-pr-plan.mjs` runs from an isolated PR-base checkout. It reuses the existing
raw-diff protected-path policy and `verify-ci.mjs --plan-json` classifier rather
than maintaining another path-to-pack map. It records base/head/tested identity,
reason and the selected scripts. Low/ordinary changes use existing ui, feature,
paper-data or import-paper packs. Shared/high/unknown, protected or unsupported
changes and classification failures use Full. Empty diffs and rollout before
the planner exists on base also use Full. Main always uses Full. Both required
jobs run, and old PR heads are cancelled by workflow concurrency.

The base planner is a trust boundary for classification, not a sandbox for an
arbitrarily rewritten PR workflow. Changes to workflow/policy/verification code
require Full and independent review under the existing protected PR contract.
No candidate or notification receives a Checks writer or merge bypass.

The #424 registration/claim-before-append protocol is reused for native Actions
notifications. A fixed PR/head and latest run/attempt must yield both jobs from
App 15368; stale results do not authorize a merge. The invoking Ship thread alone
receives a best-effort terminal hint and rechecks before an already-authorized
ordinary merge. Read/append failure cannot fail CI or trigger another execution.
Transport remains best-effort across process loss; it is not a durable CI queue.

### Agent selects within the trusted Full boundaries

Tooling PRs run Full. A risk-plan block is optional (Owner 2026-12-04 定, BUB-344).
The base planner still parses existing `eqb-risk-plan` blocks from the natural
event file and first applies the existing
classifier's hard boundaries. A classified Full cannot be reduced by advice.
Otherwise valid advice selects one existing pack; missing, invalid, duplicate,
stale or unreadable advice selects Full. Scripts come from the base registry,
not from PR body text. No LLM runs in Actions. All seven E2Es remain mandatory;
main always runs Full. No labels, queues, services, Secrets or new writer exist.
The Agent cannot override paper/security, auth/isolation/persistence/schema,
shared rendering/pagination, CI/dependencies/setup/deploy, protected or unknown
changes. Client auth/domain contracts also belong to the security boundary.
An old base without the parser retains its earlier policy during rollout;
this high-risk implementation PR still requires Full.

This is direct selection, not shadow. The trust decision is explicit: existing
PR writers/reviewers may choose coverage outside the hard boundaries. Binding
head/base prevents stale advice, not mistaken semantic judgment. Body edits do
not rewrite a natural event snapshot. Selected test failure remains failure;
do not switch packs to hide it. Summaries are untrusted data and stay out of
runner stdout to prevent Actions command interpretation.

Seed analysis below is retrospective, not evidence that those event snapshots
contained advice. No body was backfilled and no CI was triggered for analysis.

| Sample | Exact reviewed head / base | Current route and Agent recommendation | Evidence and reasoning |
| --- | --- | --- | --- |
| [#462](https://github.com/Buqisir/english-question-bank/pull/462) | `b8acb4cc50aa8c9656c8c1e2c143c28e32036263` / `39b45af651541b9dbde46558267767136c5458ce` | actual `all`; recommend `all` | [Natural run 34843405616](https://github.com/Buqisir/english-question-bank/actions/runs/34843405616) recorded `protected-path`, 178 PASS / 2 SKIP / 0 FAIL. This was not isolated CSS: product/design rules, draft/Paper views, directory metadata and `server/api.mjs` changed. Shared behavior and policy keep Full. Verify 30m14s + E2E 6m10s = 36m24s job time, not billed dollars. |
| [#465](https://github.com/Buqisir/english-question-bank/pull/465) | `427351f6d6f7e50c6184f1ad0bd116755914857d` / `fbd08b8782d73af7a633739197be2f5031ef37ad` | protected-path requires `all`; recommend `all` | Model/effort and no-fallback changes include both staged-analysis and webhook-created coordinator plugins plus their tests. Although semantically narrow, plugin/coordination and agent rules remain protected. [Natural run 34929688844](https://github.com/Buqisir/english-question-bank/actions/runs/34929688844) was still running at analysis; no final result or savings inferred. |

Observe five subsequent real PRs without extra test executions. Compare exact
identities, actual/advised packs, reasons, failures and existing job durations.
These two high-risk seeds do not demonstrate reduced-path savings or prove the
Agent cannot omit coverage. Expanding the hard boundaries or weakening checks
still requires a separate reviewed Owner decision.

## Why

The dedicated Orb lost its private execution state after executor replacement.
The prior terminal-receipt protocol also provided no ordinary same-SHA rerun
route. Native Actions removes those operational dependencies without inventing
another queue or redefining successful test execution. GitHub retains failed
attempts and supports explicit reruns after diagnosis.

## Historical cutover

The [historical cutover runbook](../archive/agents/github-actions-cutover.md)
records the additive workflow, the required-check switch and the exact-main
checks that preceded retirement of the old CI registration. Current delivery
uses [Ship](../../.agents/ship.md).

## Boundaries

No website deployment, DB/R2 operation, SSH privilege change or release is
implied. Old queue/receipts are forensic evidence, not input for Actions. Do not
delete them to recover CI. If the old Orb is inaccessible, retain its identity
and mark archival/termination unverified until the platform confirms it.

Historical ADRs and old verifier implementations remain evidence, not active
Ship instructions. Live activation, protection readback and retirement receipts
belong in the cutover record; this ADR does not claim they have happened.
