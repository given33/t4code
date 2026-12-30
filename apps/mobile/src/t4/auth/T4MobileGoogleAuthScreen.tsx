import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage, findErrorTraceId } from "@t3tools/client-runtime/errors";
import {
  hostRequestObservedLabel,
  verifiedHostRequestCode,
  type HostRequestDecision,
} from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { probeRelayAuthConfig, relaySessions } from "@t3tools/client-runtime/t4/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayClientEnvironmentRecord, RelayHostRequest } from "@t3tools/contracts/relay";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import type { T4RelayAuthSessionRecord } from "@t3tools/shared/t4RelayAuth";
import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation } from "@react-navigation/native";
import * as Option from "effect/Option";
import * as Updates from "expo-updates";
import { msg, T, useGT, useMessages } from "gt-react-native";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Alert, Image, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListDivider } from "../../components/ui/ListDivider";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView as ScrollView,
  ScreenScrollViewSurface,
} from "../../components/ui/ScreenScrollView";
import { cloudAccountService } from "../../features/cloud/cloudAccountService";
import {
  decideManagedRelayHostRequestCommand,
  deregisterManagedRelayEnvironmentCommand,
  useManagedRelayEnvironments,
  useManagedRelayHostRequests,
} from "../../features/cloud/managedRelayState";
import { resolveCloudPublicConfig } from "../../features/cloud/publicConfig";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { useNowMinuteMs } from "../../lib/clock";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { relativeTime } from "../../lib/time";
import { useEnvironments } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  readMobileCustomRelayUrlOverride,
  startMobileGoogleSignInFlow,
  writeMobileCachedRelayAuthMode,
  writeMobileCustomRelayUrlOverride,
} from "./mobileAuthStorage";
import { getActiveMobileRelayAuthRuntime } from "./mobileRelayRuntime";

function formatRelayHost(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function linkedAtLabel(value: string, locale: string, resolve: MessageResolver): string {
  const linkedAt = new Date(value);
  return Number.isNaN(linkedAt.getTime())
    ? resolve(msg("Link date unavailable"))
    : resolve(
        msg`Linked ${{ date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(linkedAt) }}`,
      );
}

function endpointLabel(
  environment: RelayClientEnvironmentRecord,
  resolve: MessageResolver,
): string {
  return environment.endpoint.providerKind === "cloudflare_tunnel"
    ? resolve(msg("Managed tunnel"))
    : resolve(msg("Activity publishing only"));
}

function confirmDeregister(
  resolveGlobalMessage: MessageResolver,
  displayLabel: string,
  onConfirm: () => void,
) {
  const title = resolveGlobalMessage(msg("Deregister server?"));
  const message = resolveGlobalMessage(
    msg`“${{ environment: displayLabel }}” will be removed from this account. ${{ product: "T4 Connect" }} access will be revoked, any managed tunnel will be removed, and a host space will become available. Local connections on your devices are not changed.`,
  );
  Dialog.confirm({
    title,
    message,
    confirmText: resolveGlobalMessage(msg("Deregister")),
    destructive: true,
    onConfirm,
  });
}

function sessionDeviceSymbol(
  item: T4RelayAuthSessionRecord,
): "iphone" | "ipad" | "laptopcomputer" | "globe" {
  const hint = `${item.deviceLabel ?? ""} ${item.clientId}`.toLowerCase();
  if (hint.includes("ipad") || hint.includes("tablet")) return "ipad";
  if (
    hint.includes("iphone") ||
    hint.includes("ios") ||
    hint.includes("android") ||
    hint.includes("mobile")
  ) {
    return "iphone";
  }
  if (
    hint.includes("desktop") ||
    hint.includes("mac") ||
    hint.includes("win") ||
    hint.includes("linux")
  ) {
    return "laptopcomputer";
  }
  return "globe";
}

function formatSessionTimestamp(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function AccountAvatar(props: {
  readonly picture: string | null | undefined;
  readonly initials: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <View className="size-14 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-card p-[2px]">
      {props.picture && !imageFailed ? (
        <Image
          source={{ uri: props.picture }}
          onError={() => setImageFailed(true)}
          className="size-full rounded-full bg-subtle"
        />
      ) : (
        <View className="size-full items-center justify-center rounded-full bg-update">
          <Text className="font-t3-bold text-lg text-update-foreground">{props.initials}</Text>
        </View>
      )}
    </View>
  );
}

function RowIconTile(props: {
  readonly icon: "server.rack" | "iphone" | "ipad" | "laptopcomputer" | "globe";
  readonly online?: boolean;
}) {
  return (
    <View className="relative size-9 shrink-0">
      <View className="size-9 items-center justify-center rounded-[10px] border border-border-subtle bg-card border-continuous">
        <SymbolView
          name={props.icon}
          size={17}
          tintColorClassName="accent-icon"
          type="monochrome"
          weight="medium"
        />
      </View>
      {props.online ? (
        <View className="absolute -right-[2px] -bottom-[2px] size-[11px] items-center justify-center rounded-full bg-grouped-card">
          <View className="size-[7px] rounded-full bg-adaptive-emerald-600-400" />
        </View>
      ) : null}
    </View>
  );
}

function T4HostRequestsSection() {
  const gt = useGT();
  const m = useMessages();
  const now = useNowMinuteMs();
  const requests = useManagedRelayHostRequests();
  const decide = useAtomCommand(decideManagedRelayHostRequestCommand, { reportFailure: false });
  const [pendingId, setPendingId] = useState<string | null>(null);

  const list = requests.data ?? [];
  if (list.length === 0 && !requests.error) return null;

  const run = async (request: RelayHostRequest, decision: HostRequestDecision) => {
    if (!requests.accountId || pendingId) return;
    setPendingId(request.requestId);
    const result = await decide({ accountId: requests.accountId, request, decision });
    setPendingId(null);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    Dialog.alert(
      decision === "approve" ? gt`Could not add machine` : gt`Could not reject machine`,
      cause instanceof Error
        ? (errorDisplayMessage(cause, m) ?? cause.message)
        : gt`Try again in a moment.`,
    );
  };

  return (
    <ListSection title={gt`Machines waiting to join`}>
      {requests.error ? (
        <View className="flex-row items-center gap-3 px-4 py-3.5">
          <Text className="min-w-0 flex-1 text-sm text-danger-foreground">{requests.error}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={requests.refresh}
            className="shrink-0 rounded-lg px-2.5 py-1.5 active:opacity-60"
          >
            <Text className="font-t3-medium text-sm text-primary-text">{gt`Retry`}</Text>
          </Pressable>
        </View>
      ) : null}
      {list.map((request, index) => {
        const code = verifiedHostRequestCode(request);
        const observed = hostRequestObservedLabel(request);
        const { hostName, platform, arch, version } = request.reported;
        const busy = pendingId !== null;
        return (
          <Fragment key={request.requestId}>
            {index > 0 || requests.error ? <ListDivider /> : null}
            <View collapsable={false} className="gap-1.5 px-4 py-3.5">
              <Text className="font-t3-medium text-[15px] text-foreground" numberOfLines={1}>
                {hostName}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {gt`Reported: ${{ platform }} ${{ arch }}, ${{ product: "T4 Code" }} ${{ version }}`}
              </Text>
              {observed ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`Seen from ${{ observed }}`}
                </Text>
              ) : null}
              <Text className="text-xs text-foreground-muted">
                {gt`Requested ${{ time: relativeTime(request.createdAt, now, m) }}`}
              </Text>
              {code ? (
                <>
                  <Text
                    selectable
                    className="pt-1 font-mono text-base font-semibold text-foreground"
                  >
                    {code}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {request.status === "pending" ? (
                      <T>Add it only if the machine shows this code.</T>
                    ) : (
                      <T>Waiting for the machine to connect</T>
                    )}
                  </Text>
                </>
              ) : (
                <Text className="pt-1 text-xs text-danger-foreground">
                  <T>This request's key does not match. Reject it.</T>
                </Text>
              )}
              <View className="flex-row items-center justify-end gap-3 pt-1">
                {pendingId === request.requestId ? (
                  <AppActivityIndicator size="small" />
                ) : (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => void run(request, "reject")}
                      className="min-h-[36px] items-center justify-center rounded-lg px-3 active:opacity-60 disabled:opacity-50"
                    >
                      <Text className="font-t3-medium text-sm text-foreground-muted">
                        {gt`Reject`}
                      </Text>
                    </Pressable>
                    {request.status === "pending" && code ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => void run(request, "approve")}
                        className="min-h-[36px] items-center justify-center rounded-lg bg-primary px-3.5 active:opacity-75 disabled:opacity-50"
                      >
                        <Text className="font-t3-medium text-sm text-primary-foreground">
                          {gt`Add machine`}
                        </Text>
                      </Pressable>
                    ) : null}
                  </>
                )}
              </View>
            </View>
          </Fragment>
        );
      })}
    </ListSection>
  );
}

export function T4MobileGoogleAuthScreen() {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const runtime = getActiveMobileRelayAuthRuntime();
  const activeRelayUrl = resolveCloudPublicConfig().relay.url;
  const relayHost = formatRelayHost(activeRelayUrl);

  const snapshot = useSyncExternalStore(
    useCallback(
      (listener) => (runtime ? runtime.authClient.subscribe(listener) : () => undefined),
      [runtime],
    ),
    () => (runtime ? runtime.authClient.getSnapshot() : null),
  );
  const [signingIn, setSigningIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const account = snapshot?.status === "signed-in" ? snapshot.user?.id : null;
  const sessionStore = useMemo(
    () => relaySessions(runtime && account ? runtime.authClient : null),
    [runtime, account],
  );
  const {
    items: sessions,
    error: sessionError,
    loading: loadingSessions,
    revokingId,
  } = useSyncExternalStore(sessionStore.subscribe, sessionStore.snapshot);

  const [relayDraft, setRelayDraft] = useState(
    () => readMobileCustomRelayUrlOverride() ?? activeRelayUrl ?? "",
  );
  const [relayEditorOpen, setRelayEditorOpen] = useState(false);
  const [savingRelay, setSavingRelay] = useState(false);
  const [relayMessage, setRelayMessage] = useState<string | null>(null);

  const environmentsState = useManagedRelayEnvironments();
  const { environments: savedEnvironments, presentationById } = useEnvironments();
  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);
  const hostRequests = useManagedRelayHostRequests();
  const deregisterEnvironment = useAtomCommand(deregisterManagedRelayEnvironmentCommand, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });
  const [deregisteringEnvironmentId, setDeregisteringEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const mutationPendingRef = useRef(false);
  const [removedEnvironments, setRemovedEnvironments] = useState<{
    readonly accountId: string | null;
    readonly linkedAtById: ReadonlyMap<EnvironmentId, string>;
  }>({ accountId: null, linkedAtById: new Map() });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh relay sessions on account changes.
  useEffect(() => {
    void sessionStore.refresh();
  }, [sessionStore]);

  const handleSignIn = async () => {
    if (!runtime) return;
    setSigningIn(true);
    setAuthError(null);
    try {
      const outcome = await startMobileGoogleSignInFlow(runtime.authClient);
      if (!outcome.ok) {
        setAuthError(outcome.message);
      }
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : gt`Google sign-in failed.`);
    }
    setSigningIn(false);
  };

  const handleSignOut = async () => {
    if (!runtime) return;
    cloudAccountService.confirmExplicitSignOut();
    setSigningOut(true);
    await runtime.relayClerk.signOut().finally(() => setSigningOut(false));
    navigation.goBack();
  };

  const handleDeregister = async (environment: RelayClientEnvironmentRecord) => {
    const accountId = environmentsState.accountId;
    if (!accountId || mutationPendingRef.current) return;

    mutationPendingRef.current = true;
    setDeregisteringEnvironmentId(environment.environmentId);
    const result = await deregisterEnvironment({
      accountId,
      environmentId: environment.environmentId,
      linkedAt: environment.linkedAt,
    });
    mutationPendingRef.current = false;
    setDeregisteringEnvironmentId(null);

    if (result._tag === "Success") {
      setRemovedEnvironments((current) => {
        const linkedAtById = new Map(current.accountId === accountId ? current.linkedAtById : []);
        linkedAtById.set(environment.environmentId, environment.linkedAt);
        return { accountId, linkedAtById };
      });
      environmentsState.refresh();
      void refreshRelayEnvironments();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;

    const cause = squashAtomCommandFailure(result);
    const message =
      cause instanceof Error
        ? (errorDisplayMessage(cause, m) ?? cause.message)
        : gt`Could not deregister the server.`;
    const traceId = findErrorTraceId(cause);
    Dialog.alert(
      gt`Could not deregister server`,
      traceId
        ? gt`${{ message }}

Trace ID: ${{ traceId }}`
        : message,
      traceId
        ? [
            {
              text: gt`Copy trace ID`,
              onPress: () => copyTextWithHaptic(traceId, { target: "connection-trace-id" }),
            },
            { text: gt`OK`, style: "cancel" },
          ]
        : undefined,
    );
  };

  const saveCustomRelay = async (clearOverride: boolean) => {
    if (clearOverride) {
      await writeMobileCustomRelayUrlOverride(null);
    } else {
      const normalized = normalizeSecureRelayUrl(relayDraft);
      if (!normalized) {
        setRelayMessage(gt`Enter a valid HTTPS relay URL.`);
        return;
      }
      const probe = await probeRelayAuthConfig(normalized);
      if (!probe.ok) {
        setRelayMessage(gt`Could not reach relay auth config at ${{ url: normalized }}.`);
        return;
      }
      if (probe.mode !== "relay-google") {
        setRelayMessage(
          gt`This address does not offer Google sign-in. Check the Relay URL or reset it to the default.`,
        );
        return;
      }
      await writeMobileCachedRelayAuthMode(normalized, probe.mode);
      await writeMobileCustomRelayUrlOverride(normalized);
    }
    try {
      await Updates.reloadAsync();
    } catch {
      Alert.alert(
        gt`Relay URL saved`,
        gt`Fully close and reopen T4 Code to apply the new relay configuration.`,
      );
    }
  };

  const handleSaveCustomRelay = (clearOverride: boolean) => {
    setSavingRelay(true);
    setRelayMessage(null);
    return saveCustomRelay(clearOverride).finally(() => setSavingRelay(false));
  };

  const isSignedIn = snapshot?.status === "signed-in" && snapshot.user !== null;
  const visibleSessions = isSignedIn ? sessions : [];
  const savedLabelById = new Map(
    savedEnvironments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const resolveDisplayLabel = (environment: RelayClientEnvironmentRecord) =>
    savedLabelById.get(environment.environmentId) ??
    Option.getOrNull(discovery.environments.get(environment.environmentId)?.status ?? Option.none())
      ?.descriptor?.label ??
    environment.label;
  const removedEnvironmentLinkedAt =
    removedEnvironments.accountId === environmentsState.accountId
      ? removedEnvironments.linkedAtById
      : new Map<EnvironmentId, string>();
  const environments = (environmentsState.data ?? []).filter(
    (environment) =>
      removedEnvironmentLinkedAt.get(environment.environmentId) !== environment.linkedAt,
  );
  const isInitialEnvironmentsLoad =
    !environmentsState.accountId || (environmentsState.data === null && !environmentsState.error);
  const errorTraceId = environmentsState.errorTraceId;
  const environmentMenuActions = [
    {
      id: "deregister",
      title: gt`Deregister`,
      image: "trash",
      attributes: { destructive: true },
    },
  ] satisfies MenuAction[];

  const displayName = isSignedIn
    ? snapshot.user.name || snapshot.user.email || gt`Signed in`
    : gt`Sign in with Google`;
  const initials = displayName.slice(0, 2).toUpperCase();

  const hasCustomRelayOverride = Boolean(readMobileCustomRelayUrlOverride());

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`T4 Connect`}
        onClose={() => navigation.goBack()}
        refresh={
          isSignedIn
            ? {
                accessibilityLabel: gt`Refresh`,
                disabled: environmentsState.isPending && environmentsState.data !== null,
                onPress: () => {
                  environmentsState.refresh();
                  hostRequests.refresh();
                  void sessionStore.refresh();
                },
              }
            : undefined
        }
        hideBottomBorder
      />
      <ScreenScrollViewSurface value="bg-sheet">
        <ScreenContent>
          <ScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            refreshControl={
              isSignedIn ? (
                <RefreshControl
                  refreshing={environmentsState.isPending && environmentsState.data !== null}
                  onRefresh={() => {
                    environmentsState.refresh();
                    hostRequests.refresh();
                    void sessionStore.refresh();
                  }}
                />
              ) : undefined
            }
            contentContainerStyle={{
              gap: 20,
              paddingHorizontal: 16,
              paddingTop: 10,
              paddingBottom: Math.max(insets.bottom, 20) + 28,
            }}
          >
            {isSignedIn ? (
              <>
                <ListSection>
                  <View className="flex-row items-center gap-3.5 px-4 py-3.5">
                    <AccountAvatar picture={snapshot.user.picture} initials={initials} />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text
                        className="font-t3-semibold text-[17px] leading-[22px] tracking-tight text-foreground"
                        numberOfLines={1}
                      >
                        {displayName}
                      </Text>
                      {snapshot.user.email && snapshot.user.email !== displayName ? (
                        <Text
                          className="text-[13px] leading-[18px] text-foreground-muted"
                          numberOfLines={1}
                        >
                          {snapshot.user.email}
                        </Text>
                      ) : null}
                      {relayHost ? (
                        <View className="mt-0.5 flex-row items-center gap-1.5">
                          <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                          <Text
                            className="font-t3-medium text-xs text-foreground-tertiary"
                            numberOfLines={1}
                          >
                            {relayHost}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  </View>
                </ListSection>

                <T4HostRequestsSection />

                <ListSection
                  title={gt`Registered servers`}
                  trailing={
                    environments.length > 0 ? (
                      <Text
                        textRole="footnote"
                        className="pr-2 font-t3-medium text-foreground-tertiary"
                      >
                        {String(environments.length)}
                      </Text>
                    ) : null
                  }
                  footer={gt`Connections on this device are managed in Settings.`}
                >
                  {environmentsState.error ? (
                    <View className="gap-2 px-4 py-4">
                      <Text className="font-t3-medium text-sm text-foreground">
                        {gt`Could not load ${{ product: "T4 Connect" }} environments`}
                      </Text>
                      <Text className="text-xs leading-normal text-foreground-muted">
                        {environmentsState.error}
                      </Text>
                      {errorTraceId ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            copyTextWithHaptic(errorTraceId, { target: "connection-trace-id" })
                          }
                          className="self-start pt-1 active:opacity-60"
                        >
                          <Text className="font-t3-medium text-xs text-primary-text">
                            {gt`Copy trace ID`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : isInitialEnvironmentsLoad ? (
                    <View className="flex-row items-center gap-3 px-4 py-4">
                      <AppActivityIndicator size="small" />
                      <Text className="text-sm text-foreground-muted">
                        <T>Loading environments</T>
                      </Text>
                    </View>
                  ) : environments.length > 0 ? (
                    environments.map((environment, index) => {
                      const displayLabel = resolveDisplayLabel(environment);
                      const isOnline =
                        presentationById.get(environment.environmentId)?.connection.phase ===
                        "connected";
                      return (
                        <Fragment key={environment.environmentId}>
                          {index > 0 ? (
                            <ListDivider inset="none" className="mr-4 ml-[66px]" />
                          ) : null}
                          <View className="flex-row items-center gap-3.5 px-4 py-3">
                            <RowIconTile icon="server.rack" online={isOnline} />
                            <View className="min-w-0 flex-1 gap-0.5">
                              <Text
                                className="font-t3-medium text-[15px] text-foreground"
                                numberOfLines={1}
                              >
                                {displayLabel}
                              </Text>
                              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                                {`${linkedAtLabel(environment.linkedAt, locale, m)} / ${endpointLabel(environment, m)}`}
                              </Text>
                            </View>
                            {deregisteringEnvironmentId === environment.environmentId ? (
                              <AppActivityIndicator size="small" />
                            ) : (
                              <View
                                pointerEvents={
                                  deregisteringEnvironmentId === null ? "auto" : "none"
                                }
                              >
                                <Menu
                                  actions={environmentMenuActions}
                                  isAnchoredToRight
                                  onPressAction={() =>
                                    confirmDeregister(
                                      m,
                                      displayLabel,
                                      () => void handleDeregister(environment),
                                    )
                                  }
                                >
                                  <Pressable
                                    accessibilityLabel={gt`Actions for ${{ environment: displayLabel }}`}
                                    accessibilityRole="button"
                                    disabled={deregisteringEnvironmentId !== null}
                                    className="size-8 items-center justify-center rounded-full active:opacity-60 disabled:opacity-50"
                                  >
                                    <SymbolView
                                      name="ellipsis"
                                      size={16}
                                      tintColorClassName="accent-icon-muted"
                                      type="monochrome"
                                    />
                                  </Pressable>
                                </Menu>
                              </View>
                            )}
                          </View>
                        </Fragment>
                      );
                    })
                  ) : (
                    <View className="gap-1 px-4 py-4">
                      <Text className="font-t3-medium text-sm text-foreground">
                        {gt`No servers registered`}
                      </Text>
                      <Text className="text-xs leading-normal text-foreground-muted">
                        {gt`Link a server from its local Settings to reach it through ${{ product: "T4 Connect" }}.`}
                      </Text>
                    </View>
                  )}
                </ListSection>

                {visibleSessions.length > 0 || sessionError ? (
                  <ListSection
                    title={gt`Active sessions`}
                    trailing={
                      <Text
                        textRole="footnote"
                        className="pr-2 font-t3-medium text-foreground-tertiary"
                      >
                        {sessionError ? null : String(visibleSessions.length)}
                      </Text>
                    }
                  >
                    {sessionError ? (
                      <View className="flex-row items-center gap-3 px-4 py-3">
                        <Text className="min-w-0 flex-1 text-sm text-danger-foreground">
                          {sessionError === "revoke"
                            ? gt`Could not confirm revocation. Refresh the session list.`
                            : gt`Could not refresh sessions. Try again.`}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          disabled={loadingSessions}
                          onPress={() => void sessionStore.refresh()}
                        >
                          <Text className="font-t3-medium text-sm text-primary-text">{gt`Retry`}</Text>
                        </Pressable>
                      </View>
                    ) : null}
                    {visibleSessions.map((item, index) => (
                      <Fragment key={item.id}>
                        {index > 0 ? <ListDivider inset="none" className="mr-4 ml-[66px]" /> : null}
                        <View className="flex-row items-center gap-3.5 px-4 py-3">
                          <RowIconTile icon={sessionDeviceSymbol(item)} online={item.current} />
                          <View className="min-w-0 flex-1 gap-0.5">
                            <View className="flex-row items-center gap-1.5">
                              <Text
                                className="shrink font-t3-medium text-[15px] text-foreground"
                                numberOfLines={1}
                              >
                                {item.deviceLabel || item.clientId}
                              </Text>
                              {item.current ? (
                                <View className="shrink-0 rounded-full bg-update px-2 py-0.5">
                                  <Text className="font-t3-semibold text-[11px] text-update-foreground">
                                    {gt`This device`}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                              {formatSessionTimestamp(item.lastUsedAt, locale)}
                            </Text>
                          </View>
                          {!item.current ? (
                            <Pressable
                              accessibilityRole="button"
                              disabled={loadingSessions}
                              onPress={() => void sessionStore.refresh(item.id)}
                              className="min-h-[34px] shrink-0 items-center justify-center rounded-lg px-2.5 active:opacity-60 disabled:opacity-50"
                            >
                              <Text className="font-t3-medium text-sm text-danger-foreground">
                                {revokingId === item.id ? gt`Revoking…` : gt`Revoke`}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </Fragment>
                    ))}
                  </ListSection>
                ) : null}
              </>
            ) : (
              <View className="items-center px-2 pt-4 pb-1">
                <View className="size-[72px] items-center justify-center rounded-[22px] border border-border-subtle bg-grouped-card border-continuous">
                  <SymbolView
                    name="person.crop.circle"
                    size={34}
                    tintColorClassName="accent-foreground"
                    type="monochrome"
                    weight="medium"
                  />
                </View>
                <Text className="mt-4 text-center font-t3-bold text-[22px] leading-7 tracking-tight text-foreground">
                  {gt`Sign in with Google`}
                </Text>
                <Text className="mt-1.5 max-w-[320px] text-center text-sm leading-relaxed text-foreground-muted">
                  {gt`Authenticate with your self-hosted T4 Relay using Google OAuth. Sessions stay signed in automatically across app restarts.`}
                </Text>
                {relayHost ? (
                  <View className="mt-3 flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-grouped-card px-3 py-1">
                    <View className="size-1.5 rounded-full bg-adaptive-emerald-600-400" />
                    <Text className="font-t3-medium text-xs text-foreground-muted">
                      {relayHost}
                    </Text>
                  </View>
                ) : null}
                {authError ? (
                  <Text className="mt-3 text-center text-xs text-danger-foreground">
                    {authError}
                  </Text>
                ) : null}
                <View className="mt-5 w-full">
                  <Button
                    label={signingIn ? gt`Signing in…` : gt`Continue with Google`}
                    tone="contrast"
                    disabled={signingIn || !runtime}
                    onPress={() => void handleSignIn()}
                    fullWidth
                  />
                </View>
              </View>
            )}

            <ListSection
              footer={
                relayEditorOpen
                  ? gt`Enter your self-hosted T4 Relay URL. Authentication mode is detected automatically.`
                  : undefined
              }
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => setRelayEditorOpen((open) => !open)}
                className="flex-row items-center gap-3.5 px-4 py-3 active:opacity-70"
              >
                <RowIconTile icon="globe" />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="font-t3-medium text-[15px] text-foreground" numberOfLines={1}>
                    {gt`Relay server URL`}
                  </Text>
                  {relayHost ? (
                    <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                      {relayHost}
                    </Text>
                  ) : null}
                </View>
                <SymbolView
                  name={relayEditorOpen ? "chevron.up" : "chevron.down"}
                  size={12}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                  weight="semibold"
                />
              </Pressable>
              {relayEditorOpen ? (
                <>
                  <ListDivider inset="none" className="mr-4 ml-[66px]" />
                  <View className="gap-3 px-4 py-3.5">
                    <TextInput
                      value={relayDraft}
                      onChangeText={(text) => {
                        setRelayDraft(text);
                        setRelayMessage(null);
                      }}
                      placeholder="https://relay.example.com"
                      placeholderTextColorClassName="accent-placeholder"
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      editable={!savingRelay}
                      className="min-h-[42px] rounded-xl border border-input-border bg-input px-3.5 py-2 text-[15px] text-foreground"
                    />
                    {relayMessage ? (
                      <Text className="text-xs text-danger-foreground">{relayMessage}</Text>
                    ) : null}
                    <View className="flex-row items-center gap-2">
                      <View className="flex-1">
                        <Button
                          label={savingRelay ? gt`Checking…` : gt`Save relay URL`}
                          tone="contrast"
                          size="compact"
                          disabled={savingRelay}
                          onPress={() => void handleSaveCustomRelay(false)}
                          fullWidth
                        />
                      </View>
                      {hasCustomRelayOverride ? (
                        <Button
                          label={gt`Reset`}
                          tone="text"
                          size="compact"
                          disabled={savingRelay}
                          onPress={() => void handleSaveCustomRelay(true)}
                        />
                      ) : null}
                    </View>
                  </View>
                </>
              ) : null}
            </ListSection>

            {isSignedIn ? (
              <ListSection>
                <Pressable
                  accessibilityRole="button"
                  disabled={signingOut}
                  onPress={() => void handleSignOut()}
                  className="min-h-[50px] flex-row items-center justify-center gap-2 px-4 active:opacity-60 disabled:opacity-50"
                >
                  {signingOut ? (
                    <AppActivityIndicator size="small" />
                  ) : (
                    <Text className="font-t3-medium text-base text-danger-foreground">
                      {gt`Sign out`}
                    </Text>
                  )}
                </Pressable>
              </ListSection>
            ) : null}
          </ScrollView>
        </ScreenContent>
      </ScreenScrollViewSurface>
    </View>
  );
}
