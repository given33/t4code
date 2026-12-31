# T4 Upstream Sync & Redlines

> **When to read:** Before porting `upstream/main`, resolving upstream merge conflicts, or modifying paths protected in `T4_CUSTOMIZATIONS.md`.

## Two Hard Redlines

1. **Zero external product telemetry:** Never re-enable PostHog, Sentry, Expo telemetry, or external usage analytics. Exception: local and remote machine health diagnostics (`resourceTelemetry`, `HostResources`, `deviceHealth`) are user-facing product features and must never be skipped as telemetry.
2. **Preserve T4 identity, auth & relay:** Keep self-hosted Google OAuth, T4 Relay, Tailnet direct pairing, and T4 branding (`vp run check:t4-branding`).

## Upstream-First Resolution

- Run `vp run check:t4-locks` (or search [T4_CUSTOMIZATIONS.md](../../T4_CUSTOMIZATIONS.md) for the touched path) and read only the matching `<!-- t4-lock: ... -->` section instead of loading the entire file upfront.
- Default to porting non-redline upstream fixes and refactors so unlocked modules do not drift.
- When upstream ships a native capability that supersedes a T4 workaround, prefer aligning with upstream. If an upstream change looks genuinely better than a **Locked** T4 customization, stop and present a side-by-side comparison to the user before replacing it.
- When upstream deletes or heavily prunes upstream test files, default to `upstream` (`theirs`) instead of `ours` so obsolete zombie tests do not re-accumulate.
- Do not hand-merge or edit `apps/*/src/i18n/translations/*.json`. Regenerate catalogs with `vp run sync:t4-i18n` and verify with `vp run i18n:check`.

## Sync Workflow & Footprints

- Sync state and redline metadata live in [.t4-upstream-sync.json](../../.t4-upstream-sync.json).
- Follow [SKILL.md](../../.agents/skills/t4-upstream-sync/SKILL.md) using isolated worktrees, `vp run t4:sync-prep`, `vp run check:t4-upstream-audit --footprint`, and `vp run t4:sync-verify`.
- Do not impose arbitrary line-growth caps against `upstream/main` on ordinary feature work: upstream deletions between sync bases create false diffs. Track fork drift only during sync audits via `check:t4-upstream-audit --footprint`.
