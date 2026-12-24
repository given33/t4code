import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMemo } from "react";

import type { AssistantImageCitationSourceContextValue } from "../../../state/mediaActions";

function extractMarkdownImageRefs(markdown: string): ReadonlyArray<string> {
  const refs: string[] = [];
  for (const match of markdown.matchAll(
    /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))|<img\b[^>]*\bsrc=["']([^"']+)["']/gi,
  )) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (raw) refs.push(raw);
  }
  return refs;
}

/** Lets an image in a reply be quoted back into the composer, pointing at its position. */
export function useAssistantImageCitationSource(input: {
  readonly environmentId: EnvironmentId;
  readonly markdown: string;
  readonly citationSource: Pick<AssistantCitation, "threadId" | "messageId"> | undefined;
  readonly enabled: boolean;
}): AssistantImageCitationSourceContextValue | null {
  const { environmentId, markdown, citationSource, enabled } = input;
  const markdownImageRefs = useMemo(
    () => (citationSource && enabled ? extractMarkdownImageRefs(markdown) : []),
    [markdown, citationSource, enabled],
  );
  return useMemo(
    () =>
      citationSource && enabled
        ? {
            environmentId,
            threadId: citationSource.threadId,
            messageId: citationSource.messageId,
            resolveImageIndex: (ref) => {
              if (!ref || markdownImageRefs.length === 0) return 0;
              const normalized = ref.trim();
              const exact = markdownImageRefs.findIndex(
                (candidate) =>
                  candidate === normalized ||
                  candidate.endsWith(`/${normalized}`) ||
                  normalized.endsWith(`/${candidate}`),
              );
              return exact >= 0 ? exact : 0;
            },
          }
        : null,
    [markdownImageRefs, citationSource, environmentId, enabled],
  );
}
