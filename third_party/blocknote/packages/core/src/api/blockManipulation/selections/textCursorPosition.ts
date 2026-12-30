import type { Node } from "prosemirror-model";
import {
  NodeSelection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import type { TextCursorPosition } from "../../../editor/cursorPositionTypes.js";
import type {
  BlockIdentifier,
  BlockSchema,
  InlineContentSchema,
  StyleSchema,
} from "../../../schema/index.js";
import { UnreachableCaseError } from "../../../util/typescript.js";
import { insertBlocks } from "../commands/insertBlocks/insertBlocks.js";
import {
  getBlockInfo,
  getBlockInfoFromSelection,
  getNodeId,
} from "../../getBlockInfoFromPos.js";
import { nodeToBlock } from "../../nodeConversions/nodeToBlock.js";
import { getNodeById } from "../../nodeUtil.js";
import { getBlockNoteSchema, getPmSchema } from "../../pmUtil.js";

export function getTextCursorPosition<
  BSchema extends BlockSchema,
  I extends InlineContentSchema,
  S extends StyleSchema,
>(tr: Transaction): TextCursorPosition<BSchema, I, S> {
  const { bnBlock } = getBlockInfoFromSelection(tr);

  const resolvedPos = tr.doc.resolve(bnBlock.beforePos);
  // Gets previous blockContainer node at the same nesting level, if the current node isn't the first child.
  const prevNode = resolvedPos.nodeBefore;

  // Gets next blockContainer node at the same nesting level, if the current node isn't the last child.
  const nextNode = tr.doc.resolve(bnBlock.afterPos).nodeAfter;

  // Gets parent blockContainer node, if the current node is nested.
  let parentNode: Node | undefined = undefined;
  if (resolvedPos.depth > 1) {
    // for nodes nested in bnBlocks
    parentNode = resolvedPos.node();
    if (!parentNode.type.isInGroup("bnBlock")) {
      // for blockGroups, we need to go one level up
      parentNode = resolvedPos.node(resolvedPos.depth - 1);
    }
  }

  return {
    block: nodeToBlock(bnBlock.node, tr.doc),
    prevBlock: prevNode === null ? undefined : nodeToBlock(prevNode, tr.doc),
    nextBlock: nextNode === null ? undefined : nodeToBlock(nextNode, tr.doc),
    parentBlock:
      parentNode === undefined ? undefined : nodeToBlock(parentNode, tr.doc),
  };
}

/** Whether a Block is a blank line: an empty paragraph without children. */
function isBlankLineBlock(node: Node | null): boolean {
  return (
    node?.type.name === "blockContainer" &&
    node.childCount === 1 &&
    node.firstChild?.type.name === "paragraph" &&
    node.firstChild.content.size === 0
  );
}

/**
 * Continues writing on the line below a Block, at the Block's own level. A
 * blank line already there takes the caret; otherwise a new paragraph opens
 * directly after the Block. Typing that creates a Block without inline
 * content, such as a divider, lands here because that Block cannot hold the
 * caret itself.
 */
export function setTextCursorAfterBlock(
  tr: Transaction,
  targetBlock: BlockIdentifier,
) {
  const id = typeof targetBlock === "string" ? targetBlock : targetBlock.id;
  const posInfo = getNodeById(id, tr.doc);
  if (!posInfo) {
    throw new Error(`Block with ID ${id} not found`);
  }

  const afterPos = posInfo.posBeforeNode + posInfo.node.nodeSize;
  if (!isBlankLineBlock(tr.doc.resolve(afterPos).nodeAfter)) {
    insertBlocks(tr, [{ type: "paragraph" }], id, "after");
  }
  // blockContainer opens, then its paragraph opens: the caret sits inside both.
  tr.setSelection(TextSelection.create(tr.doc, afterPos + 2));
}

export function setTextCursorPosition(
  tr: Transaction,
  targetBlock: BlockIdentifier,
  placement: "start" | "end" = "start",
) {
  const id = typeof targetBlock === "string" ? targetBlock : targetBlock.id;
  const pmSchema = getPmSchema(tr.doc);
  const schema = getBlockNoteSchema(pmSchema);

  const posInfo = getNodeById(id, tr.doc);
  if (!posInfo) {
    throw new Error(`Block with ID ${id} not found`);
  }

  const info = getBlockInfo(posInfo);

  const contentType: "none" | "inline" | "table" | "plain" =
    schema.blockSchema[info.blockNoteType]!.content;

  if (info.isBlockContainer) {
    const blockContent = info.blockContent;
    if (contentType === "none") {
      tr.setSelection(NodeSelection.create(tr.doc, blockContent.beforePos));
      return;
    }

    if (contentType === "inline" || contentType === "plain") {
      if (placement === "start") {
        tr.setSelection(
          TextSelection.create(tr.doc, blockContent.beforePos + 1),
        );
      } else {
        tr.setSelection(
          TextSelection.create(tr.doc, blockContent.afterPos - 1),
        );
      }
    } else if (contentType === "table") {
      if (placement === "start") {
        // Need to offset the position as we have to get through the `tableRow`
        // and `tableCell` nodes to get to the `tableParagraph` node we want to
        // set the selection in.
        tr.setSelection(
          TextSelection.create(tr.doc, blockContent.beforePos + 4),
        );
      } else {
        tr.setSelection(
          TextSelection.create(tr.doc, blockContent.afterPos - 4),
        );
      }
    } else {
      throw new UnreachableCaseError(contentType);
    }
  } else {
    const child =
      placement === "start"
        ? info.childContainer.node.firstChild!
        : info.childContainer.node.lastChild!;

    setTextCursorPosition(tr, getNodeId(child, tr.doc), placement);
  }
}

/**
 * Takes a selection that begins or ends in a Block's children to the end of
 * the Block's own text. Whoever hides the children calls this: nobody can see
 * a caret that stays there, nor what the next key changes around it.
 */
export function moveSelectionOutOfChildren(
  tr: Transaction,
  targetBlock: BlockIdentifier,
) {
  const id = typeof targetBlock === "string" ? targetBlock : targetBlock.id;
  const posInfo = getNodeById(id, tr.doc);
  const children = posInfo && getBlockInfo(posInfo).childContainer;
  if (!children) return;

  const isInside = (pos: number) =>
    pos > children.beforePos && pos < children.afterPos;
  if (isInside(tr.selection.anchor) || isInside(tr.selection.head)) {
    setTextCursorPosition(tr, id, "end");
  }
}
