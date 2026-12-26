import { useAtomValue } from "@effect/atom-react";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages } from "gt-react-native";
import { cloneElement, type ReactElement } from "react";
import { Pressable, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { canPresentNativePhotoSheet, presentNativePhotoSheet } from "../../native/nativePhotoSheet";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useComposerCamera } from "./ComposerCamera";
import {
  resolveComposerAttachmentPresentation,
  type ComposerAttachmentActionId,
} from "./t4/composerControls";

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "compact" | "regular" | "large";
  readonly supportsFiles?: boolean;
  readonly existingAttachmentCount?: number;
  readonly children?: ReactElement<{ accessibilityLabel: string; onPress: () => void }>;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
  /** Present when the environment can keep a key out of chat. */
  readonly onAddSecret?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { scale } = useAndroidControlSizing();
  const { themeAppearance } = useAppearancePreferences();
  const isCompact = props.size === "compact";
  const { camera, captureMedia } = useComposerCamera();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const settings = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;

  const supportsFiles = Boolean(props.supportsFiles && props.onPickFiles);
  const supportsSecret = Boolean(props.onAddSecret);
  const presentation = resolveComposerAttachmentPresentation({
    settings,
    supportsFiles,
    supportsSecret,
    supportsNativePhotoSheet: canPresentNativePhotoSheet(),
  });

  if (presentation.mode === "none") {
    // Leave the text inset inside the rounded edge when the + button is absent.
    return props.children ? null : <View className={isCompact ? "w-2.5" : "w-3"} />;
  }

  const formatActionTitle = (action: {
    readonly id: ComposerAttachmentActionId;
    readonly title: string;
  }) => m(action.id === "camera" && !props.supportsFiles ? msg("Take Photo") : action.title);

  const menuActions = presentation.actions.map((action) => ({
    id: action.id,
    title: formatActionTitle(action),
    image: action.image,
  }));

  const pick = (id: string) => {
    if (props.disabled || !presentation.actions.some((action) => action.id === id)) return;
    if (id === "camera") void props.onPickMedia({ captureMedia });
    else if (id === "photos") void props.onPickMedia("library");
    else if (id === "files") void props.onPickFiles?.();
    else if (id === "secret") props.onAddSecret?.();
  };

  const openPhotoSheet = () => {
    if (props.disabled) return;
    void KeyboardController.dismiss();
    const maxSelection = Math.max(
      1,
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS - (props.existingAttachmentCount ?? 0),
    );
    void presentNativePhotoSheet({
      allowVideos: Boolean(props.supportsFiles),
      maxSelection,
      appearance: themeAppearance,
      secondaryActions: presentation.secondaryActions.map((action) => ({
        id: action.id,
        title: formatActionTitle(action),
      })),
      strings: {
        recentsTitle: gt`Recents`,
        closeLabel: gt`Close`,
        addCountTemplate: gt`Add %d`,
        limitedAccessBanner: gt`Limited photo access`,
        manageAccessButton: gt`Manage`,
        permissionTitle: gt`Photo Library Access`,
        permissionMessage: gt`Allow photo access to browse recent photos here, or use the system photo picker.`,
        openSystemPickerButton: gt`Use System Picker`,
        openSettingsButton: gt`Open Settings`,
        emptyTitle: gt`No photos yet`,
      },
    })
      .then((result) => {
        if (result.kind === "assets") {
          void props.onPickMedia({
            preselected: [...result.assets],
            cleanupTemporaryUris: true,
          });
        } else if (result.kind === "action") {
          pick(result.action);
        } else if (result.kind === "system-library") {
          void props.onPickMedia("library");
        }
      })
      .catch((error) => {
        console.warn("[composer-attachments] native photo sheet failed, falling back", error);
        void props.onPickMedia("library");
      });
  };

  const single = presentation.mode === "single" ? menuActions[0] : undefined;
  const label = single?.title ?? (props.children ? gt`Add image` : gt`Add attachment`);
  const onPress =
    presentation.mode === "photo-sheet"
      ? openPhotoSheet
      : single
        ? () => pick(single.id)
        : undefined;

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
      {props.disabled || presentation.mode !== "menu" ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={menuActions}
          onPressAction={({ nativeEvent }) => pick(nativeEvent.event)}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
