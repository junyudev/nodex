import {
  Plugin,
  PluginKey,
  type Selection,
  TextSelection,
} from "prosemirror-state";

import { getNearestBlockPos } from "../../api/getBlockInfoFromPos.js";
import {
  createExtension,
  createStore,
} from "../../editor/BlockNoteExtension.js";

/** The Blocks in which a selection that is not empty begins and ends. */
const outerBlockIds = ({ $from, from, to }: Selection) =>
  [from, to - 1]
    .map((pos) => getNearestBlockPos($from.doc, pos).node.attrs.id)
    .join();

export const FormattingToolbarExtension = createExtension(({ editor }) => {
  const store = createStore(false);
  // Selection presentation becomes eligible only after its pointer or drag
  // gesture settles.
  let gesturePhase: "idle" | "selecting" | "dragging" = "idle";

  const shouldShow = () => {
    return editor.transact((tr) => {
      // Don't show if the selection is empty, or is a text selection with no
      // text.
      if (tr.selection.empty) {
        return false;
      }

      // Don't show if the selection is a text selection but contains no text.
      if (
        tr.selection instanceof TextSelection &&
        tr.doc.textBetween(tr.selection.from, tr.selection.to).length === 0
      ) {
        return false;
      }

      // Searches the content of the selection to see if it spans a node with
      // `"plain"` content (mapped to a `"text*"` node spec), i.e. plain,
      // unformattable text such as a code block. Blocks without inline content
      // but that aren't plain (e.g. images) should still show the toolbar.
      let spansPlainContent = false;
      tr.selection.content().content.descendants((node) => {
        if (node.type.spec.content === "text*") {
          spansPlainContent = true;
        }
        return !spansPlainContent; // keep descending until we find plain content
      });

      // Don't show if the selection spans plain content.
      if (spansPlainContent) {
        return false;
      }

      // Show toolbar otherwise.
      return true;
    });
  };

  return {
    key: "formattingToolbar",
    store,
    prosemirrorPlugins: [
      new Plugin({
        key: new PluginKey("FormattingToolbarPlugin"),
        view: () => ({
          // Selecting opens the toolbar. An edit can only close it, whoever
          // makes it: the selection may be one the person has left behind, or
          // have come to rest on a Block they never chose.
          update({ state: { doc, selection } }, previous) {
            if (gesturePhase !== "idle") return;
            if (doc !== previous.doc) {
              store.setState(
                store.state &&
                  shouldShow() &&
                  outerBlockIds(selection) === outerBlockIds(previous.selection),
              );
            } else if (!selection.eq(previous.selection)) {
              store.setState(shouldShow());
            }
          },
        }),
      }),
    ],
    mount({ dom, root, signal }) {
      const ownerDocument = dom.ownerDocument;

      const settleGesture = (selects = true) => {
        gesturePhase = "idle";
        store.setState(selects && editor.isFocused() && shouldShow());
      };

      dom.addEventListener(
        "pointerdown",
        (event) => {
          if (editor.getInteractionOwnership(event) === "other") {
            gesturePhase = "idle";
            store.setState(false);
            return;
          }
          gesturePhase = "selecting";
          store.setState(false);
        },
        { signal },
      );
      ownerDocument.addEventListener(
        "pointerup",
        (event) => {
          if (gesturePhase !== "selecting") return;
          if (editor.getInteractionOwnership(event) === "other") {
            gesturePhase = "idle";
            store.setState(false);
            return;
          }
          settleGesture();
        },
        { signal, capture: true },
      );
      ownerDocument.addEventListener(
        "pointercancel",
        (event) => {
          if (gesturePhase !== "selecting") return;
          if (editor.getInteractionOwnership(event) === "other") {
            gesturePhase = "idle";
            store.setState(false);
            return;
          }
          settleGesture();
        },
        { signal, capture: true },
      );

      // Captured, so that what a drag selects as it begins opens nothing.
      root.addEventListener(
        "dragstart",
        (event) => {
          const ownership = editor.getInteractionOwnership(event);
          if (ownership === "none") return;
          gesturePhase = ownership === "self" ? "dragging" : "idle";
          store.setState(false);
        },
        { signal, capture: true },
      );

      ownerDocument.addEventListener(
        "dragend",
        (event) => {
          if (gesturePhase !== "dragging") return;
          // The drag handle takes hold of Blocks to move them, not to format
          // them.
          settleGesture(dom.contains(event.target as Node));
        },
        { signal },
      );

      root.addEventListener(
        "focusin",
        (event) => {
          if (editor.getInteractionOwnership(event) !== "other") return;
          gesturePhase = "idle";
          store.setState(false);
        },
        { signal, capture: true },
      );

      const editorWindow = ownerDocument.defaultView;
      editorWindow?.addEventListener(
        "blur",
        () => {
          gesturePhase = "idle";
          store.setState(false);
        },
        { signal },
      );

      signal.addEventListener("abort", () => {
        gesturePhase = "idle";
        store.setState(false);
      });
    },
  } as const;
});
