import { useIntl } from "@/lib/i18n";
import { useEffect, type ReactNode } from "react";
import { writeInstruction } from "@nodex/agent-runtime/instructions";
import { PAGE_TITLE_TEXT_CLASS_NAME } from "@/components/block-documents/page-title-typography";
import { NodexSwitch } from "@/components/ui/button";
import { NodexSegmentedControl } from "@/components/ui/segmented-control";
import {
  NodexSettingsSection,
  NodexSettingsStackedRow,
  NodexSettingsRow,
  NodexSettingsTextField,
} from "@/components/ui/settings";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import {
  AGENT_INSTRUCTION_NOTE_MAX_LENGTH,
  AGENT_INSTRUCTION_TEXT_MAX_LENGTH,
  AGENT_INSTRUCTION_TITLE_MAX_LENGTH,
  type AgentInstruction,
  type HandOffEagerness,
  type HandOffInstruction,
  type ReviewInstruction,
  type TextInstruction,
} from "../../../../shared/agent-instructions-settings";
import type { CustomizeItemHost } from "../../plugins/customize-navigation";
import { instructionTargetAgents, type InstructionTargetAgent } from "../instruction-catalog";
import { instructionTitle, targetAgentLabel, targetProblem } from "../instruction-presentation";
import { useAgentInstructions } from "../use-agent-guidance";
import {
  GuidanceActionsMenu,
  GuidanceItemPage,
  GuidanceTitleField,
  MissingGuidanceItem,
} from "./guidance-item";
import { InstructionTargetRows } from "./instruction-target-rows";
import { InstructionAudienceRow, InstructionWorkLanes } from "./instruction-work-lanes";

const PREVIEW_CLASS =
  "max-h-96 overflow-y-auto rounded-lg bg-token-foreground/[0.035] px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-token-text-secondary ring-[0.5px] ring-token-border ring-inset";

type Update<T extends AgentInstruction> = (change: (instruction: T) => T) => void;

/** A line across the page for the one thing that needs a decision before editing continues. */
function PageNotice({
  children,
  actions,
}: {
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="-mt-5 flex min-h-9 items-center gap-3 rounded-lg bg-token-foreground/5 py-1 ps-3 pe-1 text-sm text-token-text-secondary">
      <span className="min-w-0 flex-1 py-1">{children}</span>
      {actions ? <span className="flex shrink-0 items-center gap-1">{actions}</span> : null}
    </div>
  );
}

/** What Agents receive, as Nodex writes it, or the person's own wording in its place. */
function WordingSection({
  instruction,
  targetLabel,
  update,
}: {
  readonly instruction: HandOffInstruction | ReviewInstruction;
  readonly targetLabel: string;
  readonly update: Update<HandOffInstruction | ReviewInstruction>;
}) {
  const intl = useIntl();
  const written = writeInstruction({ ...instruction, customText: null }, targetLabel);
  const custom = instruction.customText;
  return (
    <NodexSettingsSection
      title={intl.formatMessage({
        id: "instructions.wording.title",
        defaultMessage: "What Agents receive",
      })}
      action={
        custom === null ? (
          <ToolbarButton
            color="ghost"
            onClick={() => update((current) => ({ ...current, customText: written.body }))}
          >
            {intl.formatMessage({
              id: "instructions.wording.edit",
              defaultMessage: "Edit wording",
            })}
          </ToolbarButton>
        ) : (
          <ToolbarButton
            color="ghost"
            onClick={() => update((current) => ({ ...current, customText: null }))}
          >
            {intl.formatMessage({
              id: "instructions.wording.restore",
              defaultMessage: "Use Nodex’s wording",
            })}
          </ToolbarButton>
        )
      }
      footnote={
        custom === null
          ? intl.formatMessage({
              id: "instructions.wording.generated",
              defaultMessage: "Written from the settings above, and updated as you change them.",
            })
          : intl.formatMessage({
              id: "instructions.wording.custom",
              defaultMessage:
                "Your wording is sent instead. The Agent it names and who receives it still apply.",
            })
      }
    >
      <div className="flex flex-col gap-2 py-2">
        <div className="text-sm font-medium text-token-text-primary">### {written.heading}</div>
        {custom === null ? (
          <div className={PREVIEW_CLASS}>{written.body}</div>
        ) : (
          <NodexSettingsTextField
            aria-label={intl.formatMessage({
              id: "instructions.wording.title",
              defaultMessage: "What Agents receive",
            })}
            value={custom}
            maxLength={AGENT_INSTRUCTION_TEXT_MAX_LENGTH}
            className="max-h-[32rem] font-mono text-xs"
            onCommit={async (customText) => update((current) => ({ ...current, customText }))}
          />
        )}
      </div>
    </NodexSettingsSection>
  );
}

function HandOffSections({
  instruction,
  agents,
  targetLabel,
  unavailableLabel,
  update,
}: {
  readonly instruction: HandOffInstruction;
  readonly agents: readonly InstructionTargetAgent[];
  readonly targetLabel: string;
  readonly unavailableLabel: string;
  readonly update: Update<HandOffInstruction>;
}) {
  const intl = useIntl();
  const custom = instruction.customText !== null;
  return (
    <>
      <NodexSettingsSection
        title={intl.formatMessage({
          id: "instructions.handOff.who",
          defaultMessage: "Who takes the work",
        })}
      >
        <InstructionTargetRows
          label={intl.formatMessage({
            id: "instructions.handOff.agent",
            defaultMessage: "Agent and model",
          })}
          agents={agents}
          target={instruction.target}
          unavailableLabel={unavailableLabel}
          onChange={(target) => update((current) => ({ ...current, target }))}
        />
      </NodexSettingsSection>
      <NodexSettingsSection
        title={intl.formatMessage({
          id: "instructions.handOff.what",
          defaultMessage: "What to hand off",
        })}
        footnote={
          custom
            ? intl.formatMessage({
                id: "instructions.handOff.customFootnote",
                defaultMessage: "These settings don’t apply while your own wording is sent.",
              })
            : undefined
        }
      >
        <NodexSettingsRow
          label={intl.formatMessage({
            id: "instructions.handOff.eagerness",
            defaultMessage: "How much",
          })}
          description={intl.formatMessage({
            id: "instructions.handOff.eagernessDescription",
            defaultMessage:
              "Early and often overrides an Agent’s lean toward doing the work itself",
          })}
        >
          <NodexSegmentedControl<HandOffEagerness>
            ariaLabel={intl.formatMessage({
              id: "instructions.handOff.eagerness",
              defaultMessage: "How much",
            })}
            value={instruction.eagerness}
            disabled={custom}
            onChange={(eagerness) => update((current) => ({ ...current, eagerness }))}
            options={[
              {
                value: "liberal",
                label: intl.formatMessage({
                  id: "instructions.handOff.liberal",
                  defaultMessage: "Early and often",
                }),
              },
              {
                value: "measured",
                label: intl.formatMessage({
                  id: "instructions.handOff.measured",
                  defaultMessage: "When it clearly helps",
                }),
              },
            ]}
          />
        </NodexSettingsRow>
        <InstructionWorkLanes
          agentLabel={targetLabel}
          work={instruction.work}
          disabled={custom}
          onChange={(work) => update((current) => ({ ...current, work }))}
        />
        <NodexSettingsStackedRow
          label={intl.formatMessage({
            id: "instructions.handOff.note",
            defaultMessage: "Anything else",
          })}
          description={intl.formatMessage({
            id: "instructions.handOff.noteDescription",
            defaultMessage: "Added at the end, in your words",
          })}
        >
          <NodexSettingsTextField
            aria-label={intl.formatMessage({
              id: "instructions.handOff.note",
              defaultMessage: "Anything else",
            })}
            value={instruction.note}
            disabled={custom}
            maxLength={AGENT_INSTRUCTION_NOTE_MAX_LENGTH}
            placeholder={intl.formatMessage({
              id: "instructions.handOff.notePlaceholder",
              defaultMessage: "For example: ask it to run the focused tests before reporting back",
            })}
            onCommit={async (note) => update((current) => ({ ...current, note }))}
          />
        </NodexSettingsStackedRow>
      </NodexSettingsSection>
    </>
  );
}

function TextBody({
  instruction,
  update,
}: {
  readonly instruction: TextInstruction;
  readonly update: Update<TextInstruction>;
}) {
  const intl = useIntl();
  return (
    <NodexSettingsTextField
      aria-label={intl.formatMessage({
        id: "instructions.text.body",
        defaultMessage: "Instruction",
      })}
      value={instruction.text}
      maxLength={AGENT_INSTRUCTION_TEXT_MAX_LENGTH}
      placeholder={intl.formatMessage({
        id: "instructions.text.placeholder",
        defaultMessage: "For example: keep answers short, and write in the language I write in",
      })}
      className="min-h-40 text-base"
      onCommit={async (text) => update((current) => ({ ...current, text }))}
    />
  );
}

/**
 * One instruction, as a page of settings: who takes the work and what it covers, which Agents
 * receive it, and the exact text they read. Every change is saved as it is made.
 */
export function InstructionPage({
  instructionId,
  host,
}: {
  readonly instructionId: string;
  readonly host: CustomizeItemHost;
}) {
  const intl = useIntl();
  const { navigation, onTitleChange } = host;
  const model = useAgentInstructions();
  const providers = useCurrentAgentRuntimeProviders().data ?? [];
  const agents = instructionTargetAgents(providers);
  const instruction = model.items.find(({ id }) => id === instructionId);
  const title = instruction ? instructionTitle(instruction, providers, intl) : null;
  useEffect(() => {
    if (title) onTitleChange(title);
  }, [onTitleChange, title]);
  if (!instruction || !title) {
    return (
      <MissingGuidanceItem
        ready={model.ready}
        title={intl.formatMessage({
          id: "instructions.missing",
          defaultMessage: "This instruction is no longer here",
        })}
      />
    );
  }
  const update = <T extends AgentInstruction>(change: (current: T) => T) =>
    void model.update(instruction.id, (current) =>
      current.kind === instruction.kind ? change(current as T) : current,
    );
  const targetLabel =
    instruction.kind === "text" ? "" : (targetAgentLabel(providers, instruction.target) ?? "");
  const unavailableLabel = intl.formatMessage({
    id: "instructions.target.unavailable",
    defaultMessage: "An Agent that’s no longer set up",
  });
  const problem =
    instruction.kind === "text" ? null : targetProblem(providers, instruction.target, intl);
  const audienceAgents =
    instruction.kind === "text"
      ? agents
      : agents.filter(({ instanceId }) => instanceId !== instruction.target.providerInstanceId);

  return (
    <GuidanceItemPage
      title={
        instruction.kind === "text" ? (
          <GuidanceTitleField
            value={instruction.title}
            placeholder={intl.formatMessage({
              id: "instructions.title.untitled",
              defaultMessage: "Untitled instruction",
            })}
            maxLength={AGENT_INSTRUCTION_TITLE_MAX_LENGTH}
            autoFocus={instruction.title === "" && instruction.text === ""}
            onCommit={(next) => update<TextInstruction>((current) => ({ ...current, title: next }))}
          />
        ) : (
          <h1 className={PAGE_TITLE_TEXT_CLASS_NAME}>{title}</h1>
        )
      }
      actions={
        <>
          <NodexSwitch
            checked={instruction.enabled}
            ariaLabel={intl.formatMessage(
              { id: "instructions.sidebar.toggle", defaultMessage: "Send {title}" },
              { title },
            )}
            onCheckedChange={(enabled) => update((current) => ({ ...current, enabled }))}
          />
          <GuidanceActionsMenu
            list={model}
            item={instruction}
            title={title}
            host={host}
            toCustomizeItem={(id) => ({ kind: "instruction", instructionId: id })}
          />
        </>
      }
      scope={
        instruction.kind === "text"
          ? intl.formatMessage({
              id: "instructions.text.scope",
              defaultMessage: "Sent on every turn, including to the tasks Agents delegate.",
            })
          : intl.formatMessage({
              id: "instructions.directing.scope",
              defaultMessage:
                "Sent to Agents directing work, not to the tasks they delegate or to the Agent it names.",
            })
      }
    >
      {problem && instruction.enabled ? (
        <PageNotice
          actions={
            <ToolbarButton color="outline" onClick={navigation.onOpenAgentsSettings}>
              {intl.formatMessage({
                id: "instructions.problem.settings",
                defaultMessage: "Agent settings",
              })}
            </ToolbarButton>
          }
        >
          {intl.formatMessage(
            {
              id: "instructions.problem.notice",
              defaultMessage: "{problem}, so nothing is sent until it can take work.",
            },
            { problem },
          )}
        </PageNotice>
      ) : null}

      {instruction.kind === "text" ? <TextBody instruction={instruction} update={update} /> : null}
      {instruction.kind === "hand-off" ? (
        <HandOffSections
          instruction={instruction}
          agents={agents}
          targetLabel={targetLabel}
          unavailableLabel={unavailableLabel}
          update={update}
        />
      ) : null}
      {instruction.kind === "review" ? (
        <NodexSettingsSection
          title={intl.formatMessage({
            id: "instructions.review.who",
            defaultMessage: "Who reviews",
          })}
        >
          <InstructionTargetRows
            label={intl.formatMessage({
              id: "instructions.handOff.agent",
              defaultMessage: "Agent and model",
            })}
            agents={agents}
            target={instruction.target}
            unavailableLabel={unavailableLabel}
            onChange={(target) => update<ReviewInstruction>((current) => ({ ...current, target }))}
          />
        </NodexSettingsSection>
      ) : null}

      <NodexSettingsSection
        title={intl.formatMessage({
          id: "instructions.audience.title",
          defaultMessage: "Who receives it",
        })}
      >
        <InstructionAudienceRow
          agents={audienceAgents}
          audience={instruction.audience}
          onChange={(audience) => update((current) => ({ ...current, audience }))}
        />
      </NodexSettingsSection>

      {instruction.kind === "text" ? null : (
        <WordingSection
          instruction={instruction}
          targetLabel={targetLabel || unavailableLabel}
          update={update}
        />
      )}
    </GuidanceItemPage>
  );
}
