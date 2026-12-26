import { expect, it } from "vite-plus/test";

import {
  createHtmlRenderOverflowHandler,
  imagePreviewSource,
  openHtmlRenderWindow,
} from "./htmlRenderWebViewMessages";

it("forwards web links from a render to the thread link handler", () => {
  const issueUrl = "https://github.com/pingdotgg/t3code/issues/41939";
  const opened: string[] = [];
  const openLink = (url: string) => opened.push(url);
  openHtmlRenderWindow(issueUrl, openLink);
  openHtmlRenderWindow("file:///private/example", openLink);
  expect(opened).toEqual([issueUrl]);
});

it("opens a tapped render image in the image viewer with the page's other images", () => {
  const images = [
    { src: "data:image/png;base64,AAAA", name: "settings.png" },
    { src: "https://assets.test/profile.png", name: "profile.png" },
  ];
  const preview = imagePreviewSource({
    jsonrpc: "2.0",
    method: "t3/notifications/open-image",
    params: { ...images[1], images, index: 1 },
  });
  const gallery = images.map((image) => ({ kind: "image", uri: image.src, name: image.name }));
  expect(preview).toEqual({ ...gallery[1], gallery });
});

it("reports live rendered content height once per change and again on reset", () => {
  const handleOverflow = createHtmlRenderOverflowHandler();
  const heights: number[] = [];
  const overflow: { x: boolean; y: boolean }[] = [];
  const report = (message: unknown) =>
    handleOverflow(
      message,
      (next) => overflow.push(next),
      (height) => heights.push(height),
    );
  const message = { type: "t3-html-render-overflow", x: false, y: false, height: 642 };
  report(message);
  report(message);
  expect(heights).toEqual([642]);
  report({ ...message, reset: true });
  report({ ...message, height: 880, y: true });
  report({ ...message, type: "unrelated" });
  expect(heights).toEqual([642, 642, 880]);
  expect(overflow.at(-1)).toEqual({ x: false, y: true });
});
