import {
  BearerConnectionCredential, BearerConnectionProfile, BearerConnectionRegistration,
  BearerConnectionTarget, EnvironmentRegistry,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Alert } from "react-native";
import { mobileLinkFetch, parseMobileLink, pinMobileLinkHost } from "../native/mobileLinkTransport";

async function confirmHost(name: string, safety: string): Promise<void> {
  const accepted = await new Promise<boolean>((resolve) => Alert.alert(
    "连接 Mobile Link", `${name}\n\n请与电脑插件面板逐组核对安全码：\n${safety}\n\n确认后才会发送一次性配对码。`,
    [{ text: "取消", style: "cancel", onPress: () => resolve(false) }, { text: "安全码一致", onPress: () => resolve(true) }],
    { cancelable: false },
  ));
  if (!accepted) throw new Error("Pairing canceled.");
}

async function prepareMobileLink(uri: string, expected?: EnvironmentId) {
  const link = parseMobileLink(uri);
  await confirmHost(link.name, link.safety);
  let endpoint: string | undefined;
  for (const host of link.hosts) {
    const origin = new URL(`https://${host}`).origin;
    await pinMobileLinkHost(origin, link.pin);
    try {
      const response = await mobileLinkFetch(`${origin}/mobile/v1/hello`);
      if (!response.ok) continue;
      const hello = await response.json();
      if (hello.protocol !== 1 || !["t3code", "t4code"].includes(hello.backend) || hello.host?.id !== link.id || hello.host?.role !== link.role || hello.fingerprint !== link.pin) {
        throw new Error("Mobile Link host identity mismatch.");
      }
      endpoint = origin;
      break;
    } catch (error) {
      if (error instanceof Error && error.message.includes("identity mismatch")) throw error;
    }
  }
  if (endpoint === undefined) throw new Error("No pinned Mobile Link address is reachable.");
  // A one-time code is sent once, never retried on another endpoint after an ambiguous reply.
  const pairResponse = await mobileLinkFetch(`${endpoint}/mobile/v1/pair`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: link.code, name: "T4 Code iOS" }),
  });
  if (!pairResponse.ok) throw new Error(`Mobile Link pairing failed (${pairResponse.status}).`);
  const pair = await pairResponse.json();
  if (pair.host?.id !== link.id || pair.host?.role !== link.role || typeof pair.token !== "string" || !/^[\w-]{43}$/.test(pair.token)) throw new Error("Invalid Mobile Link pairing response.");
  const statusResponse = await mobileLinkFetch(`${endpoint}/mobile/v1/sync`, { headers: { authorization: `Bearer ${pair.token}` } });
  if (!statusResponse.ok) throw new Error(`Mobile Link sync failed (${statusResponse.status}).`);
  const status = await statusResponse.json();
  if (status.host?.id !== link.id || status.host?.role !== link.role || status.ok !== true || status.upstreamOk !== true || typeof status.environmentId !== "string") throw new Error("The paired host has no healthy T3/T4 environment.");
  const environmentId = EnvironmentId.make(status.environmentId);
  if (expected !== undefined && expected !== environmentId) throw new Error("The paired environment does not match the selected machine.");
  const connectionId = `mobile-link:${environmentId}`;
  return new BearerConnectionRegistration({
    target: new BearerConnectionTarget({ connectionId, environmentId, label: link.name }),
    profile: new BearerConnectionProfile({ connectionId, environmentId, label: link.name, httpBaseUrl: `${endpoint}/`, wsBaseUrl: `${endpoint.replace(/^https:/, "wss:")}/` }),
    credential: new BearerConnectionCredential({ token: pair.token }),
  });
}

export const registerMobileLink = Effect.fn("mobile.registerMobileLink")(function* (uri: string, expected?: EnvironmentId) {
  const registration = yield* Effect.tryPromise({ try: () => prepareMobileLink(uri, expected), catch: (cause) => cause instanceof Error ? cause : new Error("Mobile Link pairing failed.") });
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  yield* registry.register(registration, { knownAddressOnly: expected === undefined });
  yield* registry.setCompatibility(registration.target.environmentId, null);
  return registration.target.environmentId;
});
