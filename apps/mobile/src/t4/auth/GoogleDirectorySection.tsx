import { useAtomSet } from "@effect/atom-react";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Fragment, useCallback, useState, useSyncExternalStore } from "react";
import { AppState, View } from "react-native";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { AppText } from "../../components/ui/AppText";
import { linkedEnvironmentPrefillAtom } from "../../features/connection/linkedEnvironmentPrefill";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { mobileDirectory } from "./googleDirectory";

type Props = { inSettings?: boolean; inset?: boolean };
export function GoogleDirectorySection(props: Props) {
  return mobileDirectory ? <DirectoryRows {...props} store={mobileDirectory} /> : null;
}

function DirectoryRows({
  store,
  inSettings,
  inset,
}: Props & { store: NonNullable<typeof mobileDirectory> }) {
  const gt = useGT();
  const navigation = useNavigation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const setPrefill = useAtomSet(linkedEnvironmentPrefillAtom);
  const { busy, email, machines, error } = useSyncExternalStore(store.subscribe, store.snapshot);
  useFocusEffect(
    useCallback(() => {
      void store.dispatch("refresh");
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active" && (store.snapshot().email || store.snapshot().error === "sync"))
          void store.dispatch("refresh");
      });
      return () => subscription.remove();
    }, [store]),
  );
  const problem =
    error === "sync"
      ? gt`Could not sync devices with Google Drive. Try again.`
      : error === "auth"
        ? gt`Google sign-in failed. Try again.`
        : error === "expired"
          ? gt`Sign in again to refresh your devices.`
          : undefined;
  return (
    <View className={inset ? "px-4" : undefined}>
      <SettingsSection title={gt`Google devices`} separated>
        {email ? (
          <>
            <ListActionRow
              label={email}
              detail={gt`Refresh`}
              loading={busy}
              problem={problem}
              onPress={() => void store.dispatch("refresh")}
            />
            {!busy && !error && machines.length === 0 ? (
              <AppText className="px-4 py-3 text-sm text-foreground-muted">{gt`No devices in this Google account yet`}</AppText>
            ) : null}
            {machines.map((machine) => (
              <Fragment key={machine.environmentId}>
                <ListActionRow
                  label={machine.label}
                  disabled={busy}
                  detail={expanded === machine.environmentId ? gt`Hide` : gt`Connect`}
                  onPress={() =>
                    setExpanded(expanded === machine.environmentId ? null : machine.environmentId)
                  }
                />
                {expanded === machine.environmentId ? (
                  <>
                    {machine.addresses.map((host) => (
                      <ListActionRow
                        key={host}
                        label={host}
                        tone="primary"
                        disabled={busy}
                        onPress={() => {
                          setPrefill({
                            environmentId: machine.environmentId,
                            label: machine.label,
                            host,
                            fromDirectory: true,
                          });
                          if (inSettings)
                            navigation.navigate("SettingsEnvironmentNew", {
                              linked: machine.environmentId,
                            });
                          else
                            navigation.navigate("ConnectionsNew", {
                              linked: machine.environmentId,
                            });
                        }}
                      />
                    ))}
                    <ListActionRow
                      label={gt`Remove from Google devices`}
                      tone="danger"
                      disabled={busy}
                      onPress={() => {
                        void Dialog.confirm({
                          title: gt`Remove ${{ device: machine.label }} from Google devices?`,
                          message: gt`Existing connections will stay paired.`,
                          confirmText: gt`Remove`,
                          destructive: true,
                          onConfirm: () => {
                            if (store.snapshot().email === email)
                              void store.dispatch({ remove: machine.environmentId, email });
                          },
                        });
                      }}
                    />
                  </>
                ) : null}
              </Fragment>
            ))}
            <ListActionRow
              label={gt`Sign out`}
              disabled={busy}
              onPress={() => {
                setExpanded(null);
                void store.dispatch("signOut");
              }}
            />
          </>
        ) : (
          <ListActionRow
            label={error === "sync" ? gt`Retry` : gt`Sign in with Google`}
            tone="primary"
            loading={busy}
            problem={problem}
            onPress={() => void store.dispatch(error === "sync" ? "refresh" : "signIn")}
          />
        )}
      </SettingsSection>
    </View>
  );
}
