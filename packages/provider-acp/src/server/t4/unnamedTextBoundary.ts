const ACP_FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const ACP_FENCE_CLOSE_RE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/;
const ACP_TABLE_ROW_RE = /^[ \t]*\|.*\|[ \t]*$/;
const ACP_HORIZONTAL_RULE_RE = /^[ \t]*(?:[*_-][ \t]*){3,}$/;
const ACP_LIST_MARKER_RE = /^[ \t]*(?:[*+-]|\d+[.)])[ \t]+/;
const ACP_SENTENCE_END_RE = /[.!?…:。！？：]$/;
const ACP_TRAILING_WRAPPERS_RE = /["'”’)\]}>*_~]+$/;
const ACP_MID_PHRASE_END_RE = /[,，、；;+&|/=—–-]$/;
const ACP_CONTINUATION_START_RE = /^(?:[ \t]|[\p{Ll}0-9]|[,.;:!?…)\]}>—–+&|/=]|-(?![ \t-]))/u;

function acpLastNonEmptyLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (line.trim().length > 0) return line;
  }
  return "";
}

/**
 * Classifies whether an unnamed streaming ACP text segment is safe to split before a new root
 * tool call, must stay open because it is mid-token or mid-Markdown construct, or should defer
 * the split until the next chunk reveals whether it continues the same sentence.
 */
export function acpClassifyUnnamedTextBoundaryForTool(text: string): "open" | "defer" | "close" {
  if (text.trim().length === 0) return "open";
  const { insideCode, parenDepth, bracketDepth, boldOpen } = scanMarkdown(text);
  if (insideCode || parenDepth > 0 || bracketDepth > 0 || boldOpen) {
    return "open";
  }
  if (/[ \t]$/.test(text)) return "open";
  if (/\r?\n$/.test(text)) {
    if (!/\r?\n[ \t]*\r?\n$/.test(text) && ACP_TABLE_ROW_RE.test(acpLastNonEmptyLine(text))) {
      return "defer";
    }
    return "close";
  }
  const withoutTrailingWrappers = text.replace(ACP_TRAILING_WRAPPERS_RE, "");
  if (ACP_SENTENCE_END_RE.test(withoutTrailingWrappers)) return "close";
  if (ACP_MID_PHRASE_END_RE.test(text)) return "open";
  return "defer";
}

export function acpUnnamedTextEndsInsideCode(text: string) {
  return scanMarkdown(text).insideCode;
}
function scanMarkdown(text: string) {
  let fenceChar: "`" | "~" | null = null;
  let fenceLength = 0;
  let inlineCodeTicks = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let boldOpen = false;

  const resetParagraphInlineState = () => {
    inlineCodeTicks = 0;
    parenDepth = 0;
    bracketDepth = 0;
    boldOpen = false;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    if (fenceChar !== null) {
      const closeMatch = ACP_FENCE_CLOSE_RE.exec(rawLine);
      if (
        closeMatch !== null &&
        closeMatch[1]![0] === fenceChar &&
        closeMatch[1]!.length >= fenceLength
      ) {
        fenceChar = null;
        fenceLength = 0;
        resetParagraphInlineState();
      }
      continue;
    }

    const openMatch = ACP_FENCE_OPEN_RE.exec(rawLine);
    if (openMatch !== null) {
      const marker = openMatch[1]!;
      const info = openMatch[2] ?? "";
      if (marker[0] === "~" || !info.includes("`")) {
        fenceChar = marker[0] as "`" | "~";
        fenceLength = marker.length;
        resetParagraphInlineState();
        continue;
      }
    }

    if (rawLine.trim().length === 0) {
      resetParagraphInlineState();
      continue;
    }

    const isHorizontalRule = inlineCodeTicks === 0 && ACP_HORIZONTAL_RULE_RE.test(rawLine);
    const line =
      inlineCodeTicks === 0 && !isHorizontalRule
        ? rawLine.replace(ACP_LIST_MARKER_RE, "")
        : rawLine;

    for (let index = 0; index < line.length;) {
      const ch = line[index]!;
      if (inlineCodeTicks === 0 && ch === "\\") {
        index += index + 1 < line.length ? 2 : 1;
        continue;
      }
      if (ch === "`") {
        let end = index + 1;
        while (end < line.length && line[end] === "`") end += 1;
        const runLength = end - index;
        if (inlineCodeTicks === 0) {
          inlineCodeTicks = runLength;
        } else if (runLength === inlineCodeTicks) {
          inlineCodeTicks = 0;
        }
        index = end;
        continue;
      }
      if (inlineCodeTicks > 0) {
        index += 1;
        continue;
      }
      if (!isHorizontalRule && ch === "*") {
        let end = index + 1;
        while (end < line.length && line[end] === "*") end += 1;
        if (end - index >= 2) boldOpen = !boldOpen;
        index = end;
        continue;
      }
      if (ch === "(") parenDepth += 1;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === "[") bracketDepth += 1;
      else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      index += 1;
    }
  }

  return {
    insideCode: fenceChar !== null || inlineCodeTicks > 0,
    parenDepth,
    bracketDepth,
    boldOpen,
  };
}

/**
 * Returns true when `nextText` continues an unnamed segment whose split before a new tool call
 * was deferred (mid-word, mid-sentence, or continuing a Markdown table).
 */
export function acpChunkContinuesUnnamedText(segmentText: string, nextText: string): boolean {
  if (nextText.length === 0) return true;
  if (/^[，、；。！？：）】」』]/u.test(nextText)) return true;
  if (
    !/[\r\n]$/.test(segmentText) &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(nextText)
  )
    return true;
  if (ACP_CONTINUATION_START_RE.test(nextText)) return true;
  if (
    ACP_TABLE_ROW_RE.test(acpLastNonEmptyLine(segmentText)) &&
    nextText.trimStart().startsWith("|")
  ) {
    return true;
  }
  return false;
}

interface Segment {
  sourceMessageId: string | null;
  text: string;
  pendingToolSplit?: boolean;
  followedByTool?: boolean;
}

export function closeBeforeTool(segment: Segment) {
  if (segment.sourceMessageId !== null) return true;
  const boundary = acpClassifyUnnamedTextBoundaryForTool(segment.text);
  if (boundary === "close") return true;
  segment.pendingToolSplit = boundary === "defer";
  segment.followedByTool = true;
  return false;
}

export function splitBeforeChunk(segment: Segment | null, id: string | null, text: string) {
  if (!segment?.pendingToolSplit || segment.sourceMessageId !== null || id !== null) return false;
  if (!acpChunkContinuesUnnamedText(segment.text, text)) return true;
  segment.pendingToolSplit = false;
  return false;
}
