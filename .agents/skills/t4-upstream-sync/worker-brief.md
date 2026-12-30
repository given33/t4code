# T4 upstream sync worker brief

Fill in before dispatching: worktree path, range `<start>..<end>`, manifest path.

T4 Code is a personal fork of T3 Code. Clean upstream commits are already committed. Pre-expand wrote 3-way markers (`<<<<<<< T4 (ours)` / `||||||| upstream-base` / `=======` / `>>>>>>> upstream`) into the files in your manifest. Resolve every conflict and missing file so the result is upstream's change applied on top of T4's customizations.

`cd` into the worktree in every Bash call and use `PATH=$PWD/node_modules/.bin:$PATH`.

## Steps

1. Start with shared exports, then group each implementation with its tests and callers. For each `conflicts[]` file, read the first change and any `combinedCommits` together. Their net change is already in the markers. Use `git diff <first-sha>^ <last-combined-sha> -- <file>` once for the series. Do not replay it. Resolve the markers: keep T4 customizations and take upstream's change. When a hunk touches T4 code, grep `T4_CUSTOMIZATIONS.md` for the path and protect Locked features. For any `feat` or behavior-change commit that also touches a locked file, inspect `git show <sha>` hunk-by-hunk so optional/default-valued arguments and call-site wiring are not silently dropped (TypeScript will not catch omitted optional args), and run that module's `.logic.test.ts`.
2. Run `node scripts/t4-upstream-sync-prep.ts --apply-deferred <manifest>`. Hand-port only the `manual` commits (and every later deferred commit for that file) with `git show <sha> -- <file>`, then confirm with `node scripts/t4-upstream-sync-prep.ts --verify-deferred <manifest>`.
3. `missingFiles[]` are files upstream edits that T4 lacks. Port one (from `git show <end>:<file>`) only when a file you resolve needs it to compile or a fix in range needs it, and it pulls in no further missing foundations. Otherwise skip and list it. For missing upstream paths, port relevant fixes to assigned T4 equivalents. Skip importing absent subsystems: Read Aloud/speech/audio, `apps/mobile-nitro/**`, `scripts/metrics/mobile/**`, `scripts/mobile-behavior/**`, and tests whose subject T4 lacks.
4. If upstream deleted or heavily pruned/rewrote an upstream test file, take `upstream` (`theirs`) by default unless it tests verified T4-only behavior—never resolve upstream test pruning conflicts with `ours` (which resurrects zombie tests and bloats future sync diffs). Put T4-only test cases in standalone `*.t4.test.ts(x)` or `t4/*.test.ts(x)` files beside the subject.
5. Keep test matrices intact when fixtures move. Check each parameter still affects the setup and assertions. Apply upstream's mechanical sweeps (lint syntax, renamed helpers, new layer requirements) to T4 code in your files the same way.

## Fixed decisions (Two Hard Redlines + Upstream-First)

- **Only 2 hard redlines (never port)**:
  1. Outbound privacy telemetry/analytics (`PostHog`, `Sentry`, OTel exporters, MCP tool analytics, `agentFeedback`). **Always port** local/remote machine health diagnostics (`resourceTelemetry`, `HostResources`).
  2. Official T3 Chat / Clerk / Connect auth and upstream release workflows (keep T4 Google OAuth Relay, Tailscale direct pairing, and user-facing `T4 Code` / `T4 Connect` branding).
- **Upstream-First supersede check (`supersedeCandidates[]` in your manifest)**:
  - `unlocked-drift-align`: 0 T4 locks on this file. Align to upstream's implementation/refactor instead of preserving historical drift.
  - `locked-host-supersede-check`: upstream shipped a `feat` / `perf` / `refactor` (or 3+ conflicts) in a locked host file. Take 100% of upstream's host improvements while keeping T4's `*/t4/*` hook, and emit `[UPSTREAM_SUPERSEDES_T4] <path>: <why>` in your report whenever upstream's native feature makes a T4 customization redundant.
- Small UI differences and horizontal refactors (e.g. `SharedTooltipTrigger`, helpers promoted to `@t3tools/shared` / `@t3tools/client-runtime`) follow upstream; delete obsolete local duplicate helpers. Cohesive T4 logic (`>= ~20` lines) belongs in isolated `*/t4/` modules behind minimal 1-3 line compile-time hooks—do not grow inline T4 deltas in upstream host files.
- Keep T4's Windows `fs.statfs` drive discovery in `HostResources.ts` unless upstream stops spawning processes per sample.
- Effect: `Effect.undefined`, `Effect.fn("Name.op")`, `{ recursive: true }` on directory removes. No `any`. Default to no comments.

## Rules

- No git mutations, no `vp i`, no dev servers, no builds.
- Edit only files in your manifest, new files you port, and direct tests of your files. Report edits needed elsewhere.
- Never edit `*/i18n/translations/*.json`, `pnpm-lock.yaml`, `patches/`, `apps/mobile/deps/`, `.t4-upstream-sync.json`, `T4_CUSTOMIZATIONS.md`, root `package.json`, `vite.config.ts`.

## Verify

- No markers: `grep -ln '^<<<<<<< \|^>>>>>>> ' <your files>`, and leave no `*.orig` / `*.rej` backup files behind.
- Run `--verify-deferred` on your own manifest before handoff, including combined changes. Confirm each divergent patch against the resolved behavior.
- The coordinator runs the shared typecheck. Fix the diagnostics for your files as soon as they arrive. Only rerun a workspace locally when you own it exclusively or need to validate a specific fix.
- `effect-tsgo vp lint <touched .ts/.tsx>`: fix findings on lines you changed.
- At most 8 targeted test files for the trickiest merges (`cd` into the package; `<worktree>/node_modules/.bin/vp test run <files>`).

## Report (compact)

- Summarize by feature. List exceptions by path, including skipped files and any T4 behavior change.
- `--apply-deferred` manual commits and how handled; missing files ported or skipped (with reason).
- New lock decisions (path, lock #, rationale); edits needed outside your files.
- Typecheck, lint and test results; visible UI changes vs current T4 (screen, before → after).
