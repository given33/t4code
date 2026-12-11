import { msg } from "gt-react-native";
import { Platform } from "react-native";

import type { MessageResolver } from "../../../i18n/messages";
import { icloudBackup } from "../../../persistence/icloud-backup";

const T4_ACCOUNT = msg("T4 Account");
const CONFIGURE = msg("Configure");
const ICLOUD_BACKUP = msg("iCloud Backup");
const ON = msg("On");
const OFF = msg("Off");

/** T4 rows for the Settings list's connections group. */
export function t4ConnectionRows(input: {
  readonly m: MessageResolver;
  readonly onOpenAccount?: () => void;
}) {
  const { m } = input;
  return [
    ...(input.onOpenAccount === undefined
      ? []
      : [
          {
            id: "account",
            icon: "person.crop.circle" as const,
            label: m(T4_ACCOUNT),
            value: m(CONFIGURE),
            onPress: input.onOpenAccount,
          },
        ]),
    ...(Platform.OS === "ios"
      ? [
          {
            id: "SettingsICloudBackup",
            icon: "cloud" as const,
            label: m(ICLOUD_BACKUP),
            value: m(icloudBackup.readConfig().enabled ? ON : OFF),
            target: "SettingsICloudBackup" as const,
          },
        ]
      : []),
  ];
}
