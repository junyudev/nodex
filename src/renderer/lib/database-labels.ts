import {
  isBuiltInDataSourcePropertyId,
  type BuiltInDataSourcePropertyId,
} from "../../shared/database-identities";
import { defineMessages, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import { isPriority } from "../../shared/priority";
import {
  DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES,
  isWorkflowStatus,
} from "../../shared/workflow-status";
import { PRIORITY_LABEL_MESSAGES } from "./priority-presentation";

const properties = defineMessages({
  status: { id: "database.defaults.status", defaultMessage: "Status" },
  priority: { id: "database.defaults.priority", defaultMessage: "Priority" },
  estimate: { id: "database.defaults.estimate", defaultMessage: "Estimate" },
  tags: { id: "database.defaults.tags", defaultMessage: "Tags" },
  due_date: { id: "database.defaults.dueDate", defaultMessage: "Due date" },
  scheduled_start: { id: "database.defaults.scheduledStart", defaultMessage: "Scheduled start" },
  scheduled_end: { id: "database.defaults.scheduledEnd", defaultMessage: "Scheduled end" },
  task_parent: { id: "database.defaults.taskParent", defaultMessage: "Part of" },
  blocked_by: { id: "database.defaults.blockedBy", defaultMessage: "Waits for" },
  assignee: { id: "database.defaults.assignee", defaultMessage: "Assignee" },
  owner: { id: "database.defaults.owner", defaultMessage: "Owner" },
} satisfies Record<BuiltInDataSourcePropertyId, MessageDescriptor>);
const views = defineMessages({
  board: { id: "database.defaults.board", defaultMessage: "Board" },
  list: { id: "database.defaults.list", defaultMessage: "List" },
});

type Property = { readonly propertyId: string; readonly name: string };
type Option = { readonly id: string; readonly name: string };

// Reserved identities scope the defaults. An exact canonical name opts back into
// localization. Keep the stored name for mutations, exports and English search.
function display(name: string, message: MessageDescriptor | undefined, intl: IntlShape) {
  return message && name === message.defaultMessage ? intl.formatMessage(message) : name;
}

export function propertyLabel(property: Property, intl: IntlShape) {
  const id = property.propertyId;
  return display(
    property.name,
    isBuiltInDataSourcePropertyId(id) ? properties[id] : undefined,
    intl,
  );
}

export function selectedPropertyLabel(
  properties: readonly Property[],
  id: string | undefined,
  intl: IntlShape,
) {
  const found = properties.find((property) => property.propertyId === id);
  return found ? propertyLabel(found, intl) : undefined;
}

export function propertySearchText(property: Property, intl: IntlShape) {
  const label = propertyLabel(property, intl);
  return label === property.name ? label : label + " " + property.name;
}

export function optionLabel(propertyId: string, option: Option, intl: IntlShape) {
  if (propertyId === "status" && isWorkflowStatus(option.id))
    return display(option.name, DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES[option.id], intl);
  if (propertyId === "priority" && isPriority(option.id))
    return display(option.name, PRIORITY_LABEL_MESSAGES[option.id], intl);
  return option.name;
}

export function displayOptions<T extends Option>(
  propertyId: string,
  options: readonly T[],
  intl: IntlShape,
) {
  return options.map((option) => {
    const name = optionLabel(propertyId, option, intl);
    return name === option.name ? option : { ...option, name, canonicalName: option.name };
  });
}

export function viewLabel(
  view: { readonly name: string; readonly layout: string } & (
    | { readonly isDefault: boolean }
    | { readonly isPrimary: boolean }
  ),
  intl: IntlShape,
) {
  const primary = "isDefault" in view ? view.isDefault : view.isPrimary;
  if (!primary || (view.layout !== "board" && view.layout !== "list")) return view.name;
  return display(view.name, views[view.layout], intl);
}
