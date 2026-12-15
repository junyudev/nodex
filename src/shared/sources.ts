import type { components } from "@nodex/core-protocol";
import { z } from "zod";
type Model = components["schemas"];
export interface SourceOption {
  readonly id: string;
  readonly label: string;
}
/** How polling one watched repository is going. */
export interface SourceRepositoryHealth {
  /** When a complete read of the repository last committed. */
  readonly lastSuccessAtMs: number | null;
  /** Failed checks since then; zero while polling is healthy. */
  readonly consecutiveFailures: number;
  /** The open Problem for this repository or one of its threads, with its one fix. */
  readonly problem: Model["SourceProblem"] | null;
}
export type SourceRepositorySettings = Model["SourceRepository"] & {
  readonly health: SourceRepositoryHealth;
};
export interface SourcesSettingsSnapshot {
  readonly source: Model["Source"] | null;
  readonly account: { readonly login: string; readonly id: string } | null;
  readonly connection: "connected" | "reconnect" | "disconnected";
  readonly repositories: readonly SourceRepositorySettings[];
  readonly problems: readonly Model["SourceProblem"][];
  /** The Host's clock when it read this snapshot; health times are relative to it. */
  readonly readAtMs: number;
}
export const updateSourceSettingsSchema = z
  .object({
    sourceId: z.string().min(1).max(512),
    expectedRevision: z.number().int().min(1),
    enabled: z.boolean(),
    repositories: z
      .array(z.object({ id: z.string().regex(/^\d+$/), enabled: z.boolean() }).strict())
      .max(200),
    discovery: z
      .object({ assigned: z.boolean(), review_requests: z.boolean(), mentions: z.boolean() })
      .strict(),
  })
  .strict();
export type UpdateSourceSettingsInput = z.infer<typeof updateSourceSettingsSchema>;
