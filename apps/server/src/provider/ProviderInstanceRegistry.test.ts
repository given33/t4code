import {
  EnvironmentId,
  ProviderSessionId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceConfigMap,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ResolvedProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import { SecretProviderId, SecretReference } from "@t3tools/contracts/secretReference";
import { ServerProvider } from "@t3tools/contracts/server";
import { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as CodexManagedTokenBroker from "./CodexManagedTokenBroker.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as DelegateLaunches from "../orchestration-v2/DelegateLaunches.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ClaudeAdapter from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "./Drivers/ClaudeDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "./Drivers/CodexDriver.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ResetCreditCoordinator from "./resetCreditCoordinator.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import {
  makeProviderInstanceRegistry,
  ProviderInstanceRegistry,
} from "./ProviderInstanceRegistry.ts";
import { ProviderDriverError } from "./Errors.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import * as ProviderOrchestrationAdapterInfrastructure from "./ProviderOrchestrationAdapterInfrastructure.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import type { AnyProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";
import { ClaudeSettings, CodexSettings } from "@t3tools/contracts/settings";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

const layerTestHttpClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
  ),
);

// The mock CLIs from makeTildeProviderFixtures are scripts Windows cannot execute.
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const layerBackgroundPolicyAlwaysRun = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
  reportClientActivity: () => Effect.void,
  removeRpcClient: () => Effect.void,
  snapshot: Effect.succeed({
    hostPower: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: true,
      updatedAt: TEST_EPOCH,
    },
    leases: [],
    activeForegroundLeaseCount: 0,
    activeScopeKeys: [],
    shouldRunOpportunisticWork: true,
    updatedAt: TEST_EPOCH,
  }),
  shouldRunScopeWork: () => Effect.succeed(true),
  shouldRunOpportunisticWork: Effect.succeed(true),
});

const makeCodexConfig = (overrides: Partial<CodexSettings>): CodexSettings => ({
  enabled: false,
  binaryPath: "codex",
  homePath: "",
  shadowHomePath: "",
  launchArgs: "",
  customModels: [],
  ...overrides,
});

const makeClaudeConfig = (overrides: Partial<ClaudeSettings>): ClaudeSettings => ({
  enabled: false,
  binaryPath: "claude",
  homePath: "",
  customModels: [],
  launchArgs: "",
  autoCompactWindow: "",
  idleCompaction: "default",
  ...overrides,
});

const makeTildeProviderFixtures = Effect.fn(
  "ProviderInstanceRegistry.test.makeTildeProviderFixtures",
)(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homePath = yield* HostProcess.HomeDirectory;
  const fixtureDir = yield* fileSystem.makeTempDirectoryScoped({
    directory: homePath,
    prefix: ".t3-provider-path-test-",
  });
  yield* fileSystem.writeFileString(
    path.join(fixtureDir, "package.json"),
    JSON.stringify({ type: "commonjs" }),
  );
  const codexPath = path.join(fixtureDir, "codex");
  const claudePath = path.join(fixtureDir, "claude.mjs");
  const claudeHomePath = path.join(fixtureDir, "claude-home");
  const codexScriptPath = path.join(fixtureDir, "codex-script.json");
  const codexFixtureDir = path.join(import.meta.dirname, "testFixtures");

  yield* fileSystem.copyFile(path.join(codexFixtureDir, "codexCollabMockPeer.sh"), codexPath);
  yield* fileSystem.copyFile(
    path.join(codexFixtureDir, "codexCollabMockPeer.mjs"),
    path.join(fixtureDir, "codexCollabMockPeer.mjs"),
  );
  yield* fileSystem.copyFile(
    path.join(codexFixtureDir, "codexMultiAgentWire.json"),
    path.join(fixtureDir, "codexMultiAgentWire.json"),
  );
  yield* fileSystem.writeFileString(
    codexScriptPath,
    JSON.stringify({ rootThreadId: "probe-thread", notifications: [] }),
  );
  yield* fileSystem.chmod(codexPath, 0o755);

  yield* fileSystem.copyFile(
    yield* path.fromFileUrl(
      new URL("./testing/ProviderInstanceRegistryLive.fixture.mjs", import.meta.url),
    ),
    claudePath,
  );
  yield* fileSystem.chmod(claudePath, 0o755);
  yield* fileSystem.makeDirectory(claudeHomePath);

  const asTildePath = (filePath: string) => `~/${path.relative(homePath, filePath)}`;
  return {
    codexBinaryPath: asTildePath(codexPath),
    claudeBinaryPath: asTildePath(claudePath),
    claudeHomePath,
    codexScriptPath,
  };
});

describe("ProviderInstanceRegistry — multi-instance codex slice", () => {
  const layerBaseDeps = ServerConfig.layerTest(process.cwd(), {
    prefix: "provider-instance-registry-test",
  }).pipe(
    Layer.provideMerge(
      Layer.mock(CodexManagedTokenBroker.CodexManagedTokenBroker)({
        endpoint: Effect.succeed("unused-private-pipe"),
      }),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(
      Layer.mock(CodexInstallation.CodexInstallation)({
        managedDirectory: "unused-managed-installation",
      }),
    ),
    Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
    Layer.provideMerge(Layer.mock(SecretResolver.SecretResolver)({})),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(
          EnvironmentId.make("00000000-0000-4000-8000-000000000001"),
        ),
      }),
    ),
    Layer.provideMerge(layerBackgroundPolicyAlwaysRun),
    Layer.provideMerge(ServerSettings.layerTest({ enableProviderUpdateChecks: false })),
    Layer.provideMerge(layerTestHttpClient),
    Layer.provideMerge(ServerSettings.layerTest({ enableProviderUpdateChecks: false })),
    Layer.provideMerge(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
    Layer.provideMerge(ProviderLatestVersions.layer),
    Layer.provideMerge(McpProviderSessions.layer),
    Layer.provideMerge(ProviderInstallationGate.layer),
    Layer.provideMerge(ModelManifest.layerTest),
    Layer.provideMerge(ResetCreditCoordinator.layerTest),
  );
  const layerBase = ProviderHostLive.layer.pipe(Layer.provideMerge(layerBaseDeps));
  const layerTest = ProviderOrchestrationAdapterInfrastructure.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provideMerge(PortScanner.layerTest),
    Layer.provideMerge(layerBase),
  );

  it.effect.each(["replacement", "removal", "creation failure"] as const)(
    "detaches retired provider scopes after repeated %s",
    (scenario) =>
      Effect.gen(function* () {
        const parent = yield* Scope.make();
        const fileSystem = yield* FileSystem.FileSystem;
        const homePath = yield* fileSystem.makeTempDirectoryScoped();
        let creates = 0;
        let closes = 0;
        const driver: typeof CodexDriver = {
          ...CodexDriver,
          create: Effect.fn("ProviderInstanceRegistry.test.create")(function* (
            input: Parameters<typeof CodexDriver.create>[0],
          ) {
            creates++;
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                closes++;
              }),
            );
            if (input.config.binaryPath === "creation-failure") {
              return yield* new ProviderDriverError({
                driver: CodexDriver.driverKind,
                instanceId: input.instanceId,
                detail: "fixture creation failed",
              });
            }
            return yield* CodexDriver.create(input);
          }),
        };
        const siblingId = ProviderInstanceId.make("sibling");
        const retiredId = ProviderInstanceId.make("retired");
        const entry = {
          driver: CodexDriver.driverKind,
          enabled: false,
          config: makeCodexConfig({ homePath }),
        };
        yield* Effect.gen(function* () {
          const { registry, mutator } = yield* makeProviderInstanceRegistry({
            drivers: [driver],
            configMap: { [siblingId]: entry },
          });
          const sibling = yield* registry.getInstance(siblingId);
          const finalizerCount = () => {
            const state = parent.state;
            return state._tag === "Open" ? (state.finalizers?.size ?? 1) : 0;
          };
          const baseline = finalizerCount();
          for (let index = 0; index < 20; index++) {
            yield* mutator.reconcile({
              [siblingId]: entry,
              [retiredId]: {
                ...entry,
                config: makeCodexConfig({
                  homePath,
                  binaryPath: scenario === "creation failure" ? "creation-failure" : "unused-codex",
                  customModels: [`revision-${index}`],
                }),
              },
            });
            if (scenario === "removal") yield* mutator.reconcile({ [siblingId]: entry });
          }
          yield* mutator.reconcile({ [siblingId]: entry });
          expect(yield* registry.getInstance(siblingId)).toBe(sibling);
          expect(closes).toBe(creates - 1);
          expect(parent.state._tag).toBe("Open");
          expect(finalizerCount()).toBe(baseline);
        }).pipe(
          Effect.provideService(Scope.Scope, parent),
          Effect.ensuring(Scope.close(parent, Exit.void)),
        );
        expect(closes).toBe(creates);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect.each([{ displayName: "Renamed" }, { accentColor: "#ff0000" }])(
    "keeps the live instance when only %o changes",
    (presentation) =>
      Effect.gen(function* () {
        let closed = 0;
        const driver: typeof CodexDriver = {
          ...CodexDriver,
          create: (input) =>
            Effect.gen(function* () {
              const instance = yield* CodexDriver.create(input);
              yield* Effect.addFinalizer(() => Effect.sync(() => closed++));
              return instance;
            }),
        };
        const instanceId = ProviderInstanceId.make("account-a");
        const entry = {
          driver: CodexDriver.driverKind,
          enabled: false,
          displayName: "Account A",
          config: makeCodexConfig({}),
        };
        const { registry, mutator } = yield* makeProviderInstanceRegistry({
          drivers: [driver],
          configMap: { [instanceId]: entry },
        });
        const instance = yield* registry.getInstance(instanceId);
        const changes = yield* registry.subscribeChanges;
        yield* mutator.reconcile({ [instanceId]: { ...entry, ...presentation } });
        expect(closed).toBe(0);
        expect(yield* registry.getInstance(instanceId)).toBe(instance);
        yield* PubSub.take(changes);
        expect(yield* instance!.snapshot.getSnapshot).toMatchObject(presentation);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("tells clients which instances can investigate a checkout", () =>
    Effect.gen(function* () {
      const reader = ProviderInstanceId.make("reader");
      const writer = ProviderInstanceId.make("writer");
      const writerDriver: typeof CodexDriver = {
        ...CodexDriver,
        driverKind: ProviderDriverKind.make("writerOnly"),
        create: (input) =>
          CodexDriver.create(input).pipe(
            Effect.map(({ investigatesCheckout: _, ...instance }) => instance),
          ),
      };
      const { registry } = yield* makeProviderInstanceRegistry({
        drivers: [CodexDriver, writerDriver],
        configMap: {
          [reader]: { driver: CodexDriver.driverKind, enabled: false, config: makeCodexConfig({}) },
          [writer]: {
            driver: writerDriver.driverKind,
            enabled: false,
            config: makeCodexConfig({}),
          },
        },
      });
      const readerSnapshot = yield* (yield* registry.getInstance(reader))!.snapshot.getSnapshot;
      const writerSnapshot = yield* (yield* registry.getInstance(writer))!.snapshot.getSnapshot;
      expect(readerSnapshot.investigatesCheckout).toBe(true);
      expect(writerSnapshot.investigatesCheckout).toBe(false);
    }).pipe(Effect.provide(layerTest)),
  );

  const drainCases = ["last session", "removal", "failed swap", "rotated secret"];
  it.effect.each(drainCases)("drains old catalogs on %s", (reason) =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("account-a");
      let failCreate = false;
      const driver: typeof CodexDriver = {
        ...CodexDriver,
        create: (input) => {
          if (failCreate) {
            return Effect.fail(
              new ProviderDriverError({
                driver: CodexDriver.driverKind,
                instanceId,
                detail: "failed swap",
              }),
            );
          }
          return CodexDriver.create(input).pipe(
            Effect.map((instance) => ({
              ...instance,
              orchestrationAdapter: {
                ...instance.orchestrationAdapter,
                openSession: () => Effect.never,
              },
            })),
          );
        },
      };
      const rotate = reason === "rotated secret";
      const secret = { provider: SecretProviderId.make("personal"), reference: "key" };
      const entry = {
        driver: driver.driverKind,
        enabled: rotate,
        ...(rotate && { environment: [{ name: "KEY", value: secret, sensitive: true }] }),
        ...(reason !== "last session" && { config: { customModels: ["old"] } }),
      };
      const { registry, mutator } = yield* makeProviderInstanceRegistry({
        drivers: [driver],
        configMap: {},
      }).pipe(
        Effect.provideService(SecretResolver.SecretResolver, {
          label: (provider) => Effect.succeed(provider),
          read: () => Effect.succeed([rotate && failCreate ? "new-key" : "old-key"]),
          invalidate: () => Effect.void,
        }),
      );
      yield* mutator.reconcile({ [instanceId]: entry });
      const first = (yield* registry.getInstance(instanceId))!.orchestrationAdapter;
      const ended = yield* first.retired!.pipe(Effect.forkChild({ startImmediately: true }));
      const open = (id: string) =>
        first
          .openSession({
            threadId: ThreadId.make(id),
            providerSessionId: ProviderSessionId.make(id),
            modelSelection: { instanceId, model: "old" },
            runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
          })
          .pipe(Effect.scoped);
      const a = yield* open("a").pipe(Effect.forkChild({ startImmediately: true }));
      const b = yield* open("b").pipe(Effect.forkChild({ startImmediately: true }));
      const next = { ...entry, config: { customModels: ["new"] } };
      if (reason === "failed swap" || rotate) {
        failCreate = true;
        yield* mutator.reconcile({ [instanceId]: next });
        expect(yield* registry.getInstance(instanceId)).toBeUndefined();
        if (rotate) return yield* Fiber.join(ended);
        failCreate = false;
      }
      yield* mutator.reconcile({ [instanceId]: next });
      expect((yield* registry.getInstance(instanceId))!.orchestrationAdapter).not.toBe(first);
      yield* first.superseded!;
      yield* Fiber.interrupt(a);
      expect(ended.pollUnsafe()).toBeUndefined();
      expect(yield* Effect.flip(open("stale"))).toMatchObject({
        _tag: "ProviderAdapterOpenSessionError",
        providerSessionId: "stale",
      });
      if (reason === "removal") yield* mutator.reconcile({});
      else yield* Fiber.interrupt(b);
      yield* Fiber.join(ended);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("retires the adapter only when a runtime setting changes", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("account-a");
      const entry = {
        driver: CodexDriver.driverKind,
        enabled: false,
        displayName: "Account A",
        config: makeCodexConfig({}),
      };
      const { registry, mutator } = yield* makeProviderInstanceRegistry({
        drivers: [CodexDriver],
        configMap: { [instanceId]: entry },
      });
      const retired = (yield* registry.getInstance(instanceId))!.orchestrationAdapter.retired!;
      const retiredFiber = yield* retired.pipe(Effect.forkChild({ startImmediately: true }));

      yield* mutator.reconcile({ [instanceId]: { ...entry, displayName: "Renamed" } });
      expect(retiredFiber.pollUnsafe()).toBeUndefined();

      yield* mutator.reconcile({
        [instanceId]: { ...entry, config: makeCodexConfig({ customModels: ["next"] }) },
      });
      yield* Fiber.join(retiredFiber);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists a blocked driver's instances as unavailable without running them", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex");
      const reason = "Example Corp's policy does not allow the Codex provider.";
      const { registry } = yield* makeProviderInstanceRegistry({
        drivers: [CodexDriver],
        configMap: { [instanceId]: { driver: ProviderDriverKind.make("codex") } },
        blockedReason: (driver) => (driver === "codex" ? reason : undefined),
      });

      expect(yield* registry.getInstance(instanceId)).toBeUndefined();
      const [unavailable] = yield* registry.listUnavailable;
      expect(unavailable?.instanceId).toBe(instanceId);
      expect(unavailable?.availability).toBe("unavailable");
      expect(unavailable?.unavailableReason).toBe(reason);
    }).pipe(Effect.provide(layerTest)),
  );

  it.live("runs Codex and Claude readiness probes from configured tilde paths", () =>
    Effect.gen(function* () {
      if (yield* HostProcess.isWindows) return;

      const fixtures = yield* makeTildeProviderFixtures();

      const codexId = ProviderInstanceId.make("codex_tilde");
      const claudeId = ProviderInstanceId.make("claude_tilde");
      const configMap: ProviderInstanceConfigMap = {
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          environment: [
            {
              name: "T3_CODEX_COLLAB_SCRIPT",
              value: fixtures.codexScriptPath,
              sensitive: false,
            },
          ],
          config: makeCodexConfig({ enabled: true, binaryPath: fixtures.codexBinaryPath }),
        },
        [claudeId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          config: makeClaudeConfig({
            enabled: true,
            binaryPath: fixtures.claudeBinaryPath,
            homePath: fixtures.claudeHomePath,
          }),
        },
      };

      const { registry } = yield* makeProviderInstanceRegistry<CodexDriverEnv | ClaudeDriverEnv>({
        drivers: [CodexDriver, ClaudeDriver],
        configMap,
      });
      const codex = yield* registry.getInstance(codexId);
      const claude = yield* registry.getInstance(claudeId);
      expect(codex).toBeDefined();
      expect(claude).toBeDefined();

      const [codexSnapshot, claudeSnapshot] = yield* Effect.all(
        [codex!.snapshot.refresh, claude!.snapshot.refresh],
        { concurrency: "unbounded" },
      );
      expect(codexSnapshot).toMatchObject({ status: "ready", installed: true, version: "0.0.0" });
      expect(claudeSnapshot).toMatchObject({
        status: "ready",
        installed: true,
        version: "2.1.219",
      });
    }).pipe(Effect.provide(layerTest)),
  );

  it.live("keeps usage and uncapped efforts when the CLI rejects get_settings", () =>
    Effect.gen(function* () {
      if (yield* HostProcess.isWindows) return;

      const fixtures = yield* makeTildeProviderFixtures();
      const claudeId = ProviderInstanceId.make("claude_settings_unsupported");
      const { registry } = yield* makeProviderInstanceRegistry<ClaudeDriverEnv>({
        drivers: [ClaudeDriver],
        configMap: {
          [claudeId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            environment: [{ name: "T3_CLAUDE_SETTINGS_UNSUPPORTED", value: "1", sensitive: false }],
            config: makeClaudeConfig({
              enabled: true,
              binaryPath: fixtures.claudeBinaryPath,
              homePath: fixtures.claudeHomePath,
            }),
          },
        },
      });
      const claude = yield* registry.getInstance(claudeId);

      const snapshot = yield* claude!.snapshot.refresh;
      const effortLabels = snapshot.models.flatMap((model) =>
        (model.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
          descriptor.id === "effort" && descriptor.type === "select"
            ? descriptor.options.map((option) => option.label)
            : [],
        ),
      );
      expect(effortLabels).toContain("Max");
      expect(effortLabels.some((label) => label.includes("capped"))).toBe(false);
      expect(snapshot.auth).toMatchObject({ status: "authenticated", email: "test@example.com" });
      expect(snapshot.usageLimits?.windows[0]?.usedPercent).toBe(100);
    }).pipe(Effect.provide(layerTest)),
  );

  it.live(
    "does not report a rejected Claude subscription as authenticated after a usage refresh",
    () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;

        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixtures = yield* makeTildeProviderFixtures();
        const adapter = vi.spyOn(ClaudeAdapter, "createClaudeAdapter");
        yield* Effect.addFinalizer(() => Effect.sync(() => adapter.mockRestore()));
        const fetchUsage = vi.fn(async () => ({
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 12, resets_at: "2026-11-28T05:00:00Z" },
          },
        }));
        let email = "first@example.com";
        const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
          () =>
            ({
              initializationResult: async () => ({
                commands: [],
                account: { email, subscriptionType: "max", tokenSource: "oauth" },
              }),
              usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: fetchUsage,
            }) as unknown as ReturnType<typeof ClaudeSdk.query>,
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));

        const claudeId = ProviderInstanceId.make("claude_rejected_subscription");
        const { registry } = yield* makeProviderInstanceRegistry<ClaudeDriverEnv>({
          drivers: [ClaudeDriver],
          configMap: {
            [claudeId]: {
              driver: ClaudeDriver.driverKind,
              enabled: true,
              config: makeClaudeConfig({
                enabled: true,
                binaryPath: fixtures.claudeBinaryPath,
                homePath: fixtures.claudeHomePath,
              }),
            },
          },
        });
        const claude = (yield* registry.getInstance(claudeId))!;
        const published = yield* Queue.unbounded<ServerProvider>();
        yield* Stream.runForEach(claude.snapshot.streamChanges, (provider) =>
          Queue.offer(published, provider),
        ).pipe(Effect.forkScoped);
        const awaitPublished = (status: ServerProvider["status"]): Effect.Effect<ServerProvider> =>
          Queue.take(published).pipe(
            Effect.filterOrElse(
              (provider) => provider.status === status,
              () => awaitPublished(status),
            ),
          );
        const refresh = (claude.invalidateCaches ?? Effect.void).pipe(
          Effect.andThen(claude.snapshot.refresh),
        );
        const ready = { status: "ready", auth: { status: "authenticated" } };
        const rejected = { status: "warning", auth: { status: "unknown" }, modelsRetained: true };

        expect(yield* claude.snapshot.refresh).toMatchObject(ready);
        // The registry shows the cached status until the first check; the placeholder must not replace it.
        expect((yield* Queue.clear(published)).filter((provider) => !provider.installed)).toEqual(
          [],
        );

        const report = adapter.mock.calls.find(([input]) => input.instanceId === claudeId)?.[1]
          ?.onModelAuthentication;
        expect(report).toBeDefined();
        if (!report) return;

        // A folder with its own credentials says nothing about the saved sign-in.
        const workspace = yield* fileSystem.makeTempDirectoryScoped();
        yield* fileSystem.makeDirectory(path.join(workspace, ".claude"));
        yield* fileSystem.writeFileString(
          path.join(workspace, ".claude", "settings.json"),
          '{ "apiKeyHelper": "echo key" }',
        );
        yield* report("rejected", workspace);
        expect(yield* claude.snapshot.getSnapshot).toMatchObject(ready);

        yield* report("rejected", null);
        expect(yield* awaitPublished("warning")).toMatchObject(rejected);
        yield* report("accepted", workspace);
        fetchUsage.mockClear();
        expect(yield* refresh).toMatchObject({
          ...rejected,
          usageLimits: { windows: [expect.objectContaining({ usedPercent: 12 })] },
        });
        expect(fetchUsage).toHaveBeenCalled();
        expect(yield* claude.snapshotForCwd!(workspace)).toMatchObject(ready);

        // The rejection belongs to the account that was signed in.
        email = "second@example.com";
        expect(yield* refresh).toMatchObject(ready);
        email = "first@example.com";
        expect(yield* refresh).toMatchObject(rejected);

        yield* Queue.clear(published);
        yield* report("accepted", null);
        expect(yield* awaitPublished("ready")).toMatchObject(ready);
        expect(yield* claude.snapshot.getSnapshot).toMatchObject(ready);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "does not judge the saved sign-in when launch settings or a relative home replace it",
    () =>
      Effect.gen(function* () {
        const adapter = vi.spyOn(ClaudeAdapter, "createClaudeAdapter");
        yield* Effect.addFinalizer(() => Effect.sync(() => adapter.mockRestore()));
        const savedId = ProviderInstanceId.make("claude_saved_sign_in");
        const settingsId = ProviderInstanceId.make("claude_launch_settings");
        const relativeId = ProviderInstanceId.make("claude_relative_home");
        const entry = { driver: ClaudeDriver.driverKind, enabled: false };
        yield* makeProviderInstanceRegistry<ClaudeDriverEnv>({
          drivers: [ClaudeDriver],
          configMap: {
            [savedId]: { ...entry, config: makeClaudeConfig({ homePath: "/synthetic/claude" }) },
            [settingsId]: {
              ...entry,
              config: makeClaudeConfig({
                homePath: "/synthetic/claude",
                launchArgs: "--settings ./gateway.json",
              }),
            },
            [relativeId]: {
              ...entry,
              environment: [
                { name: "CLAUDE_CONFIG_DIR", value: "relative-home", sensitive: false },
              ],
              config: makeClaudeConfig({}),
            },
          },
        });
        const reports = (instanceId: ProviderInstanceId) =>
          adapter.mock.calls.find(([input]) => input.instanceId === instanceId)?.[1]
            ?.onModelAuthentication;

        expect(reports(savedId)).toBeDefined();
        expect(reports(settingsId)).toBeUndefined();
        expect(reports(relativeId)).toBeUndefined();
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("a Claude token's usage limit holds delegates only on that token", () =>
    Effect.gen(function* () {
      if (yield* HostProcess.isWindows) return;

      const fixtures = yield* makeTildeProviderFixtures();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const otherHomePath = yield* fs.makeTempDirectoryScoped();
      for (const [homePath, organizationUuid] of [
        [fixtures.claudeHomePath, "org-a"],
        [otherHomePath, "org-b"],
      ] as const) {
        yield* fs.writeFileString(
          path.join(homePath, ".claude.json"),
          JSON.stringify({ oauthAccount: { organizationUuid } }),
        );
      }
      const limited = ProviderInstanceId.make("token_a");
      const sameToken = ProviderInstanceId.make("token_a_again");
      const otherToken = ProviderInstanceId.make("token_b");
      const savedLogin = ProviderInstanceId.make("saved_login");
      const projectOnly = ProviderInstanceId.make("project_only");
      const settingsToken = ProviderInstanceId.make("settings_token");
      const relative = ProviderInstanceId.make("relative_token");
      const cwd = yield* fs.makeTempDirectoryScoped();
      const otherCwd = yield* fs.makeTempDirectoryScoped();
      const setWorkspaceToken = (token: string, directory = cwd, file = "launch.json") =>
        fs.writeFileString(
          path.join(directory, file),
          JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }),
        );
      yield* setWorkspaceToken("fake-token-c", otherCwd);
      const entry = (
        token = "",
        homePath = fixtures.claudeHomePath,
        launchArgs = "",
      ): ProviderInstanceConfig => ({
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        environment: [{ name: "CLAUDE_CODE_OAUTH_TOKEN", value: token, sensitive: false }],
        config: makeClaudeConfig({
          enabled: true,
          binaryPath: fixtures.claudeBinaryPath,
          homePath,
          launchArgs,
        }),
      });
      const { registry } = yield* makeProviderInstanceRegistry<ClaudeDriverEnv>({
        drivers: [ClaudeDriver],
        configMap: {
          [limited]: entry("fake-token-a"),
          [sameToken]: entry("fake-token-a", otherHomePath),
          [otherToken]: entry("fake-token-b", fixtures.claudeHomePath, "--setting-sources user"),
          [savedLogin]: entry(),
          [projectOnly]: entry(
            "fake-token-f",
            fixtures.claudeHomePath,
            "--setting-sources=project,local",
          ),
          [relative]: entry("fake-token-a", fixtures.claudeHomePath, "--settings launch.json"),
          [settingsToken]: entry(
            "fake-token-a",
            fixtures.claudeHomePath,
            `--settings '{"env":{"CLAUDE_CODE_OAUTH_TOKEN":"fake-token-c"}}'`,
          ),
        },
      });
      for (const instance of yield* registry.listInstances) yield* instance.snapshot.refresh;
      const saved = (yield* registry.getInstance(savedLogin))!;
      const reports = Layer.effect(
        ProviderRegistry.ProviderRegistry,
        Effect.map(ProviderRegistry.ProviderRegistry, (empty) =>
          ProviderRegistry.ProviderRegistry.of({
            ...empty,
            getProviders: saved.snapshot.getSnapshot.pipe(Effect.map((provider) => [provider])),
          }),
        ),
      ).pipe(Layer.provide(ProviderRegistry.layerEmpty));

      yield* Effect.gen(function* () {
        const launches = yield* DelegateLaunches.DelegateLaunches;
        const acquire = (id: ProviderInstanceId, directory = cwd) =>
          launches.acquire(id, ThreadId.make("parent"), RunAttemptId.make(id), {
            cwd: Effect.succeed(directory),
            capacity: 5,
            release: Effect.void,
          });
        const canStart = (id: ProviderInstanceId, directory = cwd) =>
          acquire(id, directory).pipe(
            Effect.flatMap((grant) => grant.valid),
            Effect.scoped,
          );
        yield* acquire(limited);
        const now = yield* DateTime.now;
        const refusal = {
          id: TurnItemId.make("weekly-limit"),
          providerThreadId: null,
          startedAt: now,
          updatedAt: now,
          status: "failed",
          failure: {
            class: "usage_limit",
            code: null,
            message: "You've hit your weekly limit",
            retryable: false,
            resetAt: DateTime.formatIso(DateTime.add(now, { days: 2 })),
          },
        } as const;
        yield* launches.observe(limited, refusal);
        // The other home's saved organization must not read as a new login for the token.
        yield* TestClock.adjust("1 second");
        yield* (yield* registry.getInstance(sameToken))!.snapshot.refresh;
        for (const id of [limited, sameToken]) {
          expect(yield* Effect.flip(acquire(id))).toMatchObject({ _tag: "DelegateQuotaExceeded" });
        }
        for (const id of [otherToken, savedLogin, settingsToken]) {
          expect(yield* canStart(id)).toBe(true);
        }
        // Only a change in the waiting delegate's own checkout should release it.
        const workspace = {
          cwd,
          timedRetries: new Map<string, number>(),
          isUsageReportCurrent: (key?: string) => Effect.succeed(key !== undefined),
        };
        yield* setWorkspaceToken("fake-token-parked");
        yield* launches.observe(
          relative,
          {
            ...refusal,
            failure: {
              ...refusal.failure,
              resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 4 })),
            },
          },
          workspace,
        );
        const parked = yield* Deferred.make<void>();
        const waiting = yield* launches
          .acquire(relative, ThreadId.make("parent"), RunAttemptId.make("parked"), {
            cwd: Effect.succeed(cwd),
            capacity: 5,
            release: Deferred.succeed(parked, undefined),
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(parked);
        expect(yield* canStart(relative, otherCwd)).toBe(true);
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* setWorkspaceToken("fake-token-b");
        expect(yield* canStart(relative, otherCwd)).toBe(true);
        expect(waiting.pollUnsafe()).toBeDefined();
        const grant = yield* Fiber.join(waiting);
        expect(yield* grant.valid).toBe(true);
        // A relative file selects B despite the process limit on A. Its refusal belongs to B.
        yield* launches.observe(relative, refusal, workspace);
        expect(yield* Effect.flip(acquire(otherToken))).toMatchObject({
          _tag: "DelegateQuotaExceeded",
        });
        yield* setWorkspaceToken("fake-token-a");
        expect(yield* Effect.flip(grant.retry)).toMatchObject({ _tag: "DelegateQuotaExceeded" });
        // Project settings override the saved login, local settings override the project,
        // and an explicit --settings token still wins over both.
        const project = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(project, ".claude"));
        yield* setWorkspaceToken("fake-token-b", project, ".claude/settings.json");
        expect(yield* Effect.flip(acquire(savedLogin, project))).toMatchObject({
          _tag: "DelegateQuotaExceeded",
        });
        expect(yield* canStart(settingsToken, project)).toBe(true);
        yield* setWorkspaceToken("fake-token-c", project, ".claude/settings.local.json");
        expect(yield* canStart(savedLogin, project)).toBe(true);
        // This instance explicitly disabled both project and local settings.
        expect(yield* Effect.flip(acquire(otherToken, project))).toMatchObject({
          _tag: "DelegateQuotaExceeded",
        });
        yield* launches.observe(savedLogin, refusal, { ...workspace, cwd: project });
        expect(yield* Effect.flip(acquire(settingsToken))).toMatchObject({
          _tag: "DelegateQuotaExceeded",
        });
        expect(yield* canStart(savedLogin)).toBe(true);
        // A nested checkout uses root-local settings only when Claude trusts their owner.
        const nested = path.join(project, "nested");
        yield* fs.makeDirectory(nested);
        yield* fs.makeDirectory(path.join(project, ".git"));
        const rootLogin = saved.usageLimitKeyForCwd!(nested);
        expect(yield* rootLogin).toBeDefined();
        expect(
          yield* rootLogin.pipe(Effect.provideService(HostProcess.UserId, -1)),
        ).toBeUndefined();
        // An explicit empty local override masks both the project and the process token.
        yield* setWorkspaceToken("", project, ".claude/settings.local.json");
        expect(yield* canStart(sameToken, project)).toBe(true);
        yield* launches.observe(sameToken, refusal, { ...workspace, cwd: project });
        expect(yield* Effect.flip(acquire(sameToken, project))).toMatchObject({
          _tag: "DelegateQuotaExceeded",
        });
        // The saved login's later probe can confirm only its own pre-restart refusal.
        yield* saved.snapshot.applyUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          complete: true,
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 100,
              resetsAt: refusal.failure.resetAt,
            },
          ],
        });
        const restored = { updatedAt: now, resetAt: refusal.failure.resetAt, model: "sonnet" };
        yield* launches.observe(savedLogin, restored);
        expect(yield* Effect.flip(acquire(savedLogin))).toMatchObject({
          _tag: "DelegateQuotaExceeded",
        });
        const setUserToken = (token: string) =>
          fs.writeFileString(
            path.join(fixtures.claudeHomePath, "settings.json"),
            JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }),
          );
        yield* setUserToken("fake-token-e");
        yield* launches.observe(savedLogin, restored);
        expect(yield* canStart(savedLogin)).toBe(true);
        yield* setUserToken("fake-token-a");
        expect(yield* Effect.flip(acquire(savedLogin))).toMatchObject({
          _tag: "DelegateQuotaExceeded",
        });
        // The same home file is excluded for this instance, so its process token stays usable.
        expect(yield* canStart(projectOnly)).toBe(true);
        // A token edited in Claude's settings while the server runs is another account.
        yield* fs.writeFileString(
          path.join(otherHomePath, "settings.json"),
          JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: "fake-token-d" } }),
        );
        const rotating = (yield* registry.getInstance(sameToken))!;
        const binary = path.join(fixtures.claudeHomePath, "..", "claude.mjs");
        yield* fs.rename(binary, binary + ".offline");
        expect((yield* rotating.snapshot.refresh).auth.status).toBe("unknown");
        yield* launches.observe(
          sameToken,
          { ...refusal, updatedAt: yield* DateTime.now },
          {
            timedRetries: new Map(),
            isUsageReportCurrent: () => Effect.succeed(false),
          },
        );
        expect(yield* canStart(sameToken)).toBe(true);
      }).pipe(
        Effect.provide(DelegateLaunches.layer.pipe(Layer.provide(reports))),
        Effect.provideService(ProviderInstanceRegistry, registry),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("scopes Claude's one-probe fallback to the logged-in organization", () =>
    Effect.gen(function* () {
      if (yield* HostProcess.isWindows) return;

      const fixtures = yield* makeTildeProviderFixtures();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const accountConfigPath = path.join(fixtures.claudeHomePath, ".claude.json");
      yield* fs.writeFileString(
        accountConfigPath,
        JSON.stringify({ oauthAccount: { organizationUuid: "org-a" } }),
      );
      const claudeId = ProviderInstanceId.make("claude_probe_recovery");
      let probeCount = 0;
      let successfulProbeCount = 0;
      let failProbe = false;
      const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
        () =>
          ({
            initializationResult: () => {
              probeCount++;
              if (failProbe) return Promise.reject(new Error("initialization failed"));
              successfulProbeCount++;
              return Promise.resolve({
                commands: [
                  {
                    name: successfulProbeCount === 1 ? "last-good" : "recovered",
                    description: "",
                    argumentHint: "",
                  },
                ],
                account: {
                  email:
                    successfulProbeCount === 1 ? "account-a@example.com" : "account-b@example.com",
                  subscriptionType: "pro",
                  tokenSource: "oauth",
                },
              });
            },
            usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({
              rate_limits_available: true,
              rate_limits: {
                five_hour: { utilization: 12, resets_at: "2026-07-18T14:39:00Z" },
              },
            }),
          }) as ReturnType<typeof ClaudeSdk.query>,
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));

      const { registry } = yield* makeProviderInstanceRegistry<ClaudeDriverEnv>({
        drivers: [ClaudeDriver],
        configMap: {
          [claudeId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: makeClaudeConfig({
              enabled: true,
              binaryPath: fixtures.claudeBinaryPath,
              homePath: fixtures.claudeHomePath,
            }),
          },
        },
      });
      const claude = yield* registry.getInstance(claudeId);
      expect(claude).toBeDefined();

      const first = yield* claude!.snapshot.refresh;
      expect(first).toMatchObject({
        status: "ready",
        auth: { status: "authenticated", email: "account-a@example.com", workspaceId: "org-a" },
        slashCommands: expect.arrayContaining([expect.objectContaining({ name: "last-good" })]),
      });
      expect(first.usageLimits?.unavailable).toBeUndefined();
      expect(probeCount).toBe(1);

      yield* TestClock.adjust("1 second");
      yield* fs.writeFileString(
        accountConfigPath,
        JSON.stringify({ oauthAccount: { organizationUuid: "org-b" } }),
      );
      yield* claude!.invalidateCaches ?? Effect.void;
      failProbe = true;
      const accountChangedFailure = yield* claude!.snapshot.refresh;

      expect(accountChangedFailure).toMatchObject({
        status: "warning",
        auth: { status: "unknown" },
        message: "Claude Agent CLI failed while checking account status.",
      });
      expect(accountChangedFailure.checkedAt).not.toBe(first.checkedAt);
      expect(accountChangedFailure.usageLimits).toBeUndefined();
      expect(accountChangedFailure.slashCommands).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "last-good" })]),
      );
      const failedProbeCount = probeCount;
      expect(failedProbeCount).toBeGreaterThan(1);

      failProbe = false;
      const recovered = yield* claude!.snapshot.refresh;
      expect(recovered).toMatchObject({
        status: "ready",
        auth: { status: "authenticated", email: "account-b@example.com", workspaceId: "org-b" },
        slashCommands: expect.arrayContaining([expect.objectContaining({ name: "recovered" })]),
      });
      expect(recovered.usageLimits?.unavailable).toBeUndefined();
      const recoveredProbeCount = probeCount;
      expect(recoveredProbeCount).toBeGreaterThan(failedProbeCount);

      yield* TestClock.adjust("1 second");
      yield* claude!.invalidateCaches ?? Effect.void;
      failProbe = true;
      const sameAccountFailure = yield* claude!.snapshot.refresh;
      expect(sameAccountFailure).toMatchObject({
        status: "ready",
        auth: { status: "authenticated", email: "account-b@example.com", workspaceId: "org-b" },
        slashCommands: expect.arrayContaining([expect.objectContaining({ name: "recovered" })]),
      });
      expect(sameAccountFailure.usageLimits?.checkedAt).toBe(recovered.usageLimits?.checkedAt);
      expect(sameAccountFailure.usageLimits?.windows).toEqual(recovered.usageLimits?.windows);
      const sameAccountFailureProbeCount = probeCount;
      expect(sameAccountFailureProbeCount).toBeGreaterThan(recoveredProbeCount);

      const repeatedFailure = yield* claude!.snapshot.refresh;
      expect(repeatedFailure).toMatchObject({
        status: "warning",
        auth: { status: "unknown" },
        message: "Claude Agent CLI failed while checking account status.",
      });
      expect(repeatedFailure.slashCommands).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "recovered" })]),
      );
      expect(probeCount).toBeGreaterThan(sameAccountFailureProbeCount);
    }).pipe(Effect.provide(layerTest)),
  );

  const redeemClaudeReset = (claim: { result: string; usageFailsAfterClaim: boolean }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixtures = yield* makeTildeProviderFixtures();
      const marker = path.join(fixtures.claudeHomePath, "redeemed");
      yield* fs.writeFileString(
        path.join(fixtures.claudeHomePath, ".credentials.json"),
        '{"claudeAiOauth":{"accessToken":"fake-token"}}',
      );
      yield* fs.writeFileString(
        path.join(fixtures.claudeHomePath, ".claude.json"),
        '{"oauthAccount":{"organizationUuid":"fake-org"}}',
      );
      const client = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.url.endsWith("/api/oauth/usage")) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                cedar_ember: {
                  eligible: true,
                  next_grant_id: "grant_a",
                  grants: [{ id: "grant_a", resets_left: 1, usable_now: true }],
                },
              }),
            );
          }
          if (request.url.endsWith("/reset_rate_limits")) {
            yield* fs.writeFileString(marker, "redeemed").pipe(Effect.orDie);
            return HttpClientResponse.fromWeb(request, Response.json({ result: claim.result }));
          }
          return HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }));
        }),
      );
      const instanceId = ProviderInstanceId.make("claude_reset");
      const { registry } = yield* makeProviderInstanceRegistry({
        drivers: [ClaudeDriver],
        configMap: {
          [instanceId]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            environment: [
              { name: "T3_CLAUDE_RESET_MARKER", value: marker, sensitive: false },
              ...(claim.usageFailsAfterClaim
                ? [{ name: "T3_CLAUDE_USAGE_FAILS_AFTER_CLAIM", value: "1", sensitive: false }]
                : []),
            ],
            config: makeClaudeConfig({
              enabled: true,
              binaryPath: fixtures.claudeBinaryPath,
              homePath: fixtures.claudeHomePath,
            }),
          },
        },
      }).pipe(Effect.provideService(HttpClient.HttpClient, client));
      const instance = yield* registry.getInstance(instanceId);
      expect(instance).toBeDefined();
      const before = yield* instance!.snapshot.refresh;
      expect(before.usageLimits?.windows[0]?.usedPercent).toBe(100);
      expect(before.usageLimits?.resetCredits?.nextCreditId).toBe("grant_a");
      const outcome = yield* instance!.consumeResetCredit!(undefined).pipe(Effect.result);
      return { outcome, after: yield* instance!.snapshot.getSnapshot };
    }).pipe(
      // macOS logins live in the Keychain, where resets are never read.
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(layerTest),
    );

  it.live.skipIf(windowsHost)("refreshes Claude usage after redeeming a reset", () =>
    Effect.gen(function* () {
      const { outcome, after } = yield* redeemClaudeReset({
        result: "reset",
        usageFailsAfterClaim: false,
      });
      expect(outcome).toMatchObject({ _tag: "Success", success: "reset" });
      expect(after.usageLimits?.windows[0]?.usedPercent).toBe(0);
    }),
  );

  const makeClaudeCacheFixture = Effect.fnUntraced(function* (
    state: "ready" | "signed-out" | "usage-failed",
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fixtures = yield* makeTildeProviderFixtures();
    const recovered = path.join(fixtures.claudeHomePath, "recovered");
    const probeLog = path.join(fixtures.claudeHomePath, "probes.log");
    const instanceId = ProviderInstanceId.make("claude_cache");
    const { registry } = yield* makeProviderInstanceRegistry({
      drivers: [ClaudeDriver],
      configMap: {
        [instanceId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          environment: [
            { name: "T3_CLAUDE_PROBE_LOG", value: probeLog, sensitive: false },
            ...(state === "ready"
              ? []
              : [
                  {
                    name:
                      state === "signed-out"
                        ? "T3_CLAUDE_LOGIN_MARKER"
                        : "T3_CLAUDE_USAGE_FAILS_UNTIL",
                    value: recovered,
                    sensitive: false,
                  },
                ]),
          ],
          config: makeClaudeConfig({
            enabled: true,
            binaryPath: fixtures.claudeBinaryPath,
            homePath: fixtures.claudeHomePath,
          }),
        },
      },
    });
    const instance = yield* registry.getInstance(instanceId);
    expect(instance).toBeDefined();
    return {
      refresh: instance!.snapshot.refresh,
      recover: fs.writeFileString(recovered, ""),
      probeLog: fs.readFileString(probeLog),
    };
  });

  for (const state of ["signed-out", "usage-failed"] as const) {
    it.effect.skipIf(windowsHost)(
      state === "signed-out"
        ? "shows Claude usage on the first refresh after signing back in"
        : "retries Claude usage on the first refresh after a failed usage read",
      () =>
        Effect.gen(function* () {
          const fixture = yield* makeClaudeCacheFixture(state);
          const before = yield* fixture.refresh;
          if (state === "signed-out") {
            expect(before.auth.status).toBe("unauthenticated");
            expect(before.usageLimits).toBeUndefined();
          } else {
            expect(before.auth.status).toBe("authenticated");
            expect(before.usageLimits?.unavailable?.reason).toBe("probeFailed");
          }

          yield* fixture.recover;
          const after = yield* fixture.refresh;
          expect(after.auth.status).toBe("authenticated");
          expect(after.usageLimits?.unavailable).toBeUndefined();
          expect(after.usageLimits?.windows.map((window) => window.id)).toEqual(["five_hour"]);
        }).pipe(Effect.provide(layerTest)),
    );
  }

  it.effect(
    "shadows instances whose driver is not registered in this build without failing boot",
    () =>
      Effect.gen(function* () {
        const codexId = ProviderInstanceId.make("codex_main");
        const ghostId = ProviderInstanceId.make("ghost_main");

        const configMap: ProviderInstanceConfigMap = {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            config: makeCodexConfig({}),
          },
          [ghostId]: {
            driver: ProviderDriverKind.make("ghostDriver"),
            displayName: "A fork-only driver we don't ship",
            enabled: false,
            config: { arbitrary: "payload", preserved: true },
          },
        };

        const { registry } = yield* makeProviderInstanceRegistry<CodexDriverEnv>({
          drivers: [CodexDriver],
          configMap,
        });

        const instances = yield* registry.listInstances;
        expect(instances).toHaveLength(1);
        expect(instances[0]!.instanceId).toBe(codexId);

        const unavailable = yield* registry.listUnavailable;
        expect(unavailable).toHaveLength(1);
        const ghost = unavailable[0]!;
        expect(ghost.instanceId).toBe(ghostId);
        expect(ghost.driver).toBe("ghostDriver");
        expect(ghost.availability).toBe("unavailable");
        expect(ghost.unavailableReason).toMatch(/ghostDriver/);
      }).pipe(Effect.provide(layerTest)),
  );
});

describe("ProviderInstanceRegistry secret environment", () => {
  const driverKind = ProviderDriverKind.make("fake");
  const instanceId = ProviderInstanceId.make("fake_main");
  const secret: SecretReference = {
    provider: SecretProviderId.make("personal"),
    reference: "op://Private/OpenAI/credential",
  };

  function setup(
    initial: Record<string, string>,
    configSchema: AnyProviderDriver["configSchema"] = Schema.Unknown,
    config: unknown = {},
  ) {
    const vault = new Map(Object.entries(initial));
    const reads: Array<ReadonlyArray<string>> = [];
    const invalidated: Array<ReadonlyArray<string>> = [];
    const created: Array<ResolvedProviderInstanceEnvironment> = [];
    const configs: Array<unknown> = [];
    const driver: AnyProviderDriver = {
      driverKind,
      metadata: { displayName: "Fake" },
      configSchema,
      defaultConfig: () => ({}),
      create: (input) =>
        Effect.sync(() => {
          created.push(input.environment);
          configs.push(input.config);
          return { instanceId: input.instanceId, enabled: input.enabled } as ProviderInstance;
        }),
    };
    const gate = Deferred.makeUnsafe<void>();
    const resolver = Layer.succeed(SecretResolver.SecretResolver, {
      label: (provider) => Effect.succeed(provider),
      read: (references) =>
        Deferred.await(gate).pipe(
          Effect.andThen(
            Effect.sync(() => {
              reads.push(references.map((reference) => reference.reference));
              return references.map((reference) => vault.get(reference.reference));
            }),
          ),
        ),
      invalidate: (references = []) =>
        Effect.sync(() => {
          invalidated.push(references.map((reference) => reference.reference));
        }),
    });
    const configMap: ProviderInstanceConfigMap = {
      [instanceId]: {
        driver: driverKind,
        config,
        environment: [
          { name: "OPENAI_API_KEY", value: secret, sensitive: true },
          { name: "BASE_URL", value: "https://example.test", sensitive: false },
        ],
      },
    };
    const makeGated = makeProviderInstanceRegistry({ drivers: [driver], configMap }).pipe(
      Effect.provide(resolver),
    );
    // Secrets are read after startup, so wait for the change that applies them.
    const make = Effect.gen(function* () {
      const built = yield* makeGated;
      const changes = yield* built.registry.subscribeChanges;
      yield* Deferred.succeed(gate, undefined);
      yield* PubSub.take(changes);
      return built;
    });
    return { vault, reads, invalidated, created, configs, configMap, make, makeGated, gate };
  }

  it.effect("starts an instance with the secret its environment points at", () => {
    const fixture = setup({ [secret.reference]: "sk-live" });
    return Effect.gen(function* () {
      const { registry } = yield* fixture.make;

      expect(yield* registry.getInstance(instanceId)).toBeDefined();
      expect(fixture.created).toEqual([
        [
          { name: "OPENAI_API_KEY", value: "sk-live", sensitive: true },
          { name: "BASE_URL", value: "https://example.test", sensitive: false },
        ],
      ]);
    });
  });

  // An empty secret must not let a driver fall back to a credential the server inherited.
  it.effect.each([
    ["missing", {}],
    ["empty", { [secret.reference]: " " }],
  ] as const)("marks an instance unavailable when its secret is %s", ([, initial]) => {
    const fixture = setup(initial);
    return Effect.gen(function* () {
      const { registry, mutator } = yield* fixture.make;
      const readsAtStartup = fixture.reads.length;

      expect(yield* registry.getInstance(instanceId)).toBeUndefined();
      expect(fixture.created).toEqual([]);
      const [unavailable] = yield* registry.listUnavailable;
      expect(unavailable?.instanceId).toBe(instanceId);
      expect(unavailable?.unavailableReason).toContain("OPENAI_API_KEY");

      // A settings save that leaves it alone does not read the vault again.
      yield* mutator.reconcile({ ...fixture.configMap });
      expect(fixture.reads).toHaveLength(readsAtStartup);
      expect(yield* registry.listUnavailable).toHaveLength(1);
    });
  });

  it.effect("re-reads secrets on reload and rebuilds only when they changed", () => {
    const fixture = setup({});
    return Effect.gen(function* () {
      const { registry, mutator } = yield* fixture.make;

      fixture.vault.set(secret.reference, "sk-live");
      yield* mutator.reloadSecrets();
      expect(fixture.invalidated).toEqual([[secret.reference]]);
      expect(yield* registry.getInstance(instanceId)).toBeDefined();
      expect(yield* registry.listUnavailable).toEqual([]);

      yield* mutator.reloadSecrets(instanceId);
      expect(fixture.created).toHaveLength(1);

      fixture.vault.set(secret.reference, "sk-rotated");
      yield* mutator.reloadSecrets(instanceId);
      expect(fixture.created.map((environment) => environment[0]?.value)).toEqual([
        "sk-live",
        "sk-rotated",
      ]);
    });
  });

  it.effect("reads a config field typed SettingsSecretValue and rebuilds when it rotates", () => {
    const apiKey: SecretReference = { ...secret, reference: "op://Private/Gateway/key" };
    const fixture = setup(
      { [secret.reference]: "sk-live", [apiKey.reference]: "gw-live" },
      Schema.Struct({ apiKey: SettingsSecretValue, model: Schema.String }),
      { apiKey, model: "m" },
    );
    return Effect.gen(function* () {
      const { mutator } = yield* fixture.make;
      expect(fixture.reads.at(-1)).toEqual([secret.reference, apiKey.reference]);

      fixture.vault.set(apiKey.reference, "gw-rotated");
      yield* mutator.reloadSecrets();
      expect(fixture.configs).toEqual([
        { apiKey: "gw-live", model: "m" },
        { apiKey: "gw-rotated", model: "m" },
      ]);
    });
  });

  it.effect("keeps a working instance live when a reload cannot read its secret", () => {
    const fixture = setup({ [secret.reference]: "sk-live" });
    return Effect.gen(function* () {
      const { registry, mutator } = yield* fixture.make;

      fixture.vault.delete(secret.reference);
      yield* mutator.reloadSecrets();

      expect(yield* registry.getInstance(instanceId)).toBeDefined();
      expect(yield* registry.listUnavailable).toEqual([]);
      expect(fixture.created).toHaveLength(1);
    });
  });

  it.effect("starts without waiting for secrets to be read", () => {
    const fixture = setup({ [secret.reference]: "sk-live" });
    return Effect.gen(function* () {
      const { registry } = yield* fixture.makeGated;
      const changes = yield* registry.subscribeChanges;

      expect(yield* registry.getInstance(instanceId)).toBeUndefined();
      const [pending] = yield* registry.listUnavailable;
      expect(pending?.unavailableReason).toBe("Reading secrets…");

      yield* Deferred.succeed(fixture.gate, undefined);
      yield* PubSub.take(changes);
      expect(yield* registry.getInstance(instanceId)).toBeDefined();
      expect(yield* registry.listUnavailable).toEqual([]);
    });
  });
});
