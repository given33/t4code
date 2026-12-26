import { useClerk } from "@clerk/react";

type ClerkLoadRetryHandler = () => void;

let registeredRetryHandler: ClerkLoadRetryHandler | null = null;

/**
 * Registers an in-place retry handler (used by Electron's headless Clerk shell)
 * so manual retries recover without reloading the entire renderer window.
 */
export function registerClerkLoadRetryHandler(handler: ClerkLoadRetryHandler): () => void {
  registeredRetryHandler = handler;
  return () => {
    if (registeredRetryHandler === handler) {
      registeredRetryHandler = null;
    }
  };
}

export function useClerkLoadFailed() {
  return useClerk().status === "error";
}

export function retryClerkLoad() {
  if (registeredRetryHandler !== null) {
    registeredRetryHandler();
    return;
  }
  // Clerk never retries a failed script load. managedAuth starts it over when the
  // network returns; for any other failure a reload is the only recovery.
  window.location.reload();
}
