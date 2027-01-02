import * as Context from "effect/Context";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { ModDiagnosticMessage } from "../../shared/mods/registry";
import type { ModUiStep } from "../../shared/mods/ui/outline";
import type { ModUiSurface } from "../../shared/mods/ui/protocol";
import type { ModUiTree } from "../../shared/mods/ui/tree";
import type { ModPreviewAsk } from "./ModPreviewRun";

export interface ModPreviewInput {
  readonly id: string;
  readonly view: string;
  /** Where the view is open. Its first place when absent. */
  readonly surface?: ModUiSurface;
  readonly theme?: "light" | "dark";
  /** Nodex's display language when absent. */
  readonly language?: string;
  readonly page?: { readonly title: string; readonly markdown: string };
  readonly file?: { readonly name: string; readonly text: string };
  readonly stored?: Readonly<Record<string, unknown>>;
  readonly steps?: readonly ModUiStep[];
}

export interface ModPreviewResult {
  readonly surface: ModUiSurface;
  readonly theme: "light" | "dark";
  readonly language: string;
  /** What the view drew last. Null when a problem kept it from drawing. */
  readonly tree: ModUiTree | null;
  /** The step that could not be done, counted from 1. The ones after it were not tried. */
  readonly stopped: { readonly step: number; readonly message: string } | null;
  /** False when the view was still loading or changing when its time was up. */
  readonly settled: boolean;
  readonly problems: readonly ModDiagnosticMessage[];
  readonly asked: readonly ModPreviewAsk[];
  readonly picture: {
    readonly png: Uint8Array;
    readonly width: number;
    /** What fits in the picture, and how tall the view is. */
    readonly height: number;
    readonly fullHeight: number;
  } | null;
}

export class ModPreviewError extends Data.TaggedError("ModPreviewError")<{
  /** An actionable message suitable for the Agent. */
  readonly message: string;
}> {}

/** Runs a Developing Mod's native view out of sight, so the Agent that writes it can see it. */
export class ModPreview extends Context.Service<
  ModPreview,
  {
    readonly preview: (input: ModPreviewInput) => Effect.Effect<ModPreviewResult, ModPreviewError>;
  }
>()("nodex/main/ModPreview") {}
