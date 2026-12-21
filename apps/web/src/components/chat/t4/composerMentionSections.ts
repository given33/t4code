import { useGT } from "gt-react";

import type { ComposerTriggerKind } from "../../../composer-logic";
import type { ComposerCommandItem } from "../ComposerCommandMenu";

/** `@` mentions group into labeled sections; every other menu stays one unlabeled group. */
export function useComposerMentionSections(
  items: ReadonlyArray<ComposerCommandItem>,
  triggerKind: ComposerTriggerKind | null,
  mentionQuery: string | undefined,
): ReadonlyArray<{
  readonly key: string;
  readonly label: string | null;
  readonly items: ReadonlyArray<ComposerCommandItem>;
}> {
  const gt = useGT();
  if (triggerKind !== "path") return [{ key: "all", label: null, items }];
  const bareQuery = (mentionQuery ?? "").trim().length === 0;
  const models = items.filter(
    (item): item is Extract<ComposerCommandItem, { type: "model" }> => item.type === "model",
  );
  return [
    {
      key: "bot",
      label: gt`Specialists (Bots)`,
      items: items.filter((item) => item.type === "thread" && item.isBot === true),
    },
    {
      key: "thread",
      label: bareQuery ? gt`Recent threads` : gt`Threads`,
      items: items.filter((item) => item.type === "thread" && item.isBot !== true),
    },
    {
      key: "environment",
      label: gt`Machines`,
      items: items.filter((item) => item.type === "environment"),
    },
    {
      key: "model",
      label:
        bareQuery && models.every((item) => item.isFavorite === true)
          ? gt`Favorite models`
          : gt`Models`,
      items: models,
    },
    {
      key: "path",
      label: gt`Files`,
      items: items.filter((item) => item.type === "path"),
    },
  ].filter((section) => section.items.length > 0);
}
