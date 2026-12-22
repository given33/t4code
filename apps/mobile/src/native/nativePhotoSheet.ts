import { requireOptionalNativeModule } from "expo";
import type { ImagePickerAsset } from "expo-image-picker";
import { Platform } from "react-native";

export type NativePhotoSheetSecondaryActionId = "files" | "camera" | "secret";

export interface NativePhotoSheetSecondaryAction {
  readonly id: NativePhotoSheetSecondaryActionId;
  readonly title: string;
}

export interface NativePhotoSheetStrings {
  readonly recentsTitle: string;
  readonly closeLabel: string;
  readonly addCountTemplate: string;
  readonly limitedAccessBanner: string;
  readonly manageAccessButton: string;
  readonly permissionTitle: string;
  readonly permissionMessage: string;
  readonly openSystemPickerButton: string;
  readonly openSettingsButton: string;
  readonly emptyTitle: string;
}

export interface NativePhotoSheetOptions {
  readonly allowVideos: boolean;
  readonly maxSelection: number;
  readonly appearance: "light" | "dark";
  readonly secondaryActions: ReadonlyArray<NativePhotoSheetSecondaryAction>;
  readonly strings: NativePhotoSheetStrings;
}

export type NativePhotoSheetResult =
  | { readonly kind: "cancel" }
  | { readonly kind: "system-library" }
  | { readonly kind: "action"; readonly action: NativePhotoSheetSecondaryActionId }
  | { readonly kind: "assets"; readonly assets: ReadonlyArray<ImagePickerAsset> };

interface T3NativePhotoSheetModule {
  presentPhotoSheet?: (optionsJson: string) => Promise<Record<string, unknown>>;
}

function getNativeModule(): T3NativePhotoSheetModule | null {
  if (Platform.OS !== "ios") return null;
  try {
    return requireOptionalNativeModule<T3NativePhotoSheetModule>("T3NativeControls");
  } catch {
    return null;
  }
}

export function canPresentNativePhotoSheet(): boolean {
  return typeof getNativeModule()?.presentPhotoSheet === "function";
}

function parseAsset(raw: unknown): ImagePickerAsset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.uri !== "string" || entry.uri.length === 0) return null;
  return {
    uri: entry.uri,
    width: typeof entry.width === "number" ? entry.width : 0,
    height: typeof entry.height === "number" ? entry.height : 0,
    type: entry.type === "video" ? "video" : "image",
    fileName: typeof entry.fileName === "string" ? entry.fileName : null,
    mimeType: typeof entry.mimeType === "string" ? entry.mimeType : undefined,
    fileSize: typeof entry.fileSize === "number" ? entry.fileSize : undefined,
  };
}

let presentingPhotoSheet = false;

export async function presentNativePhotoSheet(
  options: NativePhotoSheetOptions,
): Promise<NativePhotoSheetResult> {
  if (presentingPhotoSheet) {
    return { kind: "cancel" };
  }
  const nativeModule = getNativeModule();
  if (typeof nativeModule?.presentPhotoSheet !== "function") {
    return { kind: "system-library" };
  }
  presentingPhotoSheet = true;
  try {
    const raw = await nativeModule.presentPhotoSheet(
      JSON.stringify({
        allowVideos: options.allowVideos,
        maxSelection: Math.max(1, Math.floor(options.maxSelection)),
        appearance: options.appearance,
        secondaryActions: options.secondaryActions.map((action) => ({
          id: action.id,
          title: action.title,
        })),
        strings: options.strings,
      }),
    );

    if (raw?.kind === "system-library") {
      return { kind: "system-library" };
    }
    if (
      raw?.kind === "action" &&
      (raw.action === "files" || raw.action === "camera" || raw.action === "secret")
    ) {
      return { kind: "action", action: raw.action };
    }
    if (raw?.kind === "assets" && Array.isArray(raw.assets)) {
      const assets = raw.assets
        .map(parseAsset)
        .filter((asset): asset is ImagePickerAsset => asset !== null);
      return assets.length > 0 ? { kind: "assets", assets } : { kind: "cancel" };
    }
    return { kind: "cancel" };
  } finally {
    presentingPhotoSheet = false;
  }
}
