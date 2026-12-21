import {
  deriveBotMonogram,
  evaluateTryInventoryRunway,
  GMAIL_MULTI_ACCOUNT_GATE_COMMAND,
  pickDefaultBotAvatarColor,
  planTryBatchReplenishment,
  recommendBotPlaybookId,
  SHOP_TRY_INVENTORY_GATE_COMMAND,
  T4_BOT_AVATAR_COLORS,
  T4_BOT_PLAYBOOKS,
  T4_UPSTREAM_SYNC_GATE_COMMAND,
  type T4BotAvatarColor,
  type T4BotPlaybookId,
  type T4BotPlaybookPreset,
  type T4BotPlaybookSentinelTemplate,
  type TryInventorySentinelEvaluation,
  type TryReplenishmentLine,
  type TryReplenishmentPlan,
  type TrySkuRiskState,
  type TrySkuRunwayEvaluation,
  type TrySkuSnapshotInput,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export {
  deriveBotMonogram,
  evaluateTryInventoryRunway,
  GMAIL_MULTI_ACCOUNT_GATE_COMMAND,
  pickDefaultBotAvatarColor,
  planTryBatchReplenishment,
  recommendBotPlaybookId,
  SHOP_TRY_INVENTORY_GATE_COMMAND,
  T4_BOT_AVATAR_COLORS,
  T4_BOT_PLAYBOOKS,
  T4_UPSTREAM_SYNC_GATE_COMMAND,
  type T4BotAvatarColor,
  type T4BotPlaybookId,
  type T4BotPlaybookPreset,
  type T4BotPlaybookSentinelTemplate,
  type TryInventorySentinelEvaluation,
  type TryReplenishmentLine,
  type TryReplenishmentPlan,
  type TrySkuRiskState,
  type TrySkuRunwayEvaluation,
  type TrySkuSnapshotInput,
};

export function formatBotPlaybookLabel(id: T4BotPlaybookId, resolve: M = mSource): string {
  switch (id) {
    case "gmail-executive-assistant":
      return resolve(msg("Gmail Mail Steward (5 Accounts)"));
    case "t4-upstream-release-manager":
      return resolve(msg("T4 Upstream & Release"));
    case "shop-try-inventory-sentinel":
      return resolve(msg("TRY Inventory Sentinel"));
    case "general-zero-token-steward":
      return resolve(msg("General Steward"));
  }
}
