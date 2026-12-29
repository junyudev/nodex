import { FormattedMessage, useIntl } from "@/lib/i18n";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ComposerAdaptiveFooter,
  ComposerInput,
} from "@/components/composer/composer-adaptive-footer";
import { ComposerAttachments } from "@/components/composer/composer-attachments";
import {
  COMPOSER_FOOTER_GHOST_ICON_BUTTON_CLASS_NAME,
  COMPOSER_PRIMARY_ACTION_BUTTON_CLASS_NAME,
} from "@/components/composer/composer-footer-controls";
import {
  COMPOSER_DROP_TARGET_CLASS_NAME,
  COMPOSER_PROMPT_TEXT_CLASS_NAME,
  COMPOSER_SURFACE_CLASS_NAME,
} from "@/components/composer/composer-surface";
import {
  MessageImagePicker,
  MessageImageRow,
  useMessageImageInput,
  type MessageDraftImage,
  type MessageImageAccess,
} from "@/components/message/message-images-input";
import { CloseIcon, NodexLogoMarkIcon, UpArrowIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import {
  ComposerBufferedDictationControls,
  ComposerDictateButton,
  ComposerDictationRecovery,
  ComposerDictationSendButton,
} from "@/features/dictation/composer-dictation-controls";
import { useComposerDictationNotifications } from "@/features/dictation/composer-dictation-notifications";
import { useDictationRecordingNavigation } from "@/features/dictation/dictation-recording-navigation";
import { useComposerDictationCapabilityState } from "@/features/dictation/use-composer-dictation-capability-state";
import {
  supportsComposerDictation,
  useComposerDictation,
  useComposerDictationHold,
  type ComposerDictationController,
} from "@/features/local-conversation/view/composer/use-composer-dictation";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/features/local-conversation/view/composer/composer-prompt-editor";
import { useComposerDictationDraft } from "@/features/local-conversation/view/composer/use-composer-dictation-draft";
import { resolveComposerGlobalDictationAdmission } from "@/features/local-conversation/view/composer/composer-global-dictation-admission";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import { useCommandKeymapState } from "@/lib/use-command-keymap-state";
import {
  createCommandKeymapState,
  formatAcceleratorAriaKeyShortcut,
  formatAcceleratorLabel,
  resolveCommandShortcutPresentation,
} from "../../../shared/command-keybindings";
import { cn } from "@/lib/utils";
import { isEmptyInboxDraft, type InboxDraft } from "./inbox-capture-state";
import { MAX_INBOX_TITLE_LENGTH } from "../../../shared/schemas/inbox";

import { useInboxReplyDestination } from "./use-inbox-reply-destination";
import { InboxMessageAgentPicker, type InboxAgents } from "./inbox-agent-picker";
import type { InboxReplyDestination } from "../../../shared/inbox";

/** Runs the composer's alternate action, such as starting the work now. */
const ALTERNATE_ACCELERATOR = "CmdOrCtrl+Enter";

/**
 * The capture owner persists drafts and each submission before clearing this input. Images
 * pasted, dropped, or picked are imported as Library Files and attached after the text. A
 * message is named for it unless its sender gives a title, on a line above the text that its
 * host opens; a title already in the draft always shows, so it is never sent unseen.
 *
 * It has a chat composer's rows: the text above, the controls beneath. The text area sizes to
 * what it holds and scrolls by itself once full, so a title stays in view above it.
 *
 * Where its host offers it, `Cmd/Ctrl+Enter` or the Start control sends the message with a
 * request to start its work now; a reply is always just sent.
 */
export function InboxComposer({
  onSend,
  fieldLabel,
  sendLabel,
  alternate,
  leadingAccessory,
  agentChoice,
  draft,
  onDraftChange,
  images,
  disabled = false,
  readOnly = false,
  focusToken,
  placeholder,
  titleOpen = false,
  onTitleOpenChange,
  visible = true,
  dictateToken,
  instructing,
}: {
  readonly onSend: () => Promise<unknown>;
  /** What the text field is for; an Inbox's composer messages that Inbox. */
  readonly fieldLabel?: string;
  /** What `Enter` does here, as Send names it; an Inbox's composer sends to that Inbox. */
  readonly sendLabel?: string;
  /**
   * The other thing this composer can do with a message, on `Cmd/Ctrl+Enter` and a control beside
   * Send: starting its work from an Inbox, saving it to the Inbox from Mini. A reply is always
   * just sent.
   */
  readonly alternate?: {
    readonly label: string;
    readonly icon: ComponentType<{ readonly className?: string }>;
    readonly run: () => Promise<unknown>;
  };
  /** A control that belongs with the message, beside `Add photos`. */
  readonly leadingAccessory?: ReactNode;
  /**
   * What a new message's work runs on, chosen beside Send as a chat's model is; a reply goes to
   * its chat and offers none. `sends` says whether Send saves the message or starts its chat.
   */
  readonly agentChoice?: {
    readonly agents: InboxAgents;
    readonly sends: "capture" | "start";
  };
  readonly draft: InboxDraft;
  /** Applied to the draft as it is when written, since an image import finishes later. */
  readonly onDraftChange: (change: (draft: InboxDraft) => InboxDraft) => void;
  /** Null until the Inbox can import images. */
  readonly images: MessageImageAccess | null;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  /** Changing this value focuses the composer, for example after a keyboard shortcut. */
  readonly focusToken?: number;
  readonly placeholder?: string;
  /** Shows the title line even while it is empty; opening it moves the keyboard there. */
  readonly titleOpen?: boolean;
  readonly onTitleOpenChange?: (open: boolean) => void;
  /**
   * False while its host keeps it mounted out of sight; speech being recorded then finishes
   * into the draft, as when a Composer leaves the screen.
   */
  readonly visible?: boolean;
  /** Changing this value starts dictation, for a host's own Dictate control. */
  readonly dictateToken?: number;
  /**
   * Set while the text is addressed to Nodex instead of the Inbox: one sentence on how to handle
   * the rows named, which Nodex follows when it advises them again. Nothing is captured.
   */
  readonly instructing?: {
    /** The rows the instruction is for, such as `the Inbox` or `4 selected`. */
    readonly rows: string;
    readonly onStop: () => void;
  };
}) {
  const intl = useIntl();
  const observedDestination = useInboxReplyDestination(draft.replyTo?.pageId, draft.text);
  const replyDestination =
    draft.replyTo?.turnEpisode && observedDestination?.kind === "nodex"
      ? { ...observedDestination, kind: "unavailable" as const }
      : observedDestination;
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const showTitle = titleOpen || draft.title !== "";
  const input = useMessageImageInput({
    access: readOnly ? null : images,
    onImported: (added: readonly MessageDraftImage[]) =>
      onDraftChange((current) => ({ ...current, images: [...current.images, ...added] })),
  });
  // A reply the host says it cannot deliver names where to continue instead of offering Send.
  const canSend =
    !disabled &&
    replyDestination?.kind !== "unavailable" &&
    !input.importing &&
    !isEmptyInboxDraft(draft);
  // A reply goes to its chat and an instruction to Nodex; only a new message can also start work.
  const alternateOffered = alternate !== undefined && !draft.replyTo && !instructing;
  const sendDisabled = disabled || readOnly || input.importing;

  const focusedTokenRef = useRef<{ token: number | undefined } | null>(null);
  useLayoutEffect(() => {
    if (!focusToken || focusedTokenRef.current?.token === focusToken) return;
    editorRef.current?.focus();
    if (editorOwnsFocus(editorRef.current)) focusedTokenRef.current = { token: focusToken };
  }, [focusToken]);

  // An opened title takes the keyboard as it appears, before another keystroke reaches the text.
  const titleWasOpen = useRef(titleOpen);
  useLayoutEffect(() => {
    if (titleOpen && !titleWasOpen.current) titleRef.current?.focus();
    titleWasOpen.current = titleOpen;
  }, [titleOpen]);

  const sendDraft = async (useAlternate = false) => {
    if (!canSend) return;
    await (useAlternate && alternate ? alternate.run() : onSend());
    onTitleOpenChange?.(false);
    editorRef.current?.focus();
  };
  // The alternate action asked for while speech is still being transcribed applies once its text
  // is in.
  const alternateAfterTranscript = useRef(false);
  const sendTranscript = () => {
    const useAlternate = alternateAfterTranscript.current;
    alternateAfterTranscript.current = false;
    return sendDraft(useAlternate);
  };

  const {
    dictation,
    supported: dictationSupported,
    microphoneBusy,
    inlineDictation,
    prepareDictation,
  } = useInboxComposerDictation({
    editorRef,
    text: draft.text,
    onDraftChange,
    sendDraft: sendTranscript,
    sendDisabled,
    readOnly,
  });
  const openVoiceSettings = useDictationRecordingNavigation();
  const dictationActive = dictation.isDictating || dictation.isTranscribing;
  const showBufferedDictation = dictationActive && !inlineDictation;
  const preserveEditorFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button === 0 && editorOwnsFocus(editorRef.current)) event.preventDefault();
  };

  const submit = async (event?: FormEvent, useAlternate = false) => {
    event?.preventDefault();
    if (dictation.isStarting) return;
    if (dictationActive) {
      if (sendDisabled) return;
      alternateAfterTranscript.current = useAlternate && alternate !== undefined;
      dictation.stopDictation("send");
      return;
    }
    await sendDraft(useAlternate);
  };

  const {
    isDictating,
    isStarting: dictationStarting,
    startDictation,
    stopDictation,
    cancelDictation,
  } = dictation;
  // A host's Dictate control records as this composer's microphone button does, once the
  // composer is on screen to show it.
  const dictatedToken = useRef(dictateToken);
  useEffect(() => {
    if (!visible || !dictateToken || dictatedToken.current === dictateToken) return;
    dictatedToken.current = dictateToken;
    if (!dictationSupported || readOnly || microphoneBusy || dictationActive) return;
    prepareDictation();
    void startDictation();
  }, [
    visible,
    dictateToken,
    dictationSupported,
    readOnly,
    microphoneBusy,
    dictationActive,
    prepareDictation,
    startDictation,
  ]);
  // Each recording starts as a plain send until the alternate is asked for again.
  useEffect(() => {
    if (dictationStarting) alternateAfterTranscript.current = false;
  }, [dictationStarting]);
  useEffect(() => {
    if (visible) return;
    if (isDictating) stopDictation("insert");
    else if (dictationStarting) cancelDictation();
  }, [visible, isDictating, dictationStarting, stopDictation, cancelDictation]);

  const stopReplying = () => onDraftChange((current) => ({ ...current, replyTo: null }));

  const handleKeyDown = (event: KeyboardEvent): boolean => {
    if (event.isComposing) return false;
    if (event.key === "Escape" && (dictation.isStarting || dictationActive)) {
      event.stopPropagation();
      dictation.cancelDictation();
      return true;
    }
    // Escape in an empty reply or instruction lets go of whom it addresses, the way it was taken up.
    if (event.key === "Escape" && (draft.replyTo || instructing) && draft.text === "") {
      event.stopPropagation();
      if (instructing) instructing.onStop();
      else stopReplying();
      return true;
    }
    if (event.key !== "Enter" || event.shiftKey) return false;
    void submit(undefined, alternateOffered && (event.metaKey || event.ctrlKey));
    return true;
  };

  const handleTitleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      editorRef.current?.focus();
      return;
    }
    // An empty title steps aside the way it came, back to the message.
    if ((event.key === "Backspace" || event.key === "Escape") && draft.title === "") {
      event.preventDefault();
      event.stopPropagation();
      onTitleOpenChange?.(false);
      editorRef.current?.focus();
    }
  };

  return (
    <form
      data-testid="inbox-composer"
      data-inbox-composer
      onSubmit={(event) => void submit(event)}
      data-file-drop-active={input.dropActive ? "true" : "false"}
      {...input.dropTarget}
      className={cn(
        "relative flex flex-col",
        COMPOSER_SURFACE_CLASS_NAME,
        input.dropActive && COMPOSER_DROP_TARGET_CLASS_NAME,
      )}
    >
      {instructing ? (
        <div
          data-testid="inbox-composer-instructing"
          className="flex min-w-0 items-center gap-1.5 pt-0.5 pr-1 pl-3 text-xs text-token-description-foreground"
        >
          <NodexLogoMarkIcon monochrome className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {intl.formatMessage({
              id: "inbox.inboxComposer.tellingNodexHowToHandle",
              defaultMessage: "Telling Nodex how to handle",
            })}{" "}
            <span className="text-token-foreground">{instructing.rows}</span>
          </span>
          <NodexTooltip
            tooltipContent={intl.formatMessage({
              id: "inbox.inboxComposer.stopTellingNodex",
              defaultMessage: "Back to the Inbox",
            })}
            side="top"
          >
            <button
              type="button"
              aria-label={intl.formatMessage({
                id: "inbox.inboxComposer.stopTellingNodex",
                defaultMessage: "Back to the Inbox",
              })}
              onClick={instructing.onStop}
              className="cursor-interaction ml-auto flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-token-foreground/5 hover:text-token-foreground"
            >
              <CloseIcon className="icon-2xs" />
            </button>
          </NodexTooltip>
        </div>
      ) : draft.replyTo ? (
        <div
          data-testid="inbox-composer-reply"
          className="flex min-w-0 items-center gap-1.5 pt-0.5 pr-1 pl-3 text-xs text-token-description-foreground"
        >
          {!draft.replyTo.turnEpisode ? (
            <NodexLogoMarkIcon monochrome className="size-3.5 shrink-0" />
          ) : null}
          <span className="min-w-0 truncate">
            {intl.formatMessage({
              id: "inbox.inboxComposer.replyingTo",
              defaultMessage: "Replying to",
            })}{" "}
            <span className="text-token-foreground">{draft.replyTo.label}</span>
          </span>
          {replyDestination ? (
            <span
              className="max-w-1/2 min-w-0 shrink-0 truncate"
              aria-label={intl.formatMessage({
                id: "inbox.inboxComposer.replyDestination",
                defaultMessage: "Reply destination",
              })}
            >
              <ReplyDestinationPhrase destination={replyDestination} />
            </span>
          ) : null}
          <NodexTooltip
            tooltipContent={intl.formatMessage({
              id: "inbox.inboxComposer.stopReplying",
              defaultMessage: "Stop replying",
            })}
            side="top"
          >
            <button
              type="button"
              aria-label={intl.formatMessage({
                id: "inbox.inboxComposer.stopReplying",
                defaultMessage: "Stop replying",
              })}
              onClick={stopReplying}
              className="cursor-interaction ml-auto flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-token-foreground/5 hover:text-token-foreground"
            >
              <CloseIcon className="icon-2xs" />
            </button>
          </NodexTooltip>
        </div>
      ) : null}
      <ComposerAttachments>
        <MessageImageRow
          images={draft.images}
          input={input}
          readAuthority={images?.readAuthority ?? null}
          onRemove={(fileId) =>
            onDraftChange((current) => ({
              ...current,
              images: current.images.filter((image) => image.fileId !== fileId),
            }))
          }
        />
      </ComposerAttachments>
      <ComposerDictationRecovery dictation={dictation} onOpenVoiceSettings={openVoiceSettings} />
      <ComposerAdaptiveFooter
        layout="multiline"
        input={
          <ComposerInput layout="multiline">
            {showTitle ? (
              <input
                ref={titleRef}
                aria-label={intl.formatMessage({
                  id: "inbox.inboxComposer.messageTitle",
                  defaultMessage: "Message title",
                })}
                placeholder={intl.formatMessage({
                  id: "inbox.inboxComposer.title",
                  defaultMessage: "Title",
                })}
                readOnly={readOnly}
                value={draft.title}
                maxLength={MAX_INBOX_TITLE_LENGTH}
                onChange={(event) => {
                  const title = event.currentTarget.value;
                  onDraftChange((current) => ({ ...current, title }));
                }}
                onKeyDown={handleTitleKeyDown}
                className={cn(
                  COMPOSER_PROMPT_TEXT_CLASS_NAME,
                  "block w-full bg-transparent pb-1 font-semibold outline-none placeholder:font-normal placeholder:text-token-input-placeholder-foreground placeholder:opacity-50",
                )}
              />
            ) : null}
            <ComposerPromptEditor
              ref={editorRef}
              label={
                fieldLabel ??
                intl.formatMessage({
                  id: "inbox.inboxComposer.messageYourInbox",
                  defaultMessage: "Message your Inbox",
                })
              }
              chatComposer={false}
              disabled={readOnly}
              // Opening a title takes the room of the text's second line, not the page's.
              compact={showTitle}
              // The Inbox reads words; only a chat has commands, files and skills to offer.
              allowSlashCommands={false}
              allowMentions={false}
              value={draft.text}
              placeholder={
                instructing
                  ? intl.formatMessage({
                      id: "inbox.inboxComposer.howShouldNodexHandle",
                      defaultMessage: "Say how, such as: send CI follow-ups back to their chats",
                    })
                  : draft.replyTo?.turnEpisode
                    ? intl.formatMessage({
                        id: "inbox.inboxComposer.replyToChat",
                        defaultMessage: "Reply to chat…",
                      })
                    : draft.replyTo
                      ? intl.formatMessage({
                          id: "inbox.inboxComposer.replyToNodex",
                          defaultMessage: "Reply to Nodex…",
                        })
                      : (placeholder ??
                        intl.formatMessage({
                          id: "inbox.inboxComposer.dropAThoughtTaskOr",
                          defaultMessage: "Drop a thought, task, or question…",
                        }))
              }
              onChange={(text) => onDraftChange((current) => ({ ...current, text }))}
              onPasteFiles={input.onPasteFiles}
              onKeyDown={handleKeyDown}
            />
          </ComposerInput>
        }
        leadingControls={
          showBufferedDictation ? null : (
            <div className="flex min-w-0 items-center gap-1">
              {/* An instruction to Nodex is one sentence; it carries no images. */}
              {images && !instructing ? (
                <MessageImagePicker
                  onFiles={input.add}
                  choose={images.chooseImages}
                  disabled={readOnly}
                />
              ) : null}
              {leadingAccessory}
            </div>
          )
        }
        trailingControls={
          <div
            className={
              showBufferedDictation
                ? "flex items-center gap-2"
                : "flex items-center justify-end gap-2"
            }
          >
            {agentChoice && !draft.replyTo && !instructing && !showBufferedDictation ? (
              <InboxMessageAgentPicker
                agents={agentChoice.agents}
                sends={agentChoice.sends}
                value={draft.agent ?? null}
                disabled={readOnly}
                onChange={(agent) => onDraftChange((current) => ({ ...current, agent }))}
              />
            ) : null}
            {dictationSupported ? (
              <InboxDictateButton
                dictation={dictation}
                inlineDictation={inlineDictation}
                show={!showBufferedDictation}
                disabled={readOnly || microphoneBusy}
                editorRef={editorRef}
                onStart={prepareDictation}
                preserveEditorFocus={preserveEditorFocus}
              />
            ) : null}
            {showBufferedDictation ? (
              <ComposerBufferedDictationControls
                dictation={dictation}
                preserveEditorFocus={preserveEditorFocus}
                sendDisabled={sendDisabled}
              />
            ) : dictationActive ? (
              <ComposerDictationSendButton
                dictation={dictation}
                label={intl.formatMessage({
                  id: "conversation.localConversationThreadComposer.transcribeAndSend",
                  defaultMessage: "Transcribe and send",
                })}
                preserveEditorFocus={preserveEditorFocus}
                disabled={sendDisabled}
              />
            ) : (
              <>
                {alternate && alternateOffered ? (
                  <ComposerAlternateButton
                    label={alternate.label}
                    icon={alternate.icon}
                    disabled={!canSend}
                    onRun={() => void submit(undefined, true)}
                  />
                ) : null}
                <NodexTooltip
                  tooltipContent={
                    draft.replyTo?.turnEpisode
                      ? intl.formatMessage({
                          id: "inbox.inboxComposer.sendReply",
                          defaultMessage: "Send reply",
                        })
                      : (sendLabel ??
                        intl.formatMessage({
                          id: "inbox.inboxComposer.sendToInbox",
                          defaultMessage: "Send to Inbox",
                        }))
                  }
                  shortcutLabel="↵"
                  side="top"
                >
                  <button
                    type="submit"
                    aria-label={
                      draft.replyTo?.turnEpisode
                        ? intl.formatMessage({
                            id: "inbox.inboxComposer.sendReply",
                            defaultMessage: "Send reply",
                          })
                        : (sendLabel ??
                          intl.formatMessage({
                            id: "inbox.inboxComposer.sendToInbox",
                            defaultMessage: "Send to Inbox",
                          }))
                    }
                    disabled={!canSend}
                    className={cn(
                      COMPOSER_PRIMARY_ACTION_BUTTON_CLASS_NAME,
                      !canSend && "opacity-50",
                    )}
                  >
                    <UpArrowIcon className="icon-sm" />
                  </button>
                </NodexTooltip>
              </>
            )}
          </div>
        }
      />
    </form>
  );
}
/** The composer's alternate action, beside Send; `Cmd/Ctrl+Enter` does the same. */
function ComposerAlternateButton({
  label,
  icon: Icon,
  disabled,
  onRun,
}: {
  readonly label: string;
  readonly icon: ComponentType<{ readonly className?: string }>;
  readonly disabled: boolean;
  readonly onRun: () => void;
}) {
  const platform = resolveCodexRendererCommandPlatform();
  return (
    <NodexTooltip
      tooltipContent={label}
      shortcutLabel={formatAcceleratorLabel(ALTERNATE_ACCELERATOR, platform)}
      side="top"
    >
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={
          formatAcceleratorAriaKeyShortcut(ALTERNATE_ACCELERATOR, platform) ?? undefined
        }
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onRun}
        className={cn(COMPOSER_FOOTER_GHOST_ICON_BUTTON_CLASS_NAME, disabled && "opacity-50")}
      >
        <Icon className="icon-sm" />
      </button>
    </NodexTooltip>
  );
}

function editorOwnsFocus(editor: ComposerPromptEditorHandle | null): boolean {
  const element = editor?.getElement();
  return element != null && element.ownerDocument.activeElement === element;
}

function InboxDictateButton({
  dictation,
  inlineDictation,
  show,
  disabled,
  editorRef,
  onStart,
  preserveEditorFocus,
}: {
  readonly dictation: ComposerDictationController;
  readonly inlineDictation: boolean;
  readonly show: boolean;
  readonly disabled: boolean;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly onStart: () => void;
  readonly preserveEditorFocus: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const keymap = useCommandKeymapState().data;
  useComposerDictationHold({
    enabled: !disabled,
    keymap,
    canStart: () =>
      !dictation.isStarting &&
      !dictation.isDictating &&
      !dictation.isTranscribing &&
      resolveComposerGlobalDictationAdmission({
        visible: true,
        editor: editorRef.current?.getElement() ?? null,
      }) === null,
    startDictation: dictation.startDictation,
    stopDictation: dictation.stopDictation,
  });
  if (!show) return null;
  const displayKeymap =
    keymap ?? createCommandKeymapState({}, resolveCodexRendererCommandPlatform());
  return (
    <ComposerDictateButton
      dictation={dictation}
      supported
      inlineDictation={inlineDictation}
      disabled={disabled}
      shortcutLabel={
        resolveCommandShortcutPresentation(displayKeymap, "composerDictationHold")?.label
      }
      onStart={onStart}
      onMouseDown={preserveEditorFocus}
    />
  );
}

interface DictationSend {
  readonly text: string;
  readonly signal?: AbortSignal;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

function useInboxComposerDictation({
  editorRef,
  text,
  onDraftChange,
  sendDraft,
  sendDisabled,
  readOnly,
}: {
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly text: string;
  readonly onDraftChange: (change: (draft: InboxDraft) => InboxDraft) => void;
  readonly sendDraft: () => Promise<void>;
  readonly sendDisabled: boolean;
  readonly readOnly: boolean;
}) {
  const state = useComposerDictationCapabilityState(supportsComposerDictation());
  const supported = state?.isEnabled === true && state.capabilities.composer;
  const microphoneBusy = state?.capabilities.microphoneOwner === "realtime-voice";
  const streaming = state?.capabilities.streaming;
  const [targetId] = useState(() => `inbox-composer:${crypto.randomUUID()}`);
  const notify = useComposerDictationNotifications();
  const attached = useRef(false);
  const latestText = useRef(text);
  const pendingSend = useRef<DictationSend | null>(null);
  const [sendRequest, setSendRequest] = useState<DictationSend | null>(null);
  const speech = useComposerDictationDraft({
    editorRef,
    readDraft: () => latestText.current,
    writeDraft: (next) => {
      const before = latestText.current;
      latestText.current = next;
      // What was written elsewhere since this composer closed is newer than its speech.
      onDraftChange((current) => (current.text === before ? { ...current, text: next } : current));
    },
  });

  useLayoutEffect(() => {
    latestText.current = text;
  }, [text]);

  useLayoutEffect(() => {
    attached.current = true;
    return () => {
      attached.current = false;
      pendingSend.current?.resolve();
      pendingSend.current = null;
    };
  }, []);

  const performSend = useEffectEvent((request: DictationSend) => {
    if (pendingSend.current !== request) return;
    pendingSend.current = null;
    if (request.signal?.aborted || request.text !== text || sendDisabled) {
      request.resolve();
      return;
    }
    void sendDraft().then(request.resolve, request.reject);
  });
  useEffect(() => {
    if (sendRequest) performSend(sendRequest);
  }, [sendRequest]);

  const dictation = useComposerDictation({
    enabled: supported,
    microphoneBusy,
    soundsEnabled: state?.capabilities.sounds,
    streamingAvailability: streaming,
    globalTarget: {
      id: targetId,
      priority: 10,
      admission: () =>
        readOnly
          ? "unavailable"
          : resolveComposerGlobalDictationAdmission({
              visible: true,
              editor: editorRef.current?.getElement() ?? null,
            }),
    },
    transcript: speech.transcript,
    onTranscriptInsert: async (transcript) => {
      await speech.insert(transcript);
    },
    onTranscriptSend: async (transcript, signal) => {
      const text = await speech.insert(transcript);
      if (text === null || signal?.aborted || !attached.current) return;
      // The host may close over its draft. Submit only after it commits the inserted text.
      await new Promise<void>((resolve, reject) => {
        const request = { text, signal, resolve, reject };
        pendingSend.current = request;
        setSendRequest(request);
      });
    },
    onTranscriptAppend: async (transcript) => speech.append(transcript),
    ...notify,
  });

  const prepareDictation = () => {
    const editor = editorRef.current;
    if (editor && !editorOwnsFocus(editor)) editor.focusAtEnd();
  };

  return {
    dictation,
    supported,
    microphoneBusy,
    inlineDictation: streaming === "available",
    prepareDictation,
  };
}

/** Where a reply to a Nodex post will go, phrased after the post it replies to. */
function ReplyDestinationPhrase({ destination }: { readonly destination: InboxReplyDestination }) {
  const intl = useIntl();
  const chat = destination.chat ? (
    <span className="text-token-foreground">{destination.chat.title}</span>
  ) : null;
  if (destination.kind === "unavailable" && destination.reason) return <>· {destination.reason}</>;
  if (destination.kind === "unavailable")
    return (
      <>
        <FormattedMessage
          id="inbox.inboxComposer.openChatToContinue"
          defaultMessage="· Open chat to continue"
        />
      </>
    );
  if (destination.kind === "nodex" || !chat)
    return (
      <>
        <FormattedMessage
          id="inbox.inboxComposer.nodexRoutesIt"
          defaultMessage="· Nodex routes it"
        />
      </>
    );
  if (destination.kind === "answer")
    return (
      <>
        {intl.formatMessage(
          { id: "inbox.inboxComposer.answersChat", defaultMessage: "· answers {chat}’s question" },
          { chat },
        )}
      </>
    );
  return (
    <>
      {intl.formatMessage(
        { id: "inbox.inboxComposer.goesToChat", defaultMessage: "· goes to {chat}" },
        { chat },
      )}
    </>
  );
}
