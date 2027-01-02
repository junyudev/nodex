import type { ReactNode } from "react";
import type { Components } from "streamdown";
import { modUiText, type ModUiNode } from "../../../../shared/mods/ui/tree";
import { MARKDOWN_CONTENT_CLASS_NAME } from "@/components/shared/inline-markdown-code";
import { Photo16Glyph } from "@/components/shared/icons/outline-glyphs";
import { NodexTooltip } from "@/components/ui/tooltip";
import MarkdownDocumentSurface from "@/features/local-conversation/view/shared/markdown/markdown-document-surface";
import { streamdownComponents } from "@/lib/streamdown";
import { useModUiHost } from "./mod-ui-context";

const OPENABLE = /^(?:https?|nodex|mailto):/iu;

function MarkdownLink({
  href,
  children,
}: {
  readonly href?: string;
  readonly children?: ReactNode;
}) {
  const { openLink } = useModUiHost();
  // A Mod cannot point a person at files on this computer.
  if (!href || !OPENABLE.test(href)) return <span>{children}</span>;
  return (
    <NodexTooltip tooltipContent={href}>
      <a
        href={href}
        className="text-token-text-link-foreground underline decoration-current/50 decoration-[0.5px]"
        onClick={(event) => {
          event.preventDefault();
          openLink(href);
        }}
        onAuxClick={(event) => event.preventDefault()}
      >
        {children}
      </a>
    </NodexTooltip>
  );
}

const components: Components = {
  ...streamdownComponents,
  a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  // The view has no network of its own, and an address in its text must not become one.
  img: ({ alt, src }) =>
    typeof src === "string" && src.startsWith("data:image/") ? (
      <img src={src} alt={alt ?? ""} draggable={false} className="my-2 max-w-full rounded-lg" />
    ) : (
      <span className="inline-flex items-center gap-1 text-(--color-text-tertiary)">
        <Photo16Glyph className="icon-xs" />
        {alt}
      </span>
    ),
};

/** A fence longer than any run of backticks in the code. */
function fenced(code: string, language: string) {
  const longest = Math.max(2, ...[...code.matchAll(/`+/gu)].map(([run]) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language.replaceAll(/[^\w+#.-]/gu, "")}\n${code}\n${fence}`;
}

/** Markdown as in a chat, without anything that could reach the network or the disk by itself. */
export default function ModUiMarkdown({
  node,
  code,
}: {
  readonly node: ModUiNode;
  /** Set for a block of code: its language, or an empty string. */
  readonly code?: string;
}) {
  const text = modUiText(node.children);
  return (
    <div className="min-w-0">
      <MarkdownDocumentSurface
        source={code === undefined ? text : fenced(text, code)}
        streaming={false}
        animate={false}
        adaptive={false}
        preserveLineBreaks={false}
        visualizations={false}
        fileMedia={false}
        components={components}
        className={`[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 ${MARKDOWN_CONTENT_CLASS_NAME}`}
      />
    </div>
  );
}
