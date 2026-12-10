# Epic: up-hardening (EP-3, prefix HD)

**Make Up's security claims checkable.** A strict Content-Security-Policy and build provenance, every major browser proven in CI, a written threat model with tested abuse limits, and observability that never sees message content.

| Task | What | Contract |
|---|---|---|
| HD-1 | strict CSP, integrity, build provenance | `tasks/HD-1.TaskContract.yaml` |
| HD-2 | Firefox, Safari, mobile browsers | `tasks/HD-2.TaskContract.yaml` |
| HD-3 | threat model, security review, abuse limits | `tasks/HD-3.TaskContract.yaml` |
| HD-4 | observability and runbooks | `tasks/HD-4.TaskContract.yaml` |

One milestone, `HD1 — locked down and proven`. Design of record for the product: `specs/epics/up-messenger/`.
