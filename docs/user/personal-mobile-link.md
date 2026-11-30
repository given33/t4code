# Personal T4 Code integration

This independent public repository preserves the history of `imetn/t4code`. It is not affiliated with T3 Tools or FrameFlow Tech.

The existing `given33/t3code` repository remains independent. Its DSH provider, Codex settings and Mobile Link plugin must not be replaced by a plain upstream download.

## Native Mobile Link connections

The iOS app accepts the plugin's complete `t3mobile://pair?...` QR invitation in its built-in connection scanner. Compare every safety-code group with the trusted host panel before confirming. The adapter verifies the fixed certificate public key for HTTPS and WebSocket, saves the pin in Keychain, and stores the granted bearer credential through the existing connection registry. It does not disable TLS verification or bypass device authorization.

Pair the computer and cloud environments separately. Existing Family routes are preserved, but a route does not grant the phone access to its peer. Read-only, terminal, project-source grants and automatic handoff settings remain explicit host permissions. Do not publish pairing codes, device tokens, TLS private keys, Family grants or provider credentials.

T4 includes the same local plugin-host API as the personal T3 fork, so the separately maintained `given33/t3code-mobile-open` Mobile Link package can run on either host. The vendored integration retains its MIT license, Node tests, Swift tests and separate privacy guard.

## An already-paired environment says “T4 Code did not answer”

Mobile Link 0.4.3 fixes a native-client discovery regression: T4 deliberately reads `GET /.well-known/t3/environment` without a device credential before requesting its WebSocket ticket. Older plugin versions rejected that public preflight with HTTP 401, so a healthy, already-paired host looked unreachable.

Update the installed Mobile Link plugin on each host to 0.4.3 or later, then toggle the environment off and on in T4. This server-side fix does not require replacing the IPA or discarding the pairing. Only the exact public descriptor route is exempt from device authentication; it forwards no credential or cookie, issues no host session, and filters the response to public descriptor fields. Data APIs, tickets, native sockets and administration retain their existing authorization and revocation checks.

## GitHub-hosted builds

`Personal builds` runs on GitHub-hosted macOS and Linux runners. The iOS output is a native React Native application, **not a WebView**. `T4Code-unsigned.ipa` is unsigned and requires the owner's signing method before installation. It is not an App Store or TestFlight distribution. The personal bundle identifier is `com.given33.t4code`; the source currently requires iOS 18 or later. Upstream OTA updates are disabled in this build so they cannot silently replace the personal native adapter.

`Publish verified personal build` validates build provenance, archive integrity, native app metadata and SHA-256 before publishing outputs. Build manifests record the exact source commit. If the repository's GitHub token cannot publish releases, supply a temporary owner-authorized `PERSONAL_RELEASE_TOKEN` and remove it immediately after the run; no long-lived broad owner token is needed for source synchronization.

## Upstream synchronization

`Sync upstream safely` checks upstream daily at 03:41 UTC and prepares `update/t4-candidate`, not a direct production update. Conflicts stop the update and open an issue instead of overwriting customizations. The corresponding personal T3 workflow follows the latest official stable release and prepares `update/stable-candidate`.

Each repository uses its own write-enabled SSH Deploy Key in `UPSTREAM_SYNC_SSH_KEY`, with GitHub host keys obtained through the authenticated metadata API and strict host-key verification. The key can write only its repository. Workflow source changes can therefore be synchronized without retaining a broad personal access token.

Before merging a candidate, review `T4_CUSTOMIZATIONS.md`, run the relevant builds, and verify Mobile Link and custom providers. Runtime deployment stays separate from source synchronization. Back up the database and plugin state, test a new runtime against isolated state first, and do not interrupt a running provider turn merely to finish an upgrade.
