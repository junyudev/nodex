import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import type {
  BrowserPageFrame,
  BrowserWebContentsLike,
} from "../platform/electron/BrowserElectronPlatform";
import {
  FOCUSED_ELEMENT,
  awaitKeyboardAt,
  keepFieldBy,
  keyboardArrival,
  takeKeyboardTo,
  type KeyboardPlace,
} from "../guests/guest-keyboard";
import { onGuestPress } from "../guests/guest-press";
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
  /** The last request the page answered. The first one that a page gets is 0. */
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

/** A page that is searched, as long as it shows the same document. */
interface SearchedPage {
  readonly contents: BrowserWebContentsLike;
  /**
   * A page does one thing after the other, as each starts where the one before has arrived. While
   * it is still on its way to a match, that would carry it away from the next one.
   */
  readonly turn: Semaphore.Semaphore;
  search?: BrowserPageSearch;
  /** Where someone was before the page was searched. */
  left?: KeyboardPlace;
  /** Someone has gone somewhere in the page by themselves since they last asked for anything. */
  isElsewhere: boolean;
  readonly stopHearing: () => void;
  /** The frames that have been passed over, and have a cursor from it. */
  readonly passed: Set<BrowserPageFrame>;
}

export interface BrowserPageSearchOptions {
  /** Searches from the first match on, or from the last one back. */
  readonly forward?: boolean;
  /** Nobody has asked for it now, so whoever is in the page stays where they are. */
  readonly byItself?: boolean;
}

/**
 * The searches for words in web pages. A page searches itself, frames included, and answers with
 * `found-in-page`. `searchAgain` is told of a page that has gone to another page of its site by
 * itself, or has lost everything that was found in it.
 */
export class BrowserPageSearches {
  private readonly pages = new WeakMap<BrowserWebContentsLike, SearchedPage>();

  constructor(
    private readonly fork: (effect: Effect.Effect<void>) => void,
    private readonly searchAgain: (contents: BrowserWebContentsLike, forward: boolean) => void,
  ) {}

  begin(
    contents: BrowserWebContentsLike,
    query: string,
    options: BrowserPageSearchOptions = {},
  ): void {
    const page = this.pages.get(contents) ?? this.enter(contents);
    this.giveUp(page);
    page.isElsewhere = false;
    page.search = {
      answered: -1,
      began: Number.POSITIVE_INFINITY,
      match: 0,
      patience: ANSWER_WITHIN,
    };
    this.inTurn(page, this.start(page, page.search, query, options));
  }

  /** Goes to the next match, or to the one before. Answers false for a page that is not searched. */
  step(contents: BrowserWebContentsLike, query: string, forward: boolean): boolean {
    const page = this.pages.get(contents);
    if (!page?.search) return false;
    page.isElsewhere = false;
    this.inTurn(page, this.goOn(page, page.search, query, forward));
    return true;
  }

  /** What a page found, or null when it answers something that is out of date. */
  read(contents: BrowserWebContentsLike, found: Electron.FoundInPageResult) {
    const search = this.pages.get(contents)?.search;
    if (!search || found.requestId < search.began) return null;
    search.answered = found.requestId;
    search.match = found.activeMatchOrdinal;
    search.heard?.();
    return { activeMatchOrdinal: found.activeMatchOrdinal, matchCount: found.matches };
  }

  /**
   * Takes the highlights out of a page. Someone can go on at the match, which is selected then.
   * Otherwise the page is as it was before it was searched.
   */
  end(contents: BrowserWebContentsLike, atMatch: boolean): void {
    const page = this.pages.get(contents);
    if (!page?.search) return;
    const staysAtMatch = atMatch && page.search.match > 0;
    this.giveUp(page);
    page.isElsewhere = false;
    contents.stopFindInPage?.(atMatch ? "keepSelection" : "clearSelection");
    // Chromium has put a link that was found in focus. In a frame it loses that as soon as the
    // window hands the page the keyboard, so nothing may reach the frame before this does.
    if (staysAtMatch) this.fork(Effect.asVoid(keepMatch(page)));
    this.inTurn(
      page,
      Effect.map(staysAtMatch ? stayAtMatch(page) : goBack(page), () => {
        page.left = undefined;
      }),
    );
  }

  /** The page that was searched has gone, and with it what it was still on its way to. */
  forget(contents: BrowserWebContentsLike): void {
    const page = this.pages.get(contents);
    if (!page) return;
    this.giveUp(page);
    page.stopHearing();
    this.pages.delete(contents);
  }

  private enter(contents: BrowserWebContentsLike): SearchedPage {
    const page: SearchedPage = {
      contents,
      isElsewhere: false,
      passed: new Set(),
      stopHearing: onGuestPress(contents, () => {
        page.isElsewhere = true;
        page.left = undefined;
      }),
      turn: Semaphore.makeUnsafe(1),
    };
    this.pages.set(contents, page);
    return page;
  }

  private giveUp(page: SearchedPage): void {
    const { search } = page;
    page.search = undefined;
    search?.heard?.();
  }

  private isUnderWay(page: SearchedPage, search: BrowserPageSearch): boolean {
    return page.search === search && !page.contents.isDestroyed();
  }

  private inTurn(page: SearchedPage, work: Effect.Effect<void>): void {
    this.fork(work.pipe(page.turn.withPermit));
  }

  private start(
    page: SearchedPage,
    search: BrowserPageSearch,
    query: string,
    { byItself = false, forward = true }: BrowserPageSearchOptions,
  ): Effect.Effect<void> {
    const { contents } = page;
    return Effect.gen({ self: this }, function* () {
      if (!this.isUnderWay(page, search)) return;
      const stays = byItself && Boolean(contents.focusedFrame);
      yield* takeCursorsBack(page);
      yield* leaveField(page, { forTop: true });
      if (this.isUnderWay(page, search)) {
        // Chromium begins at the match the search before was at. With none after it, the page would
        // say it is at the first match without having gone there, and count wrong from then on.
        contents.stopFindInPage?.("clearSelection");
        search.began = contents.findInPage?.(query, { findNext: true, forward }) ?? search.began;
        const [place, [counting]] = yield* Effect.all(
          [readPlace(contents), Effect.timed(this.answerTo(page, search, search.began))],
          { concurrency: "unbounded" },
        );
        search.place = place;
        // Someone may have changed the page by the next step, which then counts all matches again.
        // In a very long page that takes seconds, in which it does answer other questions.
        search.patience = Duration.sum(ANSWER_WITHIN, Duration.times(counting, 2));
      }
      yield* this.arrive(page, search, stays);
    });
  }

  private goOn(
    page: SearchedPage,
    search: BrowserPageSearch,
    query: string,
    forward: boolean,
  ): Effect.Effect<void> {
    const { contents } = page;
    return Effect.gen({ self: this }, function* () {
      const place = yield* readPlace(contents);
      if (!this.isUnderWay(page, search)) return;
      if (isAnotherPage(search.place, place)) return this.searchAgain(contents, forward);
      search.place = place ?? search.place;
      yield* leaveField(page, { forTop: false });
      yield* passOverFrames(page, search.matchFrame, forward);
      if (!this.isUnderWay(page, search)) return;
      const asked = contents.findInPage?.(query, { findNext: false, forward });
      if (asked === undefined) return;
      const answer = yield* this.answerTo(page, search, asked).pipe(
        Effect.timeoutOption(search.patience),
      );
      if (Option.isNone(answer)) {
        // Chromium goes by the matches it counted last. In a page that has lost all of them since,
        // it looks for the next one without end and never says so. The page answers everything else
        // then, and one that is busy with something of its own does so once that is done.
        yield* Effect.ignore(Effect.tryPromise(() => contents.mainFrame.executeJavaScript("0")));
        if (this.isUnderWay(page, search) && search.answered < asked)
          return this.searchAgain(contents, forward);
      }
      yield* this.arrive(page, search);
    });
  }

  /** Waits until a page has answered a request, or is not searched for it any more. */
  private answerTo(
    page: SearchedPage,
    search: BrowserPageSearch,
    request: number,
  ): Effect.Effect<void> {
    return Effect.callback((resume) => {
      search.heard = () => {
        if (search.answered >= request || !this.isUnderWay(page, search)) resume(Effect.void);
      };
      search.heard();
    });
  }

  private arrive(
    page: SearchedPage,
    search: BrowserPageSearch,
    stays = false,
  ): Effect.Effect<void> {
    return withoutFramesThatAreGone(
      Effect.gen({ self: this }, function* () {
        if (search.match === 0) return yield* goBack(page);
        if (!this.isUnderWay(page, search)) return;
        const matchFrame = yield* showMatchFrame(page.contents);
        search.matchFrame = matchFrame;
        if (stays) yield* goBack(page);
        else awaitKeyboardAt(page.contents, { frameId: matchFrame.frameTreeNodeId });
        yield* askFrame(matchFrame, ONCE_PAINTED, ANSWER_WITHIN);
      }),
    );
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
 * match once it paints the frame, so such a frame is brought into view.
 */
const showMatchFrame = (contents: BrowserWebContentsLike) =>
  followFocus(contents.mainFrame, SHOW_FOCUSED_CHILD, ANSWER_WITHIN).pipe(
    Effect.map(({ frame }) => frame),
  );

/** The page is at the match then. */
const ONCE_PAINTED = "new Promise((painted) => requestAnimationFrame(() => painted()))";

/** Follows the focus of a page down to the frame that has it. Each document runs the script. */
const followFocus = (
  frame: BrowserPageFrame,
  script: string,
  within: Duration.Input,
): Effect.Effect<{ readonly frame: BrowserPageFrame; readonly answer: unknown }> =>
  Effect.gen(function* () {
    const answer = Option.getOrUndefined(yield* askFrame(frame, script, within));
    const child =
      typeof answer === "object" && answer
        ? yield* findChild(frame, answer as FocusedChild)
        : undefined;
    return child ? yield* followFocus(child, script, within) : { frame, answer };
  });

interface FocusedChild {
  /** Its place on the document's list of its frames, or -1 for a frame that is not on it. */
  readonly place: number;
  readonly listed: number;
}

/** Answers which of a document's frames has the focus, or what the document itself does then. */
const focusedChild = (doWithFrame: string, orElse: string) => `(() => {
  const focused = ${FOCUSED_ELEMENT};
  if (!focused?.contentWindow) {
    ${orElse}
  }
  ${doWithFrame}
  const place = [...Array(length).keys()].findIndex((one) => window[one] === focused.contentWindow);
  return { place, listed: length };
})()`;

const SHOW_FOCUSED_CHILD = focusedChild(
  `new IntersectionObserver(([{ isIntersecting }], observer) => {
    observer.disconnect();
    if (!isIntersecting && focused === ${FOCUSED_ELEMENT})
      focused.scrollIntoView({ block: "center" });
  }).observe(focused);`,
  "return null;",
);

/**
 * A document's list leaves out the frames within components, that is, in shadow trees, which the app
 * is told of as well. Once there is one, only each frame itself can say whether it is on the list.
 */
const findChild = (parent: BrowserPageFrame, { listed, place }: FocusedChild) =>
  Effect.gen(function* () {
    if (listed === parent.frames.length) return parent.frames[place];
    const places = yield* askEach(parent.frames, PLACE_ON_LIST);
    const found = parent.frames.filter((_, at) => Option.contains(places[at]!, place));
    return found.length === 1 ? found[0] : undefined;
  });

const PLACE_ON_LIST = "[...Array(parent.length).keys()].findIndex((one) => parent[one] === window)";

/**
 * Takes the focus of a page from where someone is in it, for which the frame there keeps the place.
 * A search would begin at the cursor otherwise, and not at the first match. And a document with a
 * field in focus goes on naming that one while a match in one of its frames has the focus.
 */
const leaveField = (page: SearchedPage, { forTop }: { readonly forTop: boolean }) =>
  withoutFramesThatAreGone(
    Effect.gen(function* () {
      // The window may only just have given the page the keyboard back, if only for a moment.
      yield* Effect.promise(() => keyboardArrival(page.contents));
      const { frame, answer: wasThere } = yield* followFocus(
        page.contents.mainFrame,
        leave({ isFirst: !page.left, forTop }),
        ANSWER_WITHIN,
      );
      if (!page.isElsewhere && (wasThere === true || !page.left))
        page.left = { frameId: frame.frameTreeNodeId, keptBy: "search" };
    }),
  );

const leave = ({ isFirst, forTop }: { readonly isFirst: boolean; readonly forTop: boolean }) =>
  focusedChild(
    "",
    `const cursor = getSelection();
    const isThere = cursor.rangeCount > 0 || (!!focused && focused !== document.body);
    if (isThere || ${isFirst}) ${keepFieldBy("search")};
    focused?.blur();
    cursor.removeAllRanges();
    if (${forTop}) top.focus();
    return isThere;`,
  );

const HAS_SELECTED = "!!String(getSelection())";

/** Chromium has selected the match, in the only frame that has anything selected then. */
const keepMatch = ({ contents }: SearchedPage) =>
  withoutFramesThatAreGone(
    Effect.suspend(() =>
      askEach(inOrder(contents.mainFrame), `if (${HAS_SELECTED}) ${keepFieldBy("search")};`),
    ),
  );

/** Someone goes on at the match. */
const stayAtMatch = (page: SearchedPage) =>
  withoutFramesThatAreGone(
    Effect.gen(function* () {
      yield* takeCursorsBack(page);
      // The first to say so is the one. Others may be busy or loading, and are not waited for.
      const hasMatch = (frame: BrowserPageFrame) =>
        askFrame(frame, HAS_SELECTED, ANSWER_WITHIN).pipe(
          Effect.filterOrFail((answer) => Option.contains(answer, true)),
          Effect.as(frame),
        );
      const matchFrame = yield* Effect.option(
        Effect.raceAll(inOrder(page.contents.mainFrame).map(hasMatch)),
      );
      if (Option.isSome(matchFrame))
        yield* goTo(page, { frameId: matchFrame.value.frameTreeNodeId, keptBy: "search" });
    }),
  );

/** Has everything in a page as it was before it was searched. */
const goBack = (page: SearchedPage) =>
  withoutFramesThatAreGone(
    Effect.gen(function* () {
      yield* takeCursorsBack(page);
      if (page.left) yield* goTo(page, page.left);
    }),
  );

const goTo = ({ contents, isElsewhere }: SearchedPage, place: KeyboardPlace) =>
  isElsewhere ? Effect.void : Effect.promise(() => takeKeyboardTo(contents, place));

/**
 * Chromium takes a step in the frame that has the keyboard. With the keyboard outside the page, as
 * in the Find bar, it takes every step in the page's first frame, or its last one on the way back,
 * and from the beginning. As a search goes on from a document's cursor, one that is past everything
 * in the frames that are done sends Chromium on to the frame of the match.
 */
const passOverFrames = (
  page: SearchedPage,
  matchFrame: BrowserPageFrame | undefined,
  forward: boolean,
) =>
  withoutFramesThatAreGone(
    Effect.gen(function* () {
      const { contents, passed } = page;
      if (!matchFrame) return;
      if (contents.focusedFrame) return yield* goTo(page, { frameId: matchFrame.frameTreeNodeId });
      const frames = inOrder(contents.mainFrame);
      const at = frames.indexOf(matchFrame);
      if (at < 0) return;
      const passing = forward ? frames.slice(0, at) : frames.slice(at + 1);
      for (const frame of passing) passed.add(frame);
      yield* askEach(passing, cursorPastEverything(forward));
    }),
  );

/** The next search would begin at a cursor that is past everything. */
const takeCursorsBack = ({ passed }: SearchedPage) =>
  Effect.suspend(() => {
    const frames = [...passed];
    passed.clear();
    return askEach(frames, TAKE_CURSOR_BACK);
  });

const askEach = (frames: readonly BrowserPageFrame[], script: string) =>
  Effect.forEach(frames, (frame) => askFrame(frame, script, FRAME_ANSWERS_WITHIN), {
    concurrency: "unbounded",
  });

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

const TAKE_CURSOR_BACK = `(() => {
  const cursor = getSelection();
  if (cursor.isCollapsed && cursor.anchorNode === document.body) cursor.removeAllRanges();
})()`;
