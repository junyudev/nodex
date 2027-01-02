import { useIntl } from "@/lib/i18n";
import { isHostedChat } from "@/lib/hosted-chat";
import { useGuestNodexReferenceOpener } from "@/lib/nodex-reference-router";
import { SPACE_ACTION_REASON_MESSAGES } from "../../../../shared/space-connection";
import {
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { FileIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { replyHtmlName, replyHtmlTitle } from "../../../../shared/reply-html";
import type {
  CodexVisualizationReadInput,
  CodexVisualizationReadResult,
  CodexVisualizationUnavailableReason,
} from "../../../../shared/types";
import { codexVisualizationQueryOptions } from "../../../lib/codex-visualizations";
import {
  INLINE_VISUALIZATION_INITIAL_HEIGHT,
  inlineVisualizationFold,
} from "../../../lib/inline-visualization/inline-visualization-size";
import { resolveInlineVisualizationSourceThreadId } from "../../../lib/inline-visualization/inline-visualization-directives";
import {
  useInlineVisualizationFollowUpHandler,
  useInlineVisualizationAnnotationSubmitHandler,
} from "../../../lib/inline-visualization/inline-visualization-follow-up-context";
import { resolveInlineVisualizationStateIdentity } from "../../../lib/inline-visualization/inline-visualization-widget-state";
import {
  inlineVisualizationFrameKey,
  type InlineVisualizationFrameBinding,
  type InlineVisualizationFrameIdentity,
  type InlineVisualizationFrameInput,
  type InlineVisualizationFrameOwner,
} from "../../../lib/inline-visualization/inline-visualization-frame-owner";
import { useConversationRuntimeOverride } from "../conversation-runtime";
import {
  ConversationVisualizationContext,
  useConversationTurnStep,
} from "./inline-visualization-context";
import {
  InlineVisualizationSurfaceContext,
  useInlineVisualizationFrameOwner,
} from "./inline-visualization-window";
import { useReplyHtmlActions } from "./use-reply-html-actions";

/** How often a reply still being written looks for a view it already names. */
const WAITING_READ_INTERVAL = 1_000;

/** Reads preserve source identity; the mounted leaf only owns an anchor binding. */
export function LocalConversationInlineVisualization({
  file,
  sourceThreadId,
  title = null,
  cacheKey,
}: {
  readonly file: string;
  readonly sourceThreadId?: string | null;
  readonly title?: string | null;
  readonly cacheKey?: string;
}) {
  const context = useContext(ConversationVisualizationContext);
  const turnStep = useConversationTurnStep(context?.turnEntityKey);
  const sessionId = useConversationRuntimeOverride()?.sessionId;
  const owner = useInlineVisualizationFrameOwner();
  const surfaceId = useContext(InlineVisualizationSurfaceContext);
  const instanceId = useId();
  const intl = useIntl();
  const [attempt, setAttempt] = useState(0);
  if (!context) return null;
  // An interactive response runs in this computer's sandbox from files its chat wrote; a hosted
  // chat's files and sandbox stay on its Space host.
  if (isHostedChat())
    return (
      <ViewNote role="note" name={title || replyHtmlName(file)}>
        {intl.formatMessage(SPACE_ACTION_REASON_MESSAGES.hostedChat)}
      </ViewNote>
    );
  if (!owner || !surfaceId)
    throw new Error("Interactive responses require a window presentation owner");
  const source = resolveInlineVisualizationSourceThreadId({
    file,
    declaredSourceThreadId: sourceThreadId,
    threadId: context.threadId,
    changedFilePaths: context.readChangedFilePaths(),
  });
  const occurrence = cacheKey ?? context.turnSearchKey ?? instanceId;
  return (
    <LoadedVisualization
      owner={owner}
      identity={{
        surfaceId,
        sessionId,
        hostId: context.hostId,
        readHostId: context.hostId,
        threadId: context.threadId,
        sourceThreadId: source,
        file,
        occurrence,
      }}
      title={title}
      writing={context.markdownStreaming}
      turnStep={turnStep}
      turnId={context.turnId}
      attempt={attempt}
      retry={() => setAttempt((value) => value + 1)}
    />
  );
}

function LoadedVisualization({
  writing,
  turnStep,
  owner,
  identity,
  title,
  turnId,
  attempt,
  retry,
}: {
  /** The reply is still being written, so its view may be too. */
  readonly writing: boolean;
  /**
   * Where the Turn stands, or null once it has ended. Any step may revise the file, so each one
   * reads it again, and the reply settles on a version only when there are no more.
   */
  readonly turnStep: number | null;
  readonly owner: InlineVisualizationFrameOwner;
  readonly identity: InlineVisualizationFrameIdentity;
  readonly title: string | null;
  readonly turnId: string | null;
  readonly attempt: number;
  readonly retry: () => void;
}) {
  const intl = useIntl();
  const key = inlineVisualizationFrameKey(identity);
  const read: CodexVisualizationReadInput = {
    hostId: identity.readHostId,
    sourceThreadId: identity.sourceThreadId,
    file: identity.file,
    ...(turnId ? { turnId, preserve: !writing && turnStep === null } : {}),
  };
  const query = useQuery({
    ...codexVisualizationQueryOptions(read, [identity.occurrence, turnStep], "inline"),
    refetchInterval: ({ state }) =>
      (writing || turnStep !== null) && unavailableReason(state.data) === "missing"
        ? WAITING_READ_INTERVAL
        : false,
  });
  const actions = useReplyHtmlActions(read, replyHtmlTitle({ title, file: identity.file }));
  const followUp = useInlineVisualizationFollowUpHandler();
  const openNodexReference = useGuestNodexReferenceOpener();
  const submitAnnotations = useInlineVisualizationAnnotationSubmitHandler();
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const binding = useRef<InlineVisualizationFrameBinding | null>(null);
  const [frameId, setFrameId] = useState<string | null>(null);
  const fragment = query.data ?? (query.isPending ? owner.readPlaceholder(identity) : undefined);
  const loaded = !query.isError && fragment?.contents != null;
  const readAgain = () => {
    retry();
    void query.refetch();
  };
  const input: InlineVisualizationFrameInput | null =
    !query.isError && fragment && fragment.contents !== null
      ? {
          identity,
          title,
          fragment,
          stateIdentity: resolveInlineVisualizationStateIdentity({
            hostId: identity.hostId,
            threadId: identity.threadId,
            file: identity.file,
            resolvedPath: fragment.path,
            turnId,
          }),
          attempt,
          retry: readAgain,
          actions,
          followUp,
          openNodexReference,
          submitAnnotations,
        }
      : null;
  const currentInput = useRef(input);
  useLayoutEffect(() => {
    currentInput.current = input;
  });
  useLayoutEffect(() => {
    const latest = currentInput.current;
    if (!anchor || !loaded || !latest || inlineVisualizationFrameKey(latest.identity) !== key)
      return;
    const value = owner.bind(latest, anchor);
    binding.current = value;
    setFrameId(value.frameId);
    return () => {
      owner.unbind(value);
      if (binding.current === value) binding.current = null;
    };
  }, [owner, key, anchor, loaded]);
  useLayoutEffect(() => {
    if (binding.current && input) owner.updateBinding(binding.current, input);
  });
  const frame = useSyncExternalStore(
    (listener) => (frameId ? owner.subscribeFrame(frameId, listener) : () => {}),
    () => (frameId ? owner.readFrame(frameId) : null),
  );
  const reason = query.isError ? "failed" : unavailableReason(query.data);
  if (reason !== null && !(writing && reason === "missing")) {
    const path = query.data?.path ?? null;
    return (
      <ViewNote role="alert" name={title || replyHtmlName(identity.file)} detail={path}>
        <span className="min-w-0 truncate">{describeUnavailable(intl, reason)}</span>
        <span className="ml-auto flex shrink-0 items-center">
          {path && (reason === "too-large" || reason === "unreadable") ? (
            <NodexButton
              variant="ghostSecondary"
              size="toolbar"
              onClick={() => actions.openFile(path)}
            >
              {intl.formatMessage({
                id: "conversation.inlineVisualization.openFile",
                defaultMessage: "Open file",
              })}
            </NodexButton>
          ) : null}
          <NodexButton variant="ghostSecondary" size="toolbar" onClick={readAgain}>
            {intl.formatMessage({
              id: "conversation.inlineVisualization.retry",
              defaultMessage: "Retry",
            })}
          </NodexButton>
        </span>
      </ViewNote>
    );
  }
  return (
    <div
      ref={setAnchor}
      data-visualization-anchor="true"
      data-visualization-frame-anchor={frameId ?? undefined}
      data-content-search-skip="true"
      className="my-3"
      style={{
        height: frame
          ? inlineVisualizationFold(frame.initialHeight, frame.unfolded).total
          : INLINE_VISUALIZATION_INITIAL_HEIGHT,
      }}
    >
      {!loaded ? (
        <div
          role="status"
          aria-label={intl.formatMessage({
            id: "conversation.inlineVisualization.loading",
            defaultMessage: "Loading interactive response",
          })}
          className="h-full animate-pulse rounded-lg bg-token-foreground/5"
        />
      ) : null}
    </div>
  );
}

/** One line in place of a view that cannot be shown, naming it and saying why. */
function ViewNote({
  role,
  name,
  detail,
  children,
}: {
  readonly role: "note" | "alert";
  readonly name: string;
  readonly detail?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <div
      role={role}
      data-content-search-skip="true"
      className="my-3 flex h-10 items-center gap-2 rounded-lg border border-token-border pr-1.5 pl-3 text-sm text-token-text-secondary"
    >
      <FileIcon className="icon-xs shrink-0" />
      <NodexTooltip tooltipContent={detail} disabled={!detail}>
        <span className="min-w-0 truncate text-token-text-primary">{name}</span>
      </NodexTooltip>
      {children}
    </div>
  );
}

type UnavailableReason = CodexVisualizationUnavailableReason | "failed";

const unavailableReason = (
  result: CodexVisualizationReadResult | undefined,
): CodexVisualizationUnavailableReason | null => (result?.contents === null ? result.reason : null);

function describeUnavailable(intl: ReturnType<typeof useIntl>, reason: UnavailableReason): string {
  switch (reason) {
    case "missing":
      return intl.formatMessage({
        id: "conversation.inlineVisualization.missing",
        defaultMessage: "The file isn’t there",
      });
    case "too-large":
      return intl.formatMessage({
        id: "conversation.inlineVisualization.tooLarge",
        defaultMessage: "Too large to show here",
      });
    case "unreadable":
      return intl.formatMessage({
        id: "conversation.inlineVisualization.unreadable",
        defaultMessage: "The file couldn’t be read",
      });
    case "host-unavailable":
      return intl.formatMessage({
        id: "conversation.inlineVisualization.hostUnavailable",
        defaultMessage: "Its computer isn’t connected",
      });
    case "failed":
      return intl.formatMessage({
        id: "conversation.inlineVisualization.loadFailed",
        defaultMessage: "This response couldn’t load",
      });
  }
}
