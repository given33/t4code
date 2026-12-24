import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString, TrimmedString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import type { ProviderSettingsFormOption } from "../settings.ts";

export const SidebarWorkingShelfPosition = Schema.Literals(["top", "bottom"]);
export type SidebarWorkingShelfPosition = typeof SidebarWorkingShelfPosition.Type;
const DEFAULT_SIDEBAR_WORKING_SHELF_POSITION: SidebarWorkingShelfPosition = "top";

export const MentionCategoryMode = Schema.Literals(["always", "search-only", "off"]);
export type MentionCategoryMode = typeof MentionCategoryMode.Type;

export const MentionModelMode = Schema.Literals(["all", "favorites", "search-only", "off"]);
export type MentionModelMode = typeof MentionModelMode.Type;

export const MentionMenuSettings = Schema.Struct({
  threads: MentionCategoryMode.pipe(Schema.withDecodingDefault(Effect.succeed("always" as const))),
  machines: MentionCategoryMode.pipe(Schema.withDecodingDefault(Effect.succeed("always" as const))),
  models: MentionModelMode.pipe(Schema.withDecodingDefault(Effect.succeed("favorites" as const))),
  files: MentionCategoryMode.pipe(Schema.withDecodingDefault(Effect.succeed("off" as const))),
});
export type MentionMenuSettings = typeof MentionMenuSettings.Type;

export const DEFAULT_MENTION_MENU_SETTINGS: MentionMenuSettings = {
  threads: "always",
  machines: "always",
  models: "favorites",
  files: "off",
};

export const DEFAULT_MOBILE_MENTION_MENU_SETTINGS: MentionMenuSettings = {
  threads: "always",
  machines: "always",
  models: "search-only",
  files: "off",
};

export const ANTIGRAVITY_USAGE_PROBE_MODES = [
  { value: "off", label: "Off (ACP only, recommended)" },
  { value: "manual", label: "Manual refresh via agy CLI" },
  { value: "auto", label: "Automatic via agy CLI" },
] as const satisfies ReadonlyArray<ProviderSettingsFormOption>;
export const AntigravityUsageProbeMode = Schema.Literals(
  ANTIGRAVITY_USAGE_PROBE_MODES.map((mode) => mode.value),
);
export type AntigravityUsageProbeMode = typeof AntigravityUsageProbeMode.Type;

export const DEFAULT_ANTIGRAVITY_USAGE_PROBE_INTERVAL_MINUTES = "60" as const;
export const ANTIGRAVITY_USAGE_PROBE_INTERVAL_OPTIONS = [
  { value: "15", label: "Every 15 minutes" },
  { value: "30", label: "Every 30 minutes" },
  { value: "60", label: "Every 1 hour (recommended)" },
  { value: "120", label: "Every 2 hours" },
  { value: "240", label: "Every 4 hours" },
  { value: "360", label: "Every 6 hours" },
  { value: "720", label: "Every 12 hours" },
  { value: "1440", label: "Every 24 hours" },
] as const satisfies ReadonlyArray<ProviderSettingsFormOption>;
export const AntigravityUsageProbeIntervalMinutes = Schema.Literals(
  ANTIGRAVITY_USAGE_PROBE_INTERVAL_OPTIONS.map((option) => option.value),
);
export type AntigravityUsageProbeIntervalMinutes = typeof AntigravityUsageProbeIntervalMinutes.Type;

/** Antigravity's opt-in quota checks through the official agy CLI; spread into its settings. */
export const AntigravityUsageProbeFields = {
  usageProbeMode: AntigravityUsageProbeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("off" as const)),
    Schema.annotateKey({
      title: "Quota checks",
      description:
        "Off uses ACP only with zero extra CLI calls. Manual runs the official agy CLI `/usage` command only when you click Refresh. Automatic also runs it on your chosen interval, backing off after failures.",
      providerSettingsForm: {
        control: "select",
        options: ANTIGRAVITY_USAGE_PROBE_MODES,
        clearWhenEmpty: "omit",
      },
    }),
  ),
  usageProbeIntervalMinutes: AntigravityUsageProbeIntervalMinutes.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_ANTIGRAVITY_USAGE_PROBE_INTERVAL_MINUTES)),
    Schema.annotateKey({
      title: "Auto-refresh interval",
      description:
        "How often automatic quota checks run. Longer intervals (1–2 hours or more) reduce Google account risk.",
      providerSettingsForm: {
        control: "select",
        options: ANTIGRAVITY_USAGE_PROBE_INTERVAL_OPTIONS,
        defaultValue: DEFAULT_ANTIGRAVITY_USAGE_PROBE_INTERVAL_MINUTES,
        clearWhenEmpty: "omit",
        visibleWhen: { field: "usageProbeMode", values: ["auto"] },
      },
    }),
  ),
};
export const ANTIGRAVITY_USAGE_PROBE_FIELD_ORDER = [
  "usageProbeMode",
  "usageProbeIntervalMinutes",
] as const;

export const AgentMessageSenderNoteMode = Schema.Literals(["off", "default", "custom"]);
export type AgentMessageSenderNoteMode = typeof AgentMessageSenderNoteMode.Type;

export const AGENT_MESSAGE_SENDER_NOTE_MAX_CHARS = 500;

export const AgentMessageSenderNoteSettings = Schema.Struct({
  mode: AgentMessageSenderNoteMode.pipe(Schema.withDecodingDefault(Effect.succeed("off" as const))),
  customPrefix: TrimmedString.pipe(
    Schema.check(Schema.isMaxLength(AGENT_MESSAGE_SENDER_NOTE_MAX_CHARS)),
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
});
export type AgentMessageSenderNoteSettings = typeof AgentMessageSenderNoteSettings.Type;

export const ServerAutoUpdateMode = Schema.Literals(["off", "idle", "auto"]);
export type ServerAutoUpdateMode = typeof ServerAutoUpdateMode.Type;

export const DEFAULT_SERVER_AUTO_UPDATE_MODE: ServerAutoUpdateMode = "idle";
export const MIN_SERVER_AUTO_UPDATE_INTERVAL_MINUTES = 5;
export const MAX_SERVER_AUTO_UPDATE_INTERVAL_MINUTES = 1440;
export const DEFAULT_SERVER_AUTO_UPDATE_INTERVAL_MINUTES = 60;
export const MIN_SERVER_AUTO_UPDATE_IDLE_MINUTES = 1;
export const MAX_SERVER_AUTO_UPDATE_IDLE_MINUTES = 240;
export const DEFAULT_SERVER_AUTO_UPDATE_IDLE_MINUTES = 5;
export const DEFAULT_SERVER_AUTO_UPDATE_DEFER_TERMINALS = true;

export const ServerAutoUpdateIntervalMinutes = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_SERVER_AUTO_UPDATE_INTERVAL_MINUTES,
    maximum: MAX_SERVER_AUTO_UPDATE_INTERVAL_MINUTES,
  }),
);
export const ServerAutoUpdateIdleMinutes = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_SERVER_AUTO_UPDATE_IDLE_MINUTES,
    maximum: MAX_SERVER_AUTO_UPDATE_IDLE_MINUTES,
  }),
);

export const DEFAULT_SERVER_AUTO_UPDATE_SETTINGS = {
  mode: DEFAULT_SERVER_AUTO_UPDATE_MODE,
  checkIntervalMinutes: DEFAULT_SERVER_AUTO_UPDATE_INTERVAL_MINUTES,
  idleDelayMinutes: DEFAULT_SERVER_AUTO_UPDATE_IDLE_MINUTES,
  deferWhileTerminalsActive: DEFAULT_SERVER_AUTO_UPDATE_DEFER_TERMINALS,
} as const;

export const ServerAutoUpdateSettings = Schema.Struct({
  mode: ServerAutoUpdateMode.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SERVER_AUTO_UPDATE_MODE)),
  ),
  checkIntervalMinutes: ServerAutoUpdateIntervalMinutes.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SERVER_AUTO_UPDATE_INTERVAL_MINUTES)),
  ),
  idleDelayMinutes: ServerAutoUpdateIdleMinutes.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SERVER_AUTO_UPDATE_IDLE_MINUTES)),
  ),
  deferWhileTerminalsActive: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SERVER_AUTO_UPDATE_DEFER_TERMINALS)),
  ),
}).pipe(Schema.withDecodingDefault(Effect.succeed({ ...DEFAULT_SERVER_AUTO_UPDATE_SETTINGS })));
export type ServerAutoUpdateSettings = typeof ServerAutoUpdateSettings.Type;

export const ServerAutoUpdateSettingsPatch = Schema.Struct({
  mode: Schema.optionalKey(ServerAutoUpdateMode),
  checkIntervalMinutes: Schema.optionalKey(ServerAutoUpdateIntervalMinutes),
  idleDelayMinutes: Schema.optionalKey(ServerAutoUpdateIdleMinutes),
  deferWhileTerminalsActive: Schema.optionalKey(Schema.Boolean),
});
export type ServerAutoUpdateSettingsPatch = typeof ServerAutoUpdateSettingsPatch.Type;

export const UsageLimitsAccountDisplayPreference = Schema.Struct({
  hidden: Schema.optionalKey(Schema.Boolean),
  alias: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  hiddenMetrics: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(32)),
  ),
});
export type UsageLimitsAccountDisplayPreference = typeof UsageLimitsAccountDisplayPreference.Type;

export const UsageLimitsCardDisplayPreference = Schema.Struct({
  hidden: Schema.optionalKey(Schema.Boolean),
  maxVisibleAccounts: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  ),
  accountOrder: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(40)),
  ),
  accounts: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, UsageLimitsAccountDisplayPreference),
  ),
});
export type UsageLimitsCardDisplayPreference = typeof UsageLimitsCardDisplayPreference.Type;

export const UsageLimitsDisplayPreferences = Schema.Struct({
  updatedAt: Schema.optionalKey(Schema.Number),
  cardOrder: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(80))),
  cards: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, UsageLimitsCardDisplayPreference)),
});
export type UsageLimitsDisplayPreferences = typeof UsageLimitsDisplayPreferences.Type;

export const UsageLimitsDisplayPreferencesPatch = Schema.Struct({
  updatedAt: Schema.optionalKey(Schema.Number),
  cardOrder: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(80))),
  cards: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, Schema.NullOr(UsageLimitsCardDisplayPreference)),
  ),
});
export type UsageLimitsDisplayPreferencesPatch = typeof UsageLimitsDisplayPreferencesPatch.Type;

/** T4 per-device client settings, spread into `ClientSettingsSchema`. */
export const T4ClientSettingsFields = {
  keepRunningInTray: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  historySwipeNavigation: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  wheelZoomEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  mentionMenu: MentionMenuSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_MENTION_MENU_SETTINGS)),
  ),
  sidebarWorkingShelfPosition: SidebarWorkingShelfPosition.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_WORKING_SHELF_POSITION)),
  ),
  rememberProjectModelAndMode: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  menuBarIconEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
};

export const T4ClientSettingsPatchFields = {
  keepRunningInTray: Schema.optionalKey(Schema.Boolean),
  historySwipeNavigation: Schema.optionalKey(Schema.Boolean),
  wheelZoomEnabled: Schema.optionalKey(Schema.Boolean),
  mentionMenu: Schema.optionalKey(MentionMenuSettings),
  sidebarWorkingShelfPosition: Schema.optionalKey(SidebarWorkingShelfPosition),
  rememberProjectModelAndMode: Schema.optionalKey(Schema.Boolean),
  menuBarIconEnabled: Schema.optionalKey(Schema.Boolean),
};

/** T4 server settings, spread into `ServerSettings`. */
export const T4ServerSettingsFields = {
  /** Background self-update policy for headless `boot-service` servers (ignored on desktop). */
  serverAutoUpdate: ServerAutoUpdateSettings,
  /** Base URL of the OpenAI-compatible transcription endpoint, including the version path (e.g. `https://host/v1`). */
  cloudSpeechCustomBaseUrl: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  fallbackToAvailableAccounts: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /** Off keeps provider usage out of agent context. */
  agentUsageLimitsVisible: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  fallbackOnUsageLimit: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  agentMessageSenderNote: AgentMessageSenderNoteSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /** Cross-device Usage Limits card order, visibility, account aliases/order, and per-account metric filters. */
  usageLimitsDisplay: UsageLimitsDisplayPreferences.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /** Cross-device user-defined ordering of agent provider instances in Settings and Model Pickers. */
  providerInstanceOrder: Schema.Array(ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
};

export const T4ServerSettingsPatchFields = {
  serverAutoUpdate: Schema.optionalKey(ServerAutoUpdateSettingsPatch),
  cloudSpeechCustomBaseUrl: Schema.optionalKey(Schema.String),
  fallbackToAvailableAccounts: Schema.optionalKey(Schema.Boolean),
  agentUsageLimitsVisible: Schema.optionalKey(Schema.Boolean),
  fallbackOnUsageLimit: Schema.optionalKey(Schema.Boolean),
  agentMessageSenderNote: Schema.optionalKey(
    Schema.Struct({
      mode: Schema.optionalKey(AgentMessageSenderNoteMode),
      customPrefix: Schema.optionalKey(
        TrimmedString.pipe(Schema.check(Schema.isMaxLength(AGENT_MESSAGE_SENDER_NOTE_MAX_CHARS))),
      ),
    }),
  ),
  usageLimitsDisplay: Schema.optionalKey(UsageLimitsDisplayPreferencesPatch),
  providerInstanceOrder: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
};
