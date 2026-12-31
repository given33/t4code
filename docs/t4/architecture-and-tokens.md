# T4 Architecture, Layering & Design Tokens

> **When to read:** Before adding or modifying UI components, theme styles, RPC/contracts, Effect services, or T4 custom features.

## Layering & Allowed Dependencies

Arrows show the allowed import direction:

```text
apps/web, apps/desktop, apps/mobile  ->  packages/client-runtime  ->  packages/shared  ->  packages/contracts
apps/server, packages/provider-*     -----------------------------→  packages/shared  ->  packages/contracts
```

- Server and `client-runtime` are sibling consumers of `packages/shared` and `packages/contracts`. Clients and `packages/shared` must never import `apps/server` or `*/server/*`.
- `packages/contracts` contains pure schemas and small derived helpers only. Import from explicit subpaths (`@t3tools/contracts/*`, `@t3tools/client-runtime/*`), never barrel roots.
- Client mutations go through `createEnvironmentRpcCommand`. Register protected methods in `CLIENT_GUARDED_RPC_SCOPES`, gate UI via `permissionAtom`, and enforce authorization on the server. Keep raw RPC clients inside `packages/client-runtime/src/rpc/`.
- In `apps/server`, keep transport handlers thin and put domain work inside Effect services using `Effect.fn("Service.operation")`.

## Fork Isolation

- Keep new cohesive T4 features (`>= 20` lines) in isolated `*/t4/*` modules or `apps/web/src/t4-overrides.css`, leaving only minimal 1-3 line hook points in upstream host files.
- Put T4-specific regression tests in standalone `*.t4.test.ts(x)` or `t4/*.test.ts(x)` files instead of appending large suites to upstream test files.
- Do not add broad directory locks covering untouched upstream files in [T4_CUSTOMIZATIONS.md](../../T4_CUSTOMIZATIONS.md).

## UI Design Tokens & Visual Rules

- **Web:** Render primitives from [components/ui](../../apps/web/src/components/ui) and pick variants/sizes instead of restyling via `className` (`shadcn/no-restyle`). Use Tailwind semantic classes and `:root` theme variables (`--background`, `--foreground`, `--muted`, `--card`, `--popover`, `--border`, `--ring`, `--primary`, `--accent`, `--destructive`, `--warning`, `--success`, `--info`, `--radius`). Reserve `apps/web/src/t4-overrides.css` for structural overrides that component classes cannot express.
- **Mobile:** Use Uniwind semantic classes and theme tokens from [mobileTheme.ts](../../apps/mobile/src/lib/mobileTheme.ts) and [mobileThemeVariables.ts](../../apps/mobile/src/lib/mobileThemeVariables.ts). Use `LegendList` with `NativeScrollView` instead of raw `FlatList`.
- **No bare color literals in T4 code:** Avoid raw `#hex`, `rgb()`, or `hsl()` literals in `apps/web/src/t4-overrides.css`, `apps/web/src/**/t4/**`, and `apps/mobile/src/**/t4/**`. CSS custom property definitions (`--token: ...`), neutral alpha shadows, comments, and explicitly justified exceptions marked `design-token-ok: <reason>` (such as third-party brand swatches) are allowed.
- **Visual bans:** Never use three-star/sparkles icons to represent AI (`t3code/no-sparkles-icon`). Never use middle-dot punctuation (U+00B7) in UI copy, docs, or T4 modules.

## Zero Half-Finished Code & Shims

- Carry multi-step changes to completion in the same change, or propose them first. Do not commit `TODO` stubs, dead exports, or unreferenced shims (`vp run knip:check` must stay green).
- Keep compatibility layers only when persisted SQLite data or live wire versions require them, and name the exact schema/version consumer in a 1-2 line comment.
- When retiring a feature, delete its source, routes, RPC guards, i18n keys, and active lock entries together, and update stale references in `AGENTS.md` and `docs/t4/`.
