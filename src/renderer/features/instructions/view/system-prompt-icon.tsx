import { InstructionsIcon } from "@/components/shared/icons";
import { PluginLogoImage } from "@/features/plugins/view/plugin-logo";
import { cn } from "@/lib/utils";
import type { SystemPromptOption } from "../../../../shared/system-prompts";

/** A system prompt's mark: the Mod's logo where a Mod brings it. */
export function SystemPromptIcon({
  option: { prompt, from },
  className,
}: {
  readonly option: Pick<SystemPromptOption, "prompt" | "from">;
  readonly className: string;
}) {
  const own = <InstructionsIcon className={className} />;
  if (!from) return own;
  return (
    <PluginLogoImage
      source={{
        logoUrl: from.logoUrl ?? from.logoDarkUrl ?? null,
        logoDarkUrl: from.logoDarkUrl ?? null,
        name: prompt.mod?.name ?? prompt.name,
      }}
      className={cn("shrink-0 rounded-2xs", className)}
      fallback={own}
    />
  );
}
