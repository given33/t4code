import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface UntrustedIngressGuardService {
  readonly isUntrustedCaller: (input: {
    readonly threadId: ThreadId | undefined;
    readonly activeRunId: RunId | null;
  }) => Effect.Effect<boolean>;
  readonly isReadOnlyConsultCaller: (input: {
    readonly threadId: ThreadId | undefined;
  }) => Effect.Effect<boolean>;
  readonly assertTrustedWrite: (input: {
    readonly threadId: ThreadId | undefined;
    readonly activeRunId: RunId | null;
    readonly action: string;
  }) => Effect.Effect<void, OrchestratorMcpFailure>;
}

export const readOnlyConsultDenied = (action: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `Blocked by Read-Only Bot Consultation Fence (${action}): t4_bot_consult runs in a strictly read-only, non-interactive sandbox and cannot modify files, Bot memory, inbox cards, alarms, threads, or external systems.`,
  });

export const untrustedIngressDenied = (action: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `Blocked by Untrusted Ingress Guard (${action}): this turn was woken by untrusted external input. Submit a Decision Card via t4_bot_submit_inbox (level="decision") for human approval instead of performing direct external, memory, or configuration writes.`,
  });

export class UntrustedIngressGuard extends Context.Reference<UntrustedIngressGuardService>(
  "t3/t4/bots/UntrustedIngressGuard",
  {
    defaultValue: () => ({
      isUntrustedCaller: () => Effect.succeed(false),
      isReadOnlyConsultCaller: () => Effect.succeed(false),
      assertTrustedWrite: () => Effect.void,
    }),
  },
) {}
