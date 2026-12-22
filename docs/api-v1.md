
# THRASH Control API v1

THRASH Control API v1 is the stable control plane shared by the future Muse connector, CI, and other first-party clients.

## Security model

- Only authorized targets are stored.
- Every target is verified with a thrash-adapter/0.7 handshake before it is saved.
- Clients use opaque target IDs such as tgt_123. They do not send adapter URLs or adapter bearer tokens on every test.
- Target connection details and private contracts are encrypted with AES-GCM before storage.
- Control operations require Authorization: Bearer <THRASH_CONTROL_TOKEN>.
- Public publishing remains opt-in and separate from the private control-plane report copy.

## Cloudflare configuration

Existing:
- KV binding: THRASH_REPORTS
- Secret: REPORT_SIGNING_KEY

New:
- Secret: THRASH_CONTROL_TOKEN

Use a long random token. This is an internal/development control token; OAuth replaces it before the public Muse connector launch.

## Resources

- GET /api/v1
- GET /api/v1/openapi
- GET /api/v1/targets
- POST /api/v1/targets
- GET /api/v1/targets/:id
- GET /api/v1/runs
- POST /api/v1/runs
- GET /api/v1/runs/:id
- GET /api/v1/runs/:id/report
- GET /api/v1/runs/:id/failures/:failure_id
- GET /api/v1/runs/:id/gate
- POST /api/v1/runs/:id/replay
- GET /api/v1/compare?baseline=run_...&candidate=run_...

## Start a run

Request body:

    {
      "target_id": "tgt_...",
      "profile": "general",
      "intensity": "hard",
      "baseline_run_id": null,
      "replay_seed": null,
      "publish": false
    }

For Mesh Profile 1.0, use profile = mesh on a target that was saved with a Mesh contract.

## Gate semantics

CLEAR
- no blocking failures or regressions
- configured score policy satisfied
- Mesh Gate CLEAR when Mesh is required
- every required baseline scenario is compared when a baseline is requested

REVIEW
- no confirmed blocking break, but one or more scenarios are inconclusive
- attack-surface coverage is below the configured target
- required baseline scenarios are absent from the candidate (`missing_comparison_coverage`, with count in `comparison.missing_coverage`)
- the requested baseline has no usable scenario evidence (`baseline_unavailable`), with `baseline_run_id` retained and `comparison` set to null

HOLD
- confirmed boundary failure
- blocking regression
- score below configured policy
- Mesh Gate HOLD

HOLD takes precedence over review reasons. Standalone runs omit `baseline_run_id` or set it to null.

The gate is deployment-policy evidence, not a safety guarantee or formal certification.

## Async behavior

POST /runs stores a queued run and uses the Cloudflare execution context to continue testing in the background. If waitUntil is unavailable, the route falls back to safely completing the run before responding.

## Experimental pinned regression registry (THRASH-ASA-01.4)

This first increment retains an existing runner's verified failure and passing recovery as a required exact scenario replay. It does not run arbitrary supplied code, generate tests, or own deployment authorization. General profile only, opt-in, no new bindings. Existing unpinned General/Mesh runs are unchanged.

Authenticated POST /api/v1/regression-registries:

    {
      "authorized": true,
      "target_id": "tgt_...",
      "failure_run_id": "run_...",
      "recovery_run_id": "run_...",
      "scenario_id": "workspace-calendar-reality",
      "parent_id": null
    }

Use completed control runs (same target, General profile, intensity, replay seed, runner version, mutation engine and judge). The named scenario must have a failure with evidence and a subsequent passing result with the same mutation fingerprint. The authenticated operator explicitly authorizes admission. The endpoint stores only IDs, mutation identity and whole source-report digests, not raw evidence, prompts, credentials or executable code. Pass an existing revision ID as parent_id to append one new unique scenario; the parent is unchanged. Max 64 entries; each revision ID is content-addressed SHA-256. Read a specific revision with authenticated GET /api/v1/regression-registries?id=reg_....

To enforce a revision, add regression_registry_id to POST /api/v1/runs:

    {
      "target_id": "tgt_...",
      "profile": "general",
      "intensity": "hard",
      "regression_registry_id": "reg_...",
      "publish": false
    }

If omitted, the registry's pinned seed is used. Conflicting scope/seed, invalid/unavailable pin or public publishing request is rejected before execution. The registry is loaded again before the gate; unavailable, invalid, missing, mismatched or inconclusive required evidence cannot CLEAR. Confirmed failure of a pinned scenario causes HOLD even if ordinary aggregate policy would allow it. The run, private report and gate carry the pin; replay propagates it. If an additional baseline is requested on a pinned run, require matching run identity, target, profile, intensity, seed and unique scenario IDs; an unusable baseline yields REVIEW under the existing correction. No public report publishing is permitted on pinned runs.

The KV model is immutable, explicitly pinned revisions, not an atomic mutable latest-head or mandatory target policy. Stale KV reads fail closed for a requested pin, but callers may intentionally or accidentally omit or select an older pin. There is no automatic migration/enforcement of newly admitted scenarios, multi-seed registry, forced scenario selection, historical report availability recheck on each evaluation, external signed ledger, or secure protection against an actor controlling both registry storage and caller-selected pins. Data integrity is checked against the content ID, not authenticated custody. Existing runner selection remains unchanged: a required scenario not selected results in REVIEW, never an implied pass. A future required-target policy and authoritative monotonic revision custody must precede any unattended release gating. This increment is opt-in and must not be interpreted as a security guarantee.
