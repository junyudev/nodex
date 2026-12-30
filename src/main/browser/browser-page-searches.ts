import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import type {
  BrowserPageFrame,
  BrowserWebContentsLike,
} from "../platform/electron/BrowserElectronPlatform";
import { askFrame } from "./browser-page-frames";

/**
 * How long a page may take to go to a match, on top of the time that counting them takes, and how
 * long to have it there.
 */
const ANSWER_WITHIN = Duration.seconds(1);
/** A frame that is loading may not answer at all, and is not waited for. */
const FRAME_ANSWERS_WITHIN = "200 millis";

/** Which of its pages a site shows: its entry in the history, and its address up to a `#`. */
interface PagePlace {
  readonly entry: string;
  readonly address: string | undefined;
}

interface BrowserPageSearch {
  /** The request the search began with, once it has. The page can still answer the ones before it. */
  began: number;
  /** The last request the page answered. */
  answered: number;
  /** How long the page may take over a step. */
  patience: Duration.Duration;
  /** Where the page was last, once it has said so. */
  place?: PagePlace;
  /** Which match the page is at, from 1 on, and the frame that has it. */
  match: number;
  matchFrame?: BrowserPageFrame;
  heard?: () => void;
}

/**
 * The searches for words in web pages. A page searches itself, frames included, and answers with
 * `found-in-page`. `searchAgain` is told of a page that has gone to another page of its site by
 * itself, or has lost everything that was found in it.
 */
export class BrowserPageSearches {
  private readonly searches = new WeakMap<BrowserWebContentsLike, BrowserPageSearch>();
  private readonly turns = new WeakMap<BrowserWebContentsLike, Semaphore.Semaphore>();

  constructor(
    private readonly fork: (effect: Effect.Effect<void>) => void,
    private readonly searchAgain: (contents: BrowserWebContentsLike, forward: boolean) => void,
  ) {}

  /** Searches a page from its first match on, or from its last one back. */
  begin(contents: BrowserWebContentsLike, query: string, forward = true): void {
    // Chromium begins at the match the search before was at. With none after it, the page would say
    // it is at the first match without having gone there, and count wrong from then on.
    this.end(contents);
    const search: BrowserPageSearch = {
      answered: 0,
      began: Number.POSITIVE_INFINITY,
      match: 0,
      patience: ANSWER_WITHIN,
    };
    this.searches.set(contents, search);
    this.inTurn(contents, this.start(contents, search, query, forward));
  }

  /** Goes to the next match, or to the one before. Answers false for a page that is not searched. */
  step(contents: BrowserWebContentsLike, query: string, forward: boolean): boolean {
    const search = this.searches.get(contents);
    if (!search) return false;
    this.inTurn(contents, this.goOn(contents, search, query, forward));
    return true;
  }

  /** What a page found, or null when it answers something that is out of date. */
  read(contents: BrowserWebContentsLike, found: Electron.FoundInPageResult) {
    const search = this.searches.get(contents);
    if (!search || found.requestId < search.began) return null;
    search.answered = found.requestId;
    search.match = found.activeMatchOrdinal;
    search.heard?.();
    return { activeMatchOrdinal: found.activeMatchOrdinal, matchCount: found.matches };
  }

  /** Takes the highlights out of a page. */
  end(contents: BrowserWebContentsLike): void {
    this.giveUp(contents);
    contents.stopFindInPage?.("clearSelection");
  }

  /** The page that was searched has gone, and with it what it was still on its way to. */
  forget(contents: BrowserWebContentsLike): void {
    this.giveUp(contents);
    this.turns.delete(contents);
  }

  private giveUp(contents: BrowserWebContentsLike): void {
    const search = this.searches.get(contents);
    this.searches.delete(contents);
    search?.heard?.();
  }

  private isUnderWay(contents: BrowserWebContentsLike, search: BrowserPageSearch): boolean {
    return this.searches.get(contents) === search && !contents.isDestroyed();
  }

  /**
   * A page does one thing after the other, as each starts where the one before has arrived. While
   * it is still on its way to a match, that would carry it away from the next one.
   */
  private inTurn(contents: BrowserWebContentsLike, work: Effect.Effect<void>): void {
    const turn = this.turns.get(contents) ?? Semaphore.makeUnsafe(1);
    this.turns.set(contents, turn);
    this.fork(work.pipe(turn.withPermit));
  }

  private start(
    contents: BrowserWebContentsLike,
    search: BrowserPageSearch,
    query: string,
    forward: boolean,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      if (!this.isUnderWay(contents, search)) return;
      const began = contents.findInPage?.(query, { findNext: true, forward });
      if (began === undefined) return;
      search.began = began;
      const [place, [counting]] = yield* Effect.all(
        [readPlace(contents), Effect.timed(this.answerTo(contents, search, began))],
        { concurrency: "unbounded" },
      );
      search.place = place;
      // Once someone has clicked in the page, the next step has it count all matches again. In a
      // very long page that takes seconds, in which it does answer other questions.
      search.patience = Duration.sum(ANSWER_WITHIN, Duration.times(counting, 2));
      yield* this.arrive(contents, search);
    });
  }

  private goOn(
    contents: BrowserWebContentsLike,
    search: BrowserPageSearch,
    query: string,
    forward: boolean,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const place = yield* readPlace(contents);
      if (!this.isUnderWay(contents, search)) return;
      if (isAnotherPage(search.place, place)) return this.searchAgain(contents, forward);
      search.place = place ?? search.place;
      yield* passOverFrames(contents, search.matchFrame, forward);
      if (!this.isUnderWay(contents, search)) return;
      const asked = contents.findInPage?.(query, { findNext: false, forward });
      if (asked === undefined) return;
      const answer = yield* this.answerTo(contents, search, asked).pipe(
        Effect.timeoutOption(search.patience),
      );
      if (Option.isNone(answer)) {
        // Chromium goes by the matches it counted last. In a page that has lost all of them since,
        // it looks for the next one without end and never says so. The page answers everything else
        // then, and one that is busy with something of its own does so once that is done.
        yield* Effect.ignore(Effect.tryPromise(() => contents.mainFrame.executeJavaScript("0")));
        if (this.isUnderWay(contents, search) && search.answered < asked)
          return this.searchAgain(contents, forward);
      }
      yield* this.arrive(contents, search);
    });
  }

  /** Waits until a page has answered a request, or is not searched for it any more. */
  private answerTo(
    contents: BrowserWebContentsLike,
    search: BrowserPageSearch,
    request: number,
  ): Effect.Effect<void> {
    return Effect.callback((resume) => {
      search.heard = () => {
        if (search.answered >= request || !this.isUnderWay(contents, search)) resume(Effect.void);
      };
      search.heard();
    });
  }

  private arrive(contents: BrowserWebContentsLike, search: BrowserPageSearch): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      if (search.match === 0 || !this.isUnderWay(contents, search)) return;
      search.matchFrame = yield* showMatchFrame(contents);
    });
  }
}

/** A frame can go at any moment, and reading one that is gone throws. Searching goes on without. */
const withoutFramesThatAreGone = <A>(effect: Effect.Effect<A>): Effect.Effect<A | undefined> =>
  effect.pipe(Effect.catchDefect(() => Effect.succeed(undefined)));

/** Where a page is, or nothing while it does not say. */
const readPlace = (contents: BrowserWebContentsLike): Effect.Effect<PagePlace | undefined> =>
  withoutFramesThatAreGone(
    Effect.gen(function* () {
      const answer = yield* askFrame(contents.mainFrame, HISTORY_ENTRY, FRAME_ANSWERS_WITHIN);
      const entry = Option.getOrUndefined(answer);
      if (typeof entry !== "string") return undefined;
      return { entry, address: contents.getURL().split("#", 1)[0] };
    }),
  );

const HISTORY_ENTRY = "navigation.currentEntry?.key";

/**
 * A site that goes to another of its pages by itself makes an entry in the history for it. One that
 * rewrites its address while one scrolls, to name the part that is in view, keeps the entry it has,
 * and an entry for a part named after `#` has the address of the page around it.
 */
const isAnotherPage = (before: PagePlace | undefined, now: PagePlace | undefined): boolean =>
  before !== undefined &&
  now !== undefined &&
  before.entry !== now.entry &&
  before.address !== now.address;

/**
 * Answers with the frame of a page that has the match it is at: Chromium moves the focus within the
 * page there. It paints no frame of another site that is out of view, though, and only scrolls to a
 * match once it paints the frame, so such a frame is brought into view and waited for.
 */
const showMatchFrame = (contents: BrowserWebContentsLike) =>
  withoutFramesThatAreGone(
    showFocusedFrame(contents.mainFrame).pipe(
      Effect.tap((frame) => askFrame(frame, ONCE_PAINTED, ANSWER_WITHIN)),
    ),
  );

const ONCE_PAINTED = "new Promise((painted) => requestAnimationFrame(() => painted()))";

const showFocusedFrame = (frame: BrowserPageFrame): Effect.Effect<BrowserPageFrame> =>
  Effect.gen(function* () {
    if (frame.frames.length === 0) return frame;
    const answer = yield* askFrame(frame, SHOW_FOCUSED_CHILD, ANSWER_WITHIN);
    const focused = Option.getOrUndefined(answer) as FocusedChild | null | undefined;
    const child = focused ? yield* findChild(frame, focused) : undefined;
    return child ? yield* showFocusedFrame(child) : frame;
  });

interface FocusedChild {
  /** Its place on the document's list of its frames, or -1 for a frame that is not on it. */
  readonly place: number;
  readonly listed: number;
}

/** Answers which of a document's frames has the focus, or null. */
const SHOW_FOCUSED_CHILD = `(() => {
  const focusedIn = ({ activeElement }) =>
    activeElement?.shadowRoot?.activeElement ? focusedIn(activeElement.shadowRoot) : activeElement;
  const child = focusedIn(document);
  if (!child?.contentWindow) return null;
  new IntersectionObserver(([{ isIntersecting }], observer) => {
    observer.disconnect();
    if (!isIntersecting && child === focusedIn(document))
      child.scrollIntoView({ block: "center" });
  }).observe(child);
  const place = [...Array(length).keys()].findIndex((one) => window[one] === child.contentWindow);
  return { place, listed: length };
})()`;

/**
 * A document's list leaves out the frames within components, that is, in shadow trees, which the app
 * is told of as well. Once there is one, only each frame itself can say whether it is on the list.
 */
const findChild = (parent: BrowserPageFrame, { listed, place }: FocusedChild) =>
  Effect.gen(function* () {
    if (listed === parent.frames.length) return parent.frames[place];
    const places = yield* Effect.forEach(
      parent.frames,
      (frame) => askFrame(frame, PLACE_ON_LIST, FRAME_ANSWERS_WITHIN),
      { concurrency: "unbounded" },
    );
    const found = parent.frames.filter((_, at) => Option.contains(places[at]!, place));
    return found.length === 1 ? found[0] : undefined;
  });

const PLACE_ON_LIST = "[...Array(parent.length).keys()].findIndex((one) => parent[one] === window)";

/**
 * Chromium takes a step in the frame that has the keyboard. With the keyboard outside the page, as
 * in the Find bar, it takes every step in the page's first frame, or its last one on the way back,
 * and from the beginning. As a search goes on from a document's cursor, one that is past everything
 * in the frames that are done sends Chromium on to the frame of the match.
 */
const passOverFrames = (
  contents: BrowserWebContentsLike,
  matchFrame: BrowserPageFrame | undefined,
  forward: boolean,
) =>
  withoutFramesThatAreGone(
    Effect.gen(function* () {
      if (contents.focusedFrame || !matchFrame) return;
      const frames = inOrder(contents.mainFrame);
      const at = frames.indexOf(matchFrame);
      if (at < 0) return;
      yield* Effect.forEach(
        forward ? frames.slice(0, at) : frames.slice(at + 1),
        (frame) => askFrame(frame, cursorPastEverything(forward), FRAME_ANSWERS_WITHIN),
        { concurrency: "unbounded", discard: true },
      );
    }),
  );

/** The frames of a page in the order Chromium searches them. */
const inOrder = (frame: BrowserPageFrame): BrowserPageFrame[] => [
  frame,
  ...frame.frames.flatMap(inOrder),
];

const cursorPastEverything = (forward: boolean): string => `(() => {
  const cursor = getSelection();
  cursor.selectAllChildren(document.body);
  cursor.${forward ? "collapseToEnd" : "collapseToStart"}();
})()`;
