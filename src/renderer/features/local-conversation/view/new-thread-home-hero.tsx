import { FormattedMessage } from "@/lib/i18n";
import { NodexHomeMark } from "@/components/ui/nodex-home-mark";
import { resolveSelectedNewChatProjectSelectorOption } from "@/lib/new-chat-project-selector";
import type { ThreadStageActions, ThreadStageRouteInput } from "../thread-stage-types";
import { NewChatProjectSelector } from "./composer/new-chat-project-selector";

export function NewThreadHomeHero({
  actions,
  projectName,
  projectSelector,
}: {
  actions: ThreadStageActions;
  projectName: string;
  projectSelector: ThreadStageRouteInput["newThreadProjectSelector"];
}) {
  // The Composer's own project chip offers the choice, so the question stands on its own here.
  const inNoProject =
    projectSelector !== undefined &&
    projectSelector !== null &&
    !resolveSelectedNewChatProjectSelectorOption(
      projectSelector.projects,
      projectSelector.selectedProjectId,
    );
  return (
    // The home screen sizes this region to the room above the Composer. The mark leaves first, then
    // the heading, whose Project choice the Composer's own chip still offers. Each leaves while a
    // heading that a narrow pane wraps onto two lines would still fit.
    <div className="flex h-full w-full flex-col items-center gap-6 pt-4 select-none [@container_new-chat-hero_(max-height:10.75rem)]:justify-center [@container_new-chat-hero_(max-height:10.75rem)]:pt-0">
      <div className="[@container_new-chat-hero_(max-height:10.75rem)]:hidden">
        <NodexHomeMark />
      </div>
      <div className="heading-xl flex max-w-full min-w-0 items-end justify-center text-center font-sans leading-9 font-normal tracking-normal whitespace-pre-wrap text-token-foreground [@container_new-chat-hero_(max-height:4.75rem)]:hidden">
        <span className="inline-block max-w-full">
          {inNoProject ? (
            <FormattedMessage
              id="conversation.newThreadHomeHero.heading"
              defaultMessage="What should we build?"
            />
          ) : projectSelector ? (
            <FormattedMessage
              id="conversation.newThreadHomeHero.headingWithProjectPicker"
              defaultMessage="What should we build in <project></project>?"
              values={{
                project: () => (
                  <NewChatProjectSelector
                    model={projectSelector}
                    actions={actions}
                    variant="heading"
                  />
                ),
              }}
            />
          ) : (
            <FormattedMessage
              id="conversation.newThreadHomeHero.headingWithProject"
              defaultMessage="What should we build in {project}?"
              values={{ project: projectName }}
            />
          )}
        </span>
      </div>
    </div>
  );
}
