import { FileLinkAnchor } from "@/components/shared/file-link-anchor";
import { useIntl } from "@/lib/i18n";
import { explorationMessages } from "../../../../../../shared/tool-activity/tool-exploration";
import { ACTIVITY_INLINE_LINK_CLASS_NAME, ActivityLinkSentence } from "./tool-primitives";

export function ExplorationReadLink({
  path,
  name,
  cwd,
}: {
  path: string;
  name: string;
  cwd?: string | undefined;
}) {
  const intl = useIntl();
  return (
    <ActivityLinkSentence>
      {intl.formatMessage(explorationMessages.read, {
        phase: "completed",
        target: (
          <FileLinkAnchor
            href={path}
            projectWorkspacePath={cwd}
            showLocalFileTooltip
            className={ACTIVITY_INLINE_LINK_CLASS_NAME}
          >
            {name}
          </FileLinkAnchor>
        ),
      })}
    </ActivityLinkSentence>
  );
}
