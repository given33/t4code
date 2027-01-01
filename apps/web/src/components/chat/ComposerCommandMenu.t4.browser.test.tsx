import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";

import { ComposerCommandMenu, type ComposerCommandItem } from "./ComposerCommandMenu";
import { createComposerMenuHighlight } from "./composerMenuHighlight";

it("renders categorized section headers for @ mentions on bare and searched queries", async () => {
  const highlight = createComposerMenuHighlight();
  const mentionItems: ComposerCommandItem[] = [
    {
      id: "thread:env:t1",
      type: "thread",
      thread: {
        environmentId: EnvironmentId.make("env"),
        threadId: ThreadId.make("t1"),
      },
      label: "Mobile App | Iteration",
      description: "Thread",
    },
    {
      id: "environment:env-home",
      type: "environment",
      environmentId: EnvironmentId.make("env-home"),
      machine: "mac-studio",
      label: "Home Mac",
      description: "Machine",
    },
    {
      id: "model:codex:gpt-6.2-astra",
      type: "model",
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.2-astra",
      driverKind: ProviderDriverKind.make("codex"),
      providerDisplayName: "Codex",
      acpRegistryAgentId: undefined,
      acpRegistryIconUrl: undefined,
      label: "GPT-6.2 Astra",
      description: "Codex",
      modelSearchText: "gpt 6 2 astra codex",
      isFavorite: true,
    },
  ];

  await using screen = await render(
    <div className="w-96">
      <ComposerCommandMenu
        listId="mentions"
        items={mentionItems}
        resolvedTheme="light"
        isLoading={false}
        triggerKind="path"
        mentionQuery=""
        highlight={highlight}
        searchKey="@"
        onSelect={() => {}}
        composerFormRef={{ current: null }}
        onDismiss={() => {}}
      />
    </div>,
  );

  expect(screen.container.textContent).toContain("Recent threads");
  expect(screen.container.textContent).toContain("Machines");
  expect(screen.container.textContent).toContain("Favorite models");

  highlight.setState({
    highlightedItemId: "model:codex:gpt-6.2-astra",
    highlightedSearchKey: "@gpt",
  });
  await screen.rerender(
    <div className="w-96">
      <ComposerCommandMenu
        listId="mentions"
        items={mentionItems}
        resolvedTheme="light"
        isLoading={false}
        triggerKind="path"
        mentionQuery="gpt"
        highlight={highlight}
        searchKey="@gpt"
        onSelect={() => {}}
        composerFormRef={{ current: null }}
        onDismiss={() => {}}
      />
    </div>,
  );

  expect(screen.container.textContent).toContain("Threads");
  expect(screen.container.textContent).toContain("Models");
});
