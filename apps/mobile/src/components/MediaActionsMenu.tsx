import { MenuView } from "@react-native-menu/menu";
import type { MediaActionId } from "@t3tools/client-runtime/media-actions";
import { useGT } from "gt-react-native";
import type { ReactElement } from "react";
import { Platform, View, type PressableProps, type StyleProp, type ViewStyle } from "react-native";

import type { useMediaActions } from "../state/mediaActions";
import { SymbolView } from "./ui/AppSymbol";
import { Menu } from "./ui/Menu";

const IOS_MEDIA_ACTION_ICONS: Record<MediaActionId | "add-to-chat", string> = {
  "quote-image": "quote.bubble",
  "add-to-chat": "plus.bubble",
  "copy-image": "doc.on.doc",
  "copy-video-frame": "doc.on.doc",
  "copy-file": "doc.on.doc",
  "copy-full-path": "doc.on.doc",
  "copy-relative-path": "doc.on.doc",
  "copy-url": "link",
  "open-file": "doc.text",
  "save-to-library": "square.and.arrow.down",
  save: "square.and.arrow.up",
};

export function MediaActionsMenu(props: {
  readonly media: ReturnType<typeof useMediaActions>;
  readonly inModal?: boolean;
  readonly openOnLongPress?: boolean;
  readonly children?: ReactElement<PressableProps> | ReactElement;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  if (props.media.actions.length === 0) return props.children ?? null;
  // Android's normal anchored menu lives in the app-root portal, behind native modals.
  const nativeAndroidMenu = props.inModal && Platform.OS === "android";
  const MediaMenu = nativeAndroidMenu ? MenuView : Menu;
  return (
    <MediaMenu
      style={props.style}
      shouldOpenOnLongPress={props.openOnLongPress ?? props.children !== undefined}
      actions={props.media.actions.map(({ id, title, disabled }) => ({
        id,
        title,
        image: Platform.OS === "ios" ? IOS_MEDIA_ACTION_ICONS[id] : undefined,
        attributes: { disabled: disabled ?? false },
      }))}
      onPressAction={({ nativeEvent }) => {
        props.media.actions.find(({ id }) => id === nativeEvent.event)?.run();
      }}
    >
      {props.children ?? (
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={gt`Media actions`}
          className="min-h-[44px] min-w-[44px] items-center justify-center rounded-md bg-black/60 android:min-h-[48px] android:min-w-[48px]"
        >
          <SymbolView name="ellipsis" size={20} tintColor="#ffffff" type="monochrome" />
        </View>
      )}
    </MediaMenu>
  );
}
