import { useAtomValue } from "@effect/atom-react";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import * as Option from "effect/Option";

import { useEnvironments } from "../../../state/environments";
import { relayEnvironmentDiscovery } from "../../../state/relay";

/** Shows a relay environment under its renamed label, as saved on this device or reported by the host. */
export function useRelayEnvironmentDisplayLabel() {
  const { environments } = useEnvironments();
  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);
  const savedLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  return (environment: RelayClientEnvironmentRecord): RelayClientEnvironmentRecord => ({
    ...environment,
    label:
      savedLabelById.get(environment.environmentId) ??
      Option.getOrNull(
        discovery.environments.get(environment.environmentId)?.status ?? Option.none(),
      )?.descriptor?.label ??
      environment.label,
  });
}
