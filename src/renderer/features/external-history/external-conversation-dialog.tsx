import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  ActivitySpinnerIcon,
  AgentProviderIcon,
  ChevronRightIcon,
} from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import {
  NodexCollapsiblePanel,
  NodexCollapsibleRoot,
  NodexCollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { applyContentSearchDomMarks } from "@/features/content-search/content-search-dom";
import { THREAD_VISUAL_TOKENS } from "@/features/local-conversation/view/blocks/local-conversation-visual-tokens";
import { MarkdownRenderer } from "@/features/local-conversation/view/shared/markdown/markdown-renderer";
import type { ChatSearchReveal } from "@/lib/chat-search-reveal";
import { errorMessage } from "@/lib/error-message";
import { readExternalConversation } from "@/lib/external-history";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import type { ModalCloseProps } from "@/lib/modal-registry";
import { findLiteralRanges } from "@/lib/page-chat-search";
import { queryKeys } from "@/lib/query-keys";
import { localPathPresentationContextQueryOptions } from "@/lib/query-options";
import { cn } from "@/lib/utils";
import { claudeAgent } from "../../../shared/agents/claude";
import type {
  ExternalConversation,
  ExternalConversationItem,
  ExternalConversationReadInput,
} from "../../../shared/external-history";
import { abbreviateHomeDirectory } from "../../../shared/local-path-presentation";
import { externalConversationEntries } from "./external-conversation-entries";
import {
  useContinueExternalConversation,
  type ExternalConversationContinuation,
} from "./use-continue-external-conversation";

const PAGE_ITEMS = 80;

interface PageStart {
  readonly from: ExternalConversationReadInput["from"];
  /** Positions count within one reading of the file, so pages of two readings do not fit. */
  readonly revision: string | null;
}

interface ExternalConversationDialogProps extends ModalCloseProps {
  readonly conversationId: string;
  /** The search hit to open at. Without one the conversation opens at its end. */
  readonly reveal?: ChatSearchReveal | undefined;
  readonly onOpenSession: (sessionId: string, reveal?: ChatSearchReveal) => Promise<void>;
  readonly onOpenAgentSettings: () => void;
}

/** A conversation held outside Nodex, read in place. Continuing it makes a copy Nodex runs. */
export function ExternalConversationDialog({
  conversationId,
  reveal,
  onOpenSession,
  onOpenAgentSettings,
  onClose,
}: ExternalConversationDialogProps) {
  const queryClient = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const hit = reveal?.item.itemId ?? null;
  const queryKey = queryKeys.externalHistory.conversation(conversationId, hit);
  const query = useInfiniteQuery({
    queryKey,
    gcTime: 0,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    initialPageParam: { from: hit ? { around: hit } : undefined, revision: null } as PageStart,
    queryFn: async ({ pageParam: { from, revision } }) => {
      const page = await readExternalConversation({
        id: conversationId,
        limit: PAGE_ITEMS,
        ...(from ? { from } : {}),
      });
      if (revision !== null && page?.revision !== revision)
        throw new Error("The conversation was rewritten while it was open");
      return page;
    },
    getPreviousPageParam: (page): PageStart | null =>
      page?.earlier && page.items[0]
        ? { from: { before: page.items[0].position }, revision: page.revision }
        : null,
    getNextPageParam: (page): PageStart | null => {
      const last = page?.items.at(-1);
      return page?.later && last
        ? { from: { after: last.position }, revision: page.revision }
        : null;
    },
  });
  const pages = query.data?.pages ?? [];
  const conversation = pages[0]?.conversation;
  const items = pages.flatMap((page) => page?.items ?? []);
  const firstItem = items[0]?.itemId;

  // Opens at the hit, or at the end, and keeps the view still when earlier messages come in.
  const anchored = useRef<{ readonly first: string; readonly height: number } | null>(null);
  useLayoutEffect(() => {
    const view = scroller.current;
    if (!view || !firstItem) return;
    const previous = anchored.current;
    if (previous === null) {
      const target = hit && view.querySelector(`[data-external-item="${CSS.escape(hit)}"]`);
      if (target) target.scrollIntoView({ block: "center" });
      else view.scrollTop = view.scrollHeight;
    } else if (previous.first !== firstItem) view.scrollTop += view.scrollHeight - previous.height;
    // Every render can change the height, so this runs after each and keeps the latest.
    anchored.current = { first: firstItem, height: view.scrollHeight };
  });

  const text = reveal?.text;
  const loaded = conversation !== undefined;
  useEffect(() => {
    // Marks belong to the first paint of the hit, which no later page renders again.
    if (!loaded || !hit || !text) return;
    const target = scroller.current?.querySelector<HTMLElement>(
      `[data-external-item="${CSS.escape(hit)}"]`,
    );
    if (!target) return;
    const { matches } = applyContentSearchDomMarks({
      root: target,
      query: text,
      literalRanges: findLiteralRanges,
      idPrefix: "external-conversation",
      activeMatchId: "external-conversation:0",
      limit: 1,
    });
    matches[0]?.element.scrollIntoView({ block: "center" });
  }, [scroller, loaded, hit, text]);

  return (
    <NodexDialog open onOpenChange={(open) => !open && onClose()}>
      <NodexDialogContent
        size="large"
        initialFocus={scroller}
        className="flex h-[min(760px,calc(100dvh-4rem))] flex-col"
      >
        <header className="border-b-[0.5px] border-token-border py-3 ps-5 pe-12">
          <NodexDialogTitle className="truncate">
            {conversation?.title ?? (
              <FormattedMessage
                id="externalHistory.conversation.fallbackTitle"
                defaultMessage="Claude Code chat"
              />
            )}
          </NodexDialogTitle>
          <NodexDialogDescription className="mt-0.5 flex min-h-5 min-w-0 items-center gap-1.5 truncate">
            {conversation ? <ConversationOrigin conversation={conversation} /> : null}
          </NodexDialogDescription>
        </header>
        <div
          ref={scroller}
          tabIndex={-1}
          aria-busy={query.isPending}
          data-external-conversation
          className="min-h-0 flex-1 overflow-y-auto px-5 py-4 outline-none select-text [overflow-anchor:none]"
        >
          {query.isPending ? (
            <div className="flex h-full items-center justify-center text-token-description-foreground">
              <ActivitySpinnerIcon className="icon-sm" />
            </div>
          ) : query.isError && !conversation ? (
            <Notice>{errorMessage(query.error)}</Notice>
          ) : !conversation ? (
            <Notice>
              <FormattedMessage
                id="externalHistory.conversation.unavailable"
                defaultMessage="Nodex no longer has this chat. Search for it again, or check that Claude Code chats are searched in Settings."
              />
            </Notice>
          ) : (
            <div className="flex flex-col gap-3">
              {query.hasPreviousPage ? (
                <MoreButton
                  busy={query.isFetchingPreviousPage}
                  onClick={() => void query.fetchPreviousPage()}
                >
                  <FormattedMessage
                    id="externalHistory.conversation.earlier"
                    defaultMessage="Show earlier messages"
                  />
                </MoreButton>
              ) : null}
              {externalConversationEntries(items).map((entry) =>
                entry.kind === "message" ? (
                  <Message key={entry.item.itemId} item={entry.item} cwd={conversation.cwd} />
                ) : (
                  <Actions key={entry.items[0]!.itemId} items={entry.items} hit={hit} />
                ),
              )}
              {query.hasNextPage ? (
                <MoreButton
                  busy={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  <FormattedMessage
                    id="externalHistory.conversation.later"
                    defaultMessage="Show later messages"
                  />
                </MoreButton>
              ) : null}
              {query.isFetchPreviousPageError || query.isFetchNextPageError ? (
                <Notice>
                  <FormattedMessage
                    id="externalHistory.conversation.changed"
                    defaultMessage="This chat changed while it was open."
                  />
                  <NodexButton
                    size="sm"
                    onClick={() => {
                      anchored.current = null;
                      void queryClient.resetQueries({ queryKey });
                    }}
                  >
                    <FormattedMessage
                      id="externalHistory.conversation.reload"
                      defaultMessage="Read it again"
                    />
                  </NodexButton>
                </Notice>
              ) : null}
            </div>
          )}
        </div>
        {conversation ? (
          <ContinueFooter
            conversation={conversation}
            onOpenAgentSettings={() => {
              onClose();
              onOpenAgentSettings();
            }}
            onCopied={({ sessionId, threadId }) => {
              onClose();
              // The copy keeps the original's message ids, so it opens at the same place.
              void onOpenSession(
                sessionId,
                reveal && {
                  ...reveal,
                  threadId,
                  item: { ...reveal.item, sourceThreadId: threadId },
                },
              );
            }}
          />
        ) : null}
      </NodexDialogContent>
    </NodexDialog>
  );
}

function useAbbreviatedFolder(folder: string | null): string | null {
  const paths = useQuery(localPathPresentationContextQueryOptions()).data;
  return folder === null ? null : abbreviateHomeDirectory(folder, paths);
}

function ConversationOrigin({ conversation }: { readonly conversation: ExternalConversation }) {
  const intl = useIntl();
  const folder = useAbbreviatedFolder(conversation.cwd);
  const parts = [
    claudeAgent.label,
    intl.formatDate(conversation.updatedAt, { dateStyle: "medium", timeStyle: "short" }),
    folder,
    conversation.branch,
  ].filter((part) => part !== null);
  return (
    <>
      <AgentProviderIcon kind={claudeAgent.driver} className="size-3.5 shrink-0" />
      <span className="truncate">{parts.join(" · ")}</span>
    </>
  );
}

function Message({
  item,
  cwd,
}: {
  readonly item: ExternalConversationItem;
  readonly cwd: string | null;
}) {
  return item.role === "user" ? (
    <div className="flex justify-end">
      <div
        data-external-item={item.itemId}
        className={cn(THREAD_VISUAL_TOKENS.userBubble, "text-size-chat whitespace-pre-wrap")}
      >
        {item.text}
      </div>
    </div>
  ) : (
    <div data-external-item={item.itemId} className={THREAD_VISUAL_TOKENS.assistantBody}>
      <MarkdownRenderer content={item.text} cwd={cwd} />
    </div>
  );
}

/** Commands and changed files take one line until someone asks, or the search hit is among them. */
function Actions({
  items,
  hit,
}: {
  readonly items: readonly ExternalConversationItem[];
  readonly hit: string | null;
}) {
  const commands = items.filter(({ role }) => role === "command_execution").length;
  const files = new Set(items.flatMap(({ role, text }) => (role === "file_change" ? [text] : [])))
    .size;
  return (
    <NodexCollapsibleRoot defaultOpen={items.some(({ itemId }) => itemId === hit)}>
      <NodexCollapsibleTrigger className="group flex items-center gap-1 text-sm text-token-description-foreground hover:text-token-foreground">
        {commands > 0 && files > 0 ? (
          <FormattedMessage
            id="externalHistory.conversation.commandsAndFiles"
            defaultMessage="{commands, plural, one {Ran a command} other {Ran # commands}} and {files, plural, one {changed a file} other {changed # files}}"
            values={{ commands, files }}
          />
        ) : commands > 0 ? (
          <FormattedMessage
            id="externalHistory.conversation.commands"
            defaultMessage="{commands, plural, one {Ran a command} other {Ran # commands}}"
            values={{ commands }}
          />
        ) : (
          <FormattedMessage
            id="externalHistory.conversation.files"
            defaultMessage="{files, plural, one {Changed a file} other {Changed # files}}"
            values={{ files }}
          />
        )}
        <ChevronRightIcon className="size-3 transition-transform group-data-[panel-open]:rotate-90" />
      </NodexCollapsibleTrigger>
      <NodexCollapsiblePanel>
        <div className="mt-1.5 flex flex-col gap-1 border-s-[0.5px] border-token-border ps-3 font-mono text-xs text-token-text-secondary">
          {items.map((item) => (
            <div
              key={item.itemId}
              data-external-item={item.itemId}
              className="break-words whitespace-pre-wrap"
            >
              {item.text}
            </div>
          ))}
        </div>
      </NodexCollapsiblePanel>
    </NodexCollapsibleRoot>
  );
}

function MoreButton({
  busy,
  onClick,
  children,
}: {
  readonly busy: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex justify-center">
      <NodexButton size="sm" disabled={busy} onClick={onClick}>
        {children}
      </NodexButton>
    </div>
  );
}

function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-2 py-6 text-center text-sm text-token-description-foreground"
    >
      {children}
    </div>
  );
}

function ContinueFooter({
  conversation,
  onOpenAgentSettings,
  onCopied,
}: {
  readonly conversation: ExternalConversation;
  readonly onOpenAgentSettings: () => void;
  readonly onCopied: Parameters<typeof useContinueExternalConversation>[1];
}) {
  const { state, proceed } = useContinueExternalConversation(conversation, onCopied);
  return (
    <footer className="flex items-center gap-3 border-t-[0.5px] border-token-border px-5 py-3">
      <p
        role={state.kind === "failed" ? "alert" : undefined}
        className={cn(
          "min-w-0 flex-1 text-sm text-pretty text-token-description-foreground",
          state.kind === "failed" && "text-token-error-foreground",
        )}
      >
        <ContinuationNote state={state} />
      </p>
      {state.kind === "gone" ? null : (
        <NodexDialogAction
          tone="primary"
          disabled={state.kind === "checking" || state.kind === "copying"}
          onClick={() => (state.kind === "no_profile" ? onOpenAgentSettings() : void proceed())}
        >
          <ContinuationLabel state={state} />
        </NodexDialogAction>
      )}
    </footer>
  );
}

function ContinuationNote({ state }: { readonly state: ExternalConversationContinuation }) {
  const folder = useAbbreviatedFolder(state.kind === "folder_missing" ? state.folder : null);
  switch (state.kind) {
    case "gone":
      return (
        <FormattedMessage
          id="externalHistory.continue.gone"
          defaultMessage="Claude Code no longer has the original, so you can read this chat but not continue it."
        />
      );
    case "no_profile":
      return (
        <FormattedMessage
          id="externalHistory.continue.noProfile"
          defaultMessage="To continue this chat, turn on a Claude Code profile that can open it."
        />
      );
    case "folder_missing":
      return (
        <FormattedMessage
          id="externalHistory.continue.folderMissing"
          defaultMessage="{folder} is no longer there. Choose another folder to continue in."
          values={{ folder }}
        />
      );
    case "copied":
      return (
        <FormattedMessage
          id="externalHistory.continue.copied"
          defaultMessage="You already continued this chat in Nodex."
        />
      );
    case "failed":
      return <Fragment>{state.message}</Fragment>;
    case "checking":
    case "ready":
    case "copying":
      return (
        <FormattedMessage
          id="externalHistory.continue.ready"
          defaultMessage="Continuing makes a copy in Nodex. The original stays as it is."
        />
      );
  }
}

function ContinuationLabel({ state }: { readonly state: ExternalConversationContinuation }) {
  switch (state.kind) {
    case "copied":
      return <FormattedMessage id="externalHistory.continue.open" defaultMessage="Open in Nodex" />;
    case "no_profile":
      return (
        <FormattedMessage
          id="externalHistory.continue.agentSettings"
          defaultMessage="Agent settings"
        />
      );
    case "folder_missing":
      return (
        <FormattedMessage
          id="externalHistory.continue.chooseFolder"
          defaultMessage="Choose folder…"
        />
      );
    case "failed":
      return <FormattedMessage id="externalHistory.continue.retry" defaultMessage="Try again" />;
    default:
      return (
        <FormattedMessage id="externalHistory.continue.action" defaultMessage="Continue in Nodex" />
      );
  }
}
