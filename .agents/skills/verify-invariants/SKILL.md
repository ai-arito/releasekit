---
name: verify-invariants
description: "Formally model-check implicit state-machine and cross-service invariants across ai-arito/releasekit (account, banner, clip, li1, logset) and replay counterexamples against real code. Use when changing deletion lifecycles, work language sync, auth/session/RBAC/token/OAuth consumption, Clip symbol rotation or ingest quotas, Li1 schedules, Banner media/TTL, or Logset publication/type-hiding."
---

# Verify Implicit Invariants (`ai-arito/releasekit`)

## Why this tool was chosen

This repo uses a zero-dependency Node.js 24 explicit-state BFS model checker (`scripts/formal-invariants/engine.mjs`) paired with real-code replay suites (`scripts/formal-invariants/repro/track-a.test.mjs`, `track-b.test.mjs`).

- **Lowest cost, zero external toolchains**: TLA+ (TLC), Z3, and Lean 4 are not installed on local/CI machines, whereas Node 24 runs the exhaustive BFS search across all 10 models (1,162 states / 1,886 transitions) in under 1 second with zero extra dependencies.
- **Same exhaustive guarantee within bounds**: Every enabled interleaving from `initialStates` is explored until closure; violations return the shortest trace and a Mermaid `stateDiagram-v2`, and every `PROVED` invariant is guarded by a broken-variant mutant check (`24/24` caught).
- **Real-code grounding**: Every `COUNTEREXAMPLE` is replayed step-by-step against the real TypeScript handlers and SQLite/D1/R2 logic.

## Sync Commit & Covered Code

- **Last confirmed sync commit**: `60e9f7c5fdf16d174cf7f1674b01442e9e23f61f`
- Move `SYNC_COMMIT` in `scripts/formal-invariants/run.mjs` and the line above forward **only** after verifying that the models still match the code at the new commit (or after following `$pstack-maintain-formal-verification-skill`).

| Model ID | Domain | Covered Files | Current Verdict (`60e9f7c5`) |
|---|---|---|---|
| `I1-circle-deletion-grace` | `account` | `apps/account/worker/core/circle-management.ts`, `service-deletion-notifications.ts`, `deletion.ts`, `routes/circles.ts`, `migrations/0071_service_deletion_notifications_clip.sql`, `packages/banner-core/src/account-deletions.ts`, `banner-mutations.ts` | 1 PROVED (`I1.retention`), 3 COUNTEREXAMPLE (`I1.grace`, `I1.generation`, `I1.orphan`) |
| `I2-work-languages` | `account` | `apps/account/worker/core/work-language-sync.ts`, `packages/banner-core/src/work-languages.ts`, `banner-mutations.ts`, `packages/logset-core/src/changelogs.ts` | 2 PROVED (`I2.validation`, `I2.head`), 1 COUNTEREXAMPLE (`I2.locale`) |
| `I3-auth-and-rbac` | `account` | `apps/account/worker/core/deletion.ts`, `auth.ts`, `intent-navigation.ts`, `shared/settings-navigation.ts`, `migrations/0018_remove_circle_work_slugs.sql` | 4 PROVED (`I3.session`, `I3.grant`, `I3.admin`, `I3.screen`) |
| `I4-auth-tokens` | `account` | `apps/account/worker/core/challenges.ts`, `routes/auth.ts`, `routes/invitations.ts`, `migrations/0018_remove_circle_work_slugs.sql` | 4 PROVED (`I4.passkey`, `I4.email`, `I4.invitation`, `I4.domain`) |
| `I5-oauth-integrations` | `account` | `apps/account/worker/routes/integration-access.ts`, `core/integration-refresh.ts`, `core/circle-integrations.ts` | 3 PROVED (`I5.code`, `I5.pkce`, `I5.rotation`) |
| `I6-clip-r2-purge` | `clip` | `packages/clip-core/src/symbol-rotation.ts`, `budget-governor.ts`, `sentry-project-store.ts`, `apps/clip/worker/core/scheduled-cleanup.ts` | 2 COUNTEREXAMPLE (`I6-queued`, `I6-live`) |
| `I7-clip-ingest` | `clip` | `packages/clip-core/src/budget-governor.ts`, `sentry-ingest-store.ts`, `sentry-issues-store.ts` | 3 PROVED (`I7-inline`, `I7-raw`, `I7-regression`), 2 COUNTEREXAMPLE (`I7-ignore`, `I7-stored`) |
| `I8-li1-schedule` | `li1` | `packages/li1-core/src/links.ts`, `link-controls.ts`, `apps/li1/worker/public-redirect.ts` | 2 PROVED (`I8-snapshot`, `I8-block`), 2 COUNTEREXAMPLE (`I8-origin`, `I8-write`) |
| `I9-banner-media` | `banner` | `packages/banner-core/src/banner-shared.ts`, `banner-mutations.ts`, `banner-delivery.ts`, `banner-cache.ts`, `apps/banner/worker/routes/public.ts` | 2 PROVED (`I9-active`, `I9-default`), 2 COUNTEREXAMPLE (`I9-available`, `I9-expiry`) |
| `I10-logset-publish` | `logset` | `packages/logset-core/src/changelog-read.ts`, `changelogs.ts`, `public-changelog.ts`, `public-html.ts`, `apps/logset/migrations/0001..0009`, `apps/banner/worker/edge-logset.ts` | 3 PROVED (`I10-route`, `I10-status`, `I10-locale`), 1 COUNTEREXAMPLE (`I10-snapshot`) |

## When to run this check

Run this skill whenever a change touches any file in the table above, or check drift since `SYNC_COMMIT`:

```sh
git diff --name-only 60e9f7c5fdf16d174cf7f1674b01442e9e23f61f..HEAD
```

## Commands

1. **Exhaustive model check (all 10 models + 24 mutant checks, <1 s, zero dependencies)**:
   ```sh
   npm run verify:invariants
   ```
   - Exit `0`: No truncation, 100% mutant detection, and zero unexpected regressions outside `KNOWN_COUNTEREXAMPLES`.
   - Exit `1`: A `PROVED` invariant broke, a mutant was missed, or state exploration hit its bound.

2. **Check one model and print its Mermaid `stateDiagram-v2`**:
   ```sh
   node scripts/formal-invariants/run.mjs --model I1 --mermaid
   ```

3. **Fail if any known counterexample still remains unfixed**:
   ```sh
   npm run verify:invariants -- --strict
   ```

4. **Replay all 13 counterexamples against real TypeScript + SQLite/D1/R2 code**:
   ```sh
   npm run verify:invariants:repro
   ```

## Interpreting results & updating models

1. **Unexpected `COUNTEREXAMPLE (REGRESSION)`**:
   - Read the shortest trace printed by `run.mjs`.
   - Replay every step against the real code.
   - If the real code reproduces the failure, **it is a real bug**: fix the code (never weaken the invariant).
   - If the real code prevents the step because of a guard not yet modeled, update the model action to match the real atomic step and document `file:line`.
2. **A known finding is fixed in product code**:
   - Update the affected model's actions to reflect the new atomic behavior in product code.
   - Remove the invariant ID from `KNOWN_COUNTEREXAMPLES` in `scripts/formal-invariants/run.mjs`.
   - Add a `mutant` that reverts the fix and verify `npm run verify:invariants` catches the mutant.
   - Update or invert the matching regression test in `scripts/formal-invariants/repro/track-*.test.mjs` so it asserts the invariant now holds on real code.
   - Bump `SYNC_COMMIT` in `scripts/formal-invariants/run.mjs` and in this file.
3. **Code drifted without re-checking**:
   - Run `$pstack-maintain-formal-verification-skill` from the sync commit to `HEAD`.

## Scope & Limitations (Honest Bounds)

- Every model checks a **bounded** state space (1–2 entities/requests/epochs per domain, exact assumptions listed in each `scripts/formal-invariants/models/*.mjs` and `docs/formal-invariants-audit.md`).
- Passing a bounded model does **not** prove arbitrary multi-tenant concurrency, Cloudflare CDN/cache-node stale edges outside modeled headers, network retries/timeouts omitted from `assumptions`, or unmodeled routes.
- `I3`–`I5` prove local SQL/handler guards (`WHERE used_at IS NULL`, `sessions.revoked_at IS NULL`, admin count `owner + admin`) under single-row/single-grant bounds; full adversarial multi-tab/multi-isolate race fuzzing is outside their modeled scope.
