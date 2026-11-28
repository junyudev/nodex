import { useIntl } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import {
  ORCHESTRATION_INSTRUCTIONS,
  renderPersonalInstructions,
} from "@nodex/agent-runtime/instructions";
import { AgentInstanceIcon, ChevronDownIcon, ChevronRightIcon } from "@/components/shared/icons";
import { ChevronDownMdIcon } from "@/components/shared/icons/customize-action-icons";
import { NodexOptionPicker } from "@/components/ui/dropdown";
import { SearchablePageLayout } from "@/components/ui/searchable-page-layout";
import { PageEmptyState, PageSection } from "@/components/ui/section-header";
import { ToolbarBreadcrumb } from "@/components/ui/toolbar-breadcrumb";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { useAgentRuntimeProviders } from "@/lib/use-agent-runtime-providers";
import { AppShellHeaderContentRegistrar } from "@/lib/workbench-ui-scopes";
import { cn } from "@/lib/utils";
import { describeInstructionTarget } from "../../../../shared/agent-instruction-targets";
import { buildCodexDesktopDeveloperInstructions } from "../../../../shared/codex-developer-instructions";
import type { InstructionFilesContext } from "../../../../shared/instruction-files";
import type { CustomizeNavigation } from "../../plugins/customize-navigation";
import {
  buildInstructionFilePath,
  buildInstructionsPath,
  buildInstructionsPreviewPath,
} from "../../plugins/plugins-routes";
import { instructionTargetAgents } from "../instruction-catalog";
import { useInstructionFiles } from "../instruction-files";
import { useAgentInstructions } from "../use-agent-instructions";
import { readsFile } from "./instruction-file-rows";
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

const TEXT_CLASS =
  "overflow-x-auto rounded-lg bg-token-foreground/[0.035] px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-token-text-secondary ring-[0.5px] ring-token-border ring-inset";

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
      <p className="-mt-2 px-(--padding-row-x) text-sm text-token-description-foreground">{note}</p>
      {open ? <div className={TEXT_CLASS}>{text}</div> : null}
    </PageSection>
  );
}

/**
 * Everything one Agent receives in a chat it directs, in the order it reads it: the files from
 * its home and the Project's folders, Nodex's guidance, and the person's own instructions as
 * Nodex writes them for that Agent.
 */
export function InstructionsPreviewPage({
  context,
  agentId,
  navigation,
}: {
  readonly context: InstructionFilesContext;
  readonly agentId: string | null;
  readonly navigation: CustomizeNavigation;
}) {
  const intl = useIntl();
  const model = useAgentInstructions();
  const providers = useAgentRuntimeProviders().data ?? [];
  const agents = instructionTargetAgents(providers);
  const files = useInstructionFiles(context);
  const agent = agents.find(({ instanceId }) => instanceId === agentId) ?? agents[0];
  const breadcrumb = (
    <AppShellHeaderContentRegistrar
      content={
        <ToolbarBreadcrumb
          ancestors={[
            {
              id: "instructions",
              label: intl.formatMessage({
                id: "instructions.page.title",
                defaultMessage: "Instructions",
              }),
              onSelect: () => navigation.onNavigate(buildInstructionsPath()),
            },
          ]}
          current={agent?.label}
        />
      }
    />
  );
  if (!agent) {
    return (
      <div className="flex h-full items-center justify-center">
        {breadcrumb}
        <PageEmptyState
          title={intl.formatMessage({
            id: "instructions.preview.noAgents",
            defaultMessage: "No Agent is set up yet",
          })}
        />
      </div>
    );
  }
  const read =
    files.data?.status === "ok"
      ? files.data.value.files.filter((file) => readsFile(file, agent.instanceId))
      : [];
  const personal = renderPersonalInstructions(model.settings, {
    providerInstanceId: agent.instanceId,
    directsWork: true,
    describeTarget: describeInstructionTarget(providers),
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
      <p className="-mt-2 px-(--padding-row-x) text-sm text-token-description-foreground">
        {intl.formatMessage({
          id: "instructions.preview.noFiles",
          defaultMessage: "It reads no instruction files.",
        })}
      </p>
    );
  } else {
    filesContent = (
      <div className="-mt-2 flex flex-col">
        {read.map((file) => (
          <button
            key={file.id}
            type="button"
            className="flex h-9 cursor-interaction items-center gap-3 rounded-(--radius-token-row) px-(--padding-row-x) text-start outline-hidden hover:bg-token-foreground/5 focus-visible:bg-token-foreground/10"
            onClick={() => navigation.onNavigate(buildInstructionFilePath(file.id))}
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
      {breadcrumb}
      <SearchablePageLayout
        contentClassName="gap-8 pt-2"
        title={intl.formatMessage(
          { id: "instructions.preview.title", defaultMessage: "What {agent} receives" },
          { agent: agent.label },
        )}
        subtitle={intl.formatMessage({
          id: "instructions.preview.subtitle",
          defaultMessage:
            "In a chat it directs, in the order it reads them. Each chat also receives its runtime details and its work role when it starts.",
        })}
        headerAction={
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
            onValueChange={(next) =>
              navigation.onNavigate(buildInstructionsPreviewPath(next), { replace: true })
            }
            triggerButton={
              <ToolbarButton color="ghost">
                {icon}
                <span>{agent.label}</span>
                <ChevronDownMdIcon />
              </ToolbarButton>
            }
          />
        }
      >
        <PageSection
          title={intl.formatMessage({
            id: "instructions.preview.files",
            defaultMessage: "Its own files",
          })}
          count={read.length || undefined}
        >
          {filesContent}
        </PageSection>
        <Layer
          title={intl.formatMessage({
            id: "instructions.nodex.guidance",
            defaultMessage: "Nodex guidance",
          })}
          note={intl.formatMessage({
            id: "instructions.preview.nodexNote",
            defaultMessage:
              "Attached to chats that have Nodex tools. Nodex owns it, so it can’t be edited.",
          })}
          text={ORCHESTRATION_INSTRUCTIONS.trim()}
          initiallyOpen={false}
        />
        <Layer
          title={intl.formatMessage({
            id: "instructions.section.yours",
            defaultMessage: "Your instructions",
          })}
          note={intl.formatMessage({
            id: "instructions.preview.yoursNote",
            defaultMessage: "Sent last, so it wins where it and Nodex’s guidance disagree.",
          })}
          text={personal}
          initiallyOpen
        />
        {agent.driver === codexAgent.driver ? (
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
