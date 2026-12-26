import type * as Duration from "effect/Duration";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";

/** The local server address Serve maps to, without binding a port. */
export const layerServerAddress = (port: number) =>
  Layer.succeed(
    HttpServer.HttpServer,
    HttpServer.make({
      serve: () => Effect.void,
      address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", port),
    }),
  );

const encoder = new TextEncoder();

export const makeTailscaleSpawner = (
  handle: (
    args: ReadonlyArray<string>,
  ) => { code: number; stdout?: string; stderr?: string; ackDelay?: Duration.Input } | undefined,
) =>
  ChildProcessSpawner.make((command) => {
    if (command._tag !== "StandardCommand")
      return Effect.die("Expected a single Tailscale command");
    const result = handle(command.args.map(String));
    const exitCode =
      result === undefined
        ? Effect.never
        : Effect.succeed(ChildProcessSpawner.ExitCode(result.code)).pipe(
            Effect.delay(result.ackDelay ?? 0),
          );
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode,
        exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(encoder.encode(result?.stdout ?? "")),
        stderr: Stream.make(encoder.encode(result?.stderr ?? "")),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
