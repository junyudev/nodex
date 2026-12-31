import { identifyModel, type ModelVendor } from "@nodex/insights-cards/model-name";
import { CODEX_AGENT_BACKEND_BINDING } from "../../../../shared/agent-backend";
import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { isHostedChat } from "@/lib/hosted-chat";
import { useObservedModelPolicy } from "@/lib/use-observed-model-policy";
import {
  agentModelKey,
  agentRuntimeQualifier,
  formatAgentCreditMultiplier,
  flattenAgentConfigOptions,
} from "@/lib/agent-model-selection";
import { agentEffortLabel } from "@/lib/agent-runtime-model-selection";
import {
  formatCodexModelLabel,
  resolveCodexReasoningEffortOptions,
  resolveCodexSpeedTiers,
  type CodexSpeedTierOption,
} from "@/lib/codex-thread-settings";
import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import {
  resolveIntelligenceEffortPosition,
  resolveIntelligenceEffortStops,
  settleIntelligenceIntentOverlay,
  THINKING_OFF_EFFORT_STOP,
  type IntelligenceEffortStop,
  type IntelligenceIntentOverlay,
} from "@/lib/intelligence-effort";
import { listedModelCatalog } from "@/lib/listed-agent-model-catalog";
import type { AgentBackendBinding } from "../../../../shared/agent-backend";
import { isClaudeEffortLevel } from "../../../../shared/claude-models";
import { codexSpeed, type CodexSpeed } from "../../../../shared/codex-service-tier";
import { isModelOn } from "../../../../shared/model-policy";
import {
  isProviderKeyRuntimeInstanceId,
  providerKeyPresetOfInstanceId,
} from "../../../../shared/provider-keys";
import type {
  AgentIntelligenceDropdownProps,
  AgentNativeIntelligencePatch,
  AgentNativeIntelligencePresentation,
} from "./agent-intelligence-dropdown";
import type {
  AgentModelCatalogPresentation,
  AgentModelPickerEntry,
} from "./agent-model-catalog-presentation";
import { CODEX_PERSISTENT_EFFORT } from "../../../../shared/agents/codex";
import type { IntelligenceModeIndicator } from "./intelligence-controls";

export type { AgentModelCatalogPresentation } from "./agent-model-catalog-presentation";

export interface AgentIntelligenceModelChoice {
  readonly key: string;
  readonly binding: AgentBackendBinding;
  readonly label: string;
  /** Set when the model comes through the person's own endpoint, which can serve any maker's. */
  readonly endpoint: {
    /** Who made the model; null when its ID doesn't say. */
    readonly vendor: ModelVendor | null;
    /** What the person calls the connection. */
    readonly connection: string;
    /** The model's ID, only when another of the connection's models has the same name. */
    readonly modelId: string | null;
  } | null;
  readonly detail: string | null;
  readonly tooltip: string | null;
  readonly searchText: string;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly off: boolean;
  readonly opensSettings: boolean;
}

/**
 * Which of a model's own options a choice keeps: all of them; its effort alone, where the model
 * runs at its own speed and modes; or none, where Nodex decides them.
 */
export type AgentModelPickerOptions = "all" | "effort" | "none";

export interface AgentIntelligenceOptionChoice {
  readonly value: string;
  readonly label: string;
  readonly description: string | null;
  readonly current: boolean;
}

interface AgentIntelligenceOptionRow {
  readonly label: string;
  readonly value: string;
  readonly choices: readonly AgentIntelligenceOptionChoice[];
  readonly choose: ((value: string) => Promise<void>) | null;
}

interface AgentIntelligenceToggle {
  readonly on: boolean;
  readonly description: string;
  readonly set: (on: boolean) => Promise<void>;
}

export interface AgentIntelligenceMenu {
  readonly catalog: AgentModelCatalogPresentation;
  readonly modelLabel: string;
  readonly models: {
    readonly choices: readonly AgentIntelligenceModelChoice[];
    readonly loading: boolean;
    readonly error: string | null;
    readonly choose: (choice: AgentIntelligenceModelChoice) => Promise<void>;
    readonly currentKey: string;
  };
  readonly effort: {
    readonly label: string;
    readonly choices: readonly AgentIntelligenceOptionChoice[];
    /** What to know about the levels as a whole, such as that nothing confirmed them. */
    readonly note: string | null;
    readonly choose: (value: string) => Promise<void>;
  } | null;
  /** Codex's speeds: Standard and every faster tier the model offers. */
  readonly speed: {
    readonly tiers: readonly CodexSpeedTierOption[];
    readonly value: CodexSpeed | null;
    readonly choose: (value: CodexSpeed | null) => Promise<void>;
  } | null;
  /** An Agent's own Fast switch, where it has one instead of Codex's speeds. */
  readonly fast: AgentIntelligenceToggle | null;
  readonly ultracode:
    | (AgentIntelligenceToggle & {
        readonly unavailableReason: string | null;
      })
    | null;
  readonly thinking: AgentIntelligenceToggle | null;
  readonly effortSlider: {
    readonly stops: readonly IntelligenceEffortStop[];
    readonly value: string | null;
    readonly isDefault: boolean;
    /** The speed in force, which streams through the filled track. */
    readonly flow: CodexSpeed | null;
    readonly choose: (value: string) => Promise<void>;
    /** Codex's Persistent effort, offered as the track's own endpoint beyond its levels. */
    readonly persistent: {
      readonly stop: IntelligenceEffortStop;
      readonly active: boolean;
      /** Enters Persistent, or leaves it for the level it was entered from. */
      readonly toggle: () => Promise<void>;
    } | null;
  } | null;
  readonly reasoningLabel: string;
  readonly reasoningEffort: string;
  readonly indicators: readonly IntelligenceModeIndicator[];
  readonly context: AgentIntelligenceOptionRow | null;
  readonly configOptions: readonly (AgentIntelligenceOptionRow & { readonly id: string })[];
  readonly mode: AgentIntelligenceOptionRow | null;
  readonly hasOptions: boolean;
}

const CODEX_AGENT = { binding: CODEX_AGENT_BACKEND_BINDING, label: "Codex" } as const;
/** Uses the supplied catalog, or filters a plain list through the shared Profile policy. */
export function useAgentModelCatalog(
  props: AgentIntelligenceDropdownProps,
): AgentModelCatalogPresentation {
  const supplied = props.provider?.modelCatalog;
  const policy = useObservedModelPolicy(!supplied && !isHostedChat());
  if (supplied) return supplied;
  const agent = props.agent ?? CODEX_AGENT;
  const provider = agent.binding;
  const models =
    policy && provider
      ? props.models.filter(
          // A saved choice stays visible, so turning it off never changes it silently.
          (model) => isModelOn(policy, provider, model.id) || model.id === props.selection.model,
        )
      : props.models;
  return listedModelCatalog({
    binding: agent.binding,
    label: agent.label,
    models,
    selection: props.selection,
    onSelectionChange: props.onSelectionChange,
  });
}

interface NativeIntelligenceWrite {
  readonly patch: AgentNativeIntelligencePatch;
  readonly shown: IntelligenceIntentOverlay;
  readonly waiters: readonly { resolve: () => void; reject: (error: unknown) => void }[];
}

/** Keep queue-empty detection and worker release in the same continuation. */
async function drainNativeIntelligence({
  nativeRef,
  queued,
  draining,
  setOverlay,
}: {
  readonly nativeRef: { readonly current: AgentNativeIntelligencePresentation | undefined };
  readonly queued: { current: NativeIntelligenceWrite | null };
  readonly draining: { current: boolean };
  readonly setOverlay: Dispatch<SetStateAction<IntelligenceIntentOverlay>>;
}) {
  const readQueue = () => queued.current;
  const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  if (draining.current) return;
  draining.current = true;
  try {
    while (true) {
      const next = readQueue();
      if (!next) {
        await nextFrame();
        // A choice can arrive during the idle frame. Check again before releasing the worker.
        if (readQueue()) continue;
        setOverlay({});
        return;
      }
      queued.current = null;
      try {
        const native = nativeRef.current;
        if (!native) {
          throw new Error(
            getIntl().formatMessage({
              id: "components.agentModelPicker.updateError",
              defaultMessage: "Could not update model options",
            }),
          );
        }
        await native.change(next.patch);
        for (const waiter of next.waiters) waiter.resolve();
      } catch (error) {
        const newer = readQueue();
        setOverlay((current) =>
          Object.fromEntries(
            Object.entries(current).filter(
              ([key]) => !(key in next.shown) || (newer && key in newer.shown),
            ),
          ),
        );
        for (const waiter of next.waiters) waiter.reject(error);
      }
      // The next change builds on this one once it has rendered.
      await nextFrame();
    }
  } finally {
    draining.current = false;
  }
}

function useNativeIntelligenceWrites(native: AgentNativeIntelligencePresentation | undefined) {
  const [overlay, setOverlay] = useState<IntelligenceIntentOverlay>({});
  const nativeRef = useRef(native);
  useLayoutEffect(() => {
    nativeRef.current = native;
  });
  const queued = useRef<NativeIntelligenceWrite | null>(null);
  const draining = useRef(false);

  const changeNative = (
    patch: AgentNativeIntelligencePatch,
    shown: IntelligenceIntentOverlay = {},
  ) => {
    setOverlay((current) => ({ ...current, ...shown }));
    return new Promise<void>((resolve, reject) => {
      queued.current = {
        patch: { ...queued.current?.patch, ...patch },
        shown: { ...queued.current?.shown, ...shown },
        waiters: [...(queued.current?.waiters ?? []), { resolve, reject }],
      };
      void drainNativeIntelligence({ nativeRef, queued, draining, setOverlay });
    });
  };
  return { overlay, changeNative };
}

const isCustomEndpoint = ({ instanceId }: AgentBackendBinding) =>
  providerKeyPresetOfInstanceId(instanceId) === "custom";

/** Names that more than one model of the same custom endpoint reads as. */
function sharedEndpointNames(entries: readonly AgentModelPickerEntry[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { binding, model } of entries) {
    if (!isCustomEndpoint(binding)) continue;
    const key = agentModelKey(binding, model.displayName);
    if (seen.has(key)) shared.add(key);
    seen.add(key);
  }
  return shared;
}

function modelChoice(
  entry: AgentModelPickerEntry,
  selectedKey: string,
  sharedNames: ReadonlySet<string>,
  intl: IntlShape,
  off: boolean,
): AgentIntelligenceModelChoice {
  const { binding, label, model, unavailableReason } = entry;
  const key = agentModelKey(binding, model.id);
  const endpoint = isCustomEndpoint(binding)
    ? {
        vendor: identifyModel(model.id).vendor,
        connection: label,
        modelId: sharedNames.has(agentModelKey(binding, model.displayName)) ? model.id : null,
      }
    : null;
  const opensSettings = off && entry.spendsCredit === true;
  const freeLabel =
    model.creditMultiplier === 0
      ? intl.formatMessage({ id: "components.agentModelPicker.free", defaultMessage: "Free" })
      : null;
  const rate =
    model.creditMultiplier === undefined
      ? null
      : intl.formatMessage(
          {
            id: "components.agentModelPicker.creditMultiplier",
            defaultMessage: "Credit multiplier {rate}",
          },
          { rate: formatAgentCreditMultiplier(model.creditMultiplier) },
        );
  const stateLabel = off
    ? intl.formatMessage({ id: "components.agentModelPicker.off", defaultMessage: "Off" })
    : unavailableReason
      ? (entry.unavailableLabel ??
        intl.formatMessage({
          id: "components.agentModelPicker.unavailable",
          defaultMessage: "Unavailable",
        }))
      : freeLabel;
  const hint = off
    ? opensSettings
      ? intl.formatMessage({
          id: "components.agentModelPicker.enableInSettings",
          defaultMessage: "Turn on in Settings",
        })
      : intl.formatMessage({
          id: "components.agentModelPicker.enableAndUse",
          defaultMessage: "Turn on and use",
        })
    : (unavailableReason ?? ((!endpoint && model.description) || model.id));
  return {
    key: off ? `off:${key}` : key,
    binding,
    label: model.displayName,
    endpoint,
    detail:
      [endpoint ? null : agentRuntimeQualifier(binding, label), stateLabel]
        .filter(Boolean)
        .join(" · ") || null,
    tooltip: rate ? `${hint} · ${rate}` : hint,
    searchText: [model.displayName, model.id, label, binding.driver, freeLabel]
      .filter(Boolean)
      .join(" "),
    current: key === selectedKey,
    disabled: !off && unavailableReason !== undefined,
    off,
    opensSettings,
  };
}

function modelChoices(
  catalog: AgentModelCatalogPresentation,
  currentKey: string,
  intl: IntlShape,
): AgentIntelligenceMenu["models"] {
  const sharedNames = sharedEndpointNames([...catalog.entries, ...(catalog.off?.entries ?? [])]);
  const listed = catalog.entries.map((entry) => ({
    choice: modelChoice(entry, currentKey, sharedNames, intl, false),
    entry,
  }));
  const off =
    catalog.off?.entries.map((entry) => ({
      choice: modelChoice(entry, currentKey, sharedNames, intl, true),
      entry,
    })) ?? [];
  const rows = [...listed, ...off];
  return {
    currentKey,
    choices: rows.map(({ choice }) => choice),
    loading: catalog.loading,
    error: catalog.error ?? null,
    choose: async ({ key }) => {
      const row = rows.find(({ choice }) => choice.key === key);
      if (!row || row.choice.disabled) return;
      // Credit is only ever turned on deliberately, where its consequences are stated.
      if (row.choice.opensSettings) return catalog.manageModels?.("nodex");
      if (row.choice.off) return catalog.off?.choose(row.entry.selection);
      return catalog.choose(row.entry.selection);
    },
  };
}

function projectConfigOptions(catalog: AgentModelCatalogPresentation, intl: IntlShape) {
  const { changeConfig } = catalog;
  return (catalog.configOptions ?? [])
    .filter((option) => option.category !== "model")
    .map((option) => {
      const value = String(option.currentValue);
      const choices =
        option.type === "boolean"
          ? [
              {
                value: "true",
                label: intl.formatMessage({
                  id: "components.agentModelPicker.on",
                  defaultMessage: "On",
                }),
                description: null,
                current: value === "true",
              },
              {
                value: "false",
                label: intl.formatMessage({
                  id: "components.agentModelPicker.off",
                  defaultMessage: "Off",
                }),
                description: null,
                current: value === "false",
              },
            ]
          : flattenAgentConfigOptions(option).map((entry) => ({
              value: entry.value,
              label: entry.name,
              description: entry.description,
              current: value === entry.value,
            }));
      return {
        id: option.id,
        label: option.name,
        value,
        choices,
        choose: changeConfig
          ? async (value: string) =>
              changeConfig(option.id, option.type === "boolean" ? value === "true" : value)
          : null,
      };
    });
}

export function useAgentIntelligenceMenu(
  props: AgentIntelligenceDropdownProps & {
    readonly catalog: AgentModelCatalogPresentation;
    readonly options?: AgentModelPickerOptions;
  },
): AgentIntelligenceMenu {
  const intl = useIntl();
  const { catalog, selection, models, provider, onSelectionChange } = props;
  const scope = props.options ?? "all";
  const modelOnly = scope === "none";
  // An effort-only choice runs at the model's own speed and with its own modes.
  const withModes = scope === "all";
  const isCodex = selection.kind === "codex";
  // Codex and Claude show every option their models have as a control of its own; any other
  // Agent lists the options beyond effort as it names them.
  const hasNativeOptions = isCodex || selection.kind === "claudeAgent";
  const native = provider?.nativeIntelligence;
  const { overlay, changeNative } = useNativeIntelligenceWrites(native);
  const currentKey = agentModelKey(catalog.selected.binding, catalog.selected.model);
  const active = catalog.entries.find(
    (entry) => agentModelKey(entry.binding, entry.model.id) === currentKey,
  );
  const modelLabel =
    active?.model.displayName ??
    (selection.model
      ? formatCodexModelLabel(selection.model, models)
      : intl.formatMessage({
          id: "components.agentModelPicker.chooseModel",
          defaultMessage: "Choose model",
        }));
  const currentModel = active?.model ?? models.find((model) => model.id === selection.model);
  const usesApiKey = isProviderKeyRuntimeInstanceId(catalog.selected.binding.instanceId);
  const reasoningOptions =
    currentModel?.supportedReasoningEfforts ??
    (isCodex && !usesApiKey ? resolveCodexReasoningEffortOptions(selection.model, models) : []);
  // Every Agent's effort is the same ordinal choice, so it takes the same track.
  const levels = modelOnly
    ? []
    : resolveIntelligenceEffortStops(
        {
          efforts: reasoningOptions,
          label: (effort) => agentEffortLabel(selection.kind, effort, intl),
          canDisableThinking: native?.capabilities.disableThinking === true,
        },
        intl,
      );
  const gatewayDefault = usesApiKey && isCodex && levels.length > 0;
  const stops = gatewayDefault
    ? [
        {
          value: "default",
          label: intl.formatMessage({
            id: "components.agentModelPicker.gatewayDefault",
            defaultMessage: "Provider default",
          }),
        },
        ...levels,
      ]
    : levels;
  // Persistent changes how Codex works rather than how long it thinks, so it is the track's own
  // endpoint and the levels before it keep the track.
  const persistentStop = stops.find((stop) => stop.value === CODEX_PERSISTENT_EFFORT);
  const trackStops = persistentStop ? stops.filter((stop) => stop !== persistentStop) : stops;
  // The level Persistent was entered from; leaving it returns there, else to the highest level.
  const [effortBeforePersistent, setEffortBeforePersistent] = useState<string | null>(null);
  const committedEffort = resolveIntelligenceEffortPosition({
    stops,
    selected: selection.reasoningEffort,
    modelDefault: gatewayDefault ? "default" : currentModel?.defaultReasoningEffort,
    thinkingOff: native?.selected.thinking === false,
  });
  const codexTier = isCodex ? codexSpeed(selection.serviceTier) : null;
  const speedTiers =
    isCodex && withModes && (!usesApiKey || currentModel?.serviceTiers)
      ? resolveCodexSpeedTiers(selection.model, currentModel ? [currentModel] : models)
      : [];
  const committedFast = isCodex ? codexTier !== null : native?.selected.fast === true;
  const committedUltracode =
    native?.capabilities.ultracode === true && native.selected.ultracode === true;
  const shown = settleIntelligenceIntentOverlay(overlay, {
    effort: committedEffort.value,
    fast: committedFast,
    ultracode: committedUltracode,
  });
  const position =
    shown.effort === undefined ? committedEffort : { value: shown.effort, isDefault: false };
  const fastOn = shown.fast ?? committedFast;
  const ultracodeOn = shown.ultracode ?? committedUltracode;
  const speedInForce = isCodex ? codexTier : fastOn ? "fast" : null;
  const indicators: AgentIntelligenceMenu["indicators"] = [
    ...(speedInForce ? [speedInForce] : []),
    ...(ultracodeOn ? (["ultracode"] as const) : []),
  ];
  const reasoningLabel =
    shown.effort !== undefined
      ? (stops.find((stop) => stop.value === shown.effort)?.label ?? "")
      : native?.selected.thinking === false
        ? intl.formatMessage({ id: "components.agentModelPicker.off", defaultMessage: "Off" })
        : (levels.find((stop) => stop.value === selection.reasoningEffort)?.label ?? "");
  const reasoningEffort =
    shown.effort ??
    (native?.selected.thinking === false ? THINKING_OFF_EFFORT_STOP : selection.reasoningEffort);

  const chooseEffort = async (value: string) => {
    if (!stops.some((stop) => stop.value === value)) return;
    if (native && value === THINKING_OFF_EFFORT_STOP)
      return changeNative({ thinking: false }, { effort: value });
    if (native && isClaudeEffortLevel(value))
      return changeNative({ effort: value, thinking: true }, { effort: value });
    return onSelectionChange({ ...selection, reasoningEffort: value }, "reasoningEffort");
  };
  const persistentActive = persistentStop !== undefined && position.value === persistentStop.value;
  const persistent = persistentStop
    ? {
        stop: persistentStop,
        active: persistentActive,
        toggle: async () => {
          if (!persistentActive) {
            setEffortBeforePersistent(position.value);
            return chooseEffort(persistentStop.value);
          }
          setEffortBeforePersistent(null);
          const back =
            trackStops.find((stop) => stop.value === effortBeforePersistent) ??
            trackStops.findLast((stop) => stop.value !== THINKING_OFF_EFFORT_STOP);
          if (back) return chooseEffort(back.value);
        },
      }
    : null;
  const effortSlider =
    trackStops.length > 1
      ? {
          stops: trackStops,
          ...position,
          isDefault: position.isDefault && !gatewayDefault,
          flow: speedInForce,
          choose: chooseEffort,
          persistent,
        }
      : null;
  const configOptions = !withModes || hasNativeOptions ? [] : projectConfigOptions(catalog, intl);
  const effort = effortSlider
    ? {
        label: reasoningLabel,
        choices: stops.map((stop) => ({
          value: stop.value,
          label: stop.label,
          description: stop.description ?? null,
          current: stop.value === position.value,
        })),
        note: currentModel?.unverifiedReasoningEffort
          ? intl.formatMessage({
              id: "components.agentModelPicker.unverifiedEffort",
              defaultMessage: "This gateway doesn’t check levels. Some may have no effect.",
            })
          : null,
        choose: chooseEffort,
      }
    : null;

  const speed =
    speedTiers.length > 0
      ? {
          tiers: speedTiers,
          value: codexTier,
          choose: async (serviceTier: CodexSpeed | null) =>
            onSelectionChange({ ...selection, serviceTier }, "serviceTier"),
        }
      : null;
  const fast =
    withModes && !isCodex && native?.capabilities.fastMode
      ? {
          on: fastOn,
          description: intl.formatMessage({
            id: "components.agentModelPicker.fastDescription",
            defaultMessage: "Faster output. Uses more usage.",
          }),
          set: (fast: boolean) => changeNative({ fast }, { fast }),
        }
      : null;
  const unavailableReason = native?.capabilities.ultracodeUnavailableReason || null;
  const ultracode =
    withModes && (native?.capabilities.ultracode || unavailableReason)
      ? {
          on: ultracodeOn && !unavailableReason,
          description: intl.formatMessage({
            id: "components.agentModelPicker.ultracodeDescription",
            defaultMessage:
              "Plans and runs a multi-agent workflow for each substantive task, at any effort. Uses usage much faster.",
          }),
          unavailableReason,
          set: async (ultracode: boolean) => {
            if (unavailableReason) return;
            return changeNative({ ultracode }, { ultracode });
          },
        }
      : null;
  // A model with a thinking switch but no effort levels shows that switch as a mode.
  const thinking =
    !modelOnly && native?.capabilities.disableThinking && reasoningOptions.length === 0
      ? {
          on: native.selected.thinking === true,
          description: intl.formatMessage({
            id: "components.agentModelPicker.thinkingDescription",
            defaultMessage: "Reason before answering.",
          }),
          set: (thinking: boolean) => changeNative({ thinking }),
        }
      : null;
  const contextWindows = [...new Set(native?.capabilities.contextWindows ?? [])];
  const contextValue = native?.selected.contextInherited
    ? "default"
    : (native?.selected.context ?? "");
  const context =
    contextWindows.length > 1
      ? {
          label: intl.formatMessage({
            id: "components.agentModelPicker.context",
            defaultMessage: "Context",
          }),
          value: contextValue,
          choices: [
            {
              value: "default",
              label: intl.formatMessage({
                id: "components.agentModelPicker.default",
                defaultMessage: "Default",
              }),
              description: null,
              current: contextValue === "default",
            },
            ...contextWindows.map((value) => ({
              value,
              label: value,
              description: null,
              current: value === contextValue,
            })),
          ],
          choose: (value: string) => changeNative({ context: value === "default" ? null : value }),
        }
      : null;
  const { modes, changeMode } = catalog;
  const mode =
    modes && modes.availableModes.length > 0 && changeMode
      ? {
          label: intl.formatMessage({
            id: "components.agentModelPicker.mode",
            defaultMessage: "Mode",
          }),
          value: modes.currentModeId,
          choices: modes.availableModes.map((mode) => ({
            value: mode.id,
            label: mode.name,
            description: mode.description,
            current: mode.id === modes.currentModeId,
          })),
          choose: changeMode,
        }
      : null;
  const hasOptions =
    Boolean(effortSlider || thinking || speed || fast || ultracode || context || mode) ||
    configOptions.length > 0;

  return {
    catalog,
    modelLabel,
    models: modelChoices(catalog, currentKey, intl),
    effort,
    // A track promises that each step does more; levels nobody confirmed are a list with a note.
    effortSlider:
      currentModel?.manualReasoningEffort || currentModel?.unverifiedReasoningEffort
        ? null
        : effortSlider,
    speed,
    fast,
    ultracode,
    thinking,
    reasoningLabel,
    reasoningEffort,
    indicators,
    context,
    configOptions,
    mode,
    hasOptions,
  };
}
