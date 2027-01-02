import { useIntl } from "@/lib/i18n";
import { useEffect, useState, type ReactNode } from "react";
import {
  orchestrationInstructions,
  renderPersonalInstructions,
} from "@nodex/agent-runtime/instructions";
import { AgentInstanceIcon, ChevronDownIcon, ChevronRightIcon } from "@/components/shared/icons";
import { ChevronDownMdIcon } from "@/components/shared/icons/customize-action-icons";
import { NodexOptionPicker } from "@/components/ui/dropdown";
import { SearchablePageLayout } from "@/components/ui/searchable-page-layout";
import { PageEmptyState, PageSection } from "@/components/ui/section-header";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { useCurrentAgentRuntimeProviders } from "@/lib/use-current-agent-runtime-providers";
import { useSystemPromptOptions } from "@/lib/system-prompt-options";
import { cn } from "@/lib/utils";
import {
  describeInstructionTarget,
  instructionAgentLabel,
} from "../../../../shared/agent-instruction-targets";
import { buildCodexDesktopDeveloperInstructions } from "../../../../shared/codex-developer-instructions";
import type { InstructionFilesContext } from "../../../../shared/instruction-files";
import type { CustomizeItemHost } from "../../plugins/customize-navigation";
import { instructionTargetAgents } from "../instruction-catalog";
import { fileName, useInstructionFiles } from "../instruction-files";
import { useAgentInstructions } from "../use-agent-guidance";
import { agentInstructionsTitle } from "../instruction-presentation";
import { MODS_TITLE } from "../system-prompt-presentation";
import { GuidanceText } from "./guidance-text";
import { alwaysReadFiles, readsFile } from "./instruction-file-rows";
import { SystemPromptPicker } from "./system-prompt-picker";
import { codexAgent } from "../../../../shared/agents/codex";

/**
 * A representative Codex desktop thread with every app tool on and default Git settings. Each
 * thread's text varies with its own tools and workspace, so this is a view, not a fixed payload.
 */
const REPRESENTATIVE_CODEX_THREAD = {
  threadToolsEnabled: true,
  sidebarSectionToolsEnabled: true,
  workspaceDependenciesEnabled: true,
  heartbeatEnabled: true,
  includeProseDetailLevelInstructions: false,
  isNonGitWorkspace: false,
} as const;

/** A quiet line under a section's title. */
function SectionNote({ children }: { readonly children: ReactNode }) {
  return (
    <p className="-mt-2 px-(--padding-row-x) text-sm text-token-description-foreground">
      {children}
    </p>
  );
}

/** One layer of what the Agent reads: its title, size, and its text, folded when it is long. */
function Layer({
  title,
  note,
  text,
  initiallyOpen,
}: {
  readonly title: string;
  readonly note: string;
  readonly text: string;
  readonly initiallyOpen: boolean;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <PageSection
      title={title}
      count={intl.formatMessage(
        { id: "instructions.characters", defaultMessage: "{count, number} characters" },
        { count: text.length },
      )}
      action={
        <ToolbarButton color="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open
            ? intl.formatMessage({ id: "settings.revealRow.hide", defaultMessage: "Hide" })
            : intl.formatMessage({ id: "settings.revealRow.show", defaultMessage: "Show" })}
          <ChevronDownIcon
            className={cn("icon-2xs transition-transform duration-150", open && "rotate-180")}
          />
        </ToolbarButton>
      }
    >
      <SectionNote>{note}</SectionNote>
      {open ? <GuidanceText>{text}</GuidanceText> : null}
    </PageSection>
  );
}

/**
 * Everything one Agent receives in a chat it directs, in the order it reads it: its main prompt,
 * the files from its home and the Project's folders, Nodex's guidance, and the person's own
 * instructions as Nodex writes them for that Agent. A system prompt shows the chat it would start.
 */
export function InstructionsPreviewPage({
  context,
  agentId,
  systemPromptId,
  host,
}: {
  readonly context: InstructionFilesContext;
  readonly agentId: string | null;
  /** The system prompt the chat would start with, or null for a standard chat. */
  readonly systemPromptId: string | null;
  readonly host: CustomizeItemHost;
}) {
  const intl = useIntl();
  const { navigation, onTitleChange } = host;
  const model = useAgentInstructions();
  const { options: systemPrompts } = useSystemPromptOptions(context.projectId);
  const providers = useCurrentAgentRuntimeProviders().data ?? [];
  const option = systemPrompts.find(({ id }) => id === systemPromptId);
  const systemPrompt = option?.prompt;
  // Only the Agents a chat could start with: a chosen system prompt needs one that accepts it.
  const agents = instructionTargetAgents(
    systemPrompt ? providers.filter(({ replacesSystemPrompt }) => replacesSystemPrompt) : providers,
  );
  const files = useInstructionFiles(context);
  const agent = agents.find(({ instanceId }) => instanceId === agentId) ?? agents[0];
  const title = agentInstructionsTitle(agent?.label ?? null, intl);
  useEffect(() => {
    onTitleChange(title);
  }, [onTitleChange, title]);
  if (!agent) {
    return (
      <div className="flex h-full items-center justify-center">
        <PageEmptyState
          title={intl.formatMessage({
            id: "instructions.preview.noAgents",
            defaultMessage: "No Agent is set up yet",
          })}
        />
      </div>
    );
  }
  const nodex = systemPrompt?.nodex ?? true;
  const instructions = systemPrompt?.instructions ?? true;
  const allFiles = files.data?.status === "ok" ? files.data.value.files : [];
  const alwaysRead = alwaysReadFiles(allFiles).filter(
    ({ instanceId }) => instanceId === agent.instanceId,
  );
  const read = allFiles.filter(
    (file) =>
      readsFile(file, agent.instanceId) &&
      (instructions || alwaysRead.some(({ path }) => path === file.displayPath)),
  );
  const personal = renderPersonalInstructions(
    { instructions: [...model.items] },
    {
      providerInstanceId: agent.instanceId,
      guidance: { nodex, personal: instructions, directsWork: nodex },
      describeTarget: describeInstructionTarget(providers),
    },
  );
  const leftOut = intl.formatMessage({
    id: "instructions.skip.systemPrompt",
    defaultMessage: "Left out by this system prompt",
  });
  const retarget = (next: { agentId?: string; systemPromptId?: string | undefined }) => {
    const target = { agentId: agent.instanceId, systemPromptId: option?.id, ...next };
    const chosen = providers.find(({ instanceId }) => instanceId === target.agentId);
    host.onRetarget(
      { kind: "agent_instructions", ...target },
      { title: agentInstructionsTitle(chosen ? instructionAgentLabel(chosen) : null, intl) },
    );
  };
  const mod = systemPrompt?.mod;
  let modsNote = leftOut;
  if (systemPrompt?.mods ?? true)
    modsNote = intl.formatMessage({
      id: "instructions.preview.mods",
      defaultMessage: "It can use the skills and tools of the Mods you have on.",
    });
  else if (mod)
    modsNote = intl.formatMessage(
      {
        id: "instructions.preview.onlyMod",
        defaultMessage:
          "It can use the skills and tools of {mod}. This system prompt leaves out the other Mods.",
      },
      { mod: mod.name },
    );
  const yoursTitle = intl.formatMessage({
    id: "instructions.section.yours",
    defaultMessage: "Your instructions",
  });
  const mainTitle = intl.formatMessage({
    id: "systemPrompts.main",
    defaultMessage: "Main prompt",
  });
  const guidanceTitle = intl.formatMessage({
    id: "instructions.nodex.guidance",
    defaultMessage: "Nodex guidance",
  });
  const icon = (
    <AgentInstanceIcon
      binding={{ driver: agent.driver, instanceId: agent.instanceId }}
      className="size-3.5"
    />
  );
  let filesContent: ReactNode;
  if (read.length === 0) {
    filesContent = (
      <SectionNote>
        {instructions
          ? intl.formatMessage({
              id: "instructions.preview.noFiles",
              defaultMessage: "It reads no instruction files.",
            })
          : leftOut}
      </SectionNote>
    );
  } else {
    filesContent = (
      <div className="-mt-2 flex flex-col">
        {read.map((file) => (
          <button
            key={file.id}
            type="button"
            className="flex h-9 cursor-interaction items-center gap-3 rounded-(--radius-token-row) px-(--padding-row-x) text-start outline-hidden hover:bg-token-foreground/5 focus-visible:bg-token-foreground/10"
            onClick={() =>
              navigation.openItem(
                { kind: "instruction_file", fileId: file.id, path: file.path },
                { title: fileName(file) },
              )
            }
          >
            <span className="min-w-0 truncate font-mono text-xs text-token-foreground">
              {file.displayPath}
            </span>
            <span className="text-sm text-token-description-foreground tabular-nums">
              {intl.formatMessage(
                { id: "instructions.characters", defaultMessage: "{count, number} characters" },
                { count: file.characters ?? 0 },
              )}
            </span>
            <span className="flex-1" />
            <ChevronRightIcon className="icon-xs text-token-description-foreground" />
          </button>
        ))}
      </div>
    );
  }

  return (
    <>
      <SearchablePageLayout
        contentClassName="gap-8 pt-2"
        title={title}
        subtitle={intl.formatMessage({
          id: "instructions.preview.subtitle",
          defaultMessage:
            "In a chat it directs, in the order it reads them. Each chat also receives its runtime details and its work role when it starts.",
        })}
        headerAction={
          <>
            {systemPrompts.length > 0 ? (
              <SystemPromptPicker
                value={option?.id ?? null}
                options={systemPrompts}
                onValueChange={(next) => retarget({ systemPromptId: next ?? undefined })}
                trigger={(name) => (
                  <ToolbarButton
                    color="ghost"
                    aria-label={intl.formatMessage({
                      id: "systemPrompts.label",
                      defaultMessage: "System prompt",
                    })}
                  >
                    <span className="max-w-40 truncate">{name}</span>
                    <ChevronDownMdIcon />
                  </ToolbarButton>
                )}
              />
            ) : null}
            <NodexOptionPicker
              search="none"
              align="end"
              value={agent.instanceId}
              options={agents.map((candidate) => ({
                value: candidate.instanceId,
                label: candidate.label,
                leftSlot: (
                  <AgentInstanceIcon
                    binding={{ driver: candidate.driver, instanceId: candidate.instanceId }}
                    className="size-3.5"
                  />
                ),
              }))}
              onValueChange={(next) => retarget({ agentId: next })}
              triggerButton={
                <ToolbarButton color="ghost">
                  {icon}
                  <span>{agent.label}</span>
                  <ChevronDownMdIcon />
                </ToolbarButton>
              }
            />
          </>
        }
      >
        {typeof systemPrompt?.text === "string" ? (
          <Layer
            title={mainTitle}
            note={intl.formatMessage(
              {
                id: "instructions.preview.mainReplaced",
                defaultMessage:
                  "{from, select, mod {From {mod}} other {Yours}}, in place of {agent}’s own. {agent} adds its environment, permissions and tools itself.",
              },
              {
                agent: agent.label,
                from: systemPrompt.mod ? "mod" : "yours",
                mod: systemPrompt.mod?.name,
              },
            )}
            text={systemPrompt.text}
            initiallyOpen
          />
        ) : (
          <PageSection title={mainTitle}>
            <SectionNote>
              {intl.formatMessage(
                {
                  id: "instructions.preview.mainAgent",
                  defaultMessage: "{agent}’s own, as its maker ships it.",
                },
                { agent: agent.label },
              )}
            </SectionNote>
          </PageSection>
        )}
        <PageSection
          title={intl.formatMessage({
            id: "instructions.preview.files",
            defaultMessage: "Its own files",
          })}
          count={read.length || undefined}
        >
          {filesContent}
        </PageSection>
        {nodex ? (
          <Layer
            title={guidanceTitle}
            note={intl.formatMessage({
              id: "instructions.preview.nodexNote",
              defaultMessage:
                "Attached to chats that have Nodex tools. Nodex owns it, so it can’t be edited.",
            })}
            text={orchestrationInstructions({
              stepList:
                providers.find(({ instanceId }) => instanceId === agent.instanceId)
                  ?.listsOwnSteps === false
                  ? "nodex"
                  : "provider",
            }).trim()}
            initiallyOpen={false}
          />
        ) : (
          <PageSection title={guidanceTitle}>
            <SectionNote>{leftOut}</SectionNote>
          </PageSection>
        )}
        <PageSection title={intl.formatMessage(MODS_TITLE)}>
          <SectionNote>{modsNote}</SectionNote>
        </PageSection>
        {personal ? (
          <Layer
            title={yoursTitle}
            note={intl.formatMessage({
              id: "instructions.preview.yoursNote",
              defaultMessage: "Sent last, so it wins where it and Nodex’s guidance disagree.",
            })}
            text={personal}
            initiallyOpen
          />
        ) : (
          <PageSection title={yoursTitle}>
            <SectionNote>
              {instructions
                ? intl.formatMessage({
                    id: "instructions.preview.noneOfYours",
                    defaultMessage: "None of your instructions are sent to it.",
                  })
                : leftOut}
            </SectionNote>
          </PageSection>
        )}
        {agent.driver === codexAgent.driver && !systemPrompt ? (
          <Layer
            title={intl.formatMessage({
              id: "instructions.preview.codexApp",
              defaultMessage: "In Codex app threads",
            })}
            note={intl.formatMessage({
              id: "instructions.preview.codexAppNote",
              defaultMessage:
                "Shown for a representative Codex app thread with its tools on and default Git settings. Each thread’s text varies with its tools and workspace.",
            })}
            text={buildCodexDesktopDeveloperInstructions(REPRESENTATIVE_CODEX_THREAD)}
            initiallyOpen={false}
          />
        ) : null}
      </SearchablePageLayout>
    </>
  );
}
