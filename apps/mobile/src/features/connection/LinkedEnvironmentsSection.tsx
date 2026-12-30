import { useGT, useMessages } from "gt-react-native";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  type LinkDraft,
  peerLinkStatusText,
  renewLinkDraft,
} from "@t3tools/client-runtime/link-form";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { peerLinkHealth } from "@t3tools/client-runtime/state/peerLinks";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary, PeerLinkTransport } from "@t3tools/contracts/peerLink";
import * as DateTime from "effect/DateTime";
import { useCallback, useContext, useState } from "react";
import { AppState } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { linkDraftAtom } from "../../state/linkDraft";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProblemRow } from "../settings/components/ProblemRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { accessLabel, LINK_SYMBOL } from "../threads/LinkRequestCard";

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

/** The machines `environmentId`'s agents can work on, with what each link needs. */
export function LinkedEnvironmentsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** Opens the link form, on a link to renew or empty. */
  readonly onLink?: (draft: LinkDraft | null) => void;
  readonly environmentLabelsById?: ReadonlyMap<EnvironmentId, string>;
  readonly title?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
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
  const canLink = useAtomValue(peerLinkEnvironment.link.permissionAtom(props.environmentId));
  const canUnlink = useAtomValue(peerLinkEnvironment.unlink.permissionAtom(props.environmentId));
  const unlink = useAtomCommand(peerLinkEnvironment.unlink, {
    label: "unlink environment",
    reportFailure: false,
  });
  const [forgetting, setForgetting] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const known = useAtomValue(environmentCatalog.catalogValueAtom).entries;
  if (!supported) return null;
  const now = DateTime.makeUnsafe(nowMs);

  const openLinkForm = (draft: LinkDraft | null) => {
    if (props.onLink) {
      props.onLink(draft);
      return;
    }
    if (draft !== null) appAtomRegistry.set(linkDraftAtom(props.environmentId), draft);
    navigation.navigate("SettingsLinkEnvironment", { environmentId: props.environmentId });
  };

  const forget = async (link: PeerLinkSummary) => {
    setForgetting((ids) => new Set(ids).add(link.environmentId));
    const result = await unlink({
      environmentId: props.environmentId,
      input: { environmentId: link.environmentId },
    });
    setForgetting((ids) => new Set([...ids].filter((id) => id !== link.environmentId)));
    if (result._tag === "Success") {
      if (result.value.removed && result.value.endedThere !== true) {
        Dialog.alert(
          gt`${{ label: link.label }} did not answer`,
          gt`Revoke "T4 Code / …" in ${{ label: link.label }}'s Sharing & access to end the session there too.`,
        );
      }
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(gt`Could not forget the link`, atomCommandFailureMessage(result, m));
    }
  };
  const confirmForget = (link: PeerLinkSummary) =>
    void Dialog.confirm({
      title: gt`Forget ${{ label: link.label }}?`,
      message: gt`Agents on ${{ environment: props.environmentLabel }} stop working there.`,
      confirmText: gt`Forget`,
      destructive: true,
      onConfirm: () => void forget(link),
    });
  const open = (link: PeerLinkSummary, displayLabel: string, status: string) =>
    Dialog.alert(
      displayLabel,
      [`${accessLabel(link.access, m)} / ${status}`, ...link.urls].join("\n"),
      [
        { text: gt`Close`, style: "cancel" },
        ...(canLink
          ? [
              {
                text: gt`Link again`,
                onPress: () => openLinkForm(renewLinkDraft(link, known.has(link.environmentId))),
              },
            ]
          : []),
        ...(canUnlink
          ? [
              {
                text: gt`Forget`,
                style: "destructive" as const,
                onPress: () => confirmForget(link),
              },
            ]
          : []),
      ],
    );

  return (
    <SettingsSection
      separated
      title={props.title}
      footer={gt`Agents on ${{ environment: props.environmentLabel }} can work with threads there.`}
    >
      {links.error ? (
        <ProblemRow title={gt`Could not load linked environments`} reason={links.error} />
      ) : links.data === null ? (
        <ListActionRow label={gt`Loading linked environments…`} loading onPress={() => undefined} />
      ) : (
        links.data.links.map((link) => {
          const health = peerLinkHealth(link, now);
          const baseStatus = peerLinkStatusText(health, m);
          const healthy = health.kind === "reachable" && health.expiresInDays === null;
          const channelParts: string[] = [];
          if (health.kind === "reachable") {
            if (link.activeTransport != null) {
              channelParts.push(peerLinkTransportLabel(link.activeTransport, gt));
            }
            if (link.latencyMs != null) {
              channelParts.push(gt`${{ ms: link.latencyMs }} ms`);
            }
          }
          const status =
            channelParts.length > 0
              ? `${baseStatus} / ${channelParts.join(" / ")}`
              : baseStatus;
          const displayLabel = props.environmentLabelsById?.get(link.environmentId) ?? link.label;
          return (
            <ListRow
              key={link.environmentId}
              icon={LINK_SYMBOL}
              label={displayLabel}
              oneLine
              disabled={forgetting.has(link.environmentId)}
              {...(healthy ? { description: status } : { problem: status })}
              onPress={() => open(link, displayLabel, status)}
            />
          );
        })
      )}
      {canLink ? (
        <ListRow icon="plus" label={gt`Link an environment`} onPress={() => openLinkForm(null)} />
      ) : null}
    </SettingsSection>
  );
}
