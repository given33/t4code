import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AssistantCitationSheet } from "../../../components/AssistantCitationSheet";
import type { NativeMarkdownTextStyle } from "../../../native/SelectableMarkdownText.types";
import type {
  ReviewCommentMessageSegment,
  ReviewInlineComment,
} from "../../review/reviewCommentSelection";
import { UserMessageCitationCard } from "../UserMessageCitationCard";
import {
  hasUserMessageCitations,
  splitUserMessageCitationSegments,
} from "../userMessageCitationSegments";

export function userMessageHasCitations(segments: ReadonlyArray<ReviewCommentMessageSegment>) {
  return segments.some(
    (segment) => segment.kind === "text" && hasUserMessageCitations(segment.text),
  );
}

/** A user message that quotes assistant replies: each quote renders as a tappable card. */
export function UserMessageCitationSegments(props: {
  readonly segments: ReadonlyArray<ReviewCommentMessageSegment>;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly renderReviewComment: (comment: ReviewInlineComment) => ReactNode;
  readonly renderText: (id: string, text: string) => ReactNode;
}) {
  const [selectedCitation, setSelectedCitation] = useState<AssistantCitation | null>(null);
  return (
    <>
      <View className="w-full gap-2.5">
        {props.segments.flatMap((segment) =>
          segment.kind === "review-comment"
            ? [props.renderReviewComment(segment.comment)]
            : splitUserMessageCitationSegments(segment.text, segment.id).map((part) =>
                part.kind === "citation" ? (
                  <UserMessageCitationCard
                    key={part.id}
                    citation={part.citation}
                    textStyle={props.textStyle}
                    onPress={setSelectedCitation}
                  />
                ) : (
                  props.renderText(part.id, part.text)
                ),
              ),
        )}
      </View>
      {selectedCitation ? (
        <AssistantCitationSheet
          citation={selectedCitation}
          onClose={() => setSelectedCitation(null)}
        />
      ) : null}
    </>
  );
}
