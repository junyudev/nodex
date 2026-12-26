import { z } from "zod";

const MAX_NAME_LENGTH = 120;
const MAX_MESSAGE_LENGTH = 1_000;
const MAX_FRAMES = 20;
const MAX_FRAME_LENGTH = 300;

const framesSchema = z.array(z.string().max(MAX_FRAME_LENGTH)).max(MAX_FRAMES);

/** A window's failure to render a view, bounded for the local log. Frames run nearest first. */
export const RendererRenderFailureSchema = z.strictObject({
  /** Whether an error boundary kept the rest of the window working. */
  contained: z.boolean(),
  name: z.string().max(MAX_NAME_LENGTH),
  message: z.string().max(MAX_MESSAGE_LENGTH),
  stack: framesSchema,
  /** The component that failed, then the ones around it. */
  components: framesSchema,
});

export type RendererRenderFailure = z.infer<typeof RendererRenderFailureSchema>;

const readFrames = (stack: string | null | undefined): string[] =>
  (stack ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .slice(0, MAX_FRAMES)
    .map((line) => line.slice(0, MAX_FRAME_LENGTH));

/** A thrown object can lack a string form, and describing a failure must not fail in turn. */
const readMessage = (error: unknown): string => {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "";
  }
};

/** React can catch anything a component throws, not only an Error. */
export function describeRenderFailure(
  error: unknown,
  componentStack: string | null | undefined,
  contained: boolean,
): RendererRenderFailure {
  const failure = error instanceof Error ? error : null;
  return {
    contained,
    name: (failure?.name ?? typeof error).slice(0, MAX_NAME_LENGTH),
    message: readMessage(error).slice(0, MAX_MESSAGE_LENGTH),
    stack: readFrames(failure?.stack),
    components: readFrames(componentStack),
  };
}
