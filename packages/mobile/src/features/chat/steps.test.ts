import type { StepAction } from "@nodex/mobile-protocol";
import { describe, expect, it } from "vitest";

import {
  commandParts,
  diffRuns,
  formatDuration,
  stepOutcome,
  workSummary,
  type Step,
} from "./steps";

const step = (
  category: Step["category"],
  title: string,
  action?: StepAction,
  rest: Partial<Step> = {},
): Step => ({
  kind: "activity",
  id: title,
  at: "2026-12-23T00:00:00.000Z",
  category,
  title,
  detail: null,
  status: "done",
  output: null,
  outputTruncated: false,
  images: [],
  unavailableImages: [],
  ...(action ? { action } : {}),
  ...rest,
});

const file = (path: string, additions: number | null = 1, deletions: number | null = 0) => ({
  path,
  previousPath: null,
  change: "edit" as const,
  additions,
  deletions,
  diff: null,
});
const command = (line: string, exitCode: number | null = 0): StepAction => ({
  type: "command",
  line,
  exitCode,
});
const tool = (rest: Partial<Extract<StepAction, { type: "tool" }>>): StepAction => ({
  type: "tool",
  source: null,
  subject: null,
  repeat: null,
  ...rest,
});

describe("workSummary", () => {
  it("says each kind of work once, in one order whatever happened first", () => {
    expect(
      workSummary([
        step("command", "Ran ls", command("ls")),
        step("command", "Read a.ts", { type: "explore", subjects: ["read"] }),
        step("file", "Edited a.ts", { type: "edit", files: [file("a.ts")], lines: null }),
        step("file", "Edited a.ts", { type: "edit", files: [file("a.ts")], lines: null }),
        step("command", "Ran pwd", command("pwd")),
        step("tool", "Linear · List issues", tool({ source: "Linear" })),
        step("tool", "GitHub · Get PR", tool({ source: "GitHub" })),
        step("web", "Searched the web for x"),
      ]),
    ).toBe("Used Linear and GitHub, edited a file, read files, ran commands, searched the web");
  });

  it("counts repeated Nodex calls, and names one by itself", () => {
    const read = (title: string, status: Step["status"] = "done") =>
      step("tool", title, tool({ subject: "page", repeat: "Read {count} pages" }), { status });
    expect(workSummary([read("Read “Plan”"), read("Read “Notes”")])).toBe("Read 2 pages");
    expect(workSummary([read("Read “Plan”"), step("command", "Ran ls", command("ls"))])).toBe(
      "Ran a command, read “Plan”",
    );
    // A failed read is not one more page read.
    expect(workSummary([read("Read “Plan”"), read("Couldn't read page", "failed")])).toBe(
      "Read “Plan”, couldn't read page",
    );
  });

  it("tells a loaded Skill from the files a command read", () => {
    const explore = (...subjects: Extract<StepAction, { type: "explore" }>["subjects"]) =>
      step("command", subjects.join(), { type: "explore", subjects });
    expect(workSummary([explore("skill")])).toBe("Loaded a Skill");
    expect(workSummary([explore("skill", "read"), explore("search")])).toBe(
      "Loaded a Skill, read files",
    );
  });

  it("reads steps from a host that does not say what they did", () => {
    expect(
      workSummary([
        step("command", "Run command"),
        step("file", "Edit files"),
        step("plan", "Plan"),
        step("tool", "Read page"),
      ]),
    ).toBe("Edited a file, ran a command, read page, updated the steps");
    expect(workSummary([step("other", "Activity")])).toBe("Worked");
  });

  it("counts inspections as viewed images even when a picture is unavailable", () => {
    const viewed = step("image", "Viewed chart.png", undefined, {
      imageAction: "view",
      unavailableImages: [{ name: "chart.png", reason: "Its original file is missing." }],
    });
    const generated = step("image", "Generated image", undefined, { imageAction: "generate" });
    expect(workSummary([viewed, viewed, generated])).toBe("Viewed images, generated an image");
  });
});

it("finds the command inside its sentence", () => {
  expect(commandParts(step("command", "Ran npm test", command("npm test")))).toEqual([
    "Ran ",
    "npm test",
    "",
  ]);
  expect(commandParts(step("command", "Command failed (npm t)", command("npm t", 1)))).toEqual([
    "Command failed (",
    "npm t",
    ")",
  ]);
  expect(commandParts(step("command", "Run command"))).toBeNull();
});

it("says how a step ended", () => {
  const ran = (status: Step["status"], exitCode: number | null, title = "Ran x") =>
    stepOutcome(step("command", title, command("x", exitCode), { status }));
  expect(ran("done", 0)).toBe("Success");
  expect(ran("done", null)).toBeNull();
  expect(ran("failed", 2)).toBe("Exit code 2");
  expect(ran("failed", null)).toBe("Failed");
  expect(ran("declined", null, "Stopped x")).toBe("Stopped");
});

it.each([
  [null, null],
  [400, null],
  [12_400, "12s"],
  [60_000, "1m"],
  [185_000, "3m 5s"],
  [3_840_000, "1h 4m"],
])("reads %s ms as %s", (milliseconds, expected) => {
  expect(formatDuration(milliseconds)).toBe(expected);
});

describe("diffRuns", () => {
  const diff = [
    "@@ -1,3 +1,4 @@",
    " a",
    "-b",
    "+c",
    "+d",
    "@@ -20 +21,2 @@ function x()",
    " e",
    "+@@ not a hunk",
    "\\ No newline at end of file",
  ].join("\n");

  it("joins like lines and marks where the file continues", () => {
    expect(diffRuns(diff, 100)).toEqual({
      hiddenLines: 0,
      runs: [
        { kind: "context", text: " a" },
        { kind: "removed", text: "-b" },
        { kind: "added", text: "+c\n+d" },
        { kind: "gap", text: "Line 21" },
        { kind: "context", text: " e" },
        { kind: "added", text: "+@@ not a hunk" },
      ],
    });
  });

  it("holds back the lines past its limit", () => {
    const { runs, hiddenLines } = diffRuns(diff, 3);
    expect(runs.map(({ text }) => text)).toEqual([" a", "-b"]);
    expect(hiddenLines).toBe(5);
  });
});
