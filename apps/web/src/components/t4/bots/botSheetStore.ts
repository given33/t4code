import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

export interface BotDutySheetTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly projectHint: string | null;
  readonly threadTitle: string;
}

interface BotSheetStoreState {
  dutyTarget: BotDutySheetTarget | null;
  hireEnvironmentId: EnvironmentId | null;
  hireOpen: boolean;
  sidebarBotsOnlyFilter: boolean;
  revealedQuietThreadKeys: ReadonlySet<string>;
  openDutySheet: (target: BotDutySheetTarget) => void;
  closeDutySheet: () => void;
  openHireDialog: (environmentId?: EnvironmentId | null) => void;
  closeHireDialog: () => void;
  setSidebarBotsOnlyFilter: (enabled: boolean) => void;
  toggleSidebarBotsOnlyFilter: () => void;
  toggleRevealQuietChecks: (threadKey: string) => void;
}

export const useBotSheetStore = create<BotSheetStoreState>((set) => ({
  dutyTarget: null,
  hireEnvironmentId: null,
  hireOpen: false,
  sidebarBotsOnlyFilter: false,
  revealedQuietThreadKeys: new Set<string>(),
  openDutySheet: (target) => set({ dutyTarget: target }),
  closeDutySheet: () => set({ dutyTarget: null }),
  openHireDialog: (environmentId = null) =>
    set({ hireOpen: true, hireEnvironmentId: environmentId }),
  closeHireDialog: () => set({ hireOpen: false, hireEnvironmentId: null }),
  setSidebarBotsOnlyFilter: (enabled) => set({ sidebarBotsOnlyFilter: enabled }),
  toggleSidebarBotsOnlyFilter: () =>
    set((state) => ({ sidebarBotsOnlyFilter: !state.sidebarBotsOnlyFilter })),
  toggleRevealQuietChecks: (threadKey) =>
    set((state) => {
      const next = new Set(state.revealedQuietThreadKeys);
      if (next.has(threadKey)) next.delete(threadKey);
      else next.add(threadKey);
      return { revealedQuietThreadKeys: next };
    }),
}));
