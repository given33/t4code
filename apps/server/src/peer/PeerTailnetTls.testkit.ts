import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";

/** Resolves only `token`, to an orchestration session on one local thread. */
export const layerLocalThreadSession = (token: string, environmentId: EnvironmentId) =>
  Layer.mock(McpSessionRegistry.McpSessionRegistry)({
    resolve: (candidate) =>
      Effect.succeed(
        candidate === token
          ? {
              environmentId,
              requestNamespace: "test",
              thread: {
                threadId: ThreadId.make("thread-local"),
                providerSessionId: "session-local",
                providerInstanceId: "claude-code" as never,
              },
              client: undefined,
              capabilities: new Set(["orchestration"]),
              issuedAt: 0,
            }
          : undefined,
      ),
  });
