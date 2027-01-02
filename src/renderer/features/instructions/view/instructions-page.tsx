import { useIntl } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { AgentInstanceIcon, InstructionsIcon } from "@/components/shared/icons";
import { ChevronDownMdIcon } from "@/components/shared/icons/customize-action-icons";
import { NodexSwitch } from "@/components/ui/button";
import {
  NodexDropdownFlyoutSubmenuItem,
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownMessage,
  NodexDropdownSeparator,
  NodexOptionPicker,
} from "@/components/ui/dropdown";
import { SearchablePageLayout } from "@/components/ui/searchable-page-layout";
import { PageSection } from "@/components/ui/section-header";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { DEFAULT_MODEL_LABEL } from "@/lib/default-model-presentation";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import { useSystemPromptOptions } from "@/lib/system-prompt-options";
import { cn } from "@/lib/utils";
import {
  newHandOffInstruction,
  newReviewInstruction,
  newTextInstruction,
  type AgentInstruction,
} from "../../../../shared/agent-instructions-settings";
import type {
  InstructionFileEntry,
  InstructionFilesContext,
} from "../../../../shared/instruction-files";
import { isSystemPromptReady, systemPromptTitle } from "../../../../shared/system-prompts";
import {
  isActiveCustomizeItem,
  type CustomizeNavigation,
} from "../../plugins/customize-navigation";
import {
  handlePreviewListKeyDown,
  PREVIEW_ROW_ATTRIBUTE,
  PREVIEW_ROW_SELECTED_CLASS,
} from "@/lib/list-preview-keys";
import {
  instructionTargetAgents,
  targetLine,
  type InstructionTargetAgent,
} from "../instruction-catalog";
import {
  agentInstructionsTitle,
  instructionSummary,
  instructionTitle,
  targetProblem,
} from "../instruction-presentation";
import { deliveryFor, skipReasonLabel } from "../instruction-delivery-presentation";
import { fileName, useInstructionFiles } from "../instruction-files";
import { systemPromptReceives, systemPromptSummary } from "../system-prompt-presentation";
import { systemPromptToWrite, useAgentInstructions, useSystemPrompts } from "../use-agent-guidance";
import {
  InstructionFileLinks,
  InstructionFileReaderMarks,
  instructionFileGroups,
  readsFile,
  setAsideFor,
} from "./instruction-file-rows";
import { InstructionGlyph } from "./instruction-glyph";
import { SystemPromptIcon } from "./system-prompt-icon";

const ROW_CLASS =
  "group relative flex h-9 items-center gap-3 rounded-(--radius-token-row) px-(--padding-row-x) hover:bg-token-foreground/5";
const ROW_BUTTON_CLASS =
  "flex h-full min-w-0 flex-1 cursor-interaction items-center gap-3 text-start outline-hidden before:absolute before:inset-0 before:rounded-(--radius-token-row) focus-visible:before:ring-1 focus-visible:before:ring-token-focus-border focus-visible:before:ring-inset";

/** One line in a list: what it is, a quiet line on what it does, and its control at the end. */
function ListRow({
  icon,
  label,
  detail,
  detailTone = "quiet",
  muted = false,
  labelShrinks = false,
  selected = false,
  onOpen,
  trailing,
}: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly detail?: ReactNode;
  readonly detailTone?: "quiet" | "warning";
  readonly muted?: boolean;
  /** The label gives way before the detail, as a long path does to a file's size. */
  readonly labelShrinks?: boolean;
  /** The row's item is open beside the list. */
  readonly selected?: boolean;
  readonly onOpen?: () => void;
  readonly trailing?: ReactNode;
}) {
  const content = (
    <>
      <span
        className={cn(
          "flex size-4 shrink-0 items-center justify-center text-token-text-secondary",
          muted && "opacity-50",
        )}
      >
        {icon}
      </span>
      <span
        className={cn(
          "truncate text-sm text-token-foreground",
          labelShrinks ? "min-w-0" : "shrink-0",
          muted && "text-token-description-foreground",
        )}
      >
        {label}
      </span>
      {detail ? (
        <span
          className={cn(
            "truncate text-sm",
            labelShrinks ? "shrink-0" : "min-w-0",
            detailTone === "warning" ? "text-warning" : "text-token-description-foreground",
          )}
        >
          {detail}
        </span>
      ) : null}
    </>
  );
  return (
    <div className={cn(ROW_CLASS, selected && PREVIEW_ROW_SELECTED_CLASS)}>
      {onOpen ? (
        <button
          type="button"
          aria-current={selected ? "true" : undefined}
          className={ROW_BUTTON_CLASS}
          onClick={onOpen}
          {...{ [PREVIEW_ROW_ATTRIBUTE]: "" }}
        >
          {content}
        </button>
      ) : (
        <div className="flex h-full min-w-0 flex-1 items-center gap-3">{content}</div>
      )}
      {trailing ? (
        <span className="relative flex shrink-0 items-center gap-2">{trailing}</span>
      ) : null}
    </div>
  );
}

/** The Agent whose view the page shows, or every Agent at once. */
function LensPicker({
  agents,
  value,
  onChange,
}: {
  readonly agents: readonly InstructionTargetAgent[];
  readonly value: string | null;
  readonly onChange: (agentId: string | null) => void;
}) {
  const intl = useIntl();
  const all = intl.formatMessage({ id: "instructions.lens.all", defaultMessage: "All Agents" });
  const selected = agents.find(({ instanceId }) => instanceId === value);
  return (
    <NodexOptionPicker
      search="none"
      value={value ?? ""}
      align="end"
      options={[
        { value: "", label: all },
        ...agents.map((agent) => ({
          value: agent.instanceId,
          label: agent.label,
          leftSlot: (
            <AgentInstanceIcon
              binding={{ driver: agent.driver, instanceId: agent.instanceId }}
              className="size-3.5"
            />
          ),
        })),
      ]}
      onValueChange={(next) => onChange(next === "" ? null : next)}
      triggerButton={
        <ToolbarButton
          color="ghost"
          aria-label={intl.formatMessage({
            id: "instructions.lens.label",
            defaultMessage: "Show what one Agent receives",
          })}
        >
          {selected ? (
            <AgentInstanceIcon
              binding={{ driver: selected.driver, instanceId: selected.instanceId }}
              className="size-3.5"
            />
          ) : null}
          <span>{selected?.label ?? all}</span>
          <ChevronDownMdIcon />
        </ToolbarButton>
      }
    />
  );
}

/**
 * Add: a hand-off or a review for any Agent that can run, the person's own words, or a system
 * prompt to start chats with.
 */
function AddInstructionMenu({
  agents,
  disabled,
  onAdd,
  onAddSystemPrompt,
}: {
  readonly agents: readonly InstructionTargetAgent[];
  /** Until the person's instructions have loaded, there is nothing to add to. */
  readonly disabled: boolean;
  readonly onAdd: (instruction: AgentInstruction) => void;
  readonly onAddSystemPrompt: () => void;
}) {
  const intl = useIntl();
  const add = intl.formatMessage({ id: "instructions.add", defaultMessage: "Add" });
  const targetItems = (make: (agent: InstructionTargetAgent) => AgentInstruction) =>
    agents.length === 0 ? (
      <NodexDropdownMessage>
        {intl.formatMessage({
          id: "instructions.add.noAgents",
          defaultMessage: "No Agent can take work yet",
        })}
      </NodexDropdownMessage>
    ) : (
      agents.map((agent) => (
        <NodexDropdownItem
          key={agent.instanceId}
          leftSlot={
            <AgentInstanceIcon
              binding={{ driver: agent.driver, instanceId: agent.instanceId }}
              className="size-4"
            />
          }
          onSelect={() => onAdd(make(agent))}
        >
          {agent.label}
        </NodexDropdownItem>
      ))
    );
  const targetOf = (agent: InstructionTargetAgent) => ({
    providerInstanceId: agent.instanceId,
    model: null,
    options: {},
  });
  return (
    <NodexDropdownMenu
      align="end"
      disabled={disabled}
      triggerButton={
        <ToolbarButton aria-label={add} color="primary" disabled={disabled}>
          <span>{add}</span>
          <ChevronDownMdIcon />
        </ToolbarButton>
      }
    >
      <NodexDropdownFlyoutSubmenuItem
        label={intl.formatMessage({
          id: "instructions.add.handOff",
          defaultMessage: "Hand off work to",
        })}
        leftSlot={<InstructionGlyph kind="hand-off" className="icon-xs" />}
      >
        {targetItems((agent) => newHandOffInstruction(targetOf(agent)))}
      </NodexDropdownFlyoutSubmenuItem>
      <NodexDropdownFlyoutSubmenuItem
        label={intl.formatMessage({
          id: "instructions.add.review",
          defaultMessage: "Independent review by",
        })}
        leftSlot={<InstructionGlyph kind="review" className="icon-xs" />}
      >
        {targetItems((agent) => newReviewInstruction(targetOf(agent)))}
      </NodexDropdownFlyoutSubmenuItem>
      <NodexDropdownSeparator />
      <NodexDropdownItem
        leftSlot={<InstructionGlyph kind="text" className="icon-xs" />}
        onSelect={() => onAdd(newTextInstruction())}
      >
        {intl.formatMessage({
          id: "instructions.add.text",
          defaultMessage: "Your own instruction",
        })}
      </NodexDropdownItem>
      <NodexDropdownSeparator />
      <NodexDropdownItem
        leftSlot={<InstructionsIcon className="icon-xs" />}
        onSelect={onAddSystemPrompt}
      >
        {intl.formatMessage({
          id: "instructions.add.systemPrompt",
          defaultMessage: "System prompt",
        })}
      </NodexDropdownItem>
    </NodexDropdownMenu>
  );
}

function characters(intl: ReturnType<typeof useIntl>, count: number): string {
  return intl.formatMessage(
    { id: "instructions.characters", defaultMessage: "{count, number} characters" },
    { count },
  );
}

/** A file's quiet line: why it can't be read, what replaces it, or how much it holds. */
function fileDetail(
  file: InstructionFileEntry,
  shadow: InstructionFileEntry | undefined,
  intl: ReturnType<typeof useIntl>,
): string {
  if (file.readError) return file.readError;
  if (shadow)
    return intl.formatMessage(
      { id: "instructions.files.shadowed", defaultMessage: "Read instead: {file}" },
      { file: fileName(shadow) },
    );
  if (!file.exists)
    return intl.formatMessage({
      id: "instructions.files.missing",
      defaultMessage: "Not created yet",
    });
  return file.characters
    ? characters(intl, file.characters)
    : intl.formatMessage({ id: "instructions.files.empty", defaultMessage: "Empty" });
}

/** One file an Agent reads, dimmed while it is set aside, missing, or outside the chosen Agent. */
function InstructionFileRow({
  file,
  files: all,
  lens: lensId,
  selected,
  onOpen,
}: {
  readonly file: InstructionFileEntry;
  readonly files: readonly InstructionFileEntry[];
  readonly lens: string | null;
  readonly selected: boolean;
  readonly onOpen: () => void;
}) {
  const intl = useIntl();
  const setAside = setAsideFor(file);
  const shadow = setAside ? all.find(({ id }) => id === setAside) : undefined;
  const outsideLens = lensId !== null && !readsFile(file, lensId);
  const detail = fileDetail(file, shadow, intl);
  return (
    <ListRow
      icon={<InstructionFileReaderMarks readers={file.readers} />}
      label={
        // A long path gives way first, so the link it is read through stays in view.
        <span className="flex min-w-0 items-center gap-2">
          <NodexTooltip tooltipContent={file.path} side="top">
            {/* Trimmed from the start: the group names the folder, the end names the file. */}
            <span dir="rtl" className="min-w-0 truncate text-left font-mono text-xs">
              <bdi dir="ltr">{file.displayPath}</bdi>
            </span>
          </NodexTooltip>
          <InstructionFileLinks file={file} className="max-w-[45%] shrink-0" />
        </span>
      }
      detail={detail}
      detailTone={file.readError ? "warning" : "quiet"}
      muted={!file.exists || shadow !== undefined || outsideLens}
      labelShrinks
      selected={selected}
      onOpen={onOpen}
    />
  );
}

/**
 * Everything an Agent is told on every turn, in one place: the person's own instructions, which
 * Nodex sends, and the files each Agent reads from its home and from the Project's folders. The
 * Agent picker shows the page as one Agent receives it.
 */
export function InstructionsPage({
  context,
  navigation,
}: {
  readonly context: InstructionFilesContext;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const model = useAgentInstructions();
  const systemPrompts = useSystemPrompts();
  const fromMods = useSystemPromptOptions(context.projectId).options.filter(
    ({ prompt }) => prompt.mod,
  );
  const providers = useCurrentAgentRuntimeProviders().data ?? [];
  const agents = instructionTargetAgents(providers);
  const files = useInstructionFiles(context);
  const [lens, setLens] = useState<string | null>(null);
  const lensAgent = agents.find(({ instanceId }) => instanceId === lens) ?? null;
  const instructions = model.items;
  const defaultModel = intl.formatMessage(DEFAULT_MODEL_LABEL);
  const fileEntries = files.data?.status === "ok" ? files.data.value.files : [];

  const sent = lensAgent
    ? instructions.filter(
        (instruction) =>
          deliveryFor(instruction, providers, lensAgent.instanceId).status === "sent",
      ).length
    : 0;
  const read = lensAgent
    ? fileEntries.filter((file) => readsFile(file, lensAgent.instanceId)).length
    : 0;

  const openInstruction = (instruction: AgentInstruction, mode?: "durable") =>
    navigation.openItem(
      { kind: "instruction", instructionId: instruction.id },
      { title: instructionTitle(instruction, providers, intl), mode },
    );
  const openSystemPrompt = (id: string, title: string, mode?: "durable") =>
    navigation.openItem({ kind: "system_prompt", systemPromptId: id }, { title, mode });
  const isSystemPromptOpen = (systemPromptId: string) =>
    isActiveCustomizeItem(navigation, { kind: "system_prompt", systemPromptId });
  const agentItem = (agent: InstructionTargetAgent | null) =>
    ({ kind: "agent_instructions", agentId: agent?.instanceId ?? null }) as const;
  const openAgent = (agent: InstructionTargetAgent | null) =>
    navigation.openItem(agentItem(agent), {
      title: agentInstructionsTitle(agent?.label ?? null, intl),
    });
  const fileItem = (file: InstructionFileEntry) =>
    ({ kind: "instruction_file", fileId: file.id, path: file.path }) as const;

  return (
    <SearchablePageLayout
      contentClassName="pt-2"
      title={intl.formatMessage({ id: "instructions.page.title", defaultMessage: "Instructions" })}
      subtitle={intl.formatMessage({
        id: "instructions.page.subtitle",
        defaultMessage:
          "What your Agents are told on every turn: your own guidance, and the files each of them reads",
      })}
      headerAction={
        <>
          <LensPicker agents={agents} value={lensAgent?.instanceId ?? null} onChange={setLens} />
          <AddInstructionMenu
            agents={agents}
            disabled={!model.ready}
            onAdd={(instruction) => {
              void model.add(instruction);
              openInstruction(instruction, "durable");
            }}
            onAddSystemPrompt={() => {
              const prompt = systemPromptToWrite(systemPrompts);
              openSystemPrompt(prompt.id, systemPromptTitle(prompt, intl), "durable");
            }}
          />
        </>
      }
    >
      {/* Arrow keys move through every row that opens beside the page. */}
      <div className="flex flex-col gap-8" onKeyDown={handlePreviewListKeyDown}>
        {lensAgent ? (
          <div className="-mb-4 flex min-h-9 items-center gap-3 rounded-lg bg-token-foreground/5 py-1 ps-3 pe-1 text-sm text-token-text-secondary">
            <AgentInstanceIcon
              binding={{ driver: lensAgent.driver, instanceId: lensAgent.instanceId }}
              className="size-3.5"
            />
            <span className="min-w-0 flex-1 truncate">
              {intl.formatMessage(
                {
                  id: "instructions.lens.summary",
                  defaultMessage:
                    "In a chat it directs, {agent} receives {sent, number} of {total, number} instructions and reads {read, plural, =0 {no instruction files} one {# file} other {# files}}.",
                },
                { agent: lensAgent.label, sent, total: instructions.length, read },
              )}
            </span>
            <ToolbarButton color="ghost" onClick={() => openAgent(lensAgent)}>
              {intl.formatMessage({
                id: "instructions.lens.preview",
                defaultMessage: "See everything it receives",
              })}
            </ToolbarButton>
          </div>
        ) : null}

        <PageSection
          title={intl.formatMessage({
            id: "instructions.section.yours",
            defaultMessage: "Your instructions",
          })}
          count={instructions.filter(({ enabled }) => enabled).length || undefined}
        >
          <div className="-mt-2 flex flex-col">
            {(model.ready ? instructions : []).map((instruction) => {
              const title = instructionTitle(instruction, providers, intl);
              const problem =
                instruction.kind === "text"
                  ? null
                  : targetProblem(providers, instruction.target, intl);
              const delivery = lensAgent
                ? deliveryFor(instruction, providers, lensAgent.instanceId)
                : null;
              const skipped = delivery?.status === "skipped" ? delivery.reason : null;
              const line =
                instruction.kind === "text"
                  ? null
                  : targetLine(agents, instruction.target, defaultModel);
              const detail = skipped
                ? skipReasonLabel(skipped, lensAgent!.label, intl)
                : problem && instruction.enabled
                  ? problem
                  : [line, instructionSummary(instruction, intl)].filter(Boolean).join(" · ");
              return (
                <ListRow
                  key={instruction.id}
                  icon={<InstructionGlyph kind={instruction.kind} className="icon-xs" />}
                  label={title}
                  detail={detail}
                  detailTone={!skipped && problem && instruction.enabled ? "warning" : "quiet"}
                  muted={!instruction.enabled || skipped !== null}
                  selected={isActiveCustomizeItem(navigation, {
                    kind: "instruction",
                    instructionId: instruction.id,
                  })}
                  onOpen={() => openInstruction(instruction)}
                  trailing={
                    <NodexSwitch
                      checked={instruction.enabled}
                      disabled={!model.ready}
                      ariaLabel={intl.formatMessage(
                        { id: "instructions.sidebar.toggle", defaultMessage: "Send {title}" },
                        { title },
                      )}
                      onCheckedChange={(enabled) =>
                        void model.update(instruction.id, (current) => ({ ...current, enabled }))
                      }
                    />
                  }
                />
              );
            })}
          </div>
        </PageSection>

        {systemPrompts.items.length + fromMods.length > 0 ? (
          <PageSection
            title={intl.formatMessage({
              id: "instructions.section.systemPrompts",
              defaultMessage: "System prompts to start a chat with",
            })}
          >
            <div className="-mt-2 flex flex-col">
              {systemPrompts.items.map((prompt) => (
                <ListRow
                  key={prompt.id}
                  icon={<InstructionsIcon className="icon-xs" />}
                  label={systemPromptTitle(prompt, intl)}
                  detail={systemPromptSummary(prompt, intl)}
                  muted={!isSystemPromptReady(prompt)}
                  selected={isSystemPromptOpen(prompt.id)}
                  onOpen={() => openSystemPrompt(prompt.id, systemPromptTitle(prompt, intl))}
                />
              ))}
              {fromMods.map((option) => (
                <ListRow
                  key={option.id}
                  icon={<SystemPromptIcon option={option} className="icon-xs" />}
                  label={option.prompt.name}
                  detail={systemPromptReceives(option.prompt, intl)}
                  selected={isSystemPromptOpen(option.id)}
                  onOpen={() => openSystemPrompt(option.id, option.prompt.name)}
                />
              ))}
            </div>
          </PageSection>
        ) : null}

        <PageSection
          title={intl.formatMessage({
            id: "instructions.section.files",
            defaultMessage: "Files your Agents read",
          })}
        >
          <div className="-mt-2 flex flex-col gap-4">
            {files.isPending ? (
              <p
                role="status"
                className="px-(--padding-row-x) text-sm text-token-description-foreground"
              >
                {intl.formatMessage({
                  id: "instructions.files.loading",
                  defaultMessage: "Finding files…",
                })}
              </p>
            ) : files.data?.status !== "ok" ? (
              <p
                role="alert"
                className="px-(--padding-row-x) text-sm text-token-description-foreground"
              >
                {files.data?.message ??
                  intl.formatMessage({
                    id: "instructions.files.failed",
                    defaultMessage: "Couldn’t find your Agents’ files",
                  })}
              </p>
            ) : (
              instructionFileGroups(fileEntries, intl).map((group) => (
                <section key={group.key} aria-label={group.label}>
                  <div className="flex h-8 items-center gap-2 px-(--padding-row-x) text-sm font-medium text-token-foreground">
                    {group.label}
                  </div>
                  {group.files.map((file) => (
                    <InstructionFileRow
                      key={file.id}
                      file={file}
                      files={fileEntries}
                      lens={lensAgent?.instanceId ?? null}
                      selected={isActiveCustomizeItem(navigation, fileItem(file))}
                      onOpen={() => navigation.openItem(fileItem(file), { title: fileName(file) })}
                    />
                  ))}
                </section>
              ))
            )}
          </div>
        </PageSection>

        <PageSection
          title={intl.formatMessage({
            id: "instructions.section.nodex",
            defaultMessage: "From Nodex",
          })}
        >
          <div className="-mt-2 flex flex-col pb-6">
            <ListRow
              icon={<InstructionsIcon className="icon-xs" />}
              label={intl.formatMessage({
                id: "instructions.nodex.guidance",
                defaultMessage: "Nodex guidance",
              })}
              detail={intl.formatMessage({
                id: "instructions.nodex.guidanceDetail",
                defaultMessage:
                  "How Agents use Nodex’s tools, Automations and heartbeats · read only",
              })}
              selected={
                navigation.activeItem?.kind === "agent_instructions" &&
                navigation.activeItem.systemPromptId === undefined
              }
              onOpen={() => openAgent(lensAgent)}
            />
          </div>
        </PageSection>
      </div>
    </SearchablePageLayout>
  );
}
