/** A task as a message shows it, the same while it is written as after it is sent. */
export const taskCheckboxClassName =
  "group/checkbox inline-block shrink-0 rounded-[2px] border-[1.5px] border-(--foreground-tertiary) aria-checked:border-transparent aria-checked:bg-(--color-background-primary-solid) aria-checked:text-(--color-text-primary-solid)";
export const taskCheckMark = {
  viewBox: "0 0 14 14",
  path: "M3 7.5L5.5 10L11 4",
  className: "hidden size-full group-aria-checked/checkbox:block",
};
export const finishedTaskClassName = "line-through opacity-60";
/** The same for an item that also holds the items under it, which are not finished with it. */
export const finishedItemClassName = "[&>p]:line-through [&>p]:opacity-60";
