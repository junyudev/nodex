interface HeldKeys {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

export interface PointerInput extends HeldKeys, Point {
  /**
   * `find` only asks which document the pointer is in, and `move` does what comes of a move besides
   * its events. `arm` says that a button is about to go down, which the browser hears of before the
   * page does.
   */
  readonly kind: "find" | "move" | "arm" | "press" | "release";
  readonly button: number;
  readonly buttons: number;
  readonly clicks: number;
}

interface WheelInput extends HeldKeys, Point {
  readonly kind: "wheel";
  readonly deltaX: number;
  readonly deltaY: number;
}

interface KeyInput extends HeldKeys {
  /** `character` is what a key types, without the key itself. */
  readonly kind: "keydown" | "keyup" | "character";
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly location: number;
  readonly repeat: boolean;
  readonly text: string;
  /** The editing command the key stands for, where the key does not say it. */
  readonly command: string | null;
}

interface TextInput extends HeldKeys {
  readonly kind: "text";
  readonly text: string;
}

export type PageInput = PointerInput | WheelInput | KeyInput | TextInput;

/** The input goes on in the document of this frame, at this point of it. */
export interface FrameInput extends Point {
  readonly frame: Element;
  /** The page has had its events already: only what the input does by itself is left. */
  readonly eventless: boolean;
}

/** The pointer has taken hold of something at this point that it can carry away. */
export interface CarryInput extends Point {
  readonly source: Element;
}

/** A button that is held down, from its press to its release. */
interface Press extends Point {
  /** The document in this frame has the press, wherever the pointer goes. */
  readonly frame?: HTMLIFrameElement;
  target: Element;
  readonly button: number;
  /** The page wants mouse events along with the pointer's. */
  mouse?: boolean;
  /** Where the text begins that the pointer selects. */
  anchor?: CaretPosition | null;
  /** What the pointer can carry away from here. */
  source?: HTMLElement | undefined;
  /** What follows the pointer, with the value it had before. */
  slider?: { readonly input: HTMLInputElement; readonly before: string };
}

/** What a document keeps in mind from one piece of input to the next. */
interface Memory {
  press?: Press | null;
  /** What was pressed last. Keys scroll there as long as nothing has the focus. */
  pressed?: Element;
  /** The control that Space holds down. */
  space?: HTMLElement | null;
  /** A field that is typed in, what was in it before, and what the page was last told is in it. */
  edit?: {
    readonly field: HTMLInputElement;
    readonly before: string;
    readonly told?: string;
  } | null;
  /** Where it is known when a field tells the page that it changed. */
  readonly heeds: WeakSet<EventTarget>;
  /** Until then the page does not hear where the pointer goes. */
  veiledUntil?: number;
}

/** What an element edits that draws its text itself. The page learns of an edit, and nothing else happens. */
interface EditContext extends EventTarget {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  updateText(start: number, end: number, text: string): void;
  updateSelection(start: number, end: number): void;
}

/**
 * Does one piece of input in a document as it would happen for a person: the page gets the events,
 * and what the browser does by itself follows unless the page prevents it. It runs inside the
 * document, so it refers to nothing outside itself, and it acts on that document only.
 *
 * It belongs into a world of its own beside the page's scripts. There nothing that a page changed
 * about its elements gets in the way, what is kept in mind is not left in the page, and a page
 * learns nothing about what goes on into a frame.
 *
 * Returns nothing once the input was taken, `false` when nothing here has a use for it, as with a
 * wheel where nothing scrolls, the reason when it cannot be done, the frame it belongs to, or what
 * the pointer can carry from here on.
 */
export function performPageInput(
  input: PageInput,
  eventless: boolean,
): FrameInput | CarryInput | string | false | undefined {
  const memory = ((globalThis as { nodexInput?: Memory }).nodexInput ??= { heeds: new WeakSet() });
  const { altKey, ctrlKey, metaKey, shiftKey } = input;
  const common = {
    altKey,
    ctrlKey,
    metaKey,
    shiftKey,
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
  };
  /** The key asks for something rather than types. Control and Alt together type a character. */
  const isShortcut = metaKey || (ctrlKey && !altKey);

  /** An element and everything it shows in, out through shadow trees. */
  const lineage = (element: Element | null): Element[] => {
    const line: Element[] = [];
    for (let at = element; at;) {
      line.push(at);
      at =
        at.assignedSlot ??
        at.parentElement ??
        (at.getRootNode() as Partial<ShadowRoot>).host ??
        null;
    }
    return line;
  };
  const elementAt = ({ x, y }: Point): Element | null => {
    let found = document.elementFromPoint(x, y);
    for (;;) {
      const root: ShadowRoot | null | undefined = found?.shadowRoot;
      const inner = root?.elementFromPoint(x, y);
      if (!inner || inner.getRootNode() !== root) return found;
      found = inner;
    }
  };
  const focused = (): HTMLElement => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return (active ?? document.body ?? document.documentElement) as HTMLElement;
  };
  const isFrame = (element: Element | null | undefined): element is HTMLIFrameElement =>
    element?.isConnected === true && element.matches("iframe, frame");
  const contextOf = (element: Element) =>
    (element as { readonly editContext?: EditContext | null }).editContext;
  const isWritable = (element: Element): boolean =>
    element.matches(":read-write") || Boolean(contextOf(element));
  /** Where a point of this document is in a frame's own. */
  const into = (frame: HTMLIFrameElement, at?: Point, had = eventless): FrameInput => {
    const box = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    const within = (offset: number, shown: number, laidOut: number, border: number, gap: string) =>
      offset / (shown / laidOut || 1) - border - (Number.parseFloat(gap) || 0);
    const [left, top] = at ? [at.x - box.left, at.y - box.top] : [0, 0];
    return {
      frame,
      x: within(left, box.width, frame.offsetWidth, frame.clientLeft, style.paddingLeft),
      y: within(top, box.height, frame.offsetHeight, frame.clientTop, style.paddingTop),
      eventless: had,
    };
  };

  /** Scrolls the nearest thing around an element that can still go that way, by pixels or by pages. */
  const scrollFrom = (
    start: Element | null,
    left: number,
    top: number,
    unit: "pixel" | "page" = "pixel",
  ): boolean => {
    const pageOf = (height: number) => (unit === "page" ? height * 0.875 : 1);
    const scrolls = (overflow: string) => /auto|scroll|overlay/u.test(overflow);
    // The page itself scrolls as its root element says, or its body where the root says nothing.
    const { body, documentElement: root } = document;
    const said = getComputedStyle(root);
    const speaksFor = said.overflowX === "visible" && said.overflowY === "visible" ? body : root;
    for (const element of lineage(start)) {
      if (element === root || element === speaksFor) continue;
      const style = getComputedStyle(element);
      const { scrollLeft, scrollTop } = element;
      const by = {
        left: scrolls(style.overflowX) ? left : 0,
        top: scrolls(style.overflowY) ? top * pageOf(element.clientHeight) : 0,
      };
      element.scrollBy({ behavior: "instant", ...by });
      if (element.scrollLeft !== scrollLeft || element.scrollTop !== scrollTop) return true;
      const keepsX = by.left !== 0 && style.overscrollBehaviorX !== "auto";
      if (keepsX || (by.top !== 0 && style.overscrollBehaviorY !== "auto")) return true;
    }
    const view = getComputedStyle(speaksFor ?? root);
    const { scrollX, scrollY } = window;
    const by = {
      left: /hidden|clip/u.test(view.overflowX) ? 0 : left,
      top: /hidden|clip/u.test(view.overflowY) ? 0 : top * pageOf(innerHeight),
    };
    window.scrollBy({ behavior: "instant", ...by });
    if (window.scrollX !== scrollX || window.scrollY !== scrollY) return true;
    const keepsX = by.left !== 0 && said.overscrollBehaviorX !== "auto";
    return keepsX || (by.top !== 0 && said.overscrollBehaviorY !== "auto");
  };

  const point = (element: Element, type: string, at: PointerInput) => {
    const init = {
      ...common,
      button: at.button,
      buttons: at.buttons,
      clientX: at.x,
      clientY: at.y,
      screenX: at.x,
      screenY: at.y,
      detail: type.startsWith("pointer") ? 0 : at.clicks,
    };
    return element.dispatchEvent(
      /^(?:pointer|click|auxclick|contextmenu)/u.test(type)
        ? new PointerEvent(type, {
            ...init,
            isPrimary: true,
            pointerId: 1,
            pointerType: "mouse",
            pressure: at.buttons === 0 ? 0 : 0.5,
          })
        : new MouseEvent(type, init),
    );
  };
  const tell = (element: Element, ...types: string[]) => {
    for (const type of types) element.dispatchEvent(new Event(type, { bubbles: true }));
  };
  const isDisabled = (element: Element) =>
    lineage(element).some((each) =>
      each.matches("button:disabled, input:disabled, select:disabled, textarea:disabled"),
    );
  /** The nearest place for a caret, also for a pointer that has left the page. */
  const caretAt = (at: Point): CaretPosition | null => {
    const x = Math.min(Math.max(at.x, 0), innerWidth - 1);
    const y = Math.min(Math.max(at.y, 0), innerHeight - 1);
    return document.caretPositionFromPoint(x, y, {
      shadowRoots: lineage(elementAt({ x, y })).flatMap(({ shadowRoot }) => shadowRoot ?? []),
    });
  };
  const selectBetween = (from: CaretPosition, to: CaretPosition): void => {
    const field = from.offsetNode;
    const selection = getSelection();
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      if (to.offsetNode !== field) return;
      if (field.selectionStart === null) {
        // In an email or a number a script can only move the caret step by step.
        const go = (how: "move" | "extend", steps: number) => {
          for (let left = Math.abs(steps); left > 0; left--)
            selection?.modify(how, steps < 0 ? "backward" : "forward", "character");
        };
        selection?.modify("move", "backward", "lineboundary");
        go("move", from.offset);
        go("extend", to.offset - from.offset);
        return;
      }
      const ends = [from.offset, to.offset].toSorted((one, other) => one - other);
      field.setSelectionRange(ends[0]!, ends[1]!, from.offset > to.offset ? "backward" : "forward");
    } else {
      selection?.setBaseAndExtent(field, from.offset, to.offsetNode, to.offset);
    }
  };

  /** Brings the thumb of a slider to where the pointer is, as far as it goes. */
  const slide = (slider: HTMLInputElement, at: Point, isPress: boolean) => {
    const { writingMode, direction } = getComputedStyle(slider);
    const box = slider.getBoundingClientRect();
    const radius = 8;
    const [offset, length] = writingMode.startsWith("vertical")
      ? [at.y - box.top - radius, box.height - 2 * radius]
      : [at.x - box.left - radius, box.width - 2 * radius];
    const { value } = slider;
    const least = Number(slider.min || 0);
    const range = Math.max(0, Number(slider.max || 100) - least);
    const along = (share: number) => (direction === "rtl" ? 1 - share : share);
    // A press on the thumb leaves it where it is.
    if (isPress && Math.abs(offset - along((Number(value) - least) / range) * length) < radius)
      return;
    // The slider itself makes a step of it.
    slider.value = String(least + along(Math.min(Math.max(offset / length, 0), 1)) * range);
    if (slider.value !== value) tell(slider, "input");
  };

  /** The frame that a point belongs to: the one with the press, wherever the pointer goes. */
  const find = (at: Point): FrameInput | false => {
    const frame = memory.press ? memory.press.frame : elementAt(at);
    return isFrame(frame) ? into(frame, at) : false;
  };
  /** The page may have taken the element away, or put another in its place. */
  const still = (element: Element, at: Point): Element =>
    element.isConnected ? element : (elementAt(at) ?? document.documentElement);

  /**
   * Chromium learns that a button is down from a move, because a page can hold on to the pointer
   * only while one is. For the page the button is still up, so it does not hear of that move.
   */
  const arm = (at: PointerInput): FrameInput | false => {
    memory.press = null;
    const inside = find(at);
    if (inside) return inside;
    if (memory.veiledUntil === undefined) {
      const veil = (event: Event) => {
        if (event.isTrusted && performance.now() < memory.veiledUntil!)
          event.stopImmediatePropagation();
      };
      for (const kind of ["pointerrawupdate", "pointermove", "mousemove"])
        addEventListener(kind, veil, true);
    }
    // The press follows at once. If it does not come, the page hears of the pointer again anyway.
    memory.veiledUntil = performance.now() + 1_000;
    return false;
  };

  const press = (at: PointerInput): FrameInput | undefined => {
    if (memory.veiledUntil) memory.veiledUntil = 0;
    const target = elementAt(at) ?? document.documentElement;
    const { x, y, button } = at;
    if (isFrame(target)) {
      memory.press = { frame: target, target, x, y, button };
      return into(target, at);
    }
    const held: Press = { target, x, y, button };
    memory.press = held;
    memory.pressed = target;
    held.mouse = point(target, "pointerdown", at);
    const pressed = (held.target = still(target, at));
    if (!held.mouse || (!isDisabled(pressed) && !point(pressed, "mousedown", at))) return;

    const slider = pressed.matches("input[type=range]:enabled") && button === 0;
    if (slider) {
      const input = pressed as HTMLInputElement;
      held.slider = { input, before: input.value };
      input.setPointerCapture(1);
      slide(input, at, true);
    }
    // The focus goes to the nearest thing that takes it. A label passes it on, but only when clicked.
    const line = lineage(pressed) as HTMLElement[];
    const takes = (element: HTMLElement) => {
      if (element instanceof HTMLLabelElement) return false;
      element.focus({ preventScroll: true });
      const inside = element.shadowRoot;
      return focused() === element || Boolean(inside?.delegatesFocus && inside.activeElement);
    };
    if (!line.some(takes)) focused().blur();
    // A frame has the focus even when nothing in it does.
    if (window !== window.top && focused() === document.body) window.focus();
    if (button !== 0 || slider) return;

    // Text that can be edited is selected, not carried away, whatever it is a part of.
    const writes = isWritable(pressed);
    const isImage = pressed.matches("img");
    if (at.clicks < 2 && (isImage || !writes))
      held.source = line.find((element) => element.draggable);
    if (isImage || (!writes && line.some((element) => element.matches("a[href], area[href]"))))
      return;
    if (!writes && getComputedStyle(pressed).userSelect === "none") return;
    const caret = caretAt(at);
    const field = line.find((element) => element.matches("button, input, select, textarea"));
    if (!caret || (field ?? caret.offsetNode) !== caret.offsetNode) return;
    held.anchor = caret;
    const selection = getSelection();
    if (shiftKey && selection?.anchorNode && !field) {
      selection.extend(caret.offsetNode, caret.offset);
    } else {
      selectBetween(caret, caret);
    }
    if (at.clicks < 2) return;
    const unit = at.clicks === 2 ? "word" : "paragraphboundary";
    if (unit === "word") selection?.modify("move", "forward", "character");
    selection?.modify("move", "backward", unit);
    selection?.modify("extend", "forward", unit);
  };

  const move = (at: PointerInput): FrameInput | CarryInput | false => {
    // Without a button there is no press, even if nobody saw how it ended.
    if (at.buttons === 0) memory.press = null;
    const inside = find(at);
    const held = memory.press;
    if (inside || !held) return inside;
    if (held.slider) {
      slide(held.slider.input, at, false);
      return false;
    }
    const { source, x, y } = held;
    if (source) {
      if (Math.max(Math.abs(at.x - x), Math.abs(at.y - y)) < 4) return false;
      // Offered once. If the page keeps it where it is, the pointer goes on without it.
      held.source = undefined;
      return { source, x, y };
    }
    const caret = held.anchor && caretAt(at);
    if (held.anchor && caret) selectBetween(held.anchor, caret);
    return false;
  };

  const release = (at: PointerInput): FrameInput | undefined => {
    const inside = find(at);
    const held = memory.press;
    memory.press = null;
    if (inside) return inside;
    const under = elementAt(at);
    const holder = lineage(held?.target ?? null).find((element) => element.hasPointerCapture(1));
    const target = holder ?? under ?? document.documentElement;
    point(target, "pointerup", at);
    const released = still(target, at);
    if (held?.mouse !== false && !isDisabled(released)) point(released, "mouseup", at);
    if (held?.slider && held.slider.input.value !== held.slider.before)
      tell(held.slider.input, "change");
    // A click is a press and a release in one place. Outside the page there is none.
    if (!under || held?.button !== at.button || !held.target.isConnected) return;
    const pressed = lineage(held.target);
    const clicked = holder ?? lineage(released).find((element) => pressed.includes(element));
    if (!clicked || isDisabled(clicked)) return;
    if (at.button === 0) {
      point(clicked, "click", at);
      if (at.clicks === 2) point(clicked, "dblclick", at);
      return;
    }
    point(clicked, "auxclick", at);
    if (at.button === 2) point(clicked, "contextmenu", at);
  };

  /** Asks the page before an edit, as a script's own edit does not. Some pages do every edit themselves. */
  const mayEdit = (inputType: string, data: string | null, range?: AbstractRange): boolean => {
    const target = focused();
    const selection = target.isContentEditable ? getSelection() : null;
    const edited = range ?? (selection?.rangeCount ? selection.getRangeAt(0) : null);
    const targetRanges = edited ? [new StaticRange(edited)] : [];
    const init = { bubbles: true, cancelable: true, composed: true, data, inputType, targetRanges };
    return target.dispatchEvent(new InputEvent("beforeinput", init));
  };
  /** Asks in the older way too, which some pages still rely on for what is typed. */
  const mayWrite = (text: string): boolean => {
    const typed = document.createEvent("TextEvent") as TextEvent;
    typed.initTextEvent("textInput", true, true, window, text);
    return focused().dispatchEvent(typed);
  };
  /** Puts text in place of a stretch of what an element edits that draws its text itself. */
  const replaceIn = (context: EditContext, start: number, end: number, text: string): void => {
    const caret = start + text.length;
    context.updateText(start, end, text);
    context.updateSelection(caret, caret);
    const update = { updateRangeStart: start, updateRangeEnd: end, text };
    const { TextUpdateEvent } = globalThis as unknown as {
      TextUpdateEvent: new (type: string, init: object) => Event;
    };
    context.dispatchEvent(
      new TextUpdateEvent("textupdate", { ...update, selectionStart: caret, selectionEnd: caret }),
    );
  };
  /**
   * Chromium tells the page that a field changed when the focus leaves it, and when a person presses
   * Enter in it. It does not see that key, so the page hears of it from here, and only once.
   */
  const watchEdit = () => {
    const field = focused();
    if (!(field instanceof HTMLInputElement) || memory.edit?.field === field) return;
    memory.edit = { field, before: field.value };
    // The event does not leave a shadow tree.
    const root = field.getRootNode();
    const reach = root === document ? window : root;
    if (memory.heeds.has(reach)) return;
    memory.heeds.add(reach);
    const heed = (event: Event) => {
      const { edit } = memory;
      if (event.composedPath()[0] !== edit?.field) return;
      if (event.isTrusted && edit.told === edit.field.value) event.stopImmediatePropagation();
      memory.edit = null;
    };
    reach.addEventListener("change", heed, true);
  };
  const tellOfEdit = (field: HTMLInputElement) => {
    const { edit } = memory;
    if (edit?.field !== field || edit.before === field.value) return;
    tell(field, "change");
    memory.edit = { field, before: field.value, told: field.value };
  };
  const write = (text: string): undefined => {
    const field = focused();
    watchEdit();
    if (!mayEdit("insertText", text)) return;
    const context = contextOf(field);
    if (context) {
      const ends = [context.selectionStart, context.selectionEnd];
      replaceIn(context, Math.min(...ends), Math.max(...ends), text);
    } else if (mayWrite(text)) {
      document.execCommand("insertText", false, text);
    }
  };
  const erase = (backwards: boolean, unit: "character" | "word" | "lineboundary"): void => {
    const target = focused() as HTMLInputElement;
    const context = contextOf(target);
    const isRich = !context && target.isContentEditable;
    const selection = getSelection();
    const { selectionStart, selectionEnd } = context ?? target;
    const isCaret = isRich ? selection?.isCollapsed === true : selectionStart === selectionEnd;
    watchEdit();
    const extend = () =>
      isCaret && selection?.modify("extend", backwards ? "backward" : "forward", unit);
    let range: StaticRange | undefined;
    if (isRich && isCaret && selection?.anchorNode) {
      // The page learns what is to go while its selection is as it was.
      const { anchorNode, anchorOffset } = selection;
      extend();
      range = new StaticRange(selection.getRangeAt(0));
      selection.collapse(anchorNode, anchorOffset);
    }
    const what =
      !isCaret || unit === "character" ? "Content" : unit === "word" ? "Word" : "SoftLine";
    if (!mayEdit(`delete${what}${backwards ? "Backward" : "Forward"}`, null, range)) return;
    if (context) {
      if (unit === "lineboundary") return;
      const ends = [context.selectionStart, context.selectionEnd];
      let [start, end] = [Math.min(...ends), Math.max(...ends)];
      if (start === end) {
        const beside = backwards ? context.text.slice(0, start) : context.text.slice(end);
        const granularity = unit === "word" ? "word" : "grapheme";
        const pieces = [...new Intl.Segmenter(undefined, { granularity }).segment(beside)];
        if (backwards) pieces.reverse();
        // A word goes along with the space on this side of it.
        const count = unit === "word" && pieces[0]?.segment.trim() === "" ? 2 : 1;
        const { length } = pieces.slice(0, count).flatMap(({ segment }) => [...segment.split("")]);
        if (backwards) start -= length;
        else end += length;
      }
      if (start !== end) replaceIn(context, start, end, "");
      return;
    }
    if (unit !== "character") extend();
    document.execCommand(backwards ? "delete" : "forwardDelete");
  };

  /** Goes to the next stop of the Tab key. A frame has its own, so the key goes on in there. */
  const goToNextStop = (): FrameInput | false | undefined => {
    const from = focused();
    // Nothing is behind the focus when it has yet to come into this document.
    const start = from === document.body || (eventless && !isFrame(from)) ? null : from;
    const isStop = (element: Element): boolean => {
      if (element === start) return true;
      if ((element as HTMLElement).tabIndex < 0)
        return element.matches("[contenteditable]:read-write:not([tabindex])");
      if (!(element instanceof HTMLInputElement) || element.type !== "radio" || !element.name)
        return true;
      // Of several radio buttons that belong together, only the chosen one is a stop.
      const { form, name } = element;
      const chosen = (element.getRootNode() as ParentNode).querySelectorAll<HTMLInputElement>(
        "input[type=radio]:checked",
      );
      return ![...chosen].some(
        (radio) => radio !== element && radio.name === name && radio.form === form,
      );
    };
    const stopsIn = (node: ParentNode): Element[] => {
      const slotted = node instanceof HTMLSlotElement ? node.assignedElements() : [];
      const inner = (node as Partial<Element>).shadowRoot ?? node;
      return (slotted.length > 0 ? slotted : [...inner.children]).flatMap((element) => [
        ...(isStop(element) ? [element] : []),
        ...stopsIn(element),
      ]);
    };
    const order = (element: Element) =>
      (element as HTMLElement).tabIndex > 0
        ? (element as HTMLElement).tabIndex
        : Number.MAX_SAFE_INTEGER;
    const stops = stopsIn(document).sort((one, other) => order(one) - order(other));
    if (shiftKey) stops.reverse();
    for (const stop of stops.slice(start ? stops.indexOf(start) + 1 : 0) as HTMLElement[]) {
      let came = false;
      const arrive = () => (came = true);
      stop.addEventListener("focus", arrive);
      stop.focus();
      stop.removeEventListener("focus", arrive);
      // What is hidden, disabled or behind an open dialog does not take the focus. A stop that passes
      // it on at once has had it.
      if (!came && focused() !== stop) continue;
      if (isFrame(stop)) return into(stop, undefined, true);
      if (stop instanceof HTMLInputElement && stop.matches(":read-write")) stop.select();
      return;
    }
    // Past the last stop the focus leaves the page.
    if (window.top === window) focused().blur();
    return false;
  };

  /** What a key does by itself where the focus is. */
  const act = ({ key, text, command }: KeyInput): FrameInput | false | undefined => {
    const target = focused();
    const writes = isWritable(target);
    const shortcuts: Record<string, string> = {
      a: "selectAll",
      b: "bold",
      i: "italic",
      u: "underline",
      y: "redo",
      z: shiftKey ? "redo" : "undo",
    };
    const edits: Record<string, string> = {
      bold: "formatBold",
      italic: "formatItalic",
      underline: "formatUnderline",
      redo: "historyRedo",
      undo: "historyUndo",
    };
    const name = command ?? (isShortcut ? shortcuts[key.toLowerCase()] : null) ?? "";
    if (name === "selectAll") {
      if (contextOf(target)) getSelection()?.selectAllChildren(target);
      else document.execCommand(name);
      return;
    }
    const inputType = edits[name];
    if (inputType) {
      if (contextOf(target)) mayEdit(inputType, null);
      else if (document.queryCommandEnabled(name) && mayEdit(inputType, null))
        document.execCommand(name);
      return;
    }

    const isInput = target instanceof HTMLInputElement;
    const buttons = ["submit", "button", "reset", "image", "file", "color"];
    const isButton =
      target.matches("button, summary") || (isInput && buttons.includes(target.type));
    if (key === "Enter" && isShortcut) return;
    if (key === "Enter" || command === "insertParagraph") {
      if (writes && !isInput) {
        const isRich = target.isContentEditable && target.contentEditable !== "plaintext-only";
        const context = contextOf(target);
        const command = (isRich || context) && !shiftKey ? "insertParagraph" : "insertLineBreak";
        if (mayEdit(command, null) && !context && mayWrite("\n")) document.execCommand(command);
      } else if (isButton || target.matches("a[href], area[href]")) {
        target.click();
      } else if (isInput) {
        if (writes && !mayEdit("insertLineBreak", null)) return;
        tellOfEdit(target);
        const controls = [...(target.form?.elements ?? [])] as HTMLInputElement[];
        const button = controls.find(({ type }) => type === "submit");
        const isText = ({ localName, type }: HTMLInputElement) =>
          localName === "input" &&
          !["hidden", "checkbox", "radio", "range", ...buttons].includes(type);
        if (button) button.click();
        else if (controls.filter(isText).length < 2) target.form?.requestSubmit();
      }
      return;
    }
    if (command === "insertTab" && writes) return write("\t");
    if (key === "Tab" && !isShortcut && !altKey) return goToNextStop();
    if (key === "Escape") {
      const popover = [...document.querySelectorAll<HTMLElement>("[popover]:popover-open")]
        .filter((element) => element.popover !== "manual")
        .at(-1);
      if (popover) popover.hidePopover();
      else [...document.querySelectorAll<HTMLDialogElement>("dialog:modal")].at(-1)?.requestClose();
      return;
    }
    if (writes && text && !isShortcut) return write(text);
    if (key === " " && (isButton || target.matches("input[type=checkbox], input[type=radio]"))) {
      memory.space = target;
      return;
    }

    const sideways = key === "ArrowLeft" || key === "ArrowRight";
    const upright = key === "ArrowUp" || key === "ArrowDown";
    const ends = key === "Home" || key === "End";
    const backwards = ["ArrowUp", "ArrowLeft", "Home", "PageUp", "Backspace"].includes(key);
    if (isInput && (target.type === "range" ? sideways || upright || ends : upright)) {
      if (target.type === "range" || target.type === "number") {
        const { value } = target;
        const more = ends ? !backwards : key === "ArrowUp" || key === "ArrowRight";
        const steps = ends ? 1e9 : 1;
        if (more) target.stepUp(steps);
        else target.stepDown(steps);
        if (target.value !== value) tell(target, "input", "change");
        return;
      }
    }
    if (isInput && target.type === "radio" && (sideways || upright)) {
      const { form, name } = target;
      const group = [
        ...(target.getRootNode() as ParentNode).querySelectorAll<HTMLInputElement>(
          "input[type=radio]:enabled",
        ),
      ].filter((radio) => radio === target || (name && radio.name === name && radio.form === form));
      const next = group.at((group.indexOf(target) + (backwards ? -1 : 1)) % group.length)!;
      next.focus();
      next.click();
      return;
    }
    if (target instanceof HTMLSelectElement && !target.multiple && (sideways || upright || ends)) {
      const { selectedIndex } = target;
      const choices = [...target.options].filter((option) => !option.matches(":disabled"));
      const at = choices.findIndex(({ index }) => index === selectedIndex);
      const next = ends ? (backwards ? 0 : choices.length - 1) : at + (backwards ? -1 : 1);
      const choice = choices[Math.max(0, next)];
      if (!choice || choice.index === selectedIndex) return;
      target.selectedIndex = choice.index;
      tell(target, "input", "change");
      return;
    }
    if (key === "Backspace" || key === "Delete") {
      if (writes)
        erase(backwards, metaKey ? "lineboundary" : altKey || ctrlKey ? "word" : "character");
      return;
    }
    // A field that cannot be changed has a caret all the same.
    const hasCaret = writes || typeof (target as HTMLInputElement).selectionStart === "number";
    if (hasCaret && (sideways || upright || ends)) {
      const [near, word, far] = sideways
        ? (["character", "word", "lineboundary"] as const)
        : upright
          ? (["line", "paragraph", "documentboundary"] as const)
          : (["lineboundary", "documentboundary", "documentboundary"] as const);
      getSelection()?.modify(
        shiftKey ? "extend" : "move",
        sideways
          ? (key.slice(5).toLowerCase() as "left" | "right")
          : backwards
            ? "backward"
            : "forward",
        metaKey ? far : altKey || ctrlKey ? word : near,
      );
      return;
    }
    const pages = key === "PageUp" || key === "PageDown" || text === " ";
    const step = sideways || upright ? 40 : ends ? 1e9 : pages ? 1 : 0;
    if (step === 0) return;
    const by = backwards || (text === " " && shiftKey) ? -step : step;
    const unit = pages ? "page" : "pixel";
    const start = target === document.body && memory.pressed?.isConnected ? memory.pressed : target;
    return scrollFrom(start, sideways ? by : 0, sideways ? 0 : by, unit) ? undefined : false;
  };

  const pressKey = (key: KeyInput): FrameInput | false | undefined => {
    const target = focused();
    if (eventless) return act(key);
    if (isFrame(target)) return into(target);
    const send = (type: string, keyCode: number): boolean =>
      focused().dispatchEvent(
        new KeyboardEvent(type, {
          ...common,
          key: key.key,
          code: key.code,
          keyCode,
          charCode: type === "keypress" ? keyCode : 0,
          location: key.location,
          repeat: key.repeat,
        }),
      );
    const goesOn = key.kind === "character" || send(key.kind, key.keyCode);
    if (key.kind === "keyup") {
      const held = memory.space;
      if (key.key !== " ") return;
      memory.space = null;
      if (goesOn && held === target) held.click();
      return;
    }
    const character = key.key === "Enter" ? 13 : key.text.codePointAt(0);
    const isTyped = character !== undefined && !isShortcut;
    if (!goesOn || (isTyped && !send("keypress", character))) return;
    return act(key);
  };

  try {
    switch (input.kind) {
      case "find":
        return find(input);
      case "move":
        return move(input);
      case "arm":
        return arm(input);
      case "press":
        return press(input);
      case "release":
        return release(input);
      case "wheel": {
        const target = elementAt(input);
        const { x: clientX, y: clientY, deltaX, deltaY } = input;
        if (!eventless) {
          if (isFrame(target)) return into(target, input);
          const wheel = new WheelEvent("wheel", { ...common, clientX, clientY, deltaX, deltaY });
          if (target && !target.dispatchEvent(wheel)) return;
        }
        return scrollFrom(target, deltaX, deltaY) ? undefined : false;
      }
      case "text": {
        const target = focused();
        if (isFrame(target)) return into(target);
        if (!isWritable(target)) return "No text field has the focus";
        return write(input.text);
      }
      default:
        return pressKey(input);
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
