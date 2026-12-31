import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  CloseIcon,
  ContentSearchDiffIcon,
  SettingsSearchIcon,
  ChatIcon,
  GlobeIcon,
  ActivitySpinnerIcon,
  UpArrowIcon,
  ReplaceIcon,
  FileIcon,
} from "@/components/shared/icons";
import { cn } from "@/lib/utils";
import { CONTENT_SEARCH_INPUT_ID, type ContentSearchDomain } from "./content-search-model";
import { useContentSearch, type ContentSearchController } from "./content-search-context";

const DOMAIN_BUTTON_CLASS =
  "-m-0.5 flex size-6 items-center justify-center rounded-full text-token-description-foreground transition-colors hover:bg-token-foreground/5 disabled:cursor-default disabled:opacity-40";
const ACTIVE_DOMAIN_BUTTON_CLASS =
  "bg-token-foreground/8 text-token-foreground hover:bg-token-foreground/10";
const NAV_BUTTON_CLASS =
  "flex size-6 items-center justify-center rounded-full text-token-description-foreground transition-colors hover:bg-token-foreground/5 disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent";
const NAV_ROW_BASE_CLASS =
  "col-[1/4] row-[2] flex items-center justify-between overflow-hidden border-token-border px-4 text-sm text-token-description-foreground transition-[max-height,opacity,padding,transform,border-width] duration-200 ease-out";
const NAV_ROW_VISIBLE_CLASS = "max-h-9 translate-y-0 border-t py-2 opacity-100";
const NAV_ROW_HIDDEN_CLASS = "pointer-events-none max-h-0 -translate-y-2 border-t-0 py-0 opacity-0";

interface ContentSearchBarProps {
  fieldRef: RefObject<HTMLInputElement | null>;
  domain: ContentSearchDomain;
  query: string;
  /** What else can be searched here, in the order it is offered. */
  domains: readonly ContentSearchDomain[];
  canReplace: boolean;
  onReplaceCurrent: (text: string) => void;
  onReplaceAll: (text: string) => void;
  loading: boolean;
  resultLabel: string;
  navigationDisabled: boolean;
  onDomainChange: (domain: ContentSearchDomain) => void;
  onQueryChange: (query: string) => void;
  onClose: () => void;
  onStep: (direction: "next" | "previous") => void;
}

const DOMAIN_ICONS: Record<ContentSearchDomain, ReactNode> = {
  conversation: <ChatIcon className="size-4" />,
  diff: <ContentSearchDiffIcon className="size-4" />,
  browser: <GlobeIcon className="size-4" />,
  page: <FileIcon className="size-4" />,
};

function getDomainLabel(domain: ContentSearchDomain, intl: IntlShape): string {
  if (domain === "conversation")
    return intl.formatMessage({
      id: "contentSearch.contentSearchSurface.searchChat",
      defaultMessage: "Search chat",
    });
  if (domain === "diff")
    return intl.formatMessage({
      id: "contentSearch.contentSearchSurface.searchDiffs",
      defaultMessage: "Search diffs",
    });
  if (domain === "browser")
    return intl.formatMessage({
      id: "contentSearch.contentSearchSurface.searchBrowser",
      defaultMessage: "Search browser page",
    });
  return intl.formatMessage({
    id: "contentSearch.contentSearchSurface.searchPage",
    defaultMessage: "Search Page",
  });
}

function getPlaceholder(domain: ContentSearchDomain, intl: IntlShape = getIntl()): string {
  if (domain === "conversation")
    return intl.formatMessage({
      id: "contentSearch.contentSearchSurface.chatPlaceholder",
      defaultMessage: "Search chat…",
    });
  if (domain === "page")
    return intl.formatMessage({
      id: "contentSearch.contentSearchSurface.pagePlaceholder",
      defaultMessage: "Search Page…",
    });
  if (domain === "diff")
    return intl.formatMessage({
      id: "contentSearch.contentSearchSurface.diffPlaceholder",
      defaultMessage: "Search diff…",
    });
  return intl.formatMessage({
    id: "contentSearch.contentSearchSurface.browserPlaceholder",
    defaultMessage: "Find in page",
  });
}

function hasDialogOverlay(): boolean {
  return (
    typeof document !== "undefined" &&
    Boolean(document.querySelector(".codex-dialog-overlay, [data-slot='codex-dialog-overlay']"))
  );
}

function subscribeDialogOverlays(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined") return () => undefined;
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

function ContentSearchBar({
  fieldRef,
  domain,
  query,
  domains,
  canReplace,
  onReplaceCurrent,
  onReplaceAll,
  loading,
  resultLabel,
  navigationDisabled,
  onDomainChange,
  onQueryChange,
  onClose,
  onStep,
}: ContentSearchBarProps) {
  const intl = useIntl();
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replacement, setReplacement] = useState("");
  const navRowVisible =
    query.trim().length > 0 || loading || resultLabel.length > 0 || (canReplace && replaceOpen);

  return (
    <div
      data-content-search-surface="true"
      className="pointer-events-none fixed top-[calc(var(--app-shell-application-menu-height,0px)*var(--codex-window-zoom,1)+8px)] z-[55] flex justify-end"
      style={{ right: "calc(16px + var(--safe-area-right, 0px))" }}
    >
      <div
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            onStep(event.shiftKey ? "previous" : "next");
            return;
          }
          if (event.key !== "Escape") return;
          event.preventDefault();
          onClose();
        }}
        className="no-drag pointer-events-auto grid w-[340px] max-w-[70vw] grid-cols-[minmax(0,1fr)_auto_auto] overflow-hidden rounded-[20px] border-[0.5px] border-token-border bg-token-side-bar-background shadow-[0px_8px_16px_-4px_rgba(0,0,0,0.12)]"
      >
        <div className="col-[1/2] row-[1] flex h-[44px] min-w-0 items-center gap-2 pl-4">
          <SettingsSearchIcon className="size-4 text-token-input-placeholder-foreground" />
          <input
            ref={fieldRef}
            id={CONTENT_SEARCH_INPUT_ID}
            aria-label={domain === "page" ? getDomainLabel(domain, intl) : undefined}
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            placeholder={getPlaceholder(domain, intl)}
            className="h-6 min-w-0 flex-1 bg-transparent text-base leading-6 text-token-foreground outline-none placeholder:text-token-input-placeholder-foreground"
          />
        </div>

        <div className="col-[2/3] row-[1] flex h-[44px] items-center gap-1 text-token-description-foreground">
          {domains.map((offered) => (
            <button
              key={offered}
              type="button"
              aria-label={getDomainLabel(offered, intl)}
              className={cn(DOMAIN_BUTTON_CLASS, offered === domain && ACTIVE_DOMAIN_BUTTON_CLASS)}
              onClick={() => onDomainChange(offered)}
            >
              {DOMAIN_ICONS[offered]}
            </button>
          ))}
        </div>

        <div className="col-[3/4] row-[1] flex h-[44px] items-center pr-4">
          <div aria-hidden="true" className="mr-2 ml-2 h-4 w-px bg-token-border" />
          <button
            type="button"
            aria-label={intl.formatMessage({
              id: "contentSearch.contentSearchSurface.close",
              defaultMessage: "Close find",
            })}
            className="flex size-6 items-center justify-center rounded-full text-token-description-foreground transition-colors hover:bg-token-foreground/5 hover:text-token-foreground"
            onClick={onClose}
          >
            <CloseIcon className="size-4" />
          </button>
        </div>

        <div
          className={cn(
            NAV_ROW_BASE_CLASS,
            navRowVisible ? NAV_ROW_VISIBLE_CLASS : NAV_ROW_HIDDEN_CLASS,
          )}
        >
          <div className="flex items-center gap-1">
            {canReplace ? (
              <button
                type="button"
                className={NAV_BUTTON_CLASS}
                aria-label={intl.formatMessage({
                  id: "contentSearch.contentSearchSurface.showReplace",
                  defaultMessage: "Show replace controls",
                })}
                tabIndex={navRowVisible ? 0 : -1}
                aria-expanded={replaceOpen}
                onClick={() => setReplaceOpen((open) => !open)}
              >
                <ReplaceIcon className="size-4" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={intl.formatMessage({
                id: "contentSearch.contentSearchSurface.previous",
                defaultMessage: "Previous match",
              })}
              className={NAV_BUTTON_CLASS}
              disabled={navigationDisabled}
              onClick={() => onStep("previous")}
            >
              <UpArrowIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-label={intl.formatMessage({
                id: "contentSearch.contentSearchSurface.next",
                defaultMessage: "Next match",
              })}
              className={NAV_BUTTON_CLASS}
              disabled={navigationDisabled}
              onClick={() => onStep("next")}
            >
              <UpArrowIcon className="size-4 rotate-180" />
            </button>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-right">
            {loading ? <ActivitySpinnerIcon className="size-3" /> : null}
            <span className="truncate">{resultLabel}</span>
          </div>
        </div>
        {canReplace && replaceOpen ? (
          <div className="col-[1/4] row-[3] flex items-center gap-2 border-t border-token-border px-4 py-2 text-sm text-token-description-foreground">
            <input
              aria-label={intl.formatMessage({
                id: "contentSearch.contentSearchSurface.replaceText",
                defaultMessage: "Replace text",
              })}
              placeholder={intl.formatMessage({
                id: "contentSearch.contentSearchSurface.replacePlaceholder",
                defaultMessage: "Replace with…",
              })}
              value={replacement}
              onChange={(event) => setReplacement(event.currentTarget.value)}
              className="h-6 min-w-0 flex-1 bg-transparent text-base text-token-foreground outline-none placeholder:text-token-input-placeholder-foreground"
            />
            <button
              type="button"
              className="rounded px-1 hover:bg-token-foreground/5 disabled:opacity-35"
              disabled={navigationDisabled}
              aria-label={intl.formatMessage({
                id: "contentSearch.contentSearchSurface.replaceCurrent",
                defaultMessage: "Replace current match",
              })}
              onClick={() => onReplaceCurrent(replacement)}
            >
              {intl.formatMessage({
                id: "contentSearch.contentSearchSurface.replace",
                defaultMessage: "Replace",
              })}
            </button>
            <button
              type="button"
              className="rounded px-1 hover:bg-token-foreground/5 disabled:opacity-35"
              disabled={navigationDisabled}
              aria-label={intl.formatMessage({
                id: "contentSearch.contentSearchSurface.replaceAll",
                defaultMessage: "Replace all matches",
              })}
              onClick={() => onReplaceAll(replacement)}
            >
              {intl.formatMessage({
                id: "contentSearch.contentSearchSurface.all",
                defaultMessage: "All",
              })}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ContentSearchSurface() {
  const controller = useContentSearch();
  if (!controller.state.open) return null;
  return <OpenContentSearchSurface controller={controller} />;
}

// Only an open Find field needs to track dialog hosts as the document changes.
function OpenContentSearchSurface({ controller }: { controller: ContentSearchController }) {
  const { close } = controller;
  const { domain, fieldIntent } = controller.state;
  const fieldRef = useRef<HTMLInputElement>(null);
  const answeredFieldIntentRef = useRef(0);
  const host = useSyncExternalStore(
    subscribeDialogOverlays,
    () => controller.findHost() ?? document.body,
    () => null,
  );
  const dialogOpen = useSyncExternalStore(subscribeDialogOverlays, hasDialogOverlay, () => false);
  const inDialog = host !== null && host !== document.body;

  // The field may show long after it was asked for: a render later, or once a dialog has closed.
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field || answeredFieldIntentRef.current === fieldIntent) return;
    answeredFieldIntentRef.current = fieldIntent;
    field.focus();
    field.select();
  });

  // A dialog that closes takes the Find inside it along.
  useLayoutEffect(() => {
    if (!inDialog) return undefined;
    return () => {
      if (!host.isConnected) close();
    };
  }, [close, host, inDialog]);

  if (!host || (dialogOpen && !inDialog)) return null;

  return createPortal(
    <ContentSearchBar
      fieldRef={fieldRef}
      domain={domain}
      domains={inDialog ? [] : controller.offeredDomains}
      query={controller.state.queryByDomain[domain]}
      canReplace={controller.canReplace}
      onReplaceCurrent={controller.replaceCurrent}
      onReplaceAll={controller.replaceAll}
      loading={domain !== "browser" && controller.state.loadingDomain === domain}
      resultLabel={controller.resultLabel}
      navigationDisabled={controller.navigationDisabled}
      onDomainChange={controller.setDomain}
      onQueryChange={controller.setQuery}
      onClose={() => close({ returnFocus: true })}
      onStep={controller.step}
    />,
    host,
  );
}
