import { DelegationMapIcon, NoteIcon, SidePanelReviewIcon } from "@/components/shared/icons";
import type { AgentInstructionKind } from "../../../../shared/agent-instructions-settings";

/** One glyph per kind of instruction, the same wherever an instruction is listed. */
export function InstructionGlyph({
  kind,
  className,
}: {
  readonly kind: AgentInstructionKind;
  readonly className?: string;
}) {
  if (kind === "hand-off") return <DelegationMapIcon className={className} />;
  if (kind === "review") return <SidePanelReviewIcon className={className} />;
  return <NoteIcon className={className} />;
}
