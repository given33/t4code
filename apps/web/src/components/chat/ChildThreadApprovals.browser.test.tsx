import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ respond: vi.fn(), approvalsAtom: null as unknown }));

vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.respond }));
vi.mock("../../state/threads", () => ({
  childThreadApprovalsAtom: () => state.approvalsAtom,
  threadEnvironment: { respondToApproval: {} },
}));

import { ChildThreadApprovals } from "./ChildThreadApprovals";

function setup() {
  state.respond.mockReset();
  state.respond
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Child environment offline"))))
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  const thread = {
    environmentId: EnvironmentId.make("child-env"),
    threadId: ThreadId.make("child"),
  };
  state.approvalsAtom = Atom.make<ReadonlyArray<ChildThreadApproval>>([
    {
      thread,
      title: "Compile task",
      approval: {
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        detail: "Run compiler",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
      },
    },
  ]);
  return thread;
}

it("shows a failed decision and clears the error when the user retries", async () => {
  const thread = setup();
  await using screen = await render(
    <ChildThreadApprovals threadRef={thread} onOpenThread={() => {}} />,
  );
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Child environment offline");
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("falls back from generic Ran command to localized kind label, uses button controls, and opens the child thread", async () => {
  const thread = {
    environmentId: EnvironmentId.make("home-env"),
    threadId: ThreadId.make("child-cf"),
  };
  const onOpenThread = vi.fn();
  state.approvalsAtom = Atom.make<ReadonlyArray<ChildThreadApproval>>([
    {
      thread,
      title: "Configure Cloudflare Cache Rule",
      approval: {
        requestId: RuntimeRequestId.make("approval-cf"),
        requestKind: "command",
        detail: "Ran command",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
        options: [
          { decision: "accept", label: "Allow once" },
          { decision: "decline", label: "Deny" },
          { decision: "cancel", label: "Cancel" },
        ],
      },
    },
  ]);

  await using screen = await render(
    <ChildThreadApprovals threadRef={thread} onOpenThread={onOpenThread} />,
  );

  await expect.element(screen.getByText("Command approval")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Ran command");

  const allowButton = screen.getByRole("button", { name: "Allow once", exact: true });
  expect(allowButton.element().getAttribute("data-slot")).toBe("button");

  await screen.getByRole("button", { name: /Open thread/ }).click();
  expect(onOpenThread).toHaveBeenCalledWith(thread.threadId, thread.environmentId);
});
