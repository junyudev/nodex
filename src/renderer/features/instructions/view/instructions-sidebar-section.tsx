import { useIntl } from "@/lib/i18n";
import { NodexSwitch } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS } from "@/components/workbench/workbench-sidebar-frame";
import { useAgentRuntimeProviders } from "@/lib/use-agent-runtime-providers";
import { cn } from "@/lib/utils";
import type { AgentInstruction } from "../../../../shared/agent-instructions-settings";
import { instructionTitle, targetProblem } from "../instruction-presentation";
import { useAgentInstructions } from "../use-agent-instructions";
import { InstructionGlyph } from "./instruction-glyph";

const ROW_CLASS =
  "group relative flex h-(--height-token-nav-row) w-full shrink-0 items-center overflow-hidden rounded-lg pe-row-x text-sm";

function InstructionSidebarRow({
  instruction,
  title,
  problem,
  active,
  onOpen,
  onEnabledChange,
}: {
  readonly instruction: AgentInstruction;
  readonly title: string;
  readonly problem: string | null;
  readonly active: boolean;
  readonly onOpen: () => void;
  readonly onEnabledChange: (enabled: boolean) => void;
}) {
  const intl = useIntl();
  const quiet = !instruction.enabled || problem !== null;
  const row = (
    <div
      role="listitem"
      className={cn(
        ROW_CLASS,
        active ? "bg-token-list-hover-background" : "hover:bg-token-list-hover-background",
      )}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-full min-w-0 flex-1 cursor-interaction items-center gap-2 ps-row-x pe-2 text-start text-base outline-none",
          WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS,
        )}
        onClick={onOpen}
      >
        <span className="flex min-w-4 shrink-0 items-center justify-center">
          <InstructionGlyph
            kind={instruction.kind}
            className={cn("size-4", active && "text-(--color-codex-icon-active)")}
          />
        </span>
        <span
          className={cn(
            "truncate",
            active
              ? "text-(--color-text-emphasis)"
              : quiet
                ? "text-tertiary"
                : "text-token-foreground",
          )}
        >
          {title}
        </span>
      </button>
      <NodexSwitch
        size="compact"
        checked={instruction.enabled}
        ariaLabel={intl.formatMessage(
          { id: "instructions.sidebar.toggle", defaultMessage: "Send {title}" },
          { title },
        )}
        onCheckedChange={onEnabledChange}
      />
    </div>
  );
  return problem && instruction.enabled ? (
    <NodexTooltip tooltipContent={problem} side="right">
      {row}
    </NodexTooltip>
  ) : (
    row
  );
}

/**
 * Every instruction under Customize's Instructions row, each with its switch, so one can be
 * turned on or off from the sidebar's hover preview without leaving the current place.
 */
export function InstructionsSidebarSection({
  selectedId,
  onOpen,
}: {
  readonly selectedId: string | null;
  readonly onOpen: (instructionId: string, title: string) => void;
}) {
  const intl = useIntl();
  const model = useAgentInstructions();
  const providers = useAgentRuntimeProviders().data ?? [];
  const { instructions } = model.settings;
  if (!model.ready || instructions.length === 0) return null;
  const label = intl.formatMessage({
    id: "instructions.sidebar.yourInstructions",
    defaultMessage: "Your instructions",
  });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-(--height-token-nav-row) items-center ps-2 pe-1.5 text-base font-medium text-tertiary">
        {label}
      </div>
      <div role="list" aria-label={label} className="flex flex-col gap-px">
        {instructions.map((instruction) => (
          <InstructionSidebarRow
            key={instruction.id}
            instruction={instruction}
            title={instructionTitle(instruction, providers, intl)}
            problem={
              instruction.kind === "text"
                ? null
                : targetProblem(providers, instruction.target, intl)
            }
            active={selectedId === instruction.id}
            onOpen={() => onOpen(instruction.id, instructionTitle(instruction, providers, intl))}
            onEnabledChange={(enabled) =>
              void model.update(instruction.id, (current) => ({ ...current, enabled }))
            }
          />
        ))}
      </div>
    </div>
  );
}
