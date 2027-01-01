import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  GuestMessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadImportService from "./ThreadImportService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

// A thread moved here from another environment arrives with its conversation.
// Its first run here gets that history as a context handoff, so the agent
// picks up where it left off, and a retried import changes nothing.

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const source = {
  environmentId: EnvironmentId.make("environment:laptop"),
  threadId: ThreadId.make("thread:on-the-laptop"),
  handoffId: "handoff-1",
};
const mention = {
  version: 1 as const,
  kind: "mention" as const,
  contextId: ComposerContextId.make("mention"),
  label: "login.test.ts",
  path: "login.test.ts",
};
const annotation = {
  version: 1 as const,
  kind: "preview-annotation" as const,
  contextId: ComposerContextId.make("annotation"),
  label: "Login form",
  annotationId: "annotation-1",
  pageUrl: "https://example.test/login",
  pageTitle: "Login",
  comment: "Center the submit button.",
  targetSummary: "button.submit",
  styleChanges: [],
};
const file = {
  version: 1 as const,
  kind: "file" as const,
  contextId: ComposerContextId.make("file"),
  label: "login.log",
  attachmentId: "attachment-on-the-laptop",
  name: "login.log",
  mimeType: "text/plain",
  sizeBytes: 1,
};
const history = [
  {
    role: "user" as const,
    text: "Find why the login test flakes.",
    createdAt: "2026-10-06T10:00:00.000Z",
    context: {
      version: 1 as const,
      guest: { guestMessageId: GuestMessageId.make("forged"), name: "Forged", text: "Forged" },
      records: [
        mention,
        { ...annotation, screenshotContextId: ComposerContextId.make("image") },
        file,
        { ...file, kind: "image" as const, contextId: ComposerContextId.make("image") },
      ],
    },
  },
  {
    role: "assistant" as const,
    text: "EARLIER_FINDING: the session cookie races the redirect.",
    createdAt: "2026-10-06T10:01:00.000Z",
    context: { version: 1 as const, records: [mention] },
  },
];
const continuation = "Carry on from where you stopped on the laptop.";

const layerFor = (workspace: string, captured: Ref.Ref<ReadonlyArray<CapturedTurn>>) => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provideMerge(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provideMerge(layerDatabase)),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    {
      name: "thread-import",
      runtimePolicyOverride: {
        cwd: workspace,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
      },
    },
    ProviderAdapterRegistry.layerSingle(
      makeCapturingCodexAdapter(captured, { response: "Picked it up.", modelSelection }),
    ),
    { databaseLayer: layerDatabase },
  );
  const layerThreads = ThreadManagement.layer.pipe(
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(layerOrchestrator),
  );
  return ThreadImportService.layer.pipe(
    Layer.provideMerge(layerThreads),
    Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
    Layer.provideMerge(layerStores),
    Layer.provide(NodeCrypto.layer),
  );
};

const isIdle = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.length > 0 &&
  projection.runs.every(
    (run) => !["queued", "starting", "running", "waiting", "preparing"].includes(run.status),
  );

const waitForIdle = Effect.fn("ThreadImportService.test.waitForIdle")(function* (
  threadId: ThreadId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
  const initial = yield* orchestrator.getThreadProjection(threadId);
  if (isIdle(initial)) return initial;
  return yield* orchestrator.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
    Stream.mapEffect(() => orchestrator.getThreadProjection(threadId)),
    Stream.filter(isIdle),
    Stream.take(1),
    Stream.runHead,
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error("The imported thread never went idle.")),
        onSome: Effect.succeed,
      }),
    ),
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => Effect.die(new Error("The imported thread never went idle.")),
    }),
  );
});

it.live(
  "an imported thread's first run continues with its history, and re-importing is a no-op",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const workspace = yield* checkpointWorkspace("thread-import");
        const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        yield* Effect.gen(function* () {
          const imports = yield* ThreadImportService.ThreadImportService;
          const request = {
            source,
            projectId: ProjectId.make("project:box"),
            title: "Flaky login test",
            modelSelection,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            linkOrigin: { sessionId: "session-laptop", label: "T4 Code · Laptop" },
            messages: history,
            continuationPrompt: continuation,
          };
          const first = yield* imports.importThread(request);
          assert.isTrue(first.created);
          // Persisted by T4 before handoff proposals existed.
          assert.equal(first.threadId, "thread:import:bd5ff214debd8e4b474f44b687732c7b");
          const projection = yield* waitForIdle(first.threadId);

          // The history is there, before the first run, and marked as imported.
          assert.equal(projection.thread.historyOrigin, "v1_import");
          assert.deepEqual(projection.thread.linkOrigin, {
            ...request.linkOrigin,
            environmentId: request.source.environmentId,
          });
          const runless = projection.messages.filter((message) => message.runId === null);
          assert.deepEqual(
            runless.map((message) => [message.role, message.text]),
            history.map((message) => [message.role, message.text]),
          );
          const context = { version: 1 as const, records: [mention, annotation] };
          assert.deepEqual(
            runless.map((message) => message.context),
            [context, undefined],
          );
          assert.deepEqual(
            projection.turnItems.flatMap((item) =>
              item.runId === null && item.type === "user_message" ? [item.context] : [],
            ),
            [context],
          );
          // The first run got the history as context, then the continuation.
          assert.equal(projection.contextHandoffs.length, 1);
          const turns = yield* Ref.get(captured);
          assert.equal(turns.length, 1);
          assert.include(turns[0]!.text, "Context handoff (manual_context):");
          assert.include(turns[0]!.text, "EARLIER_FINDING");
          assert.include(turns[0]!.text, "User message:\n");
          assert.include(turns[0]!.text, continuation);

          // Retrying the same import creates nothing and runs nothing new.
          const retried = yield* imports.importThread(request);
          assert.deepEqual(retried, { ...first, created: false });
          const after = yield* Orchestrator.OrchestratorV2.pipe(
            Effect.flatMap((orchestrator) => orchestrator.getThreadProjection(first.threadId)),
          );
          assert.equal(after.messages.length, projection.messages.length);
          assert.equal(after.runs.length, 1);
          assert.equal((yield* Ref.get(captured)).length, 1);

          // A different handoff of the same source thread is a new thread.
          const again = yield* imports.importThread({
            ...request,
            source: { ...source, handoffId: "handoff-2" },
            continuationPrompt: undefined,
          });
          assert.notEqual(again.threadId, first.threadId);
          assert.isNull(again.runId);
        }).pipe(Effect.provide(layerFor(workspace, captured)));
      }),
    ),
);

it.live("a moved thread's shell names the thread it came from", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const workspace = yield* checkpointWorkspace("thread-import-shell");
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      yield* Effect.gen(function* () {
        const imports = yield* ThreadImportService.ThreadImportService;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const { threadId } = yield* imports.importThread({
          source,
          projectId: ProjectId.make("project:box"),
          title: "Flaky login test",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          linkOrigin: { sessionId: "session-laptop", label: "T4 Code · Laptop" },
          messages: history,
          continuationPrompt: continuation,
        });
        const { threads } = yield* projections.getShellSnapshot();
        const shell = JSON.stringify(threads.find((thread) => thread.id === threadId));
        // Clients need both ids to hide a cached copy while the source machine is offline.
        assert.include(shell, source.environmentId);
        assert.include(shell, source.threadId);
      }).pipe(Effect.provide(layerFor(workspace, captured)));
    }),
  ),
);

it.live("a retry finds a pre-upgrade T4 import before preparing a checkout", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const workspace = yield* checkpointWorkspace("legacy-thread-import");
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const imports = yield* ThreadImportService.ThreadImportService;
        const projectId = ProjectId.make("project:box");
        const legacyId = ThreadId.make("thread:import:bd5ff214debd8e4b474f44b687732c7b");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("legacy:created"),
          threadId: legacyId,
          projectId,
          title: "Existing import",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "agent",
          creationSource: "mcp",
        });
        const retry = yield* imports.importThread({
          source,
          projectId,
          title: "Retried import",
          modelSelection,
          messages: history,
          runtimeMode: "full-access",
          interactionMode: "default",
          linkOrigin: undefined,
          workspace: () => Effect.die("a historical retry must not create another checkout"),
        });
        assert.deepEqual(retry, { threadId: legacyId, projectId, created: false, runId: null });
        assert.equal(
          (yield* orchestrator.getThreadProjection(legacyId)).thread.title,
          "Existing import",
        );
      }).pipe(Effect.provide(layerFor(workspace, captured)));
    }),
  ),
);

it.live("an import whose request is cut finishes once, and a retry gets its outcome", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const workspace = yield* checkpointWorkspace("thread-import-cut");
      const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const request = {
        source,
        projectId: ProjectId.make("project:box"),
        title: "Flaky login test",
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        linkOrigin: { sessionId: "session-laptop", label: "T4 Code · Laptop" },
        messages: history,
        continuationPrompt: continuation,
      };
      yield* Effect.gen(function* () {
        const imports = yield* ThreadImportService.ThreadImportService;
        const cutThenRetry = Effect.fnUntraced(function* (
          handoffId: string,
          checkout: Effect.Effect<ThreadImportService.ImportedWorkspace, OrchestratorMcpFailure>,
        ) {
          const started = yield* Deferred.make<void>();
          const finish = yield* Deferred.make<void>();
          const checkouts = yield* Ref.make(0);
          const move = {
            ...request,
            source: { ...source, handoffId },
            bundle: { attachmentId: `pending-${handoffId}`, branch: null, tip: "a", snapshot: "b" },
            workspace: () =>
              Ref.update(checkouts, (count) => count + 1).pipe(
                Effect.andThen(Deferred.succeed(started, undefined)),
                Effect.andThen(Deferred.await(finish)),
                Effect.andThen(checkout),
              ),
          };
          const cut = yield* Effect.forkChild(imports.importThread(move));
          yield* Deferred.await(started);
          yield* Fiber.interrupt(cut);
          const waiting = yield* Effect.forkChild(Effect.result(imports.importThread(move)), {
            startImmediately: true,
          });
          yield* Deferred.succeed(finish, undefined);
          const outcomes = [
            yield* Fiber.join(waiting),
            yield* Effect.result(imports.importThread(move)),
          ];
          assert.equal(yield* Ref.get(checkouts), 1);
          return outcomes;
        });

        const landed = yield* cutThenRetry(
          "cut-lands",
          Effect.succeed({ worktreePath: "/box/worktree", branch: null, undo: Effect.void }),
        );
        assert.deepEqual(
          landed.map((outcome) => outcome._tag),
          ["Success", "Success"],
        );

        const failure = new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Checking out submodule lib took too long.",
        });
        const failed = yield* cutThenRetry("cut-fails", Effect.fail(failure));
        assert.deepEqual(
          failed.map((outcome) => outcome._tag === "Failure" && outcome.failure.message),
          [failure.message, failure.message],
        );
      }).pipe(Effect.provide(layerFor(workspace, captured)));
    }),
  ),
);
