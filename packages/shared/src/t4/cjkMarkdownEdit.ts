import { isInsideMarkdownCode } from "../composerContextReferences.ts";

// Keep incremental normalization limited to single-keystroke insertions (Space, Enter, or closing
// CJK delimiter) so pastes, deletions, and undo never get unexpectedly rewritten.
const MAX_TYPED_INSERTION_LENGTH = 2;

const CJK_NEIGHBOR_SOURCE = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Bopomofo}\u3000-\u303F\uFF00-\uFFEF]`;

const FULLWIDTH_BOLD_END = new RegExp(
  String.raw`(?:^|(?<=\s|${CJK_NEIGHBOR_SOURCE}))＊＊([^\s＊](?:[^＊\n]*[^\s＊])?)＊＊$`,
  "u",
);
const FULLWIDTH_ITALIC_END = new RegExp(
  String.raw`(?:^|(?<=\s|${CJK_NEIGHBOR_SOURCE}))(?<!＊)＊([^\s＊](?:[^＊\n]*[^\s＊])?)＊$`,
  "u",
);
const FULLWIDTH_STRIKE_END = new RegExp(
  String.raw`(?:^|(?<=\s|${CJK_NEIGHBOR_SOURCE}))～～([^\s～](?:[^～\n]*[^\s～])?)～～$`,
  "u",
);
const FULLWIDTH_CODE_END = /(?<!｀)｀([^｀\n]+)｀(?!｀)$/u;

function findSingleInsertion(
  previous: string,
  next: string,
): { readonly inserted: string; readonly cursor: number } | null {
  const delta = next.length - previous.length;
  if (delta <= 0 || delta > MAX_TYPED_INSERTION_LENGTH) return null;
  let prefix = 0;
  const maxPrefix = previous.length;
  while (prefix < maxPrefix && previous[prefix] === next[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = previous.length - prefix;
  while (
    suffix < maxSuffix &&
    previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  if (prefix + suffix !== previous.length) return null;
  const cursor = next.length - suffix;
  return { inserted: next.slice(prefix, cursor), cursor };
}

function normalizeCjkBlockLine(lineBeforeCursor: string): string | null {
  if (/^(?:[》＞〉][ \t\u3000]|>\u3000)$/.test(lineBeforeCursor)) {
    return "> ";
  }
  const heading = /^(?<hashes>[#＃]{1,6})(?<space>[ \t\u3000])$/.exec(lineBeforeCursor);
  if (
    heading?.groups?.hashes &&
    (heading.groups.hashes.includes("＃") || heading.groups.space === "\u3000")
  ) {
    return `${"#".repeat(heading.groups.hashes.length)} `;
  }
  const ordered = /^(?<num>\d{1,9})(?<delim>[.)、。．）])(?<space>[ \t\u3000])$/.exec(
    lineBeforeCursor,
  );
  if (ordered?.groups?.num && ordered.groups.delim) {
    const { num, delim, space } = ordered.groups;
    const isAsciiDelim = delim === "." || delim === ")";
    if (!isAsciiDelim || space === "\u3000") {
      return `${num}${delim === ")" || delim === "）" ? ")" : "."} `;
    }
  }
  const bullet = /^(?<sym>[*+·•・－＊＋])(?<space>[ \t\u3000])$/.exec(lineBeforeCursor);
  if (bullet?.groups?.sym) {
    const { sym, space } = bullet.groups;
    const isAsciiBullet = sym === "*" || sym === "+";
    if (!isAsciiBullet || space === "\u3000") {
      const marker = sym === "*" || sym === "＊" ? "*" : sym === "+" || sym === "＋" ? "+" : "-";
      return `${marker} `;
    }
  }
  const task = /^[-－][ \t\u3000](?:【([ xX\u3000])】|\[([ xX\u3000])\])[ \t\u3000]$/.exec(
    lineBeforeCursor,
  );
  if (task && !/^- \[[ xX]\] $/.test(lineBeforeCursor)) {
    const mark = task[1] ?? task[2] ?? " ";
    return `- [${mark === "\u3000" ? " " : mark}] `;
  }
  if (lineBeforeCursor === "－－－") return "---";
  if (/^＊＊＊[ \t\u3000]$/.test(lineBeforeCursor)) return "*** ";
  if (/^＿＿＿[ \t\u3000]$/.test(lineBeforeCursor)) return "___ ";
  return null;
}

function normalizeCjkFenceLine(line: string): string | null {
  const match = /^(·{3,}|｀{3,}|～{3,})([^\n]*)$/.exec(line);
  if (!match) return null;
  const run = match[1]!;
  const language = match[2]!;
  const isTilde = run.startsWith("～");
  if (!isTilde && /[`·｀]/.test(language)) return null;
  return `${(isTilde ? "~" : "`").repeat(run.length)}${language}`;
}

function normalizeCjkInlineSuffix(lineBeforeCursor: string): string | null {
  const bold = FULLWIDTH_BOLD_END.exec(lineBeforeCursor);
  if (bold) {
    return `${lineBeforeCursor.slice(0, bold.index)}**${bold[1]}**`;
  }
  const italic = FULLWIDTH_ITALIC_END.exec(lineBeforeCursor);
  if (italic) {
    return `${lineBeforeCursor.slice(0, italic.index)}*${italic[1]}*`;
  }
  const strike = FULLWIDTH_STRIKE_END.exec(lineBeforeCursor);
  if (strike) {
    return `${lineBeforeCursor.slice(0, strike.index)}~~${strike[1]}~~`;
  }
  const code = FULLWIDTH_CODE_END.exec(lineBeforeCursor);
  if (code) {
    return `${lineBeforeCursor.slice(0, code.index)}\`${code[1]}\``;
  }
  return null;
}

/**
 * Normalizes freshly typed Chinese/full-width Markdown shortcuts in plain-text composers
 * (used by Mobile iOS/Android) into length-preserving standard Markdown syntax.
 */
export function normalizeCjkMarkdownEdit(previousText: string, nextText: string): string {
  const edit = findSingleInsertion(previousText, nextText);
  if (!edit) return nextText;
  const { inserted, cursor } = edit;

  // Code fence normalization triggers on Return after `···`, `···ts`, `｀｀｀`, or `～～～`.
  if (inserted === "\n" || inserted === "\r\n") {
    const lineEnd = cursor - inserted.length;
    const lineStart = nextText.lastIndexOf("\n", lineEnd - 1) + 1;
    const line = nextText.slice(lineStart, lineEnd);
    const normalizedFence = normalizeCjkFenceLine(line);
    if (!normalizedFence) return nextText;
    return `${nextText.slice(0, lineStart)}${normalizedFence}${nextText.slice(lineEnd)}`;
  }

  if (isInsideMarkdownCode(previousText, cursor - inserted.length)) {
    return nextText;
  }

  const lineStart = nextText.lastIndexOf("\n", cursor - 1) + 1;
  const lineBeforeCursor = nextText.slice(lineStart, cursor);

  const normalizedBlock = normalizeCjkBlockLine(lineBeforeCursor);
  if (normalizedBlock !== null) {
    return `${nextText.slice(0, lineStart)}${normalizedBlock}${nextText.slice(cursor)}`;
  }

  const normalizedInline = normalizeCjkInlineSuffix(lineBeforeCursor);
  if (normalizedInline !== null) {
    return `${nextText.slice(0, lineStart)}${normalizedInline}${nextText.slice(cursor)}`;
  }

  return nextText;
}
