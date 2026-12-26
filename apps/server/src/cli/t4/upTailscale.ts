import { tailnetGrantSnippet } from "@t3tools/contracts/tailnet";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import {
  isTailscaleIpv4Address,
  readTailscaleStatus,
  readTailscaleWhois,
  type TailscaleStatus,
} from "@t3tools/tailscale";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Prompt from "effect/cli/Prompt";
import * as CliError from "effect/cli/CliError";

import * as ServerConfig from "../../config.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../../serverRuntimeState.ts";
import { renderTerminalQrCode } from "../../startupAccess.ts";
import * as CliService from "../service.ts";
import { readFailure, signInBlocker } from "../tailscale.ts";

export const upError = (reason: string) =>
  new CliError.UserError({ cause: reason, userMessage: reason });

const interactiveTerminal = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

// The values the server's Config.Boolean accepts.
export const parseBoolean = (value: string | undefined) =>
  value === undefined
    ? undefined
    : ["true", "yes", "on", "1", "y"].includes(value)
      ? true
      : ["false", "no", "off", "0", "n"].includes(value)
        ? false
        : undefined;

/** What a running service read from `service.env` when it started. */
export const serviceSettings = (entries: Readonly<Record<string, string>>, installed: boolean) => ({
  // An installed service with no T3CODE_LAN keeps the old default: on.
  lan: parseBoolean(entries.T3CODE_LAN) ?? installed,
  tailscale: parseBoolean(entries.T3CODE_TAILSCALE_SIGN_IN) ?? false,
  owner: entries.T3CODE_TAILSCALE_OWNER ?? null,
  port: entries.T3CODE_PORT ?? String(ServerConfig.DEFAULT_PORT),
  tailscaleServe: parseBoolean(entries.T3CODE_TAILSCALE_SERVE) ?? false,
});

export type ServiceSettings = ReturnType<typeof serviceSettings>;

export const sameSettings = (a: ServiceSettings, b: ServiceSettings) =>
  a.lan === b.lan &&
  a.tailscale === b.tailscale &&
  a.owner === b.owner &&
  a.port === b.port &&
  a.tailscaleServe === b.tailscaleServe;

// Serve only runs with Tailscale on in `t3 up`, so turning Tailscale off stops it too.
// Written as false, not removed, so a value the service inherits cannot turn them back on.
export const TAILSCALE_OFF = { T3CODE_TAILSCALE_SIGN_IN: "false", T3CODE_TAILSCALE_SERVE: "false" };

export interface Owner {
  readonly userId: string;
  readonly login: string | null;
}

const loginOf = (status: TailscaleStatus, userId: string | null) =>
  status.users.find((user) => user.userId === userId)?.loginName ?? null;

const ownerForLogin = (status: TailscaleStatus, login: string) => {
  const wanted = login.trim().toLowerCase();
  const user = status.users.find((candidate) => candidate.loginName?.toLowerCase() === wanted);
  return user === undefined
    ? Effect.fail(
        upError(
          `No Tailscale user with the login ${login.trim()} is visible from this host. Check the spelling, or sign in to Tailscale on one of that user's devices first.`,
        ),
      )
    : Effect.succeed({ userId: user.userId, login: user.loginName } satisfies Owner);
};

/** The SSH client's user, when it connects over the tailnet from one of its own devices. */
const proposeSshOwner = Effect.fn("cli.up.proposeSshOwner")(function* () {
  const env = yield* HostProcess.Environment;
  const clientAddress = env.SSH_CONNECTION?.trim().split(/\s+/u)[0];
  if (clientAddress === undefined || !isTailscaleIpv4Address(clientAddress)) {
    return Option.none<Owner>();
  }
  const node = yield* readTailscaleWhois(clientAddress).pipe(Effect.option);
  return Option.filter(
    node,
    (value) => value.tags.length === 0 && value.sharerUserId === null,
  ).pipe(Option.map((value): Owner => ({ userId: value.userId, login: value.loginName })));
});

export const resolveOwner = Effect.fn("cli.up.resolveOwner")(function* (
  status: TailscaleStatus,
  ownerLogin: Option.Option<string>,
  /** The owner a previous `t3 up` saved, kept unless `--owner` names another. */
  savedUserId: string | undefined,
  /** False with `--yes` or no terminal: fail with the flag to pass instead. */
  interactive: boolean,
) {
  if (status.selfTags.length === 0) {
    if (status.selfUserId === null) {
      return yield* upError("Tailscale did not report this host's user.");
    }
    const own: Owner = { userId: status.selfUserId, login: loginOf(status, status.selfUserId) };
    if (Option.isSome(ownerLogin)) {
      const requested = yield* ownerForLogin(status, ownerLogin.value);
      if (requested.userId !== own.userId) {
        return yield* upError(
          `This host is not tagged, so its owner is its own Tailscale user (${own.login ?? own.userId}). Drop --owner, or tag the host first.`,
        );
      }
    }
    return own;
  }
  if (Option.isSome(ownerLogin)) return yield* ownerForLogin(status, ownerLogin.value);
  if (savedUserId !== undefined)
    return { userId: savedUserId, login: loginOf(status, savedUserId) };
  if (!interactive) {
    return yield* upError(
      "This machine is tagged. Set its Tailscale owner with `--owner <login>`, or use `--require-grant`.",
    );
  }
  const proposed = yield* proposeSshOwner();
  if (Option.isSome(proposed)) {
    const accepted = yield* Prompt.run(
      Prompt.Confirm({
        message: `Use ${proposed.value.login ?? proposed.value.userId} as this machine's Tailscale owner?`,
        initial: true,
      }),
    );
    if (accepted) return proposed.value;
  }
  const login = yield* Prompt.run(Prompt.String({ message: "Tailscale owner login:" }));
  return yield* ownerForLogin(status, login);
});

/** Tailscale's state here, or why Tailscale sign-in cannot work on this machine. */
export const checkTailscale = Effect.fn("cli.up.checkTailscale")(function* () {
  const platform = yield* HostProcess.Platform;
  const read = yield* Effect.result(readTailscaleStatus("active"));
  if (Result.isFailure(read)) {
    return { ok: false, reason: readFailure(read.failure, platform) } as const;
  }
  const value = read.success;
  const blocker = signInBlocker(value, platform);
  // signInBlocker already refuses a host with no IPv4 address.
  const address = value.tailnetIpv4Addresses[0];
  if (blocker !== null || address === undefined) {
    return { ok: false, reason: blocker ?? "Tailscale reported no IPv4 address." } as const;
  }
  return { ok: true, status: value, address } as const;
});

const indent = (text: string) =>
  text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");

/**
 * Discovery probes only the default port, so `t3 up` pins it rather than let
 * the server fall back to the next free one. A port the user set is kept.
 */
export const upPortCheck = (input: {
  readonly configuredPort: string | undefined;
  /** Whether the port the service will use, configured or default, is free. */
  readonly portFree: boolean;
  /** The live server this T3 home already runs, if any. */
  readonly running: { readonly port: number; readonly serviceManaged: boolean } | null;
}): "ok" | "taken" | "custom" | "manual" => {
  // The service cannot take this home over from a server started by hand.
  if (input.running !== null && !input.running.serviceManaged) return "manual";
  const port =
    input.configuredPort === undefined ? ServerConfig.DEFAULT_PORT : Number(input.configuredPort);
  if (!input.portFree && input.running?.port !== port) return "taken";
  return port === ServerConfig.DEFAULT_PORT ? "ok" : "custom";
};

/** The `service.env` entries Tailscale sign-in needs, after checking the port and owner. */
export const tailscaleEntries = Effect.fn("cli.up.tailscale_entries")(function* (
  tailscale: { readonly status: TailscaleStatus },
  flags: {
    readonly owner: Option.Option<string>;
    readonly tailscaleServe: Option.Option<boolean>;
    readonly yes: boolean;
  },
  requireGrant: boolean,
) {
  const config = yield* ServerConfig.ServerConfig;
  const { entries, path: serviceEnvPath } = yield* CliService.readServiceEnv(config.baseDir);
  const tagged = tailscale.status.selfTags.length > 0;
  // With grants required, the policy names who gets in, so the box needs no owner.
  // A requested owner is saved even when grants decide who gets in.
  const owner =
    requireGrant && Option.isNone(flags.owner)
      ? null
      : yield* resolveOwner(
          tailscale.status,
          flags.owner,
          entries.T3CODE_TAILSCALE_OWNER,
          !flags.yes && interactiveTerminal(),
        );
  const configuredPort = entries.T3CODE_PORT;
  const port = Number(configuredPort ?? ServerConfig.DEFAULT_PORT);
  const net = yield* NetService.NetService;
  const runtime = yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath);
  const running = Option.filter(runtime, (state) => isProcessAlive(state.pid));
  const portCheck = upPortCheck({
    configuredPort,
    portFree: yield* net.canListenOnHost(port, "0.0.0.0"),
    running: Option.match(running, {
      onNone: () => null,
      onSome: (state) => ({ port: state.port, serviceManaged: state.serviceManaged === true }),
    }),
  });
  if (portCheck === "manual") {
    return yield* upError(
      `T4 Code is already running outside the service for ${config.baseDir}. Stop it, then run \`t3 up\`.`,
    );
  }
  if (portCheck === "taken") {
    return yield* upError(
      `Port ${port} is in use. Free it, or set T3CODE_PORT in ${serviceEnvPath} and add this machine by name and port.`,
    );
  }
  if (portCheck === "custom") {
    yield* Console.warn(
      `Custom port ${configuredPort} from ${serviceEnvPath}. Other devices find machines only on port ${ServerConfig.DEFAULT_PORT}, so add this one by name and port.`,
    );
  }
  const saved = entries.T3CODE_TAILSCALE_OWNER;
  return {
    // A saved owner still names the box in the printed grant when grants are required.
    owner:
      owner ??
      (saved === undefined || !tagged
        ? null
        : { userId: saved, login: loginOf(tailscale.status, saved) }),
    port,
    entries: {
      T3CODE_TAILSCALE_SIGN_IN: "true",
      T3CODE_PORT: configuredPort ?? String(ServerConfig.DEFAULT_PORT),
      // The user ID, never the login: logins can be renamed.
      ...(owner === null ? {} : { T3CODE_TAILSCALE_OWNER: tagged ? owner.userId : undefined }),
      ...Option.match(flags.tailscaleServe, {
        onNone: () => ({}),
        onSome: (on) => ({ T3CODE_TAILSCALE_SERVE: on ? "true" : "false" }),
      }),
    },
  };
});

export const formatTailscale = (
  tailscale: { readonly status: TailscaleStatus; readonly address: string },
  owner: Owner | null,
  port: number,
  requireGrant: boolean,
) => {
  const { status, address } = tailscale;
  const tagged = status.selfTags.length > 0;
  const directUrl = `http://${address}:${port}`;
  const dst = status.selfTags[0] ?? address;
  // The owner, or the host's own user on an untagged box. A tagged box's user is the
  // shared "tagged-devices" user, which no policy can name, so it gets a placeholder.
  const src =
    owner?.login ??
    (tagged || status.selfUserId === null ? null : loginOf(status, status.selfUserId)) ??
    "you@example.com";
  return [
    `Tailscale: ${status.magicDnsName ?? address}`,
    ...(owner === null ? [] : [`Owner: ${owner.login ?? owner.userId}`]),
    `Add this machine: ${directUrl}`,
    // A QR code is noise in a log.
    ...(process.stdout.isTTY ? [renderTerminalQrCode(directUrl)] : []),
    // Other devices look for machines only on the default port.
    ...(port === ServerConfig.DEFAULT_PORT
      ? [
          // Discovery shows a tagged host to everyone, an untagged one only to its user.
          tagged
            ? "Desktops on this tailnet find this machine automatically; a phone adds it by the address above."
            : "Your own desktops on this tailnet find this machine automatically; a phone or another user's device adds it by the address above.",
        ]
      : []),
    "",
    ...(requireGrant
      ? [
          "Add this grant to your tailnet policy:",
          indent(tailnetGrantSnippet(src, dst, port)),
          // A tagged host with no owner lets in only granted devices either way.
          ...(tagged && owner === null
            ? []
            : [
                "Let your untagged devices in without a grant while your policy grants no device here: `t3 tailscale require-grant off`.",
              ]),
        ]
      : [
          "While your tailnet policy grants no device here, your untagged devices can sign in, agents on them included.",
          "Require policy grants: `t3 tailscale require-grant on`.",
        ]),
  ].join("\n");
};
