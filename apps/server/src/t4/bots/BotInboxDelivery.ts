import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { T4BotInboxItem } from "@t3tools/contracts/t4/bot";
import {
  RelayApi,
  type RelayAgentActivityPublishProofPayload,
  type RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import { normalizeRelayIssuer, RELAY_ACTIVITY_PUBLISH_TYP } from "@t3tools/shared/relayJwt";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import {
  isAgentActivityPublishingEnabledValue,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../../cloud/config.ts";
import { EnvironmentSigningKey } from "../../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RealmGate from "../realm/RealmGate.ts";

export interface BotInboxDeliveryOutcome {
  readonly delivered: boolean;
  readonly error?: string;
}

export class BotInboxDelivery extends Context.Service<
  BotInboxDelivery,
  {
    readonly deliver: (
      item: T4BotInboxItem,
      botName: string,
      assignedProjectIds?: ReadonlyArray<ProjectId>,
    ) => Effect.Effect<BotInboxDeliveryOutcome>;
  }
>()("t3/t4/bots/BotInboxDelivery") {}

const makeRelayDelivery = Effect.gen(function* () {
  const secrets = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const signingKey = yield* Effect.serviceOption(EnvironmentSigningKey);
  const serverEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);
  const realmGate = yield* RealmGate.RealmGate;
  const httpClient = yield* Effect.serviceOption(HttpClient.HttpClient);
  const random = yield* SecureRandom.SecureRandom;

  const deliver = Effect.fn("BotInboxDelivery.deliver")(function* (
    item: T4BotInboxItem,
    botName: string,
    assignedProjectIds?: ReadonlyArray<ProjectId>,
  ): Effect.fn.Return<BotInboxDeliveryOutcome> {
    if (item.level === "digest") {
      return { delivered: true };
    }
    if (
      Option.isNone(secrets) ||
      Option.isNone(signingKey) ||
      Option.isNone(serverEnvironment) ||
      Option.isNone(httpClient)
    ) {
      return {
        delivered: false,
        error: "Push relay transport is unavailable; awaiting connected client acknowledgement.",
      };
    }

    const readSecretText = (name: string): Effect.Effect<string | null> =>
      secrets.value.get(name).pipe(
        Effect.map((bytes) =>
          Option.isSome(bytes) ? new TextDecoder().decode(bytes.value) : null,
        ),
        Effect.orElseSucceed(() => null),
      );

    const publishRaw = yield* readSecretText(PUBLISH_AGENT_ACTIVITY_SECRET);
    if (!isAgentActivityPublishingEnabledValue(publishRaw)) {
      return {
        delivered: false,
        error: "Mobile push activity publishing is disabled on this environment.",
      };
    }

    const [rawUrl, rawIssuer, rawCredential] = yield* Effect.all([
      readSecretText(RELAY_URL_SECRET),
      readSecretText(RELAY_ISSUER_SECRET),
      readSecretText(RELAY_ENVIRONMENT_CREDENTIAL_SECRET),
    ]);
    const relayUrl = rawUrl?.trim();
    const relayIssuer = (rawIssuer ?? rawUrl)?.trim();
    const credential = rawCredential?.trim();
    if (!relayUrl || !relayIssuer || !credential) {
      return {
        delivered: false,
        error: "Relay push link credentials are not configured; awaiting direct client delivery.",
      };
    }

    const environmentId = yield* serverEnvironment.value.getEnvironmentId;
    const candidateProjectIds = [...new Set([item.projectId, ...(assignedProjectIds ?? [])])];
    const realms = yield* Effect.forEach(
      candidateProjectIds,
      (projectId) => realmGate.projectRealm(projectId),
      { concurrency: 4 },
    );
    const isCompany = realms.includes("company");

    const projectOpt = Option.isSome(projects)
      ? yield* projects.value
          .getById(item.projectId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
      : Option.none();
    const projectTitle = isCompany
      ? "Protected Workspace"
      : Option.map(projectOpt, (p) => p.title).pipe(Option.getOrElse(() => "Workspace")) ||
        "Workspace";
    const threadTitle = isCompany ? "Bot Duty" : botName;
    const headline = isCompany
      ? item.level === "critical"
        ? "Critical bot alert waiting"
        : "Bot decision waiting"
      : `[${item.level.toUpperCase()}] ${item.title}`.slice(0, 140);
    const detail = isCompany
      ? undefined
      : item.summaryMd.replace(/\s+/gu, " ").trim().slice(0, 150);

    const now = yield* DateTime.now;
    const expiresAt = DateTime.add(now, { minutes: 5 });
    const state: RelayAgentActivityState = {
      environmentId,
      threadId: item.botThreadId,
      projectTitle,
      threadTitle,
      phase: item.level === "question" ? "waiting_for_input" : "waiting_for_approval",
      headline,
      ...(detail ? { detail } : {}),
      modelTitle: "T4 Bot",
      updatedAt: DateTime.formatIso(now),
      deepLink: `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(item.botThreadId)}`,
    };

    const jti = yield* random.uuidV4();
    const proofPayload = {
      iss: `t3-env:${environmentId}`,
      aud: normalizeRelayIssuer(relayIssuer),
      sub: environmentId,
      jti,
      iat: Math.floor(now.epochMilliseconds / 1_000),
      exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
      environmentId: environmentId as RelayAgentActivityPublishProofPayload["environmentId"],
      threadId: item.botThreadId,
      state,
    } satisfies RelayAgentActivityPublishProofPayload;

    const proofExit = yield* signingKey.value
      .sign({ typ: RELAY_ACTIVITY_PUBLISH_TYP, payload: proofPayload })
      .pipe(Effect.result);
    if (proofExit._tag === "Failure") {
      return { delivered: false, error: "Failed to sign relay delivery proof." };
    }

    const clientExit = yield* HttpApiClient.make(RelayApi, {
      baseUrl: relayUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.setHeader("authorization", `Bearer ${credential}`),
      ),
    }).pipe(
      Effect.flatMap((client) =>
        client.server.publishAgentActivity({
          params: { environmentId, threadId: item.botThreadId },
          payload: { state, proof: proofExit.success },
        }),
      ),
      Effect.timeout("10 seconds"),
      Effect.provideService(HttpClient.HttpClient, httpClient.value),
      Effect.result,
    );

    if (clientExit._tag === "Failure") {
      return { delivered: false, error: "Relay push delivery request failed or timed out." };
    }

    const response = clientExit.success;
    const accepted = response.deliveries.filter((d) => d.ok || d.queued === true).length;
    if (!response.ok || accepted === 0) {
      return {
        delivered: false,
        error:
          response.deliveries.length === 0
            ? "No registered mobile push devices acknowledged delivery."
            : "Push relay reported zero successful device deliveries.",
      };
    }

    return { delivered: true };
  });

  return BotInboxDelivery.of({ deliver });
});

export const layerRelay = Layer.effect(BotInboxDelivery, makeRelayDelivery);

export const layerTest = (
  deliverFn: (
    item: T4BotInboxItem,
    botName: string,
    assignedProjectIds?: ReadonlyArray<ProjectId>,
  ) => Effect.Effect<BotInboxDeliveryOutcome>,
): Layer.Layer<BotInboxDelivery> =>
  Layer.succeed(BotInboxDelivery, BotInboxDelivery.of({ deliver: deliverFn }));
