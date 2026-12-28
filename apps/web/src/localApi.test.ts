import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createLocalApi } from "./localApi";

afterEach(() => vi.unstubAllGlobals());

describe("LocalApi", () => {
  it("fails closed in a browser when no themed host is available", async () => {
    vi.stubGlobal("window", {});
    await expect(createLocalApi().dialogs.confirm("Delete this thread?")).resolves.toBe(false);
  });
});
