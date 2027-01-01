import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleActions,
  threadTitleDeadline,
  threadTitleSnoozes,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import type { AppBarMenuItem } from "../../../components/ui/AppBar.types";
import * as Dialog from "../../../components/ui/Dialog";
import { useNowAfter } from "../../../lib/clock";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScopeDenied } from "../../../state/session";
import { useThreadListActions } from "../../home/useThreadListActions";
import { CustomSnoozeSheet } from "../CustomSnoozeSheet";
import { useThreadListNow } from "../use-thread-list-now";

// T4 has a custom title view. Surface upstream's title actions in the overflow menu.
export function useT4ThreadManageItems(
  target: EnvironmentThreadShell | undefined,
  environmentId: EnvironmentId,
): {
  readonly items: ReadonlyArray<AppBarMenuItem>;
  readonly customSnoozeOverlay: ReactNode;
} {
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? target : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);

  const items: AppBarMenuItem[] = [];
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    items.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      items.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Remind me later`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const settle = { title: gt`Mark as done`, icon: "checkmark" };
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : settle;
    items.push({ id, ...action, onPress: () => void triage[id](thread) });
    if (menu.settleSnoozed) {
      items.push({
        id: "settleThread",
        ...settle,
        onPress: () => void triage.settleThread(thread),
      });
    }
  }

  const customSnoozeOverlay =
    thread && customFor && customFor === snoozeKey ? (
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    ) : null;

  return { items, customSnoozeOverlay };
}
