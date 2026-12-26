import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import { resolveEnvironmentLabel } from "@t3tools/contracts/server";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type UsageProviderKind, type UsageSummaryInput } from "@t3tools/contracts/usage";
import { useAtomValue } from "@effect/atom-react";
import { refreshUsage, usageSummaryInput } from "@t3tools/client-runtime/state/usage";
import {
  readCachedUsageSummary,
  writeCachedUsageSummary,
} from "@t3tools/client-runtime/state/usage";
import { resolveUsageAccess } from "@t3tools/client-runtime/state/usage-access";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages, useLocale } from "gt-react";
import { useState } from "react";

import type { MergedUsage } from "@t3tools/shared/usageMerge";
import {
  selectEnvironmentUsage,
  type EnvironmentUsageStatus,
} from "@t3tools/client-runtime/state/usage-selection";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, readEnvironmentScope } from "./session";

const usageByWindowAtom = Atom.family((windowKey: string) =>
  Atom.make((get): readonly EnvironmentUsageStatus[] => {
    const input = JSON.parse(windowKey) as UsageSummaryInput;
    const presentations = get(environmentPresentations.presentationsAtom);

    const statuses: EnvironmentUsageStatus[] = [];
    for (const [environmentId, presentation] of presentations) {
      const isConnected = presentation.connection.phase === "connected";
      const sessionResult = get(environmentSession.sessionStateAtom(environmentId));
      const access = resolveUsageAccess({
        connectionPhase: presentation.connection.phase,
        session: AsyncResult.getOrElse(sessionResult, () => null),
        hasSessionError: sessionResult._tag === "Failure",
      });
      if (!access.canReadDiagnostics) {
        statuses.push({
          environmentId,
          label: resolveEnvironmentLabel(
            presentation.serverConfig,
            presentation.entry.target.label,
          ),
          pinned: presentation.entry.pinned === true,
          isConnected,
          ...access,
          accessRequests: [],
          summary: null,
        });
        continue;
      }
      const effectiveInput = usageSummaryInput(
        input,
        get(serverEnvironment.usageModelFilterAtom(environmentId)),
      );
      const result = get(
        serverEnvironment.usageSummary({
          environmentId,
          input: effectiveInput,
        }),
      );
      const liveSummary = AsyncResult.getOrElse(result, () => null);
      if (liveSummary !== null && !result.waiting) {
        writeCachedUsageSummary(environmentId, effectiveInput, liveSummary);
      }
      const summary =
        liveSummary ??
        (result._tag === "Failure" ? null : readCachedUsageSummary(environmentId, effectiveInput));
      statuses.push({
        environmentId,
        label: resolveEnvironmentLabel(presentation.serverConfig, presentation.entry.target.label),
        pinned: presentation.entry.pinned === true,
        isPending: result.waiting,
        canReadDiagnostics: true,
        accessRequests: [],
        isConnected,
        error: result._tag === "Failure" ? msg("This environment could not report usage.") : null,
        summary,
      });
    }
    return statuses;
  }).pipe(Atom.withLabel(`web-usage:window:${windowKey}`)),
);

export interface UsageView {
  readonly merged: MergedUsage;
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly isPending: boolean;
  readonly shown: {
    readonly window: UsageSummaryInput;
    readonly merged: MergedUsage;
    readonly environments: readonly EnvironmentUsageStatus[];
  } | null;
  readonly isPartial: boolean;
  readonly refresh: (input?: UsageSummaryInput) => Promise<void>;
}

// The shared selection filter drops hidden providers from buckets and sources; T4 also keeps
// project totals consistent so the model breakdown never revives a hidden provider.
function withoutHiddenProjectTotals(
  environments: readonly EnvironmentUsageStatus[],
  hiddenProviders: ReadonlySet<UsageProviderKind>,
): readonly EnvironmentUsageStatus[] {
  if (hiddenProviders.size === 0) return environments;
  return environments.map((environment) =>
    environment.summary?.projectTotals === undefined
      ? environment
      : {
          ...environment,
          summary: {
            ...environment.summary,
            projectTotals: environment.summary.projectTotals.filter(
              (row) => !hiddenProviders.has(row.provider),
            ),
          },
        },
  );
}

const NO_HIDDEN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set();

function sameSet<T>(a: ReadonlySet<T> | null, b: ReadonlySet<T> | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

export function useUsage(
  input: UsageSummaryInput,
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null = null,
  hiddenProviders: ReadonlySet<UsageProviderKind> = NO_HIDDEN_PROVIDERS,
): UsageView {
  const windowKey = JSON.stringify({
    sinceDay: input.sinceDay,
    untilDay: input.untilDay,
    timeZone: input.timeZone,
    resolution: input.resolution,
    sinceTime: input.sinceTime,
    untilTime: input.untilTime,
  });
  const atom = usageByWindowAtom(windowKey);
  const marked = useAtomValue(atom);
  const m = useMessages();
  const locale = useLocale();
  const derive = () => ({
    marked,
    locale,
    ...selectEnvironmentUsage(
      withoutHiddenProjectTotals(
        marked.map((environment) =>
          environment.error === null
            ? environment
            : { ...environment, error: m(environment.error) },
        ),
        hiddenProviders,
      ),
      selectedEnvironmentIds,
      hiddenProviders,
    ),
  });
  // Identity-based render sync needs a derivation retained by inputs across renders.
  const [derived, setDerived] = useState(derive);
  let current = derived;
  if (
    derived.marked !== marked ||
    derived.locale !== locale ||
    !sameSet(derived.selectedEnvironmentIds, selectedEnvironmentIds) ||
    !sameSet(derived.hiddenProviders, hiddenProviders)
  ) {
    current = derive();
    setDerived(current);
  }
  const { environments, selectedEnvironments, merged } = current;

  const refresh = (nextInput?: UsageSummaryInput) =>
    refreshUsage({
      registry: appAtomRegistry,
      server: serverEnvironment,
      presentations: environmentPresentations,
      environmentIds: selectedEnvironments
        .filter(
          (environment) =>
            environment.canReadDiagnostics &&
            readEnvironmentScope(environment.environmentId, AuthDiagnosticsReadScope),
        )
        .map(({ environmentId }) => environmentId),
      input: nextInput ?? (JSON.parse(windowKey) as UsageSummaryInput),
    });

  const answeredCount = selectedEnvironments.filter(
    (environment) => environment.summary !== null,
  ).length;
  const stillReporting = selectedEnvironments.filter(
    (environment) => environment.summary === null && environment.error === null,
  ).length;
  const isPending = answeredCount === 0 && stillReporting > 0;

  const [lastAnswered, setLastAnswered] = useState<
    | (NonNullable<UsageView["shown"]> & {
        readonly selection: typeof selectedEnvironmentIds;
        readonly hidden: typeof hiddenProviders;
      })
    | null
  >(null);
  const readableEnvironmentIds = new Set(
    selectedEnvironments
      .filter((environment) => environment.canReadDiagnostics)
      .map((environment) => environment.environmentId),
  );
  const lastAnsweredStillAllowed =
    lastAnswered !== null &&
    lastAnswered.environments.every(
      (environment) =>
        environment.summary === null || readableEnvironmentIds.has(environment.environmentId),
    );
  if (answeredCount > 0) {
    if (
      lastAnswered?.merged !== merged ||
      lastAnswered.window !== input ||
      !sameSet(lastAnswered.selection, selectedEnvironmentIds) ||
      !sameSet(lastAnswered.hidden, hiddenProviders)
    ) {
      setLastAnswered({
        window: input,
        merged,
        environments: selectedEnvironments,
        selection: selectedEnvironmentIds,
        hidden: hiddenProviders,
      });
    }
  } else if (lastAnswered !== null && !lastAnsweredStillAllowed) {
    setLastAnswered(null);
  }
  const kept =
    isPending &&
    lastAnsweredStillAllowed &&
    sameSet(lastAnswered.selection, selectedEnvironmentIds) &&
    sameSet(lastAnswered.hidden, hiddenProviders)
      ? lastAnswered
      : null;
  const fresh = { window: input, merged, environments: selectedEnvironments };
  const shown = isPending ? kept : fresh;

  return {
    merged,
    environments,
    selectedEnvironments,
    isPending,
    shown,
    isPartial: answeredCount > 0 && stillReporting > 0,
    refresh,
  };
}
