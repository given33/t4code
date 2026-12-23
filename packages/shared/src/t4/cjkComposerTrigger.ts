import { SCRIPT_PUNCTUATION } from "../markdownLinks.ts";

// CJK letters (Han, Kana, Hangul) commonly precede `@` mentions without an ASCII space.
const CJK_TRIGGER_CHAR_SOURCE = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]`;
const CJK_TRIGGER_CHAR_REGEX = new RegExp(`^${CJK_TRIGGER_CHAR_SOURCE}$`, "u");
const PATH_TRIGGER_BOUNDARY_SOURCE = String.raw`(?:${SCRIPT_PUNCTUATION.source}|${CJK_TRIGGER_CHAR_SOURCE})`;

// Matches `@` and full-width `＠` at token start, after CJK/full-width punctuation, or directly
// after a CJK character (e.g. `帮我看看@src`), while still rejecting ASCII emails (`a@b.com`).
const CJK_PATH_TRIGGER_PATTERN = new RegExp(
  String.raw`(?:^|(?<=^\()|(?<=${PATH_TRIGGER_BOUNDARY_SOURCE}))[@＠]((?:(?!${PATH_TRIGGER_BOUNDARY_SOURCE}[@＠])\S)*)$`,
  "u",
);

function isLineReferenceQuery(query: string): boolean {
  return /[^:]:\d+(?:-\d+)?[^\w/\\]*$/u.test(query);
}

export function detectCjkComposerPathTrigger(token: string, tokenStart: number, cursor: number) {
  const match = CJK_PATH_TRIGGER_PATTERN.exec(token);
  if (!match) return null;
  const query = match[1] ?? "";
  if (isLineReferenceQuery(query)) return null;
  // The `)` that closes `(@src/a.ts)` ends the mention; `(@app/(home)/a.ts` keeps its own pair.
  if (token[match.index - 1] === "(" && query.split(")").length > query.split("(").length) {
    return null;
  }
  return {
    kind: "path" as const,
    query,
    rangeStart: tokenStart + match.index,
    rangeEnd: cursor,
  };
}

/**
 * Prepends an ASCII space when a mention/chip replacement lands directly after a CJK letter
 * (e.g. `帮我看看@file` -> `帮我看看 [file](path) `) so downstream token/chip parsers on Web,
 * Desktop, and Mobile recognize the inserted chip without mutating text while the user types.
 */
export function withCjkTriggerLeadingSpace(
  text: string,
  rangeStart: number,
  replacement: string,
): string {
  if (!replacement || /^\s/.test(replacement) || rangeStart <= 0) {
    return replacement;
  }
  const previousChar = Array.from(text.slice(Math.max(0, rangeStart - 2), rangeStart)).at(-1) ?? "";
  return CJK_TRIGGER_CHAR_REGEX.test(previousChar) ? ` ${replacement}` : replacement;
}
