import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { createContext, use } from "react";

export type SideChatQuote = (citation: AssistantCitation) => boolean;
export const SideChatQuoteContext = createContext<{
  readonly title: string;
  readonly onCite: SideChatQuote;
} | null>(null);

export function useSideChatQuote() {
  return use(SideChatQuoteContext);
}

export function sideChatQuoteItems(
  sideChat: ReturnType<typeof useSideChatQuote>,
  cite: (text: string, destination: SideChatQuote) => void,
  wholeBlock?: string,
) {
  if (!sideChat) return [];
  return [
    {
      text: sideChat.title,
      icon: "plus.bubble",
      onPress: ({ text }: { text: string }) => cite(wholeBlock ?? text, sideChat.onCite),
    },
  ];
}
