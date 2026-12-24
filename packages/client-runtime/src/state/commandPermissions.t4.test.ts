import { requestGuarded, runStreamGuarded } from "../rpc/client.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { RpcSession } from "../rpc/session.ts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { AuthAccessReadScope, AuthAccessWriteScope, AuthEnvironmentMaintainScope, AuthOrchestrationOperateScope, AuthTerminalOperateScope, AuthOrchestrationReadScope, AuthPreviewOperateScope, AuthProvidersManageScope, AuthSettingsWriteScope, AuthSourceControlWriteScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { ThreadId, EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { createCommandPermissions } from "./commandPermissions.ts";
import { createEnvironmentRpcCommand, runAtomCommand } from "./runtime.ts";
import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import {
  createPeerLinkEnvironmentAtoms,
  createThreadHandoffEnvironmentAtoms,
} from "./peerLinks.ts";

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));
const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, string>>(AsyncResult.initial()),
);
const env = EnvironmentId.make("target");
const other = EnvironmentId.make("other");
const grant = (allowed: boolean): AuthSessionState => ({
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: allowed ? [AuthOrchestrationOperateScope] : [],
  permissions: allowed ? [AuthOrchestrationOperateScope] : [],
});
const runtime = Atom.runtime(
  Layer.succeed(EnvironmentRegistry, {
    run: (_id: EnvironmentId, effect: Effect.Effect<unknown>) => effect,
  } as unknown as EnvironmentRegistry["Service"]),
);
const permissions = createCommandPermissions(runtime, WS_METHODS.scheduledTasksDelete);
const setup = Effect.gen(function* () {
  const registry = AtomRegistry.make();
  registry.mount(sessions(env));
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  return registry;
});

describe("command permissions", () => {
  it.effect("requires the destination preview grant to close a browser tab", () =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const close = createCommandPermissions(runtime, WS_METHODS.previewClose);
      registry.set(sessions(env), AsyncResult.success(grant(true)));
      expect(registry.get(close.permissionAtom(env))).toBe(false);
      expect((yield* close.authorize(registry, env).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
      registry.set(
        sessions(env),
        AsyncResult.success({
          ...grant(false),
          scopes: [AuthPreviewOperateScope],
          permissions: [AuthPreviewOperateScope],
        }),
      );
      expect(registry.get(close.permissionAtom(env))).toBe(true);
      yield* close.authorize(registry, env);
      registry.set(sessions(other), AsyncResult.success(grant(false)));
      expect(registry.get(close.permissionAtom(other))).toBe(false);
      expect((yield* close.authorize(registry, other).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
    }),
  );

  it.effect("requires the destination provider grant to remove an incomplete connection", () =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const remove = createCommandPermissions(runtime, WS_METHODS.providerAuthRemoveMethod);
      registry.set(sessions(env), AsyncResult.success(grant(true)));
      expect(registry.get(remove.permissionAtom(env))).toBe(false);
      expect((yield* remove.authorize(registry, env).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
      registry.set(
        sessions(env),
        AsyncResult.success({
          ...grant(false),
          scopes: [AuthProvidersManageScope],
          permissions: [AuthProvidersManageScope],
        }),
      );
      expect(registry.get(remove.permissionAtom(env))).toBe(true);
      yield* remove.authorize(registry, env);
      registry.set(sessions(other), AsyncResult.success(grant(false)));
      expect(registry.get(remove.permissionAtom(other))).toBe(false);
    }),
  );

  it.effect.each([WS_METHODS.serverCheckOtlpEndpoint, WS_METHODS.serverCheckSecretSource])(
    "requires the destination settings grant for %s",
    (method) =>
      Effect.gen(function* () {
        const registry = yield* setup;
        const check = createCommandPermissions(runtime, method);
        registry.set(sessions(env), AsyncResult.success(grant(true)));
        expect(registry.get(check.permissionAtom(env))).toBe(false);
        registry.set(
          sessions(env),
          AsyncResult.success({
            ...grant(false),
            scopes: [AuthSettingsWriteScope],
            permissions: [AuthSettingsWriteScope],
          }),
        );
        expect(registry.get(check.permissionAtom(env))).toBe(true);
        yield* check.authorize(registry, env);
      }),
  );

  it.effect("requires the destination settings grant to connect or bind an issue tracker", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const registry = yield* setup;
        const connect = createCommandPermissions(runtime, WS_METHODS.issueTrackersConnect);
        const bind = createCommandPermissions(runtime, WS_METHODS.issueTrackersBindProject);
        registry.set(sessions(env), AsyncResult.success(grant(true)));
        expect(registry.get(connect.permissionAtom(env))).toBe(false);
        expect(registry.get(bind.permissionAtom(env))).toBe(false);
        registry.set(
          sessions(env),
          AsyncResult.success({
            ...grant(false),
            scopes: [AuthSettingsWriteScope],
            permissions: [AuthSettingsWriteScope],
          }),
        );
        expect(registry.get(connect.permissionAtom(env))).toBe(true);
        expect(registry.get(bind.permissionAtom(env))).toBe(true);
        yield* connect.authorize(registry, env);
        yield* bind.authorize(registry, env);
      }),
    ),
  );

  it("rechecks permission after waiting in a serial command lane", async () => {
    const registry = AtomRegistry.make();
    const unmount = registry.mount(sessions(env));
    registry.set(sessions(env), AsyncResult.success(grant(true)));
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const command = createEnvironmentRpcCommand(runtime, {
      label: "test.delete",
      tag: WS_METHODS.scheduledTasksDelete,
      concurrency: { mode: "serial", key: () => "target" },
      execute: () =>
        Effect.promise(async () => {
          calls++;
          started();
          await gate;
          return { id: ScheduledTaskId.make("task") };
        }),
    });
    const target = { environmentId: env, input: { id: ScheduledTaskId.make("task") } };
    try {
      const quiet = { reportFailure: false, reportDefect: false };
      const first = runAtomCommand(registry, command, target, quiet);
      await entered;
      const second = runAtomCommand(registry, command, target, quiet);
      registry.set(sessions(env), AsyncResult.success(grant(false)));
      release();
      expect((await first)._tag).toBe("Success");
      expect((await second)._tag).toBe("Failure");
      expect(calls).toBe(1);
    } finally {
      unmount();
      registry.dispose();
    }
  });
});

it.effect("requires access management to answer a link request or manage Tailscale devices", () =>
  Effect.gen(function* () {
    const registry = yield* setup;
    const commands = [
      WS_METHODS.peerLinksAnswerRequest,
      WS_METHODS.tailnetDevicesList,
      WS_METHODS.tailnetDevicesBlock,
      WS_METHODS.tailnetDevicesUnblock,
    ].map((method) => createCommandPermissions(runtime, method));
    registry.set(sessions(env), AsyncResult.success(grant(true)));
    for (const command of commands) {
      expect(registry.get(command.permissionAtom(env))).toBe(false);
      expect((yield* command.authorize(registry, env).pipe(Effect.flip)).requiredPermission).toBe(
        AuthAccessWriteScope,
      );
    }
    registry.set(
      sessions(env),
      AsyncResult.success({
        ...grant(false),
        scopes: [AuthAccessWriteScope],
        permissions: [AuthAccessWriteScope],
      }),
    );
    for (const command of commands) {
      expect(registry.get(command.permissionAtom(env))).toBe(true);
      yield* command.authorize(registry, env);
    }
  }),
);

it.effect.each([
  WS_METHODS.agentFeedbackAnswerRequest,
  WS_METHODS.threadHandoffStart,
  WS_METHODS.threadHandoffCancel,
  WS_METHODS.threadHandoffAdopt,
] as const)("requires thread operation for %s", (tag) =>
  Effect.gen(function* () {
    const registry = yield* setup;
    registry.set(sessions(env), AsyncResult.success(grant(false)));
    const answer = createCommandPermissions(runtime, tag);
    expect(registry.get(answer.permissionAtom(env))).toBe(false);
    expect((yield* answer.authorize(registry, env).pipe(Effect.flip)).requiredPermission).toBe(
      AuthOrchestrationOperateScope,
    );
    registry.set(sessions(env), AsyncResult.success(grant(true)));
    expect(registry.get(answer.permissionAtom(env))).toBe(true);
    yield* answer.authorize(registry, env);
  }),
);

it.live("auto-adopts on target once a mid-turn pending handoff transitions to departed", () =>
  Effect.gen(function* () {
    const registry = yield* setup;
    const sourceEnv = env;
    const targetEnv = other;
    const sourceThread = ThreadId.make("thread:source");
    const targetThread = ThreadId.make("thread:import:target");
    registry.set(sessions(sourceEnv), AsyncResult.success(grant(true)));
    registry.set(sessions(targetEnv), AsyncResult.success(grant(true)));

    const adopted: Array<{ environmentId: EnvironmentId; threadId: ThreadId }> = [];
    const adoptDone = yield* Deferred.make<void>();
    const makeSupervisor = (envId: EnvironmentId) =>
      Effect.gen(function* () {
        const session = {
          client: {
            [WS_METHODS.threadHandoffStart]: () =>
              Effect.succeed({
                state: "pending" as const,
                handoffId: "h-midturn",
                environmentId: targetEnv,
                label: "Target",
              }),
            [WS_METHODS.threadHandoffAdopt]: (input: { readonly threadId: ThreadId }) =>
              Effect.sync(() => {
                adopted.push({ environmentId: envId, threadId: input.threadId });
              }).pipe(Effect.andThen(Deferred.succeed(adoptDone, undefined)), Effect.as({})),
          },
        } as unknown as RpcSession;
        return {
          target: { environmentId: envId, label: envId },
          state: yield* SubscriptionRef.make({
            ...AVAILABLE_CONNECTION_STATE,
            phase: "connected" as const,
          }),
          session: yield* SubscriptionRef.make(Option.some(session)),
        } as unknown as EnvironmentSupervisor["Service"];
      });
    const supervisors = new Map([
      [sourceEnv, yield* makeSupervisor(sourceEnv)],
      [targetEnv, yield* makeSupervisor(targetEnv)],
    ]);
    const envRuntime = Atom.runtime(
      Layer.succeed(EnvironmentRegistry, {
        run: (envId: EnvironmentId, effect: Effect.Effect<unknown>) =>
          Effect.provideService(effect, EnvironmentSupervisor, supervisors.get(envId)!),
      } as unknown as EnvironmentRegistry["Service"]),
    );
    const handoffAtom = Atom.make<
      | {
          readonly state: "pending";
          readonly handoffId: string;
          readonly environmentId: EnvironmentId;
          readonly label: string;
        }
      | {
          readonly state: "departed";
          readonly handoffId: string;
          readonly environmentId: EnvironmentId;
          readonly label: string;
          readonly threadId: ThreadId;
        }
      | null
    >(null);
    const handoffs = createThreadHandoffEnvironmentAtoms(envRuntime, {
      threadHandoffAtom: () => handoffAtom,
    });

    const started = yield* handoffs.start.run(registry, {
      environmentId: sourceEnv,
      input: { threadId: sourceThread, environmentId: targetEnv },
    });
    expect(started.state).toBe("pending");
    expect(adopted).toEqual([]);

    registry.set(handoffAtom, {
      state: "pending",
      handoffId: "h-midturn",
      environmentId: targetEnv,
      label: "Target",
    });
    expect(adopted).toEqual([]);

    registry.set(handoffAtom, {
      state: "departed",
      handoffId: "h-midturn",
      environmentId: targetEnv,
      label: "Target",
      threadId: targetThread,
    });
    yield* Deferred.await(adoptDone);
    expect(adopted).toEqual([{ environmentId: targetEnv, threadId: targetThread }]);
  }).pipe(Effect.scoped),
);
