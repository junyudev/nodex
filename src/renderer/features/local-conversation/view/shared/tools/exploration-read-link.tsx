import { FileLinkAnchor } from "@/components/shared/file-link-anchor";
import { useIntl } from "@/lib/i18n";
import { explorationMessages } from "../../../projection/tool-metadata/tool-exploration";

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
    <>
      {intl.formatMessage(explorationMessages.read, {
        phase: "completed",
        target: (
          <FileLinkAnchor
            href={path}
            projectWorkspacePath={cwd}
            showLocalFileTooltip
            className="pointer-events-auto max-w-full truncate align-bottom text-inherit underline decoration-dotted decoration-[0.5px] underline-offset-2 group-hover/activity-header:!text-token-foreground hover:!text-token-foreground"
          >
            {name}
          </FileLinkAnchor>
        ),
      })}
    </>
  );
}
