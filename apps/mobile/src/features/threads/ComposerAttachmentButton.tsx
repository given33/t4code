import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react-native";
import { cloneElement, type ReactElement } from "react";
import { Pressable, View } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useComposerCamera } from "./ComposerCamera";
import { COMPOSER_ATTACHMENT_ACTIONS } from "./t4/composerControls";

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "compact" | "regular" | "large";
  readonly supportsFiles?: boolean;
  readonly children?: ReactElement<{ accessibilityLabel: string; onPress: () => void }>;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
  /** Present when the environment can keep a key out of chat. */
  readonly onAddSecret?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const isCompact = props.size === "compact";
  const { camera, captureMedia } = useComposerCamera();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const settings = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const attachmentActions = COMPOSER_ATTACHMENT_ACTIONS.filter(
    ({ id, preference }) =>
      settings?.[preference] !== false &&
      (id !== "files" || (props.supportsFiles && props.onPickFiles)),
  ).map(({ id, title, image }) => ({
    id,
    title: m(id === "camera" && !props.supportsFiles ? msg("Take Photo") : title),
    image,
  }));
  const actions = props.onAddSecret
    ? [
        ...attachmentActions,
        { id: "secret" as const, title: msg("Add Secret"), image: "lock" as const },
      ]
    : attachmentActions;
  if (actions.length === 0) {
    // Leave the text inset inside the rounded edge when the + button is absent.
    return props.children ? null : <View className={isCompact ? "w-2.5" : "w-3"} />;
  }
  const pick = (id: string) => {
    if (props.disabled || !actions.some((action) => action.id === id)) return;
    if (id === "camera") void props.onPickMedia({ captureMedia });
    else if (id === "photos") void props.onPickMedia("library");
    else if (id === "files") void props.onPickFiles?.();
    else if (id === "secret") props.onAddSecret?.();
  };
  const single = actions.length === 1 ? actions[0] : undefined;
  const label = single?.title ?? (props.children ? gt`Add image` : gt`Add attachment`);
  const onPress = single ? () => pick(single.id) : undefined;
  const button = props.children ? (
    onPress ? (
      cloneElement(props.children, { accessibilityLabel: label, onPress })
    ) : (
      props.children
    )
  ) : (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      accessibilityState={{ disabled: props.disabled }}
      className={
        isCompact
          ? "size-[38px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
          : "size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      }
      disabled={props.disabled}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : isCompact ? 18 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  return (
    <>
      {camera}
      {props.disabled || single ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={actions}
          onPressAction={({ nativeEvent }) => pick(nativeEvent.event)}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
