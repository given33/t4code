import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext, use } from "react";
import { AssistantCitationImageContext } from "./assistantCitationImage";

type Cite = (citation: AssistantCitation) => boolean;

export const SideChatQuoteContext = createContext<{
  readonly host: ScopedThreadRef;
  readonly start: Cite;
  readonly append: Cite | undefined;
} | null>(null);

// Inline and expanded previews share the timeline's citation source, including its message id.
export function useAppendHtmlToSideChat() {
  const source = use(AssistantCitationImageContext);
  const chat = use(SideChatQuoteContext);
  const append = chat?.append;
  if (
    !source ||
    !append ||
    source.environmentId !== chat.host.environmentId ||
    source.threadId !== chat.host.threadId
  )
    return undefined;
  return (text: string) => append(htmlRenderCitation(source, source.messageId, text));
}
