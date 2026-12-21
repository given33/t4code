import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  formatBotMachineBadge,
  formatBotScopeSummary,
  summarizeBotHeartbeat,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type {
  ContextMenuSource,
  EnvironmentId,
  EnvironmentMachineKind,
  ProjectId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { T, useGT, useMessages } from "gt-react";
import { SlidersHorizontalIcon } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { BotAvatarBadge, type BotLiveStatusKind } from "~/components/t4/bots/BotAvatarBadge";
import { useBotSheetStore } from "~/components/t4/bots/botSheetStore";
import { Badge } from "~/components/ui/badge";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { cn } from "~/lib/utils";
import type { ScopedBotRecord } from "~/state/proactiveBots";
import { textDirection } from "~/textDirection";
import { RelativeTimeLabel, type SidebarProviderEntry } from "../SidebarThreadRow";

export function resolveBotLiveStatus(
  record: ScopedBotRecord,
  thread: EnvironmentThreadShell | null | undefined,
): BotLiveStatusKind {
  if (!record.bot.enabled) return "paused";
  if (record.urgentInbox.length > 0) return "decision";
  if (thread && isThreadWorking(thread)) return "working";
  const hasActiveSentinel = record.sentinels.some((sentinel) => sentinel.state === "active");
  return hasActiveSentinel ? "armed" : "idle";
}

export function SidebarBotRow(props: {
  readonly record: ScopedBotRecord;
  readonly thread: EnvironmentThreadShell | null | undefined;
  readonly isActive: boolean;
  readonly showEnvironmentLabel: boolean;
  readonly environmentMachine: EnvironmentMachineKind;
  readonly providerEntryByInstanceId: ReadonlyMap<string, SidebarProviderEntry>;
  readonly resolveProjectTitle: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) => string | null | undefined;
  readonly projectHint: string | null;
  readonly navigationParent?: string | undefined;
  readonly onActivate: (ref: ScopedThreadRef, event?: ReactMouseEvent) => void;
  readonly onContextMenu?:
    | ((
        threadRef: ScopedThreadRef,
        position: { x: number; y: number },
        source: ContextMenuSource,
      ) => void)
    | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { record, thread } = props;
  const { bot } = record;
  const threadRef = scopeThreadRef(record.environmentId, bot.threadId);
  const liveStatus = resolveBotLiveStatus(record, thread);
  const heartbeat = summarizeBotHeartbeat(
    record.environmentId,
    record.environmentLabel,
    bot,
    record.sentinels,
  );
  const scopeLabel = formatBotScopeSummary(
    bot,
    (projectId) => props.resolveProjectTitle(record.environmentId, projectId),
    m,
  );
  const machineBadgeLabel = formatBotMachineBadge(
    record.environmentLabel,
    record.extraEnvironmentLabels,
  );

  const currentProviderId = thread
    ? (thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId)
    : null;
  const providerEntry = currentProviderId
    ? props.providerEntryByInstanceId.get(currentProviderId)
    : undefined;

  const urgentTop = record.urgentInbox[0] ?? null;

  const handleRowClick = (event: ReactMouseEvent) => {
    if ((event.target as HTMLElement).closest("button")) return;
    props.onActivate(threadRef, event);
  };

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onActivate(threadRef);
  };

  const handleContextMenu = (event: ReactMouseEvent) => {
    if (!props.onContextMenu) return;
    event.preventDefault();
    props.onContextMenu(
      threadRef,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
  };

  const handleOpenDuty = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    useBotSheetStore.getState().openDutySheet({
      environmentId: record.environmentId,
      threadId: bot.threadId,
      projectId: bot.assignedProjectIds[0] ?? bot.projectId,
      projectHint: props.projectHint,
      threadTitle: bot.name,
    });
  };

  return (
    <li
      data-thread-item={record.threadKey}
      data-bot-item={record.threadKey}
      className="list-none py-0.5"
    >
      <div
        role="button"
        tabIndex={0}
        data-sidebar-row={record.threadKey}
        data-sidebar-parent={props.navigationParent}
        data-testid="sidebar-bot-row-card"
        aria-current={props.isActive ? "page" : undefined}
        aria-label={`${bot.name} (${scopeLabel})`}
        onClick={handleRowClick}
        onKeyDown={handleKeyDown}
        onContextMenu={props.onContextMenu ? handleContextMenu : undefined}
        className={cn(
          "group/sidebar-row relative flex w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-md px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.isActive
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
          !bot.enabled && "opacity-75",
        )}
      >
        <BotAvatarBadge
          name={bot.name}
          avatarText={bot.avatarText}
          avatarColor={bot.avatarColor}
          status={liveStatus}
          size="md"
        />

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex h-5 min-w-0 items-center justify-between gap-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <span
                className="min-w-0 truncate text-sm font-medium text-sidebar-foreground"
                dir={textDirection(bot.name)}
              >
                {bot.name}
              </span>
              {!bot.enabled ? (
                <Badge variant="secondary" size="sm">
                  <T>Paused</T>
                </Badge>
              ) : null}
            </div>

            <div className="relative flex shrink-0 items-center justify-end gap-1.5">
              <span className="inline-flex items-center gap-1 text-2xs text-secondary-label group-any-hover/sidebar-row:opacity-0 group-has-[:focus-visible]/sidebar-row:opacity-0">
                <span className="inline-flex items-center gap-1">
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={props.environmentMachine}
                    className="size-3 shrink-0 text-icon-muted"
                  />
                  <span className="max-w-24 truncate">{machineBadgeLabel}</span>
                </span>
                <span aria-hidden>·</span>
                <span className="max-w-20 truncate">{scopeLabel}</span>
                {record.urgentInbox.length > 0 ? (
                  <span className="inline-flex items-center rounded-full bg-warning/15 px-1.5 py-0.5 text-2xs font-semibold text-warning-foreground tabular-nums">
                    {record.urgentInbox.length}
                  </span>
                ) : null}
              </span>

              <SharedTooltipTrigger
                side="right"
                render={
                  <button
                    type="button"
                    aria-label={gt`Edit Bot Duty`}
                    onClick={handleOpenDuty}
                    className="pointer-events-none absolute right-0 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 py-0.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:static focus-visible:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100"
                  />
                }
                label={
                  <>
                    <T>Open Bot Duty & Charter</T>
                  </>
                }
              >
                <SlidersHorizontalIcon className="size-3" />
                <span>
                  <T>Duty</T>
                </span>
              </SharedTooltipTrigger>
            </div>
          </div>

          <div className="flex h-4.5 min-w-0 items-center justify-between gap-1.5">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-xs",
                urgentTop
                  ? "font-medium text-warning-foreground"
                  : liveStatus === "working"
                    ? "font-medium text-info"
                    : heartbeat.failingSentinelCount > 0
                      ? "text-destructive"
                      : "text-secondary-label",
              )}
            >
              {urgentTop ? (
                urgentTop.title
              ) : liveStatus === "working" ? (
                <T>Working…</T>
              ) : heartbeat.failingSentinelCount > 0 ? (
                <T>Sentinel probe needs attention</T>
              ) : heartbeat.latestCheckedAt ? (
                <>
                  <RelativeTimeLabel timestamp={heartbeat.latestCheckedAt} />
                  {" · "}
                  {bot.roleSubtitle || gt`Sentinels normal`}
                </>
              ) : bot.roleSubtitle ? (
                bot.roleSubtitle
              ) : (
                <T>On duty</T>
              )}
            </span>

            {providerEntry ? (
              <span aria-hidden className="pointer-events-none inline-flex shrink-0 items-center">
                <ProviderInstanceIcon
                  driverKind={providerEntry.driverKind}
                  displayName={providerEntry.displayName}
                  accentColor={providerEntry.accentColor}
                  acpRegistryAgentId={providerEntry.acpRegistryAgentId}
                  acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
                  showBadge={false}
                  badgeContent="none"
                  iconClassName="size-3.5 shrink-0 opacity-60"
                />
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </li>
  );
}
