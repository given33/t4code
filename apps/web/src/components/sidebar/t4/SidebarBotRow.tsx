import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { botStatusLabel, formatBotMachineBadge } from "@t3tools/client-runtime/t4/proactive-bots";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import type { MouseEvent } from "react";

import { BotAvatarBadge } from "~/components/t4/bots/BotAvatarBadge";
import { useBotSheetStore } from "~/components/t4/bots/botSheetStore";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { proactiveBotsEnvironment, type ScopedBotRecord } from "~/state/proactiveBots";
import { useAtomCommand } from "~/state/use-atom-command";

export function SidebarBotRow({
  record,
  active,
  scope,
  onActivate,
}: {
  readonly record: ScopedBotRecord;
  readonly active: boolean;
  readonly scope: string;
  readonly onActivate: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { bot, environmentId, urgentInbox, dutyStatus: status } = record;
  const label = botStatusLabel(status, m, urgentInbox.length);
  const machine = formatBotMachineBadge(record.environmentLabel, record.extraEnvironmentLabels);
  const canEdit = useAtomValue(proactiveBotsEnvironment.upsert.permissionAtom(environmentId));
  const upsert = useAtomCommand(proactiveBotsEnvironment.upsert);
  const openDutySheet = useBotSheetStore((s) => s.openDutySheet);
  const handleMenu = async (event: MouseEvent) => {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    const choice = await settlePromise(() =>
      api.contextMenu.show(
        [
          { id: "duty", label: gt`Bot profile` },
          ...(canEdit ? [{ id: "toggle", label: bot.enabled ? gt`Pause` : gt`Resume` }] : []),
          ...(bot.slug ? [{ id: "copy", label: gt`Copy handle` }] : []),
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (choice._tag === "Failure") return;
    if (choice.value === "duty") {
      openDutySheet({
        environmentId,
        threadId: bot.threadId,
        projectId: bot.assignedProjectIds[0] ?? bot.projectId,
        projectHint: scope,
        threadTitle: bot.name,
      });
    } else if (choice.value === "toggle" && canEdit) {
      await upsert({
        environmentId,
        input: {
          threadId: bot.threadId,
          enabled: !bot.enabled,
          expectedCharterRev: bot.charterRev,
        },
      });
    } else if (choice.value === "copy" && bot.slug) {
      const copied = await settlePromise(() => writeTextToClipboard(`@${bot.slug}`));
      if (copied._tag === "Failure" || !copied.value)
        toastManager.add({ type: "error", title: gt`Copy failed` });
    }
  };
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={
        <div className="grid max-w-64 gap-0.5">
          <div className="font-medium">
            <bdi>{bot.name}</bdi>
            {bot.slug ? <span className="ml-1.5 font-mono opacity-75">@{bot.slug}</span> : null}
          </div>
          <div className="opacity-80">
            {machine} / {scope}
          </div>
          <div>
            {label}
            {urgentInbox.length > 0 ? ` (${urgentInbox.length})` : null}
          </div>
        </div>
      }
      render={
        <button
          type="button"
          data-bot-item={record.threadKey}
          aria-current={active || undefined}
          aria-label={`${bot.shortName ? `${bot.shortName}, ` : ""}${bot.name}, ${machine}, ${label}`}
          onContextMenu={handleMenu}
          onClick={() => onActivate(scopeThreadRef(environmentId, bot.threadId))}
          className={cn(
            "flex h-15 w-12 shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
            active
              ? "bg-sidebar-row-active text-sidebar-foreground"
              : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          )}
        />
      }
    >
      <span className="relative flex">
        <BotAvatarBadge
          name={bot.name}
          seed={bot.threadId}
          environmentId={environmentId}
          avatar={bot.avatar}
          avatarText={bot.avatarText}
          avatarColor={bot.avatarColor}
          size="md"
          status={status}
          className={cn(
            "size-9",
            !bot.enabled && "opacity-60 grayscale",
            urgentInbox.length > 0 && "ring-2 ring-warning",
          )}
        />
        {urgentInbox.length > 0 ? (
          <span className="absolute -top-1 -right-1.5 min-w-4 rounded-full bg-warning px-1 text-center text-3xs leading-4 font-semibold text-warning-foreground ring-2 ring-sidebar tabular-nums">
            {urgentInbox.length}
          </span>
        ) : null}
      </span>
      <span
        dir="auto"
        className={cn(
          "w-full truncate px-0.5 text-center text-3xs leading-3.5",
          active ? "font-medium" : "font-normal",
        )}
      >
        {bot.shortName ?? bot.name}
      </span>
    </SharedTooltipTrigger>
  );
}
