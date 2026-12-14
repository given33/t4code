# T4 upstream sync worker brief

Fill in before dispatching: worktree path, range `<start>..<end>`, manifest path.

T4 Code is a personal fork of T3 Code. Clean upstream commits are already committed. Pre-expand wrote 3-way markers (`<<<<<<< T4 (ours)` / `||||||| upstream-base` / `=======` / `>>>>>>> upstream`) into the files in your manifest. Resolve every conflict and missing file so the result is upstream's change applied on top of T4's customizations.

`cd` into the worktree in every Bash call and use `PATH=$PWD/node_modules/.bin:$PATH`.

## Steps

1. For each `conflicts[]` file, resolve the markers: keep T4 customizations and take upstream's change. When a hunk touches T4 code, grep `T4_CUSTOMIZATIONS.md` for the path and protect Locked features. For any `feat` or behavior-change commit that also touches a locked file, inspect `git show <sha>` hunk-by-hunk so optional/default-valued arguments and call-site wiring are not silently dropped (TypeScript will not catch omitted optional args), and run that module's `.logic.test.ts`.
2. Run `node scripts/t4-upstream-sync-prep.ts --apply-deferred <manifest>`. Hand-port only the `manual` commits (and every later deferred commit for that file) with `git show <sha> -- <file>`, then confirm with `node scripts/t4-upstream-sync-prep.ts --verify-deferred <manifest>`.
3. `missingFiles[]` are files upstream edits that T4 lacks. Port one (from `git show <end>:<file>`) only when a file you resolve needs it to compile or a fix in range needs it, and it pulls in no further missing foundations. Otherwise skip and list it. Always skip: Read Aloud/speech/audio, `packages/client-runtime/src/state/threadList*.ts`, `threadOrderHold.ts`, `work-log/threadFeed.ts`, `apps/mobile-nitro/**`, `scripts/metrics/mobile/**`, `scripts/mobile-behavior/**`, and tests whose subject T4 lacks.
4. If upstream deleted a test file, delete ours unless it tests T4-only behavior. T4-only test cases belong in `*.t4.test.ts` files beside the subject.
5. Apply upstream's mechanical sweeps (lint syntax, renamed helpers, new layer requirements) to T4 code in your files the same way.

## Fixed decisions

- User-facing `T3 Code` / `T3 Connect` become `T4 Code` / `T4 Connect`. Drop telemetry/analytics hunks that target modules T4 removed.
- Small UI differences follow upstream; T4 logic stays in `t4/` modules behind minimal hooks. Don't grow T4 deltas in upstream files.
- Keep T4's Windows `fs.statfs` drive discovery in `HostResources.ts` unless upstream stops spawning processes per sample.
- Effect: `Effect.undefined`, `Effect.fn("Name.op")`, `{ recursive: true }` on directory removes. No `any`. Default to no comments.

## Rules

- No git mutations, no `vp i`, no dev servers, no builds.
- Edit only files in your manifest, new files you port, and direct tests of your files. Report edits needed elsewhere.
- Never edit `*/i18n/translations/*.json`, `pnpm-lock.yaml`, `patches/`, `apps/mobile/deps/`, `.t4-upstream-sync.json`, `T4_CUSTOMIZATIONS.md`, root `package.json`, `vite.config.ts`.

## Verify

- No markers: `grep -ln '^<<<<<<< \|^>>>>>>> ' <your files>`, and leave no `*.orig` / `*.rej` backup files behind.
- `node scripts/t4-typecheck-diff.ts <workspace dirs>`: 0 new errors in your files (ignore files other workers still hold).
- `effect-tsgo vp lint <touched .ts/.tsx>`: fix findings on lines you changed.
- At most 8 targeted test files for the trickiest merges (`cd` into the package; `<worktree>/node_modules/.bin/vp test run <files>`).

## Report (compact)

- One line per file: resolution, any T4 customization changed or dropped, any upstream change skipped.
- `--apply-deferred` manual commits and how handled; missing files ported or skipped (with reason).
- New lock decisions (path, lock #, rationale); edits needed outside your files.
- Typecheck, lint and test results; visible UI changes vs current T4 (screen, before → after).
