import { defineMessages, FormattedMessage, useIntl } from "@/lib/i18n";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AgentProviderIcon, NodexLogoMarkIcon, RefreshIcon } from "@/components/shared/icons";
import { agentDefinition } from "../../../shared/agents/registry";
import { NodexIconButton, NodexSwitch } from "@/components/ui/button";
import { NodexOptionPicker, NodexSettingsDropdownTrigger } from "@/components/ui/dropdown";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import {
  NodexSettingsRevealRow,
  NodexSettingsRow,
  NodexSettingsSection,
  type NodexSettingsDisclosureState,
} from "@/components/ui/settings";
import { NodexRateMark } from "@/features/nodex-account/nodex-model-prices";
import { resolveNodexAccountView } from "@/features/nodex-account/nodex-account-identity";
import { useNodexAccount } from "@/features/nodex-account/use-nodex-account";
import {
  automationsOnModel,
  automationsStoppedBy,
  creditWorkStoppedBy,
  type StoppedAutomations,
  type StoppedCreditWork,
} from "@/lib/model-policy-stopped-work";
import { useQueryClient } from "@tanstack/react-query";
import { updateAutomation } from "@/lib/automations-runtime";
import { queryKeys } from "@/lib/query-keys";
import { useAutomationsQuery } from "@/lib/use-automations-query";
import type { Automation } from "@/lib/types";
import { buildAutomationModelUpdate } from "@/features/automations/automation-cache";
import { cn } from "@/lib/utils";
import { formatAgentCreditMultiplier } from "@/lib/agent-model-selection";
import { refreshWorkBuddyCatalog } from "@/lib/agent-catalog-refresh";
import { formatTimeAgo } from "@/lib/elapsed-time";
import { useRefreshAgentModels } from "@/lib/use-agent-runtime-providers";
import { useMinuteNow } from "@/lib/use-minute-now";
import { useSetPersistedAtom } from "@/lib/maitai";
import {
  agentRuntimeNewChatChoiceAtom,
  withNewChatDefault,
} from "@/features/local-conversation/agent-runtime-composer-choices";
import {
  chosenDefaultModel,
  isModelOn,
  isWorkBuddy,
  resolveDefaultModel,
  setDefaultModel,
  isFreeModel,
  isModelSwitchOn,
  setModelOn,
  setNodexOn,
  spendsNodexCredit,
  type ModelPolicy,
} from "../../../shared/model-policy";
import { nodexCreditBalance } from "../../../shared/nodex-account";
import { formatNodexCredits } from "../../../shared/nodex-models";
import { useModelPolicy, useModelPolicyCatalog } from "./model-policy";

/**
 * Which models are on, where each Agent is set up: Settings › Agents shows Nodex's models first
 * and each Agent's models inside its own card. Off models leave every picker, and nothing in Nodex
 * can start them.
 */

type CatalogData = NonNullable<ReturnType<typeof useModelPolicyCatalog>["data"]>;
type CatalogProvider = CatalogData["providers"][number];

/** Agents whose models start off, such as OpenCode's, offer to turn on only the free ones. */
const offersFreeOnly = (driver: string): boolean =>
  agentDefinition(driver).capabilities.modelsOptIn === true;

function ListAction({
  children,
  onClick,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-6 cursor-interaction px-2 text-xs text-token-text-secondary outline-hidden first:rounded-s-md last:rounded-e-md hover:bg-token-foreground/5 hover:text-token-text-primary focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:ring-inset"
    >
      {children}
    </button>
  );
}

/** A list's whole-list moves, gathered into one hairline group so they read as one control. */
function ListActions({ children }: { readonly children: ReactNode }) {
  return (
    <span className="flex items-center divide-x divide-token-border rounded-md ring-[0.5px] ring-token-border ring-inset">
      {children}
    </span>
  );
}

/**
 * A long list stays one calm column of facts: its count on the left, and its whole-list moves
 * on the right.
 */
function ListHeader({ count, children }: { readonly count: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-4">
      <span className="text-xs text-token-text-secondary tabular-nums">{count}</span>
      {children}
    </div>
  );
}

/**
 * Rows flow down into two columns once the card is wide enough, so a long catalog stays one
 * screen tall and still reads in its own order, top to bottom.
 */
function ModelGrid({ children }: { readonly children: ReactNode }) {
  return (
    <div className="@container">
      <div className="gap-x-2 px-2 @xl:columns-2">{children}</div>
    </div>
  );
}

function ModelRow({
  label,
  on,
  leading,
  multiplier,
  nativeMultiplier,
  modelId,
  automations = 0,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly on: boolean;
  /** How many Automations name this model, which stop starting while it is off. */
  readonly automations?: number;
  readonly leading?: ReactNode;
  readonly multiplier?: number | null;
  readonly modelId?: string | undefined;
  readonly nativeMultiplier?: number | undefined;
  readonly disabled?: boolean;
  readonly onChange: (on: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "flex min-h-8 min-w-0 break-inside-avoid items-center gap-2 rounded-md px-2",
        !disabled && "cursor-interaction hover:bg-token-list-hover-background",
      )}
    >
      {leading}
      <span
        className={cn(
          "min-w-0 truncate text-sm transition-colors duration-150",
          on ? "text-token-text-primary" : "text-token-text-secondary",
        )}
      >
        {label}
        {modelId ? (
          <span className="block truncate font-mono text-xs text-token-text-secondary">
            {modelId}
          </span>
        ) : null}
        {automations > 0 ? <ModelAutomationsNote count={automations} on={on} /> : null}
      </span>
      {multiplier != null && multiplier !== 1 ? <NodexRateMark multiplier={multiplier} /> : null}
      {nativeMultiplier !== undefined ? (
        <span className="shrink-0 text-xs text-token-text-secondary tabular-nums">
          {formatAgentCreditMultiplier(nativeMultiplier)}
        </span>
      ) : null}
      <span className="ms-auto flex shrink-0 ps-2">
        <NodexSwitch
          size="compact"
          ariaLabel={label}
          checked={on}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      </span>
    </label>
  );
}

function ModelAutomationsNote({ count, on }: { readonly count: number; readonly on: boolean }) {
  const intl = useIntl();
  return (
    <span
      className={cn("block truncate text-xs", on ? "text-token-text-secondary" : "text-warning")}
    >
      {intl.formatMessage(
        on
          ? {
              id: "modelPolicy.modelsSettingsPage.usedByAutomations",
              defaultMessage: "Used by {count, plural, one {# automation} other {# automations}}",
            }
          : {
              id: "modelPolicy.modelsSettingsPage.stopsAutomations",
              defaultMessage:
                "{count, plural, one {# automation} other {# automations}} can’t run while it’s off",
            },
        { count },
      )}
    </span>
  );
}

/** An off provider is one quiet line; its list comes back as it was when turned on again. */
function OffProviderCard({
  id,
  title,
  icon,
  description,
  onTurnOn,
}: {
  readonly id: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly description?: string;
  readonly onTurnOn: () => void;
}) {
  const intl = useIntl();
  return (
    <NodexSettingsSection id={id}>
      <div className="flex min-h-14 items-center gap-3 px-4 py-3">
        <span
          aria-hidden="true"
          className="flex size-5 shrink-0 items-center justify-center text-token-text-secondary opacity-60 [&>svg]:size-[18px]"
        >
          {icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="m-0 text-sm font-medium text-token-text-secondary">{title}</h2>
          {description ? (
            <span className="text-xs leading-4 text-balance text-token-text-secondary">
              {description}
            </span>
          ) : null}
        </span>
        <NodexSwitch
          ariaLabel={intl.formatMessage(
            {
              id: "modelPolicy.modelsSettingsPage.turnOnValue",
              defaultMessage: "Turn on {value1}",
            },
            { value1: title },
          )}
          checked={false}
          onCheckedChange={onTurnOn}
        />
      </div>
    </NodexSettingsSection>
  );
}

const matches = (label: string, slug: string, query: string) => {
  const needle = query.trim().toLocaleLowerCase();
  return needle === "" || `${label} ${slug}`.toLocaleLowerCase().includes(needle);
};

function NodexCard({
  providers,
  loading,
  policy,
  balance,
  rateOf,
  query,
  disclosure,
  onPolicyChange,
  onOpenAccount,
}: {
  readonly providers: readonly CatalogProvider[];
  readonly loading: boolean;
  readonly policy: ModelPolicy;
  readonly balance: number | null;
  readonly rateOf: (modelId: string) => number | null;
  readonly query: string;
  readonly disclosure: NodexSettingsDisclosureState;
  readonly onPolicyChange: (next: ModelPolicy) => void;
  readonly onOpenAccount: () => void;
}) {
  const intl = useIntl();
  const { automationUsage } = useAgentModels();
  if (policy.nodexOff) {
    return (
      <OffProviderCard
        id="nodex"
        title="Nodex"
        icon={<NodexLogoMarkIcon monochrome />}
        description={intl.formatMessage({
          id: "modelPolicy.modelsSettingsPage.offNothingOnThisComputer",
          defaultMessage: "Off. Nothing on this computer can spend your credits.",
        })}
        onTurnOn={() => onPolicyChange(setNodexOn(policy, true))}
      />
    );
  }
  const models = providers.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model })),
  );
  const count = models.filter(({ provider, model }) =>
    isModelSwitchOn(policy, provider, model.slug),
  ).length;
  return (
    <NodexSettingsSection
      id="nodex"
      title="Nodex"
      icon={<NodexLogoMarkIcon monochrome />}
      description={
        balance === null
          ? intl.formatMessage({
              id: "modelPolicy.modelsSettingsPage.spendsYourCredits",
              defaultMessage: "Spends your credits.",
            })
          : intl.formatMessage(
              {
                id: "modelPolicy.modelsSettingsPage.spendsYourCreditsValueLeft",
                defaultMessage: "Spends your credits. {value1} left.",
              },
              { value1: formatNodexCredits(balance, intl.locale) },
            )
      }
      summary={
        policy.agentsMayChooseCredit
          ? intl.formatMessage({
              id: "modelPolicy.modelsSettingsPage.agentsCanChoose",
              defaultMessage: "Agents can choose",
            })
          : intl.formatMessage({
              id: "modelPolicy.modelsSettingsPage.onlyYouChoose",
              defaultMessage: "Only you choose",
            })
      }
      action={
        <NodexSwitch
          ariaLabel={intl.formatMessage({
            id: "modelPolicy.modelsSettingsPage.turnOffAllNodexModels",
            defaultMessage: "Turn off all Nodex models",
          })}
          checked
          onCheckedChange={() => onPolicyChange(setNodexOn(policy, false))}
        />
      }
      disclosure={disclosure}
    >
      <NodexSettingsRow
        size="compact"
        label={intl.formatMessage({
          id: "modelPolicy.modelsSettingsPage.letAgentsChooseNodexModels",
          defaultMessage: "Let Agents choose Nodex models",
        })}
        description={
          policy.agentsMayChooseCredit
            ? intl.formatMessage({
                id: "modelPolicy.modelsSettingsPage.anyAgentCanStartA",
                defaultMessage:
                  "Any Agent can start a subagent on the models below and spend credits.",
              })
            : intl.formatMessage({
                id: "modelPolicy.modelsSettingsPage.creditsAreSpentOnlyOn",
                defaultMessage:
                  "Credits are spent only on what you start. An Agent on another provider can't reach Nodex.",
              })
        }
      >
        <NodexSwitch
          ariaLabel={intl.formatMessage({
            id: "modelPolicy.modelsSettingsPage.letAgentsChooseNodexModels",
            defaultMessage: "Let Agents choose Nodex models",
          })}
          checked={policy.agentsMayChooseCredit}
          onCheckedChange={(agentsMayChooseCredit) =>
            onPolicyChange({ ...policy, agentsMayChooseCredit })
          }
        />
      </NodexSettingsRow>
      <div className="flex flex-col pb-2">
        <ListHeader
          count={
            loading
              ? intl.formatMessage({
                  id: "modelPolicy.modelsSettingsPage.loadingModels",
                  defaultMessage: "Loading models…",
                })
              : intl.formatMessage(
                  {
                    id: "modelPolicy.modelsSettingsPage.valueOfValueOn",
                    defaultMessage: "{value1} of {value2} on",
                  },
                  { value1: count, value2: models.length },
                )
          }
        >
          <ListActions>
            <ListAction onClick={onOpenAccount}>
              <FormattedMessage
                id="modelPolicy.modelsSettingsPage.pricesAndTopUp"
                defaultMessage="Prices and top up"
              />
            </ListAction>
          </ListActions>
        </ListHeader>
        <ModelGrid>
          {models
            .filter(({ model }) => matches(model.name, model.slug, query))
            .map(({ provider, model }) => (
              <ModelRow
                key={`${provider.instanceId}:${model.slug}`}
                label={model.name}
                leading={<AgentProviderIcon kind={provider.driver} className="size-3.5" />}
                multiplier={rateOf(model.slug)}
                automations={automationUsage(provider.instanceId, model.slug)}
                on={isModelSwitchOn(policy, provider, model.slug)}
                onChange={(next) => onPolicyChange(setModelOn(policy, provider, model.slug, next))}
              />
            ))}
        </ModelGrid>
      </div>
    </NodexSettingsSection>
  );
}

/** Credits keep spending while a turn runs, so off means stopped, and stopping is confirmed. */
function StopRunningDialog({
  subject,
  stopped,
  onCancel,
  onConfirm,
}: {
  readonly subject: string;
  readonly stopped: StoppedCreditWork;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const intl = useIntl();
  const { chats, models, stopsAllowedModels } = stopped;
  return (
    <NodexDialog open onOpenChange={(open) => (open ? undefined : onCancel())}>
      <NodexDialogContent size="compact" showCloseButton={false}>
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {intl.formatMessage(
                {
                  id: "modelPolicy.modelsSettingsPage.stopChatsTitle",
                  defaultMessage:
                    "Stop {chats, plural, one {# chat} other {# chats}} and turn off {subject}?",
                },
                { chats, subject },
              )}
            </NodexDialogTitle>
            <NodexDialogDescription>
              {intl.formatMessage(
                {
                  id: "modelPolicy.modelsSettingsPage.runningOn",
                  defaultMessage:
                    "{chats, plural, one {It's} other {They're}} running on {models}.",
                },
                { chats, models: intl.formatList(models, { type: "unit" }) },
              )}
              {stopsAllowedModels
                ? intl.formatMessage({
                    id: "modelPolicy.modelsSettingsPage.claudeChatsOnNodexRestart",
                    defaultMessage:
                      " Claude chats on Nodex restart together when one of their models turns off.",
                  })
                : intl.formatMessage({
                    id: "modelPolicy.modelsSettingsPage.leftRunningItWouldKeep",
                    defaultMessage: " Left running, it would keep spending credits.",
                  })}{" "}
              {intl.formatMessage({
                id: "modelPolicy.modelsSettingsPage.keepHistory",
                defaultMessage: "The conversation stays, and you can continue it on another model.",
              })}
            </NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogFooter>
            <NodexDialogAction onClick={onCancel}>
              <FormattedMessage
                id="modelPolicy.modelsSettingsPage.keepOn"
                defaultMessage="Keep on"
              />
            </NodexDialogAction>
            <NodexDialogAction tone="danger" onClick={onConfirm}>
              <FormattedMessage
                id="modelPolicy.modelsSettingsPage.stopAndTurnOff"
                defaultMessage="Stop and turn off"
              />
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}

/** An Automation whose model turns off can't start, so turning it off names them and offers a move. */
function StopAutomationsDialog({
  stopped,
  onCancel,
  onTurnOff,
  onSwitch,
}: {
  readonly stopped: StoppedAutomations<Automation>;
  readonly onCancel: () => void;
  readonly onTurnOff: () => void;
  readonly onSwitch: (model: string) => void;
}) {
  const intl = useIntl();
  const { automations, models, replacement } = stopped;
  const count = automations.length;
  return (
    <NodexDialog open onOpenChange={(open) => (open ? undefined : onCancel())}>
      <NodexDialogContent showCloseButton={false}>
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {intl.formatMessage(
                {
                  id: "modelPolicy.modelsSettingsPage.turnOffModelsTitle",
                  defaultMessage: "Turn off {models}?",
                },
                { models: intl.formatList(models, { type: "conjunction" }) },
              )}
            </NodexDialogTitle>
            <NodexDialogDescription>
              {intl.formatMessage(
                {
                  id: "modelPolicy.modelsSettingsPage.automationsUseIt",
                  defaultMessage:
                    "{count, plural, one {An active automation uses it and won’t run} other {# active automations use it and won’t run}} until {count, plural, one {it uses} other {they use}} another model.",
                },
                { count },
              )}
            </NodexDialogDescription>
          </NodexDialogHeader>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {automations.slice(0, 5).map((automation) => (
              <li
                key={automation.id}
                className="truncate rounded-md bg-token-foreground/[0.04] px-2.5 py-1.5 text-token-text-primary"
              >
                {automation.name}
              </li>
            ))}
            {count > 5 ? (
              <li className="px-2.5 text-xs text-token-text-secondary">
                {intl.formatMessage(
                  {
                    id: "modelPolicy.modelsSettingsPage.andMoreAutomations",
                    defaultMessage: "and {count, plural, one {# more} other {# more}}",
                  },
                  { count: count - 5 },
                )}
              </li>
            ) : null}
          </ul>
          <NodexDialogFooter>
            <NodexDialogAction onClick={onCancel}>
              <FormattedMessage
                id="modelPolicy.modelsSettingsPage.keepOn"
                defaultMessage="Keep on"
              />
            </NodexDialogAction>
            <NodexDialogAction onClick={onTurnOff}>
              <FormattedMessage
                id="modelPolicy.modelsSettingsPage.turnOffAnyway"
                defaultMessage="Turn off anyway"
              />
            </NodexDialogAction>
            {replacement ? (
              <NodexDialogAction tone="primary" onClick={() => onSwitch(replacement.slug)}>
                {intl.formatMessage(
                  {
                    id: "modelPolicy.modelsSettingsPage.switchAndTurnOff",
                    defaultMessage: "Switch to {model} and turn off",
                  },
                  { model: replacement.name },
                )}
              </NodexDialogAction>
            ) : null}
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}

interface AgentModels {
  readonly policy: ModelPolicy;
  /** Providers that advertise at least one model. */
  readonly providers: readonly CatalogProvider[];
  readonly nodexProviders: readonly CatalogProvider[];
  readonly signedIn: boolean;
  readonly balance: number | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly rateOf: (modelId: string) => number | null;
  /** Saves a change that spends no credit, first asking when it would stop an Automation. */
  readonly apply: (next: ModelPolicy) => void;
  /** Saves a Nodex change, first asking when it would stop a chat spending credits or an Automation. */
  readonly changeCredit: (next: ModelPolicy) => void;
  /** How many Automations name an Agent's model. */
  readonly automationUsage: (instanceId: string, slug: string) => number;
  /** Saves a change without asking. */
  readonly save: (next: ModelPolicy) => void;
  readonly onOpenAccount: () => void;
}

const AgentModelsContext = createContext<AgentModels | null>(null);

function useAgentModels(): AgentModels {
  const models = useContext(AgentModelsContext);
  if (!models) throw new Error("Agent models are read inside AgentModelsProvider.");
  return models;
}

/** Loads the policy and every provider's models once for the Agent cards that show them. */
export function AgentModelsProvider({
  onOpenAccount,
  children,
}: {
  readonly onOpenAccount: () => void;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  const { settings: policy, isLoading, error: loadError, updateSettings } = useModelPolicy();
  const catalog = useModelPolicyCatalog();
  const account = useNodexAccount(true);
  const signedIn = resolveNodexAccountView(account, intl).signedIn;
  const { refreshModels } = account;
  useEffect(() => {
    if (signedIn) refreshModels();
  }, [signedIn, refreshModels]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const automations = useAutomationsQuery().data;
  const [pendingAutomationCut, setPendingAutomationCut] = useState<{
    readonly next: ModelPolicy;
    readonly proceed: (next: ModelPolicy) => void;
    readonly stopped: StoppedAutomations<Automation>;
  } | null>(null);
  const [pendingCut, setPendingCut] = useState<{
    readonly next: ModelPolicy;
    readonly subject: string;
    readonly stopped: StoppedCreditWork;
  } | null>(null);

  const value = useMemo<AgentModels>(() => {
    const providers = (catalog.data?.providers ?? []).filter(
      (provider) => provider.models.length > 0,
    );
    const nodexProviders = providers.filter(spendsNodexCredit);
    const pricingGroup = account.snapshot?.modelStatus?.pricing?.groups[0];
    const save = (next: ModelPolicy) => {
      setSaveError(null);
      void updateSettings(next).catch(() =>
        setSaveError(
          intl.formatMessage({
            id: "modelPolicy.modelsSettingsPage.couldNotSaveYourModel",
            defaultMessage: "Could not save your model choices.",
          }),
        ),
      );
    };
    /** An Automation whose model turns off stops starting, so turning it off asks first. */
    const guardAutomations =
      (proceed: (next: ModelPolicy) => void) =>
      (next: ModelPolicy): void => {
        const stopped = automationsStoppedBy({
          automations: automations ?? [],
          providers,
          current: policy,
          next,
        });
        if (!stopped) return proceed(next);
        setPendingAutomationCut({ next, proceed, stopped });
      };
    /** Turning off what a running chat is spending on has to stop that chat, so it asks first. */
    const changeCredit = (next: ModelPolicy) => {
      const stopped = creditWorkStoppedBy({
        work: catalog.data?.runningOnCredit ?? [],
        providers: nodexProviders,
        current: policy,
        next,
      });
      if (!stopped) return save(next);
      const turnedOff = nodexProviders.flatMap(({ models, ...provider }) =>
        models.filter(
          ({ slug }) => isModelOn(policy, provider, slug) && !isModelOn(next, provider, slug),
        ),
      );
      setPendingCut({
        next,
        stopped,
        subject: next.nodexOff ? "Nodex" : (turnedOff[0]?.name ?? "it"),
      });
    };
    return {
      policy,
      providers,
      nodexProviders,
      signedIn,
      balance: nodexCreditBalance(account.snapshot),
      loading: isLoading || catalog.isPending,
      error:
        saveError ??
        (loadError || catalog.error
          ? intl.formatMessage({
              id: "modelPolicy.modelsSettingsPage.couldNotLoadYourModel",
              defaultMessage: "Could not load your model choices.",
            })
          : null),
      rateOf: (modelId) =>
        pricingGroup?.models.find((model) => model.id === modelId)?.multiplier ?? null,
      apply: guardAutomations(save),
      changeCredit: guardAutomations(changeCredit),
      save,
      automationUsage: (instanceId, slug) =>
        automationsOnModel(automations ?? [], instanceId, slug),
      onOpenAccount,
    };
  }, [
    account.snapshot,
    automations,
    catalog.data,
    catalog.error,
    catalog.isPending,
    intl,
    isLoading,
    loadError,
    onOpenAccount,
    policy,
    saveError,
    signedIn,
    updateSettings,
  ]);
  return (
    <AgentModelsContext value={value}>
      {children}
      {value.error ? (
        <p role="alert" className="m-0 px-1 text-xs text-danger">
          {value.error}
        </p>
      ) : null}
      {pendingAutomationCut ? (
        <StopAutomationsDialog
          stopped={pendingAutomationCut.stopped}
          onCancel={() => setPendingAutomationCut(null)}
          onTurnOff={() => {
            pendingAutomationCut.proceed(pendingAutomationCut.next);
            setPendingAutomationCut(null);
          }}
          onSwitch={(replacement) => {
            const { next, proceed, stopped } = pendingAutomationCut;
            setPendingAutomationCut(null);
            // Each move is its own revisioned save; one that fails leaves that Automation's
            // banner and Problem to say so, while the rest still move.
            void Promise.allSettled(
              stopped.automations.map((automation) =>
                updateAutomation(buildAutomationModelUpdate(automation, replacement)),
              ),
            ).then(() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.automations.all() });
              proceed(next);
            });
          }}
        />
      ) : null}
      {pendingCut ? (
        <StopRunningDialog
          subject={pendingCut.subject}
          stopped={pendingCut.stopped}
          onCancel={() => setPendingCut(null)}
          onConfirm={() => {
            value.save(pendingCut.next);
            setPendingCut(null);
          }}
        />
      ) : null}
    </AgentModelsContext>
  );
}

/** Nodex's card, first among the Agents for someone signed in to Nodex. */
export function NodexModelsSection({
  disclosure,
}: {
  readonly disclosure: NodexSettingsDisclosureState;
}) {
  const models = useAgentModels();
  if (!models.signedIn) return null;
  return (
    <NodexCard
      providers={models.nodexProviders}
      loading={models.loading}
      policy={models.policy}
      balance={models.balance}
      rateOf={models.rateOf}
      query=""
      disclosure={disclosure}
      onPolicyChange={models.changeCredit}
      onOpenAccount={models.onOpenAccount}
    />
  );
}

/** An Agent's whole-list moves: All on, All off, and Free only where its models start off. */
function ProviderModelActions({ provider }: { readonly provider: CatalogProvider }) {
  const { policy, apply } = useAgentModels();
  const setAll = (pick: (slug: string) => boolean) =>
    apply(
      provider.models
        .filter(
          (model) => !isWorkBuddy(provider) || !pick(model.slug) || model.creditMultiplier === 0,
        )
        .reduce((next, model) => setModelOn(next, provider, model.slug, pick(model.slug)), policy),
    );
  return (
    <ListActions>
      {offersFreeOnly(provider.driver) ? (
        <ListAction onClick={() => setAll(isFreeModel)}>
          <FormattedMessage
            id="modelPolicy.modelsSettingsPage.freeOnly"
            defaultMessage="Free only"
          />
        </ListAction>
      ) : null}
      <ListAction onClick={() => setAll(() => true)}>
        {isWorkBuddy(provider) ? (
          <FormattedMessage id="modelPolicy.workbuddy.freeOn" defaultMessage="Enable free models" />
        ) : (
          <FormattedMessage id="modelPolicy.modelsSettingsPage.allOn" defaultMessage="All on" />
        )}
      </ListAction>
      <ListAction onClick={() => setAll(() => false)}>
        <FormattedMessage id="modelPolicy.modelsSettingsPage.allOff" defaultMessage="All off" />
      </ListAction>
    </ListActions>
  );
}

/** One provider's models, each with its own switch. */
function ProviderModelGrid({
  provider,
  query = "",
}: {
  readonly provider: CatalogProvider;
  readonly query?: string;
}) {
  const { policy, apply, automationUsage } = useAgentModels();
  const names = new Set<string>();
  const duplicateNames = new Set<string>();
  for (const model of provider.models) {
    if (names.has(model.name)) duplicateNames.add(model.name);
    names.add(model.name);
  }
  return (
    <ModelGrid>
      {provider.models
        .filter((model) => matches(model.name, model.slug, query))
        .map((model) => (
          <ModelRow
            key={model.slug}
            label={model.name}
            modelId={duplicateNames.has(model.name) ? model.slug : undefined}
            nativeMultiplier={model.creditMultiplier}
            automations={automationUsage(provider.instanceId, model.slug)}
            disabled={isWorkBuddy(provider) && model.creditMultiplier === undefined}
            on={providerModelIsOn(policy, provider, model)}
            onChange={(next) => apply(setModelOn(policy, provider, model.slug, next))}
          />
        ))}
    </ModelGrid>
  );
}

const providerModelIsOn = (
  policy: ModelPolicy,
  provider: CatalogProvider,
  model: CatalogProvider["models"][number],
) =>
  (!isWorkBuddy(provider) || model.creditMultiplier !== undefined) &&
  isModelSwitchOn(policy, provider, model.slug);

function modelsOnSummary(
  policy: ModelPolicy,
  provider: CatalogProvider,
  intl: ReturnType<typeof useIntl>,
): string {
  return intl.formatMessage(
    {
      id: "modelPolicy.modelsSettingsPage.valueOfValueOn",
      defaultMessage: "{value1} of {value2} on",
    },
    {
      value1: provider.models.filter((model) => providerModelIsOn(policy, provider, model)).length,
      value2: provider.models.length,
    },
  );
}

/**
 * A closed list says which models are on, not just how many, while some are on and some off:
 * the count alone makes a person open the list to find out what an Agent can run.
 */
function modelsOnPreview(
  policy: ModelPolicy,
  provider: CatalogProvider,
  intl: ReturnType<typeof useIntl>,
): string {
  const on = provider.models.filter((model) => providerModelIsOn(policy, provider, model));
  const count = modelsOnSummary(policy, provider, intl);
  if (on.length === 0 || on.length === provider.models.length) return count;
  return `${count} · ${intl.formatList(
    on.map((model) => model.name),
    { type: "unit" },
  )}`;
}

const RECOMMENDED = "recommended";
const modelValue = (slug: string) => `model:${slug}`;

/**
 * The model this Agent's default runs wherever work names none: the Agent's recommendation until
 * the person chooses one. A chosen model that is off or gone keeps its place, and the row says
 * what runs meanwhile.
 */
function DefaultModelRow({
  provider,
  variant,
}: {
  readonly provider: CatalogProvider;
  readonly variant: "default" | "nested";
}) {
  const intl = useIntl();
  const { policy, apply } = useAgentModels();
  const setNewChatChoice = useSetPersistedAtom(agentRuntimeNewChatChoiceAtom());
  const usable = (model: CatalogProvider["models"][number]) =>
    providerModelIsOn(policy, provider, model);
  const on = provider.models.filter(usable);
  if (on.length < 2) return null;
  const chosen = chosenDefaultModel(policy, provider);
  const recommended = resolveDefaultModel(provider.models, undefined, usable);
  const runs = resolveDefaultModel(provider.models, chosen, usable);
  const chosenModel = provider.models.find((model) => model.slug === chosen);
  const label = intl.formatMessage(DEFAULT_MODEL_MESSAGES.label);
  const recommendedLabel = intl.formatMessage(DEFAULT_MODEL_MESSAGES.recommended);
  const choose = (model: string | null) => {
    apply(setDefaultModel(policy, provider, model));
    const next = model ?? recommended?.slug;
    if (next)
      void setNewChatChoice((current) => withNewChatDefault(current, provider.instanceId, next));
  };
  return (
    <NodexSettingsRow
      label={label}
      variant={variant}
      description={
        chosen === undefined || !runs || runs.slug === chosen
          ? undefined
          : chosenModel
            ? intl.formatMessage(
                {
                  id: "modelPolicy.defaultModel.chosenOff",
                  defaultMessage: "{chosen} is off, so {runs} runs for now.",
                },
                { chosen: chosenModel.name, runs: runs.name },
              )
            : intl.formatMessage(
                {
                  id: "modelPolicy.defaultModel.chosenGone",
                  defaultMessage: "{chosen} is no longer offered, so {runs} runs for now.",
                },
                { chosen, runs: runs.name },
              )
      }
    >
      <NodexOptionPicker
        search={on.length > 10 ? "filter" : "none"}
        align="end"
        value={chosen === undefined ? RECOMMENDED : modelValue(chosen)}
        options={[
          { value: RECOMMENDED, label: recommendedLabel, detail: recommended?.name },
          ...on.map((model) => ({
            value: modelValue(model.slug),
            label: model.name,
            searchText: `${model.name} ${model.slug}`,
          })),
        ]}
        onValueChange={(value) =>
          choose(value === RECOMMENDED ? null : value.slice(modelValue("").length))
        }
        triggerButton={
          <NodexSettingsDropdownTrigger aria-label={label} className="min-w-48 justify-between">
            <span className="truncate">
              {chosen === undefined
                ? `${recommendedLabel} · ${recommended?.name ?? ""}`
                : (chosenModel?.name ?? chosen)}
            </span>
          </NodexSettingsDropdownTrigger>
        }
      />
    </NodexSettingsRow>
  );
}

const DEFAULT_MODEL_MESSAGES = defineMessages({
  label: { id: "modelPolicy.defaultModel.label", defaultMessage: "Default model" },
  recommended: { id: "modelPolicy.defaultModel.recommended", defaultMessage: "Recommended" },
});

/** When this Agent's account last said which models it offers, and asking it again now. */
function ModelsFreshness({ provider }: { readonly provider: CatalogProvider }) {
  const intl = useIntl();
  const now = useMinuteNow();
  const { mutate: refresh, isPending } = useRefreshAgentModels(provider.instanceId);
  // A list the last check could not read again has no honest time to show.
  const unanswered =
    provider.checkPending || provider.modelsProvisional || provider.status === "error";
  const checkedAt = unanswered ? NaN : Date.parse(provider.checkedAt);
  return (
    <span className="flex items-center gap-1">
      {Number.isNaN(checkedAt) ? null : (
        <span className="text-xs text-token-description-foreground tabular-nums">
          {now - checkedAt < 60_000
            ? intl.formatMessage({
                id: "modelPolicy.agentModels.checkedNow",
                defaultMessage: "Checked just now",
              })
            : intl.formatMessage(
                { id: "modelPolicy.agentModels.checked", defaultMessage: "Checked {when}" },
                { when: formatTimeAgo(intl, checkedAt, now) },
              )}
        </span>
      )}
      <NodexIconButton
        size="xs"
        ariaLabel={intl.formatMessage({
          id: "components.agentModelPicker.refresh",
          defaultMessage: "Refresh models",
        })}
        icon={RefreshIcon}
        className={cn(isPending && "[&_svg]:animate-spin")}
        disabled={isPending}
        onClick={() => refresh()}
      />
    </span>
  );
}

/**
 * An Agent instance's models inside its card: its default model, then one row saying which are
 * on, opening to the list with its whole-list moves beside the row's Hide. Absent until the Agent
 * advertises models, such as before it signs in.
 */
export function InstanceModels({
  instanceId,
  variant = "default",
}: {
  readonly instanceId: string;
  /** Nested inside an open profile or connection, among its lighter rows. */
  readonly variant?: "default" | "nested";
}) {
  const intl = useIntl();
  // A card shown outside Settings › Agents, such as in setup, has no model list of its own.
  const models = useContext(AgentModelsContext);
  const [expanded, setExpanded] = useState(false);
  const provider = models?.providers.find((entry) => entry.instanceId === instanceId);
  if (!models || !provider) return null;
  const { policy } = models;
  return (
    <>
      <DefaultModelRow provider={provider} variant={variant} />
      <NodexSettingsRevealRow
        variant={variant}
        label={intl.formatMessage({
          id: "modelPolicy.agentModels.models",
          defaultMessage: "Models",
        })}
        description={
          expanded
            ? modelsOnSummary(policy, provider, intl)
            : modelsOnPreview(policy, provider, intl)
        }
        open={expanded}
        onOpenChange={(open) => {
          setExpanded(open);
          if (open && isWorkBuddy(provider) && provider.auth.status === "authenticated")
            refreshWorkBuddyCatalog([instanceId]);
        }}
        actions={
          <>
            {/* Credits and API keys are checked where they are set up, not per Agent account. */}
            {provider.source === "nodex" ? null : <ModelsFreshness provider={provider} />}
            {expanded ? <ProviderModelActions provider={provider} /> : null}
          </>
        }
      >
        <div className="pb-2">
          <ProviderModelGrid provider={provider} />
        </div>
      </NodexSettingsRevealRow>
    </>
  );
}

/** What a model filter finds across Nodex and every Agent, each under the provider that runs it. */
export function ModelFilterResults({ query }: { readonly query: string }) {
  const intl = useIntl();
  const models = useAgentModels();
  const nodexMatches =
    models.signedIn &&
    models.nodexProviders.some((provider) =>
      provider.models.some((model) => matches(model.name, model.slug, query)),
    );
  const others = models.providers.filter(
    (provider) =>
      !spendsNodexCredit(provider) &&
      provider.models.some((model) => matches(model.name, model.slug, query)),
  );
  if (!nodexMatches && others.length === 0)
    return (
      <p className="m-0 px-1 text-sm text-token-text-secondary">
        {intl.formatMessage({
          id: "modelPolicy.agentModels.noModelsMatch",
          defaultMessage: "No models match.",
        })}
      </p>
    );
  return (
    <div className="flex flex-col gap-3">
      {nodexMatches ? (
        <NodexCard
          providers={models.nodexProviders}
          loading={models.loading}
          policy={models.policy}
          balance={models.balance}
          rateOf={models.rateOf}
          query={query}
          disclosure={{ open: true, onOpenChange: () => undefined }}
          onPolicyChange={models.changeCredit}
          onOpenAccount={models.onOpenAccount}
        />
      ) : null}
      {others.map((provider) => (
        <NodexSettingsSection
          key={provider.instanceId}
          title={provider.displayName ?? provider.instanceId}
        >
          <div className="flex flex-col pb-2">
            <ListHeader count={modelsOnSummary(models.policy, provider, intl)}>
              <ProviderModelActions provider={provider} />
            </ListHeader>
            <ProviderModelGrid provider={provider} query={query} />
          </div>
        </NodexSettingsSection>
      ))}
    </div>
  );
}
