// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node crypto supplies AES-256-GCM for at-rest encryption.
import * as NodeCrypto from "node:crypto";
import { IsoDateTime, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { RememberedSecretKey, RememberedSecretSummary } from "@t3tools/contracts/t4/rememberedSecret";
import { SecretRequestError } from "@t3tools/contracts/secretRequest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const MASTER_KEY_NAME = "t4-remembered-secrets-key";
const INDEX_NAME = "t4-remembered-secrets-index";
const ENTRY_PREFIX = "t4-remembered-secret-";

const RememberedIndex = Schema.fromJsonString(Schema.Array(RememberedSecretSummary));
const encodeIndex = Schema.encodeEffect(RememberedIndex);
const decodeIndex = Schema.decodeUnknownOption(RememberedIndex);

const EncryptedEnvelope = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    iv: Schema.String,
    tag: Schema.String,
    ciphertext: Schema.String,
  }),
);
const encodeEnvelope = Schema.encodeEffect(EncryptedEnvelope);
const decodeEnvelope = Schema.decodeUnknownOption(EncryptedEnvelope);

const entryStoreName = (key: RememberedSecretKey): string =>
  `${ENTRY_PREFIX}${NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 32)}`;

function encryptUtf8(keyBytes: Uint8Array, plaintext: string) {
  const iv = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", keyBytes, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1 as const,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

function decryptUtf8(
  keyBytes: Uint8Array,
  envelope: {
    readonly iv: string;
    readonly tag: string;
    readonly ciphertext: string;
  },
): string | null {
  try {
    const decipher = NodeCrypto.createDecipheriv(
      "aes-256-gcm",
      keyBytes,
      Buffer.from(envelope.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export interface T4RememberedSecrets {
  readonly list: () => Effect.Effect<ReadonlyArray<RememberedSecretSummary>, SecretRequestError>;
  readonly save: (input: {
    readonly key: RememberedSecretKey;
    readonly label: string;
    readonly value: string;
  }) => Effect.Effect<void, SecretRequestError>;
  readonly read: (
    key: RememberedSecretKey,
  ) => Effect.Effect<Option.Option<string>, SecretRequestError>;
  readonly forget: (key: RememberedSecretKey) => Effect.Effect<boolean, SecretRequestError>;
}

/**
 * Per-host AES-256-GCM store for explicitly remembered secrets (such as host sudo password).
 * Plaintext never leaves the server; callers can only list metadata, approve reuse on a card,
 * or forget a saved entry.
 */
export const makeT4RememberedSecrets = Effect.fn("makeT4RememberedSecrets")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
): Effect.fn.Return<T4RememberedSecrets> {
  const lock = yield* Semaphore.make(1);
  // Lazily created on first `save` so environments that never remember secrets stay zero-footprint.
  let cachedMasterKey: Uint8Array | null = null;

  const getMasterKeyIfPresent = () =>
    cachedMasterKey !== null
      ? Effect.succeedSome(cachedMasterKey)
      : store.get(MASTER_KEY_NAME).pipe(
          Effect.mapError((cause) => new SecretRequestError({ reason: "read_failed", cause })),
          Effect.tap((found) =>
            Effect.sync(() => {
              if (Option.isSome(found)) {
                cachedMasterKey = found.value;
              }
            }),
          ),
        );

  const getOrCreateMasterKey = () =>
    cachedMasterKey !== null
      ? Effect.succeed(cachedMasterKey)
      : store.getOrCreateRandom(MASTER_KEY_NAME, 32).pipe(
          Effect.mapError((cause) => new SecretRequestError({ reason: "store_failed", cause })),
          Effect.tap((key) =>
            Effect.sync(() => {
              cachedMasterKey = key;
            }),
          ),
        );

  const readIndexUnsafe = () =>
    store.get(INDEX_NAME).pipe(
      Effect.mapError((cause) => new SecretRequestError({ reason: "read_failed", cause })),
      Effect.map((bytes) => {
        if (Option.isNone(bytes)) return [] as ReadonlyArray<RememberedSecretSummary>;
        const decoded = decodeIndex(new TextDecoder().decode(bytes.value));
        return Option.isSome(decoded) ? decoded.value : [];
      }),
    );

  const writeIndexUnsafe = (entries: ReadonlyArray<RememberedSecretSummary>) =>
    encodeIndex(entries).pipe(
      Effect.orDie,
      Effect.flatMap((json) =>
        store
          .set(INDEX_NAME, new TextEncoder().encode(json))
          .pipe(
            Effect.mapError((cause) => new SecretRequestError({ reason: "store_failed", cause })),
          ),
      ),
    );

  const list: T4RememberedSecrets["list"] = Effect.fn("T4RememberedSecrets.list")(function* () {
    return yield* readIndexUnsafe();
  }, lock.withPermits(1));

  const save: T4RememberedSecrets["save"] = Effect.fn("T4RememberedSecrets.save")(function* (
    input,
  ) {
    const normalizedLabel = input.label.trim() || input.key;
    const masterKey = yield* getOrCreateMasterKey();
    const envelope = encryptUtf8(masterKey, input.value);
    const encoded = yield* encodeEnvelope(envelope).pipe(Effect.orDie);
    yield* store
      .set(entryStoreName(input.key), new TextEncoder().encode(encoded))
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "store_failed", cause })));

    const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const existing = yield* readIndexUnsafe();
    const next: Array<RememberedSecretSummary> = [
      {
        key: input.key,
        label: TrimmedNonEmptyString.make(normalizedLabel),
        updatedAt: now,
      },
      ...existing.filter((entry) => entry.key !== input.key),
    ];
    yield* writeIndexUnsafe(next);
  }, lock.withPermits(1));

  const read: T4RememberedSecrets["read"] = Effect.fn("T4RememberedSecrets.read")(function* (key) {
    const masterKey = yield* getMasterKeyIfPresent();
    if (Option.isNone(masterKey)) return Option.none();
    const stored = yield* store
      .get(entryStoreName(key))
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "read_failed", cause })));
    if (Option.isNone(stored)) return Option.none();
    const envelope = decodeEnvelope(new TextDecoder().decode(stored.value));
    if (Option.isNone(envelope)) return Option.none();
    const plaintext = decryptUtf8(masterKey.value, envelope.value);
    return plaintext === null || plaintext.trim().length === 0
      ? Option.none()
      : Option.some(plaintext);
  }, lock.withPermits(1));

  const forget: T4RememberedSecrets["forget"] = Effect.fn("T4RememberedSecrets.forget")(function* (
    key,
  ) {
    const existing = yield* readIndexUnsafe();
    const hadEntry = existing.some((entry) => entry.key === key);
    yield* store
      .remove(entryStoreName(key))
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "store_failed", cause })));
    if (hadEntry) {
      yield* writeIndexUnsafe(existing.filter((entry) => entry.key !== key));
    }
    return hadEntry;
  }, lock.withPermits(1));

  return { list, save, read, forget };
});
