import type { ReactNode } from "react";
import { motion, type MotionValue } from "motion/react";
import {
  REMOTE_HOSTED_PIP_ANCHOR_HOST_ATTRIBUTE,
  REMOTE_HOSTED_PIP_MAIN_THREAD_HOST_ID,
  REMOTE_HOSTED_PIP_OBSTACLE_ATTRIBUTE,
} from "../../../../shared/remote-hosted-pip";
import { EnsureLocalConversationThreadScrollController } from "./local-conversation-thread-scroll-controller";

interface LocalConversationNewThreadHomeScreenProps {
  hero: ReactNode;
  footer: ReactNode;
  floatingContent?: ReactNode;
  contentShiftX?: MotionValue<number>;
}

/**
 * The Composer keeps its full height at the bottom of the pane. As the pane gets shorter or the
 * draft taller, the space above the hero gives way first, then the hero, which drops the parts
 * that no longer fit; the pane scrolls only once the Composer alone is taller than it.
 */
export function LocalConversationNewThreadHomeScreen({
  hero,
  footer,
  floatingContent,
  contentShiftX,
}: LocalConversationNewThreadHomeScreenProps) {
  return (
    <div className="relative flex h-full min-h-0 flex-col bg-(--background)">
      {floatingContent}
      <EnsureLocalConversationThreadScrollController>
        <motion.div className="flex min-h-0 flex-1 flex-col" style={{ x: contentShiftX }}>
          <div className="@container/left-panel relative flex h-full min-h-0 flex-col">
            <div
              className="@container-size relative flex min-h-0 w-full flex-1 flex-col overflow-y-auto outline-none"
              role="main"
              tabIndex={-1}
              data-new-thread-home-main="true"
              {...{
                [REMOTE_HOSTED_PIP_ANCHOR_HOST_ATTRIBUTE]: REMOTE_HOSTED_PIP_MAIN_THREAD_HOST_ID,
              }}
            >
              <div aria-hidden className="min-h-0 shrink-[999] basis-[calc(50cqh-9rem)]" />
              <div
                className="@container-size/new-chat-hero mx-auto min-h-0 w-[min(calc(100%-2.5rem),48rem)] shrink grow basis-44"
                data-new-thread-home-hero="true"
              >
                {hero}
              </div>
              <div
                className="relative z-10 mx-auto mb-4 flex w-[min(calc(100%-2.5rem),46rem)] shrink-0 flex-col gap-2 electron:bg-token-main-surface-primary"
                data-new-thread-home-composer="true"
                {...{ [REMOTE_HOSTED_PIP_OBSTACLE_ATTRIBUTE]: "new-thread-home-composer" }}
              >
                {footer}
              </div>
            </div>
          </div>
        </motion.div>
      </EnsureLocalConversationThreadScrollController>
    </div>
  );
}
