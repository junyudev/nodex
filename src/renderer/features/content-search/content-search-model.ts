import type { PageSearchReveal } from "@/lib/page-search-reveal";
import { getIntl } from "@/lib/i18n";
import type { BrowserSidebarFindState } from "../../../shared/browser-sidebar";

export const CONTENT_SEARCH_INPUT_ID = "content-search-input";
export const CONTENT_SEARCH_DEBOUNCE_MS = 150;
export const CONTENT_SEARCH_LOCAL_MATCH_LIMIT = 250;

export type ContentSearchDomain = "conversation" | "diff" | "browser" | "page";
export type ContentSearchLocalDomain = Exclude<ContentSearchDomain, "browser">;

export interface ContentSearchOpenOptions {
  preferredDomain?: ContentSearchDomain;
  contextId?: string;
  query?: string;
  pageReveal?: PageSearchReveal;
}

export interface ContentSearchLocalMatch {
  id: string;
  domain: ContentSearchLocalDomain;
  contextId: string;
  ordinal: number;
  label?: string;
  meta?: unknown;
}

export interface ContentSearchLocalResult {
  query: string;
  matches: ContentSearchLocalMatch[];
  totalMatches: number;
  capped: boolean;
  /** A coordinate reveal has already placed the viewport when the item has no mark. */
  preferredMatchId?: string | null;
}

export interface ContentSearchLabelInput {
  domain: ContentSearchDomain;
  query: string;
  loading: boolean;
  activeIndex: number;
  localResult?: ContentSearchLocalResult | null;
  browserFindState?: BrowserSidebarFindState | null;
}

export function normalizeContentSearchQuery(query: string): string {
  return query.trim();
}

export function readSingleLineSelectionText(text: string | null | undefined): string | null {
  const normalized = (text ?? "").trim();
  if (!normalized) return null;
  if (/[\r\n]/.test(normalized)) return null;
  return normalized;
}

/** What the bar offers to search. A Browser page and a Page are on offer only while one shows. */
export function offerContentSearchDomains(
  searchable: ReadonlySet<ContentSearchDomain>,
): readonly ContentSearchDomain[] {
  const inOrder = ["conversation", "diff", "browser", "page"] as const;
  return inOrder.filter(
    (domain) => domain === "conversation" || domain === "diff" || searchable.has(domain),
  );
}

export function cycleContentSearchDomain(
  current: ContentSearchDomain,
  searchable: ReadonlySet<ContentSearchDomain>,
): ContentSearchDomain {
  const offered = offerContentSearchDomains(searchable);
  return offered[(offered.indexOf(current) + 1) % offered.length] ?? current;
}

/**
 * The domain Find opens in: the one asked for, or that of the surface in focus. Without either, a
 * Browser page comes first, then the domain searched last, then any that has something to search.
 */
export function resolveContentSearchDomain(
  wanted: ContentSearchDomain | undefined,
  current: ContentSearchDomain,
  searchable: ReadonlySet<ContentSearchDomain>,
): ContentSearchDomain {
  if (wanted && (wanted !== "browser" || searchable.has("browser"))) return wanted;
  const inOrder = ["browser", current, "page", "conversation", "diff"] as const;
  return (
    inOrder.find((domain) => searchable.has(domain)) ??
    (current === "browser" ? "conversation" : current)
  );
}

interface FoundMatches {
  /** How many of them the bar can step through. */
  readonly reachable: number;
  readonly total: number;
  readonly active: number;
  readonly capped: boolean;
}

/** What was found for the words in the field, or null while the search for them is on. */
function readFoundMatches(input: ContentSearchLabelInput): FoundMatches | null {
  if (input.domain !== "browser") {
    if (input.loading) return null;
    const total = input.localResult?.totalMatches ?? 0;
    return {
      reachable: input.localResult?.matches.length ?? 0,
      total,
      active: Math.min(input.activeIndex + 1, total),
      capped: input.localResult?.capped ?? false,
    };
  }
  // A page searches by itself, and what it found for earlier words says nothing about these.
  const found = input.browserFindState;
  if (found?.query !== normalizeContentSearchQuery(input.query) || found.matchCount === null)
    return null;
  return {
    reachable: found.matchCount,
    total: found.matchCount,
    active: found.activeMatchOrdinal ?? 1,
    capped: false,
  };
}

export function buildContentSearchResultLabel(
  input: ContentSearchLabelInput,
  intl = getIntl(),
): string {
  if (!normalizeContentSearchQuery(input.query)) return "";
  const found = readFoundMatches(input);
  if (!found)
    return intl.formatMessage({
      id: "contentSearch.contentSearchModel.searching",
      defaultMessage: "Searching…",
    });
  if (found.total <= 0)
    return intl.formatMessage({
      id: "contentSearch.contentSearchModel.noResults",
      defaultMessage: "No results",
    });
  const total = intl.formatNumber(found.total, { useGrouping: false });
  return intl.formatMessage(
    {
      id: "contentSearch.contentSearchModel.results",
      defaultMessage: "{active} / {total} results",
    },
    { active: found.active, total: found.capped ? `${total}+` : total },
  );
}

export function canNavigateContentSearchMatches(input: ContentSearchLabelInput): boolean {
  if (!normalizeContentSearchQuery(input.query)) return false;
  return (readFoundMatches(input)?.reachable ?? 0) > 0;
}
