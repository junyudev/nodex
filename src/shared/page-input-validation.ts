import { parsePageAssignee, parsePageWork } from "./work-graph";
import type { PageInput, Estimate } from "./types";
import { isPriority } from "./priority";
import { parseDataSourceOptionId } from "./database-identities";
import {
  MAX_PAGE_DESCRIPTION_LENGTH,
  MAX_PAGE_TAG_COUNT,
  MAX_PAGE_TITLE_LENGTH,
} from "./page-limits";

const ESTIMATE_VALUES: Estimate[] = ["xs", "s", "m", "l", "xl"];

const RUN_IN_TARGET_VALUES: Array<NonNullable<PageInput["runInTarget"]>> = [
  "localProject",
  "newWorktree",
  "cloud",
];

export function assertValidPageInput(input: Partial<PageInput>, mode: "create" | "update"): void {
  if (mode === "create") {
    if (typeof input.title !== "string") {
      throw new Error("Page title is required");
    }
    if (input.title.trim().length === 0) {
      throw new Error("Page title cannot be empty");
    }
  }

  assertOptionalString("title", input.title, MAX_PAGE_TITLE_LENGTH);
  if (typeof input.title === "string" && input.title.trim().length === 0) {
    throw new Error("Page title cannot be empty");
  }

  assertOptionalString("description", input.description, MAX_PAGE_DESCRIPTION_LENGTH);
  assertOptionalPriority(input.priority);
  assertOptionalEstimate(input.estimate);
  assertOptionalTags(input.tags);
  assertOptionalDueDate(input.dueDate);
  if (input.assignee !== undefined) parsePageAssignee(input.assignee);
  if (input.pageWork !== undefined && !parsePageWork(input.pageWork))
    throw new TypeError("Page work requires an Owner");
  assertOptionalRunInTarget(input.runInTarget);
  assertOptionalRunInLocalPath(input.runInLocalPath);
  assertOptionalRunInBaseBranch(input.runInBaseBranch);
  assertOptionalRunInWorktreePath(input.runInWorktreePath);
  assertOptionalRunInEnvironmentPath(input.runInEnvironmentPath);
}

function assertOptionalString(fieldName: string, value: unknown, maxLength: number): void {
  if (value === undefined) return;
  if (typeof value !== "string") {
    throw new Error(`Invalid ${fieldName} value`);
  }
  if (value.length <= maxLength) return;

  throw new Error(`${fieldName} exceeds ${maxLength} characters`);
}

function assertOptionalPriority(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") {
    throw new Error("Invalid priority value");
  }
  if (isPriority(value)) return;

  throw new Error(`Invalid priority "${value}"`);
}

function assertOptionalEstimate(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") {
    throw new Error("Invalid estimate value");
  }
  if (ESTIMATE_VALUES.includes(value as Estimate)) return;

  throw new Error(`Invalid estimate "${value}"`);
}

function assertOptionalTags(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    throw new Error("Invalid tags value");
  }
  if (value.length > MAX_PAGE_TAG_COUNT) {
    throw new Error(`tags exceeds ${MAX_PAGE_TAG_COUNT} items`);
  }

  const optionIds = new Set<string>();
  for (const optionId of value) {
    let parsed: string;
    try {
      parsed = parseDataSourceOptionId({ propertyId: "tags", value: optionId });
    } catch {
      throw new Error("Invalid tag option identity");
    }
    if (optionIds.has(parsed)) {
      throw new Error("Duplicate tag option identities are not allowed");
    }
    optionIds.add(parsed);
  }
}

function assertOptionalDueDate(value: unknown): void {
  if (value === undefined || value === null) return;
  if (!(value instanceof Date)) {
    throw new Error("Invalid dueDate value");
  }
  if (!Number.isFinite(value.getTime())) {
    throw new Error("Invalid dueDate value");
  }
}

function assertOptionalRunInTarget(value: unknown): void {
  if (value === undefined) return;
  if (typeof value !== "string") {
    throw new Error("Invalid runInTarget value");
  }
  if (RUN_IN_TARGET_VALUES.includes(value as NonNullable<PageInput["runInTarget"]>)) return;
  throw new Error(`Invalid runInTarget "${value}"`);
}

function assertOptionalRunInLocalPath(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") {
    throw new Error("Invalid runInLocalPath value");
  }
}

function assertOptionalRunInBaseBranch(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") {
    throw new Error("Invalid runInBaseBranch value");
  }

  const normalized = value.trim();
  if (!normalized) return;
  if (normalized.startsWith("-")) {
    throw new Error("Invalid runInBaseBranch value");
  }
  if (/[~^:?*\[\]\\\s]/.test(normalized)) {
    throw new Error("Invalid runInBaseBranch value");
  }
}

function assertOptionalRunInWorktreePath(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") {
    throw new Error("Invalid runInWorktreePath value");
  }
}

function assertOptionalRunInEnvironmentPath(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") {
    throw new Error("Invalid runInEnvironmentPath value");
  }
}
