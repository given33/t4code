import {
  T4_RELAY_AUTH_AUTHORIZE_PATH,
  T4_RELAY_AUTH_CONSENT_PATH,
  T4_RELAY_AUTH_DEVICE_PATH,
  T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
  T4_RELAY_AUTH_DISCOVERY_PATH,
  T4_RELAY_AUTH_GOOGLE_CALLBACK_PATH,
  T4_RELAY_AUTH_REVOKE_PATH,
  T4_RELAY_AUTH_SESSIONS_PATH,
  T4_RELAY_AUTH_TOKEN_PATH,
  T4_RELAY_AUTH_USERINFO_PATH,
} from "@t3tools/shared/t4RelayAuth";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  renderAuthErrorHtml,
  renderDeviceApproveHtml,
  renderDeviceVerifyDoneHtml,
  renderDeviceVerifyStartHtml,
  renderWebConsentHtml,
} from "./html.ts";
import { T4RelayAuthError, T4RelayAuthService } from "./service.ts";

const SECURE_COOKIE_NAME = "__Host-t4_auth_flow";
const HTTP_COOKIE_NAME = "t4_auth_flow";
const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const AUTH_RATE_LIMIT_MAX_REQUESTS = 40;
const AUTH_RATE_LIMIT_WINDOW_MS = 60_000;

export class T4AuthRateLimiter extends Context.Service<
  T4AuthRateLimiter,
  {
    readonly allow: (key: string) => Effect.Effect<boolean>;
  }
>()("t3code-relay/t4/auth/router/T4AuthRateLimiter") {}

export const layerMemoryT4AuthRateLimiter = Layer.sync(T4AuthRateLimiter, () => {
  const buckets = new Map<string, { count: number; resetAtMs: number }>();
  return T4AuthRateLimiter.of({
    allow: Effect.fn("T4AuthRateLimiter.allow")(function* (key) {
      const nowMs = yield* Clock.currentTimeMillis;
      if (buckets.size > 4_096) {
        for (const [entryKey, bucket] of buckets) {
          if (bucket.resetAtMs <= nowMs) buckets.delete(entryKey);
        }
      }
      const current = buckets.get(key);
      if (!current || current.resetAtMs <= nowMs) {
        buckets.set(key, { count: 1, resetAtMs: nowMs + AUTH_RATE_LIMIT_WINDOW_MS });
        return true;
      }
      if (current.count >= AUTH_RATE_LIMIT_MAX_REQUESTS) {
        return false;
      }
      current.count += 1;
      return true;
    }),
  });
});

export function isT4AuthSensitivePath(url: string): boolean {
  return url.startsWith("/v1/t4/auth/");
}

/** Strips sensitive query params (`code`, `state`, `user_code`) from auth URLs before logging or tracing. */
export function redactT4AuthUrl(url: string): string {
  const queryIdx = url.indexOf("?");
  if (queryIdx < 0) return url;
  return `${url.slice(0, queryIdx)}?[redacted]`;
}

function readCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

function readFlowCookie(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = request.headers.cookie;
  return readCookie(header, SECURE_COOKIE_NAME) ?? readCookie(header, HTTP_COOKIE_NAME);
}

function buildFlowSetCookie(token: string, secure: boolean): string {
  const name = secure ? SECURE_COOKIE_NAME : HTTP_COOKIE_NAME;
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=600",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function buildClearFlowCookie(secure: boolean): string {
  const name = secure ? SECURE_COOKIE_NAME : HTTP_COOKIE_NAME;
  const parts = [`${name}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function clientIpKey(request: HttpServerRequest.HttpServerRequest, bucket: string): string {
  const forwarded =
    request.headers["cf-connecting-ip"] ??
    request.headers["x-forwarded-for"]?.split(",")[0]?.trim() ??
    "unknown";
  return `${bucket}:${forwarded}`;
}

function readBearerToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const auth = request.headers.authorization?.trim();
  if (!auth) return null;
  if (auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

function noStoreJson(body: unknown, status = 200): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: {
      "cache-control": "no-store",
      pragma: "no-cache",
    },
  });
}

const GOOGLE_OAUTH_FORM_ACTION_ORIGIN = "https://accounts.google.com";

function formatCspFormAction(extraOrigins: ReadonlyArray<string> = []): string {
  const sources = new Set<string>(["'self'"]);
  for (const raw of extraOrigins) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        sources.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin values.
    }
  }
  return [...sources].join(" ");
}

function noStoreHtml(
  html: string,
  status = 200,
  options?: { readonly formActionOrigins?: ReadonlyArray<string> },
): HttpServerResponse.HttpServerResponse {
  const formAction = formatCspFormAction(options?.formActionOrigins);
  return HttpServerResponse.text(html, {
    status,
    contentType: "text/html; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      pragma: "no-cache",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'`,
    },
  });
}

function oauthErrorResponse(error: T4RelayAuthError): HttpServerResponse.HttpServerResponse {
  if (error.code === "disabled") {
    return HttpServerResponse.empty({ status: 404 });
  }
  return noStoreJson(
    {
      error: error.code,
      error_description: error.description,
    },
    error.httpStatus,
  );
}

const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const parseFormOrJsonBody = Effect.fn("t4.auth.parseFormOrJsonBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
): Effect.fn.Return<Record<string, string>, T4RelayAuthError> {
  const contentType = (request.headers["content-type"] ?? "").toLowerCase();
  const text = yield* request.text.pipe(
    Effect.mapError(
      (cause) =>
        new T4RelayAuthError({
          cause,
          code: "invalid_request",
          description: "Could not read request body.",
          httpStatus: 400,
        }),
    ),
  );
  if (contentType.includes("application/json")) {
    const parsed = yield* decodeUnknownJson(text).pipe(
      Effect.mapError(
        (cause) =>
          new T4RelayAuthError({
            cause,
            code: "invalid_request",
            description: "Invalid JSON request body.",
            httpStatus: 400,
          }),
      ),
    );
    if (typeof parsed !== "object" || parsed === null) {
      return {};
    }
    const record: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") record[k] = v;
    }
    return record;
  }
  const params = new URLSearchParams(text);
  const record: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    record[k] = v;
  }
  return record;
});

const requireRateLimit = Effect.fn("t4.auth.requireRateLimit")(function* (bucket: string) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const limiter = yield* T4AuthRateLimiter;
  const allowed = yield* limiter.allow(clientIpKey(request, bucket));
  if (!allowed) {
    return yield* new T4RelayAuthError({
      code: "invalid_request",
      description: "Too many authentication requests. Please wait a moment and try again.",
      httpStatus: 429,
    });
  }
});

const routeDiscovery = HttpRouter.add(
  "GET",
  T4_RELAY_AUTH_DISCOVERY_PATH,
  Effect.gen(function* () {
    const auth = yield* T4RelayAuthService;
    return yield* auth.discoveryMetadata().pipe(
      Effect.map((metadata) =>
        HttpServerResponse.jsonUnsafe(metadata, {
          status: 200,
          headers: { "cache-control": "public, max-age=300" },
        }),
      ),
      Effect.catch((error) => Effect.succeed(oauthErrorResponse(error))),
    );
  }),
);

const routeAuthorize = HttpRouter.add(
  "GET",
  T4_RELAY_AUTH_AUTHORIZE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    return yield* Effect.gen(function* () {
      yield* requireRateLimit("authorize");
      const parsedUrl = new URL(request.url, "https://relay.invalid");
      const result = yield* auth.startAuthorize({
        clientId: parsedUrl.searchParams.get("client_id") ?? "",
        redirectUri: parsedUrl.searchParams.get("redirect_uri") ?? "",
        state: parsedUrl.searchParams.get("state") ?? "",
        codeChallenge: parsedUrl.searchParams.get("code_challenge") ?? "",
        codeChallengeMethod: parsedUrl.searchParams.get("code_challenge_method") ?? "",
        dpopJkt: parsedUrl.searchParams.get("dpop_jkt"),
        deviceLabel: parsedUrl.searchParams.get("device_label"),
      });
      return HttpServerResponse.redirect(result.googleAuthorizeUrl, {
        status: 302,
        headers: {
          "cache-control": "no-store",
          pragma: "no-cache",
          "referrer-policy": "no-referrer",
          "set-cookie": buildFlowSetCookie(result.browserBindingToken, result.secureCookie),
        },
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          error.code === "disabled"
            ? HttpServerResponse.empty({ status: 404 })
            : noStoreHtml(
                renderAuthErrorHtml({
                  title: "Sign-in request invalid",
                  message: error.description,
                }),
                error.httpStatus,
              ),
        ),
      ),
    );
  }),
);

const routeGoogleCallback = HttpRouter.add(
  "GET",
  T4_RELAY_AUTH_GOOGLE_CALLBACK_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    return yield* Effect.gen(function* () {
      yield* requireRateLimit("callback");
      const parsedUrl = new URL(request.url, "https://relay.invalid");
      const outcome = yield* auth.handleGoogleCallback({
        flowId: parsedUrl.searchParams.get("state") ?? "",
        googleCode: parsedUrl.searchParams.get("code"),
        googleError: parsedUrl.searchParams.get("error"),
        browserBindingCookie: readFlowCookie(request),
      });
      if (outcome._tag === "Redirect") {
        const secure = readCookie(request.headers.cookie, SECURE_COOKIE_NAME) !== null;
        return HttpServerResponse.redirect(outcome.location, {
          status: 302,
          headers: {
            "cache-control": "no-store",
            pragma: "no-cache",
            "referrer-policy": "no-referrer",
            "set-cookie": buildClearFlowCookie(secure),
          },
        });
      }
      if (outcome._tag === "WebConsent") {
        return noStoreHtml(
          renderWebConsentHtml({
            actionPath: T4_RELAY_AUTH_CONSENT_PATH,
            flowId: outcome.flowId,
            consentToken: outcome.consentToken,
            targetOrigin: outcome.targetOrigin,
            email: outcome.email,
          }),
          200,
          { formActionOrigins: [outcome.targetOrigin] },
        );
      }
      return noStoreHtml(
        renderDeviceApproveHtml({
          actionPath: T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
          flowId: outcome.flowId,
          consentToken: outcome.consentToken,
          userCode: outcome.userCode,
          email: outcome.email,
          deviceLabel: outcome.deviceLabel,
        }),
      );
    }).pipe(
      // A reverse proxy may replace the 502 page. Never log the request or its credentials.
      Effect.tapError((error) =>
        error.code === "upstream_error"
          ? Effect.logWarning(`Google sign-in failed. ${error.description}`)
          : Effect.void,
      ),
      Effect.catch((error) =>
        Effect.succeed(
          error.code === "disabled"
            ? HttpServerResponse.empty({ status: 404 })
            : noStoreHtml(
                renderAuthErrorHtml({
                  title: "Google sign-in failed",
                  message: error.description,
                }),
                error.httpStatus,
              ),
        ),
      ),
    );
  }),
);

const routeWebConsent = HttpRouter.add(
  "POST",
  T4_RELAY_AUTH_CONSENT_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    return yield* Effect.gen(function* () {
      yield* requireRateLimit("consent");
      const body = yield* parseFormOrJsonBody(request);
      const result = yield* auth.completeWebConsent({
        flowId: body.flow_id ?? "",
        consentToken: body.consent_token ?? "",
        browserBindingCookie: readFlowCookie(request),
        approve: body.decision === "approve",
      });
      const secure = readCookie(request.headers.cookie, SECURE_COOKIE_NAME) !== null;
      return HttpServerResponse.redirect(result.location, {
        status: 302,
        headers: {
          "cache-control": "no-store",
          pragma: "no-cache",
          "referrer-policy": "no-referrer",
          "set-cookie": buildClearFlowCookie(secure),
        },
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          noStoreHtml(
            renderAuthErrorHtml({
              title: "Sign-in confirmation failed",
              message: error.description,
            }),
            error.httpStatus,
          ),
        ),
      ),
    );
  }),
);

const routeToken = HttpRouter.add(
  "POST",
  T4_RELAY_AUTH_TOKEN_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    return yield* Effect.gen(function* () {
      yield* requireRateLimit("token");
      const body = yield* parseFormOrJsonBody(request);
      const grantType = body.grant_type ?? "";
      if (grantType === "authorization_code") {
        const result = yield* auth.exchangeAuthorizationCode({
          clientId: body.client_id ?? "",
          code: body.code ?? "",
          redirectUri: body.redirect_uri ?? "",
          codeVerifier: body.code_verifier ?? "",
          dpopJkt: body.dpop_jkt ?? null,
          deviceLabel: body.device_label ?? null,
        });
        return noStoreJson(result, 200);
      }
      if (grantType === "refresh_token") {
        const result = yield* auth.refreshSession({
          refreshToken: body.refresh_token ?? "",
          clientId: body.client_id ?? null,
          dpopJkt: body.dpop_jkt ?? null,
        });
        return noStoreJson(result, 200);
      }
      if (grantType === DEVICE_CODE_GRANT_TYPE) {
        const result = yield* auth.pollDeviceToken({
          deviceCode: body.device_code ?? "",
          clientId: body.client_id ?? "",
          dpopJkt: body.dpop_jkt ?? null,
        });
        return noStoreJson(result, 200);
      }
      return yield* new T4RelayAuthError({
        code: "unsupported_grant_type",
        description: `Unsupported grant_type '${grantType}'.`,
        httpStatus: 400,
      });
    }).pipe(Effect.catch((error) => Effect.succeed(oauthErrorResponse(error))));
  }),
);

const routeDeviceStart = HttpRouter.add(
  "POST",
  T4_RELAY_AUTH_DEVICE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    return yield* Effect.gen(function* () {
      yield* requireRateLimit("device");
      const body = yield* parseFormOrJsonBody(request);
      const result = yield* auth.startDeviceAuthorization({
        clientId: body.client_id ?? "t4-cli",
        deviceLabel: body.device_label ?? null,
      });
      return noStoreJson(result, 200);
    }).pipe(Effect.catch((error) => Effect.succeed(oauthErrorResponse(error))));
  }),
);

const routeDeviceVerifyGet = HttpRouter.add(
  "GET",
  T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    if (!auth.isEnabled) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const parsedUrl = new URL(request.url, "https://relay.invalid");
    const userCode = parsedUrl.searchParams.get("user_code") ?? "";
    const startGoogle = parsedUrl.searchParams.get("start_google") === "1";

    if (!startGoogle) {
      return noStoreHtml(
        renderDeviceVerifyStartHtml({
          actionPath: T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
          prefilledCode: userCode,
        }),
        200,
        { formActionOrigins: [GOOGLE_OAUTH_FORM_ACTION_ORIGIN] },
      );
    }

    return yield* Effect.gen(function* () {
      yield* requireRateLimit("device_verify");
      const result = yield* auth.startDeviceVerifyGoogleFlow({ userCode });
      return HttpServerResponse.redirect(result.googleAuthorizeUrl, {
        status: 302,
        headers: {
          "cache-control": "no-store",
          pragma: "no-cache",
          "referrer-policy": "no-referrer",
          "set-cookie": buildFlowSetCookie(result.browserBindingToken, result.secureCookie),
        },
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          noStoreHtml(
            renderDeviceVerifyStartHtml({
              actionPath: T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
              prefilledCode: userCode,
              errorMessage: error.description,
            }),
            error.httpStatus,
            { formActionOrigins: [GOOGLE_OAUTH_FORM_ACTION_ORIGIN] },
          ),
        ),
      ),
    );
  }),
);

const routeDeviceVerifyPost = HttpRouter.add(
  "POST",
  T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    return yield* Effect.gen(function* () {
      yield* requireRateLimit("device_verify_post");
      const body = yield* parseFormOrJsonBody(request);
      const result = yield* auth.completeDeviceConsent({
        flowId: body.flow_id ?? "",
        consentToken: body.consent_token ?? "",
        browserBindingCookie: readFlowCookie(request),
        approve: body.decision === "approve",
      });
      const secure = readCookie(request.headers.cookie, SECURE_COOKIE_NAME) !== null;
      return HttpServerResponse.setHeader(
        noStoreHtml(
          renderDeviceVerifyDoneHtml({
            approved: result.approved,
            userCode: result.userCode,
          }),
        ),
        "set-cookie",
        buildClearFlowCookie(secure),
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          noStoreHtml(
            renderAuthErrorHtml({
              title: "CLI authorization failed",
              message: error.description,
            }),
            error.httpStatus,
          ),
        ),
      ),
    );
  }),
);

const routeRevoke = HttpRouter.add(
  "POST",
  T4_RELAY_AUTH_REVOKE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    return yield* Effect.gen(function* () {
      yield* requireRateLimit("revoke");
      const body = yield* parseFormOrJsonBody(request);
      yield* auth.revokeRefreshToken({ token: body.token ?? "" });
      return noStoreJson({ ok: true }, 200);
    }).pipe(Effect.catch((error) => Effect.succeed(oauthErrorResponse(error))));
  }),
);

const routeUserinfo = HttpRouter.add(
  "GET",
  T4_RELAY_AUTH_USERINFO_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    if (!auth.isEnabled) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const token = readBearerToken(request);
    if (!token) {
      return noStoreJson({ error: "invalid_token" }, 401);
    }
    const principal = yield* auth.verifySessionAccessToken(token);
    if (!principal) {
      return noStoreJson({ error: "invalid_token" }, 401);
    }
    const user = yield* auth.getUserInfo(principal.sub);
    if (!user) {
      return noStoreJson({ error: "not_found" }, 404);
    }
    return noStoreJson({ ...user, sessionId: principal.sid }, 200);
  }),
);

const routeListSessions = HttpRouter.add(
  "GET",
  T4_RELAY_AUTH_SESSIONS_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* T4RelayAuthService;
    if (!auth.isEnabled) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const token = readBearerToken(request);
    if (!token) {
      return noStoreJson({ error: "invalid_token" }, 401);
    }
    const principal = yield* auth.verifySessionAccessToken(token);
    if (!principal) {
      return noStoreJson({ error: "invalid_token" }, 401);
    }
    return yield* auth
      .listSessions({ userId: principal.sub, currentSessionId: principal.sid })
      .pipe(
        Effect.map((sessions) => noStoreJson({ sessions }, 200)),
        Effect.catch((error) => Effect.succeed(oauthErrorResponse(error))),
      );
  }),
);

const routeDeleteSession = HttpRouter.add(
  "DELETE",
  `${T4_RELAY_AUTH_SESSIONS_PATH}/:sessionId`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const auth = yield* T4RelayAuthService;
    if (!auth.isEnabled) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const token = readBearerToken(request);
    if (!token) {
      return noStoreJson({ error: "invalid_token" }, 401);
    }
    const principal = yield* auth.verifySessionAccessToken(token);
    if (!principal) {
      return noStoreJson({ error: "invalid_token" }, 401);
    }
    const sessionId = params.sessionId ?? "";
    if (!sessionId) {
      return noStoreJson({ error: "invalid_request" }, 400);
    }
    return yield* auth.revokeSession({ userId: principal.sub, sessionId }).pipe(
      Effect.map((revoked) => noStoreJson({ ok: true, revoked }, 200)),
      Effect.catch((error) => Effect.succeed(oauthErrorResponse(error))),
    );
  }),
);

export const layerT4AuthRoutes = Layer.mergeAll(
  routeDiscovery,
  routeAuthorize,
  routeGoogleCallback,
  routeWebConsent,
  routeToken,
  routeDeviceStart,
  routeDeviceVerifyGet,
  routeDeviceVerifyPost,
  routeRevoke,
  routeUserinfo,
  routeListSessions,
  routeDeleteSession,
);
