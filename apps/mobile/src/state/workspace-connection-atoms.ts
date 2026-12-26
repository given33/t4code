import type { EnvironmentPresentation, NetworkStatus } from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createEnvironmentSummaryAtoms } from "@t3tools/client-runtime/state/presentation";
import * as Atom from "effect/reactivity/Atom";

import { projectWorkspaceConnectionState } from "./workspaceModel";

export function createWorkspaceConnectionAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly networkStatusValueAtom: Atom.Atom<NetworkStatus>;
  readonly presentationAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentPresentation | null>;
}) {
  const { environmentsAtom } = createEnvironmentSummaryAtoms(input);
  const leftOutEnvironmentIdsAtom = Atom.make((get) => {
    const active = get(environmentsAtom).filter((environment) => environment.isEnabled);
    const hasAlternative = active.some(
      (environment) =>
        environment.isExpectedOffline !== true &&
        (environment.connectionState === "connected" ||
          environment.connectionState === "connecting" ||
          environment.connectionState === "reconnecting"),
    );
    return new Set(
      hasAlternative
        ? active
            .filter((environment) => environment.isExpectedOffline === true)
            .map((environment) => environment.environmentId)
        : [],
    );
  }).pipe(Atom.withLabel("mobile:left-out-environment-ids"));
  const isReadyAtom = input.catalogValueAtom.pipe(Atom.map((catalog) => catalog.isReady));
  const stateAtom = Atom.make((get) =>
    projectWorkspaceConnectionState({
      isReady: get(isReadyAtom),
      networkStatus: get(input.networkStatusValueAtom),
      environments: get(environmentsAtom),
    }),
  ).pipe(Atom.withLabel("mobile:workspace-connection-state"));
  return { environmentsAtom, stateAtom, isReadyAtom, leftOutEnvironmentIdsAtom };
}
