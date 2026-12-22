import { msg } from "gt-react-native";

export type ComposerAttachmentActionId = "photos" | "files" | "camera" | "secret";

export type ComposerAttachmentPreferenceKey =
  | "showPhotoLibraryAction"
  | "showFilesAction"
  | "showCameraAction"
  | "showSecretAction";

export type ComposerAttachmentSettings = Partial<Record<ComposerAttachmentPreferenceKey, boolean>>;

export const COMPOSER_ATTACHMENT_ACTIONS = [
  {
    id: "photos",
    preference: "showPhotoLibraryAction",
    title: msg("Photo Library"),
    image: "photo",
  },
  {
    id: "files",
    preference: "showFilesAction",
    title: msg("Choose Files"),
    image: "folder",
  },
  {
    id: "camera",
    preference: "showCameraAction",
    title: msg("Take Photo or Video"),
    image: "camera",
  },
  {
    id: "secret",
    preference: "showSecretAction",
    title: msg("Add Secret"),
    image: "lock",
  },
] as const satisfies ReadonlyArray<{
  readonly id: ComposerAttachmentActionId;
  readonly preference: ComposerAttachmentPreferenceKey;
  readonly title: string;
  readonly image: string;
}>;

export type ComposerAttachmentActionSpec = (typeof COMPOSER_ATTACHMENT_ACTIONS)[number];

export type ComposerAttachmentSecondaryActionId = "files" | "camera" | "secret";

const SECONDARY_ACTION_ORDER: readonly ComposerAttachmentSecondaryActionId[] = [
  "files",
  "camera",
  "secret",
];

export interface ComposerAttachmentPresentation {
  readonly mode: "none" | "photo-sheet" | "single" | "menu";
  readonly actions: ReadonlyArray<ComposerAttachmentActionSpec>;
  readonly secondaryActions: ReadonlyArray<
    Extract<ComposerAttachmentActionSpec, { readonly id: ComposerAttachmentSecondaryActionId }>
  >;
}

export function resolveComposerAttachmentPresentation(input: {
  readonly settings: ComposerAttachmentSettings | undefined;
  readonly supportsFiles: boolean;
  readonly supportsSecret: boolean;
  readonly supportsNativePhotoSheet: boolean;
}): ComposerAttachmentPresentation {
  const actions = COMPOSER_ATTACHMENT_ACTIONS.filter(({ id, preference }) => {
    if (input.settings?.[preference] === false) return false;
    if (id === "files" && !input.supportsFiles) return false;
    if (id === "secret" && !input.supportsSecret) return false;
    return true;
  });

  if (actions.length === 0) {
    return { mode: "none", actions, secondaryActions: [] };
  }

  const hasPhotos = actions.some((action) => action.id === "photos");
  if (input.supportsNativePhotoSheet && hasPhotos) {
    const byId = new Map(actions.map((action) => [action.id, action]));
    const secondaryActions = SECONDARY_ACTION_ORDER.flatMap((id) => {
      const action = byId.get(id);
      return action && action.id !== "photos" ? [action] : [];
    });
    return {
      mode: "photo-sheet",
      actions,
      secondaryActions,
    };
  }

  return {
    mode: actions.length === 1 ? "single" : "menu",
    actions,
    secondaryActions: [],
  };
}
