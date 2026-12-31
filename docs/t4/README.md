# T4 Code Rules & Routing

> **When to read:** Before editing code, porting upstream commits, verifying changes, or delegating tasks in T4 Code.

Open only the docs matching the directory or task you touch. Do not preload unrelated docs.

| Touched path or task                                               | Read first                                                                                                                                                                   |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/**`, `packages/provider-*/**`, `packages/effect-*/**` | [02_effect-services.md](../internals/02_effect-services.md), [03_providers.md](../internals/03_providers.md), [architecture-and-tokens.md](./architecture-and-tokens.md)     |
| `apps/web/**`, `apps/desktop/**`, `packages/client-runtime/**`     | [10_web-ui.md](../internals/10_web-ui.md), [18_client-parity.md](../internals/18_client-parity.md), [architecture-and-tokens.md](./architecture-and-tokens.md)               |
| `apps/mobile/**`                                                   | [11_mobile-layout.md](../internals/11_mobile-layout.md), [18_client-parity.md](../internals/18_client-parity.md), [architecture-and-tokens.md](./architecture-and-tokens.md) |
| `packages/contracts/**`, auth, MCP, guest links                    | [04_environment-auth.md](../internals/04_environment-auth.md), [architecture-and-tokens.md](./architecture-and-tokens.md)                                                    |
| Porting `upstream/main` or touching locked files                   | [upstream-sync.md](./upstream-sync.md), [SKILL.md](../../.agents/skills/t4-upstream-sync/SKILL.md)                                                                           |
| Running checks, proving a bug fix, or reporting verification       | [testing-and-proof.md](./testing-and-proof.md), [15_testing.md](../internals/15_testing.md)                                                                                  |
| Reviewing a diff or PR                                             | [REVIEW.md](../../REVIEW.md)                                                                                                                                                 |

## Core T4 Operational Rules

- **Enforcement layers:** Run `vp run check:t4-precommit` before committing (it cannot replace the host's global `core.hooksPath` corporate hook). Claude Code also runs `.claude/settings.json` `PreToolUse` guards to stop recurring mistakes early, and `.github/workflows/t4-gates.yml` runs the same deterministic checks in CI across all agents.
- **Product universality & privacy boundary:** T4 Code ships to external users as a general-purpose product. Never hardcode personal business logic, private account counts, internal company identifiers, or machine-specific script paths in product source, built-in templates, UI placeholders, tests, or i18n catalogs. Keep personal workflows strictly in user-local settings or local skills.
- **Release ownership:** Do not run `scripts/release-t4.ts`, `scripts/package-t4-ios.ts`, `vp run release:t4`, or `gh release` mutations (`create`, `upload`, `delete`, `edit`) from feature or research sessions. Releases are handled exclusively by the user or dedicated release workflows.
- **Verification cadence:** Run `vp run check:t4-precommit` before committing and `vp run t4:verify` before handing off changes. When modifying server Effect Layer wiring (`apps/server/src/server.ts`, `apps/server/src/bin.ts`, `apps/server/src/t4/T4Services.ts`), `t4:verify` runs a real startup probe in an isolated temporary `T3CODE_HOME`.
- **Delegation defaults:** When delegating work on request, default to `codex/gpt-6.3-astra` for complex architecture, sync, debugging, or review; `codex/gpt-6.2-sol` for light mechanical work; and `claude/claude-opus-5-5[1m]` (`effort: "medium"`) for Claude Opus tasks.
- **Record finalized features:** Record newly finalized T4 custom features or UI redesigns in [T4_CUSTOMIZATIONS.md](../../T4_CUSTOMIZATIONS.md) in the same change.
