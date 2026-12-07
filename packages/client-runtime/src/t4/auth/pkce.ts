function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

export function generateRandomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
  readonly method: "S256";
}

export async function generatePkcePair(
  sha256Base64Url?: (input: string) => Promise<string>,
): Promise<PkcePair> {
  const verifier = generateRandomBase64Url(32);
  let challenge: string;
  if (sha256Base64Url) {
    challenge = await sha256Base64Url(verifier);
  } else {
    const data = new TextEncoder().encode(verifier);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
    challenge = toBase64Url(new Uint8Array(digest));
  }
  return { verifier, challenge, method: "S256" };
}
