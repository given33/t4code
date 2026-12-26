import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createLocalApi } from "./localApi";

afterEach(() => vi.unstubAllGlobals());

describe("LocalApi", () => {
  it("fails closed in a browser when no themed host is available", async () => {
    vi.stubGlobal("window", {});
    await expect(createLocalApi().dialogs.confirm("Delete this thread?")).resolves.toBe(false);
  });

  it("routes desktop menus to Electron and respects cancellation", async () => {
    const nativeShowContextMenu = vi.fn().mockResolvedValueOnce("open").mockResolvedValueOnce(null);
    vi.stubGlobal("window", { desktopBridge: { showContextMenu: nativeShowContextMenu } });
    const api = createLocalApi();
    const items = [{ id: "open", label: "Open" }] as const;
    const position = { x: 12, y: 24 };
    await expect(api.contextMenu.show(items, position, "mouse")).resolves.toBe("open");
    expect(nativeShowContextMenu).toHaveBeenCalledWith(items, position, "mouse");
    await expect(api.contextMenu.show(items, position, "keyboard")).resolves.toBeNull();
    expect(nativeShowContextMenu).toHaveBeenLastCalledWith(items, position, "keyboard");
  });
});
