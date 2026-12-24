import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UserInputAttachments } from "@t3tools/contracts/providerPolicy";
import { Image } from "expo-image";
import { Pressable, View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import type { getQuestionAnswerHistory } from "@t3tools/client-runtime/work-log/user-input";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { assetImageSource } from "../../lib/assetImageSource";
import { useAssetUrl } from "../../state/assets";
import { splitAnswerPrimaryAndNote } from "./mobilePendingUserInput";

function AnswerFile(props: {
  environmentId: EnvironmentId;
  attachment: UserInputAttachments[string][number];
}) {
  const resource = { _tag: "attachment", attachmentId: props.attachment.id } as const;
  const url = useAssetUrl(props.environmentId, resource);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={props.attachment.name}
      disabled={!url}
      onPress={() => {
        if (url) void tryOpenExternalUrl(url);
      }}
      className="gap-1"
    >
      {props.attachment.type === "image" && url ? (
        <Image
          source={assetImageSource(props.environmentId, resource, url)}
          cachePolicy="memory-disk"
          style={{ width: 160, height: 96 }}
          contentFit="contain"
        />
      ) : null}
      <Text className="text-sm text-foreground underline">{props.attachment.name}</Text>
    </Pressable>
  );
}

export function QuestionAnswerHistory(props: {
  environmentId: EnvironmentId;
  entries: ReturnType<typeof getQuestionAnswerHistory>["entries"];
}) {
  const showNumbers = props.entries.length > 1;
  return (
    <View>
      {props.entries.map(({ id, question, text, attachments }, index) => {
        const { primary, note } = splitAnswerPrimaryAndNote(text);
        return (
          <View
            key={id}
            className={cn(
              "gap-1.5 py-2",
              index === 0 && "pt-1",
              index > 0 && "border-t border-border-subtle",
            )}
          >
            {question ? (
              <View className="flex-row items-start gap-1.5">
                {showNumbers ? (
                  <Text className="font-t3-medium text-xs leading-5 tabular-nums text-foreground-tertiary">
                    {`${index + 1}.`}
                  </Text>
                ) : null}
                <Text className="min-w-0 flex-1 font-sans text-sm leading-5 text-foreground-muted">
                  {question}
                </Text>
              </View>
            ) : null}
            {text || attachments.length > 0 ? (
              <View
                className={cn(
                  "gap-1 border-l-2 border-border pl-2.5",
                  showNumbers ? "ml-4" : "ml-1",
                )}
              >
                {primary ? (
                  <Text className="font-t3-medium text-sm leading-5 text-foreground">
                    {primary}
                  </Text>
                ) : null}
                {note ? (
                  <Text className="font-sans text-[13px] leading-5 text-foreground-secondary">
                    {note}
                  </Text>
                ) : null}
                {attachments.map((attachment) => (
                  <AnswerFile
                    key={attachment.id}
                    environmentId={props.environmentId}
                    attachment={attachment}
                  />
                ))}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
