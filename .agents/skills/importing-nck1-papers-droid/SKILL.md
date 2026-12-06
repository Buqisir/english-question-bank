---
name: importing-nck1-papers-droid
description: "Fast NCK1 paper import in Droid: drives scripts/import-pipeline/fast-import.mjs (prep, after-proofread, finish, submit, report) for a scanned-PDF paper with listening audio through Source Materialization, the four frozen PDFs, a Review revision and the preprocessing report, with two rounds of parallel subagents. The Review target is the worktree binding (local runtime or production via the import_agent account). Use when the Owner asks Droid to 导题/试导 papers; promotion and publication stay with the Owner."
---

# Importing NCK1 papers in Droid

This skill is the entry point for local imports. Talk to the Owner in Chinese.
Never approve, promote or publish.

Read before the first paper of a session:

- [Import rules](../../../docs/import/rules.md): the nine rules R1–R9, where each
  declaration goes, and which step to redo after a change. They override older
  import wording elsewhere; AGENTS.md still wins.
- [Droid fast path](../../../docs/import/droid-fast-path.md): command options,
  helper commands, batch runs, PDF inspection and known pitfalls.

Look up the [import contract](../../../docs/import/agent-contract.md) only for data
products, hard gates, states and declaration formats.

## Review target

Review commands go to the origin in `.amp/import-review-origin`. A loopback origin
is the local runtime. Any other origin is production, reached as the `droid-import`
import_agent account (password in Keychain service `eqbank-import-agent`). Submit
there only for papers inside a current Owner batch authorization.

## Loop

Copy this checklist per paper and tick it off.

```
- [ ] 1 prep
- [ ] 2 round-1 proofreaders done
- [ ] 3 after-proofread (stops resolved)
- [ ] 4 round-2 workers done, listening boundaries judged
- [ ] 5 lecture written and dual-reviewed (new real exams)
- [ ] 6 finish + cut-check findings re-judged + every PDF page inspected
- [ ] 7 submit + Screen tiles inspected
- [ ] 8 report
```

1. `fast-import.mjs prep <id> --audio <file> --proofreaders <N> -- <init args>`.
   Choose N from page density and free concurrency. Dispatch every printed
   round-1 proofreading prompt. Several papers may prep at once; prep never
   contacts Review. A paper with no listening by exam design uses
   `--listening absent-by-exam-design` instead of `--audio`.
2. Wait for all proofreaders. Each writes only its own draft file.
3. `fast-import.mjs after-proofread <id>`. Exit code 2 is a judgement stop:
   inspect the source page, decide declaration or code fix by
   [R1](../../../docs/import/rules.md#r1-单卷例外写声明通用问题改代码), write the
   declaration, and rerun with `--issues-resolved`. Read `pending-declarations.md`.
4. Dispatch the printed round-2 prompts (summaries, metadata, listening) in
   parallel. Judge every listening boundary left `review_required` by
   [R6](../../../docs/import/rules.md#r6-听力边界由-agent-判到-001-秒); rerun a drifting
   window with `fast-import.mjs asr-extra <id> --start … --end … --tag …`, then
   resume that worker with the new evidence paths.
5. For each new real exam, write the lecture and run the dual review in the
   [contract](../../../docs/import/agent-contract.md#当前公共卷增量与消费者).
6. `fast-import.mjs finish <id>`. Re-judge every edge the printed listening cut
   check flags (`fast/listening-cut-check.json`) by R6 and record the outcome.
   Inspect every page of the four contact sheets and the writing-reference
   outline, using the fast path's PDF inspection rules.
7. Nothing blocking: `fast-import.mjs submit <id>` uploads the Candidate and
   captures Screen tiles. Inspect the tiles.
8. `fast-import.mjs report <id> --screen "<what was checked>" --pdf "<what was checked>"`.

After any upstream change, rerun with `--redo-from <step>` from the
[redo table](../../../docs/import/rules.md#改了什么从哪重做). Authored round-2 parts
are reused by ID; do not redispatch workers.

## Orchestrator duties

- Keep every CLI gate; do not add re-checks the CLI already enforces.
- Workers write only their own output file and run check-only commands; the
  orchestrator owns every write to the paper directory.
- A failure you cannot classify: read `fast/logs/<step>.log`, fix the cause
  (data by declaration, tooling under the root delivery rule), and record it.
  Never edit outputs, locks or state to pass a gate.
- Run Review-bound steps one paper at a time (R7). Only `batch-run.mjs` enforces
  this with a lock; when you drive `fast-import.mjs` directly, serialize yourself.
  No formal verification suites
  before the Owner says Ship.
- A fix that changes import behavior also updates
  [rules.md](../../../docs/import/rules.md#改规则的流程) in the same commit.

## Deliver

Report in Chinese: the Screen link, the four PDF paths with page counts, the
preprocessing report path, the revision id and its Review target, every text
correction (original → corrected, reason), retained doubts, total time, and every
check as done, skipped or limited.
