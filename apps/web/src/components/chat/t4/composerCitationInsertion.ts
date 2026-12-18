import { leadingBoundary } from "@t3tools/client-runtime/composer-editor/inline-context-references";

/**
 * Lock 27: a citation starts its own line. Trailing spaces before the caret are replaced by the
 * newline, and recorded so cancelling the citation can restore them.
 */
export function leadingInsertion(
  prompt: string,
  cursor: number,
  options: { ensureLeadingBoundary?: boolean; ensureLeadingNewline?: boolean } | undefined,
) {
  if (options?.ensureLeadingNewline) {
    let start = cursor;
    while (start > 0 && (prompt[start - 1] === " " || prompt[start - 1] === "\t")) start -= 1;
    if (start > 0 && prompt[start - 1] !== "\n") {
      const replacedBefore = prompt.slice(start, cursor);
      return {
        start,
        prefix: "\n",
        spaces: {
          before: false,
          beforeNewline: true,
          ...(replacedBefore ? { replacedBefore } : {}),
        },
      };
    }
    return { start: cursor, prefix: "", spaces: { before: false } };
  }
  const prefix = options?.ensureLeadingBoundary ? leadingBoundary(prompt, cursor) : "";
  return { start: cursor, prefix, spaces: { before: prefix !== "" } };
}
