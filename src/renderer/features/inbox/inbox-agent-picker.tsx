import { FormattedMessage, defineMessage, useIntl, type MessageDescriptor } from "@/lib/i18n";
import { useProviderKeyUsageAccounts } from "../provider-keys/use-provider-key-usage-accounts";
import { forwardRef, useState, type ComponentPropsWithoutRef, type ReactElement } from "react";
import {
  DEFAULT_INBOX_AGENT_CHOICE,
  DEFAULT_INBOX_SETTINGS,
  type InboxAgentChoice,
  type InboxSettings,
  type UpdateInboxSettingsInput,
} from "../../../shared/inbox";
import { agentSelectionOfInboxChoice, inboxAgentChoiceOf } from "../../../shared/inbox-assignment";
import type { AgentSelection } from "../../../shared/work-graph";
import {
  AgentModelPicker,
  AgentModelPickerRowTrigger,
  type AgentModelCatalogPresentation,
} from "@/components/shared/agent-runtime/agent-model-picker";
import { IntelligenceSelectorTrigger } from "@/components/shared/agent-runtime/intelligence-selector-trigger";
import {
  AgentInstanceIcon,
  CompactChevronDownIcon,
  NodexLogoMarkIcon,
  WorktreeStatusIcon,
} from "@/components/shared/icons";
import { NodexSettingsDropdownTrigger } from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { agentSettingsTarget, useAgentSettingsNavigation } from "@/lib/agent-settings-navigation";
import { readableIpcError } from "@/lib/ipc-error-message";
import { useMountAction } from "@/lib/use-mount-action";
import { useRefreshAgentRuntimeProviders } from "@/lib/use-agent-runtime-providers";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import { cn } from "@/lib/utils";
import { useAgentInstances } from "../local-conversation/use-agent-instances";
import type { AgentModelSelection } from "../../../shared/agent-model-catalog";
import { useInboxSettingsQuery, useUpdateInboxSettings } from "./use-inbox";
import {
  InboxChatLocationLabel,
  USE_A_WORKTREE,
  useInboxChatLocationText,
} from "./inbox-chat-location";
import {
  chooseInboxChatOptions,
  chooseInboxModel,
  describeInboxAgent,
  inboxAgentLine,
  inboxAgentPickerModel,
  inboxAgentShortLine,
  pinInboxAgentChoice,
  sameInboxAgentChoice,
  type InboxAgentCatalog,
  type InboxAgentPresentation,
  type InboxAgentPurpose,
} from "./inbox-agent-model";

/** The catalog and configured Agents, with the Inbox's own suggestion and chat Agents. */
export interface InboxAgents extends InboxAgentCatalog {
  /** The latest read failed, even when an earlier catalog is still shown. */
  readonly readFailed: boolean;
  /** The Inbox's preferences; a chat runs on `chatAgent` unless its message chooses another. */
  readonly settings: InboxSettings;
  /** The user's preferences have arrived; until then `settings` are the defaults. */
  readonly settingsReady: boolean;
  /** Resolves whether the change was saved; a failure is reported as it happens. */
  readonly save: (input: UpdateInboxSettingsInput) => Promise<boolean>;
  /** Reads the catalog as it is now without forcing a check. */
  readonly reload: () => void;
  /** Asks every Agent to check its models again. */
  readonly refresh: () => void;
}

/** One read of the Runtime catalog and Agent settings serves the whole Inbox. */
export function useInboxAgents(): InboxAgents {
  const intl = useIntl();
  const catalog = useCurrentAgentRuntimeProviders();
  const refresh = useRefreshAgentRuntimeProviders();
  const { instances } = useAgentInstances();
  const settingsQuery = useInboxSettingsQuery();
  const update = useUpdateInboxSettings();
  const keyUsage = useProviderKeyUsageAccounts();
  return {
    providers: catalog.data ?? [],
    ...(keyUsage ? { usageOf: keyUsage.readingOf } : {}),
    state: catalog.data ? "ready" : catalog.error ? "error" : "loading",
    readFailed: Boolean(catalog.error),
    instances,
    settings: settingsQuery.data ?? DEFAULT_INBOX_SETTINGS,
    settingsReady: settingsQuery.data !== undefined,
    save: (input) =>
      update.mutateAsync(input).then(
        () => true,
        (error: unknown) => {
          toast.danger(
            readableIpcError(
              error,
              intl.formatMessage({
                id: "inbox.inboxAgentPicker.inboxSettingsWereNotSaved",
                defaultMessage: "Inbox settings were not saved",
              }),
            ),
          );
          return false;
        },
      ),
    reload: () => void catalog.refetch(),
    refresh,
  };
}

/**
 * The Agent's mark, then what it runs. A tooltip spells out the whole line and wraps; a trigger
 * names the Agent only when its mark does not, and truncates.
 */
export function InboxAgentLabel({
  presentation,
  full = false,
  className,
}: {
  readonly presentation: InboxAgentPresentation;
  readonly full?: boolean;
  readonly className?: string;
}) {
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)}>
      {presentation.kind ? (
        <AgentInstanceIcon
          binding={{
            driver: presentation.kind,
            instanceId: presentation.instanceId ?? undefined,
          }}
          className="size-3.5 shrink-0"
        />
      ) : null}
      <span className={cn("min-w-0", !full && "truncate")}>
        {full ? inboxAgentLine(presentation) : inboxAgentShortLine(presentation)}
      </span>
    </span>
  );
}

/**
 * A quiet inline trigger, as the composer's model selector sits beside its send button. A new
 * chat with a Project also says where it works, which the same menu changes.
 */
export const InboxAgentInlineTrigger = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button"> & {
    readonly presentation: InboxAgentPresentation;
    readonly worktree?: boolean;
  }
>(function InboxAgentInlineTrigger({ presentation, worktree, className, ...props }, ref) {
  const intl = useIntl();
  const location = useInboxChatLocationText();
  return (
    <button
      ref={ref}
      type="button"
      aria-label={intl.formatMessage(
        { id: "inbox.inboxAgentPicker.runsOnValue", defaultMessage: "Runs on {value1}" },
        {
          value1:
            worktree === undefined
              ? inboxAgentLine(presentation)
              : `${inboxAgentLine(presentation)} · ${location.name(worktree)}`,
        },
      )}
      {...props}
      className={cn(
        "cursor-interaction inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md px-1.5 text-xs text-token-description-foreground hover:bg-token-list-hover-background hover:text-token-foreground aria-expanded:bg-token-list-hover-background",
        presentation.status === "unavailable" && "text-token-error-foreground",
        className,
      )}
    >
      <InboxAgentLabel presentation={presentation} />
      {worktree === undefined ? null : (
        <InboxChatLocationLabel worktree={worktree} className="ms-0.5" />
      )}
      <CompactChevronDownIcon className="icon-2xs shrink-0" />
    </button>
  );
});

/**
 * Where one message's new chat works, chosen in the same menu as what it runs on. Left out when
 * the chat has no Project, since only a Project has a checkout to keep it apart from.
 */
export interface InboxChatWorktreeChoice {
  readonly value: boolean;
  readonly onChange: (worktree: boolean) => void;
}

/**
 * What every Inbox model menu shares: the catalog read against the choice, the model list and
 * effort it opens on, and where its gear leads. Opening the menu reads the catalog again.
 */
function useInboxAgentMenu({
  agents,
  value,
  purpose,
  onChange,
  disabled,
  openOnMount = false,
}: {
  readonly agents: InboxAgents;
  readonly value: InboxAgentChoice;
  readonly purpose: InboxAgentPurpose;
  readonly onChange: (next: InboxAgentChoice) => void;
  readonly disabled: boolean;
  readonly openOnMount?: boolean;
}) {
  const intl = useIntl();
  const openAgentSettings = useAgentSettingsNavigation();
  const [open, setOpen] = useState(false);
  const changeOpen = (next: boolean) => {
    if (next && disabled) return;
    if (next && !open) agents.reload();
    setOpen(next);
  };
  useMountAction(openOnMount && !disabled, () => changeOpen(true));
  const model = inboxAgentPickerModel(agents, value, purpose);
  // An effort or speed set on Nodex's default keeps the model it ran on, so it stops following.
  const chooseOptions = (change: Parameters<typeof chooseInboxChatOptions>[1]) =>
    onChange(chooseInboxChatOptions(pinInboxAgentChoice(agents, value, purpose), change));
  return {
    model,
    presentation: describeInboxAgent(agents, value, purpose, intl),
    picker: {
      disabled,
      open,
      onOpenChange: changeOpen,
      models: model.models,
      selection: {
        kind: model.kind,
        model: model.selected.model,
        reasoningEffort: model.reasoningEffort,
        serviceTier: model.serviceTier,
      },
      onSelectionChange: (
        next: { readonly reasoningEffort: string; readonly serviceTier?: string | null },
        change: string,
      ) => {
        if (change === "reasoningEffort") chooseOptions({ reasoningEffort: next.reasoningEffort });
        else if (change === "serviceTier") chooseOptions({ serviceTier: next.serviceTier ?? null });
      },
    },
    catalog: {
      entries: model.entries,
      selected: model.selected,
      loading: agents.state === "loading",
      error:
        agents.state === "error"
          ? intl.formatMessage({
              id: "inbox.inboxAgentPicker.couldnTLoadAgents",
              defaultMessage: "Couldn’t load Agents",
            })
          : null,
      choose: (selection: AgentModelSelection) =>
        onChange(chooseInboxModel(agents, value, selection)),
      refresh: agents.refresh,
      manage: () => {
        const target = agentSettingsTarget(model.selected.binding);
        openAgentSettings?.(target.kind, target.instanceId);
      },
    },
  };
}

const PURPOSE_LABELS: Readonly<Record<InboxAgentPurpose, MessageDescriptor>> = {
  chat: defineMessage({
    id: "inbox.inboxAgentPicker.newChatModel",
    defaultMessage: "New chat model",
  }),
  suggestion: defineMessage({
    id: "inbox.inboxAgentPicker.suggestionModel",
    defaultMessage: "Suggestion model",
  }),
};

/** Chooses what an Inbox Agent runs on, with the same model menu as the composer. */
export function InboxAgentPicker({
  people,
  agents,
  purpose,
  scope,
  value,
  onChange,
  trigger,
  toggles,
  worktree,
  disabled = false,
  openOnMount = false,
  side,
}: {
  readonly agents: InboxAgents;
  readonly purpose: InboxAgentPurpose;
  readonly people?: {
    readonly members: readonly import("../../../shared/work-graph").Member[];
    readonly value: string | null | undefined;
    readonly choose: (memberId: string | null) => void;
  };
  /**
   * `inbox` for the Inbox's own choice; `message` for one decision's chat, which can become the
   * Inbox's; `page` for the Agent a Page names for its own work.
   */
  readonly scope: "inbox" | "message" | "page";
  readonly value: InboxAgentChoice;
  readonly onChange: (next: InboxAgentChoice) => void;
  /** `field` fills a form or panel row, `inline` sits beside a send button, or a caller's trigger. */
  readonly trigger: "field" | "inline" | ReactElement;
  /** Settings of the chosen Agent itself, such as a Page's Start automatically. */
  readonly toggles?: AgentModelCatalogPresentation["toggles"];
  /** For one message's new chat: where it works, switched beside what it runs on. */
  readonly worktree?: InboxChatWorktreeChoice;
  readonly disabled?: boolean;
  readonly openOnMount?: boolean;
  /** Where its menu opens, such as beside the menu its trigger sits in. */
  readonly side?: "top" | "bottom" | "left" | "right";
}) {
  const intl = useIntl();
  const menu = useInboxAgentMenu({ agents, value, purpose, onChange, disabled, openOnMount });
  const { presentation } = menu;
  // How one message's chat starts can differ from the Inbox's in what it runs on, where it works,
  // or both; either can become the Inbox's own.
  const worktreeDiffers =
    worktree !== undefined && worktree.value !== agents.settings.newChatsUseWorktrees;
  const differs =
    scope === "message" &&
    purpose === "chat" &&
    (!sameInboxAgentChoice(value, agents.settings.chatAgent) || worktreeDiffers);
  // The Inbox's own choices say when Nodex picks them, and can go back to that.
  const isDefault = scope === "inbox" && sameInboxAgentChoice(value, DEFAULT_INBOX_AGENT_CHOICE);
  const defaultPresentation =
    scope === "inbox" && !isDefault
      ? describeInboxAgent(agents, DEFAULT_INBOX_AGENT_CHOICE, purpose, intl)
      : null;
  const triggerButton =
    trigger === "field" ? (
      <NodexSettingsDropdownTrigger
        aria-label={intl.formatMessage(PURPOSE_LABELS[purpose])}
        className={cn(
          "w-full min-w-0 justify-between",
          presentation.status === "unavailable" && "text-token-error-foreground",
        )}
      >
        <InboxAgentLabel presentation={presentation} />
        {isDefault ? (
          <span className="ms-auto shrink-0 ps-2 text-token-description-foreground">
            <FormattedMessage id="inbox.inboxAgentPicker.default" defaultMessage="Default" />
          </span>
        ) : null}
      </NodexSettingsDropdownTrigger>
    ) : trigger === "inline" ? (
      <InboxAgentInlineTrigger presentation={presentation} worktree={worktree?.value} />
    ) : (
      trigger
    );
  return (
    <AgentModelPicker
      {...menu.picker}
      side={side}
      triggerStyle={trigger === "field" ? "settings" : "composer"}
      triggerButton={triggerButton}
      additionalOptions={
        people
          ? [
              ...people.members
                .filter((member) => member.lifecycle === "active")
                .map((member) => ({
                  value: `member:${member.id}`,
                  label: member.display_name,
                  group: intl.formatMessage({
                    id: "inbox.inboxAgentPicker.people",
                    defaultMessage: "People",
                  }),
                })),
              {
                value: "none",
                label: intl.formatMessage({
                  id: "inbox.inboxAgentPicker.unassigned",
                  defaultMessage: "Unassigned",
                }),
              },
            ]
          : undefined
      }
      additionalValue={
        people?.value === undefined
          ? undefined
          : people.value === null
            ? "none"
            : `member:${people.value}`
      }
      onAdditionalChoice={(value) =>
        people?.choose(value === "none" ? null : value.slice("member:".length))
      }
      catalog={{
        ...menu.catalog,
        toggles: [
          ...(worktree
            ? [
                {
                  label: intl.formatMessage(USE_A_WORKTREE),
                  icon: <WorktreeStatusIcon />,
                  checked: worktree.value,
                  change: worktree.onChange,
                },
              ]
            : []),
          ...(toggles ?? []),
        ],
        // A choice for one decision can become the Inbox's own, so the two never drift apart unseen.
        actions: differs
          ? [
              {
                label: intl.formatMessage({
                  id: "inbox.inboxAgentPicker.setAsInboxDefault",
                  defaultMessage: "Set as Inbox default",
                }),
                run: () =>
                  void agents.save({
                    chatAgent: value,
                    ...(worktree ? { newChatsUseWorktrees: worktree.value } : {}),
                  }),
              },
            ]
          : defaultPresentation
            ? [
                {
                  label: intl.formatMessage({
                    id: "inbox.inboxAgentPicker.useTheDefault",
                    defaultMessage: "Use the default",
                  }),
                  // What the default runs on now, so going back is never a guess.
                  ...(defaultPresentation.status === "ready"
                    ? { hint: inboxAgentShortLine(defaultPresentation) }
                    : {}),
                  run: () => onChange(DEFAULT_INBOX_AGENT_CHOICE),
                },
              ]
            : [],
      }}
    />
  );
}

/** What the Inbox's suggestions run on. */
export function InboxSuggestionAgentPicker({
  agents,
  trigger,
  disabled,
  side,
}: {
  readonly agents: InboxAgents;
  readonly trigger: "field" | ReactElement;
  readonly disabled?: boolean;
  readonly side?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <InboxAgentPicker
      agents={agents}
      purpose="suggestion"
      scope="inbox"
      value={agents.settings.suggestionAgent}
      trigger={trigger}
      disabled={disabled}
      side={side}
      onChange={(suggestionAgent) => void agents.save({ suggestionAgent })}
    />
  );
}

/** What every chat the Inbox starts runs on. */
export function InboxChatAgentPicker({
  agents,
  trigger,
  disabled,
}: {
  readonly agents: InboxAgents;
  readonly trigger: "field" | ReactElement;
  readonly disabled?: boolean;
}) {
  return (
    <InboxAgentPicker
      agents={agents}
      purpose="chat"
      scope="inbox"
      value={agents.settings.chatAgent}
      trigger={trigger}
      disabled={disabled}
      onChange={(chatAgent) => void agents.save({ chatAgent })}
    />
  );
}

/**
 * The composer's model chip: what the message being written runs on, as part of the message like
 * its images. Left to the Inbox, it reads `Auto` where Nodex chooses a model for each message it
 * routes, and otherwise names the Inbox's own model. A choice is the message's alone and leaves
 * with it; `Set as Inbox default` keeps it for the chats the Inbox starts. In a composer whose
 * messages Nodex suggests for, the menu ends with what writes those suggestions, for every message.
 */
export function InboxMessageAgentPicker({
  agents,
  value,
  onChange,
  sends,
  disabled = false,
}: {
  readonly agents: InboxAgents;
  readonly value: AgentSelection | null;
  readonly onChange: (next: AgentSelection | null) => void;
  /**
   * `capture` saves the message to the Inbox, which suggests what happens next; `start` starts its
   * chat at once, on the Inbox's own model unless one is chosen.
   */
  readonly sends: "capture" | "start";
  readonly disabled?: boolean;
}) {
  const intl = useIntl();
  const { settings } = agents;
  const suggests = sends === "capture" && settings.suggestions !== "off";
  const auto = suggests && settings.suggestionsChooseModels;
  // What the chat starts on when nothing is chosen, named outright so the chip and menu read it.
  const inboxOwn = pinInboxAgentChoice(agents, settings.chatAgent, "chat");
  const chosen = value ? inboxAgentChoiceOf(value) : null;
  // Choosing what the Inbox would run anyway leaves the message following the Inbox, unless Nodex
  // would otherwise choose, so a deliberate pick still holds against its choice.
  const choose = (next: InboxAgentChoice | null) => {
    const selection = next ? agentSelectionOfInboxChoice(next) : null;
    const own = agentSelectionOfInboxChoice(inboxOwn);
    onChange(selection && (auto || !own || !sameAgentSelection(selection, own)) ? selection : null);
  };
  const menu = useInboxAgentMenu({
    agents,
    value: chosen ?? inboxOwn,
    purpose: "chat",
    onChange: choose,
    disabled,
  });
  const ownPresentation = describeInboxAgent(agents, settings.chatAgent, "chat", intl);
  const differs = chosen !== null && !sameInboxAgentChoice(chosen, settings.chatAgent);
  const autoLabel = intl.formatMessage({
    id: "inbox.inboxMessageAgentPicker.auto",
    defaultMessage: "Auto",
  });
  const suggestion = suggests
    ? describeInboxAgent(agents, settings.suggestionAgent, "suggestion", intl)
    : null;
  // Beside a chat's own model picker, as when the Inbox shows beside a chat, the two stay apart.
  const triggerLabel = intl.formatMessage({
    id: "inbox.inboxMessageAgentPicker.modelForThisMessage",
    defaultMessage: "Model for this message",
  });
  return (
    <AgentModelPicker
      {...menu.picker}
      triggerStyle="composer"
      triggerLabel={triggerLabel}
      // An effort is part of what the message is assigned to; its speed stays the model's own.
      options={chosen || !auto ? "effort" : "none"}
      allowInherit
      inheritance={chosen ? "explicit" : "inherited"}
      inheritLabel={
        auto
          ? autoLabel
          : intl.formatMessage({
              id: "inbox.inboxMessageAgentPicker.default",
              defaultMessage: "Default",
            })
      }
      inheritIcon={
        auto ? <NodexLogoMarkIcon monochrome className="size-3.5 shrink-0" /> : undefined
      }
      inheritHint={
        auto
          ? intl.formatMessage({
              id: "inbox.inboxMessageAgentPicker.autoHint",
              defaultMessage: "Nodex chooses",
            })
          : ownPresentation.status === "ready"
            ? inboxAgentShortLine(ownPresentation)
            : undefined
      }
      onInherit={() => onChange(null)}
      // Auto names no model of its own, so the chip says so rather than naming a fallback.
      triggerButton={
        !chosen && auto ? (
          <IntelligenceSelectorTrigger
            aria-label={triggerLabel}
            modelLabel={autoLabel}
            reasoningLabel={null}
            indicators={[]}
            title={intl.formatMessage({
              id: "inbox.inboxMessageAgentPicker.autoTitle",
              defaultMessage: "Nodex chooses the model for each message",
            })}
          />
        ) : undefined
      }
      catalog={{
        ...menu.catalog,
        // A choice for one message can become the Inbox's own, so the two never drift apart unseen.
        actions:
          differs && chosen
            ? [
                {
                  label: intl.formatMessage({
                    id: "inbox.inboxAgentPicker.setAsInboxDefault",
                    defaultMessage: "Set as Inbox default",
                  }),
                  run: () =>
                    void agents.save({ chatAgent: chosen }).then((saved) => {
                      // Now the Inbox's own, it is what the message runs on without being chosen.
                      if (saved && !auto) onChange(null);
                    }),
                },
              ]
            : [],
      }}
      footerEnd={
        suggestion ? (
          // What writes every message's suggestions, opened beside this menu.
          <InboxSuggestionAgentPicker
            agents={agents}
            side="left"
            disabled={agents.state !== "ready"}
            trigger={
              <AgentModelPickerRowTrigger
                aria-label={intl.formatMessage(
                  {
                    id: "inbox.inboxMessageAgentPicker.suggestedByValue",
                    defaultMessage: "Suggested by {value1}",
                  },
                  { value1: inboxAgentLine(suggestion) },
                )}
                label={intl.formatMessage({
                  id: "inbox.inboxMessageAgentPicker.suggestedBy",
                  defaultMessage: "Suggested by",
                })}
                value={<InboxAgentLabel presentation={suggestion} className="justify-end" />}
              />
            }
          />
        ) : null
      }
    />
  );
}

const sameAgentSelection = (left: AgentSelection, right: AgentSelection): boolean =>
  left.instanceId === right.instanceId &&
  left.model === right.model &&
  left.effort === right.effort;
