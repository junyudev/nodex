import { findBrowserPage, findBrowserPagePlace } from "@/lib/browser-page-place";
import {
  canReceiveWorkbenchFocus,
  readWorkbenchFocusTrail,
  returnWorkbenchFocus,
} from "@/lib/workbench-focus-landing";
import { dialogAround, findSurfaceInFocus, type FocusableSurface } from "@/lib/surface-in-focus";
import { registerContentSearchNavigation } from "./content-search-keyboard";
import { useIntl } from "@/lib/i18n";
import type { WorkbenchChatSearchRequest } from "@/lib/workbench-surface-reveal";
import type { PageSearchReveal } from "@/lib/page-search-reveal";
import type { ChatSearchReveal } from "@/lib/chat-search-reveal";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  makeBrowserSidebarTabKey,
  type BrowserSidebarCommand,
  type BrowserSidebarCommandResult,
  type BrowserSidebarFindState,
  type BrowserSidebarTabIdentity,
} from "../../../shared/browser-sidebar";
import {
  CONTENT_SEARCH_DEBOUNCE_MS,
  CONTENT_SEARCH_INPUT_ID,
  CONTENT_SEARCH_LOCAL_MATCH_LIMIT,
  buildContentSearchResultLabel,
  canNavigateContentSearchMatches,
  cycleContentSearchDomain,
  normalizeContentSearchQuery,
  offerContentSearchDomains,
  readSingleLineSelectionText,
  resolveContentSearchDomain,
  type ContentSearchDomain,
  type ContentSearchLabelInput,
  type ContentSearchLocalDomain,
  type ContentSearchLocalMatch,
  type ContentSearchLocalResult,
  type ContentSearchOpenOptions,
} from "./content-search-model";

export type {
  ContentSearchDomain,
  ContentSearchLocalDomain,
  ContentSearchLocalMatch,
  ContentSearchLocalResult,
} from "./content-search-model";

export interface ContentSearchLocalSource extends FocusableSurface {
  domain: ContentSearchLocalDomain;
  contextId: string;
  readyForChatReveal?: boolean;
  /** Content changes invalidate results without making editor transactions own Find state. */
  subscribe?: (listener: () => void) => () => void;
  replace?: { current: (text: string) => void; all: (text: string) => void };
  search: (
    query: string,
    limit: number,
    options?: { signal: AbortSignal; reveal?: ChatSearchReveal; pageReveal?: PageSearchReveal },
  ) => Promise<ContentSearchLocalResult> | ContentSearchLocalResult;
  ensureVisible?: (
    match: ContentSearchLocalMatch,
    options: { signal: AbortSignal },
  ) => Promise<void> | void;
  /** Publish retained identities before navigation; DOM maintenance never starts another search. */
  publishResult?: (result: ContentSearchLocalResult, activeMatchId: string) => void;
  /**
   * Marks the active match. `reveal: false` follows a `subscribe` refresh: the person is working
   * in the surface, so Find keeps its view, focus and selection where they are.
   */
  activate: (
    match: ContentSearchLocalMatch,
    query: string,
    options?: { signal: AbortSignal; reveal?: boolean },
  ) => Promise<void> | void;
  /** Leaving Find from its bar returns focus to the surface at the active match. */
  returnFocus?: () => void;
  clear: () => void;
}

export interface ContentSearchBrowserTarget extends BrowserSidebarTabIdentity {
  /** Whether the page can be asked yet. Outside the window, its tab may still be unknown. */
  readonly ready: boolean;
  readonly command: (command: BrowserSidebarCommand) => Promise<BrowserSidebarCommandResult>;
}

function browserTargetIdentity(target: ContentSearchBrowserTarget): BrowserSidebarTabIdentity {
  return {
    browserConversationId: target.browserConversationId,
    browserViewScopeId: target.browserViewScopeId,
    browserTabId: target.browserTabId,
  };
}

const isInFindBar = (element: Element | null | undefined): boolean =>
  element?.closest("[data-content-search-surface]") != null;

interface SearchableSurface extends FocusableSurface {
  readonly domain: ContentSearchDomain;
  readonly contextId: string;
}

/** A Browser page that can be searched, and what it last said it found. */
interface SearchablePage extends SearchableSurface {
  readonly target: ContentSearchBrowserTarget;
  readonly found: BrowserSidebarFindState | null;
}

/** The surface that was asked for, or another one that stands in for it. */
const chooseSurface = <Surface extends SearchableSurface>(
  surfaces: readonly Surface[],
  contextId: string | undefined,
): Surface | undefined =>
  surfaces.findLast((surface) => surface.contextId === contextId) ?? surfaces.at(-1);

interface ContentSearchState {
  open: boolean;
  domain: ContentSearchDomain;
  queryByDomain: Record<ContentSearchDomain, string>;
  activeIndexByDomain: Record<ContentSearchLocalDomain, number>;
  resultByDomain: Record<ContentSearchLocalDomain, ContentSearchLocalResult | null>;
  loadingDomain: ContentSearchLocalDomain | null;
  /** Which of a domain's surfaces is searched, such as one of two chats beside each other. */
  contextIdByDomain: Partial<Record<ContentSearchDomain, string>>;
  pageReveal: PageSearchReveal | null;
  chatTarget: { readonly sessionId: string; readonly target: ChatSearchReveal } | null;
  /** Counts Find intents; only these move the view to the active match. */
  revealIntent: number;
  /** Counts what asked for the Find field; the field takes the keyboard once for each. */
  fieldIntent: number;
}

export interface ContentSearchController {
  state: ContentSearchState;
  offeredDomains: readonly ContentSearchDomain[];
  /** The dialog that shows what is searched, where the Find bar has to be as well. */
  findHost: () => HTMLElement | null;
  canReplace: boolean;
  replaceCurrent: (text: string) => void;
  replaceAll: (text: string) => void;
  resultLabel: string;
  navigationDisabled: boolean;
  requestOpen: (request?: ContentSearchOpenOptions) => void;
  close: (options?: { returnFocus?: boolean }) => void;
  setDomain: (domain: ContentSearchDomain) => void;
  setQuery: (query: string) => void;
  /** Goes to another match. A Browser page that had none looks for one again. */
  step: (direction: "next" | "previous") => void;
  registerLocalSource: (source: ContentSearchLocalSource) => () => void;
  registerBrowserTarget: (target: ContentSearchBrowserTarget) => () => void;
  reportBrowserFindState: (
    target: ContentSearchBrowserTarget,
    found: BrowserSidebarFindState,
  ) => void;
}

const EMPTY_LOCAL_RESULTS: Record<ContentSearchLocalDomain, ContentSearchLocalResult | null> = {
  page: null,
  conversation: null,
  diff: null,
};

const EMPTY_ACTIVE_INDEX: Record<ContentSearchLocalDomain, number> = {
  page: 0,
  conversation: 0,
  diff: 0,
};

const EMPTY_QUERY_BY_DOMAIN: Record<ContentSearchDomain, string> = {
  page: "",
  conversation: "",
  diff: "",
  browser: "",
};

const ContentSearchContext = createContext<ContentSearchController | null>(null);

/** How a chat's Find source is known; a request to reveal a message names its chat by it. */
export const chatFindContextId = (threadId: string): string => `conversation:${threadId}`;

/** Resolves true once the match is active; a reveal also brings it into view first. */
async function activateLocalMatch(
  source: ContentSearchLocalSource,
  result: ContentSearchLocalResult,
  match: ContentSearchLocalMatch,
  signal: AbortSignal,
  reveal: boolean,
): Promise<boolean> {
  try {
    source.publishResult?.(result, match.id);
    if (reveal) await source.ensureVisible?.(match, { signal });
    if (signal.aborted) return false;
    await source.activate(match, result.query, { signal, reveal });
    return !signal.aborted;
  } catch {
    if (!signal.aborted) source.clear();
    return false;
  }
}

function isLocalDomain(domain: ContentSearchDomain): domain is ContentSearchLocalDomain {
  return domain !== "browser";
}

/** A Find render or pending operation can outlive the surface that registered it. */
function createLocalSourceLease(initial: ContentSearchLocalSource) {
  let current: ContentSearchLocalSource | null = initial;
  const source: ContentSearchLocalSource = {
    domain: initial.domain,
    contextId: initial.contextId,
    readyForChatReveal: initial.readyForChatReveal,
    root: () => current?.root() ?? null,
    subscribe: initial.subscribe
      ? (listener) => current?.subscribe?.(listener) ?? (() => {})
      : undefined,
    replace: initial.replace
      ? {
          current: (text) => current?.replace?.current(text),
          all: (text) => current?.replace?.all(text),
        }
      : undefined,
    search: (query, limit, options) =>
      current?.search(query, limit, options) ?? {
        query,
        matches: [],
        totalMatches: 0,
        capped: false,
      },
    ensureVisible: (match, options) => current?.ensureVisible?.(match, options),
    publishResult: (result, matchId) => current?.publishResult?.(result, matchId),
    activate: (match, query, options) => current?.activate(match, query, options),
    returnFocus: () => current?.returnFocus?.(),
    clear: () => current?.clear(),
  };
  return {
    source,
    release() {
      const previous = current;
      current = null;
      previous?.clear();
    },
  };
}

interface ContentSearchRequests {
  chatReveal?: WorkbenchChatSearchRequest;
  chatSessionId?: string | null;
}

const ContentSearchRequestsContext = createContext<Dispatch<
  SetStateAction<ContentSearchRequests>
> | null>(null);

/** Workbench navigation sends its intents to the window's Find owner. */
export function ContentSearchWorkbenchRequests({
  chatReveal,
  chatSessionId,
}: ContentSearchRequests) {
  const setRequests = useContext(ContentSearchRequestsContext);
  useEffect(() => {
    setRequests?.({ chatReveal, chatSessionId });
  }, [setRequests, chatReveal, chatSessionId]);
  useEffect(() => () => setRequests?.({}), [setRequests]);
  return null;
}

type OpenContentSearch = ContentSearchController["requestOpen"];

const OpenContentSearchContext = createContext<OpenContentSearch>(() => undefined);

/** Opens the window's Find without following its state. */
export function useOpenContentSearch(): OpenContentSearch {
  return useContext(OpenContentSearchContext);
}

export function ContentSearchProvider({
  children,
  chatReveal: suppliedChatReveal,
  chatSessionId: suppliedChatSessionId,
}: {
  children: ReactNode;
} & ContentSearchRequests) {
  const [requests, setRequests] = useState<ContentSearchRequests>({});
  const chatReveal = suppliedChatReveal ?? requests.chatReveal;
  const chatSessionId = suppliedChatSessionId ?? requests.chatSessionId ?? null;
  const intl = useIntl();
  const sourcesRef = useRef(new Set<ContentSearchLocalSource>());
  const pagesRef = useRef<readonly SearchablePage[]>([]);
  const searchSequenceRef = useRef(0);
  const activeEnsureAbortRef = useRef<AbortController | null>(null);
  /** What had the keyboard when Find opened, and behind it what an open overlay had taken it from. */
  const openedFromRef = useRef<readonly HTMLElement[]>([]);
  const searchedPageRef = useRef<ContentSearchBrowserTarget | null>(null);
  const lastChatRevealIdRef = useRef<string | null>(null);
  const lastDomainRef = useRef<ContentSearchDomain>("conversation");
  const searchedSourceRef = useRef<ContentSearchLocalSource | undefined>(undefined);
  const revealedIntentRef = useRef(0);
  /** Tracks closing synchronously so effects from an earlier commit cannot revive a match. */
  const openRef = useRef(false);
  const [sources, setSources] = useState<readonly ContentSearchLocalSource[]>([]);
  const [pages, setPages] = useState<readonly SearchablePage[]>([]);
  const [state, setState] = useState<ContentSearchState>({
    open: false,
    domain: "conversation",
    queryByDomain: EMPTY_QUERY_BY_DOMAIN,
    activeIndexByDomain: EMPTY_ACTIVE_INDEX,
    resultByDomain: EMPTY_LOCAL_RESULTS,
    loadingDomain: null,
    contextIdByDomain: {},
    pageReveal: null,
    chatTarget: null,
    revealIntent: 0,
    fieldIntent: 0,
  });

  const [sourceRevision, setSourceRevision] = useState(0);
  const searchableDomains = useMemo(
    () => new Set<ContentSearchDomain>([...sources, ...pages].map(({ domain }) => domain)),
    [sources, pages],
  );
  const offeredDomains = useMemo(
    () => offerContentSearchDomains(searchableDomains),
    [searchableDomains],
  );

  const clearDomain = useCallback((domain: ContentSearchDomain) => {
    if (!isLocalDomain(domain)) return;
    for (const source of sourcesRef.current) {
      if (source.domain === domain) source.clear();
    }
  }, []);

  const requestOpen = useCallback((request: ContentSearchOpenOptions = {}) => {
    // The palette or menu that asks for Find has the keyboard only while it is open, so what it
    // opened over counts as well.
    const focused = readWorkbenchFocusTrail();
    const fromFind = isInFindBar(focused[0]);
    if (!fromFind) openedFromRef.current = focused;
    const surfaces: SearchableSurface[] = [...sourcesRef.current, ...pagesRef.current];
    const searchable = new Set(surfaces.map(({ domain }) => domain));
    const inFocus = fromFind ? undefined : findSurfaceInFocus(surfaces, focused);
    const wanted = request.preferredDomain ?? inFocus?.domain;
    const contextId =
      request.contextId ?? (inFocus?.domain === wanted ? inFocus?.contextId : undefined);
    const seed = request.query ?? readSingleLineSelectionText(window.getSelection?.()?.toString());
    const decideDomain = (current: ContentSearchDomain) => {
      if (wanted || !fromFind) return resolveContentSearchDomain(wanted, current, searchable);
      // Find in a dialog searches what the dialog shows, and nothing behind it.
      const cycles = focused[0]?.id === CONTENT_SEARCH_INPUT_ID && !dialogAround(focused[0]);
      return cycles ? cycleContentSearchDomain(current, searchable) : current;
    };
    setState((current) => {
      const domain = decideDomain(current.domain);
      return {
        ...current,
        open: true,
        domain,
        contextIdByDomain: contextId
          ? { ...current.contextIdByDomain, [domain]: contextId }
          : current.contextIdByDomain,
        pageReveal: request.pageReveal ?? null,
        chatTarget: null,
        fieldIntent: current.fieldIntent + 1,
        queryByDomain:
          seed === null ? current.queryByDomain : { ...current.queryByDomain, [domain]: seed },
      };
    });
  }, []);

  const close = useCallback((options?: { returnFocus?: boolean }) => {
    openRef.current = false;
    activeEnsureAbortRef.current?.abort();
    activeEnsureAbortRef.current = null;
    if (options?.returnFocus) {
      const page = searchedPageRef.current;
      searchedSourceRef.current?.returnFocus?.();
      // Nothing was searched, or it has no use for the keyboard: back to where it was before Find.
      if (isInFindBar(document.activeElement))
        returnWorkbenchFocus(
          [page && findBrowserPage(document, page), ...openedFromRef.current].find(
            canReceiveWorkbenchFocus,
          ) ?? null,
        );
    }
    openedFromRef.current = [];
    for (const source of sourcesRef.current.values()) {
      source.clear();
    }
    setState((current) => ({
      ...current,
      open: false,
      loadingDomain: null,
      chatTarget: null,
      pageReveal: null,
    }));
  }, []);

  const setDomain = useCallback((domain: ContentSearchDomain) => {
    if (domain === "browser" && pagesRef.current.length === 0) return;
    setState((current) => ({
      ...current,
      domain,
      chatTarget: null,
      pageReveal: null,
      fieldIntent: current.fieldIntent + 1,
    }));
  }, []);

  const setQuery = useCallback(
    (query: string) => {
      const domain = state.domain;
      if (isLocalDomain(domain)) {
        activeEnsureAbortRef.current?.abort();
        clearDomain(domain);
      }

      setState((current) => {
        if (!isLocalDomain(current.domain)) {
          return {
            ...current,
            queryByDomain: {
              ...current.queryByDomain,
              [current.domain]: query,
            },
          };
        }

        const normalizedQuery = normalizeContentSearchQuery(query);
        return {
          ...current,
          queryByDomain: {
            ...current.queryByDomain,
            [current.domain]: query,
          },
          loadingDomain: normalizedQuery ? current.domain : null,
          chatTarget: null,
          pageReveal: null,
          activeIndexByDomain: {
            ...current.activeIndexByDomain,
            [current.domain]: 0,
          },
          resultByDomain: {
            ...current.resultByDomain,
            [current.domain]: normalizedQuery
              ? {
                  query: normalizedQuery,
                  matches: [],
                  totalMatches: 0,
                  capped: false,
                }
              : null,
          },
        };
      });
    },
    [clearDomain, state.domain],
  );

  const stepLocal = useCallback((domain: ContentSearchLocalDomain, delta: -1 | 1) => {
    setState((current) => {
      const storedMatches = current.resultByDomain[domain]?.matches.length ?? 0;
      if (storedMatches <= 0 || current.loadingDomain === domain) return current;
      const currentIndex = current.activeIndexByDomain[domain] ?? 0;
      const nextIndex =
        currentIndex < 0
          ? delta === 1
            ? 0
            : storedMatches - 1
          : (currentIndex + delta + storedMatches) % storedMatches;
      return {
        ...current,
        revealIntent: current.revealIntent + 1,
        activeIndexByDomain: {
          ...current.activeIndexByDomain,
          [domain]: nextIndex,
        },
      };
    });
  }, []);

  const registerLocalSource = useCallback((input: ContentSearchLocalSource) => {
    const { source, release } = createLocalSourceLease(input);
    const { contextId } = source;
    sourcesRef.current.add(source);
    setSources([...sourcesRef.current]);
    return () => {
      if (!sourcesRef.current.delete(source)) return;
      release();
      if (searchedSourceRef.current === source) {
        searchedSourceRef.current = undefined;
        activeEnsureAbortRef.current?.abort();
      }
      setSources([...sourcesRef.current]);
      setState((current) =>
        current.pageReveal && current.contextIdByDomain.page === contextId
          ? { ...current, pageReveal: null }
          : current,
      );
    };
  }, []);

  const changePages = useCallback(
    (change: (pages: readonly SearchablePage[]) => readonly SearchablePage[]) => {
      pagesRef.current = change(pagesRef.current);
      setPages(pagesRef.current);
    },
    [],
  );

  const registerBrowserTarget = useCallback(
    (target: ContentSearchBrowserTarget) => {
      const page: SearchablePage = {
        domain: "browser",
        contextId: makeBrowserSidebarTabKey(target),
        root: () => findBrowserPagePlace(document, target),
        target,
        found: null,
      };
      changePages((offered) => [...offered, page]);
      return () => changePages((offered) => offered.filter((one) => one.target !== target));
    },
    [changePages],
  );

  const reportBrowserFindState = useCallback(
    (target: ContentSearchBrowserTarget, found: BrowserSidebarFindState) =>
      changePages((offered) =>
        offered.map((page) => (page.target === target ? { ...page, found } : page)),
      ),
    [changePages],
  );

  useEffect(() => {
    const previousDomain = lastDomainRef.current;
    if (previousDomain !== state.domain) {
      clearDomain(previousDomain);
    }
    lastDomainRef.current = state.domain;
  }, [clearDomain, state.domain]);

  if (state.domain === "browser" && pages.length === 0) {
    setState({
      ...state,
      domain: resolveContentSearchDomain(undefined, state.domain, searchableDomains),
    });
  }

  useEffect(() => {
    if (!chatReveal || !chatSessionId || chatReveal.operationId === lastChatRevealIdRef.current)
      return;
    lastChatRevealIdRef.current = chatReveal.operationId;
    activeEnsureAbortRef.current?.abort();
    setState((current) => ({
      ...current,
      open: true,
      domain: "conversation",
      queryByDomain: { ...current.queryByDomain, conversation: chatReveal.target.text },
      resultByDomain: { ...current.resultByDomain, conversation: null },
      activeIndexByDomain: { ...current.activeIndexByDomain, conversation: 0 },
      loadingDomain: "conversation",
      contextIdByDomain: {
        ...current.contextIdByDomain,
        conversation: chatFindContextId(chatReveal.target.threadId),
      },
      chatTarget: { sessionId: chatSessionId, target: chatReveal.target },
      fieldIntent: current.fieldIntent + 1,
    }));
    chatReveal.consume();
  }, [chatReveal, chatSessionId]);

  if (state.chatTarget && state.chatTarget.sessionId !== chatSessionId)
    setState({ ...state, chatTarget: null });

  const query = normalizeContentSearchQuery(state.queryByDomain[state.domain]);

  // A page searches by itself: it is asked once for each query, and told when the search is over.
  const page = chooseSurface(pages, state.contextIdByDomain.browser);
  const searchedPage =
    state.open && state.domain === "browser" && query && page?.target.ready ? page.target : null;
  useEffect(() => {
    if (!searchedPage) return;
    const page = browserTargetIdentity(searchedPage);
    void searchedPage.command({ type: "set-find-query", ...page, query });
  }, [searchedPage, query]);
  useEffect(() => {
    if (!searchedPage) return;
    const page = browserTargetIdentity(searchedPage);
    // Someone who closes Find goes on at the match, and one who searches for something else does not.
    return () =>
      void searchedPage.command({ type: "close-find", ...page, atMatch: !openRef.current });
  }, [searchedPage]);

  const chatTarget = state.domain === "conversation" ? state.chatTarget : null;
  const reveal = chatTarget?.target;
  const candidates = sources.filter((candidate) => candidate.domain === state.domain);
  const contextId = state.contextIdByDomain[state.domain];
  // A reveal waits for its own chat, for which no other can stand in.
  const source = reveal
    ? candidates.findLast(
        (candidate) => candidate.contextId === contextId && candidate.readyForChatReveal,
      )
    : chooseSurface(candidates, contextId);
  const [localSearchInput, setLocalSearchInput] = useState({
    domain: state.domain,
    open: state.open,
    query,
    source,
    chatTarget,
    pageReveal: state.pageReveal,
    sourceRevision,
  });
  const searchIntentChanged =
    localSearchInput.domain !== state.domain ||
    localSearchInput.open !== state.open ||
    localSearchInput.query !== query ||
    localSearchInput.source !== source ||
    localSearchInput.chatTarget !== chatTarget ||
    localSearchInput.pageReveal !== state.pageReveal;
  if (searchIntentChanged || localSearchInput.sourceRevision !== sourceRevision) {
    const nextInput = {
      domain: state.domain,
      open: state.open,
      query,
      source,
      chatTarget,
      pageReveal: state.pageReveal,
      sourceRevision,
    };
    setLocalSearchInput(nextInput);
    const { domain, open } = nextInput;
    // A content refresh keeps the current result and view until the new one arrives.
    if (open && isLocalDomain(domain) && searchIntentChanged) {
      setState((current) => ({
        ...current,
        revealIntent: current.revealIntent + 1,
        loadingDomain:
          (source || reveal) && query
            ? domain
            : current.loadingDomain === domain
              ? null
              : current.loadingDomain,
        resultByDomain:
          source && query
            ? current.resultByDomain
            : {
                ...current.resultByDomain,
                [domain]: query ? { query, matches: [], totalMatches: 0, capped: false } : null,
              },
      }));
    }
  }
  useEffect(() => {
    const { domain, open, source, query, chatTarget, pageReveal } = localSearchInput;
    const reveal = chatTarget?.target;
    if (!open || !isLocalDomain(domain)) return;
    const sequence = searchSequenceRef.current + 1;
    searchSequenceRef.current = sequence;
    if (!source || !query) {
      source?.clear();
      return;
    }

    const controller = new AbortController();
    const timerId = window.setTimeout(() => {
      void Promise.resolve(
        source.search(query, CONTENT_SEARCH_LOCAL_MATCH_LIMIT, {
          signal: controller.signal,
          ...(reveal ? { reveal } : {}),
          ...(pageReveal ? { pageReveal } : {}),
        }),
      )
        .then((result) => {
          if (controller.signal.aborted || searchSequenceRef.current !== sequence) return;
          setState((current) => {
            const activeIndex =
              result.preferredMatchId === undefined
                ? Math.max(
                    0,
                    Math.min(current.activeIndexByDomain[domain] ?? 0, result.matches.length - 1),
                  )
                : result.matches.findIndex((match) => match.id === result.preferredMatchId);
            return {
              ...current,
              loadingDomain: current.loadingDomain === domain ? null : current.loadingDomain,
              resultByDomain: {
                ...current.resultByDomain,
                [domain]: result,
              },
              activeIndexByDomain: {
                ...current.activeIndexByDomain,
                [domain]: activeIndex,
              },
            };
          });
        })
        .catch(() => {
          if (controller.signal.aborted || searchSequenceRef.current !== sequence) return;
          setState((current) => ({
            ...current,
            loadingDomain: current.loadingDomain === domain ? null : current.loadingDomain,
            resultByDomain: {
              ...current.resultByDomain,
              [domain]: { query, matches: [], totalMatches: 0, capped: false },
            },
          }));
        });
    }, CONTENT_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timerId);
      controller.abort();
    };
  }, [localSearchInput]);

  useLayoutEffect(() => {
    openRef.current = state.open;
    searchedSourceRef.current = state.open && query ? source : undefined;
    searchedPageRef.current = searchedPage;
  }, [state.open, query, source, searchedPage]);

  useEffect(() => {
    if (!state.open || !openRef.current || !isLocalDomain(state.domain)) return;
    const domain = state.domain;
    const result = state.resultByDomain[domain];
    const liveQuery = normalizeContentSearchQuery(state.queryByDomain[domain]);
    const activeIndex = state.activeIndexByDomain[domain] ?? 0;
    const match = result?.matches[activeIndex] ?? null;
    if (!source || !result || result.query !== liveQuery || state.loadingDomain === domain) {
      source?.clear();
      return;
    }
    const intent = state.revealIntent;
    if (match?.contextId !== source.contextId || !match) {
      revealedIntentRef.current = intent;
      source.clear();
      return;
    }
    const reveal = intent !== revealedIntentRef.current;
    activeEnsureAbortRef.current?.abort();
    const controller = new AbortController();
    activeEnsureAbortRef.current = controller;

    void activateLocalMatch(source, result, match, controller.signal, reveal).then((settled) => {
      if (settled) revealedIntentRef.current = intent;
    });
    return () => {
      controller.abort();
      if (activeEnsureAbortRef.current === controller) {
        activeEnsureAbortRef.current = null;
      }
    };
  }, [
    state.activeIndexByDomain,
    state.domain,
    state.loadingDomain,
    state.open,
    state.queryByDomain,
    state.resultByDomain,
    state.revealIntent,
    source,
  ]);

  useEffect(() => {
    if (!state.open || !query) return;
    return source?.subscribe?.(() => setSourceRevision((revision) => revision + 1));
  }, [source, state.open, query]);

  useEffect(() => () => source?.clear(), [source]);

  const findHost = useCallback(() => dialogAround(source?.root() ?? null), [source]);
  const replaceCurrent = useCallback((text: string) => source?.replace?.current(text), [source]);
  const replaceAll = useCallback((text: string) => source?.replace?.all(text), [source]);

  const labelInput: ContentSearchLabelInput = {
    domain: state.domain,
    query: state.queryByDomain[state.domain],
    loading: isLocalDomain(state.domain) && state.loadingDomain === state.domain,
    activeIndex: isLocalDomain(state.domain) ? state.activeIndexByDomain[state.domain] : 0,
    localResult: isLocalDomain(state.domain) ? state.resultByDomain[state.domain] : null,
    browserFindState: page?.found,
  };
  const resultLabel = buildContentSearchResultLabel(labelInput, intl);
  const navigationDisabled = !canNavigateContentSearchMatches(labelInput);

  const step = useCallback(
    (direction: "next" | "previous") => {
      if (isLocalDomain(state.domain)) stepLocal(state.domain, direction === "next" ? 1 : -1);
      else if (searchedPage)
        void searchedPage.command({
          type: `find-${direction}`,
          ...browserTargetIdentity(searchedPage),
        });
    },
    [searchedPage, state.domain, stepLocal],
  );

  useEffect(
    () =>
      registerContentSearchNavigation((direction) => {
        if (state.open) step(direction);
        return state.open;
      }),
    [state.open, step],
  );

  const controller = useMemo<ContentSearchController>(
    () => ({
      state,
      offeredDomains,
      findHost,
      canReplace: Boolean(source?.replace),
      replaceCurrent,
      replaceAll,
      resultLabel,
      navigationDisabled,
      requestOpen,
      close,
      setDomain,
      setQuery,
      step,
      registerLocalSource,
      registerBrowserTarget,
      reportBrowserFindState,
    }),
    [
      close,
      findHost,
      step,
      offeredDomains,
      source,
      replaceCurrent,
      replaceAll,
      navigationDisabled,
      registerBrowserTarget,
      registerLocalSource,
      reportBrowserFindState,
      requestOpen,
      resultLabel,
      setDomain,
      setQuery,
      state,
    ],
  );

  return (
    <ContentSearchRequestsContext.Provider value={setRequests}>
      <OpenContentSearchContext.Provider value={requestOpen}>
        <ContentSearchContext.Provider value={controller}>{children}</ContentSearchContext.Provider>
      </OpenContentSearchContext.Provider>
    </ContentSearchRequestsContext.Provider>
  );
}

export function useContentSearch(): ContentSearchController {
  const context = useContext(ContentSearchContext);
  if (!context) {
    throw new Error("useContentSearch must be used inside ContentSearchProvider");
  }
  return context;
}

export function useContentSearchOptional(): ContentSearchController | null {
  return useContext(ContentSearchContext);
}

export function useRegisterContentSearchSource(source: ContentSearchLocalSource | null): void {
  const context = useContentSearchOptional();
  const registerLocalSource = context?.registerLocalSource;
  useEffect(() => {
    if (!registerLocalSource || !source) return undefined;
    return registerLocalSource(source);
  }, [registerLocalSource, source]);
}

/**
 * Offers a Browser page to Find. What the page found comes beside the target instead of inside it,
 * because another target is another page to search, and a page's answer must not ask it again.
 */
export function useRegisterContentSearchBrowserTarget(
  target: ContentSearchBrowserTarget | null,
  findState: BrowserSidebarFindState,
): void {
  const context = useContentSearchOptional();
  const registerBrowserTarget = context?.registerBrowserTarget;
  const reportBrowserFindState = context?.reportBrowserFindState;
  useEffect(() => {
    if (!registerBrowserTarget || !target) return undefined;
    return registerBrowserTarget(target);
  }, [registerBrowserTarget, target]);
  useEffect(() => {
    if (target) reportBrowserFindState?.(target, findState);
  }, [reportBrowserFindState, target, findState]);
}
