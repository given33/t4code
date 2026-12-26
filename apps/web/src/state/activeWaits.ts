import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { T4ActiveWait } from "@t3tools/contracts/t4/activeWait";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createActiveWaitsEnvironmentAtoms,
  EMPTY_ACTIVE_WAITS,
  EMPTY_THREAD_WAITS_MAP,
  type ThreadActiveWaitsMap,
} from "@t3tools/client-runtime/t4/active-waits";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export const activeWaitsEnvironment = createActiveWaitsEnvironmentAtoms(connectionAtomRuntime);

const environmentActiveWaitsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ThreadActiveWaitsMap => {
    const config = get(environmentServerConfigsAtom).get(environmentId);
    if (config?.environment.capabilities.activeWaits !== true) return EMPTY_THREAD_WAITS_MAP;
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    if (connection?.phase !== "connected") return EMPTY_THREAD_WAITS_MAP;
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationReadScope,
      )
    ) {
      return EMPTY_THREAD_WAITS_MAP;
    }
    return AsyncResult.getOrElse(
      get(activeWaitsEnvironment.subscribe({ environmentId, input: undefined })),
      () => EMPTY_THREAD_WAITS_MAP,
    );
  }).pipe(Atom.withLabel(`web:active-waits:${environmentId}`)),
);

/** One thread's active waits; the array keeps its identity until that thread's waits change. */
export const threadActiveWaitsAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4ActiveWait> => {
    if (ref === null) return EMPTY_ACTIVE_WAITS;
    return (
      get(environmentActiveWaitsAtom(ref.environmentId)).get(ref.threadId) ?? EMPTY_ACTIVE_WAITS
    );
  }).pipe(Atom.withLabel(`web:thread-active-waits:${scopedKey}`));
});
