import { z } from "zod";
import type { BrowserWebContentsLike } from "../platform/electron/BrowserElectronPlatform";

/**
 * What this file expects of the client's source. There is no interface for any of it, and a version
 * that went about it differently would raise no error: a string would go to the wrong document, and
 * pages would keep the client's clipboard.
 */
const EXPECTED = {
  "evaluates a page function with its argument in the script":
    /const data = await pageFunction\(\$\{JSON\.stringify\(/u,
  "types a string as a paste": /action:"paste",typedText:(?:!0|true)/u,
  "keeps its clipboard in __browserUseClipboardBridge": /\.__browserUseClipboardBridge\b/u,
};

/** What a client no longer does that this file expects of it. */
export const changedInClient = (source: string): string[] =>
  Object.entries(EXPECTED).flatMap(([what, pattern]) => (pattern.test(source) ? [] : [what]));

/** The client's own way to take its clipboard out of a document again. */
const TAKE_CLIPBOARD_OUT = "globalThis.__browserUseClipboardBridge?.cleanup()";

/**
 * Gives a page its clipboard back. So that an Agent and its person don't read what the other copied,
 * the client puts one of its own in the place of the page's wherever the Agent writes. It means to
 * take that out after the reply, when the page is its person's again and heeds the client no more:
 * until the next load, the page's own "Copy" would wait for an answer that never comes.
 */
export function returnPageClipboard(contents: BrowserWebContentsLike): void {
  if (contents.isDestroyed()) return;
  for (const frame of contents.mainFrame.framesInSubtree)
    // A frame can go meanwhile, and its document with it.
    void (async () => await frame.executeJavaScript(TAKE_CLIPBOARD_OUT))().catch(() => undefined);
}

/**
 * The client types a whole string as a virtual paste, in an isolated world. Its script can
 * follow the focus through shadow roots and same-origin frames. At another origin it would
 * paste on the frame element itself, giving the surrounding page the text.
 */
function outsideReach(): boolean {
  let root: Document | ShadowRoot = document;
  for (;;) {
    const active: Element | null = root.activeElement;
    if (active?.shadowRoot?.activeElement) {
      root = active.shadowRoot;
      continue;
    }
    if (!active?.matches("iframe, frame")) return false;
    const inside: Document | null = (active as HTMLIFrameElement).contentDocument;
    if (!inside) return true;
    root = inside;
  }
}

/** Only typing at the current focus. A fill names its own document and field. */
const TypedPaste = z.object({
  action: z.literal("paste"),
  typedText: z.literal(true),
  documentOnly: z.literal(false).optional(),
  requireDocumentFocus: z.literal(false),
  iabInputTargetToken: z.undefined().optional(),
  replaceInputValue: z.undefined().optional(),
  clipboardItems: z.tuple([
    z.object({
      entries: z.array(z.object({ mime_type: z.string(), text: z.string() })),
    }),
  ]),
});

function typedText(expression: string): string | undefined {
  // The client's clipboard command carries its JSON argument in the evaluation itself.
  const argument = /const data = await pageFunction\((\{[^\n]*\})\);/u.exec(expression)?.[1];
  if (!argument) return;
  try {
    const paste = TypedPaste.safeParse(JSON.parse(argument)).data;
    return paste?.clipboardItems[0].entries.find((entry) => entry.mime_type === "text/plain")?.text;
  } catch {
    return;
  }
}

const NeedsFrame = z.object({ result: z.object({ value: z.literal(true) }) });

/** Keep the client's paste where it works. Only send plain text across the origin boundary. */
export async function evaluatePageScript(
  params: Record<string, unknown>,
  evaluate: (params: Record<string, unknown>) => Promise<unknown>,
  insert: (text: string) => Promise<void>,
): Promise<unknown> {
  const { expression, contextId } = params;
  if (typeof expression !== "string" || typeof contextId !== "number") return evaluate(params);
  if (!expression.includes('"typedText":true')) return evaluate(params);
  const text = typedText(expression);
  if (text === undefined) return evaluate(params);
  // Check in the very same script, before it can dispatch a paste to the wrong document.
  const answer = await evaluate({
    ...params,
    expression: `(${outsideReach.toString()})() || (${expression})`,
  });
  if (!NeedsFrame.safeParse(answer).success) return answer;
  await insert(text);
  return { result: { type: "object", value: { ok: true, data: {} } } };
}
