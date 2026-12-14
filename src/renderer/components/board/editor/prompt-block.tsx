import { presentSessionTitle } from "@/lib/session-title-presentation";
import { useIntl } from "@/lib/i18n";
import { createReactBlockSpec, useEditorState } from "@blocknote/react";
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import {
  ActivitySpinnerIcon,
  AskAiIcon,
  ChevronRightIcon,
  UpArrowIcon,
} from "@/components/shared/icons";
import { PageChatActivityGlyph } from "@/components/shared/page-chat-activity-glyph";
import { NodexTooltip } from "@/components/ui/tooltip";
import { NodexButton } from "@/components/ui/button";
import { NodexPopover, NodexPopoverTrigger } from "@/components/ui/popover";
import { useOpenChatAtMessage } from "@/features/local-conversation/chat-message-navigation";
import { usePageChatDeliveryPending } from "@/lib/page-chat-deliveries";
import { promptTurnStore, usePromptReply, usePromptTurn } from "@/lib/prompt-turn";
import { pageChatWindowQueryOptions } from "@/lib/query-options";
import { useInfiniteQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { formatAcceleratorLabel } from "../../../../shared/command-keybindings";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import { promptBlockConfig } from "../../../../shared/block-documents/blocknote-schema-config";
import { reportNfmChatSendFailure } from "./nfm-chat-send-feedback";
import {
  describeNfmPromptSend,
  describeNfmPromptReplyState,
  describeNfmPromptSentAt,
  findNfmPromptBlockAtCaret,
  nfmPromptStartsNewTurn,
  resolveNfmPromptPhase,
  resolveNfmPromptSentPresentation,
  type NfmPromptSendAnchor,
} from "./nfm-prompt-block-model";
import { NfmEditorPopoverContent } from "./nfm-editor-popover-content";
import { NfmChatSendTooltip } from "./nfm-chat-send-tooltip";
import { useNfmPromptCollapsed, writeNfmPromptCollapsed } from "./nfm-prompt-collapse-store";
import { useNfmPromptRuntime } from "./nfm-prompt-runtime";
import { useNfmPromptSendAnchor } from "./nfm-prompt-send-anchor";
import { resolveNfmSendToThreadTitle } from "./nfm-send-to-thread-menu-model";
import { useThreadMentionRuntime } from "./thread-mention-chip";
import { useNodexReferenceRouter } from "@/lib/nodex-reference-router";
import { useEditorReferenceSource } from "@/components/nodex-reference/editor-reference-source";

function keepEditorSelection(event: MouseEvent<HTMLElement>) {
  if (event.button === 0) event.preventDefault();
}

/** A minute clock for relative send times, shared by nothing else and stopped on unmount. */
function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function PromptMarker({
  hasChildren,
  collapsed,
  onToggle,
}: {
  hasChildren: boolean;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const intl = useIntl();
  const glyph = <AskAiIcon className="size-4" aria-hidden="true" />;
  if (!hasChildren) {
    return (
      <span
        contentEditable={false}
        className="flex h-6 w-5 shrink-0 select-none items-center justify-center text-token-description-foreground"
      >
        {glyph}
      </span>
    );
  }
  // Like a sidebar folder, the marker becomes the disclosure under the pointer.
  return (
    <button
      type="button"
      contentEditable={false}
      aria-label={
        collapsed
          ? intl.formatMessage({ id: "editor.promptBlock.expand", defaultMessage: "Expand prompt" })
          : intl.formatMessage({
              id: "editor.promptBlock.collapse",
              defaultMessage: "Collapse prompt",
            })
      }
      aria-expanded={!collapsed}
      className="group/prompt-marker flex h-6 w-5 shrink-0 cursor-interaction select-none items-center justify-center rounded-[5px] text-token-description-foreground hover:bg-token-foreground/5 hover:text-token-text-secondary"
      onMouseDown={keepEditorSelection}
      onClick={onToggle}
    >
      {collapsed ? (
        <ChevronRightIcon className="size-4" />
      ) : (
        <>
          <span className="group-hover/prompt-marker:hidden">{glyph}</span>
          <ChevronRightIcon className="hidden size-4 rotate-90 group-hover/prompt-marker:block" />
        </>
      )}
    </button>
  );
}

function PromptSentRecord({
  promptBlockId,
  sessionId,
  messageId,
  sentAt,
  editable,
}: {
  promptBlockId: string;
  sessionId: string;
  messageId: string;
  sentAt: string;
  editable: boolean;
}) {
  const intl = useIntl();
  const runtime = useNfmPromptRuntime();
  // A send on its way has no Turn to follow yet; its record follows one once the chat has it.
  const sending = usePageChatDeliveryPending(messageId);
  const turnTarget = { sessionId, messageId: sending ? "" : messageId };
  const turn = usePromptTurn(turnTarget);
  const replyState = usePromptReply(turnTarget);
  const openChatAtMessage = useOpenChatAtMessage();
  const mentions = useThreadMentionRuntime();
  const referenceRouter = useNodexReferenceRouter();
  const editorSource = useEditorReferenceSource();
  const now = useMinuteNow();
  const [open, setOpen] = useState(false);
  // The chat's title shows only in the reply panel, so it is looked up once the panel opens. A
  // sent Prompt links its Page to the chat, so the Page's Linked chats usually carry it already.
  const linkedChats = useInfiniteQuery({
    ...pageChatWindowQueryOptions({
      pageId: runtime.pageId ?? "",
      includeArchived: false,
      first: 20,
    }),
    enabled: open && Boolean(runtime.pageId),
  });
  const linkedTitle = linkedChats.data?.pages
    .flatMap((window) => window.items)
    .find((chat) => chat.sessionId === sessionId)?.displayTitle;
  const thread = mentions.sessions[sessionId] ?? null;
  const resolveSession = mentions.resolveSession;
  const titleMissing = open && linkedTitle === undefined && !thread && !linkedChats.isLoading;
  useEffect(() => {
    if (!titleMissing || !resolveSession) return;
    void resolveSession(sessionId).catch(() => null);
  }, [resolveSession, sessionId, titleMissing]);
  // A glance at the status reads the reply only while execution runs; opening it may start it.
  const loadReply = (start: boolean) => {
    if (turnTarget.messageId) promptTurnStore.loadReply(turnTarget, { start });
  };

  // A record that names its message follows that message's own Turn; older ones only tell time.
  const phase = messageId ? resolveNfmPromptPhase(turn.phase, sending) : null;
  const presentation = resolveNfmPromptSentPresentation({ phase, sentAt, nowMs: now, intl });
  const title =
    linkedTitle !== undefined
      ? presentSessionTitle(linkedTitle, intl)
      : thread
        ? resolveNfmSendToThreadTitle(thread, intl)
        : intl.formatMessage({ id: "editor.promptBlock.fallbackChat", defaultMessage: "its chat" });
  const reply = replyState.status === "ready" ? replyState.text : null;
  const insertReply = editable ? runtime.insertReply : null;
  const openChat = () => {
    setOpen(false);
    if (messageId) void openChatAtMessage({ sessionId, messageId });
    else
      void referenceRouter?.open(
        { kind: "session", sessionId },
        { source: editorSource, gesture: { kind: "menu", action: "open" } },
      );
  };

  return (
    <NodexPopover
      open={open}
      onOpenChange={(next) => {
        if (next) loadReply(true);
        setOpen(next);
      }}
    >
      <NodexPopoverTrigger>
        <button
          type="button"
          contentEditable={false}
          data-nfm-prompt-status={presentation.tone}
          className={cn(
            "inline-flex h-6 max-w-56 shrink-0 cursor-interaction select-none items-center gap-0.5 rounded-[6px] pr-1.5 text-xs text-token-description-foreground",
            "hover:bg-token-foreground/5 hover:text-token-text-secondary aria-expanded:bg-token-foreground/5",
            presentation.tone === "attention" && "text-token-warning-foreground",
            presentation.tone === "done" && "text-token-text-secondary",
          )}
          onMouseDown={keepEditorSelection}
          onPointerEnter={() => loadReply(false)}
        >
          <PageChatActivityGlyph
            activity={{
              execution:
                phase === "working" || phase === "sending"
                  ? "working"
                  : phase === "waiting"
                    ? "input"
                    : "idle",
              unread: false,
            }}
          />
          <span className="truncate">{presentation.label}</span>
        </button>
      </NodexPopoverTrigger>
      <NfmEditorPopoverContent
        side="bottom"
        align="end"
        sideOffset={4}
        aria-label={intl.formatMessage({
          id: "editor.promptBlock.reply",
          defaultMessage: "Prompt reply",
        })}
        className="flex w-[min(30rem,calc(100vw-24px))] flex-col overflow-hidden p-0 text-sm"
      >
        <div className="truncate px-3 pt-2.5 pb-2 text-xs text-token-description-foreground">
          {intl.formatMessage(
            { id: "editor.promptBlock.sentTo", defaultMessage: "{sent} to {title}" },
            { sent: describeNfmPromptSentAt(sentAt, now, intl), title },
          )}
        </div>
        {reply && runtime.renderReply ? (
          <div className="max-h-80 overflow-auto border-y-[0.5px] border-token-border px-3 py-1">
            {runtime.renderReply(reply)}
          </div>
        ) : (
          <p className="px-3 pb-1 text-token-text-secondary">
            {describeNfmPromptReplyState(phase, replyState.status, intl)}
          </p>
        )}
        <div className="flex justify-end gap-1 p-2">
          <NodexButton variant="ghostSecondary" size="xs" onClick={openChat}>
            {intl.formatMessage({
              id: "editor.promptBlock.openInChat",
              defaultMessage: "Open in chat",
            })}
          </NodexButton>
          {reply && insertReply ? (
            <NodexButton
              variant="primary"
              size="xs"
              onClick={() => {
                setOpen(false);
                insertReply(promptBlockId, reply);
              }}
            >
              {intl.formatMessage({
                id: "editor.promptBlock.insertReply",
                defaultMessage: "Insert reply",
              })}
            </NodexButton>
          ) : null}
        </div>
      </NfmEditorPopoverContent>
    </NodexPopover>
  );
}

function PromptSendButton({
  label,
  sessionId,
  startsNewTurn,
  anchor,
  visible,
  onSend,
}: {
  label: string;
  sessionId: string | null;
  startsNewTurn: boolean;
  anchor: NfmPromptSendAnchor;
  visible: boolean;
  onSend: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <NodexTooltip
      tooltipContent={
        <NfmChatSendTooltip label={label} sessionId={sessionId} startsNewTurn={startsNewTurn} />
      }
      shortcutLabel={formatAcceleratorLabel(
        "CmdOrCtrl+Enter",
        resolveCodexRendererCommandPlatform(),
      )}
      side="top"
      delay={0}
    >
      <button
        type="button"
        contentEditable={false}
        aria-label={label}
        aria-busy={pending || undefined}
        disabled={pending}
        data-nfm-prompt-send=""
        data-placement={anchor.placement}
        style={{ left: anchor.left, top: anchor.top }}
        className={cn(
          "absolute flex size-6 cursor-interaction select-none items-center justify-center rounded-full bg-composer-primary text-composer-primary transition-opacity duration-150",
          "disabled:cursor-default disabled:opacity-40",
          // Hidden, the button must not take clicks meant for the text beneath it.
          visible || pending
            ? "opacity-100"
            : "pointer-events-none opacity-0 group-hover/prompt:pointer-events-auto group-hover/prompt:opacity-100",
          "focus-visible:opacity-100",
        )}
        onMouseDown={keepEditorSelection}
        onClick={() => {
          if (pending) return;
          setPending(true);
          void onSend()
            .catch((error: unknown) => reportNfmChatSendFailure("send", error))
            .finally(() => setPending(false));
        }}
      >
        {pending ? (
          <ActivitySpinnerIcon className="size-3.5" />
        ) : (
          <UpArrowIcon className="size-3.5" />
        )}
      </button>
    </NodexTooltip>
  );
}

export const createPromptBlockSpec = createReactBlockSpec(promptBlockConfig, {
  render: function PromptBlockView({ block, editor, contentRef }) {
    const runtime = useNfmPromptRuntime();
    const hasChildren = block.children.length > 0;
    const collapsed = useNfmPromptCollapsed(block.id) && hasChildren;
    const caretWithin = useEditorState({
      editor,
      selector: ({ editor: current }) =>
        findNfmPromptBlockAtCaret(current as Parameters<typeof findNfmPromptBlockAtCaret>[0]) ===
        block.id,
    });
    const intl = useIntl();
    const isEmpty = !hasChildren && (!Array.isArray(block.content) || block.content.length === 0);
    const sentSessionId = block.props.sentSessionId;
    const destination = editor.isEditable ? runtime.destination : null;
    // BlockNote hands the content slot over as a callback ref, so the measured nodes live in state.
    const [column, setColumn] = useState<HTMLDivElement | null>(null);
    const [content, setContent] = useState<HTMLDivElement | null>(null);
    const setContentSlot = useCallback(
      (node: HTMLDivElement | null) => {
        setContent(node);
        contentRef(node);
      },
      [contentRef],
    );
    const anchor = useNfmPromptSendAnchor(column, content);

    return (
      <div
        data-nfm-prompt=""
        data-prompt-collapsed={collapsed ? "true" : "false"}
        className="group/prompt flex w-full min-w-0 items-start gap-1.5"
      >
        <PromptMarker
          hasChildren={hasChildren}
          collapsed={collapsed}
          onToggle={() => writeNfmPromptCollapsed(block.id, !collapsed)}
        />
        <div
          ref={setColumn}
          className={cn("relative min-w-0 flex-1", anchor.placement === "below" && "pb-7")}
        >
          <div ref={setContentSlot} />
          {destination && !isEmpty ? (
            <PromptSendButton
              label={describeNfmPromptSend(destination, Boolean(sentSessionId), intl)}
              sessionId={destination.kind === "beside" ? destination.sessionId : null}
              startsNewTurn={nfmPromptStartsNewTurn(block)}
              anchor={anchor}
              visible={caretWithin}
              onSend={() => runtime.send(block.id)}
            />
          ) : null}
        </div>
        {sentSessionId ? (
          <div contentEditable={false} className="flex h-6 shrink-0 items-center">
            <PromptSentRecord
              promptBlockId={block.id}
              sessionId={sentSessionId}
              messageId={block.props.sentMessageId}
              sentAt={block.props.sentAt}
              editable={editor.isEditable}
            />
          </div>
        ) : null}
      </div>
    );
  },
  toExternalHTML: (props) => <p ref={props.contentRef} />,
});
