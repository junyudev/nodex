import { z } from "zod";
import { beginPageDrag, type DragPoint, type PageDrag } from "./browser-page-drag";
import { performPageInput, type PageInput, type PointerInput } from "./browser-page-input";
import { untilAborted } from "./until-aborted";

const BUTTONS = ["left", "middle", "right", "back", "forward"] as const;
const MODIFIER_BITS = { altKey: 1, ctrlKey: 2, metaKey: 4, shiftKey: 8 } as const;
/** The world beside a page's own scripts where its input is done. */
const WORLD = "nodex-agent-input";

const distance = z.number().finite();
const count = z.number().int().nonnegative().default(0);

const MouseSchema = z.object({
  type: z.enum(["mouseMoved", "mousePressed", "mouseReleased", "mouseWheel"]),
  x: distance,
  y: distance,
  modifiers: count,
  button: z.enum(["none", ...BUTTONS]).default("none"),
  buttons: count,
  clickCount: count,
  deltaX: distance.default(0),
  deltaY: distance.default(0),
});
const ScrollSchema = z.object({
  x: distance,
  y: distance,
  xDistance: distance.default(0),
  yDistance: distance.default(0),
});
const KeySchema = z.object({
  type: z.enum(["keyDown", "rawKeyDown", "keyUp", "char"]),
  modifiers: count,
  key: z.string().default(""),
  code: z.string().default(""),
  windowsVirtualKeyCode: count,
  location: count,
  autoRepeat: z.boolean().default(false),
  text: z.string().default(""),
  commands: z.array(z.string()).default([]),
});
const TextSchema = z.object({ text: z.string() });

const RemoteObjectSchema = z.object({
  type: z.string(),
  value: z.unknown().optional(),
  objectId: z.string().optional(),
});
const FrameTreeSchema = z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) });
const WorldSchema = z.object({ executionContextId: z.number() });
const OutcomeSchema = z.object({
  result: RemoteObjectSchema,
  exceptionDetails: z.object({ text: z.string() }).optional(),
});
const PropertiesSchema = z.object({
  result: z.array(z.object({ name: z.string(), value: RemoteObjectSchema.optional() })),
});
const NodeSchema = z.object({
  node: z.object({
    backendNodeId: z.number(),
    frameId: z.string().optional(),
    contentDocument: z.object({}).optional(),
  }),
});
const ResolvedNodeSchema = z.object({ object: z.object({ objectId: z.string() }) });

const heldKeys = (modifiers: number) => {
  const isHeld = (bit: number) => Math.floor(modifiers / bit) % 2 === 1;
  return {
    altKey: isHeld(MODIFIER_BITS.altKey),
    ctrlKey: isHeld(MODIFIER_BITS.ctrlKey),
    metaKey: isHeld(MODIFIER_BITS.metaKey),
    shiftKey: isHeld(MODIFIER_BITS.shiftKey),
  };
};

const POINTER_KINDS = {
  mouseMoved: "move",
  mousePressed: "press",
  mouseReleased: "release",
} as const;
const KEY_KINDS = {
  keyDown: "keydown",
  rawKeyDown: "keydown",
  keyUp: "keyup",
  char: "character",
} as const;

/** What a debugger's input command asks for. */
export function readPageInput(method: string, params: unknown): PageInput {
  switch (method) {
    case "Input.dispatchMouseEvent": {
      const { type, x, y, modifiers, button, buttons, clickCount, deltaX, deltaY } =
        MouseSchema.parse(params);
      const at = { ...heldKeys(modifiers), x, y };
      if (type === "mouseWheel") return { ...at, kind: "wheel", deltaX, deltaY };
      return {
        ...at,
        kind: POINTER_KINDS[type],
        button: button === "none" ? 0 : BUTTONS.indexOf(button),
        buttons,
        clicks: clickCount,
      };
    }
    case "Input.synthesizeScrollGesture": {
      const { x, y, xDistance, yDistance } = ScrollSchema.parse(params);
      return { ...heldKeys(0), kind: "wheel", x, y, deltaX: -xDistance, deltaY: -yDistance };
    }
    case "Input.dispatchKeyEvent": {
      const key = KeySchema.parse(params);
      return {
        ...heldKeys(key.modifiers),
        kind: KEY_KINDS[key.type],
        key: key.key,
        code: key.code,
        keyCode: key.windowsVirtualKeyCode,
        location: key.location,
        repeat: key.autoRepeat,
        text: key.text,
        command: key.commands[0] ?? null,
      };
    }
    case "Input.insertText":
      return { ...heldKeys(0), kind: "text", text: TextSchema.parse(params).text };
    default:
      throw new Error(`${method} is not available in Nodex's Browser`);
  }
}

/** The page's debugger. A session names a frame whose document has a process of its own. */
export interface InputPage {
  readonly send: (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ) => Promise<unknown>;
  readonly openFrame: (frameId: string) => Promise<string>;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** A document that the input came to. */
interface Place {
  readonly sessionId: string | undefined;
  /** The world in it where the input is done. */
  readonly contextId: number;
  /** Where the input is in it. */
  readonly at: Point;
  /** The same point as Chromium counts it, from the corner of what the session shows. */
  readonly inSession: Point;
}

/** Where a piece of input ended up, and what the pointer can carry away from there. */
interface Outcome {
  readonly place: Place;
  readonly cargo?: { readonly sourceId: string; readonly from: Point };
}

/** One piece of input on its way through the page. */
interface Errand {
  readonly send: InputPage["send"];
  readonly sessionId: string | undefined;
  /** What it holds on to in the page, until it is done. */
  readonly objectGroup: string;
}

/** The page went somewhere else or closed while it had the input, often because of it. */
const isEndOfPage = (error: unknown) =>
  /navigated or closed|target closed|cannot find context|session with given id/iu.test(
    String(error),
  );

const NO_BUTTON = { type: "mouseMoved", button: "none", buttons: 0 } as const;

/** As a person's press or key does, these let a page open a window, a file or the full screen. */
const isGesture = (input: PageInput) =>
  input.kind === "press" || (input.kind === "keydown" && input.key !== "Escape");

const dragPoint = ({ altKey, ctrlKey, metaKey, shiftKey }: PointerInput, at: Point): DragPoint => ({
  altKey,
  ctrlKey,
  metaKey,
  shiftKey,
  ...at,
});

/**
 * An Agent's input into one page.
 *
 * Chromium gives a page the keyboard with every press, and sends keys to whatever has the keyboard,
 * which can be the message someone is writing. So the page does an Agent's presses, keys, text and
 * scrolling itself, in the frame they belong to. Moving the pointer takes nothing from anyone, and
 * only Chromium can make a page look as it does under a pointer, so that is left to Chromium.
 */
export class BrowserUseInput {
  /** The session that the pointer is in. */
  private pointer: { readonly sessionId: string | undefined } | null = null;
  /** The press of a button that is still down. */
  private held: { readonly place: Place; readonly input: PointerInput } | null = null;
  /** What the pointer carries through the page. */
  private cargo: { readonly sessionId: string | undefined; readonly dragId: string } | null = null;
  private last: Promise<void> = Promise.resolve();
  private count = 0;

  constructor(private readonly page: InputPage) {}

  /** Does one piece of input after the other. A page that shows a dialog takes none until that closes. */
  async perform(
    input: PageInput,
    sessionId: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const done = this.last.then(() => this.performNext(input, sessionId, signal));
    this.last = done.catch(() => undefined);
    await done;
  }

  /** Lets go of the page: of what is held down or carried in it, and of the pointer. */
  leave(): void {
    const { pointer, held, cargo } = this;
    this.pointer = null;
    this.held = null;
    this.cargo = null;
    // Everything goes out at once, because the page's debugger may be gone in a moment.
    const send = (method: string, params: Record<string, unknown>, sessionId?: string) =>
      void this.page.send(method, params, sessionId).catch(() => undefined);
    if (cargo) send(...callDrag(cargo.dragId, "cancel"), cargo.sessionId);
    else if (held) {
      const release = { ...held.input, kind: "release", x: -1, y: -1, buttons: 0 } as const;
      send(...callInput(held.place.contextId, release), held.place.sessionId);
    }
    // Chromium leaves a pointer like this one where it was.
    if (pointer) {
      send("Input.dispatchMouseEvent", { ...NO_BUTTON, x: -1, y: -1 }, pointer.sessionId);
    }
  }

  private async performNext(
    input: PageInput,
    sessionId: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const objectGroup = `${WORLD}-${++this.count}`;
    const sessions = new Set<string | undefined>();
    const errand: Errand = {
      sessionId,
      objectGroup,
      send: async (method, params, session) => {
        signal.throwIfAborted();
        if (params.objectGroup === objectGroup) sessions.add(session);
        return await untilAborted(this.page.send(method, params, session), signal);
      },
    };
    try {
      if (input.kind === "move") return await this.move(input, errand);
      if (input.kind === "press") {
        const armed = await this.deliver({ ...input, kind: "arm" }, errand);
        if (armed) await this.movePointer(input, armed.place, errand);
        await this.deliver(input, errand);
        return;
      }
      if (input.kind !== "release") {
        await this.deliver(input, errand);
        return;
      }
      if (this.cargo) await this.putDown(input, errand);
      else await this.deliver(input, errand);
      // What a click does can end the page, or the frame it was in.
      await this.move({ ...input, kind: "move" }, errand).catch(() => undefined);
    } finally {
      for (const session of sessions)
        void this.page
          .send("Runtime.releaseObjectGroup", { objectGroup }, session)
          .catch(() => undefined);
    }
  }

  private async move(input: PointerInput, errand: Errand): Promise<void> {
    const isFree = input.buttons === 0 && !this.cargo;
    const found = await this.deliver({ ...input, kind: isFree ? "move" : "find" }, errand);
    if (!found) return;
    const { place } = found;
    if (!this.cargo) await this.movePointer(input, place, errand);
    if (isFree) return;
    if (!this.cargo) {
      // The page has heard of the move. What it does with the button that is down comes after that.
      const moved = await this.deliver({ ...input, kind: "move" }, errand);
      if (moved?.cargo) await this.pickUp(input, moved.cargo, moved.place, errand);
    }
    if (!this.cargo) return;
    const { dragId, sessionId } = this.cargo;
    await errand.send(...callDrag(dragId, "to", dragPoint(input, place.at)), sessionId);
  }

  private async movePointer(
    { button, buttons, ...keys }: PointerInput,
    { sessionId, inSession }: Place,
    { send }: Errand,
  ): Promise<void> {
    const { pointer } = this;
    if (pointer && pointer.sessionId !== sessionId) {
      await send("Input.dispatchMouseEvent", { ...NO_BUTTON, x: -1, y: -1 }, pointer.sessionId);
    }
    this.pointer = { sessionId };
    const modifiers = Object.entries(MODIFIER_BITS)
      .filter(([key]) => keys[key as keyof typeof MODIFIER_BITS])
      .reduce((bits, [, bit]) => bits + bit, 0);
    await send(
      "Input.dispatchMouseEvent",
      {
        ...NO_BUTTON,
        ...(buttons === 0 ? {} : { button: BUTTONS[button], buttons }),
        ...inSession,
        modifiers,
      },
      sessionId,
    );
  }

  /** Takes something along, unless the page wants it to stay where it is. */
  private async pickUp(
    input: PointerInput,
    { sourceId, from }: NonNullable<Outcome["cargo"]>,
    { sessionId, at }: Place,
    { send, objectGroup }: Errand,
  ): Promise<void> {
    const { node } = NodeSchema.parse(
      await send("DOM.describeNode", { objectId: sourceId }, sessionId),
    );
    const { object } = ResolvedNodeSchema.parse(
      await send("DOM.resolveNode", { backendNodeId: node.backendNodeId, objectGroup }, sessionId),
    );
    const { result } = OutcomeSchema.parse(
      await send(
        "Runtime.callFunctionOn",
        {
          objectId: object.objectId,
          functionDeclaration: beginPageDrag.toString(),
          arguments: [
            { objectId: object.objectId },
            { value: dragPoint(input, from) },
            { value: dragPoint(input, at) },
          ],
          // It outlives this piece of input.
          objectGroup: `${WORLD}-cargo`,
        },
        sessionId,
      ),
    );
    if (result.objectId) this.cargo = { sessionId, dragId: result.objectId };
  }

  private async putDown(input: PointerInput, errand: Errand): Promise<void> {
    const found = await this.deliver({ ...input, kind: "find" }, errand);
    const { cargo } = this;
    this.held = null;
    this.cargo = null;
    if (!cargo) return;
    const { dragId, sessionId } = cargo;
    const end = found
      ? callDrag(dragId, "drop", dragPoint(input, found.place.at))
      : callDrag(dragId, "cancel");
    await errand.send(...end, sessionId);
    await errand.send("Runtime.releaseObject", { objectId: dragId }, sessionId);
  }

  /**
   * Brings a piece of input to the document it belongs to, from the outermost inwards. One that has
   * no use for a key or a wheel leaves it to those around it.
   */
  private async deliver(input: PageInput, errand: Errand): Promise<Outcome | null> {
    const { send, objectGroup } = errand;
    const enter = async (frameId: string, sessionId: string | undefined) => {
      const answer = await send(
        "Page.createIsolatedWorld",
        { frameId, worldName: WORLD, grantUniveralAccess: false },
        sessionId,
      );
      return { sessionId, contextId: WorldSchema.parse(answer).executionContextId };
    };
    const tree = FrameTreeSchema.parse(await send("Page.getFrameTree", {}, errand.sessionId));
    const at = "x" in input ? { x: input.x, y: input.y } : { x: 0, y: 0 };
    let place: Place = {
      ...(await enter(tree.frameTree.frame.id, errand.sessionId)),
      at,
      inSession: at,
    };
    const around: Place[] = [];
    let eventless = false;
    for (;;) {
      // The last document to get a press has it. A release there ends it.
      if (input.kind === "press") this.held = { place, input };
      if (input.kind === "release") this.held = null;
      const [method, params] = callInput(
        place.contextId,
        "x" in input ? { ...input, ...place.at } : input,
        eventless,
      );
      const answer = await send(method, { ...params, objectGroup }, place.sessionId).catch(
        (error: unknown) => {
          if (isEndOfPage(error)) return null;
          throw error;
        },
      );
      if (answer === null) return null;
      const outcome = OutcomeSchema.parse(answer);
      const { type, value, objectId } = outcome.result;
      if (outcome.exceptionDetails) throw new Error(outcome.exceptionDetails.text);
      if (type === "string") throw new Error(String(value));
      if (type === "undefined") return { place };
      if (value === false) {
        const outer = ["wheel", "keydown", "character"].includes(input.kind) && around.pop();
        if (!outer) return { place };
        place = outer;
        eventless = true;
        continue;
      }
      const properties = PropertiesSchema.parse(
        await send("Runtime.getProperties", { objectId, ownProperties: true }, place.sessionId),
      ).result;
      const read = (name: string) => properties.find((property) => property.name === name)?.value;
      const there = { x: Number(read("x")?.value), y: Number(read("y")?.value) };
      const sourceId = read("source")?.objectId;
      if (sourceId) return { place, cargo: { sourceId, from: there } };
      const { node } = NodeSchema.parse(
        await send("DOM.describeNode", { objectId: read("frame")?.objectId }, place.sessionId),
      );
      if (!node.frameId) throw new Error("The frame at this place has no page in it");
      around.push(place);
      eventless = read("eventless")?.value === true;
      if (node.contentDocument) {
        place = { ...place, ...(await enter(node.frameId, place.sessionId)), at: there };
      } else {
        const session = await this.page.openFrame(node.frameId);
        place = { ...(await enter(node.frameId, session)), at: there, inSession: there };
      }
    }
  }
}

type Call = [method: string, params: Record<string, unknown>];

const callInput = (executionContextId: number, input: PageInput, eventless = false): Call => [
  "Runtime.callFunctionOn",
  {
    executionContextId,
    functionDeclaration: performPageInput.toString(),
    arguments: [{ value: input }, { value: eventless }],
    userGesture: isGesture(input),
  },
];

const callDrag = (dragId: string, step: keyof PageDrag, at?: DragPoint): Call => [
  "Runtime.callFunctionOn",
  {
    objectId: dragId,
    functionDeclaration: `function (at) { this.${step}(at) }`,
    arguments: [{ value: at }],
  },
];
