import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";

export const issueLocalThreadToken = Effect.gen(function* () {
  const sessions = yield* McpSessionRegistry.McpSessionRegistry;
  const { config } = yield* sessions.issue({
    threadId: ThreadId.make("thread-local"),
    providerInstanceId: ProviderInstanceId.make("claude-code"),
  });
  return config.authorizationHeader.slice("Bearer ".length);
});
