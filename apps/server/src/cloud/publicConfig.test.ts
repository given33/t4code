import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { makeCloudCliOAuthConfig, resolveCloudCliOAuthConfig } from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("derives direct Clerk OAuth endpoints from statically injected public config", () =>
  Effect.gen(function* () {
    const config = yield* makeCloudCliOAuthConfig({
      clerkPublishableKeyFallback: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==",
      clerkCliOAuthClientIdFallback: "oauth_client_embedded",
    }).pipe(provideEnv({}));

    assert.deepEqual(config, {
      tokenEndpoint: "https://clerk.example.test/oauth/token",
      deviceAuthorizationEndpoint: "https://clerk.example.test/oauth/device_authorization",
      clientId: "oauth_client_embedded",
      loopbackPort: 34338,
      redirectUri: "http://127.0.0.1:34338/callback",
      scopes: ["openid", "profile", "email", "offline_access"],
    });
  }),
);

it.effect("does not send custom Relay discovery failures to Clerk", () =>
  Effect.gen(function* () {
    const relay = "https://relay.example.test";
    const config = (response: Response) =>
      resolveCloudCliOAuthConfig().pipe(
        provideEnv({
          T3CODE_RELAY_URL: relay,
          T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==",
          T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_client_legacy",
        }),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, response)),
          ),
        ),
      );
    const error = yield* Effect.flip(config(new Response("offline", { status: 502 })));
    assert.include(error.message, "HTTP 502");
    const html = yield* Effect.flip(config(new Response("<html/>")));
    assert.include(html.message, "expected JSON");
    const discovery = {
      version: 1,
      mode: "relay-google",
      providers: ["google"],
      issuer: relay,
      authorization_endpoint: relay + "/authorize",
      token_endpoint: relay + "/token",
      revocation_endpoint: relay + "/revoke",
      userinfo_endpoint: relay + "/me",
      sessions_endpoint: relay + "/sessions",
    };
    const mismatch = yield* Effect.flip(
      config(Response.json({ ...discovery, issuer: "https://different.test" })),
    );
    assert.include(mismatch.message, "issuer mismatch");
    assert.equal((yield* config(Response.json(discovery))).issuer, relay);
    assert.equal(
      (yield* config(new Response(null, { status: 404 }))).clientId,
      "oauth_client_legacy",
    );
  }),
);
