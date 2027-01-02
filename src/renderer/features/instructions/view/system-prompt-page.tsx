import { defineMessage, defineMessages, useIntl, type IntlShape } from "@/lib/i18n";
import { useEffect, type ReactNode } from "react";
import { NodexSwitch } from "@/components/ui/button";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import {
  NodexSettingsRow,
  NodexSettingsSection,
  NodexSettingsTextField,
} from "@/components/ui/settings";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { PAGE_TITLE_TEXT_CLASS_NAME } from "@/components/block-documents/page-title-typography";
import { useSystemPromptOptions } from "@/lib/system-prompt-options";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import { instructionAgentLabel } from "../../../../shared/agent-instruction-targets";
import {
  SYSTEM_PROMPT_NAME_MAX_LENGTH,
  SYSTEM_PROMPT_TEXT_MAX_LENGTH,
} from "../../../../shared/system-prompt-limits";
import {
  isModSystemPromptId,
  isSystemPromptBlank,
  isSystemPromptReady,
  ownSystemPrompt,
  systemPromptTitle,
  type ChatSystemPrompt,
  type SavedSystemPrompt,
} from "../../../../shared/system-prompts";
import type { CustomizeContext, CustomizeItemHost } from "../../plugins/customize-navigation";
import { useInstructionFiles } from "../instruction-files";
import { agentInstructionsTitle } from "../instruction-presentation";
import { MODS_TITLE } from "../system-prompt-presentation";
import { useSystemPrompts } from "../use-agent-guidance";
import {
  GuidanceActionsMenu,
  GuidanceItemPage,
  GuidanceTitleField,
  MissingGuidanceItem,
} from "./guidance-item";
import { GuidanceText } from "./guidance-text";
import { alwaysReadFiles } from "./instruction-file-rows";

const MESSAGES = defineMessages({
  main: { id: "systemPrompts.main", defaultMessage: "Main prompt" },
  agentMain: {
    id: "systemPrompts.main.agentNote",
    defaultMessage: "Each Agent starts from the prompt its maker ships with it.",
  },
  missing: {
    id: "systemPrompts.missing",
    defaultMessage: "This system prompt is no longer here",
  },
  startChat: { id: "systemPrompts.startChat", defaultMessage: "New chat" },
});

/** What a chat can receive beside its main prompt, in the order the page lists it. */
const RECEIVES = [
  {
    key: "nodex",
    label: defineMessage({
      id: "systemPrompts.nodex",
      defaultMessage: "Nodex tools and guidance",
    }),
    description: defineMessage({
      id: "systemPrompts.nodexDescription",
      defaultMessage:
        "Working with Pages, delegating tasks, keeping its step list and managing Automations",
    }),
  },
  {
    key: "mods",
    label: MODS_TITLE,
    description: defineMessage({
      id: "systemPrompts.modsDescription",
      defaultMessage: "The skills and tools of the Mods you have on",
    }),
  },
  {
    key: "instructions",
    label: defineMessage({
      id: "systemPrompts.instructions",
      defaultMessage: "Your instructions and files",
    }),
    description: defineMessage({
      id: "systemPrompts.instructionsDescription",
      defaultMessage:
        "What you keep under Your instructions, and files such as CLAUDE.md and AGENTS.md",
    }),
  },
] as const;
type Receives = (typeof RECEIVES)[number]["key"];

/** The Agents that can start from a system prompt, as the page names them. */
function useSystemPromptAgents() {
  const { locale } = useIntl();
  const providers = useCurrentAgentRuntimeProviders().data ?? [];
  const agentNames = new Intl.ListFormat(locale, { type: "disjunction" }).format(
    new Set(
      providers
        .filter(({ enabled, replacesSystemPrompt }) => enabled && replacesSystemPrompt === true)
        .map(instructionAgentLabel),
    ),
  );
  return { agents: agentNames === "" ? "none" : "some", agentNames };
}

/** What a chat receives beside its main prompt, with the page's own control for each. */
function ReceivesSection({
  systemPromptId,
  instructions,
  ready = true,
  context,
  host,
  control,
}: {
  readonly systemPromptId: string;
  readonly instructions: boolean;
  /** Whether a chat can start on it, which is what the full view shows. */
  readonly ready?: boolean;
  readonly context: CustomizeContext;
  readonly host: CustomizeItemHost;
  readonly control: (receives: Receives, label: string) => ReactNode;
}) {
  const intl = useIntl();
  const files = useInstructionFiles(context);
  const stillRead = files.data?.status === "ok" ? alwaysReadFiles(files.data.value.files) : [];
  return (
    <NodexSettingsSection
      title={intl.formatMessage({
        id: "systemPrompts.rest",
        defaultMessage: "What else the chat receives",
      })}
      action={
        <ToolbarButton
          color="ghost"
          disabled={!ready}
          onClick={() =>
            host.navigation.openItem(
              { kind: "agent_instructions", agentId: null, systemPromptId },
              { title: agentInstructionsTitle(null, intl) },
            )
          }
        >
          {intl.formatMessage({
            id: "systemPrompts.preview",
            defaultMessage: "See everything",
          })}
        </ToolbarButton>
      }
      footnote={
        !instructions && stillRead.length > 0
          ? intl.formatMessage(
              {
                id: "systemPrompts.stillRead",
                defaultMessage: "{agent} reads {path} in every chat and can’t leave it out.",
              },
              stillRead[0]!,
            )
          : undefined
      }
    >
      {RECEIVES.map(({ key, label, description }) => (
        <NodexSettingsRow
          key={key}
          label={intl.formatMessage(label)}
          description={intl.formatMessage(description)}
        >
          {control(key, intl.formatMessage(label))}
        </NodexSettingsRow>
      ))}
    </NodexSettingsSection>
  );
}

interface SystemPromptPageProps {
  readonly systemPromptId: string;
  readonly context: CustomizeContext;
  readonly host: CustomizeItemHost;
}

/** One system prompt: the person's own to edit, or one a Mod brings to read. */
export function SystemPromptPage(props: SystemPromptPageProps) {
  return isModSystemPromptId(props.systemPromptId) ? (
    <ModSystemPromptPage {...props} />
  ) : (
    <OwnSystemPromptPage {...props} />
  );
}

/** Whether a chat receives something, where the Mod that brings the prompt decides. */
function receivesWord(
  { mod, ...prompt }: ChatSystemPrompt,
  receives: Receives,
  intl: IntlShape,
): string {
  if (!prompt[receives] && receives === "mods" && mod)
    return intl.formatMessage(
      { id: "systemPrompts.onlyMod", defaultMessage: "Only {mod}" },
      { mod: mod.name },
    );
  return prompt[receives]
    ? intl.formatMessage({ id: "systemPrompts.included", defaultMessage: "Included" })
    : intl.formatMessage({ id: "systemPrompts.leftOut", defaultMessage: "Left out" });
}

/** A system prompt a Mod brings. The Mod's author writes it, so the person reads or copies it. */
function ModSystemPromptPage({ systemPromptId, context, host }: SystemPromptPageProps) {
  const intl = useIntl();
  const { navigation, onTitleChange } = host;
  const own = useSystemPrompts();
  const { options, ready, fromMods } = useSystemPromptOptions(context.projectId);
  const agents = useSystemPromptAgents();
  const option = options.find(({ id }) => id === systemPromptId);
  const title = option?.prompt.name;
  useEffect(() => {
    if (title) onTitleChange(title);
  }, [onTitleChange, title]);
  if (!option?.prompt.mod) {
    return (
      <MissingGuidanceItem
        ready={ready && !fromMods.pending}
        title={fromMods.error ?? intl.formatMessage(MESSAGES.missing)}
      />
    );
  }
  const { prompt, from } = option;
  const target = from?.target;
  const duplicate = () => {
    const copy = ownSystemPrompt(option);
    void own.add(copy);
    navigation.openItem(
      { kind: "system_prompt", systemPromptId: copy.id },
      { mode: "durable", title: copy.name },
    );
  };
  return (
    <GuidanceItemPage
      title={<h1 className={PAGE_TITLE_TEXT_CLASS_NAME}>{prompt.name}</h1>}
      actions={
        <>
          <ToolbarButton color="ghost" disabled={!own.ready} onClick={duplicate}>
            {intl.formatMessage({
              id: "systemPrompts.duplicateToEdit",
              defaultMessage: "Duplicate to edit",
            })}
          </ToolbarButton>
          <ToolbarButton
            color="outline"
            onClick={() => navigation.onStartChat("", { systemPromptId })}
          >
            {intl.formatMessage(MESSAGES.startChat)}
          </ToolbarButton>
        </>
      }
      scope={intl.formatMessage(
        {
          id: "systemPrompts.modScope",
          defaultMessage:
            "From <mod>{modName}</mod>. Choose it when you start a chat{agents, select, none {} other { with {agentNames}}}. A chat keeps the prompt it started with, whatever later happens to the Mod.",
        },
        {
          ...agents,
          modName: prompt.mod!.name,
          mod: (name) =>
            target ? (
              <button
                key="mod"
                type="button"
                className="cursor-interaction text-token-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
                onClick={() => navigation.openItem({ kind: "plugin", target })}
              >
                {name}
              </button>
            ) : (
              name
            ),
        },
      )}
    >
      <NodexSettingsSection title={intl.formatMessage(MESSAGES.main)}>
        {prompt.text === null ? (
          <p className="py-2.5 text-sm text-pretty text-token-text-secondary">
            {intl.formatMessage(MESSAGES.agentMain)}
          </p>
        ) : (
          <div className="pt-3 pb-1">
            <GuidanceText>{prompt.text}</GuidanceText>
          </div>
        )}
      </NodexSettingsSection>
      <ReceivesSection
        systemPromptId={systemPromptId}
        instructions={prompt.instructions}
        context={context}
        host={host}
        control={(receives) => (
          <span className="text-sm text-token-text-secondary">
            {receivesWord(prompt, receives, intl)}
          </span>
        )}
      />
    </GuidanceItemPage>
  );
}

/**
 * One the person wrote: the main prompt a chat starts from, and what else the chat receives. Every
 * change is saved as it is made.
 */
function OwnSystemPromptPage({ systemPromptId, context, host }: SystemPromptPageProps) {
  const intl = useIntl();
  const { navigation, onTitleChange } = host;
  const prompts = useSystemPrompts();
  const agents = useSystemPromptAgents();
  const prompt = prompts.items.find(({ id }) => id === systemPromptId);
  const title = prompt ? systemPromptTitle(prompt, intl) : null;
  useEffect(() => {
    if (title) onTitleChange(title);
  }, [onTitleChange, title]);
  if (!prompt || !title) {
    return (
      <MissingGuidanceItem ready={prompts.ready} title={intl.formatMessage(MESSAGES.missing)} />
    );
  }
  const update = (change: Partial<SavedSystemPrompt>) =>
    prompts.update(prompt.id, (current) => ({ ...current, ...change }));
  const mainLabel = intl.formatMessage(MESSAGES.main);

  return (
    <GuidanceItemPage
      title={
        <GuidanceTitleField
          value={prompt.name}
          placeholder={systemPromptTitle({ name: "" }, intl)}
          maxLength={SYSTEM_PROMPT_NAME_MAX_LENGTH}
          autoFocus={isSystemPromptBlank(prompt)}
          onCommit={(name) => void update({ name })}
        />
      }
      actions={
        <>
          <ToolbarButton
            color="outline"
            disabled={!isSystemPromptReady(prompt)}
            onClick={() => navigation.onStartChat("", { systemPromptId: prompt.id })}
          >
            {intl.formatMessage(MESSAGES.startChat)}
          </ToolbarButton>
          <GuidanceActionsMenu
            list={prompts}
            item={prompt}
            title={title}
            host={host}
            toCustomizeItem={(id) => ({ kind: "system_prompt", systemPromptId: id })}
          />
        </>
      }
      scope={intl.formatMessage(
        {
          id: "systemPrompts.scope",
          defaultMessage:
            "Choose it when you start a chat{agents, select, none {} other { with {agentNames}}}. A chat keeps the prompt it started with, so your edits reach new chats only.",
        },
        agents,
      )}
    >
      <NodexSettingsSection
        title={mainLabel}
        action={
          <NodexSegmentedControl<SavedSystemPrompt["main"]>
            ariaLabel={mainLabel}
            value={prompt.main}
            onChange={(main) => void update({ main })}
            options={[
              {
                value: "yours",
                label: intl.formatMessage({
                  id: "systemPrompts.main.yours",
                  defaultMessage: "Yours",
                }),
              },
              {
                value: "agent",
                label: intl.formatMessage({
                  id: "systemPrompts.main.agent",
                  defaultMessage: "The Agent’s own",
                }),
              },
            ]}
          />
        }
        footnote={
          prompt.main === "yours"
            ? intl.formatMessage({
                id: "systemPrompts.main.yoursNote",
                defaultMessage:
                  "Stands in for the Agent’s built-in prompt. The Agent still adds what it needs to run: its environment, permissions and tools.",
              })
            : undefined
        }
      >
        {prompt.main === "yours" ? (
          <div className="pt-3 pb-1">
            <NodexSettingsTextField
              aria-label={mainLabel}
              value={prompt.text}
              maxLength={SYSTEM_PROMPT_TEXT_MAX_LENGTH}
              placeholder={intl.formatMessage({
                id: "systemPrompts.main.placeholder",
                defaultMessage: "Write who the Agent is, what it should do and how",
              })}
              className="max-h-[60vh] min-h-56 font-mono text-xs"
              onCommit={(text) => update({ text })}
            />
          </div>
        ) : (
          <p className="py-2.5 text-sm text-pretty text-token-text-secondary">
            {intl.formatMessage(MESSAGES.agentMain)}
          </p>
        )}
      </NodexSettingsSection>

      <ReceivesSection
        systemPromptId={prompt.id}
        instructions={prompt.instructions}
        ready={isSystemPromptReady(prompt)}
        context={context}
        host={host}
        control={(receives, label) => (
          <NodexSwitch
            checked={prompt[receives]}
            ariaLabel={label}
            onCheckedChange={(on) => void update({ [receives]: on })}
          />
        )}
      />
    </GuidanceItemPage>
  );
}
