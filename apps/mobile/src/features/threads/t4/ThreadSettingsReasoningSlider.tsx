import type { getPromptControlledTraits } from "@t3tools/client-runtime/model-traits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { getProviderOptionCurrentValue } from "@t3tools/shared/model";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import * as Dialog from "../../../components/ui/Dialog";
import { AppText as Text } from "../../../components/ui/AppText";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { MobileReasoningPowerSlider } from "../MobileReasoningPowerSlider";
import { selectableChoices } from "../thread-settings-options";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;

export function T4ReasoningSliderRow(props: {
  readonly descriptor: SelectDescriptor;
  readonly session: {
    readonly promptTraits: ReturnType<typeof getPromptControlledTraits>;
    readonly displayedModelSelection: ModelSelection | null;
    readonly reportedModelSelection: ModelSelection | null;
    readonly applyOptionChange: (id: string, value: string | boolean) => void;
  };
}) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const { descriptor, session } = props;
  const choices = selectableChoices(descriptor).map((choice) => ({
    id: choice.id,
    label: choice.label,
  }));
  const isPrimary = descriptor.id === session.promptTraits.primarySelectDescriptor?.id;
  const current = getProviderOptionCurrentValue(
    descriptor,
    session.displayedModelSelection,
    session.reportedModelSelection,
  );
  const selectedId =
    session.promptTraits.ultrathinkPromptControlled && isPrimary
      ? "ultrathink"
      : typeof current === "string"
        ? current
        : (choices[0]?.id ?? "");
  const locked = session.promptTraits.ultrathinkInBodyText && isPrimary;
  const selectedIndex = Math.max(
    0,
    choices.findIndex((choice) => choice.id === selectedId),
  );
  const lockedMessage = gt`Your prompt contains "ultrathink" in the text. Remove it to change this option.`;

  return (
    <View className="border-b border-border-subtle bg-grouped-card px-4 pb-2.5 pt-2">
      <View className="mb-1 flex-row items-center justify-between gap-2">
        <Text className="text-sm font-t3-medium text-foreground">{descriptor.label}</Text>
        <Text className="text-sm tabular-nums text-foreground-muted" numberOfLines={1}>
          {`${choices[selectedIndex]?.label ?? ""} / ${selectedIndex + 1} of ${choices.length}`}
        </Text>
      </View>
      {locked ? <Text className="mb-1 text-2xs text-foreground-muted">{lockedMessage}</Text> : null}
      <MobileReasoningPowerSlider
        ariaLabel={descriptor.label}
        choices={choices}
        selectedId={selectedId}
        isDarkMode={themeAppearance === "dark"}
        disabled={locked}
        onSelect={(nextId) => {
          if (locked) {
            Dialog.alert(gt`Reasoning controlled by prompt`, lockedMessage);
            return;
          }
          session.applyOptionChange(descriptor.id, nextId);
        }}
      />
    </View>
  );
}
