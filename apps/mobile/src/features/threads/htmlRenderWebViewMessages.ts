import {
  htmlRenderHeightFollower,
  readHtmlRenderImageRequest,
  readHtmlRenderSize,
} from "@t3tools/shared/htmlRender";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal.types";

export const OVERFLOW_MESSAGE_TYPE = "t3-html-render-overflow";

export function openHtmlRenderWindow(url: string, openLink: (url: string) => unknown) {
  if (/^https?:/i.test(url)) void openLink(url);
}

export function imagePreviewSource(message: unknown): FilePreviewSource | null {
  const request = readHtmlRenderImageRequest(message);
  if (request === undefined) return null;
  const gallery = request.images.map((image) => ({
    kind: "image" as const,
    uri: image.src,
    name: image.name,
  }));
  const selected = gallery[request.index];
  return selected ? { ...selected, gallery } : null;
}

function readOverflowMessage(message: unknown) {
  if (
    typeof message !== "object" ||
    message === null ||
    !("type" in message) ||
    message.type !== OVERFLOW_MESSAGE_TYPE ||
    !("x" in message) ||
    typeof message.x !== "boolean" ||
    !("y" in message) ||
    typeof message.y !== "boolean"
  ) {
    return null;
  }
  return { x: message.x, y: message.y, measurement: readHtmlRenderSize(message) };
}

export function createHtmlRenderOverflowHandler() {
  const followHeight = htmlRenderHeightFollower();
  let lastHeight: number | undefined;
  return (
    message: unknown,
    onOverflow: (overflow: { x: boolean; y: boolean }) => void,
    onContentHeight?: (height: number) => void,
  ) => {
    const next = readOverflowMessage(message);
    if (!next) return;
    onOverflow({ x: next.x, y: next.y });
    const { measurement } = next;
    if (!measurement) return;
    const height = followHeight(measurement, performance.now());
    if (measurement.reset || lastHeight !== height) {
      lastHeight = height;
      onContentHeight?.(height);
    }
  };
}
