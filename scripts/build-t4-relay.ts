#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { build } from "esbuild";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";

class RelayBuildError extends Schema.TaggedError<RelayBuildError>()("RelayBuildError", {
  cause: Schema.Defect(),
}) {}

export const buildRelay = Effect.fn("buildRelay")(function* () {
  yield* Effect.tryPromise({
    try: () =>
      build({
        entryPoints: ["infra/relay/src/standalone.ts"],
        outfile: "infra/relay/dist/standalone.mjs",
        bundle: true,
        minify: true,
        keepNames: true,
        platform: "node",
        target: "node26",
        format: "esm",
        banner: {
          js: 'import { createRequire } from "node:module";const require=createRequire(import.meta.url);',
        },
        // Discard type-only imports and Worker deployment tools from the Node runtime.
        tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: false } },
        external: ["cloudflare:*", "vite", "@alchemy.run/frontend-frameworks/*"],
      }),
    catch: (cause) => new RelayBuildError({ cause }),
  });
});

if (import.meta.main) {
  Command.run(Command.make("build-t4-relay", {}, buildRelay), { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
