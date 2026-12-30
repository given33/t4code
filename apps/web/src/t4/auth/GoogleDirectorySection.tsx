import { directoryMachine } from "@t3tools/client-runtime/t4/google-directory";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react";
import { RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

import { GoogleIcon } from "~/components/Icons";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { requestConfirmDialog } from "~/confirmDialog";
import type { EnvironmentPresentation } from "~/state/environments";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import { useEnvironmentScope } from "~/state/session";
import { resolveGoogleDirectory } from "./googleDirectory";

const directory = resolveGoogleDirectory();
type Props = {
  primary: EnvironmentPresentation | null;
  onPair: (value: AddEnvironmentPrefill) => void;
};

export function GoogleDirectorySection(props: Props) {
  return directory ? <DirectoryRows {...props} store={directory} /> : null;
}

function DirectoryRows({
  primary,
  onPair,
  store,
}: Props & { store: NonNullable<typeof directory> }) {
  const gt = useGT();
  const { busy, email, machines, error } = useSyncExternalStore(store.subscribe, store.snapshot);
  const canPublish = useEnvironmentScope(
    primary?.environmentId ?? null,
    AuthEnvironmentMaintainScope,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening the directory pulls external Google Drive changes from other devices.
  useEffect(() => {
    void store.dispatch("refresh");
    const refreshOnReturn = () => {
      if (
        document.visibilityState === "visible" &&
        (store.snapshot().email || store.snapshot().error === "sync")
      )
        void store.dispatch("refresh");
    };
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => document.removeEventListener("visibilitychange", refreshOnReturn);
  }, [store]);

  const current =
    primary && canPublish
      ? directoryMachine({
          environmentId: primary.environmentId,
          label: primary.label,
          addresses:
            primary.serverConfig?.directEndpoints?.map((endpoint) => endpoint.httpBaseUrl) ?? [],
        })
      : null;
  const saved = machines.find((machine) => machine.environmentId === primary?.environmentId);
  const changes =
    current &&
    (current.label !== saved?.label || current.addresses.join() !== saved.addresses.join());
  const problem =
    error === "sync"
      ? gt`Could not sync devices with Google Drive. Try again.`
      : error === "auth"
        ? gt`Google sign-in failed. Try again.`
        : error === "expired"
          ? gt`Sign in again to refresh your devices.`
          : null;

  return (
    <SettingsSection title={gt`Google devices`}>
      <SettingsRow
        title={email ?? gt`Find my devices`}
        status={problem && <span className="text-destructive">{problem}</span>}
        control={
          <div className="flex items-center gap-1.5">
            {busy ? <Spinner size="xs" /> : null}
            {email ? (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={gt`Refresh devices`}
                  disabled={busy}
                  onClick={() => void store.dispatch("refresh")}
                >
                  <RefreshCwIcon className="size-3.5" />
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void store.dispatch("signOut")}
                >{gt`Sign out`}</Button>
              </>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void store.dispatch(error === "sync" ? "refresh" : "signIn")}
              >
                {error === "sync" ? (
                  <RefreshCwIcon className="size-4" />
                ) : (
                  <GoogleIcon className="size-4" />
                )}
                {error === "sync" ? gt`Retry` : gt`Sign in with Google`}
              </Button>
            )}
          </div>
        }
      />
      {email && !error && primary && canPublish && (!current || changes) ? (
        <SettingsRow
          title={primary.label}
          status={
            current
              ? current.addresses.join(", ")
              : gt`Turn on network access or Tailscale HTTPS to add this computer.`
          }
          control={
            current && (
              <Button
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={async () => {
                  if (
                    await requestConfirmDialog(
                      gt`Save the name, ID and direct addresses of ${{ device: current.label }} in your private Google Drive app data? New devices still need to pair.`,
                    )
                  ) {
                    if (store.snapshot().email === email)
                      await store.dispatch({ publish: current, email });
                  }
                }}
              >
                {saved ? gt`Update addresses` : gt`Add this computer`}
              </Button>
            )
          }
        />
      ) : null}
      {machines.map((machine) => (
        <SettingsRow
          key={machine.environmentId}
          title={machine.label}
          status={machine.environmentId === primary?.environmentId ? gt`This computer` : undefined}
          control={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {machine.environmentId !== primary?.environmentId &&
                machine.addresses.map((host) => (
                  <Button
                    key={host}
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    title={host}
                    onClick={() =>
                      onPair({ environmentId: machine.environmentId, label: machine.label, host })
                    }
                  >
                    <span className="max-w-52 truncate">{host}</span>
                  </Button>
                ))}
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                aria-label={gt`Remove ${{ device: machine.label }} from Google devices`}
                onClick={async () => {
                  if (
                    await requestConfirmDialog(
                      gt`Remove ${{ device: machine.label }} from Google devices? Existing connections will stay paired.`,
                      { variant: "destructive" },
                    )
                  ) {
                    if (email && store.snapshot().email === email)
                      await store.dispatch({ remove: machine.environmentId, email });
                  }
                }}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            </div>
          }
        />
      ))}
      {email && !busy && !error && machines.length === 0 && !canPublish ? (
        <SettingsRow title={gt`No devices in this Google account yet`} />
      ) : null}
    </SettingsSection>
  );
}
