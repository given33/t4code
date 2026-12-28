import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  approvalRequestKindLabel,
  localizeApprovalOptions,
  normalizeApprovalDetail,
} from "./threadRequests.ts";

describe("threadRequests (T4)", () => {
  it("filters generic approval details and translates standard server-authored option labels", () => {
    expect(normalizeApprovalDetail("Ran command")).toBeUndefined();
    expect(normalizeApprovalDetail("  Run command  ")).toBeUndefined();
    expect(normalizeApprovalDetail("git status")).toBe("git status");

    expect(approvalRequestKindLabel("command")).toBe("Command approval");
    expect(approvalRequestKindLabel("file-change")).toBe("File change approval");

    const localized = localizeApprovalOptions(
      [
        { decision: "accept", label: "Allow once" },
        { decision: "acceptForSession", label: "Allow for this thread" },
        { decision: "decline", label: "Deny" },
        { decision: "acceptForSession", label: "Allow git status this session" },
      ],
      ((descriptor: Parameters<typeof mSource>[0]) => `[zh]${mSource(descriptor)}`) as never,
    );
    expect(localized.map((option) => option.label)).toEqual([
      "[zh]Allow once",
      "[zh]Allow for this thread",
      "[zh]Deny",
      "Allow git status this session",
    ]);
  });
});
