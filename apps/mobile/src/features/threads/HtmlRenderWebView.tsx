import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import {
  HTML_RENDER_CITE_HEIGHT,
  htmlRenderCiteTop,
} from "@t3tools/client-runtime/html-render-citation";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
  HTML_RENDER_NATIVE_SELECTION_SCRIPT,
  readHtmlRenderSelection,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  type HtmlRenderReference,
  type HtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import { T, useGT } from "gt-react-native";
import { useSideChatQuote, type SideChatQuote } from "./t4/sideChatQuoteContext";
import { useEffect, useRef, useState } from "react";
import {
  Dimensions,
  Platform,
  Pressable,
  View,
  type ColorValue,
  type ViewInstance,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useBarOverlap, useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { SymbolView } from "../../components/ui/AppSymbol";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { refreshAssetUrl, useAssetUrlState, useNewSession } from "../../state/assets";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";

import {
  createHtmlRenderOverflowHandler,
  imagePreviewSource,
  openHtmlRenderWindow,
  OVERFLOW_MESSAGE_TYPE,
} from "./htmlRenderWebViewMessages";

const ROW_BOTTOM_MARGIN = 6;
const ACTION_ROW_HEIGHT = 32;
const FULL_SCREEN_GUTTER = 16;
const MAX_MEASURED_HTML_HEIGHTS = 200;

const measuredHtmlHeights = new Map<string, number>();

function measuredHeightKey(attachmentId: string, frameWidth: number) {
  return `${attachmentId}:${Math.round(frameWidth)}`;
}

export function getMeasuredHtmlRenderHeight(
  attachmentId: string,
  frameWidth: number,
): number | undefined {
  return measuredHtmlHeights.get(measuredHeightKey(attachmentId, frameWidth));
}

function rememberHtmlRenderHeight(attachmentId: string, frameWidth: number, height: number) {
  const key = measuredHeightKey(attachmentId, frameWidth);
  measuredHtmlHeights.delete(key);
  measuredHtmlHeights.set(key, height);
  if (measuredHtmlHeights.size > MAX_MEASURED_HTML_HEIGHTS) {
    const oldest = measuredHtmlHeights.keys().next().value;
    if (oldest !== undefined) measuredHtmlHeights.delete(oldest);
  }
}

export function htmlRenderRowHeight(frameHeight: number) {
  return ACTION_ROW_HEIGHT + frameHeight + ROW_BOTTOM_MARGIN;
}

export function useHtmlRenderTheme() {
  const { themeId, customThemes, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  return mobileHtmlRenderTheme({
    themeId,
    customThemes,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
}

function postTheme(view: WebView<object> | null, theme: HtmlRenderTheme) {
  view?.injectJavaScript(
    `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
  );
}

const OVERFLOW_SCRIPT = `(function() {
  let last, lastWidth = window.innerWidth, lastViewportHeight = window.innerHeight, interacted = false;
  function noteInteraction(event) {
    if (event.isTrusted) interacted = true;
  }
  document.addEventListener("click", noteInteraction, true);
  document.addEventListener("keydown", noteInteraction, true);
  function report() {
    const root = document.documentElement, body = document.body;
    const padding = parseFloat(getComputedStyle(root).paddingBottom) || 0;
    let bottom = 0;
    if (body) {
      const margin = parseFloat(getComputedStyle(body).marginBottom) || 0;
      bottom = Math.max(body.getBoundingClientRect().bottom + window.scrollY, body.offsetTop + body.scrollHeight) + margin + padding;
    }
    if (root.scrollHeight > window.innerHeight + 1) bottom = Math.max(bottom, root.scrollHeight);
    const height = Math.ceil(bottom);
    const x = Math.max(root.scrollWidth, body ? body.scrollWidth : 0) > window.innerWidth + 1;
    const y = height > window.innerHeight + 1;
    const key = x + "," + y + "," + height;
    const reset = interacted || lastWidth !== window.innerWidth;
    const resizedFrom = window.innerHeight !== lastViewportHeight ? lastViewportHeight : undefined;
    lastViewportHeight = window.innerHeight;
    if (key === last && !reset) return;
    interacted = false;
    lastWidth = window.innerWidth;
    last = key;
    window.ReactNativeWebView.postMessage(JSON.stringify({type: ${JSON.stringify(OVERFLOW_MESSAGE_TYPE)}, x, y, height, resizedFrom, reset}));
  }
  report();
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(report);
    observer.observe(document.documentElement);
    if (document.body) observer.observe(document.body);
  }
  window.addEventListener("load", report);
  window.addEventListener("resize", report);
  document.fonts?.ready.then(report);
})();true;`;

type Overflow = { readonly x: boolean; readonly y: boolean };
const NO_OVERFLOW: Overflow = { x: false, y: false };

function parseMessage(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

const withoutFragment = (url: string) => url.split("#", 1)[0];

export function HtmlRenderWebView(props: {
  readonly uri: string;
  readonly title: string;
  readonly onCite?: ((text: string, destination?: SideChatQuote) => boolean) | undefined;
  readonly nested: boolean;
  readonly onContentHeight?: (height: number) => void;
  readonly onLoad?: () => void;
  readonly onLoadError?: () => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState("");
  const sideChat = useSideChatQuote();
  const cite = (destination?: SideChatQuote) => {
    if (selected.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
      Dialog.alert(
        gt`Quote is too long`,
        gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
      );
      return;
    }
    if (props.onCite?.(selected, destination)) setSelected("");
  };
  const barOverlap = useBarOverlap();
  const bottomInset = useUnadjustedBottomInset();
  const [citeTop, setCiteTop] = useState(8);
  const container = useRef<ViewInstance>(null);
  const theme = useHtmlRenderTheme();
  const openLink = useOpenPullRequest();
  const [initialTheme] = useState(theme);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  const [handleOverflow] = useState(createHtmlRenderOverflowHandler);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const webView = useRef<WebView<object>>(null);
  const crashes = useRef(0);
  const shownTheme = useRef<HtmlRenderTheme | null>(null);
  const source = { uri: props.uri + htmlRenderThemeFragment(initialTheme) };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts theme changes into the already loaded WebView
  useEffect(() => {
    if (shownTheme.current === null || shownTheme.current === theme) return;
    shownTheme.current = theme;
    postTheme(webView.current, theme);
  }, [theme]);
  const restart = () => {
    crashes.current += 1;
    if (crashes.current > 1) {
      props.onLoadError?.();
      return;
    }
    setSelected("");
    shownTheme.current = null;
    setLoaded(false);
    setOverflow(NO_OVERFLOW);
    setGeneration((value) => value + 1);
  };
  const cutLoad = useCutWebViewLoad(() => props.onLoadError?.());
  const scrollable = !props.nested || overflow.x || overflow.y;
  return (
    <View
      ref={container}
      collapsable={false}
      style={
        props.nested
          ? { flex: 1 }
          : {
              flex: 1,
              paddingHorizontal: FULL_SCREEN_GUTTER,
              paddingBottom: bottomInset,
              backgroundColor: theme.variables["--background"],
            }
      }
    >
      <WebView<object>
        key={generation}
        ref={webView}
        source={source}
        accessibilityLabel={props.title}
        style={{ flex: 1, backgroundColor: "transparent" }}
        allowsInlineMediaPlayback
        contentInsetAdjustmentBehavior={props.nested ? "never" : "automatic"}
        bounces={!props.nested}
        showsVerticalScrollIndicator={!props.nested}
        showsHorizontalScrollIndicator={!props.nested}
        scrollEnabled={scrollable}
        decelerationRate={webViewDecelerationRate}
        // Android's patched WebView always keeps horizontal drags. Only pages
        // with vertical overflow hold vertical drags until they reach an edge.
        nestedScrollEnabled={props.nested && overflow.y}
        overScrollMode={props.nested ? "never" : "always"}
        // iOS asks about subframes too, and the default list cancels srcdoc iframes.
        originWhitelist={["http://*", "https://*", "about:srcdoc"]}
        onShouldStartLoadWithRequest={(request) =>
          request.isTopFrame === false ||
          withoutFragment(request.url) === withoutFragment(props.uri)
        }
        onOpenWindow={(event) => {
          openHtmlRenderWindow(event.nativeEvent.targetUrl, openLink);
        }}
        onLoadStart={cutLoad.handleLoadStart}
        onLoadProgress={cutLoad.handleLoadProgress}
        onLoad={(event) => void (event.nativeEvent.loading || props.onLoad?.())}
        onLoadEnd={() => {
          cutLoad.handleLoadEnd();
          setLoaded(true);
          shownTheme.current = theme;
          if (theme !== initialTheme) postTheme(webView.current, theme);
        }}
        onError={props.onLoadError}
        onHttpError={props.onLoadError}
        onContentProcessDidTerminate={restart}
        onRenderProcessGone={restart}
        injectedJavaScript={
          (props.nested ? OVERFLOW_SCRIPT : "") +
          HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT +
          HTML_RENDER_NATIVE_SELECTION_SCRIPT
        }
        onMessage={(event: WebViewMessageEvent) => {
          const message = parseMessage(event.nativeEvent.data);
          const image = imagePreviewSource(message);
          if (image !== null) {
            setPreview(image);
            return;
          }
          const selection = readHtmlRenderSelection(message);
          if (selection !== undefined) setSelected(selection?.text ?? "");
          if (selection && props.nested) {
            container.current?.measureInWindow((_x, top, _width, height) =>
              setCiteTop(
                htmlRenderCiteTop({
                  selection,
                  frame: { top, height },
                  screen: { top: 0, height: Dimensions.get("window").height },
                }),
              ),
            );
          }
          if (props.nested) {
            handleOverflow(
              message,
              (next) =>
                setOverflow((current) =>
                  current.x === next.x && current.y === next.y ? current : next,
                ),
              props.onContentHeight,
            );
          }
        }}
      />
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      {props.onCite && selected ? (
        <View
          className="absolute right-3 flex-row rounded-lg bg-card"
          style={{
            top: props.nested ? citeTop : barOverlap + 8,
            minHeight: HTML_RENDER_CITE_HEIGHT,
          }}
        >
          <Pressable
            accessibilityRole="button"
            className="justify-center px-3 py-2"
            onPress={() => cite()}
          >
            <Text className="text-foreground">{gt({
              context: "verb, quote selected text",
            })`Cite`}</Text>
          </Pressable>
          {sideChat ? (
            <Pressable
              accessibilityRole="button"
              className="justify-center px-3 py-2"
              onPress={() => cite(sideChat.onCite)}
            >
              <Text className="text-foreground">{sideChat.title}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}

/** Mounted only for a page that failed: a thread can show many that need not follow the connection. */
function NewSessionListener(props: {
  readonly environmentId: EnvironmentId;
  readonly onSession: () => void;
}) {
  useNewSession(props.environmentId, props.onSession);
  return null;
}

export function ThreadHtmlRender(props: {
  readonly onCite?: ((text: string, destination?: SideChatQuote) => boolean) | undefined;
  readonly citeItemId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly render: HtmlRenderReference;
  readonly frameWidth: number;
  readonly iconColor: ColorValue;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { attachmentId, title } = props.render;
  const cachedKey = measuredHeightKey(attachmentId, props.frameWidth);
  const [measured, setMeasured] = useState<{
    readonly key: string;
    readonly height: number;
  } | null>(() => {
    const cached = getMeasuredHtmlRenderHeight(attachmentId, props.frameWidth);
    return cached === undefined ? null : { key: cachedKey, height: cached };
  });
  const height =
    measured?.key === cachedKey
      ? measured.height
      : (getMeasuredHtmlRenderHeight(attachmentId, props.frameWidth) ??
        htmlRenderFrameHeight(props.render, props.frameWidth));
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const asset = useAssetUrlState(props.environmentId, resource);
  const refresh = () => refreshAssetUrl(props.environmentId, resource).catch(() => null);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);
  const handleLoadError = () => {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    void refresh().then((next) => {
      setFailed(next === null);
      if (next === null) return;
      if (next !== uri) setUri(next);
      else setAttempt((value) => value + 1);
    });
  };
  const reload = () => {
    retried.current = false;
    setFailed(false);
    if (uri === null) void refresh().then((next) => next !== null && setUri(next));
  };

  return (
    <View style={{ marginBottom: ROW_BOTTOM_MARGIN }}>
      <View style={{ height: ACTION_ROW_HEIGHT }} className="flex-row items-start justify-end">
        {uri !== null && !failed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open ${{ title }}`}
            hitSlop={8}
            className="h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-card/80"
            onPress={() =>
              navigation.navigate("ThreadAttachment", {
                environmentId: String(props.environmentId),
                threadId: String(props.threadId),
                attachmentId,
                name: fileName,
                mimeType: "text/html",
                sizeBytes: "0",
                htmlRender: "1",
                ...(props.citeItemId ? { citeItemId: props.citeItemId } : {}),
              })
            }
          >
            <SymbolView
              name="arrow.up.left.and.arrow.down.right"
              size={12}
              tintColor={props.iconColor}
              type="monochrome"
            />
          </Pressable>
        ) : null}
      </View>
      <View style={{ height }}>
        {uri !== null && !failed ? (
          <HtmlRenderWebView
            key={`${uri}:${attempt}`}
            uri={uri}
            title={title}
            onCite={props.onCite}
            nested
            onContentHeight={(nextHeight) => {
              const clamped = Math.max(
                nextHeight,
                htmlRenderFrameHeight(props.render, props.frameWidth),
              );
              if (Math.abs(clamped - height) < 2) return;
              rememberHtmlRenderHeight(attachmentId, props.frameWidth, clamped);
              setMeasured({ key: cachedKey, height: clamped });
            }}
            onLoadError={handleLoadError}
          />
        ) : failed || asset._tag === "Failure" ? (
          <>
            {failed ? (
              <NewSessionListener
                environmentId={props.environmentId}
                onSession={() => {
                  retried.current = false;
                  handleLoadError();
                }}
              />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reload ${{ title }}`}
              className="flex-1 items-center justify-center"
              onPress={reload}
            >
              <Text className="text-sm text-foreground-muted">
                <T>Page unavailable</T>
              </Text>
            </Pressable>
          </>
        ) : (
          <View className="flex-1 items-center justify-center">
            <AppActivityIndicator />
          </View>
        )}
      </View>
    </View>
  );
}
