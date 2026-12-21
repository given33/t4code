import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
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
  openDutySheet: (target: BotDutySheetTarget) => void;
  closeDutySheet: () => void;
  openHireDialog: (environmentId?: EnvironmentId | null) => void;
  closeHireDialog: () => void;
  setSidebarBotsOnlyFilter: (enabled: boolean) => void;
  toggleSidebarBotsOnlyFilter: () => void;
}

export const useBotSheetStore = create<BotSheetStoreState>((set) => ({
  dutyTarget: null,
  hireEnvironmentId: null,
  hireOpen: false,
  sidebarBotsOnlyFilter: false,
  openDutySheet: (target) => set({ dutyTarget: target }),
  closeDutySheet: () => set({ dutyTarget: null }),
  openHireDialog: (environmentId = null) =>
    set({ hireOpen: true, hireEnvironmentId: environmentId }),
  closeHireDialog: () => set({ hireOpen: false, hireEnvironmentId: null }),
  setSidebarBotsOnlyFilter: (enabled) => set({ sidebarBotsOnlyFilter: enabled }),
  toggleSidebarBotsOnlyFilter: () =>
    set((state) => ({ sidebarBotsOnlyFilter: !state.sidebarBotsOnlyFilter })),
}));
