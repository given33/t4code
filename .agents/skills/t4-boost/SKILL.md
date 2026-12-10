---
name: t4-boost
description: Cross-model adversarial verification workflow for T4 Code (implement, attack in isolated context with a different provider family, fix, and spot-check). Use when tackling tricky bugs, race conditions, concurrency/state-machine changes, security boundaries, or complex refactors where you want a fresh cross-provider challenger to try to break the solution with real tests.
---

# T4 Cross-Model Boost (`t4-boost`)

An opt-in adversarial verification workflow built on T4 Code's multi-provider orchestration:
**Implement → Isolated Cross-Model Attack → Verify & Fix → Deterministic Gate**.

Unlike a polite code review, the challenger runs in a fresh, isolated context on a different model family and actively tries to break the change using source inspection and targeted tests.

## When to use

- Concurrency, locking, fencing, crash recovery, or state-machine changes
- Security boundaries, auth/RPC scopes, or cross-environment routing
- High-risk refactors touching locked T4 customizations (`T4_CUSTOMIZATIONS.md`)
- Tricky bugs where confirmation bias in the authoring thread is a real risk

Skip this for trivial copy edits, mechanical renames, or one-line fixes.

## Workflow

### 1. Author & Baseline Verify (Main Thread)

- Implement the smallest clean solution in the main thread.
- Run targeted unit tests on touched files so the challenger attacks a working baseline rather than syntax errors (leave `vp lint` / `vp fmt --check` for the final gate).
- Check matching `<!-- t4-lock: ... -->` section(s) in `T4_CUSTOMIZATIONS.md` if any locked path is touched.

### 2. Launch an Isolated Cross-Model Challenger

- Pick a strong model from a **different provider family** than the author, choosing from the models reported by `orchestrator_capabilities`:
  - Authored by Gemini or Claude → delegate to Codex (`gpt-6.2-astra`, `reasoningEffort: "high"` for core/concurrency changes or `"medium"` for standard).
  - Authored by Codex → delegate to Claude (`claude-opus-5-5` with `effort: "medium"` unless the user specifies another effort) or Gemini.
- Launch a fresh `delegate_task` (`mode: "async"`) with a brief covering:
  1. **Goal & invariants** (what must hold true, including any relevant `T4_CUSTOMIZATIONS.md` lock invariants).
  2. **Exact changed files / commit range** (and note not to touch unrelated dirty files).
  3. **Adversarial mandate & scope bound**:
     - Focus on the diff and its direct callers; keep investigation bounded to a few minutes and skip style nits.
     - Actively look for race conditions, ordering/reentrancy bugs, partial-failure/crash states, stale writes, idempotency replays, permission bypasses, resource leaks, and regressions on adjacent paths.
     - Run targeted existing tests or quick reproduction checks when suspicious (do not launch dev servers or run repo-wide suites).
     - Classify findings strictly as `blocker` (correctness/security/data-loss), `bug` (edge-case defect), or `no-issues`, with exact `file:line` and concrete trigger path for every finding.

### 3. Verify Findings & Fix in Main Thread

- Verify each finding against the real source before editing, dismissing false positives with a short factual reason.
- Fix confirmed `blocker` / `bug` findings directly in the main thread.
- Add a focused regression test for confirmed bugs that clear the keep bar in `docs/internals/15_testing.md`.

### 4. Final Gate (Single Pass by Default; Max 2 Rounds)

- Default to **one** adversarial pass plus deterministic verification below. Launch a second fresh `delegate_task` only if fixing Round 1 required architectural or state-machine rework that invalidated the original design; stop after 2 rounds max and escalate remaining ambiguity to the user.
- Run final verification before committing:
  - Affected `vp test run <files>`
  - `vp lint` and `vp fmt --check` on changed files
  - Owning package `typecheck`
  - `vp run check:t4-branding` and `vp run check:t4-locks` when locked/user-facing files changed
