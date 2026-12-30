import { z } from "zod";

const BoxSchema = z.looseObject({
  model: z.looseObject({ content: z.array(z.number()).length(8) }),
});
const OwnerSchema = z.object({
  node: z.object({ frameId: z.string(), contentDocument: z.object({}).optional() }),
});
const ViewSchema = z.object({
  result: z.object({ value: z.object({ width: z.number(), height: z.number() }) }),
});

/** Chromium fits a frame to the pixels of the screen, which moves its sides by no more than this. */
const FIT = 4;

/** The debugger of the page, or of the frame in it that the box was asked for. */
interface BoxedPage {
  readonly send: (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ) => Promise<unknown>;
  /** The session of a frame whose document has a process of its own. */
  readonly sessionOf: (frameId: string) => string | undefined;
}

/**
 * Puts the box of a frame on whole pixels, as far as the frame has a document of another site.
 *
 * Before the client presses in such a frame, it looks up what is there, and only does so when a
 * whole position around the frame is a whole position in it. Pages that center or divide their width
 * have frames between two pixels, and so has every page that is zoomed.
 */
export async function alignFrameBox(
  answer: unknown,
  node: Record<string, unknown> | undefined,
  page: BoxedPage,
): Promise<unknown> {
  const box = BoxSchema.safeParse(answer).data;
  if (!box) return answer;
  const described = await page.send("DOM.describeNode", { ...node, depth: 0 });
  const owner = OwnerSchema.safeParse(described).data?.node;
  const session = owner && !owner.contentDocument ? page.sessionOf(owner.frameId) : undefined;
  if (!session) return answer;
  const measured = await page.send(
    "Runtime.evaluate",
    { expression: "({ width: innerWidth, height: innerHeight })", returnByValue: true },
    session,
  );
  const view = ViewSchema.safeParse(measured).data?.result.value;
  if (!view) return answer;
  const { content } = box.model;
  const [left, top] = [Math.round(content[0]!), Math.round(content[1]!)];
  const [right, bottom] = [left + view.width, top + view.height];
  const aligned = [left, top, right, top, right, bottom, left, bottom];
  // A frame that is drawn turned or at another scale has no such box.
  if (!aligned.every((at, index) => Math.abs(at - content[index]!) <= FIT)) return answer;
  return { ...box, model: { ...box.model, content: aligned } };
}
