import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState, type ComponentType } from "react";

import type { FilePreviewSource } from "../../../components/ui/FilePreviewModal";
import {
  rememberSentImage,
  sentImageHandoff,
  type SentImageHandoff,
} from "../../../lib/sentImageHandoff";
import type { QueuedThreadMessage } from "../../../state/thread-outbox-model";
import { StackedPhotoDeck } from "../StackedPhotoDeck";

type MeasuredSize = { readonly width: number; readonly height: number };

type AttachmentImageProps = {
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly className: string;
  readonly height?: number;
  readonly handoff?: SentImageHandoff;
  readonly onImageLoad?: (image: SentImageHandoff) => void;
  readonly onMeasureSize?: (size: MeasuredSize) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
};

type PendingImageProps = {
  readonly attachment: QueuedThreadMessage["attachments"][number];
  readonly className: string;
  readonly height?: number;
  readonly handoff?: SentImageHandoff;
  readonly onImageLoad?: (image: SentImageHandoff) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
};

const CARD_CLASS_NAME = "w-full bg-user-bubble-foreground/15";
const attachmentAspectRatioCache = new Map<string, number>();
const handoffProps = (handoff: SentImageHandoff | undefined) => (handoff ? { handoff } : {});

/** A multi-image user message as a swipeable stacked photo deck instead of a collage grid. */
export function UserMessagePhotoDeck(props: {
  readonly messageId: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly pendingAttachments: QueuedThreadMessage["attachments"];
  readonly environmentId: EnvironmentId;
  readonly maxWidth: number;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly AttachmentImage: ComponentType<AttachmentImageProps>;
  readonly PendingImage: ComponentType<PendingImageProps>;
}) {
  const { AttachmentImage, PendingImage } = props;
  const [measuredRatios, setMeasuredRatios] = useState<{
    readonly messageId: string;
    readonly ratios: Readonly<Record<number, number>>;
  }>({ messageId: props.messageId, ratios: {} });
  const pendingCount = props.pendingAttachments.length;
  const count = pendingCount + props.attachments.length;

  const recordRatio = (index: number, cacheKey: string, width: number, height: number) => {
    if (!(width > 0 && height > 0)) return;
    const ratio = width / height;
    attachmentAspectRatioCache.set(cacheKey, ratio);
    setMeasuredRatios((current) => {
      const base = current.messageId === props.messageId ? current.ratios : {};
      if (base[index] !== undefined && Math.abs(base[index]! - ratio) < 0.01) {
        return current;
      }
      return { messageId: props.messageId, ratios: { ...base, [index]: ratio } };
    });
  };

  const resolvedRatios: Record<number, number> = {
    ...(measuredRatios.messageId === props.messageId ? measuredRatios.ratios : {}),
  };
  for (let index = 0; index < count; index += 1) {
    if (resolvedRatios[index] !== undefined) continue;
    const key =
      index < pendingCount
        ? (props.pendingAttachments[index]!.uploadedAttachmentId ??
          props.pendingAttachments[index]!.id)
        : props.attachments[index - pendingCount]!.id;
    const cached = attachmentAspectRatioCache.get(key);
    if (cached !== undefined) {
      resolvedRatios[index] = cached;
      continue;
    }
    const handoff =
      index < pendingCount
        ? sentImageHandoff(props.messageId, index, props.pendingAttachments[index]!.id)
        : sentImageHandoff(props.messageId, index - pendingCount);
    if (handoff?.aspectRatio) {
      resolvedRatios[index] = handoff.aspectRatio;
    }
  }

  const renderPhotoCard = (index: number, height: number) => {
    if (index < pendingCount) {
      const attachment = props.pendingAttachments[index]!;
      if (attachment.uploadedAttachmentId) {
        const cacheKey = attachment.uploadedAttachmentId;
        return (
          <AttachmentImage
            environmentId={props.environmentId}
            attachmentId={attachment.uploadedAttachmentId}
            name={attachment.name}
            mimeType={attachment.mimeType}
            className={CARD_CLASS_NAME}
            height={height}
            {...handoffProps(sentImageHandoff(props.messageId, index, attachment.id))}
            onMeasureSize={(size) => recordRatio(index, cacheKey, size.width, size.height)}
            onImageLoad={(loaded) => rememberSentImage(props.messageId, index, loaded)}
            onPressPreview={props.onPressPreview}
          />
        );
      }
      return (
        <PendingImage
          attachment={attachment}
          className={CARD_CLASS_NAME}
          height={height}
          {...handoffProps(sentImageHandoff(props.messageId, index, attachment.id))}
          onImageLoad={(image) => {
            rememberSentImage(props.messageId, index, image);
            recordRatio(index, attachment.id, image.aspectRatio, 1);
          }}
          onPressPreview={props.onPressPreview}
        />
      );
    }
    const settledIndex = index - pendingCount;
    const attachment = props.attachments[settledIndex]!;
    return (
      <AttachmentImage
        environmentId={props.environmentId}
        attachmentId={attachment.id}
        name={attachment.name}
        mimeType={attachment.mimeType}
        className={CARD_CLASS_NAME}
        height={height}
        {...handoffProps(sentImageHandoff(props.messageId, settledIndex))}
        onMeasureSize={(size) => recordRatio(index, attachment.id, size.width, size.height)}
        onPressPreview={props.onPressPreview}
      />
    );
  };

  return (
    <StackedPhotoDeck
      messageId={props.messageId}
      count={count}
      maxWidth={props.maxWidth}
      aspectRatios={resolvedRatios}
      renderCard={renderPhotoCard}
    />
  );
}
