import { describe, expect, it } from "vite-plus/test";

import { resolveComposerAttachmentPresentation } from "./composerControls";

describe("resolveComposerAttachmentPresentation", () => {
  it("opens the native photo sheet on iOS with files, camera, and secret in order by default", () => {
    const result = resolveComposerAttachmentPresentation({
      settings: undefined,
      supportsFiles: true,
      supportsSecret: true,
      supportsNativePhotoSheet: true,
    });
    expect(result.mode).toBe("photo-sheet");
    expect(result.secondaryActions.map((a) => a.id)).toEqual(["files", "camera", "secret"]);
  });

  it("filters unsupported and disabled secondary actions in photo-sheet mode", () => {
    const result = resolveComposerAttachmentPresentation({
      settings: { showCameraAction: false },
      supportsFiles: false,
      supportsSecret: true,
      supportsNativePhotoSheet: true,
    });
    expect(result.mode).toBe("photo-sheet");
    expect(result.secondaryActions.map((a) => a.id)).toEqual(["secret"]);

    const photosOnly = resolveComposerAttachmentPresentation({
      settings: { showCameraAction: false, showFilesAction: false, showSecretAction: false },
      supportsFiles: true,
      supportsSecret: true,
      supportsNativePhotoSheet: true,
    });
    expect(photosOnly.mode).toBe("photo-sheet");
    expect(photosOnly.secondaryActions).toEqual([]);
  });

  it("falls back to single or menu when photo library is disabled on iOS", () => {
    const multiple = resolveComposerAttachmentPresentation({
      settings: { showPhotoLibraryAction: false },
      supportsFiles: true,
      supportsSecret: true,
      supportsNativePhotoSheet: true,
    });
    expect(multiple.mode).toBe("menu");
    expect(multiple.actions.map((a) => a.id)).toEqual(["files", "camera", "secret"]);

    const single = resolveComposerAttachmentPresentation({
      settings: {
        showPhotoLibraryAction: false,
        showFilesAction: false,
        showSecretAction: false,
      },
      supportsFiles: true,
      supportsSecret: true,
      supportsNativePhotoSheet: true,
    });
    expect(single.mode).toBe("single");
    expect(single.actions.map((a) => a.id)).toEqual(["camera"]);
  });

  it("keeps menu/single/none behavior when native photo sheet is unavailable (Android)", () => {
    const allEnabled = resolveComposerAttachmentPresentation({
      settings: undefined,
      supportsFiles: true,
      supportsSecret: true,
      supportsNativePhotoSheet: false,
    });
    expect(allEnabled.mode).toBe("menu");
    expect(allEnabled.secondaryActions).toEqual([]);

    const photosOnly = resolveComposerAttachmentPresentation({
      settings: { showCameraAction: false, showFilesAction: false, showSecretAction: false },
      supportsFiles: true,
      supportsSecret: true,
      supportsNativePhotoSheet: false,
    });
    expect(photosOnly.mode).toBe("single");
    expect(photosOnly.actions.map((a) => a.id)).toEqual(["photos"]);

    const none = resolveComposerAttachmentPresentation({
      settings: {
        showPhotoLibraryAction: false,
        showCameraAction: false,
        showFilesAction: false,
        showSecretAction: false,
      },
      supportsFiles: true,
      supportsSecret: true,
      supportsNativePhotoSheet: true,
    });
    expect(none.mode).toBe("none");
    expect(none.actions).toEqual([]);
  });
});
