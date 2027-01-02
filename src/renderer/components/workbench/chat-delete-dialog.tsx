import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { NodexButton } from "@/components/ui/button";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexCheckbox } from "@/components/ui/settings";
import {
  deleteSentFilesAtom,
  planChatDeletion,
  readChatDeletionImpact,
  type ChatDeletionPlan,
  type ChatFork,
  type ChatToDelete,
} from "@/lib/chat-deletion";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { usePersistedAtomValue, useSetPersistedAtom } from "@/lib/maitai";
import type { ModalCloseProps } from "@/lib/modal-registry";
import { queryKeys } from "@/lib/query-keys";

const SECONDARY_TEXT = "text-sm text-token-description-foreground";
const CHAT_LIST =
  "max-h-48 divide-y divide-token-border overflow-y-auto rounded-lg border border-token-border text-sm";

/**
 * Asks before chats are deleted for good. It says which forks still use a chat's history while
 * there is still a choice, and asks what happens to the files the person sent.
 */
export function ChatDeleteDialog({
  chats,
  title,
  sideChat = false,
  onOpenFork,
  onDelete,
  onClose,
}: ModalCloseProps & {
  readonly chats: readonly ChatToDelete[];
  /** Names a group of chats. A single chat is named by its own title. */
  readonly title?: string;
  readonly sideChat?: boolean;
  readonly onOpenFork?: (fork: ChatFork) => void;
  /** Deletes what the plan names and reports a failure itself. */
  readonly onDelete: (plan: ChatDeletionPlan, keepFiles: boolean) => Promise<void>;
}) {
  const intl = useIntl();
  const impact = useQuery({
    queryKey: queryKeys.agentRuntime.chatDeletion(chats.map((chat) => chat.id)),
    queryFn: () => readChatDeletionImpact(chats),
    gcTime: 0,
  });
  const remembered = usePersistedAtomValue(deleteSentFilesAtom).value;
  const remember = useSetPersistedAtom(deleteSentFilesAtom);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteFiles = chosen ?? remembered;
  const single = chats.length === 1 ? chats[0]! : null;
  const plan = impact.data ? planChatDeletion(chats, impact.data, single !== null) : null;
  const forks = single
    ? (impact.data?.find((entry) => entry.sessionId === single.id)?.forks ?? [])
    : [];
  const count = plan?.chats.length ?? chats.length;

  const confirm = async () => {
    if (!plan) return;
    setDeleting(true);
    // A choice that cannot be stored still holds for this deletion.
    if (plan.fileCount > 0) void remember(deleteFiles).catch(() => undefined);
    await onDelete(plan, plan.fileCount > 0 && !deleteFiles);
    onClose();
  };

  return (
    <NodexDialog open onOpenChange={(open) => !open && !deleting && onClose()}>
      <NodexDialogContent size="compact" showCloseButton={false}>
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {single === null ? (
                title
              ) : forks.length > 0 ? (
                <FormattedMessage
                  id="workbench.chatDeleteDialog.forksTitle"
                  defaultMessage="{count, plural, one {# fork still uses} other {# forks still use}} “{title}”"
                  values={{ count: forks.length, title: single.title }}
                />
              ) : (
                <FormattedMessage
                  id="workbench.chatDeleteDialog.title"
                  defaultMessage="Delete “{title}”?"
                  values={{ title: single.title }}
                />
              )}
            </NodexDialogTitle>
            {single !== null || count > 0 ? (
              <NodexDialogDescription>
                {forks.length > 0 ? (
                  <FormattedMessage
                    id="workbench.chatDeleteDialog.forksDescription"
                    defaultMessage="{count, plural, one {Its} other {Their}} history starts in this chat. Delete {count, plural, one {the fork} other {the forks}} first, or delete everything together."
                    values={{ count: forks.length }}
                  />
                ) : sideChat ? (
                  <FormattedMessage
                    id="workbench.chatDeleteDialog.sideChatDescription"
                    defaultMessage="This permanently deletes the side chat. Original files on your computer aren’t affected."
                  />
                ) : single !== null ? (
                  <FormattedMessage
                    id="workbench.chatDeleteDialog.description"
                    defaultMessage="This permanently deletes the chat and its side chats. Original files on your computer aren’t affected."
                  />
                ) : (
                  <FormattedMessage
                    id="workbench.chatDeleteDialog.groupDescription"
                    defaultMessage="This permanently deletes {count, plural, one {# chat and its side chats} other {# chats and their side chats}}. Original files on your computer aren’t affected."
                    values={{ count }}
                  />
                )}
              </NodexDialogDescription>
            ) : null}
          </NodexDialogHeader>
          {forks.length > 0 ? (
            <NodexDialogBody>
              <ul className={CHAT_LIST}>
                {forks.map((fork) => (
                  <li key={fork.sessionId} className="flex items-center gap-3 py-1.5 pr-1.5 pl-3">
                    <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{fork.title}</span>
                    {onOpenFork ? (
                      <NodexButton
                        size="toolbar"
                        variant="secondary"
                        disabled={deleting}
                        aria-label={intl.formatMessage(
                          {
                            id: "workbench.chatDeleteDialog.openFork",
                            defaultMessage: "Open {title}",
                          },
                          { title: fork.title },
                        )}
                        onClick={() => {
                          onClose();
                          onOpenFork(fork);
                        }}
                      >
                        <FormattedMessage
                          id="workbench.chatDeleteDialog.open"
                          defaultMessage="Open"
                        />
                      </NodexButton>
                    ) : null}
                  </li>
                ))}
              </ul>
            </NodexDialogBody>
          ) : null}
          {single === null && plan && plan.held.length > 0 ? (
            <NodexDialogBody className="gap-2">
              <p className="text-sm">
                <FormattedMessage
                  id="workbench.chatDeleteDialog.held"
                  defaultMessage="{count, plural, one {# chat stays, because a fork still uses its history:} other {# chats stay, because forks still use their history:}}"
                  values={{ count: plan.held.length }}
                />
              </p>
              <ul className={CHAT_LIST}>
                {plan.held.map(({ chat, forks: users }) => (
                  <li key={chat.id} className="flex flex-col px-3 py-1.5">
                    <span className="line-clamp-2 wrap-anywhere">{chat.title}</span>
                    <span className="line-clamp-2 wrap-anywhere text-token-description-foreground">
                      <FormattedMessage
                        id="workbench.chatDeleteDialog.heldBy"
                        defaultMessage="Used by {forks}"
                        values={{ forks: intl.formatList(users.map((fork) => `“${fork.title}”`)) }}
                      />
                    </span>
                  </li>
                ))}
              </ul>
            </NodexDialogBody>
          ) : null}
          {plan && plan.fileCount > 0 ? (
            <NodexDialogBody>
              <label className="flex cursor-interaction items-start gap-2 text-sm">
                <NodexCheckbox
                  className="mt-0.5"
                  checked={deleteFiles}
                  disabled={deleting}
                  onCheckedChange={setChosen}
                />
                <span className="flex min-w-0 flex-col">
                  <FormattedMessage
                    id="workbench.chatDeleteDialog.deleteFiles"
                    defaultMessage="Also delete the {count, plural, one {file} other {# files}} you sent in {chats, plural, one {it} other {them}}"
                    values={{ count: plan.fileCount, chats: count }}
                  />
                  <span className="text-token-description-foreground">
                    <FormattedMessage
                      id="workbench.chatDeleteDialog.keepFiles"
                      defaultMessage="Leave unchecked to keep {count, plural, one {it} other {them}} in the Library"
                      values={{ count: plan.fileCount }}
                    />
                  </span>
                </span>
              </label>
            </NodexDialogBody>
          ) : null}
          {plan && plan.historyKeptBy.length > 0 ? (
            <NodexDialogBody>
              <p className={SECONDARY_TEXT}>
                <FormattedMessage
                  id="workbench.chatDeleteDialog.historyKeptBy"
                  defaultMessage="Nodex can’t delete the history {agents} may keep."
                  values={{ agents: intl.formatList(plan.historyKeptBy) }}
                />
              </p>
            </NodexDialogBody>
          ) : null}
          {impact.isError ? (
            <NodexDialogBody>
              <div className="flex items-center justify-between gap-3">
                <p role="alert" className="text-sm text-token-error-foreground">
                  <FormattedMessage
                    id="workbench.chatDeleteDialog.checkFailed"
                    defaultMessage="Couldn’t check for forks and files."
                  />
                </p>
                <NodexButton
                  size="toolbar"
                  variant="secondary"
                  disabled={impact.isFetching}
                  onClick={() => void impact.refetch()}
                >
                  <FormattedMessage id="workbench.chatDeleteDialog.retry" defaultMessage="Retry" />
                </NodexButton>
              </div>
            </NodexDialogBody>
          ) : null}
          <NodexDialogFooter>
            {impact.isPending ? (
              <p
                role="status"
                className={`mr-auto opacity-100 transition-opacity delay-300 starting:opacity-0 ${SECONDARY_TEXT}`}
              >
                <FormattedMessage
                  id="workbench.chatDeleteDialog.checking"
                  defaultMessage="Checking forks and files…"
                />
              </p>
            ) : null}
            <NodexDialogAction disabled={deleting} onClick={onClose}>
              <FormattedMessage id="workbench.chatDeleteDialog.cancel" defaultMessage="Cancel" />
            </NodexDialogAction>
            <NodexDialogAction
              tone="danger"
              disabled={deleting || count === 0 || plan === null}
              onClick={() => void confirm()}
            >
              {deleting ? (
                <FormattedMessage
                  id="workbench.chatDeleteDialog.deleting"
                  defaultMessage="Deleting…"
                />
              ) : forks.length > 0 ? (
                <FormattedMessage
                  id="workbench.chatDeleteDialog.deleteAll"
                  defaultMessage="Delete all {count} chats"
                  values={{ count }}
                />
              ) : (
                <FormattedMessage id="workbench.chatDeleteDialog.delete" defaultMessage="Delete" />
              )}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}
