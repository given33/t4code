import { htmlRenderHeightFollower, readHtmlRenderMeasurement } from "@t3tools/shared/htmlRender";

// The timeline's capture listener and the frame must anchor and paint the same height.
const followers = new WeakMap<MessageEventSource, ReturnType<typeof htmlRenderHeightFollower>>();

export function readHtmlRenderFrameHeight(event: MessageEvent) {
  const measurement = readHtmlRenderMeasurement(event.data);
  if (!measurement || !event.source) return undefined;
  let follow = followers.get(event.source);
  if (!follow) {
    follow = htmlRenderHeightFollower();
    followers.set(event.source, follow);
  }
  return follow(measurement, event.timeStamp);
}
