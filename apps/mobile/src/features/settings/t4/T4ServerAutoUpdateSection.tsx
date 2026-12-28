import type {
  ServerAutoUpdateMode,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { msg, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { ListChoiceRow as SettingsChoiceRow } from "../../../components/ui/ListChoiceRow";
import { SettingsSection } from "../components/SettingsSection";
import { SettingsSwitchRow } from "../components/SettingsSwitchRow";
import { AgentMessageSenderNoteSettings } from "../components/AgentMessageSenderNoteSettings";

const SERVER_AUTO_UPDATE_MODE_CHOICES: ReadonlyArray<{
  readonly mode: ServerAutoUpdateMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "idle",
    label: msg("When idle"),
    description: msg("Stage updates in the background and restart only while the server is idle."),
  },
  {
    mode: "auto",
    label: msg("Auto (idle, then continue)"),
    description: msg(
      "Prefer an idle window; if busy for hours and restart continuation is enabled, apply and resume.",
    ),
  },
  {
    mode: "off",
    label: msg("Manual only"),
    description: msg("Disable automatic updates on headless background services."),
  },
];

const SERVER_AUTO_UPDATE_INTERVAL_CHOICES: ReadonlyArray<{
  readonly minutes: number;
  readonly label: string;
}> = [
  { minutes: 15, label: msg("Every 15 minutes") },
  { minutes: 30, label: msg("Every 30 minutes") },
  { minutes: 60, label: msg("Every hour") },
  { minutes: 120, label: msg("Every 2 hours") },
  { minutes: 360, label: msg("Every 6 hours") },
  { minutes: 1440, label: msg("Daily") },
];

type SettingsTarget = { readonly settings: ServerSettings };

export function T4AgentMessageSenderNoteSection(props: {
  readonly displayTargets: ReadonlyArray<SettingsTarget>;
  readonly disabled: boolean;
  readonly projectSelected: boolean;
  readonly footer: string | undefined;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const reference = props.displayTargets[0] ?? null;
  const senderNoteMode =
    reference !== null &&
    props.displayTargets.every(
      (entry) =>
        entry.settings.agentMessageSenderNote.mode ===
        reference.settings.agentMessageSenderNote.mode,
    )
      ? reference.settings.agentMessageSenderNote.mode
      : null;
  const senderNoteCustomPrefix =
    reference !== null &&
    props.displayTargets.every(
      (entry) =>
        entry.settings.agentMessageSenderNote.customPrefix ===
        reference.settings.agentMessageSenderNote.customPrefix,
    )
      ? reference.settings.agentMessageSenderNote.customPrefix
      : null;

  return (
    <AgentMessageSenderNoteSettings
      mode={senderNoteMode}
      customPrefix={senderNoteCustomPrefix}
      disabled={props.disabled}
      footer={props.footer}
      onChange={props.onChange}
    />
  );
}

export function T4ServerAutoUpdateSection(props: {
  readonly displayTargets: ReadonlyArray<SettingsTarget>;
  readonly disabled: boolean;
  readonly pendingWrites: number;
  readonly footer: string | undefined;
  readonly mixedTrailing: React.ReactNode;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const reference = props.displayTargets[0] ?? null;
  const serverAutoUpdateMode: ServerAutoUpdateMode | null =
    reference !== null &&
    props.displayTargets.every(
      (entry) => entry.settings.serverAutoUpdate.mode === reference.settings.serverAutoUpdate.mode,
    )
      ? reference.settings.serverAutoUpdate.mode
      : null;
  const serverAutoUpdateIntervalMinutes: number | null =
    reference !== null &&
    props.displayTargets.every(
      (entry) =>
        entry.settings.serverAutoUpdate.checkIntervalMinutes ===
        reference.settings.serverAutoUpdate.checkIntervalMinutes,
    )
      ? reference.settings.serverAutoUpdate.checkIntervalMinutes
      : null;
  const serverAutoUpdateDeferTerminals: boolean | null =
    reference !== null &&
    props.displayTargets.every(
      (entry) =>
        entry.settings.serverAutoUpdate.deferWhileTerminalsActive ===
        reference.settings.serverAutoUpdate.deferWhileTerminalsActive,
    )
      ? reference.settings.serverAutoUpdate.deferWhileTerminalsActive
      : null;

  return (
    <>
      <SettingsSection
        title={gt`Background server auto-update`}
        footer={props.footer}
        trailing={
          props.pendingWrites === 0 && serverAutoUpdateMode === null ? props.mixedTrailing : null
        }
      >
        {SERVER_AUTO_UPDATE_MODE_CHOICES.map((choice, index) => (
          <SettingsChoiceRow
            key={choice.mode}
            label={m(choice.label)}
            description={m(choice.description)}
            selected={serverAutoUpdateMode === choice.mode}
            separated={index > 0}
            disabled={props.disabled}
            onPress={() => props.onChange({ serverAutoUpdate: { mode: choice.mode } })}
          />
        ))}
        {serverAutoUpdateMode !== "off" ? (
          <View className="border-t border-border-subtle">
            <SettingsSwitchRow
              icon="terminal"
              label={gt`Wait for active terminals`}
              subtitle={gt`Postpone automatic server restarts while a terminal is running a command.`}
              value={serverAutoUpdateDeferTerminals}
              disabled={props.disabled}
              onValueChange={(value) =>
                props.onChange({ serverAutoUpdate: { deferWhileTerminalsActive: value } })
              }
            />
          </View>
        ) : null}
      </SettingsSection>
      {serverAutoUpdateMode !== "off" ? (
        <SettingsSection
          title={gt`Server update check frequency`}
          trailing={
            props.pendingWrites === 0 && serverAutoUpdateIntervalMinutes === null
              ? props.mixedTrailing
              : null
          }
        >
          {SERVER_AUTO_UPDATE_INTERVAL_CHOICES.map((choice, index) => (
            <SettingsChoiceRow
              key={choice.minutes}
              label={m(choice.label)}
              selected={serverAutoUpdateIntervalMinutes === choice.minutes}
              separated={index > 0}
              disabled={props.disabled}
              onPress={() =>
                props.onChange({ serverAutoUpdate: { checkIntervalMinutes: choice.minutes } })
              }
            />
          ))}
        </SettingsSection>
      ) : null}
    </>
  );
}
