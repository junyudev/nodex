import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView, NodeView } from "@tiptap/pm/view";
import { getIntl, subscribeAppLocale } from "@/lib/i18n";
import { finishedItemClassName, taskCheckboxClassName, taskCheckMark } from "@/lib/task-checkbox";
import { togglePromptTask } from "./composer-prompt-editing";

const SVG = "http://www.w3.org/2000/svg";

function createCheckbox(document: Document): HTMLElement {
  const checkbox = document.createElement("span");
  checkbox.role = "checkbox";
  checkbox.contentEditable = "false";
  checkbox.className = `cursor-interaction absolute top-[calc((1lh-0.875rem)/2)] -left-5 size-3.5 ${taskCheckboxClassName}`;
  const mark = document.createElementNS(SVG, "svg");
  mark.setAttribute("viewBox", taskCheckMark.viewBox);
  mark.setAttribute("fill", "none");
  mark.setAttribute("class", taskCheckMark.className);
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", taskCheckMark.path);
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  mark.append(path);
  checkbox.append(mark);
  return checkbox;
}

/** A list item. A task has a checkbox where another item has its marker. */
export function createPromptItemNodeView(
  node: ProseMirrorNode,
  view: EditorView,
  getPosition: () => number | undefined,
): NodeView {
  const { ownerDocument: document } = view.dom;
  const dom = document.createElement("li");
  if (node.attrs.checked === null) return { dom, contentDOM: dom };

  dom.className = "relative list-none";
  const checkbox = createCheckbox(document);
  const content = document.createElement("div");
  dom.append(checkbox, content);
  const show = (checked: boolean) => {
    checkbox.ariaChecked = String(checked);
    dom.dataset.task = checked ? "done" : "";
    // Only its own words are finished, not the items under it.
    content.className = checked ? finishedItemClassName : "";
  };
  show(node.attrs.checked === true);
  const updateLabel = () => {
    checkbox.ariaLabel = getIntl().formatMessage({
      id: "conversation.composerPromptItemView.done",
      defaultMessage: "Done",
    });
  };
  updateLabel();
  checkbox.addEventListener("mousedown", (event) => event.preventDefault());
  checkbox.addEventListener("click", () => {
    const position = getPosition();
    if (position !== undefined) togglePromptTask(view, position);
  });
  return {
    dom,
    contentDOM: content,
    update(next) {
      if (next.type !== node.type || next.attrs.checked === null) return false;
      show(next.attrs.checked === true);
      return true;
    },
    stopEvent: (event) => checkbox.contains(event.target as Node),
    ignoreMutation: (mutation) =>
      mutation.type !== "selection" && !content.contains(mutation.target),
    destroy: subscribeAppLocale(updateLabel),
  };
}
