import { createRelaySessionRestore } from "@t3tools/client-runtime/relay";
import * as SecureStore from "expo-secure-store";

import { RELAY_ACCOUNT_KEY } from "../../persistence/mobile-storage";
import { appAtomRegistry } from "../../state/atom-registry";

/**
 * Clerk loads well after the saved machines have answered. Without the account, each of their
 * first connects failed and started over once it was there.
 */
export const relaySessionRestore = createRelaySessionRestore(appAtomRegistry, {
  get: () => SecureStore.getItem(RELAY_ACCOUNT_KEY),
  set: (accountId) => SecureStore.setItem(RELAY_ACCOUNT_KEY, accountId),
  // Deleting is asynchronous and could land after the next account's save.
  remove: () => SecureStore.setItem(RELAY_ACCOUNT_KEY, ""),
});
