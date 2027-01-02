import { presentSessionTitle } from "@/lib/session-title-presentation";
import { settingsMessages } from "./workbench-settings-search-catalog";
import { defineMessages, getIntl, useIntl } from "@/lib/i18n";
import { projectAutomationPromptPreview } from "../../../shared/automation-heartbeat";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { startTransition, useEffect, useEffectEvent, useState } from "react";
import { Archive16Icon, DeleteIcon } from "@/components/shared/icons";
import { NodexOptionPicker, NodexSettingsDropdownTrigger } from "@/components/ui/dropdown";
import { NodexButton } from "@/components/ui/button";
import { NodexSettingsPageSurface, NodexSettingsSection } from "@/components/ui/settings";
import { toast } from "@/components/ui/toast";
import { subscribeCodexEvents, subscribeProjectSessionChanges } from "@/lib/api";
import { isHostedChat } from "@/lib/hosted-chat";
import { deleteChats, type ChatDeletionPlan } from "@/lib/chat-deletion";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { workspaceSessionCommands } from "@/lib/workspace-catalog-commands";
import { readArchivedChats, unarchiveChat } from "@/lib/workbench-settings-runtime";
import { isCodexAgentBackendBinding } from "../../../shared/agent-backend";
import type { CodexSidebarSnapshot, CodexSidebarThreadItem } from "../../../shared/types";
import { ChatDeleteDialog } from "./chat-delete-dialog";
import { keptFilesNotice } from "./kept-files-notice";
import type { SettingsSectionPageProps } from "./workbench-settings-page-registry";

const GROUPING_LABELS = defineMessages({
  project: { id: "settings.archivedChats.project", defaultMessage: "Project" },
  none: { id: "settings.archivedChats.none", defaultMessage: "None" },
});
const SORT_LABELS = defineMessages({
  updated: { id: "settings.archivedChats.updated", defaultMessage: "Updated" },
  created: { id: "settings.archivedChats.created", defaultMessage: "Created" },
});

type ArchivedChatGrouping = keyof typeof GROUPING_LABELS;
type ArchivedChatSort = keyof typeof SORT_LABELS;

interface DeleteConfirmation {
  /** Names a group of chats; a single chat names itself. */
  readonly title?: string;
  readonly chats: readonly CodexSidebarThreadItem[];
}

interface ArchivedChatGroup {
  readonly id: string;
  readonly label: string;
  readonly chats: readonly CodexSidebarThreadItem[];
}

function timestampMs(value: number): number {
  return value < 10_000_000_000 ? value * 1_000 : value;
}

function chatTitle(chat: CodexSidebarThreadItem, intl = getIntl()): string {
  const title = projectAutomationPromptPreview(chat.title).trim();
  if (title) return presentSessionTitle(title, intl);
  return (
    projectAutomationPromptPreview(chat.preview).trim() ||
    intl.formatMessage({
      id: "settings.archivedChats.untitledChat",
      defaultMessage: "Untitled chat",
    })
  );
}

function isNativeThreadChat(chat: CodexSidebarThreadItem): boolean {
  return isCodexAgentBackendBinding(chat.backendBinding) && !chat.runtimeBound;
}

const deletionId = (chat: CodexSidebarThreadItem): string =>
  isNativeThreadChat(chat) ? chat.threadId : requireSessionId(chat);

function requireSessionId(chat: CodexSidebarThreadItem): string {
  if (chat.sessionId) return chat.sessionId;
  throw new Error(`Archived ${chat.backendBinding.driver} chat has no durable Session identity.`);
}

export function selectArchivedRootChats(snapshot: CodexSidebarSnapshot): CodexSidebarThreadItem[] {
  return snapshot.items.filter((item) => item.archived && item.parentThreadId === null);
}

export function projectArchivedChatGroups(
  input: {
    readonly chats: readonly CodexSidebarThreadItem[];
    readonly grouping: ArchivedChatGrouping;
    readonly projectNames: ReadonlyMap<string, string>;
    readonly sort: ArchivedChatSort;
  },
  intl = getIntl(),
): ArchivedChatGroup[] {
  const timestamp = (chat: CodexSidebarThreadItem) =>
    input.sort === "created" ? chat.createdAt : (chat.recencyAt ?? chat.updatedAt);
  const sorted = input.chats.toSorted((left, right) => timestamp(right) - timestamp(left));
  if (input.grouping === "none") {
    return [
      {
        id: "all",
        label: intl.formatMessage(settingsMessages.archivedChatsArchivedChats),
        chats: sorted,
      },
    ];
  }

  const groups = new Map<string, CodexSidebarThreadItem[]>();
  for (const chat of sorted) {
    const id = chat.projectId ?? "projectless";
    const group = groups.get(id) ?? [];
    group.push(chat);
    groups.set(id, group);
  }
  return [...groups.entries()]
    .map(([id, chats]) => ({
      id,
      label:
        id === "projectless"
          ? intl.formatMessage({
              id: "settings.archivedChats.noProject",
              defaultMessage: "No project",
            })
          : (input.projectNames.get(id) ??
            intl.formatMessage({
              id: "settings.archivedChats.unknownProject",
              defaultMessage: "Unknown project",
            })),
      chats,
    }))
    .toSorted((left, right) => left.label.localeCompare(right.label));
}

export function ArchivedChatsSettingsPage({
  onOpenThread,
  open,
  projects,
}: SettingsSectionPageProps) {
  const intl = useIntl();
  const appHandle = useScopeHandle(appScope);
  const [chats, setChats] = useState<readonly CodexSidebarThreadItem[]>([]);
  const [loading, setLoading] = useState(open);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [grouping, setGrouping] = useState<ArchivedChatGrouping>("project");
  const [sort, setSort] = useState<ArchivedChatSort>("updated");
  const [busyThreadId, setBusyThreadId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<DeleteConfirmation | null>(null);
  // A team Space's archived chats stay on its host; a Member restores the ones Core lets them.
  const deletable = !isHostedChat();

  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const groups = projectArchivedChatGroups(
    {
      chats,
      grouping,
      projectNames,
      sort,
    },
    intl,
  );

  const load = async (refresh: boolean, isCurrent = () => true) => {
    const snapshot = await readArchivedChats(refresh);
    if (!isCurrent()) return;
    startTransition(() => {
      setChats(selectArchivedRootChats(snapshot));
      setLoadError(null);
    });
  };

  const [previousOpen, setPreviousOpen] = useState(open);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    if (open) setLoading(true);
  }
  const loadFromSubscription = useEffectEvent(load);
  useEffect(() => {
    if (!open) return;
    let active = true;
    const isCurrent = () => active;
    void loadFromSubscription(true, isCurrent)
      .catch((cause) => {
        if (!active) return;
        setLoadError(
          cause instanceof Error
            ? cause.message
            : getIntl().formatMessage({
                id: "settings.archivedChats.couldNotLoadArchivedChats",
                defaultMessage: "Could not load archived chats.",
              }),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    const unsubscribeCodex = subscribeCodexEvents((event) => {
      if (event.type !== "threadArchivedState" && event.type !== "threadDeleted") return;
      void loadFromSubscription(false, isCurrent).catch(() => undefined);
    });
    const unsubscribeSessions = subscribeProjectSessionChanges(() => {
      void loadFromSubscription(false, isCurrent).catch(() => undefined);
    });
    return () => {
      active = false;
      unsubscribeCodex();
      unsubscribeSessions();
    };
  }, [open]);

  const unarchive = async (chat: CodexSidebarThreadItem) => {
    setBusyThreadId(chat.threadId);
    return runWithCleanup(
      async () => {
        const restored = isNativeThreadChat(chat)
          ? await unarchiveChat(chat.threadId)
          : await workspaceSessionCommands.unarchive(requireSessionId(chat));
        setChats((current) => current.filter((candidate) => candidate.threadId !== chat.threadId));
        toast.info(
          intl.formatMessage({
            id: "settings.archivedChats.unarchivedChat",
            defaultMessage: "Unarchived chat",
          }),
          {
            leading: <Archive16Icon className="size-4 shrink-0" />,
            ...(restored && onOpenThread
              ? {
                  action: {
                    label: intl.formatMessage({
                      id: "settings.archivedChats.view",
                      defaultMessage: "View",
                    }),
                    onClick: () => {
                      void onOpenThread(chat.threadId);
                    },
                  },
                }
              : {}),
          },
        );
      },
      {
        onError: (cause) => {
          toast.danger(
            intl.formatMessage({
              id: "settings.archivedChats.failedToUnarchiveChat",
              defaultMessage: "Failed to unarchive chat",
            }),
            {
              description: cause instanceof Error ? cause.message : undefined,
            },
          );
        },
        cleanup: () => {
          setBusyThreadId(null);
        },
      },
    );
  };

  const deletePlanned = async (plan: ChatDeletionPlan, keepFiles: boolean) => {
    const going = new Set(plan.chats.map((chat) => chat.id));
    setChats((current) => current.filter((chat) => !going.has(deletionId(chat))));
    return runWithCleanup(
      async () => {
        await deleteChats(plan.chats, { keepFiles });
        toast.success(
          plan.chats.length === 1
            ? intl.formatMessage({
                id: "settings.archivedChats.deletedArchivedChat",
                defaultMessage: "Deleted archived chat",
              })
            : intl.formatMessage(
                {
                  id: "settings.archivedChats.deletedChats",
                  defaultMessage: "Deleted {count} chats",
                },
                { count: plan.chats.length },
              ),
          keepFiles ? keptFilesNotice(appHandle, plan.fileCount) : undefined,
        );
      },
      {
        onError: async (cause) => {
          // Some of the chats can be gone already, so a retry starts from what is left.
          await load(true).catch(() => undefined);
          toast.danger(
            plan.chats.length === 1
              ? intl.formatMessage({
                  id: "settings.archivedChats.failedToDeleteArchivedChat",
                  defaultMessage: "Failed to delete archived chat",
                })
              : intl.formatMessage({
                  id: "settings.archivedChats.failedToDeleteChats",
                  defaultMessage: "Couldn’t delete all of the chats",
                }),
            {
              description: cause instanceof Error ? cause.message : undefined,
            },
          );
        },
      },
    );
  };

  return (
    <NodexSettingsPageSurface
      title={intl.formatMessage(settingsMessages.archivedChatsTitle)}
      subtitle={
        deletable
          ? intl.formatMessage(settingsMessages.archivedChatsManageArchivedChatsAndPermanentLocal)
          : intl.formatMessage({
              id: "settings.archivedChats.restoreArchivedChatsThisSpaceLets",
              defaultMessage: "Restore archived chats this Space lets you change.",
            })
      }
      action={
        deletable && chats.length > 0 ? (
          <NodexButton
            variant="destructive"
            size="toolbar"
            onClick={() =>
              setConfirmation({
                title: intl.formatMessage({
                  id: "settings.archivedChats.deleteAllArchivedLocalChats",
                  defaultMessage: "Delete all archived local chats?",
                }),
                chats,
              })
            }
          >
            {intl.formatMessage({
              id: "settings.archivedChats.deleteAll",
              defaultMessage: "Delete all",
            })}
          </NodexButton>
        ) : null
      }
    >
      <NodexSettingsSection>
        {loading ? (
          <p role="status" className="py-2 text-sm text-token-text-secondary">
            {intl.formatMessage({
              id: "settings.archivedChats.loadingArchivedChats",
              defaultMessage: "Loading archived chats…",
            })}
          </p>
        ) : loadError ? (
          <div className="flex items-center justify-between gap-4 py-2">
            <p role="alert" className="text-sm text-token-error-foreground">
              {intl.formatMessage({
                id: "settings.archivedChats.couldNotLoadArchivedChats",
                defaultMessage: "Could not load archived chats.",
              })}
            </p>
            <NodexButton size="toolbar" variant="secondary" onClick={() => void load(true)}>
              {intl.formatMessage({ id: "settings.archivedChats.retry", defaultMessage: "Retry" })}
            </NodexButton>
          </div>
        ) : chats.length === 0 ? (
          <p className="py-2 text-sm text-token-text-secondary">
            {intl.formatMessage({
              id: "settings.archivedChats.noArchivedChats",
              defaultMessage: "No archived chats.",
            })}
          </p>
        ) : (
          <div className="flex flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-(--color-border) py-2">
              <div className="flex items-center gap-2 text-sm text-token-text-secondary">
                {intl.formatMessage({
                  id: "settings.archivedChats.group",
                  defaultMessage: "Group",
                })}
                <NodexOptionPicker
                  search="none"
                  value={grouping}
                  options={Object.entries(GROUPING_LABELS).map(([value, label]) => ({
                    value,
                    label: intl.formatMessage(label),
                  }))}
                  onValueChange={(value) => {
                    if (value === "project" || value === "none") setGrouping(value);
                  }}
                  triggerButton={
                    <NodexSettingsDropdownTrigger
                      aria-label={intl.formatMessage(
                        settingsMessages.archivedChatsGroupArchivedChats,
                      )}
                    >
                      {intl.formatMessage(GROUPING_LABELS[grouping])}
                    </NodexSettingsDropdownTrigger>
                  }
                />
              </div>
              <div className="flex items-center gap-2 text-sm text-token-text-secondary">
                {intl.formatMessage({ id: "settings.archivedChats.sort", defaultMessage: "Sort" })}
                <NodexOptionPicker
                  search="none"
                  value={sort}
                  options={Object.entries(SORT_LABELS).map(([value, label]) => ({
                    value,
                    label: intl.formatMessage(label),
                  }))}
                  onValueChange={(value) => {
                    if (value === "updated" || value === "created") setSort(value);
                  }}
                  triggerButton={
                    <NodexSettingsDropdownTrigger
                      aria-label={intl.formatMessage(
                        settingsMessages.archivedChatsSortArchivedChats,
                      )}
                    >
                      {intl.formatMessage(SORT_LABELS[sort])}
                    </NodexSettingsDropdownTrigger>
                  }
                />
              </div>
            </div>
            {groups.map((group) =>
              group.chats.length === 0 ? null : (
                <div key={group.id} className="flex flex-col">
                  {grouping === "project" ? (
                    <div className="sticky top-0 z-10 flex items-center justify-between gap-3 bg-token-main-surface-primary py-2 text-sm text-token-text-secondary">
                      <span className="truncate font-medium">{group.label}</span>
                      <div className="flex items-center gap-2">
                        <span>
                          {intl.formatMessage(
                            {
                              id: "settings.archivedChats.chatCount",
                              defaultMessage: "{count, plural, one {# chat} other {# chats}}",
                            },
                            { count: group.chats.length },
                          )}
                        </span>
                        {deletable ? (
                          <NodexButton
                            aria-label={intl.formatMessage(
                              {
                                id: "settings.archivedChats.deleteArchivedChatsIn",
                                defaultMessage: "Delete archived chats in {label}",
                              },
                              { label: group.label },
                            )}
                            size="toolbar"
                            variant="ghost"
                            onClick={() =>
                              setConfirmation({
                                title: intl.formatMessage(
                                  {
                                    id: "settings.archivedChats.deleteAllIn",
                                    defaultMessage: "Delete all archived chats in {label}?",
                                  },
                                  { label: group.label },
                                ),
                                chats: group.chats,
                              })
                            }
                          >
                            {intl.formatMessage({
                              id: "settings.archivedChats.deleteAll",
                              defaultMessage: "Delete all",
                            })}
                          </NodexButton>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  {group.chats.map((chat) => {
                    const date = new Date(timestampMs(chat.recencyAt ?? chat.updatedAt));
                    const projectName = chat.projectId ? projectNames.get(chat.projectId) : null;
                    return (
                      <div
                        key={chat.threadId}
                        className="group flex items-center justify-between gap-3 border-t border-(--color-border) py-2 first:border-t-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-token-text-primary">
                            {chatTitle(chat, intl)}
                          </div>
                          <div className="mt-0.5 truncate text-sm text-token-text-secondary">
                            {Number.isFinite(date.getTime())
                              ? date.toLocaleString(intl.locale, {
                                  dateStyle: "medium",
                                  timeStyle: "short",
                                })
                              : null}
                            {grouping === "none" && projectName ? ` • ${projectName}` : ""}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 opacity-70 group-focus-within:opacity-100 group-hover:opacity-100">
                          {deletable ? (
                            <NodexButton
                              aria-label={intl.formatMessage(
                                {
                                  id: "settings.archivedChats.deleteArchivedChat2",
                                  defaultMessage: "Delete archived chat {value}",
                                },
                                { value: chatTitle(chat, intl) },
                              )}
                              size="icon-xs"
                              variant="ghost"
                              disabled={busyThreadId !== null}
                              onClick={() => setConfirmation({ chats: [chat] })}
                              className="text-token-error-foreground hover:bg-token-error-background/10"
                            >
                              <DeleteIcon />
                            </NodexButton>
                          ) : null}
                          <NodexButton
                            size="toolbar"
                            variant="secondary"
                            disabled={busyThreadId !== null}
                            onClick={() => void unarchive(chat)}
                          >
                            {busyThreadId === chat.threadId
                              ? intl.formatMessage({
                                  id: "settings.archivedChats.unarchiving",
                                  defaultMessage: "Unarchiving…",
                                })
                              : intl.formatMessage(settingsMessages.archivedChatsUnarchive)}
                          </NodexButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ),
            )}
          </div>
        )}
      </NodexSettingsSection>
      {confirmation ? (
        <ChatDeleteDialog
          chats={confirmation.chats.map((chat) => ({
            id: deletionId(chat),
            native: isNativeThreadChat(chat),
            title: chatTitle(chat, intl),
          }))}
          title={confirmation.title}
          onOpenFork={onOpenThread ? (fork) => void onOpenThread(fork.threadId) : undefined}
          onDelete={deletePlanned}
          onClose={() => setConfirmation(null)}
        />
      ) : null}
    </NodexSettingsPageSurface>
  );
}
