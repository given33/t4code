import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import { useGT } from "gt-react";

const T4_RESET_KEYS = [
  "sidebarWorkingShelfPosition",
  "rememberProjectModelAndMode",
  "menuBarIconEnabled",
  "fallbackOnUsageLimit",
  "agentUsageLimitsVisible",
  "mentionMenu",
  "serverAutoUpdate",
  "historySwipeNavigation",
  "wheelZoomEnabled",
  "agentMessageSenderNote",
] as const satisfies ReadonlyArray<keyof UnifiedSettings>;

export const T4_SETTINGS_RESTORE_DEFAULTS = Object.fromEntries(
  T4_RESET_KEYS.map((key) => [key, DEFAULT_UNIFIED_SETTINGS[key]]),
) as Pick<UnifiedSettings, (typeof T4_RESET_KEYS)[number]>;

export function useT4ChangedSettingLabels(
  settings: Pick<UnifiedSettings, (typeof T4_RESET_KEYS)[number]>,
): string[] {
  const gt = useGT();
  const labels: Record<(typeof T4_RESET_KEYS)[number], string> = {
    sidebarWorkingShelfPosition: gt`Working section position`,
    rememberProjectModelAndMode: gt`Remember model & mode per project`,
    menuBarIconEnabled: gt`Menu bar icon`,
    fallbackOnUsageLimit: gt`Switch to fallback model on usage limits`,
    agentUsageLimitsVisible: gt`Agents see usage limits`,
    mentionMenu: gt`@ mention menu`,
    serverAutoUpdate: gt`Background server auto-update`,
    historySwipeNavigation: gt`Swipe to navigate`,
    wheelZoomEnabled: gt`Scroll-wheel zoom`,
    agentMessageSenderNote: gt`Agent message sender note`,
  };
  return T4_RESET_KEYS.filter(
    (key) => !Equal.equals(settings[key], DEFAULT_UNIFIED_SETTINGS[key]),
  ).map((key) => labels[key]);
}
