import type { T4RelayAuthSessionRecord } from "@t3tools/shared/t4RelayAuth";
import type { T4RelayAuthClient } from "./relayAuthClient.ts";

interface SessionsState {
  readonly items: ReadonlyArray<T4RelayAuthSessionRecord>;
  readonly loading: boolean;
  readonly revokingId: string | null;
  readonly error: "load" | "revoke" | null;
}

export function relaySessions(client: T4RelayAuthClient | null) {
  let state: SessionsState = { items: [], loading: false, revokingId: null, error: null };
  const listeners = new Set<() => void>();
  const update = (next: SessionsState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  async function refresh(revokingId: string | null = null) {
    if (!client || state.loading) return;
    // Signing out this device also removes its saved Relay connections.
    if (revokingId && revokingId === client.getSnapshot().sessionId) return;
    update({ ...state, loading: true, error: null, revokingId });
    let error: SessionsState["error"] = revokingId ? "revoke" : "load";
    try {
      if (revokingId) {
        if (!(await client.revokeSession(revokingId))) {
          update({ ...state, loading: false, revokingId: null, error });
          return;
        }
        error = "load";
      }
      const items = await client.listSessions();
      update({
        items,
        loading: false,
        revokingId: null,
        error: revokingId && items.some((item) => item.id === revokingId) ? "revoke" : null,
      });
    } catch {
      update({ ...state, loading: false, revokingId: null, error });
    }
  }
  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
  };
}
