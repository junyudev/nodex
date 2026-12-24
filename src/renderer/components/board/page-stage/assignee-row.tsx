import { useIntl } from "@/lib/i18n";
import { useState } from "react";
import { withPageAssignee, type PageWork } from "../../../../shared/work-graph";
import { AssigneeIcon } from "@/components/shared/icons";
import { NodexDropdownButtonTrigger, NodexOptionPicker } from "@/components/ui/dropdown";
import { useMembers } from "@/lib/members-runtime";
import { InboxAgentPicker, useInboxAgents } from "@/features/inbox/inbox-agent-picker";
import { PageStagePropertyRow } from "./property-row";
import { pageStagePropertyDropdownValue } from "./property-value-styles";
import { cn } from "@/lib/utils";
import { PageAssigneeLabel } from "@/components/database/page-assignee-label";

/** Chooses who works on a Page: a Member, or an Agent and whether it starts by itself. */
export function PageAssigneePicker({
  pageWork,
  openOnMount = false,
  className,
  onChange,
}: {
  readonly pageWork: PageWork;
  readonly openOnMount?: boolean;
  /** How the value reads where it stands: a row's plain value, or a chip. */
  readonly className: string;
  readonly onChange: (work: PageWork) => void;
}) {
  const intl = useIntl();
  const agents = useInboxAgents();
  const members = useMembers();
  const assignment = pageWork.assignee;
  const agent = assignment?.kind === "agent" ? assignment : null;
  return (
    <InboxAgentPicker
      openOnMount={openOnMount}
      agents={agents}
      purpose="chat"
      scope="page"
      value={
        agent
          ? {
              instanceId: agent.instance_id,
              model: agent.model,
              reasoningEffort: agent.effort ?? null,
              serviceTier: null,
            }
          : agents.settings.chatAgent
      }
      people={{
        members: members.data ?? [],
        value: assignment?.kind === "member" ? assignment.member_id : agent ? undefined : null,
        choose: (memberId) =>
          onChange(
            withPageAssignee(pageWork, memberId ? { kind: "member", member_id: memberId } : null),
          ),
      }}
      onChange={(next) => {
        if (next.model)
          onChange(
            withPageAssignee(pageWork, {
              kind: "agent",
              instance_id: next.instanceId,
              model: next.model,
              effort: next.reasoningEffort,
            }),
          );
      }}
      // Only an Agent Assignee can start automatically.
      toggles={
        agent
          ? [
              {
                label: intl.formatMessage({
                  id: "board.assigneeRow.startAutomatically",
                  defaultMessage: "Start automatically",
                }),
                checked: pageWork.auto_start,
                change: (auto_start) => onChange({ ...pageWork, auto_start }),
              },
            ]
          : undefined
      }
      trigger={
        <NodexDropdownButtonTrigger
          size="xs"
          chrome="transparent"
          className={cn("max-w-full", className)}
          aria-label={intl.formatMessage({
            id: "board.assigneeRow.chooseAssignee",
            defaultMessage: "Choose Assignee",
          })}
        >
          <PageAssigneeLabel assignee={assignment ?? null} />
        </NodexDropdownButtonTrigger>
      }
    />
  );
}

export function PageAssigneeRow({
  pageWork,
  openOnMount = false,
  onChange,
}: {
  readonly pageWork: PageWork | null;
  readonly openOnMount?: boolean;
  readonly onChange: (work: PageWork) => void;
}) {
  const intl = useIntl();
  const [openAssigneeOnMount, setOpenAssigneeOnMount] = useState(openOnMount && pageWork !== null);
  if (!pageWork) {
    if (openAssigneeOnMount) setOpenAssigneeOnMount(false);
    return null;
  }
  const assignment = pageWork.assignee;
  return (
    <PageStagePropertyRow
      icon={<AssigneeIcon />}
      label={intl.formatMessage({ id: "board.assigneeRow.assignee", defaultMessage: "Assignee" })}
      data-page-stage-assignee={assignment?.kind ?? "none"}
    >
      <div className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5">
        <PageAssigneePicker
          pageWork={pageWork}
          openOnMount={openAssigneeOnMount}
          className={pageStagePropertyDropdownValue}
          onChange={onChange}
        />
        {assignment?.kind === "agent" && pageWork.auto_start ? (
          <span className="shrink-0 text-xs text-token-description-foreground">
            {intl.formatMessage({
              id: "board.assigneeRow.autoStart",
              defaultMessage: "Auto-start",
            })}
          </span>
        ) : null}
      </div>
    </PageStagePropertyRow>
  );
}
export function PageOwnerRow({
  pageWork,
  onChange,
}: {
  readonly pageWork: PageWork | null;
  readonly onChange: (work: PageWork) => void;
}) {
  const intl = useIntl();

  const members = useMembers();
  const active = members.data?.filter((member) => member.lifecycle === "active") ?? [];
  if (!pageWork || !members.data || members.data.length <= 1) return null;
  return (
    <PageStagePropertyRow
      icon={<AssigneeIcon />}
      label={intl.formatMessage({ id: "board.assigneeRow.owner", defaultMessage: "Owner" })}
    >
      <NodexOptionPicker
        value={pageWork.owner}
        options={active.map((member) => ({ value: member.id, label: member.display_name }))}
        onValueChange={(owner) => onChange({ ...pageWork, owner })}
        triggerButton={
          <NodexDropdownButtonTrigger
            size="xs"
            chrome="transparent"
            className={pageStagePropertyDropdownValue}
            aria-label={intl.formatMessage({
              id: "board.assigneeRow.chooseOwner",
              defaultMessage: "Choose Owner",
            })}
          >
            {active.find((member) => member.id === pageWork.owner)?.display_name ??
              intl.formatMessage({
                id: "board.assigneeRow.removedMember",
                defaultMessage: "Removed Member",
              })}
          </NodexDropdownButtonTrigger>
        }
      />
    </PageStagePropertyRow>
  );
}
