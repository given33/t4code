import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities } from "@t3tools/shared/model";
import { expect, it } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { resolveRuntimeModeOption, runtimeModeOptions } from "./runtimeModeConfig";
import { ComposerPickerFooter } from "./t4/ComposerModelEffort";

const options = runtimeModeOptions.map((mode) => resolveRuntimeModeOption(mode));

it("places extra model options like Cyber Access on the same single footer row as Permissions", async () => {
  const models: ReadonlyArray<ServerProviderModel> = [
    {
      slug: "gpt-6.2-astra",
      name: "GPT-6.2-Astra",
      isCustom: false,
      capabilities: createModelCapabilities({
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            role: "reasoning",
            currentValue: "high",
            options: [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium" },
              { id: "high", label: "High" },
            ],
          },
          {
            id: "cyberAccessProgram",
            label: "Cyber Access",
            type: "select",
            currentValue: "standard",
            options: [
              { id: "standard", label: "Standard" },
              { id: "trusted", label: "Trusted" },
            ],
          },
        ],
      }),
    },
  ];
  await using screen = await render(
    <div className="w-84">
      <ComposerPickerFooter
        traits={{
          provider: ProviderDriverKind.make("codex"),
          instanceId: ProviderInstanceId.make("codex"),
          models,
          model: "gpt-6.2-astra",
          modelOptions: [],
          onModelOptionsChange: () => {},
        }}
        includeExtraOptions
        runtimeMode="full-access"
        runtimeModeOptions={options}
        onRuntimeModeChange={() => {}}
      />
    </div>,
    { router: false },
  );

  const cyberTrigger = screen.getByRole("button", { name: "Cyber Access: Standard" }).element();
  const permissionsTrigger = screen
    .getByRole("button", { name: "Permissions: Full access" })
    .element();
  const cyberRect = cyberTrigger.getBoundingClientRect();
  const permissionsRect = permissionsTrigger.getBoundingClientRect();
  expect(Math.abs(cyberRect.top - permissionsRect.top)).toBeLessThanOrEqual(2);
  expect(cyberRect.right).toBeLessThan(permissionsRect.left);
});
