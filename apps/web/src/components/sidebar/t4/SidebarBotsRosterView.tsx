import { botMatchesScopedProjectFilter } from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { BotIcon, PlusIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { useBotSheetStore } from "~/components/t4/bots/botSheetStore";
import type { ScopedBotRecord } from "~/state/proactiveBots";
import type { SidebarProviderEntry } from "../SidebarThreadRow";
import { SidebarBotRow } from "./SidebarBotRow";

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();

export function SidebarBotsRosterView(props: {
  readonly allBots: ReadonlyArray<ScopedBotRecord>;
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly routeRowThreadKey: string | null;
  readonly scopedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly searchQuery: string;
  readonly defaultHireEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly providerEntriesByEnvironment: ReadonlyMap<
    string,
    ReadonlyMap<string, SidebarProviderEntry>
  >;
  readonly resolveProjectTitle: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) => string | null | undefined;
  readonly resolveProjectHint: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) => string | null;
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
  const openHireDialog = useBotSheetStore((state) => state.openHireDialog);
  const normalizedQuery = props.searchQuery.trim().toLowerCase();

  const filtered = props.allBots.filter((record) => {
    if (props.excludedEnvironmentIds.has(record.environmentId)) return false;
    if (
      props.scopedEnvironmentIds !== null &&
      !record.reachableEnvironmentIds.some((envId) => props.scopedEnvironmentIds?.has(envId))
    ) {
      return false;
    }
    if (props.scopedProjectKeys !== null && props.scopedProjectKeys.size > 0) {
      const envProjectIds = new Set<ProjectId>();
      const prefix = `${record.environmentId}:`;
      for (const key of props.scopedProjectKeys) {
        if (key.startsWith(prefix)) {
          envProjectIds.add(key.slice(prefix.length) as ProjectId);
        }
      }
      if (
        !botMatchesScopedProjectFilter(record.bot, envProjectIds) &&
        record.repoCanonicalKeys.size === 0
      ) {
        return false;
      }
    }
    if (normalizedQuery.length > 0) {
      const projectNames = record.bot.assignedProjectIds
        .map((id) => props.resolveProjectTitle(record.environmentId, id) ?? "")
        .join(" ");
      const machineNames = [record.environmentLabel, ...record.extraEnvironmentLabels].join(" ");
      const haystack =
        `${record.bot.name} ${record.bot.roleSubtitle} ${machineNames} ${projectNames}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  const globalBots = filtered.filter((record) => record.bot.assignedProjectIds.length === 0);
  const projectBots = filtered.filter((record) => record.bot.assignedProjectIds.length > 0);

  if (filtered.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2.5 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
        <BotIcon className="size-6 opacity-50" />
        <span>
          {props.allBots.length === 0
            ? gt`No digital specialists on duty yet`
            : gt`No specialists match the current device or project filter`}
        </span>
        <button
          type="button"
          onClick={() => openHireDialog(props.defaultHireEnvironmentId)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover"
        >
          <PlusIcon className="size-3" />
          <T>New Bot</T>
        </button>
      </div>
    );
  }

  const renderBotCard = (record: ScopedBotRecord) => {
    const primaryProjectId = record.bot.assignedProjectIds[0] ?? record.bot.projectId;
    return (
      <SidebarBotRow
        key={record.threadKey}
        record={record}
        thread={props.threadByKey.get(record.threadKey)}
        isActive={props.routeRowThreadKey === record.threadKey}
        showEnvironmentLabel
        environmentMachine={props.environmentMachineById.get(record.environmentId) ?? "desktop"}
        providerEntryByInstanceId={
          props.providerEntriesByEnvironment.get(record.environmentId) ?? EMPTY_PROVIDER_ENTRIES
        }
        resolveProjectTitle={props.resolveProjectTitle}
        projectHint={props.resolveProjectHint(record.environmentId, primaryProjectId)}
        onActivate={props.onActivate}
        onContextMenu={props.onContextMenu}
      />
    );
  };

  return (
    <div className="flex flex-1 flex-col gap-3 pb-2">
      {globalBots.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-2 py-1 text-2xs font-semibold tracking-wide text-sidebar-muted-foreground">
            <span>
              <T>Global</T>
            </span>
            <span className="tabular-nums">{globalBots.length}</span>
          </div>
          <ul role="presentation" className="flex flex-col gap-px">
            {globalBots.map(renderBotCard)}
          </ul>
        </div>
      ) : null}

      {projectBots.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-2 py-1 text-2xs font-semibold tracking-wide text-sidebar-muted-foreground">
            <span>
              <T>Workspace Bots</T>
            </span>
            <span className="tabular-nums">{projectBots.length}</span>
          </div>
          <ul role="presentation" className="flex flex-col gap-px">
            {projectBots.map(renderBotCard)}
          </ul>
        </div>
      ) : null}

      <div className="px-1.5 pt-1">
        <button
          type="button"
          onClick={() => openHireDialog(props.defaultHireEnvironmentId)}
          className="flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dashed border-sidebar-border text-xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        >
          <PlusIcon className="size-3.5" />
          <T>New Bot</T>
        </button>
      </div>
    </div>
  );
}
