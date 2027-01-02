import type { Token, Tokens } from "marked";
import {
  readConversationPathLinks,
  readConversationWindowsDestination,
} from "../../../shared/conversation-path-links";
import { replyHtmlFile } from "../../../shared/reply-html";
import { readConversationFileCitation } from "./conversation-markdown-targets";
import {
  conversationMediaFilename,
  namesConversationDocument,
} from "../content-image/media-target";
type FileCitationToken = Tokens.Generic & {
  type: "codexDirective";
  name: "codex-file-citation";
  attributes: Record<string, string>;
  block: false;
  text: string;
  tokens: Token[];
};

const rawText = (raw: string): Tokens.Text => ({ type: "text", raw, text: raw });

function recoverText(token: Tokens.Text): Token[] {
  const links = readConversationPathLinks(token.raw);
  if (links.length === 0) return [token];
  let cursor = 0;
  const recovered: Token[] = [];
  for (const { embed, label, href, start, end } of links) {
    if (start > cursor) recovered.push(rawText(token.raw.slice(cursor, start)));
    const raw = token.raw.slice(start, end);
    recovered.push(
      embed
        ? { type: "image", raw, href, title: null, text: label }
        : { type: "link", raw, href, title: null, text: label, tokens: [rawText(label)] },
    );
    cursor = end;
  }
  if (cursor < token.raw.length) recovered.push(rawText(token.raw.slice(cursor)));
  return recovered;
}

const markdownLink = (token: Token, href: string, label: string): void => {
  Object.assign(token, { type: "link", href, text: label, tokens: [rawText(label)] });
};

/** An HTML view standing on its own, as the reply's explicit marker for one reads. */
function htmlView(token: Token): Token | null {
  const file = token.type === "image" ? replyHtmlFile(token.href) : null;
  if (!file) return null;
  const title = token.type === "image" ? token.text.trim() : "";
  return {
    type: "codexDirective",
    raw: token.raw,
    name: "codex-inline-vis",
    attributes: { path: file, ...(title ? { title } : {}) },
    block: true,
    text: "",
    tokens: [],
  };
}

const isBlank = (token: Token) =>
  token.type === "br" || (token.type === "text" && !token.tokens?.length && !token.text.trim());

/** A paragraph around the HTML views it shows: the words before and after each keep their own. */
function splitAtHtmlViews(block: Token & { tokens: Token[] }): Token[] {
  const blocks: Token[] = [];
  let run: Token[] = [];
  const settle = () => {
    while (run[0] && isBlank(run[0])) run.shift();
    while (run.length > 0 && isBlank(run.at(-1)!)) run.pop();
    const raw = run.map((token) => token.raw).join("");
    if (run.length > 0) blocks.push({ ...block, raw, text: raw, tokens: run } as Token);
    run = [];
  };
  for (const child of block.tokens) {
    const view = htmlView(child);
    if (!view) {
      run.push(child);
      continue;
    }
    settle();
    blocks.push(view);
  }
  if (blocks.length === 0) return [block];
  settle();
  return blocks;
}

/** Any other document written with image syntax is a link labelled by its alt text or its name. */
function linkDocumentEmbeds(tokens: readonly Token[]): void {
  for (const token of tokens) {
    if (token.type === "image" && namesConversationDocument(token.href))
      markdownLink(token, token.href, token.text.trim() || conversationMediaFilename(token.href));
    else if ("tokens" in token && token.tokens) linkDocumentEmbeds(token.tokens);
  }
}

/**
 * Places the documents a reply names with image syntax. An HTML file shows in place, between the
 * words around it. A file nothing can show in place, such as a PDF, and an HTML file inside a
 * table, heading or phrase is a link that opens like any file link.
 */
export function placeConversationDocuments(tokens: Token[]): void {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.type === "table") {
      for (const cell of tableCells(token)) linkDocumentEmbeds(cell.tokens);
      continue;
    }
    if (token.type === "list") {
      for (const item of (token as Tokens.List).items) placeConversationDocuments(item.tokens);
      continue;
    }
    if (!("tokens" in token) || !token.tokens) continue;
    if (token.type !== "paragraph" && token.type !== "text") {
      if (token.type === "heading") linkDocumentEmbeds(token.tokens);
      else placeConversationDocuments(token.tokens);
      continue;
    }
    const placed = splitAtHtmlViews(token as Token & { tokens: Token[] });
    for (const block of placed) if (block.type !== "codexDirective") linkDocumentEmbeds([block]);
    tokens.splice(index, 1, ...placed);
    index += placed.length - 1;
  }
}

/** Mutable lexer tokens are normalized once before entering the immutable document cache. */
export function normalizeConversationTargetTokens(tokens: Token[]): void {
  for (const token of tokens) {
    if (token.type === "link" || token.type === "image")
      token.href = readConversationWindowsDestination(token.raw) ?? token.href;
    for (const parent of token.type === "list" ? (token as Tokens.List).items : tableCells(token))
      normalizeChildren(parent);
    normalizeChildren(token);
  }
}

const tableCells = (token: Token): readonly Tokens.TableCell[] =>
  token.type === "table"
    ? [(token as Tokens.Table).header, ...(token as Tokens.Table).rows].flat()
    : [];

function normalizeChildren(parent: object): void {
  if (!("tokens" in parent) || !Array.isArray(parent.tokens)) return;
  const children = (parent.tokens as Token[]).flatMap((child) =>
    child.type === "text" && !child.tokens ? recoverText(child as Tokens.Text) : [child],
  );
  parent.tokens = children;
  normalizeConversationTargetTokens(children);
}

export function tokenizeConversationFileCitation(source: string): FileCitationToken | undefined {
  const citation = readConversationFileCitation(source);
  if (!citation) return undefined;
  const range = /†L(\d+)(?:-L(\d+))?】$/u.exec(citation.raw)!;
  return {
    type: "codexDirective",
    raw: citation.raw,
    name: "codex-file-citation",
    block: false,
    text: "",
    tokens: [],
    attributes: {
      path: citation.reference.path,
      line_range_start: range[1]!,
      ...(range[2] === undefined ? {} : { line_range_end: range[2] }),
    },
  };
}
