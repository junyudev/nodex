import { useIntl } from "@/lib/i18n";
import { useEffect } from "react";
import { NodexSwitch } from "@/components/ui/button";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import {
  NodexSettingsRow,
  NodexSettingsSection,
  NodexSettingsTextField,
} from "@/components/ui/settings";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import { instructionAgentLabel } from "../../../../shared/agent-instruction-targets";
import {
  isSystemPromptBlank,
  isSystemPromptReady,
  SYSTEM_PROMPT_NAME_MAX_LENGTH,
  SYSTEM_PROMPT_TEXT_MAX_LENGTH,
  type SavedSystemPrompt,
} from "../../../../shared/system-prompts";
import type { CustomizeContext, CustomizeItemHost } from "../../plugins/customize-navigation";
import { useInstructionFiles } from "../instruction-files";
import { agentInstructionsTitle } from "../instruction-presentation";
import { systemPromptTitle } from "../system-prompt-presentation";
import { useSystemPrompts } from "../use-agent-guidance";
import {
  GuidanceActionsMenu,
  GuidanceItemPage,
  GuidanceTitleField,
  MissingGuidanceItem,
} from "./guidance-item";
import { alwaysReadFiles } from "./instruction-file-rows";

/**
 * One system prompt: the main prompt a chat starts from, and whether the chat also receives what
 * Nodex and the person's instructions add. Every change is saved as it is made.
 */
export function SystemPromptPage({
  systemPromptId,
  context,
  host,
}: {
  readonly systemPromptId: string;
  readonly context: CustomizeContext;
  readonly host: CustomizeItemHost;
}) {
  const intl = useIntl();
  const { navigation, onTitleChange } = host;
  const prompts = useSystemPrompts();
  const providers = useCurrentAgentRuntimeProviders().data ?? [];
  const files = useInstructionFiles(context);
  const prompt = prompts.items.find(({ id }) => id === systemPromptId);
  const title = prompt ? systemPromptTitle(prompt, intl) : null;
  useEffect(() => {
    if (title) onTitleChange(title);
  }, [onTitleChange, title]);
  if (!prompt || !title) {
    return (
      <MissingGuidanceItem
        ready={prompts.ready}
        title={intl.formatMessage({
          id: "systemPrompts.missing",
          defaultMessage: "This system prompt is no longer here",
        })}
      />
    );
  }
  const update = (change: Partial<SavedSystemPrompt>) =>
    prompts.update(prompt.id, (current) => ({ ...current, ...change }));
  const agents = new Intl.ListFormat(intl.locale, { type: "disjunction" }).format(
    new Set(
      providers
        .filter(({ enabled, replacesSystemPrompt }) => enabled && replacesSystemPrompt === true)
        .map(instructionAgentLabel),
    ),
  );
  const mainLabel = intl.formatMessage({
    id: "systemPrompts.main",
    defaultMessage: "Main prompt",
  });
  const nodexLabel = intl.formatMessage({
    id: "systemPrompts.nodex",
    defaultMessage: "Nodex tools and guidance",
  });
  const instructionsLabel = intl.formatMessage({
    id: "systemPrompts.instructions",
    defaultMessage: "Your instructions and files",
  });
  const stillRead = files.data?.status === "ok" ? alwaysReadFiles(files.data.value.files) : [];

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
            {intl.formatMessage({ id: "systemPrompts.startChat", defaultMessage: "New chat" })}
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
        { agents: agents === "" ? "none" : "some", agentNames: agents },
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
            {intl.formatMessage({
              id: "systemPrompts.main.agentNote",
              defaultMessage: "Each Agent starts from the prompt its maker ships with it.",
            })}
          </p>
        )}
      </NodexSettingsSection>

      <NodexSettingsSection
        title={intl.formatMessage({
          id: "systemPrompts.rest",
          defaultMessage: "What else the chat receives",
        })}
        action={
          <ToolbarButton
            color="ghost"
            onClick={() =>
              navigation.openItem(
                { kind: "agent_instructions", agentId: null, systemPromptId: prompt.id },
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
          !prompt.instructions && stillRead.length > 0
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
        <NodexSettingsRow
          label={nodexLabel}
          description={intl.formatMessage({
            id: "systemPrompts.nodexDescription",
            defaultMessage:
              "Working with Pages, delegating tasks, keeping its step list and managing Automations",
          })}
        >
          <NodexSwitch
            checked={prompt.nodex}
            ariaLabel={nodexLabel}
            onCheckedChange={(nodex) => void update({ nodex })}
          />
        </NodexSettingsRow>
        <NodexSettingsRow
          label={instructionsLabel}
          description={intl.formatMessage({
            id: "systemPrompts.instructionsDescription",
            defaultMessage:
              "What you keep under Your instructions, and files such as CLAUDE.md and AGENTS.md",
          })}
        >
          <NodexSwitch
            checked={prompt.instructions}
            ariaLabel={instructionsLabel}
            onCheckedChange={(instructions) => void update({ instructions })}
          />
        </NodexSettingsRow>
      </NodexSettingsSection>
    </GuidanceItemPage>
  );
}
