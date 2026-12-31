# T4 Testing, Verification Evidence & Bug Proof

> **When to read:** Before running verification, writing regression tests, proving a bug fix, or reporting test results.

## Directory-Driven Required Checks

`vp run t4:verify` wraps `scripts/check-changed.ts` and adds T4 checks automatically based on changed paths:

| Changed paths                                                                                          | Tier           | Automatic checks                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/**`, `*.md`                                                                                      | `docs-only`    | `check:t4-precommit` (line budgets, links, forbidden tokens)                                                                                                                   |
| `scripts/**`, `.claude/**`, `AGENTS.md`, `REVIEW.md`, `T4_CUSTOMIZATIONS.md`, `.t4-upstream-sync.json` | `standard`     | `check:t4-precommit`, `check:t4-branding`, `check:t4-locks`, T4 script unit tests, plus `check:changed --compact`                                                              |
| `apps/**`, `packages/**`                                                                               | `standard`     | Above + affected typechecks, Oxlint/Effect checks, adjacent `*.test.ts(x)` & `*.t4.test.ts(x)`, React Compiler coverage, `i18n:check`, `knip:check`                            |
| `apps/web/src/**/*.{tsx,css}`, `apps/desktop/src/**`, `apps/mobile/src/**/*.tsx`                       | `ui-surface`   | Above + explicit reminder to walk the real flow via [test-t3-app](../../.agents/skills/test-t3-app/SKILL.md) or [test-t3-mobile](../../.agents/skills/test-t3-mobile/SKILL.md) |
| `apps/server/src/server.ts`, `apps/server/src/bin.ts`, `apps/server/src/t4/T4Services.ts`              | `server-layer` | Above + isolated temp `T3CODE_HOME` server startup readiness probe on an ephemeral port                                                                                        |

Use `vp run t4:verify --plan` to preview the selected tier and steps. Pass `--no-cache` when you need fresh uncached execution evidence. Never run unscoped `vp check`, `vp lint`, or `vp test` (they scan the whole monorepo and consume excessive RAM).

## Proving Bug Fixes (Red -> Green)

- **Unit, Story, or Node tests:** Run `vp run t4:prove <test-file...> [--base <ref>]`.
  - Runs the test against current code (expects **PASSED** with executed test count >= 1).
  - Creates a temporary detached worktree at `<base>`, copies the changed test/helper files over, and re-runs the same test (expects **ASSERTION_FAILED**, rejecting `BROKEN_COMPILE`, `NO_TESTS`, or skipped runs).
  - Cleans up the temporary worktree automatically in `finally` without touching your checkout.
- **Full-app E2E bug fixes:** Run `vp run scenarios:prove scripts/scenarios/<name>.e2e.ts --base main`.
- **When mechanical proof does not apply** (e.g., pure CSS polish or docs): state `Prove: N/A: <concrete reason>` and attach before/after captures when UI changed.

## Required Verification Evidence Block

Every completed code task must include the `### T4 Verification Evidence` block emitted by `vp run t4:verify`:

- HEAD SHA, clean/dirty state, changed file count, and selected tier.
- Per-step execution status: `EXECUTED`, `CACHED`, `SKIPPED`, or `FAILED` (never present `CACHED` or exit code alone as fresh execution proof).
- Actual exit codes, durations, and parsed test counts when tests ran.
- Manual surface verification status for UI changes (or why it could not run).

Keep permanent regression tests focused and follow [15_testing.md](../internals/15_testing.md#what-to-test): extend existing coverage at one layer, avoid mock soup, and never wait on sleeps or polling loops.
