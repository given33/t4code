import {
  DirectoryMachine,
  type DirectoryCommand,
  type DirectoryResult,
} from "@t3tools/contracts/t4/googleDirectory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isBenchmarkAddressHost,
  isLocalLoopbackHost,
  isPrivateNetworkHost,
} from "@t3tools/shared/hostClassification";
import * as Schema from "effect/Schema";

export const googleDirectoryScope = "https://www.googleapis.com/auth/drive.appdata";
const drive = "https://www.googleapis.com/drive/v3/";
const fileName = "t4-machine-v1.json";
const maxAddresses = 12;
const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(DirectoryMachine));
const account = Schema.Struct({
  user: Schema.Struct({ permissionId: Schema.NonEmptyString, emailAddress: Schema.NonEmptyString }),
});
const page = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({ id: Schema.String, description: Schema.optional(Schema.String) }),
  ),
  nextPageToken: Schema.optional(Schema.String),
});

export interface DirectoryAuth {
  token(interactive: boolean): Promise<string | null>;
  signOut(): Promise<void>;
}

function directAddress(raw: string) {
  if (
    !/^https?:\/\/[^/\\\s]+\/?$/iu.test(raw) ||
    raw.length > 512 ||
    raw.includes("?") ||
    raw.includes("#") ||
    raw.includes("@")
  )
    return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$|\.$/gu, "");
    if (
      url.pathname !== "/" ||
      !host ||
      isLocalLoopbackHost(host) ||
      isBenchmarkAddressHost(host) ||
      /^(?:0\.|169\.254\.|::(?:ffff:|$)|fe[89ab][0-9a-f]:)|\.localhost\.?$/iu.test(host)
    )
      return null;
    if (url.protocol === "https:") return url.origin;
    if (url.protocol !== "http:" || !isPrivateNetworkHost(host)) return null;
    if (
      !/^(?:10\.|192\.168\.|172\.\d+\.|100\.\d+\.|f[cd][\da-f]{2}:)|\.(?:ts\.net|local)$/iu.test(
        host,
      )
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function directoryMachine(input: DirectoryMachine): DirectoryMachine | null {
  const label = input.label.trim();
  if (
    !label ||
    label.length > 128 ||
    !input.environmentId.trim() ||
    input.environmentId.length > 255 ||
    /[\p{Cc}\p{Cf}]/u.test(label + input.environmentId)
  )
    return null;
  const addresses = [
    ...new Set(input.addresses.map(directAddress).filter((item) => item !== null)),
  ].slice(0, maxAddresses);
  return addresses.length ? { environmentId: input.environmentId, label, addresses } : null;
}

const empty: DirectoryResult = { email: null, machines: [], error: null };
type Request = (
  path: string,
  method?: "POST" | "PATCH" | "DELETE",
  body?: object,
) => Promise<unknown>;
class Expired extends Schema.TaggedError<Expired>()("GoogleDirectorySessionExpired", {}) {}
const isExpired = Schema.is(Expired);

// One small metadata-only file per host avoids overwriting the other machines during concurrent edits.
async function readDirectory(request: Request) {
  const entries = new Map<EnvironmentId, { machine: DirectoryMachine; ids: string[] }>();
  const query = new URLSearchParams({
    spaces: "appDataFolder",
    q: "trashed = false and name = '" + fileName + "'",
    fields: "nextPageToken,files(id,description)",
    orderBy: "modifiedTime desc",
    pageSize: "100",
  });
  for (let i = 0; i < 10; i++) {
    const response = Schema.decodeUnknownSync(page)(await request("files?" + query.toString()));
    for (const file of response.files) {
      if (!file.description || file.description.length > 8192 || !/^[\w-]+$/u.test(file.id))
        continue;
      const parsed = decodeRecord(file.description);
      if (parsed._tag === "None") continue;
      const machine = directoryMachine(parsed.value);
      if (!machine) continue;
      const entry = entries.get(machine.environmentId);
      if (entry) entry.ids.push(file.id);
      else entries.set(machine.environmentId, { machine, ids: [file.id] });
    }
    if (!response.nextPageToken) return entries;
    query.set("pageToken", response.nextPageToken);
  }
  throw new Error("Directory page limit");
}

export function googleDirectoryClient(auth: DirectoryAuth, transport: typeof fetch = fetch) {
  let owner: string | null = null;
  let last: DirectoryResult = empty;
  let pending = false;
  return async (command: DirectoryCommand): Promise<DirectoryResult> => {
    if (pending) throw new Error("Directory busy");
    pending = true;
    let authenticated = false;
    let email: string | null = null;
    try {
      if (command === "signIn" || command === "signOut") {
        last = empty;
        owner = null;
      }
      if (command === "signOut") {
        await auth.signOut();
        return empty;
      }
      const token = await auth.token(command === "signIn");
      if (!token) {
        const expired = owner !== null;
        last = empty;
        owner = null;
        return { ...empty, error: expired ? "expired" : null };
      }
      const change = typeof command === "string" ? null : command;
      authenticated = true;
      const request: Request = async (path, method, body) => {
        const response = await transport(drive + path, {
          method: method ?? "GET",
          headers: {
            Authorization: "Bearer " + token,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status === 401) throw new Expired({});
        if (!response.ok) throw new Error("Drive request failed");
        return response.status === 204 ? undefined : response.json();
      };
      const { user } = Schema.decodeUnknownSync(account)(
        await request("about?fields=user(permissionId,emailAddress)"),
      );
      const sameOwner = owner === user.permissionId;
      if (!sameOwner || last.email !== user.emailAddress) last = empty;
      owner = user.permissionId;
      email = user.emailAddress;
      let entries = await readDirectory(request);
      // Electron windows share a login and can be displaying different snapshots.
      if (change && sameOwner && change.email === email) {
        if ("publish" in change) {
          const machine = directoryMachine(change.publish);
          if (!machine) throw new Error("No direct endpoint");
          const id = entries.get(machine.environmentId)?.ids[0];
          const description = JSON.stringify(machine);
          if (id) await request("files/" + id, "PATCH", { description });
          else
            await request("files", "POST", {
              name: fileName,
              parents: ["appDataFolder"],
              description,
            });
        } else {
          for (const id of entries.get(change.remove)?.ids ?? [])
            await request("files/" + id, "DELETE");
        }
        entries = await readDirectory(request);
      }
      last = {
        email,
        machines: Array.from(entries.values(), (entry) => entry.machine),
        error: null,
      };
      return last;
    } catch (error) {
      if (isExpired(error) || !authenticated) {
        last = empty;
        owner = null;
        return { ...empty, error: authenticated ? "expired" : "auth" };
      }
      // Only the Drive account lookup proves this window is still looking at the same owner.
      return { email, machines: email && last.email === email ? last.machines : [], error: "sync" };
    } finally {
      pending = false;
    }
  };
}

export function directoryStore(run: (command: DirectoryCommand) => Promise<DirectoryResult>) {
  let state = { ...empty, busy: false };
  const listeners = new Set<() => void>();
  function update(result: DirectoryResult, busy: boolean) {
    state = { ...result, busy };
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => state,
    async dispatch(command: DirectoryCommand) {
      if (state.busy) return;
      update(command === "signOut" || command === "signIn" ? empty : state, true);
      try {
        update(await run(command), false);
      } catch {
        update({ ...empty, error: "sync" }, false);
      }
    },
  };
}
