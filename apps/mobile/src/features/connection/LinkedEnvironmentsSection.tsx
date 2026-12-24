import { useGT, part, plural } from "gt-react-native";
import { RegistryContext } from "@effect/atom-react";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { peerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import { useFocusEffect } from "@react-navigation/native";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkTransport } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";
import { Fragment, useCallback, useContext, useState } from "react";
import { AppState, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentServerConfig } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "../settings/components/SettingsSection";

function peerLinkTransportLabel(
  transport: PeerLinkTransport,
  gt: ReturnType<typeof useGT>,
): string {
  switch (transport) {
    case "tailscale-direct":
      return gt`Tailscale direct`;
    case "tailscale-relay":
      return gt`Tailscale relay`;
    case "tailscale":
      return "Tailscale";
    case "lan":
      return "LAN";
    case "cloudflare-tunnel":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
      return "Cloudflare Tunnel";
    case "loopback":
      return gt`This device`;
    case "public":
      return gt({ context: "kind of network route: a public internet address" })`Public`;
  }
}

export function LinkedEnvironmentsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly environmentLabelsById?: ReadonlyMap<EnvironmentId, string>;
  readonly className?: string;
}) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(props.environmentId);
  const canRead = useEnvironmentScope(props.environmentId, AuthAccessReadScope);
  const supported = canRead && offersLinkedEnvironments(config);
  const listAtom = supported
    ? peerLinkEnvironment.list({ environmentId: props.environmentId, input: {} })
    : null;
  const links = useEnvironmentQuery(listAtom);
  const registry = useContext(RegistryContext);
  // Links change outside this client, and the shared list only revalidates when built, so
  // showing the screen and bringing the app back ask again.
  useFocusEffect(
    useCallback(() => {
      if (listAtom === null) return;
      const askAgain = () => {
        if (!registry.get(listAtom).waiting) registry.refresh(listAtom);
      };
      askAgain();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") askAgain();
      });
      return () => subscription.remove();
    }, [listAtom, registry]),
  );
  const [nowMs, setNowMs] = useState(Date.now);
  const hasLinks = supported && (links.data?.links.length ?? 0) > 0;
  useFocusEffect(
    useCallback(() => {
      if (!hasLinks) return;
      const updateNow = () => setNowMs(Date.now());
      updateNow();
      const timer = setInterval(updateNow, 60_000);
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") updateNow();
      });
      return () => {
        clearInterval(timer);
        subscription.remove();
      };
    }, [hasLinks]),
  );
  if (!supported || links.error || !links.data || links.data.links.length === 0) return null;
  const now = DateTime.makeUnsafe(nowMs);
  return (
    <View className={props.className ?? "mt-5 gap-3"}>
      <SettingsSection title={gt`Linked from ${{ environment: props.environmentLabel }}`}>
        {links.data.links.map((link, index) => {
          const health = peerLinkHealth(link, now);
          const status =
            health.kind === "expired"
              ? gt`Expired. Link it again with a new pairing code.`
              : health.kind === "unreachable"
                ? (health.detail ?? gt`Not answering right now.`)
                : health.kind === "failing"
                  ? health.detail
                  : health.expiresInDays !== null
                    ? gt`${plural({ count: health.expiresInDays }, { one: part`Expires in ${{ count: health.expiresInDays }} day`, other: part`Expires in ${{ count: health.expiresInDays }} days` })}`
                    : gt`Reachable`;
          const channelParts: string[] = [];
          if (health.kind === "reachable") {
            if (link.activeTransport != null) {
              channelParts.push(peerLinkTransportLabel(link.activeTransport, gt));
            }
            if (link.latencyMs != null) {
              channelParts.push(gt`${{ ms: link.latencyMs }} ms`);
            }
          }
          const subtitle =
            channelParts.length > 0 ? `${status} · ${channelParts.join(" · ")}` : status;
          return (
            <Fragment key={link.environmentId}>
              {index > 0 ? <View className="ml-4 border-t border-border" /> : null}
              <View className="gap-0.5 px-4 py-3">
                <Text textRole="body" className="font-t3-medium text-foreground">
                  {props.environmentLabelsById?.get(link.environmentId) ?? link.label}
                </Text>
                <Text
                  className={
                    health.kind === "reachable" && health.expiresInDays === null
                      ? "text-[13px] text-foreground-muted"
                      : "text-[13px] text-danger-foreground"
                  }
                  numberOfLines={2}
                >
                  {subtitle}
                </Text>
              </View>
            </Fragment>
          );
        })}
      </SettingsSection>
    </View>
  );
}
