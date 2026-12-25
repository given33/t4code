import type { ServerProviderSubProvider } from "@t3tools/contracts/server";

export interface SubProviderGroup<Model> {
  readonly subProvider: ServerProviderSubProvider;
  readonly models: ReadonlyArray<Model>;
}

/**
 * Splits a provider's models into the ones outside any sub-provider, such as
 * "Default", and one group per sub-provider in the provider's order. A
 * signed-out sub-provider keeps its group, with no models.
 */
export function groupModelsBySubProvider<Model>(
  models: ReadonlyArray<Model>,
  subProviders: ReadonlyArray<ServerProviderSubProvider>,
  subProviderOf: (model: Model) => string | undefined,
): {
  readonly ungrouped: ReadonlyArray<Model>;
  readonly groups: ReadonlyArray<SubProviderGroup<Model>>;
} {
  const names = new Set(subProviders.map((subProvider) => subProvider.name));
  return {
    ungrouped: models.filter((model) => !names.has(subProviderOf(model) ?? "")),
    groups: subProviders.map((subProvider) => ({
      subProvider,
      models: models.filter((model) => subProviderOf(model) === subProvider.name),
    })),
  };
}

/**
 * Flatten single-backend lists so providers such as local DeepSeek Harness
 * connected only to DeepSeek API do not force an extra expand click.
 */
export function shouldFlattenSingleSubProvider<Model>(grouped: {
  readonly ungrouped: ReadonlyArray<Model>;
  readonly groups: ReadonlyArray<SubProviderGroup<Model>>;
}): boolean {
  return (
    grouped.ungrouped.length === 0 &&
    grouped.groups.length === 1 &&
    grouped.groups[0]!.subProvider.unavailableReason === undefined &&
    grouped.groups[0]!.models.length > 0
  );
}
