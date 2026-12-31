# Owner QA handoff

Open the exact URL with the right services, account or data and first checklist state.
Smoke-test the changed behavior and check for blocking runtime errors. On `eqbank.cc`
follow the [Owner QA account rules](../../AGENTS.md#owner-qa). Provide a link the Owner can open with their usual access.

For a private Review preview, verify Owner identity at the actual external ingress.
Use a supervised, read-only route restricted to the specified revision. Keep credentials
and local sessions server-side. Deny access to other revisions, OPS and write operations.
Keep app authentication in place. If the isolation or a safe entry cannot be confirmed,
stop the preview and share static evidence.

After the final build or verification, recheck the exact revision's status and preflight.
If the renderer is stale or preflight requires resubmission, retain the historical revision
and prepare and verify a new one before handing off its Screen or PDF.

```text
QA Ready: yes/no
URL: <exact URL>
Data / initial state: <prepared state>
Checklist:
1. <specific behavior for Owner to judge>
```

If readiness is blocked, include the failed step, verified facts and shortest recovery
action. Record Owner acceptance after the Owner checks the result.
