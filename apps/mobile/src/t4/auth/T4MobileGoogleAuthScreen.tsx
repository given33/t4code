import { probeRelayAuthConfig, type T4RelayAuthSnapshot } from "@t3tools/client-runtime/t4/auth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import type { T4RelayAuthSessionRecord } from "@t3tools/shared/t4RelayAuth";
import { useNavigation } from "@react-navigation/native";
import * as Updates from "expo-updates";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Alert, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cloudAccountService } from "../../features/cloud/cloudAccountService";
import { resolveCloudPublicConfig } from "../../features/cloud/publicConfig";
import { T3ConnectProfilePage } from "../../features/cloud/T3ConnectProfilePage";
import {
  readMobileCustomRelayUrlOverride,
  startMobileGoogleSignInFlow,
  writeMobileCachedRelayAuthMode,
  writeMobileCustomRelayUrlOverride,
} from "./mobileAuthStorage";
import { getActiveMobileRelayAuthRuntime } from "./mobileRelayRuntime";

export function T4MobileGoogleAuthScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const runtime = getActiveMobileRelayAuthRuntime();
  const activeRelayUrl = resolveCloudPublicConfig().relay.url;

  const [snapshot, setSnapshot] = useState<T4RelayAuthSnapshot | null>(() =>
    runtime ? runtime.authClient.getSnapshot() : null,
  );
  const [signingIn, setSigningIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ReadonlyArray<T4RelayAuthSessionRecord>>([]);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [relayDraft, setRelayDraft] = useState(
    () => readMobileCustomRelayUrlOverride() ?? activeRelayUrl ?? "",
  );
  const [savingRelay, setSavingRelay] = useState(false);
  const [relayMessage, setRelayMessage] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes mobile auth screen to the active RelayAuthClient snapshot
  useEffect(() => {
    if (!runtime) return;
    setSnapshot(runtime.authClient.getSnapshot());
    return runtime.authClient.subscribe(setSnapshot);
  }, [runtime]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches active device sessions when signed in
  useEffect(() => {
    if (!runtime || snapshot?.status !== "signed-in") {
      setSessions([]);
      return;
    }
    let cancelled = false;
    void runtime.authClient
      .listSessions()
      .then((list) => {
        if (!cancelled) setSessions(list);
      })
      .catch(() => {
        if (!cancelled) setSessions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [runtime, snapshot?.status]);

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
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (!runtime) return;
    setSigningOut(true);
    try {
      cloudAccountService.confirmExplicitSignOut();
      await runtime.relayClerk.signOut();
      navigation.goBack();
    } finally {
      setSigningOut(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    if (!runtime) return;
    setRevokingId(sessionId);
    try {
      const ok = await runtime.authClient.revokeSession(sessionId);
      if (ok) {
        setSessions((current) => current.filter((item) => item.id !== sessionId));
      }
    } finally {
      setRevokingId(null);
    }
  };

  const handleSaveCustomRelay = async (clearOverride: boolean) => {
    setSavingRelay(true);
    setRelayMessage(null);
    try {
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
    } finally {
      setSavingRelay(false);
    }
  };

  const isSignedIn = snapshot?.status === "signed-in" && snapshot.user !== null;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar title={gt`T4 Connect`} onBack={() => navigation.goBack()} />
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 16,
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: Math.max(insets.bottom, 20) + 20,
        }}
      >
        {isSignedIn ? (
          <>
            <View collapsable={false} className="gap-3 rounded-[24px] bg-grouped-card p-5">
              <View className="gap-1">
                <Text className="text-base font-semibold text-foreground">
                  {snapshot.user.name || snapshot.user.email || gt`Signed in`}
                </Text>
                {snapshot.user.email ? (
                  <Text className="text-sm text-foreground-muted">{snapshot.user.email}</Text>
                ) : null}
                {activeRelayUrl ? (
                  <Text className="text-xs text-foreground-muted">{activeRelayUrl}</Text>
                ) : null}
              </View>
              <Button
                label={signingOut ? gt`Signing out…` : gt`Sign out`}
                tone="danger"
                disabled={signingOut}
                onPress={() => void handleSignOut()}
              />
            </View>

            <T3ConnectProfilePage />

            {sessions.length > 0 ? (
              <View collapsable={false} className="gap-3 rounded-[24px] bg-grouped-card p-5">
                <Text className="text-sm font-semibold text-foreground">{gt`Active sessions`}</Text>
                {sessions.map((item) => (
                  <View
                    key={item.id}
                    className="flex-row items-center justify-between gap-3 border-t border-border/50 pt-3"
                  >
                    <View className="flex-1 gap-0.5">
                      <Text className="text-sm font-medium text-foreground">
                        {item.deviceLabel || item.clientId}
                        {item.current ? ` · ${gt`This device`}` : ""}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {new Date(item.lastUsedAt).toLocaleString()}
                      </Text>
                    </View>
                    <Button
                      label={revokingId === item.id ? gt`Revoking…` : gt`Revoke`}
                      tone="text"
                      disabled={revokingId === item.id}
                      onPress={() => void handleRevokeSession(item.id)}
                    />
                  </View>
                ))}
              </View>
            ) : null}
          </>
        ) : (
          <View collapsable={false} className="gap-4 rounded-[24px] bg-grouped-card p-5">
            <View className="gap-1.5">
              <Text className="text-base font-semibold text-foreground">
                {gt`Sign in with Google`}
              </Text>
              <Text className="text-sm leading-normal text-foreground-muted">
                {gt`Authenticate with your self-hosted T4 Relay using Google OAuth. Sessions stay signed in automatically across app restarts.`}
              </Text>
              {activeRelayUrl ? (
                <Text className="text-xs text-foreground-muted">{activeRelayUrl}</Text>
              ) : null}
            </View>
            {authError ? <Text className="text-xs text-destructive">{authError}</Text> : null}
            <Button
              label={signingIn ? gt`Signing in…` : gt`Continue with Google`}
              disabled={signingIn || !runtime}
              onPress={() => void handleSignIn()}
            />
          </View>
        )}

        <View collapsable={false} className="gap-3 rounded-[24px] bg-grouped-card p-5">
          <View className="gap-1">
            <Text className="text-sm font-semibold text-foreground">{gt`Relay server URL`}</Text>
            <Text className="text-xs leading-normal text-foreground-muted">
              {gt`Enter your self-hosted T4 Relay URL. Authentication mode is detected automatically.`}
            </Text>
          </View>
          <TextInput
            value={relayDraft}
            onChangeText={(text) => {
              setRelayDraft(text);
              setRelayMessage(null);
            }}
            placeholder="https://relay.example.com"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!savingRelay}
            className="rounded-xl border border-border px-3 py-2.5 text-sm text-foreground"
          />
          {relayMessage ? <Text className="text-xs text-destructive">{relayMessage}</Text> : null}
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label={savingRelay ? gt`Checking…` : gt`Save relay URL`}
                disabled={savingRelay}
                onPress={() => void handleSaveCustomRelay(false)}
              />
            </View>
            {readMobileCustomRelayUrlOverride() ? (
              <Button
                label={gt`Reset`}
                tone="text"
                disabled={savingRelay}
                onPress={() => void handleSaveCustomRelay(true)}
              />
            ) : null}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
