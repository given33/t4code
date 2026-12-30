import { DEFAULT_HOSTED_APP_URL } from "../connectAuth.ts";
import { parseUrl } from "../url.ts";

export const T4_REPOSITORY = "imetn/t4code";
export const T4_WEBSITE = "https://t4code.yizhe.me/";
export const T4_PRIVACY_URL = T4_WEBSITE + "privacy/";

/** Without a T4 web host, share directly. Keep the upstream origin for reading old links. */
export function shareSiteOrigin(value: string | undefined): string | null {
  const url = value ? parseUrl(value.trim()) : null;
  if (!url || url.username || url.password || url.origin === DEFAULT_HOSTED_APP_URL) return null;
  if (
    url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    return url.origin;
  return null;
}
