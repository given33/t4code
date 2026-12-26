import { msg } from "gt-react-native";

import type { MessageResolver } from "../../../i18n/messages";

const T4_ACCOUNT = msg("T4 Account");
const CONFIGURE = msg("Configure");

export function t4AccountRow(m: MessageResolver, onPress: () => void) {
  return {
    id: "account",
    icon: "person.crop.circle" as const,
    label: m(T4_ACCOUNT),
    value: m(CONFIGURE),
    onPress,
  };
}
