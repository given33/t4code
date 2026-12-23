# Product analytics

T4 Code ships with zero telemetry by locked policy. Outbound product analytics, crash reporting,
and external OpenTelemetry/relay tracing are permanently disabled across all surfaces (server,
desktop, web, and mobile). The tiered consent, owner identity hashing, fleet synchronization, and
ingest delivery described by upstream T3 Code do not exist in this fork, and no setting or
environment variable turns them back on.

## Identity and delivery

- [`AnalyticsService.ts`](../../apps/server/src/telemetry/AnalyticsService.ts) is a no-op that never
  buffers, flushes, or sends HTTP requests regardless of environment variables or settings.
- [`Identify.ts`](../../apps/server/src/telemetry/Identify.ts) never reads or writes `anonymous-id`
  on disk and never collects owner IDs; clients never generate or send analytics device IDs.
- WebSocket connection URLs carry connection metadata only; they never carry owner or device hashes,
  Labs flags, or telemetry consent fields.

## Tracing and crash reporting

- [`otelEnvironment.ts`](../../packages/shared/src/otelEnvironment.ts) and
  [`relayTracing.ts`](../../packages/shared/src/relayTracing.ts) permanently disable outbound OTLP
  and Axiom relay tracing exports.
- Mobile crash upload (`expo-observe`) and connection tracing are permanently disabled.

## Local diagnostics

Local-only diagnostics remain enabled for in-app troubleshooting: local `server.trace.ndjson` and
`desktop.trace.ndjson` traces, local process and resource monitoring, and the in-app resource monitor.
These never leave the machine.
