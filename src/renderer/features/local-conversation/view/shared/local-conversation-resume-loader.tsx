import { cn } from "../../../../lib/utils";
import { useElapsed } from "../../../../lib/use-elapsed";
import { NodexLogoShimmer } from "../../../../components/ui/nodex-logo-shimmer";

/** A chat that opens within this long shows no loader at all, rather than a flash of one. */
const RESUME_LOADER_DELAY_MS = 400;

interface LocalConversationResumeLoaderProps {
  title: string;
  description?: string;
  fillParent?: boolean;
}

export function LocalConversationResumeLoader({
  title,
  description,
  fillParent = false,
}: LocalConversationResumeLoaderProps) {
  const visible = useElapsed(true, RESUME_LOADER_DELAY_MS);
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={description ? `${title}. ${description}` : title}
      className={cn("flex items-center justify-center", fillParent ? "absolute inset-0" : "flex-1")}
    >
      {visible ? <NodexLogoShimmer /> : null}
    </div>
  );
}
