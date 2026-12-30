import type { SVGProps } from "react";
import { cn } from "@/lib/utils";
import {
  CHAT_BUBBLE_PATH,
  FOLDER_PATH,
  GLOBE_OUTLINE_PATH,
  PLUGINS_OUTLINE_PATH,
  SITES_PROJECT_PATHS,
  SPARKLES_PATHS,
  TEXT_PAGE_PATHS,
} from "../../../../shared/icon-geometry";

/*
 * What a mention of each kind shows when it brings no picture. A menu draws these with React and
 * a message editor builds its own DOM, so each glyph is data with a drawing for either.
 */

export interface MentionGlyph {
  readonly grid: number;
  readonly className: string;
  readonly shapes: readonly (Pick<
    SVGProps<SVGPathElement>,
    "fill" | "stroke" | "strokeWidth" | "fillRule" | "clipRule"
  > & { readonly d: string })[];
}

const filled = (shapes: MentionGlyph["shapes"]): MentionGlyph["shapes"] =>
  shapes.map((shape) => ({ fill: "currentColor", ...shape }));

export const MENTION_GLYPHS = {
  page: {
    grid: 20,
    className: "size-4",
    shapes: filled(TEXT_PAGE_PATHS),
  },
  folder: {
    grid: 16,
    className: "size-4",
    shapes: filled([{ d: FOLDER_PATH, fillRule: "evenodd", clipRule: "evenodd" }]),
  },
  chat: {
    grid: 16,
    className: "size-4",
    shapes: filled([{ d: CHAT_BUBBLE_PATH }]),
  },
  site: { grid: 24, className: "size-4", shapes: SITES_PROJECT_PATHS },
  // These reach the edges of their grid, so they take less room to look the same size.
  skill: {
    grid: 16,
    className: "size-3.5",
    shapes: filled(SPARKLES_PATHS),
  },
  plugin: {
    grid: 20,
    className: "size-3.5",
    shapes: [{ d: PLUGINS_OUTLINE_PATH, stroke: "currentColor", strokeWidth: 1.2 }],
  },
  browser: {
    grid: 20,
    className: "size-3.5",
    shapes: filled([{ d: GLOBE_OUTLINE_PATH, fillRule: "evenodd", clipRule: "evenodd" }]),
  },
} as const satisfies Record<string, MentionGlyph>;

export function MentionGlyphIcon({ glyph }: { readonly glyph: MentionGlyph }) {
  return (
    <svg viewBox={`0 0 ${glyph.grid} ${glyph.grid}`} fill="none" className={glyph.className}>
      {glyph.shapes.map((shape) => (
        <path key={shape.d} {...shape} />
      ))}
    </svg>
  );
}

const SVG = "http://www.w3.org/2000/svg";

export function createMentionGlyph(
  { grid, className, shapes }: MentionGlyph,
  theme = "",
): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${grid} ${grid}`);
  svg.setAttribute("fill", "none");
  svg.setAttribute("class", cn(className, theme));
  for (const shape of shapes) {
    const path = document.createElementNS(SVG, "path");
    for (const [name, value] of Object.entries(shape))
      path.setAttribute(
        name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`),
        String(value),
      );
    svg.append(path);
  }
  return svg;
}
