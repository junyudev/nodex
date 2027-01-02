import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { outlineModUi } from "../../shared/mods/ui/outline";
import type { ModPreviewInput, ModPreviewResult } from "./ModPreview";

const MAX_INPUT = 600;

const clip = (text: string) => (text.length > MAX_INPUT ? `${text.slice(0, MAX_INPUT)}…` : text);
const section = (title: string, lines: readonly string[]) =>
  lines.length > 0 ? [`${title}\n${lines.map((line) => `- ${line}`).join("\n")}`] : [];

/** A preview as its Agent reads it: what happened, the outline, and the picture. */
export function modPreviewResult(
  { view, steps = [] }: ModPreviewInput,
  result: ModPreviewResult,
): CallToolResult {
  const { surface, theme, language, tree, stopped, settled, problems, asked, picture } = result;
  const notes = [
    ...(stopped ? [`Stopped at step ${stopped.step} of ${steps.length}: ${stopped.message}`] : []),
    ...(settled ? [] : ["The view was still loading or changing when its time was up."]),
    ...(picture && picture.fullHeight > picture.height
      ? [`The picture shows the top ${picture.height} of ${picture.fullHeight} pixels.`]
      : []),
    ...(tree && !picture ? ["The picture could not be drawn."] : []),
  ];
  const text = [
    `View "${view}" in ${surface}, ${theme}, ${language}${picture ? `, ${picture.width} pixels wide` : ""}.`,
    ...section("Notes", notes),
    ...section(
      "Problems",
      problems.map(({ path, message }) => `${path}: ${message}`),
    ),
    ...section(
      "The view asked Nodex to do this, which a preview only writes down",
      asked.map(({ name, input }) => `${name} ${clip(JSON.stringify(input))}`),
    ),
    tree === null
      ? "The view drew nothing."
      : `Outline\n${tree.length > 0 ? outlineModUi(tree) : "(empty)"}`,
  ].join("\n\n");
  return {
    ...(tree === null && { isError: true }),
    content: [
      { type: "text", text },
      ...(picture
        ? [
            {
              type: "image" as const,
              data: Buffer.from(picture.png).toString("base64"),
              mimeType: "image/png",
            },
          ]
        : []),
    ],
  };
}
