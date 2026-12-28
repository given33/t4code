import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const Port = Schema.Struct({
  pr: Schema.Int.check(Schema.isGreaterThan(0)),
  sha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{7,40}$/)),
  closedDecision: Schema.optional(
    Schema.Struct({
      action: Schema.Literals(["keep", "removed"]),
      reason: Schema.String.check(Schema.isPattern(/\S/)),
    }),
  ),
});
const Ledger = Schema.fromJsonString(Schema.Struct({ earlyPorts: Schema.Array(Port) }));
const Pull = Schema.Struct({
  number: Schema.Int,
  state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
  title: Schema.String,
});
const Query = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({ repository: Schema.Record(Schema.String, Schema.NullOr(Pull)) }),
  }),
);

const decodeLedger = Schema.decodeEffect(Ledger);
const decodeQuery = Schema.decodeEffect(Query);

const readBatch = Effect.fn("earlyPorts.readBatch")(function* (
  ports: readonly (typeof Port.Type)[],
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fields = ports
    .map(({ pr }) => `p${pr}: pullRequest(number: ${pr}) { number state title }`)
    .join("\n");
  const query = `query { repository(owner: "pingdotgg", name: "t3code") { ${fields} } }`;
  const raw = yield* spawner.string(
    ChildProcess.make(
      "gh",
      ["api", "graphql", "--hostname", "github.com", "-f", `query=${query}`],
      { extendEnv: true, env: { GH_PROMPT_DISABLED: "1" } },
    ),
  );
  return (yield* decodeQuery(raw)).data.repository;
});

const review = Effect.fn("earlyPorts.review")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs.readFileString(path.join(root, ".t4-upstream-sync.json"));
  const { earlyPorts } = yield* decodeLedger(raw);
  if (new Set(earlyPorts.map(({ pr }) => pr)).size !== earlyPorts.length) {
    return yield* Effect.fail("Duplicate PR number in earlyPorts");
  }
  const results = [];
  for (let i = 0; i < earlyPorts.length; i += 100) {
    const batch = earlyPorts.slice(i, i + 100);
    const pulls = yield* readBatch(batch).pipe(
      Effect.timeout("15 seconds"),
      Effect.orElseSucceed(() => undefined),
    );
    for (const port of batch) {
      const pull = pulls?.[`p${port.pr}`];
      const valid = pull?.number === port.pr ? pull : undefined;
      const state = valid?.state ?? "UNKNOWN";
      // A closed PR can reopen or merge. Its previous decision only applies while closed.
      const action =
        state === "UNKNOWN"
          ? "UNVERIFIED"
          : state === "OPEN"
            ? "WATCH"
            : state === "MERGED"
              ? "COMPARE_MERGE"
              : port.closedDecision
                ? "REVIEWED"
                : "REVIEW_CLOSED";
      results.push({
        ...port,
        state,
        action,
        title: valid?.title ?? null,
        url: `https://github.com/pingdotgg/t3code/pull/${port.pr}`,
      });
    }
  }
  return results;
});

export type EarlyPortReview = Effect.Success<ReturnType<typeof review>>;

export async function reviewEarlyPorts(root: string, asJson: boolean) {
  const ports = await Effect.runPromise(review(root).pipe(Effect.provide(NodeServices.layer)));
  if (!asJson && ports.length) {
    const counts = Map.groupBy(ports, (port) => port.action);
    const summary = Array.from(counts, ([action, rows]) => `${action}=${rows.length}`).join(" ");
    process.stdout.write(`[earlyPorts] ${summary}\n`);
    for (const [action, rows] of counts) {
      if (action === "WATCH" || action === "REVIEWED") continue;
      process.stdout.write(`  ${action} ${rows.map(({ pr }) => `#${pr}`).join(" ")}\n`);
    }
  }
  if (ports.some(({ action }) => action === "UNVERIFIED")) {
    process.stderr.write(
      "[earlyPorts] Incomplete GitHub status check. Check gh authentication and connectivity, then rerun the audit.\n",
    );
  }
  return ports;
}
