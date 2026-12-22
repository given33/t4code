import {
  deriveBotMonogram,
  pickDefaultBotAvatarColor,
  recommendBotPlaybookId,
  T4_BOT_AVATAR_COLORS,
  T4_BOT_PLAYBOOKS,
  type T4BotAvatarColor,
  type T4BotPlaybookId,
  type T4BotPlaybookPreset,
  type T4BotPlaybookSentinelTemplate,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export {
  deriveBotMonogram,
  pickDefaultBotAvatarColor,
  recommendBotPlaybookId,
  T4_BOT_AVATAR_COLORS,
  T4_BOT_PLAYBOOKS,
  type T4BotAvatarColor,
  type T4BotPlaybookId,
  type T4BotPlaybookPreset,
  type T4BotPlaybookSentinelTemplate,
};

export function formatBotPlaybookLabel(id: T4BotPlaybookId, resolve: M = mSource): string {
  switch (id) {
    case "custom-specialist":
      return resolve(msg("Custom"));
    case "repo-maintainer":
      return resolve(msg("Repo Maintainer"));
    case "inbox-ops-assistant":
      return resolve(msg("Global Assistant"));
    case "monitor-alert-sentinel":
      return resolve(msg("Monitor & Alert"));
  }
}

export function formatBotPlaybookDefaultName(id: T4BotPlaybookId, resolve: M = mSource): string {
  switch (id) {
    case "custom-specialist":
      return "";
    case "repo-maintainer":
      return resolve(msg("Repo Maintainer"));
    case "inbox-ops-assistant":
      return resolve(msg("Global Assistant"));
    case "monitor-alert-sentinel":
      return resolve(msg("Monitor & Alert"));
  }
}

export function formatBotPlaybookDefaultSubtitle(
  id: T4BotPlaybookId,
  resolve: M = mSource,
): string {
  switch (id) {
    case "custom-specialist":
      return "";
    case "repo-maintainer":
      return resolve(msg("CI checks, pull requests & repository maintenance"));
    case "inbox-ops-assistant":
      return resolve(msg("Cross-project digests, scheduling & drafted replies"));
    case "monitor-alert-sentinel":
      return resolve(msg("Scheduled health checks, threshold alerts & follow-ups"));
  }
}
