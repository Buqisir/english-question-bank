# Review depth

- Small, local, reversible work gets a concise self-review of the diff and its affected checks.
- Normal ticketed work reviews Standards and Spec in the implementation task.
- Follow the [root review rule](../../AGENTS.md#verify-the-changed-risk) for high-risk changes
  and the [PR review rule](../../AGENTS.md#ship-to-main) for toolchain PRs. Give the independent
  reviewer the exact candidate, fixed base/head, accepted scope and relevant verification.
- Use the [review scope and stop rule](issue-tracker.md#范围与审查停止线).
- Verify visible behavior by using the exact affected page and prepare [Owner QA](owner-qa-handoff-template.md).

A Must Fix can make the change wrong, unsafe, outside scope or unshippable.
After a fix, check the finding, the fix diff and direct regressions within the approved scope
and review limit.
