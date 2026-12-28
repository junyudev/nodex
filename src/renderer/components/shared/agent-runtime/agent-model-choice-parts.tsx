import { AgentInstanceIcon, ModelVendorIcon } from "@/components/shared/icons";
import { cn } from "@/lib/utils";
import type { AgentIntelligenceModelChoice } from "./use-agent-intelligence-menu";

/*
 * How every menu lists a model. One custom endpoint can serve models from many makers, so its rows
 * begin with each model's maker and end with the connection. Any other row's mark already says
 * where the model comes from.
 */

/** What a row begins with: a custom endpoint model's maker, or else the Agent that runs it. */
export function AgentModelChoiceIcon({
  choice,
  className,
}: {
  readonly choice: AgentIntelligenceModelChoice;
  readonly className?: string;
}) {
  const vendor = choice.endpoint?.vendor;
  return vendor ? (
    <ModelVendorIcon vendor={vendor} className={className} />
  ) : (
    <AgentInstanceIcon binding={choice.binding} className={className} />
  );
}

/** The model's ID, beside a name that another of the connection's models also reads as. */
export function AgentModelChoiceId({ id }: { readonly id: string }) {
  return (
    <span className="min-w-0 truncate font-mono text-[11px] text-token-description-foreground">
      {id}
    </span>
  );
}

/**
 * What a custom endpoint model's row ends with: the connection it comes through. Its mark is left
 * out when the row already begins with it. In a narrow menu, a row that also shows the model's ID
 * keeps only the mark, so the part of the ID that differs stays readable.
 */
export function AgentModelChoiceConnection({
  choice: { binding, endpoint, off },
  narrow = false,
}: {
  readonly choice: AgentIntelligenceModelChoice;
  readonly narrow?: boolean;
}) {
  if (!endpoint) return null;
  return (
    <span
      className={cn(
        "flex max-w-32 min-w-0 items-center gap-1.5 text-xs text-token-description-foreground",
        off && "opacity-60",
      )}
    >
      {endpoint.vendor ? <AgentInstanceIcon binding={binding} className="size-3" /> : null}
      <span className={narrow && endpoint.modelId ? "sr-only" : "truncate"}>
        {endpoint.connection}
      </span>
    </span>
  );
}
