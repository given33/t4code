# Personal T4 Code integration

This independent public repository preserves the history of `imetn/t4code`. It is not affiliated with T3 Tools or FrameFlow Tech.

The existing `given33/t3code` repository remains independent. Its DSH provider, Codex settings and Mobile Link plugin must not be replaced by a plain upstream download.

T4 includes the same local plugin-host API as that T3 fork, so the separately maintained `given33/t3code-mobile-open` Mobile Link package can run on either host. Device tokens, TLS private keys, Family grants, provider credentials, server addresses and signing certificates belong in private runtime state, not this repository.

`Personal builds` runs on GitHub-hosted macOS and Linux runners. The iOS output is a native React Native application, **not a WebView**. `T4Code-unsigned.ipa` is unsigned and requires the owner's signing method before installation. It is not a signed App Store or TestFlight distribution.

`Sync upstream safely` mirrors T4 upstream daily, merges without force-pushing and preserves local commits. Conflicts stop the update and open an issue instead of overwriting customizations. Runtime deployment is deliberately separate from source synchronization: verify the build before upgrading a running server.
