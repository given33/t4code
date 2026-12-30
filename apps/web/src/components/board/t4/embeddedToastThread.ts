import type { ScopedThreadRef } from "@t3tools/contracts/environment";

// Embedded thread panes (e.g. Task Board split view) render outside /$environmentId/$threadId,
// so they publish their mounted thread ref here for thread-scoped toasts to remain visible.
const embeddedToastThreadStack: Array<{
  readonly token: symbol;
  readonly threadRef: ScopedThreadRef;
}> = [];
const embeddedToastThreadListeners = new Set<() => void>();
let activeEmbeddedToastThreadRef: ScopedThreadRef | null = null;

function emitEmbeddedToastThreadChange(): void {
  activeEmbeddedToastThreadRef = embeddedToastThreadStack.at(-1)?.threadRef ?? null;
  for (const listener of embeddedToastThreadListeners) {
    listener();
  }
}

export function registerEmbeddedToastThreadRef(threadRef: ScopedThreadRef): () => void {
  const token = Symbol("embedded-toast-thread");
  embeddedToastThreadStack.push({ token, threadRef });
  emitEmbeddedToastThreadChange();
  return () => {
    const index = embeddedToastThreadStack.findIndex((entry) => entry.token === token);
    if (index === -1) return;
    embeddedToastThreadStack.splice(index, 1);
    emitEmbeddedToastThreadChange();
  };
}

export function subscribeEmbeddedToastThreadRef(listener: () => void): () => void {
  embeddedToastThreadListeners.add(listener);
  return () => {
    embeddedToastThreadListeners.delete(listener);
  };
}

export function getEmbeddedToastThreadRef(): ScopedThreadRef | null {
  return activeEmbeddedToastThreadRef;
}
