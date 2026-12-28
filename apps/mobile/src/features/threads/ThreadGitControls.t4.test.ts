import { expect, it } from "vite-plus/test";

import { threadHandoffMenuAction } from "./ThreadGitControls.logic";

it("only offers a move on a permitted, movable thread and disables it during a turn", () => {
  const idle = { runtime: null, handoff: null };
  const label = "Continue on another machine";
  expect(threadHandoffMenuAction(idle, false, label)).toBeNull();
  expect(threadHandoffMenuAction(idle, true, label)).toMatchObject({
    id: "continue-elsewhere",
    title: label,
    attributes: { disabled: false },
  });
  expect(
    threadHandoffMenuAction(
      {
        ...idle,
        runtime: { status: "running" } as NonNullable<
          Parameters<typeof threadHandoffMenuAction>[0]
        >["runtime"],
      },
      true,
      label,
    )?.attributes.disabled,
  ).toBe(true);
});
