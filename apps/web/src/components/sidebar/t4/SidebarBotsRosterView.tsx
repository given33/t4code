import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  compareBotDuty,
  formatBotScopeSummary,
  matchesBotSearch,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import type { ScopedBotRecord } from "~/state/proactiveBots";
import { SidebarBotRow } from "./SidebarBotRow";

export function useSidebarBotItems(props: {
  readonly allBots: ReadonlyArray<ScopedBotRecord>;
  readonly scopedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly searchQuery: string;
  readonly resolveProjectTitle: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) => string | null | undefined;
  readonly resolveCanonicalKey: (key: string) => string | null | undefined;
}) {
  const m = useMessages();
  const { scopedEnvironmentIds, scopedProjectKeys } = props;
  const projects = scopedProjectKeys
    ? [...scopedProjectKeys].map((key) => props.resolveCanonicalKey(key))
    : [];
  return props.allBots
    .filter((record) => {
      if (props.excludedEnvironmentIds.has(record.environmentId)) return false;
      if (
        scopedEnvironmentIds &&
        !record.reachableEnvironmentIds.some((id) => scopedEnvironmentIds.has(id))
      )
        return false;
      if (
        scopedProjectKeys?.size &&
        record.bot.assignedProjectIds.length &&
        !record.bot.assignedProjectIds.some((id) =>
          scopedProjectKeys.has(`${record.environmentId}:${id}`),
        ) &&
        !projects.some((canonical) => canonical && record.repoCanonicalKeys.has(canonical))
      )
        return false;
      return matchesBotSearch(record, props.searchQuery, props.resolveProjectTitle);
    })
    .map((record) => ({
      record,
      scope: formatBotScopeSummary(
        record.bot,
        (id) => props.resolveProjectTitle(record.environmentId, id),
        m,
      ),
      status: record.dutyStatus,
    }))
    .sort((a, b) => compareBotDuty(a.status, b.status));
}

export function SidebarBotsRosterView(props: {
  readonly retryingHosts?: readonly string[];
  readonly items: ReturnType<typeof useSidebarBotItems>;
  readonly routeRowThreadKey: string | null;
  readonly onActivate: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const strip = useRef<HTMLDivElement>(null);
  const { items, routeRowThreadKey } = props;
  const activeIndex = items.findIndex((item) => item.record.threadKey === routeRowThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the selected specialist visible on external navigation or reordering.
  useEffect(() => {
    const row = strip.current;
    const active = row?.children.item(activeIndex);
    if (!row || !active) return;
    const bounds = row.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (rect.left < bounds.left) row.scrollLeft += rect.left - bounds.left;
    else if (rect.right > bounds.right) row.scrollLeft += rect.right - bounds.right;
  }, [activeIndex, strip]);
  const first = items[0]?.record;
  const count = items.reduce((total, item) => total + item.record.urgentInbox.length, 0);
  const decision = first?.urgentInbox[0];
  if (!first && !props.retryingHosts?.length) return null;
  return (
    <div data-bot-dock="" className="px-1">
      {first ? (
        <div
          ref={strip}
          className="flex min-w-0 gap-0.5 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none]"
          onWheel={(event) => {
            const row = event.currentTarget;
            if (!event.deltaX && row.scrollWidth > row.clientWidth) row.scrollLeft += event.deltaY;
          }}
        >
          {items.map(({ record, status, scope }) => (
            <SidebarBotRow
              key={record.threadKey}
              record={record}
              status={status}
              scope={scope}
              active={routeRowThreadKey === record.threadKey}
              onActivate={props.onActivate}
            />
          ))}
        </div>
      ) : null}
      {props.retryingHosts?.length ? (
        <p role="status" className="px-2 py-1 text-xs text-warning">
          {gt`Retrying Bot sync`} / {props.retryingHosts.join(", ")}
        </p>
      ) : null}
      {first && decision ? (
        <button
          type="button"
          className="mb-1 flex h-7 w-full cursor-pointer items-center gap-2 rounded-md bg-warning/10 px-2 text-xs text-sidebar-foreground hover:bg-warning/20"
          onClick={() =>
            props.onActivate(
              scopeThreadRef(first.environmentId, decision.resumeThreadId ?? decision.botThreadId),
            )
          }
        >
          <span className="size-1.5 shrink-0 rounded-full bg-warning" />
          <span className="shrink-0 font-medium">{gt`${{ count }} pending`}</span>
          <span className="min-w-0 flex-1 truncate text-left">{decision.title}</span>
          <ChevronRightIcon className="size-3.5 shrink-0" />
        </button>
      ) : null}
    </div>
  );
}
