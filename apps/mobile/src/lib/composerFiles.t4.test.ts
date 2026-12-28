import type { ImagePickerAsset } from "expo-image-picker";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const imageFiles = new Map<string, string>();

const mocks = vi.hoisted(() => ({
  documentUri: "file:///documents",
  cacheUri: "file:///caches",
  pickFile: vi.fn(),
  pickMedia: vi.fn(),
  takePhoto: vi.fn(),
  requestCameraPermission: vi.fn(),
  copy: vi.fn(),
  delete: vi.fn(),
  open: vi.fn(),
  size: vi.fn(),
  readBase64: vi.fn(),
  manipulate: vi.fn(),
}));

vi.mock("expo-file-system", () => {
  class Directory {
    readonly uri: string;
    constructor(root: string | { readonly uri: string }, name: string) {
      this.uri = `${typeof root === "string" ? root : root.uri}/${name}`;
    }
    create(): void {}
  }

  class File {
    readonly uri: string;
    constructor(source: string | Directory, name?: string) {
      this.uri = source instanceof Directory ? `${source.uri}/${name}` : source;
    }
    get exists(): boolean {
      return true;
    }
    get size(): number | null {
      return mocks.size(this.uri) ?? null;
    }
    get name(): string {
      return this.uri.split("/").at(-1) ?? "";
    }
    get type(): string {
      return "video/quicktime";
    }
    create(): void {}
    open(mode: string) {
      return mocks.open(this.uri, mode);
    }
    async copy(destination: File): Promise<void> {
      await mocks.copy(this.uri, destination.uri);
      const bytes = imageFiles.get(this.uri);
      if (bytes !== undefined) imageFiles.set(destination.uri, bytes);
    }
    async base64(): Promise<string> {
      return mocks.readBase64(this.uri);
    }
    delete(): void {
      mocks.delete(this.uri);
    }
  }

  return {
    Directory,
    File,
    FileMode: { ReadOnly: "r", WriteOnly: "w" },
    Paths: {
      get document() {
        return { uri: mocks.documentUri };
      },
      get cache() {
        return { uri: mocks.cacheUri };
      },
    },
  };
});

vi.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: mocks.pickMedia,
  launchCameraAsync: mocks.takePhoto,
  requestCameraPermissionsAsync: mocks.requestCameraPermission,
}));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: mocks.pickFile }));
vi.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg", PNG: "png", WEBP: "webp" },
  ImageManipulator: { manipulate: mocks.manipulate },
}));
vi.mock("./uuid", () => ({ uuidv4: () => "attachment-id" }));

import { pickComposerFiles, pickComposerMedia } from "./composerImages";
import { isForegroundHandoffActive } from "./foreground-handoff";

const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+XQAAAAASUVORK5CYII=";

describe("composer file attachments (T4)", () => {
  const shot: ImagePickerAsset = {
    uri: "file:///camera/shot.jpg",
    type: "image",
    fileName: "shot.jpg",
    mimeType: "image/jpeg",
    fileSize: 12,
    width: 100,
    height: 100,
  };

  beforeEach(() => {
    imageFiles.clear();
    mocks.pickFile.mockReset();
    mocks.pickMedia.mockReset();
    mocks.takePhoto.mockReset();
    mocks.requestCameraPermission.mockReset();
    mocks.requestCameraPermission.mockResolvedValue({ granted: true });
    mocks.copy.mockReset();
    mocks.delete.mockReset();
    mocks.open.mockReset();
    mocks.size.mockReset();
    mocks.readBase64.mockReset();
    mocks.manipulate.mockReset();
    mocks.open.mockImplementation((uri: string) => {
      const encoded = imageFiles.get(uri);
      if (encoded === undefined) return undefined;
      const bytes = Uint8Array.from(Buffer.from(encoded, "base64"));
      let offset = 0;
      return {
        readBytes: async (length: number) => {
          const slice = bytes.subarray(offset, offset + length);
          offset += slice.byteLength;
          return slice;
        },
        close: vi.fn(),
      };
    });
    mocks.size.mockImplementation((uri: string) => {
      if (uri.startsWith("content:")) return null;
      const stored = imageFiles.get(uri);
      return stored === undefined ? 42 : Buffer.from(stored, "base64").byteLength;
    });
    mocks.readBase64.mockResolvedValue(ONE_PIXEL_PNG);
  });

  it("attaches a camera photo without opening the photo library", async () => {
    mocks.takePhoto.mockResolvedValue({ canceled: false, assets: [shot] });

    await expect(
      pickComposerMedia({ existingCount: 0, source: { captureMedia: mocks.takePhoto } }),
    ).resolves.toEqual({
      attachments: [expect.objectContaining({ type: "image", name: "shot.jpg" })],
      error: null,
    });
    expect(mocks.pickMedia).not.toHaveBeenCalled();
  });

  it("holds the foreground handoff through a camera capture", async () => {
    let capturedDuringHandoff = false;
    mocks.takePhoto.mockImplementation(async () => {
      capturedDuringHandoff = isForegroundHandoffActive();
      return null;
    });

    await expect(
      pickComposerMedia({ existingCount: 0, source: { captureMedia: mocks.takePhoto } }),
    ).resolves.toEqual({
      attachments: [],
      error: null,
    });
    expect(capturedDuringHandoff).toBe(true);
    expect(isForegroundHandoffActive()).toBe(false);
  });

  it("releases the owned copy when persisting a resized image fails", async () => {
    const header = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
    header.write("IHDR", 12);
    header.writeUInt32BE(4000, 16);
    header.writeUInt32BE(3000, 20);
    imageFiles.set("file:///picker/photo.png", header.toString("base64"));
    const renderAsync = vi.fn(async () => ({
      width: 4000,
      height: 3000,
      release: vi.fn(),
      saveAsync: vi.fn(async () => {
        imageFiles.set("file:///cache/fitted.png", "YWJj");
        return { uri: "file:///cache/fitted.png" };
      }),
    }));
    mocks.manipulate.mockImplementation(() => {
      const context = {
        release: vi.fn(),
        resize: () => context,
        renderAsync,
      };
      return context;
    });
    mocks.pickFile.mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///picker/photo.png", name: "photo.png", mimeType: "image/png" }],
    });
    mocks.copy
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("unreadable image"));

    expect(await pickComposerFiles({ existingCount: 0 })).toEqual({
      files: [],
      error: "unreadable image",
    });
    expect(mocks.delete).toHaveBeenCalledWith(
      "file:///documents/t3-composer-attachments/attachment-id-photo.png",
    );
  });
});
