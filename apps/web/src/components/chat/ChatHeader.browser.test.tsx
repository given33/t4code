import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const botProfile = vi.hoisted(() => ({
  active: false,
  save: vi.fn().mockResolvedValue({ _tag: "Success" }),
}));
vi.mock(import("../../state/proactiveBots"), async (original) => ({
  ...(await original()),
  useThreadBot: (_environmentId, threadId) =>
    botProfile.active
      ? ({
          threadId,
          name: "Build coordinator",
          charterRev: 4,
          enabled: true,
          avatarColor: "blue",
        } as import("@t3tools/contracts/t4/bot").T4Bot)
      : null,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => {
  const hooks = await original();
  return {
    ...hooks,
    useAtomCommand: (command, options) => {
      const run = hooks.useAtomCommand(command, options);
      return command.label === proactiveBotsEnvironment.upsert.label ? botProfile.save : run;
    },
  };
});
const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ({ threadRef }) => ({
    openMenu: () => openMenu(threadRef?.threadId),
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

import { render, stubGlobal } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";
import { proactiveBotsEnvironment } from "../../state/proactiveBots";

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it("edits the displayed Bot name without renaming its underlying thread", async () => {
  botProfile.active = true;
  persisted.title = "Original conversation";
  try {
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Build coordinator" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Bot name" });
    await expect.element(input).toHaveValue("Build coordinator");
    await input.fill("  Release coordinator  ");
    await userEvent.keyboard("{Enter}");
    expect(botProfile.save).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: { threadId: "thread", name: "Release coordinator", expectedCharterRev: 4 },
    });
    expect(persisted.title).toBe("Original conversation");
  } finally {
    botProfile.active = false;
  }
});

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    const titleButton = screen.getByRole("button", { name: "Thread actions for New thread" });
    await titleButton.dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("opens the thread menu on a desktop title click without waiting", async () => {
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  const titleButton = screen.getByRole("button", { name: "Thread actions for New thread" });
  await titleButton.dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", recordEscape),
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  await expect.element(titleButton).toHaveFocus();
  expect(persisted.title).toBe("New thread");
  expect(windowEscapes).not.toContain(false);
});

it("distinguishes moved threads from remote agent-started threads in the origin badge", async () => {
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread:import:abc123")}
      activeThreadTitle="Calends issue"
      activeThreadLinkOrigin="Home"
      activeThreadLinkOriginKind="moved"
      isServerThread
      activeProject={null}
      originTitle={null}
      originDescription={null}
      onOpenOrigin={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );
  await expect.element(screen.getByText("Moved from Home")).toBeVisible();

  await screen.rerender(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread-remote")}
      activeThreadTitle="Remote agent task"
      activeThreadLinkOrigin="Home"
      activeThreadLinkOriginKind="agent"
      isServerThread
      activeProject={null}
      originTitle={null}
      originDescription={null}
      onOpenOrigin={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );
  await expect.element(screen.getByText("From Home")).toBeVisible();
});

it("does not open the current thread's menu when the parent is right-clicked", async () => {
  openMenu.mockClear();
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Child thread"
      isServerThread
      activeProject={null}
      originTitle="Parent thread"
      originDescription="Open parent thread: Parent thread"
      onOpenOrigin={() => {}}
      originThreadEnvironmentId={EnvironmentId.make("environment")}
      originThreadId={ThreadId.make("parent")}
      rightPanelOpen={false}
    />,
  );
  await screen
    .getByRole("button", { name: "Open parent thread: Parent thread" })
    .click({ button: "right" });
  expect(openMenu).not.toHaveBeenCalledWith("thread");
  expect(openMenu).toHaveBeenLastCalledWith("parent");

  await screen
    .getByRole("button", { name: "Thread actions for Child thread" })
    .click({ button: "right" });
  expect(openMenu).toHaveBeenLastCalledWith("thread");
});
