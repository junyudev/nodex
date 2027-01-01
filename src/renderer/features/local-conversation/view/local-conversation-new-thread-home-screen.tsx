import type { ReactNode } from "react";
import { motion, type MotionValue } from "motion/react";
import {
  REMOTE_HOSTED_PIP_ANCHOR_HOST_ATTRIBUTE,
  REMOTE_HOSTED_PIP_MAIN_THREAD_HOST_ID,
  REMOTE_HOSTED_PIP_OBSTACLE_ATTRIBUTE,
} from "../../../../shared/remote-hosted-pip";
import { NodexHomeMark } from "@/components/ui/nodex-home-mark";
import { EnsureLocalConversationThreadScrollController } from "./local-conversation-thread-scroll-controller";

interface LocalConversationNewThreadHomeScreenProps {
  footer: ReactNode;
  floatingContent?: ReactNode;
  contentShiftX?: MotionValue<number>;
}

/**
 * Center the resting Composer (project strip and editor, 8.5rem). Its top stays put as the
 * draft grows downward. The upper track yields when the draft needs the remaining room.
 */
export function LocalConversationNewThreadHomeScreen({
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
              className="@container-size relative grid min-h-0 w-full flex-1 grid-cols-1 grid-rows-[minmax(0,calc(50%_-_4.25rem))_max-content_minmax(0,1fr)] overflow-y-auto pb-4 outline-none"
              role="main"
              tabIndex={-1}
              data-new-thread-home-main="true"
              {...{
                [REMOTE_HOSTED_PIP_ANCHOR_HOST_ATTRIBUTE]: REMOTE_HOSTED_PIP_MAIN_THREAD_HOST_ID,
              }}
            >
              <div
                className="@container-size/new-chat-hero flex min-h-0 items-end justify-center"
                data-new-thread-home-hero="true"
              >
                <div className="pb-6 [@container_new-chat-hero_(max-height:5.5rem)]:hidden">
                  <NodexHomeMark />
                </div>
              </div>
              <div
                className="relative z-10 mx-auto flex w-[min(calc(100%-2.5rem),46rem)] shrink-0 flex-col gap-2 electron:bg-token-main-surface-primary"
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
