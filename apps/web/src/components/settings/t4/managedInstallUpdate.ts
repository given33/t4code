import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceConfig, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT, useMessages } from "gt-react";
import type { Dispatch, RefObject, SetStateAction } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { serverEnvironment } from "../../../state/server";
import { readEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { readCodexSetupMode } from "@t3tools/client-runtime/provider-instance-settings";

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

/** Managed Antigravity / Codex installs update through the installer rather than an update command. */
export function usesManagedInstallUpdate(
  liveProvider: ServerProvider | undefined,
  instance: Pick<ProviderInstanceConfig, "driver" | "config">,
  readOnly: boolean,
): boolean {
  return (
    !readOnly &&
    liveProvider?.enabled === true &&
    liveProvider.setup?.canInstall === true &&
    liveProvider.versionAdvisory?.status === "behind_latest" &&
    ((instance.driver === "antigravity" && !configuredBinaryPath(instance.config)) ||
      (instance.driver === "codex" && readCodexSetupMode(instance.config) === "managed"))
  );
}

export function useManagedInstallUpdate(
  environmentId: EnvironmentId,
  updatingInstanceIdsRef: RefObject<Set<ProviderInstanceId>>,
  setUpdatingProviderInstanceIds: Dispatch<SetStateAction<ReadonlySet<ProviderInstanceId>>>,
) {
  const gt = useGT();
  const m = useMessages();
  const startProviderInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
  });
  return useStableCallback(async (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (updatingInstanceIdsRef.current.has(instanceId)) return;
    updatingInstanceIdsRef.current.add(instanceId);
    setUpdatingProviderInstanceIds((previous) => new Set(previous).add(instanceId));

    const result = await startProviderInstall({ environmentId, input: { instanceId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update ${{ provider: PROVIDER_DISPLAY_NAMES[driver] ?? driver }}`,
          description:
            error instanceof Error
              ? (errorDisplayMessage(error, m) ?? error.message)
              : gt`The provider update could not be started.`,
        }),
      );
    }
    updatingInstanceIdsRef.current.delete(instanceId);
    setUpdatingProviderInstanceIds((previous) => {
      if (!previous.has(instanceId)) return previous;
      const next = new Set(previous);
      next.delete(instanceId);
      return next;
    });
  });
}
