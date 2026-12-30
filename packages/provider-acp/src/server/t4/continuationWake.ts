import type { BackgroundWorkReport } from "@t3tools/provider-core/server/notification";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as Semaphore from "effect/Semaphore";
import type * as Acp from "effect-acp/compat";

interface ContinuationState {
  continuationPermit: Semaphore.Semaphore;
  continuationGeneration: Ref.Ref<number>;
  continuationRequested: Ref.Ref<false | "worker" | "provider">;
  activeContinuationEndedAwaitedIds: Ref.Ref<ReadonlySet<string>>;
  unassignedEndedDetachedAwaitedIds: Ref.Ref<ReadonlySet<string>>;
  wakeBuffer: Ref.Ref<Array<Acp.SessionNotification>>;
  wakeReports: Ref.Ref<{
    readonly reports: ReadonlyMap<string, BackgroundWorkReport>;
    readonly offered: ReadonlySet<string>;
  }>;
  continuationClosed: Ref.Ref<boolean>;
  stoppedRunQuarantine: Ref.Ref<boolean>;
  activeTurn: Effect.Effect<unknown>;
  activeSessionId: Ref.Ref<string | null>;
  followsAgentWorkState: () => boolean;
  postSettleContinuationEnabled: () => boolean;
  isOfferEvidence: (update: Acp.SessionNotification) => boolean;
  hasRunningDetachedOutlivingCommands: (
    id: string,
    options: { excludeHoldExpired: true },
  ) => Effect.Effect<boolean>;
  reconcileDetachedAwaitedTasks: (id: string, owned: ReadonlySet<string>) => Effect.Effect<void>;
  refreshSettledGoal: (id: string, options: { allowBufferedWake: true }) => Effect.Effect<void>;
  offerContinuationRun: (id: string) => Effect.Effect<boolean>;
}

// Retire only the offered slice under the permit. A new offer must acquire it again.
export function makeContinuationRetirement(state: ContinuationState) {
  return (sessionId: string, generation: number, offeredWakeCount: number) =>
    Effect.fn("AcpAdapter.onContinuationEndedWithoutStarting")(function* () {
      const outcome = yield* state.continuationPermit.withPermit(
        Effect.gen(function* () {
          if ((yield* Ref.get(state.continuationGeneration)) !== generation) {
            return { shouldReoffer: false, ownedEndedIds: new Set<string>() } as const;
          }
          yield* Ref.set(state.continuationRequested, false);
          const ownedEndedIds = yield* Ref.getAndSet(
            state.activeContinuationEndedAwaitedIds,
            new Set(),
          );
          const remaining = yield* Ref.modify(state.wakeBuffer, (current) => {
            const rest = current.slice(offeredWakeCount);
            return [rest, rest] as const;
          });
          yield* Ref.update(state.wakeReports, ({ reports, offered }) => ({
            reports: new Map([...reports].filter(([key]) => !offered.has(key))),
            offered: new Set<string>(),
          }));
          if (
            (yield* Ref.get(state.continuationClosed)) ||
            (yield* Ref.get(state.stoppedRunQuarantine)) ||
            (yield* state.activeTurn) !== null ||
            remaining.length === 0
          ) {
            return { shouldReoffer: false, ownedEndedIds } as const;
          }
          let shouldReoffer = state.followsAgentWorkState();
          if (!shouldReoffer) {
            const reofferSessionId = yield* Ref.get(state.activeSessionId);
            const hasRunningBackground =
              reofferSessionId === null
                ? false
                : yield* state.hasRunningDetachedOutlivingCommands(reofferSessionId, {
                    excludeHoldExpired: true,
                  });
            shouldReoffer =
              state.postSettleContinuationEnabled() &&
              !hasRunningBackground &&
              remaining.some(state.isOfferEvidence);
          }
          if (shouldReoffer && ownedEndedIds.size > 0) {
            yield* Ref.update(
              state.unassignedEndedDetachedAwaitedIds,
              (current) => new Set([...current, ...ownedEndedIds]),
            );
            return { shouldReoffer: true, ownedEndedIds: new Set<string>() } as const;
          }
          return { shouldReoffer, ownedEndedIds } as const;
        }),
      );
      if (!outcome.shouldReoffer && !(yield* Ref.get(state.stoppedRunQuarantine))) {
        yield* state.reconcileDetachedAwaitedTasks(sessionId, outcome.ownedEndedIds);
        yield* state.refreshSettledGoal(sessionId, { allowBufferedWake: true });
      }
      if (outcome.shouldReoffer) {
        const nextSessionId = yield* Ref.get(state.activeSessionId);
        if (nextSessionId !== null) {
          yield* state.offerContinuationRun(nextSessionId);
        }
      }
    });
}
