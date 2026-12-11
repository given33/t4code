import { describe, expect, it } from "vite-plus/test";

import type { ModelOption } from "../../../lib/modelOptions";
import { orderedFavoriteCatalogModels } from "./favoriteCatalogOrder";

const option = (key: string) => ({ key, label: key }) as ModelOption;

describe("orderedFavoriteCatalogModels", () => {
  it("orders favorites by the saved favorite sequence, not provider order", () => {
    const groups = [
      { providerKey: "codex", providerLabel: "Codex", models: [option("codex:gpt-a")] },
      { providerKey: "claude", providerLabel: "Claude", models: [option("claude:opus")] },
    ];
    expect(
      orderedFavoriteCatalogModels(groups, new Set(["claude:opus", "codex:gpt-a"])).map(
        (model) => model.key,
      ),
    ).toEqual(["claude:opus", "codex:gpt-a"]);
  });
});
