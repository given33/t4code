import { requireOptionalNativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

interface PinTransport {
  pinHost(origin: string, fingerprint: string): void;
  parseMobileLink(uri: string): {
    id: string;
    name: string;
    role: string;
    pin: string;
    code: string;
    safety: string;
    hosts: string[];
  };
  pinnedRequest(
    url: string,
    method: string,
    headers: Record<string, string>,
    body: string | null,
  ): Promise<{ status: number; headers: Record<string, string>; body: string }>;
}
const native =
  Platform.OS === "ios" ? requireOptionalNativeModule<PinTransport>("T3WebSocket") : null;
const storageKey = "t4.mobileLink.pins.v1";
const pins = new Map<string, string>();
let loading: Promise<void> | undefined;
const ordinaryFetch = globalThis.fetch;

export function restoreMobileLinkPins(): Promise<void> {
  return (loading ??= (async () => {
    if (native === null) return;
    const stored = await SecureStore.getItemAsync(storageKey);
    if (stored === null) return;
    const saved: unknown = JSON.parse(stored);
    if (typeof saved !== "object" || saved === null || Array.isArray(saved))
      throw new Error("Invalid Mobile Link pin store");
    for (const [origin, pin] of Object.entries(saved)) {
      if (typeof pin !== "string") throw new Error("Invalid Mobile Link fingerprint");
      native.pinHost(origin, pin);
      pins.set(origin, pin);
    }
  })());
}

export async function pinMobileLinkHost(origin: string, pin: string): Promise<void> {
  await restoreMobileLinkPins();
  if (native === null) throw new Error("Mobile Link pinned connections require the new iOS build.");
  const old = pins.get(origin);
  if (old !== undefined && old !== pin)
    throw new Error(
      "Host key changed. Remove the previous pairing before changing its certificate.",
    );
  native.pinHost(origin, pin);
  pins.set(origin, pin);
  await SecureStore.setItemAsync(storageKey, JSON.stringify(Object.fromEntries(pins)), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export function parseMobileLink(uri: string) {
  if (native === null) throw new Error("Mobile Link pinned connections require the new iOS build.");
  return native.parseMobileLink(uri);
}

export const mobileLinkFetch: typeof fetch = async (input, init) => {
  await restoreMobileLinkPins();
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (!pins.has(url.origin)) return ordinaryFetch(input, init);
  if (native === null) throw new Error("The pinned transport is unavailable.");
  if (request.signal.aborted) throw new DOMException("Aborted", "AbortError");
  const bytes =
    request.method === "GET" || request.method === "HEAD"
      ? null
      : new Uint8Array(await request.arrayBuffer());
  const body =
    bytes === null ? null : btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  const pending = native.pinnedRequest(
    request.url,
    request.method,
    Object.fromEntries(request.headers.entries()),
    body,
  );
  let abort: (() => void) | undefined;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(new DOMException("Aborted", "AbortError"));
    request.signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const reply = await Promise.race([pending, canceled]);
    const data = Uint8Array.from(atob(reply.body), (character) => character.charCodeAt(0));
    return new Response(
      [101, 204, 205, 304].includes(reply.status) || request.method === "HEAD" ? null : data,
      { status: reply.status, headers: reply.headers },
    );
  } finally {
    if (abort !== undefined) request.signal.removeEventListener("abort", abort);
  }
};
