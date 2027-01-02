import type { MessageIntl } from "../i18n/messages";
import { isReplyHtmlDocument } from "../reply-html";
import { visualizationPolicy } from "../mcp-app/visualization-sandbox";
import { buildReplyHtmlCalendar } from "./calendar";
import { buildReplyHtmlHelpers } from "./helpers";
import kitStyles from "./kit.css?raw";

/**
 * What a browser gives a page that declares nothing: white paper and black text. A page that
 * supports a dark appearance declares its own color scheme.
 */
export const REPLY_HTML_PAGE_STYLES =
  ":where(html){color-scheme:light;background-color:Canvas;color:CanvasText}";

/** The styles and controls a fragment is written against, placed around it. */
export const replyHtmlKit = (fragment: string, intl: MessageIntl) => ({
  styles: kitStyles,
  before: buildReplyHtmlCalendar(fragment, intl),
  after: buildReplyHtmlHelpers(fragment, intl),
});

/** Outside a chat there is no one to ask and nothing to remember beyond the open page. */
function installStandaloneHost() {
  const host = window as Window & {
    openai?: {
      widgetState: unknown;
      setWidgetState: (state: unknown) => Promise<void>;
      sendFollowUpMessage: () => Promise<never>;
    };
  };
  host.openai ??= {
    widgetState: null,
    setWidgetState: async (state) => {
      host.openai!.widgetState = state;
    },
    sendFollowUpMessage: async () => {
      throw new Error("Open this view in its chat to send a message");
    },
  };
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/gu, (character) => `&#${character.charCodeAt(0)};`);

/**
 * A view as a page that opens anywhere, looking as it does in its chat. It keeps the view's own
 * limits: scripts run, but nothing outside the page can be read or called.
 */
export function buildStandaloneReplyHtml(
  view: { readonly contents: string; readonly title: string },
  intl: MessageIntl,
): string {
  if (isReplyHtmlDocument(view.contents)) return view.contents;
  const kit = replyHtmlKit(view.contents, intl);
  return `<!doctype html>
<html lang="${escapeHtml(intl.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(visualizationPolicy)}">
<title>${escapeHtml(view.title)}</title>
<style>${kit.styles}</style>
<style>html{--visualize-paint-gutter:24px}html>body{max-width:960px;margin-inline:auto}</style>
<script>(${installStandaloneHost.toString()})();</script>
</head>
<body>
${kit.before}${view.contents}
${kit.after}
</body>
</html>
`;
}
