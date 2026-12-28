import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadFamily,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { PrimaryConnectionTarget } from "../connection/model.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentShellState } from "./shell.ts";
import { v2Now, v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { createEnvironmentThreadShellAtoms } from "./threadShell.ts";

const environmentId = EnvironmentId.make("environment-v2");
const remoteEnvironmentId = EnvironmentId.make("remote-environment-v2");

function makeHarness(environmentIds: ReadonlyArray<EnvironmentId> = [environmentId]) {
  const snapshotAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<OrchestrationV2ShellSnapshot | null>(v2ShellSnapshot),
  );
  const connectionPhaseAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<EnvironmentConnectionPhase | undefined>("connected"),
  );
  const shellStateAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<Pick<EnvironmentShellState, "status" | "removedAt">>({
      status: "live",
      removedAt: new Map(),
    }),
  );
  const familyAtom = Atom.family((_key: string) =>
    Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(AsyncResult.initial()),
  );
  const threadFamilyAtom = (familyEnvironmentId: EnvironmentId, threadId: ThreadId) =>
    familyAtom(JSON.stringify([familyEnvironmentId, threadId]));
  const threadGroupsEnabledAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(true));
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map(
      environmentIds.map((id) => [
        id,
        {
          target: new PrimaryConnectionTarget({
            environmentId: id,
            label: "Environment",
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  });
  const connectedEnvironmentIdsAtom = Atom.make(environmentIds);
  return {
    connectedEnvironmentIdsAtom,
    registry: AtomRegistry.make(),
    snapshotAtom,
    threads: createEnvironmentThreadShellAtoms({
      connectedEnvironmentIdsAtom,
      catalogValueAtom,
      connectionPhaseAtom,
      snapshotAtom,
      shellStateAtom,
      threadFamilyAtom,
      hiddenThreadTagsAtom: () => Atom.make(null),
      threadGroupsEnabledAtom,
    }),
  };
}

describe("v2 thread shell lists (T4)", () => {
  it("keeps the quiet navigation shell list stable through streaming ticks and hides subagents", () => {
    const harness = makeHarness();
    const runId = RunId.make("streaming-nav-run");
    const running: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      latestRunId: runId,
      activeRunId: runId,
      status: "running",
      itemCount: 1,
      visibleItemCount: 1,
    };
    const subagent: OrchestrationV2ThreadShell = {
      ...running,
      id: ThreadId.make("nav-subagent"),
      lineage: {
        ...running.lineage,
        parentThreadId: running.id,
        relationshipToParent: "subagent",
      },
    };
    const setThreads = (threads: ReadonlyArray<OrchestrationV2ThreadShell>, sequence: number) =>
      harness.registry.set(harness.snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        snapshotSequence: sequence,
        threads,
      });
    setThreads([running, subagent], 1);
    const navAtom = harness.threads.quietNavigationThreadShellsAtom;
    const dispose = harness.registry.mount(navAtom);
    try {
      const first = harness.registry.get(navAtom);
      expect(first.map((t) => t.id)).toEqual([running.id]);
      expect(isThreadWorking(first[0]!)).toBe(true);

      setThreads(
        [
          { ...running, updatedAt: DateTime.add(v2Now, { seconds: 1 }), itemCount: 5 },
          { ...subagent, updatedAt: DateTime.add(v2Now, { seconds: 1 }), itemCount: 9 },
        ],
        2,
      );
      expect(harness.registry.get(navAtom)).toBe(first);

      setThreads([{ ...running, activeRunId: null, status: "completed", itemCount: 5 }], 3);
      const afterComplete = harness.registry.get(navAtom);
      expect(afterComplete).not.toBe(first);
      expect(isThreadWorking(afterComplete[0]!)).toBe(false);
    } finally {
      dispose();
      harness.registry.dispose();
    }
  });

  it("propagates remoteWorking across multi-hop cross-environment delegation chains without looping on cycles", () => {
    const thirdEnvironmentId = EnvironmentId.make("third-environment-v2");
    const harness = makeHarness([environmentId, remoteEnvironmentId, thirdEnvironmentId]);
    const threadA: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: ThreadId.make("thread-a"),
      activeRunId: null,
      status: "completed",
    };
    const threadB: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: ThreadId.make("thread-b"),
      activeRunId: null,
      status: "completed",
      delegatedFrom: { environmentId, threadId: threadA.id, title: "A" },
    };
    const threadC: OrchestrationV2ThreadShell = {
      ...v2ThreadShell,
      id: ThreadId.make("thread-c"),
      latestRunId: RunId.make("run-c"),
      activeRunId: RunId.make("run-c"),
      status: "running",
      delegatedFrom: { environmentId: remoteEnvironmentId, threadId: threadB.id, title: "B" },
    };
    const setEnv = (envId: EnvironmentId, threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
      harness.registry.set(harness.snapshotAtom(envId), {
        ...v2ShellSnapshot,
        threads,
      });
    setEnv(environmentId, [threadA]);
    setEnv(remoteEnvironmentId, [threadB]);
    setEnv(thirdEnvironmentId, [threadC]);

    const navAtom = harness.threads.quietNavigationThreadShellsAtom;
    const dispose = harness.registry.mount(navAtom);
    try {
      const visible = harness.registry.get(navAtom);
      expect(visible.map((t) => t.id)).toEqual([threadA.id]);
      expect(visible[0]?.remoteWorking).toBe(true);
      expect(isThreadWorking(visible[0]!)).toBe(true);

      setEnv(thirdEnvironmentId, [{ ...threadC, activeRunId: null, status: "completed" }]);
      expect(harness.registry.get(navAtom)[0]?.remoteWorking).toBe(false);

      const cycleA: OrchestrationV2ThreadShell = {
        ...threadA,
        delegatedFrom: { environmentId: remoteEnvironmentId, threadId: threadB.id, title: "B" },
      };
      setEnv(environmentId, [cycleA]);
      setEnv(thirdEnvironmentId, [threadC]);
      expect(
        harness.registry.get(
          harness.threads.threadShellAtom({ environmentId, threadId: threadA.id }),
        )?.remoteWorking,
      ).toBe(true);
    } finally {
      dispose();
      harness.registry.dispose();
    }
  });
});
