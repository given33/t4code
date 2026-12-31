# Code Review Rules

One source of review rules for human and AI reviewers. Report only issues caused or touched by this diff. Read the callers and adjacent `docs/` before raising a finding.

## P1 - Blocks Merge

- **Security or secrets:** Permission bypass (`CLIENT_GUARDED_RPC_SCOPES`, `RpcAuthorization`), credential/token leak, or unsafe handling of `~/.t3/userdata`.
- **Data loss or stuck work:** SQLite/projection corruption, dropped or hung agent runs, or unsafe git/worktree deletion.
- **Cross-surface omission:** User-visible change missing on Web, Desktop, or `apps/mobile` without an explicit platform-only reason in the task/PR description.
- **Wire or protocol breakage:** Incompatible RPC/contract/schema change between server and live clients.
- **T4 hard redlines or lock regression:** Re-enabling external product telemetry (excluding machine health diagnostics), breaking T4 Google OAuth / self-hosted Relay / Tailnet / branding, or regressing a `T4_CUSTOMIZATIONS.md` Lock.

## P2 - Fix or Answer Before Merge

- **Wrong runtime behavior:** Dead control, dropped option, state stuck until restart, bug fix missing a real trigger path, or unregistered Effect Layer (`Service not found`).
- **Missing or stale generated outputs:** Unregenerated GraphQL, router tree, Uniwind types, or broken/regressed i18n catalogs.
- **Unisolated host bloat:** Adding a cohesive T4 feature block (`>= 20` lines) directly inside an unlocked upstream host file instead of an isolated `*/t4/*` module (does not apply to upstream sync ports).
- **Unconsumed shim or half-finished phase:** Leaving dead code, `TODO` stubs, or compatibility shims without a real persisted-data or wire-version consumer.

## Evidence Required

- Cite `file:line` and state the exact input, state, or timing that triggers the defect and what the user or agent observes.
- If you cannot demonstrate a concrete trigger after reading callers and docs, do not report it.
- Before recommending deletion, caching, retries, or compatibility shims, check adjacent comments and `docs/t4/` to confirm the current behavior is not intentional.

## Do Not Report

- Naming preferences, formatting, indentation, prose style, or "could be shorter".
- Low-value nits that change no observable behavior, performance, or safety guarantee.
- Checks already enforced by `vp fmt`, `effect-tsgo vp check`, `i18n:check`, `knip:check`, or `check:t4-precommit`.
- Line-by-line critiques of lockfiles or generated files (flag only missing, stale, or broken generation).
- Permanent test requests for pure visual tweaks, type-guaranteed branches, or exotic low-consequence edge cases (`docs/internals/15_testing.md`).
- Pre-existing issues in unchanged lines.
