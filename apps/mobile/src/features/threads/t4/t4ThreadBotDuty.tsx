import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { isBotRootThread } from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import type { AppBarMenuItem } from "../../../components/ui/AppBar.types";
import { appAtomRegistry } from "../../../state/atom-registry";
import {
  pendingBotDutyAtom,
  threadBotAtom,
  useEnvironmentSupportsProactiveBots,
} from "../../../state/proactiveBots";
import { BotDutySheet } from "./BotDutySheet";
import { MobileBotHeader } from "./BotInboxCard";

export function useT4ThreadBotDuty(input: {
  readonly environmentId: EnvironmentId | null;
  readonly selectedThread: EnvironmentThreadShell | null;
  readonly selectedThreadProject: EnvironmentProject | null;
  readonly routeThreadIdentity: string | null;
  readonly inspectorPresentation: unknown;
  readonly environmentLabel: string | null | undefined;
  readonly threadStatusLabel: string | null;
  readonly canOperateThread: boolean;
}) {
  const gt = useGT();
  const supportsProactiveBots = useEnvironmentSupportsProactiveBots(input.environmentId);
  const activeThreadBot = useAtomValue(
    threadBotAtom(
      input.selectedThread
        ? `${input.selectedThread.environmentId}:${input.selectedThread.id}`
        : "",
    ),
  );
  const [botDutyThreadKey, setBotDutyThreadKey] = useState<string | null>(null);
  const pendingBotDuty = useAtomValue(pendingBotDutyAtom);
  const isBotDutySheetOpen =
    input.routeThreadIdentity !== null &&
    (botDutyThreadKey === input.routeThreadIdentity ||
      pendingBotDuty?.threadKey === input.routeThreadIdentity);
  const canConfigureBotDuty =
    supportsProactiveBots &&
    !input.inspectorPresentation &&
    input.selectedThread !== null &&
    isBotRootThread(input.selectedThread);

  const activityMenuItem: AppBarMenuItem | null = canConfigureBotDuty
    ? {
        id: "thread-bot-duty",
        title: activeThreadBot
          ? activeThreadBot.enabled
            ? gt`Bot Settings`
            : gt`Bot Settings (Paused)`
          : gt`Convert to Bot`,
        icon: "bolt.fill",
        selected: isBotDutySheetOpen,
        onPress: () => setBotDutyThreadKey(input.routeThreadIdentity),
      }
    : null;

  const botTitle: ReactNode =
    activeThreadBot && canConfigureBotDuty && input.selectedThread !== null ? (
      <MobileBotHeader
        bot={activeThreadBot}
        thread={input.selectedThread}
        host={input.environmentLabel ?? undefined}
        connectionStatus={input.threadStatusLabel}
        onPress={(tab) => {
          if (tab && input.routeThreadIdentity !== null) {
            appAtomRegistry.set(pendingBotDutyAtom, {
              threadKey: input.routeThreadIdentity,
              tab,
            });
            return;
          }
          setBotDutyThreadKey(input.routeThreadIdentity);
        }}
      />
    ) : null;

  const botDutySheet: ReactNode =
    canConfigureBotDuty && input.selectedThread !== null && isBotDutySheetOpen ? (
      <BotDutySheet
        initialTab={
          pendingBotDuty?.threadKey === input.routeThreadIdentity ? pendingBotDuty.tab : undefined
        }
        environmentId={input.selectedThread.environmentId}
        projectId={input.selectedThread.projectId}
        projectHint={
          input.selectedThreadProject?.repositoryIdentity?.canonicalKey ??
          input.selectedThreadProject?.title ??
          null
        }
        threadId={input.selectedThread.id}
        threadTitle={input.selectedThread.title}
        canOperate={input.canOperateThread}
        onClose={() => {
          setBotDutyThreadKey(null);
          if (pendingBotDuty?.threadKey === input.routeThreadIdentity) {
            appAtomRegistry.set(pendingBotDutyAtom, null);
          }
        }}
      />
    ) : null;

  return {
    titleOverride: activeThreadBot?.name,
    activityMenuItem,
    botTitle,
    botDutySheet,
  };
}
