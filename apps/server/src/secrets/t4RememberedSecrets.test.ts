import { it } from "@effect/vitest";
import { HOST_SUDO_REMEMBERED_KEY, resolveRememberedSecretCandidate } from "@t3tools/contracts/t4/rememberedSecret";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { describe, expect } from "vite-plus/test";

import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { makeT4RememberedSecrets } from "./t4RememberedSecrets.ts";

function makeMemorySecretStore(): {
  readonly store: ServerSecretStore.ServerSecretStore["Service"];
  readonly entries: Map<string, Uint8Array>;
} {
  const entries = new Map<string, Uint8Array>();
  const store: ServerSecretStore.ServerSecretStore["Service"] = {
    get: (name) => Effect.succeed(Option.fromUndefinedOr(entries.get(name))),
    set: (name, value) =>
      Effect.sync(() => {
        entries.set(name, Uint8Array.from(value));
      }),
    create: (name, value) =>
      Effect.sync(() => {
        entries.set(name, Uint8Array.from(value));
      }),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = entries.get(name);
        if (existing) return existing;
        const created = new Uint8Array(bytes);
        for (let i = 0; i < bytes; i += 1) created[i] = (i * 17 + 13) & 0xff;
        entries.set(name, created);
        return created;
      }),
    remove: (name) =>
      Effect.sync(() => {
        entries.delete(name);
      }),
  };
  return { store, entries };
}

describe("resolveRememberedSecretCandidate", () => {
  it("maps Chinese and English host sudo prompts to the same canonical host:sudo key", () => {
    const zh = resolveRememberedSecretCandidate({
      label: "macOS 管理员密码（sudo）",
      reason: "需要 sudo 权限删除系统目录",
    });
    const en = resolveRememberedSecretCandidate({
      label: "Administrator password",
      reason: "Needed for sudo -S to clean caches",
    });
    expect(zh?.key).toBe(HOST_SUDO_REMEMBERED_KEY);
    expect(en?.key).toBe(HOST_SUDO_REMEMBERED_KEY);
    expect(zh?.defaultRemember).toBe(true);
    expect(en?.defaultRemember).toBe(true);
  });

  it("defaults remember to false for one-time codes and skips multi-field forms", () => {
    const otp = resolveRememberedSecretCandidate({
      label: "2FA verification code",
      reason: "Enter the 6-digit OTP code",
    });
    expect(otp?.defaultRemember).toBe(false);
    expect(
      resolveRememberedSecretCandidate({
        label: "Account login",
        fields: [{ name: "user" }, { name: "pass" }],
      }),
    ).toBeNull();
  });
});

describe("makeT4RememberedSecrets", () => {
  it.effect("encrypts values at rest, updates cleanly, and deletes on forget", () =>
    Effect.gen(function* () {
      const { store, entries } = makeMemorySecretStore();
      const remembered = yield* makeT4RememberedSecrets(store);

      expect(yield* remembered.list()).toEqual([]);
      expect(Option.isNone(yield* remembered.read(HOST_SUDO_REMEMBERED_KEY))).toBe(true);

      yield* remembered.save({
        key: HOST_SUDO_REMEMBERED_KEY,
        label: "macOS 管理员密码（sudo）",
        value: "s3cr3t-pass!",
      });

      // Plaintext must never appear in any stored byte buffer.
      for (const bytes of entries.values()) {
        expect(new TextDecoder().decode(bytes)).not.toContain("s3cr3t-pass!");
      }

      const listed = yield* remembered.list();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.key).toBe(HOST_SUDO_REMEMBERED_KEY);
      expect(Option.getOrNull(yield* remembered.read(HOST_SUDO_REMEMBERED_KEY))).toBe(
        "s3cr3t-pass!",
      );

      // Overwrite with updated password
      yield* remembered.save({
        key: HOST_SUDO_REMEMBERED_KEY,
        label: "sudo password",
        value: "n3w-pass!",
      });
      expect(Option.getOrNull(yield* remembered.read(HOST_SUDO_REMEMBERED_KEY))).toBe("n3w-pass!");
      expect(yield* remembered.list()).toHaveLength(1);

      // Forget removes both index entry and encrypted payload
      expect(yield* remembered.forget(HOST_SUDO_REMEMBERED_KEY)).toBe(true);
      expect(yield* remembered.forget(HOST_SUDO_REMEMBERED_KEY)).toBe(false);
      expect(yield* remembered.list()).toEqual([]);
      expect(Option.isNone(yield* remembered.read(HOST_SUDO_REMEMBERED_KEY))).toBe(true);
    }),
  );
});
