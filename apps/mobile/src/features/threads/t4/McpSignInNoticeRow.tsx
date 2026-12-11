import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View, type ColorValue } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { THREAD_WORK_ROW_MIN_HEIGHT } from "../../../lib/layout";
import { WorkLogLabel, WorkLogPressable } from "../work-log-layout";

export function McpSignInNoticeRow(props: {
  readonly server: string;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly copied: boolean;
  readonly iconColor: ColorValue;
  readonly onDismiss: (() => void) | undefined;
  readonly onOpen: () => void;
  readonly onCopy: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <View className="overflow-hidden">
      <View
        className="flex-row items-center gap-1.5"
        style={{ minHeight: THREAD_WORK_ROW_MIN_HEIGHT }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Dismiss ${{ server: props.server }} sign-in notice`}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 6 }}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onDismiss?.();
          }}
          className="h-6 w-6 shrink-0 items-center justify-center rounded-full active:bg-subtle active:opacity-70"
        >
          <SymbolView
            name={{ ios: "xmark", android: "close" }}
            size={14}
            weight="medium"
            tintColor={props.iconColor}
            type="monochrome"
          />
        </Pressable>
        <WorkLogPressable
          className="min-w-0 flex-1"
          accessibilityRole="button"
          accessibilityLabel={props.accessibilityLabel}
          accessibilityHint={gt`Opens the sign-in. Long press to copy.`}
          onPress={() => {
            void Haptics.selectionAsync();
            props.onOpen();
          }}
          onLongPress={props.onCopy}
        >
          <WorkLogLabel tone="default">{props.label}</WorkLogLabel>
          <View className="shrink-0 flex-row items-center gap-px">
            {props.copied ? (
              <Text className="pr-1 font-t3-medium text-3xs text-adaptive-emerald-600-400">
                <T>Copied</T>
              </Text>
            ) : (
              <Text className="pr-1 font-t3-medium text-sm text-primary-text">
                <T>Sign in</T>
              </Text>
            )}
            <View className="h-4 w-4 items-center justify-center" />
          </View>
        </WorkLogPressable>
      </View>
      {props.children}
    </View>
  );
}
