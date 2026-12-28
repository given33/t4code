import { describe, expect, it } from "vite-plus/test";
import {
  WORKTREE_BRANCH_PREFIX,
  buildTemporaryWorktreeBranchName,
  flattenTemporaryWorktreeBranchName,
  isTemporaryWorktreeBranch,
} from "./git.ts";

describe("isTemporaryWorktreeBranch (T4)", () => {
  it("uses the t4 default prefix while matching legacy t3 and t3code temporary worktree refs", () => {
    expect(WORKTREE_BRANCH_PREFIX).toBe("t4");
    expect(isTemporaryWorktreeBranch("t4/deadbeef")).toBe(true);
    expect(buildTemporaryWorktreeBranchName(() => "f4ae4e0e-f971-4d48-b4f2-9cf0aa54ab12")).toBe(
      "t4/f4ae4e0e",
    );
    expect(isTemporaryWorktreeBranch("t3/deadbeef")).toBe(true);
    expect(isTemporaryWorktreeBranch("t3-deadbeef")).toBe(true);
    expect(isTemporaryWorktreeBranch("t3code/deadbeef")).toBe(true);
    expect(isTemporaryWorktreeBranch("t3code-deadbeef")).toBe(true);
    expect(isTemporaryWorktreeBranch("t3code/f4ae4e0e-f971-4d48-b4f2-9cf0aa54ab12")).toBe(true);
    expect(isTemporaryWorktreeBranch("t4/f4ae4e0e-f971-4d48-b4f2-9cf0aa54ab12")).toBe(false);
    expect(flattenTemporaryWorktreeBranchName("t3code/deadbeef")).toBe("t4-deadbeef");
  });
});
