import { memo, useEffect, useMemo, useRef } from "react";
import { Linking, Platform, StyleSheet, useColorScheme } from "react-native";
import {
  EnrichedMarkdownText,
  type MarkdownRenderers,
  type MarkdownStyle,
} from "react-native-enriched-markdown";

import { resolveFileUri } from "../runtime";
import { MONOSPACE } from "../ui/primitives";
import { useColor } from "../ui/tokens";
import { flattenNodexMarkdown } from "./parse";
import { REPLY_PICTURE_MAX_HEIGHT } from "./reply-picture";
import { ReplyPicture } from "./ReplyPicture";

export interface MarkdownActions {
  /** A `nodex://sessions/ID` link was tapped. */
  readonly onOpenChat?: (sessionId: string) => void;
  /** A picture was tapped. Without this, pictures are inert and text selection keeps the tap. */
  readonly onOpenImage?: (image: { readonly url: string; readonly alt: string }) => void;
}

const NODEX_SESSION_LINK = /^nodex:\/\/sessions\/(.+)$/u;

const openLink = (url: string, actions: MarkdownActions): void => {
  const session = NODEX_SESSION_LINK.exec(url);
  if (session?.[1]) {
    actions.onOpenChat?.(session[1]);
    return;
  }
  if (/^https?:|^mailto:/u.test(url)) void Linking.openURL(url);
};

/** A message's own files arrive through the channel; anything else loads from its URL. */
const resolveImageSource = ({ url }: { readonly url: string }) =>
  url.startsWith("nodex://")
    ? resolveFileUri(url).then(
        (uri) => ({ uri }),
        () => undefined,
      )
    : undefined;

// Android's system font has no semibold through this path, so a heading would read as body text.
const HEADING_WEIGHT = Platform.OS === "ios" ? "600" : "bold";
const BODY_SIZE = 17;
const BODY_LINE = 25;
/** The space between two blocks; a heading asks for more, and that takes the place of this. */
const BLOCK_GAP = 12;
/**
 * How far the box around inline code may reach past the text column, so code that starts a line
 * keeps its letters in line with the text above. It matches the renderer's own bleed.
 */
const CODE_BLEED = 8;

const SYNTAX = {
  dark: {
    keyword: "#ff7b72",
    string: "#a5d6ff",
    number: "#79c0ff",
    constant: "#79c0ff",
    comment: "#8b949e",
    function: "#d2a8ff",
    type: "#ffa657",
    property: "#79c0ff",
    tag: "#7ee787",
    attribute: "#79c0ff",
  },
  light: {
    keyword: "#cf222e",
    string: "#0a3069",
    number: "#0550ae",
    constant: "#0550ae",
    comment: "#6e7781",
    function: "#8250df",
    type: "#953800",
    property: "#0550ae",
    tag: "#116329",
    attribute: "#0550ae",
  },
} as const;

const useMarkdownStyle = (): MarkdownStyle => {
  const ink = useColor("ink");
  const ink2 = useColor("ink-2");
  const ink3 = useColor("ink-3");
  const line = useColor("line");
  const accent = useColor("accent");
  const surface2 = useColor("surface-2");
  const surface = useColor("surface");
  const fill = useColor("fill");
  const dark = useColorScheme() === "dark";
  return useMemo(() => {
    const body = {
      color: ink,
      fontSize: BODY_SIZE,
      lineHeight: BODY_LINE,
      marginTop: 0,
      marginBottom: BLOCK_GAP,
    };
    const heading = (fontSize: number, marginTop: number, marginBottom: number) => ({
      ...body,
      fontSize,
      lineHeight: Math.round(fontSize * 1.35),
      fontWeight: HEADING_WEIGHT,
      marginTop,
      marginBottom,
    });
    const block = {
      marginTop: 2,
      marginBottom: BLOCK_GAP,
      borderRadius: 16,
      // A whole device pixel: half a point lands between pixels on a 3x screen and blurs away.
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: line,
    };
    return {
      paragraph: body,
      h1: heading(23, 26, 10),
      h2: heading(20, 22, 8),
      h3: heading(18, 18, 6),
      h4: heading(BODY_SIZE, 16, 4),
      h5: heading(BODY_SIZE, 16, 4),
      h6: heading(BODY_SIZE, 16, 4),
      link: { color: accent, underline: false },
      strong: { fontWeight: "bold" },
      strikethrough: { color: ink3 },
      underline: { color: ink },
      spoiler: { color: ink3 },
      inlineMath: { color: ink },
      math: { color: ink, backgroundColor: "transparent" },
      taskList: { checkedColor: accent, checkmarkColor: surface, checkedTextColor: ink3 },
      // Sized from the text it sits in, on a wash that shows on a message's color as well.
      code: {
        fontFamily: MONOSPACE,
        color: ink,
        backgroundColor: fill,
        borderColor: "transparent",
      },
      codeBlock: {
        ...block,
        fontFamily: MONOSPACE,
        fontSize: 14.5,
        lineHeight: 20,
        color: ink,
        backgroundColor: surface2,
        padding: 12,
        syntaxColors: dark ? SYNTAX.dark : SYNTAX.light,
      },
      blockquote: {
        ...body,
        color: ink2,
        backgroundColor: "transparent",
        borderColor: line,
        borderWidth: 2,
        gapWidth: 12,
      },
      list: { ...body, itemSpacing: 6, markerColor: ink3, bulletColor: ink3 },
      thematicBreak: { color: line, height: 0.5, marginTop: 6, marginBottom: 18 },
      // A picture on a line of its own is a `ReplyPicture`; one in a list or table keeps this
      // native box, whole at its own shape and fitted to the same height.
      image: {
        maxHeight: REPLY_PICTURE_MAX_HEIGHT,
        resizeMode: "contain",
        borderRadius: 16,
        marginTop: 2,
        marginBottom: BLOCK_GAP,
      },
      table: {
        ...block,
        fontSize: 15,
        lineHeight: 20,
        color: ink,
        cellPaddingHorizontal: 10,
        cellPaddingVertical: 8,
        headerBackgroundColor: surface2,
        headerTextColor: ink,
        borderColor: line,
        rowEvenBackgroundColor: "transparent",
        rowOddBackgroundColor: "transparent",
      },
    } as MarkdownStyle;
  }, [accent, dark, fill, ink, ink2, ink3, line, surface, surface2]);
};

const CONTAINER = {
  flexShrink: 1,
  minWidth: 0,
  marginHorizontal: -CODE_BLEED,
  paddingHorizontal: CODE_BLEED,
} as const;

/**
 * Nodex Markdown, rendered and selected natively so a long reply streams without re-parsing on the
 * JavaScript thread. A single newline is a line break, as it is everywhere a message is shown.
 */
export const Markdown = memo(function Markdown({
  text,
  actions,
  selectable = true,
  streaming = false,
  webPictures = "shown",
}: {
  readonly text: string;
  readonly actions?: MarkdownActions;
  readonly selectable?: boolean;
  /** The text is still arriving, so a half-written table or code block shows as it grows. */
  readonly streaming?: boolean;
  /**
   * `linked` for words a tool or web page wrote: a picture on the web would tell its server that
   * someone is reading, so it stays a link until it is tapped.
   */
  readonly webPictures?: "shown" | "linked";
}) {
  const style = useMarkdownStyle();
  const accent = useColor("accent");
  const markdown = useMemo(() => flattenNodexMarkdown(text, { webPictures }), [text, webPictures]);
  // The renderers stay the same while the text streams, so a shown picture is not drawn again.
  const openImage = useRef(actions?.onOpenImage);
  useEffect(() => {
    openImage.current = actions?.onOpenImage;
  });
  const opens = actions?.onOpenImage !== undefined;
  const renderers = useMemo<MarkdownRenderers>(
    () => ({
      image: ({ url, altText }) => (
        <ReplyPicture
          alt={altText}
          onOpen={opens ? () => openImage.current?.({ url, alt: altText }) : undefined}
          url={url}
        />
      ),
    }),
    [opens],
  );
  return (
    <EnrichedMarkdownText
      allowTrailingMargin={false}
      containerStyle={CONTAINER}
      enableCodeBlockWrapToggle
      enableTaskListItemToggle={false}
      flavor="github"
      markdown={markdown}
      markdownStyle={style}
      md4cFlags={{ admonitions: true, hardSoftBreaks: true, latexMath: true }}
      onLinkPress={({ url }) => openLink(url, actions ?? {})}
      renderers={renderers}
      {...(actions?.onOpenImage
        ? {
            onImagePress: ({ url, altText }: { url: string; altText: string }) =>
              actions.onOpenImage?.({ url, alt: altText }),
          }
        : {})}
      resolveImageSource={resolveImageSource}
      selectable={selectable}
      // iOS lightens this itself; Android paints it as given, over the text.
      selectionColor={Platform.OS === "android" ? `${accent}40` : accent}
      selectionHandleColor={accent}
      {...(streaming
        ? {
            streamingConfig: {
              tableMode: "progressive",
              codeBlockMode: "progressive",
              mediaMode: "progressive",
            } as const,
          }
        : {})}
      // Fills each line before the next, as the desktop and iOS do. Android's default evens lines
      // out instead, which ends Chinese ones early and moves words around while a reply streams in.
      textBreakStrategy="simple"
    />
  );
});
