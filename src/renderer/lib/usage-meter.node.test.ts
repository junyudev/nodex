import { describe, expect, test } from "vite-plus/test";
import { USAGE_READING_STALE_AFTER_MS } from "@nodex/mobile-protocol";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import type { SubscriptionUsageSnapshot } from "../../shared/agent-runtime-api";
import type { CodexAccountSnapshot } from "./types";
import {
  subscriptionUsageAccounts,
  subscriptionUsagePlaceholder,
  codexUsageReading,
  describeUsageMeter,
  describeUsageMeterLabel,
  describeUsageProvenance,
  describeUsageRing,
  formatUsageCredits,
  formatRateLimitResetLabel,
  formatRateLimitWindowLabel,
  formatUsageAge,
  formatUsageCountdown,
  formatUsagePlan,
  formatChatGptPlan,
  getRemainingRateLimitPercent,
  isUsageWindowAwaited,
  resolveUsageSeverity,
  runtimeUsageReading,
  usageEvenPacePercent,
  usageRingArc,
  type UsageReading,
} from "./usage-meter";

type RuntimeProvider = AgentRuntimeOperations["providers.read"]["output"][number];

const HOUR = 60 * 60_000;
const NOW = new Date(2027, 4, 12, 9, 0).getTime();

test.each([
  ["sci", "ChatGPT Academic Researchers"],
  ["sci_plus", "ChatGPT Academic Researchers Plus"],
])("names the academic research plan %s", (plan, expected) => {
  expect(formatChatGptPlan(plan)).toBe(expected);
});

const reading = (overrides: Partial<UsageReading> = {}): UsageReading => ({
  provider: "claude",
  key: "claude:dev@example.com|",
  title: "Claude",
  account: "dev@example.com",
  plan: "Claude Max",
  metered: true,
  windows: [
    {
      id: "five_hour",
      label: "5-hour",
      usedPercent: 40,
      resetsAt: NOW + 2 * HOUR,
      durationMins: 300,
      scope: "account",
    },
    {
      id: "seven_day",
      label: "Weekly",
      usedPercent: 70,
      resetsAt: NOW + 72 * HOUR,
      durationMins: 7 * 24 * 60,
      scope: "account",
    },
  ],
  observedAt: NOW - 5 * 60_000,
  readFailed: false,
  credits: null,
  balance: null,
  ...overrides,
});

const read = (
  providers: readonly RuntimeProvider[],
  status: SubscriptionUsageSnapshot["status"] = "ready",
): SubscriptionUsageSnapshot => ({ status, providers, reason: null });
const claudeReadings = (providers: readonly RuntimeProvider[]) =>
  subscriptionUsageAccounts(read(providers)).map((account) => account.reading);

const claudeProvider = (overrides: Partial<RuntimeProvider> = {}): RuntimeProvider =>
  ({
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    status: "ready",
    checkedAt: new Date(NOW - HOUR).toISOString(),
    auth: { status: "authenticated", email: "dev@example.com", label: "Claude Max", type: "max" },
    usageLimits: {
      checkedAt: new Date(NOW - 10 * 60_000).toISOString(),
      windows: [
        {
          id: "seven_day_fable",
          kind: "weekly",
          label: "Weekly · Fable",
          usedPercent: 10,
          windowDurationMins: 7 * 24 * 60,
        },
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 66,
          resetsAt: new Date(NOW + HOUR).toISOString(),
          windowDurationMins: 300,
        },
      ],
    },
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  }) as RuntimeProvider;

describe("usage formatting", () => {
  test("names quota windows by their duration", () => {
    expect(formatRateLimitWindowLabel(300)).toBe("5-hour");
    expect(formatRateLimitWindowLabel(24 * 60)).toBe("Daily");
    expect(formatRateLimitWindowLabel(7 * 24 * 60)).toBe("Weekly");
    expect(formatRateLimitWindowLabel(14 * 24 * 60)).toBe("2-week");
    expect(formatRateLimitWindowLabel(30 * 24 * 60)).toBe("Monthly");
    expect(formatRateLimitWindowLabel(28 * 24 * 60)).toBe("Monthly");
    expect(formatRateLimitWindowLabel(90 * 24 * 60)).toBe("3-month");
    expect(formatRateLimitWindowLabel(0)).toBe(null);
  });

  test("names a reset moment only as precisely as it needs", () => {
    expect(formatRateLimitResetLabel(new Date(2027, 4, 12, 15, 40).getTime(), NOW, "en-US")).toBe(
      "3:40 PM",
    );
    expect(formatRateLimitResetLabel(new Date(2027, 4, 13, 8, 5).getTime(), NOW, "en-US")).toBe(
      "Thu 8:05 AM",
    );
    expect(formatRateLimitResetLabel(new Date(2027, 4, 25, 8, 5).getTime(), NOW, "en-US")).toBe(
      "May 25",
    );
    expect(formatRateLimitResetLabel(NOW - 1, NOW, "en-US")).toBe("now");
    expect(formatRateLimitResetLabel(undefined, NOW)).toBe(null);
  });

  test("states ages and countdowns at the precision a glance needs", () => {
    expect(formatUsageAge(NOW - 20_000, NOW)).toBe("just now");
    expect(formatUsageAge(NOW - 12 * 60_000, NOW)).toBe("12 min ago");
    expect(formatUsageAge(NOW - 3 * HOUR, NOW)).toBe("3 h ago");
    expect(formatUsageAge(NOW - 50 * HOUR, NOW)).toBe("2 days ago");
    expect(formatUsageCountdown(NOW + 41 * 60_000 + 1, NOW)).toBe("in 42 min");
    expect(formatUsageCountdown(NOW + 3 * HOUR, NOW)).toBe("in 3 h");
    expect(formatUsageCountdown(NOW + 3 * HOUR + 10 * 60_000, NOW)).toBe("in 3 h 10 min");
    expect(formatUsageCountdown(NOW + 50 * HOUR, NOW)).toBe("in 2 days");
  });

  test("names the plan without repeating the provider", () => {
    expect(formatUsagePlan({ title: "Claude", plan: "Claude Max" })).toBe("Max");
    expect(formatUsagePlan({ title: "Codex", plan: "ChatGPT Pro" })).toBe("ChatGPT Pro");
    expect(formatUsagePlan({ title: "Claude (work)", plan: "Claude Max" })).toBe("Claude Max");
    expect(formatUsagePlan({ title: "Claude", plan: "Claude" })).toBe("Claude");
    expect(formatUsagePlan({ title: "Claude", plan: null })).toBe(null);
  });

  test("clamps remaining percentages and grades how much is left", () => {
    expect(getRemainingRateLimitPercent(-20)).toBe(100);
    expect(getRemainingRateLimitPercent(18.4)).toBe(82);
    expect(getRemainingRateLimitPercent(140)).toBe(0);
    expect([36, 35, 16, 15, 1, 0].map(resolveUsageSeverity)).toEqual([
      "normal",
      "low",
      "low",
      "critical",
      "critical",
      "exhausted",
    ]);
  });
});

describe("usage meter", () => {
  const fiveHour = { ...reading().windows[0]!, usedPercent: 78 };
  const weekly = { ...reading().windows[1]!, usedPercent: 36 };

  test("the ring follows the account window that runs out first", () => {
    const view = describeUsageMeter(reading(), NOW);
    expect(view.status).toBe("measured");
    expect(view.binding?.id).toBe("seven_day");
    expect(view.binding?.remainingPercent).toBe(30);
    expect(view.binding?.severity).toBe("low");
    expect(view.stale).toBe(false);
    expect(describeUsageMeterLabel(view, NOW)).toBe(
      "Claude usage: 60% left in 5-hour window, 30% left in weekly window",
    );
  });

  test("the ring's arcs show the longest window and the shorter one with the least left", () => {
    const daily = {
      ...weekly,
      id: "daily",
      label: "Daily",
      durationMins: 24 * 60,
      usedPercent: 20,
    };
    const view = describeUsageMeter(reading({ windows: [fiveHour, daily, weekly] }), NOW);
    expect(describeUsageRing(view).gauge).toEqual({
      kind: "arcs",
      short: { percent: 22, tone: "low" },
      long: { percent: 64, tone: "normal" },
    });
    expect(view.windows.map((window) => usageRingArc(view, window))).toEqual([
      "short",
      null,
      "long",
    ]);
    expect(view.windows.map((window) => isUsageWindowAwaited(view, window))).toEqual([
      true,
      false,
      false,
    ]);
    expect(describeUsageMeterLabel(view, NOW)).toBe(
      "Claude usage: 22% left in 5-hour window, 64% left in weekly window",
    );
  });

  test("even use leaves the share of a window's time still to come", () => {
    const paceOf = (overrides: Partial<UsageReading["windows"][number]>) => {
      const view = describeUsageMeter(reading({ windows: [{ ...fiveHour, ...overrides }] }), NOW);
      return usageEvenPacePercent(view.windows[0]!, NOW);
    };
    expect(paceOf({ resetsAt: NOW + 2 * HOUR })).toBe(40);
    // A provider may round a fresh window's reset past its length.
    expect(paceOf({ resetsAt: NOW + 5.1 * HOUR })).toBe(100);
    expect(paceOf({ resetsAt: NOW - 1 })).toBe(null);
    expect(paceOf({ resetsAt: null })).toBe(null);
    expect(paceOf({ durationMins: null })).toBe(null);
  });

  test("an arc whose window reset since the reading is unknown while the other keeps its level", () => {
    const view = describeUsageMeter(
      reading({ windows: [{ ...fiveHour, resetsAt: NOW - 1 }, weekly] }),
      NOW,
    );
    expect(describeUsageRing(view).gauge).toEqual({
      kind: "arcs",
      short: "unknown",
      long: { percent: 64, tone: "normal" },
    });
    expect(describeUsageMeterLabel(view, NOW)).toBe(
      "Claude usage: 5-hour window reset since last read, 64% left in weekly window",
    );
  });

  test("the ring shows both windows of the quota that runs out first", () => {
    const view = describeUsageMeter(
      reading({
        windows: [
          { ...fiveHour, id: "a-5h", quota: "a", usedPercent: 60 },
          { ...weekly, id: "a-weekly", quota: "a", usedPercent: 40 },
          { ...fiveHour, id: "b-5h", quota: "b", usedPercent: 10 },
          { ...weekly, id: "b-weekly", quota: "b", usedPercent: 95 },
        ],
      }),
      NOW,
    );
    expect([view.arcs?.short.id, view.arcs?.long.id]).toEqual(["b-5h", "b-weekly"]);
  });

  test.each<[condition: string, windows: UsageReading["windows"]]>([
    ["the account has one window", [weekly]],
    [
      "the weekly window applies only to Fable",
      [fiveHour, { ...weekly, id: "seven_day_fable", scope: "model" }],
    ],
    ["the binding window has no known duration", [{ ...fiveHour, durationMins: null }, weekly]],
    ["the weekly window has no known duration", [fiveHour, { ...weekly, durationMins: null }]],
  ])("the ring stays whole when %s", (_, windows) => {
    const view = describeUsageMeter(reading({ windows }), NOW);
    expect(describeUsageRing(view).gauge).toEqual({
      kind: "whole",
      level: { percent: view.binding?.remainingPercent, tone: view.binding?.severity },
    });
  });

  test("a model window never stands in for the account's headroom", () => {
    const view = describeUsageMeter(
      reading({
        windows: [
          ...reading().windows,
          {
            id: "seven_day_fable",
            label: "Weekly · Fable",
            usedPercent: 95,
            resetsAt: NOW + 72 * HOUR,
            durationMins: 7 * 24 * 60,
            scope: "model",
          },
        ],
      }),
      NOW,
    );
    expect(view.binding?.id).toBe("seven_day");
    expect(view.windows.map((window) => window.id)).toEqual([
      "five_hour",
      "seven_day",
      "seven_day_fable",
    ]);
  });

  test("a window that reset since the reading is unknown, not full", () => {
    const later = NOW + 3 * HOUR;
    const view = describeUsageMeter(reading(), later);
    const session = view.windows.find((window) => window.id === "five_hour");
    expect(session?.state).toBe("elapsed");
    expect(view.binding?.id).toBe("seven_day");

    const allReset = describeUsageMeter(reading(), NOW + 100 * HOUR);
    expect(allReset.status).toBe("unread");
    expect(allReset.binding).toBe(null);
    expect(allReset.windows.every((window) => window.state === "elapsed")).toBe(true);
  });

  test("an old reading is kept but marked stale, and says when it changes next", () => {
    const fresh = describeUsageMeter(reading(), NOW);
    expect(fresh.nextChangeAt).toBe(NOW - 5 * 60_000 + USAGE_READING_STALE_AFTER_MS);

    const stale = describeUsageMeter(reading(), NOW + HOUR);
    expect(stale.stale).toBe(true);
    expect(stale.nextChangeAt).toBe(NOW + 2 * HOUR);
    expect(describeUsageMeterLabel(stale, NOW + HOUR)).toBe(
      "Claude usage: 60% left in 5-hour window, 30% left in weekly window, read 1 h ago",
    );
  });

  test("a spent window says when it comes back", () => {
    const view = describeUsageMeter(
      reading({
        windows: [{ ...reading().windows[0]!, usedPercent: 100, resetsAt: NOW + 42 * 60_000 }],
      }),
      NOW,
    );
    expect(view.binding?.severity).toBe("exhausted");
    expect(describeUsageMeterLabel(view, NOW)).toBe(
      "Claude usage: 5-hour limit reached, resets in 42 min",
    );
  });

  test("unknown and failed readings say so instead of showing a level", () => {
    const never = describeUsageMeter(reading({ windows: [], observedAt: null }), NOW);
    expect(never.status).toBe("unread");
    expect(describeUsageMeterLabel(never, NOW)).toBe("Claude usage not read yet");
    expect(describeUsageProvenance(never, "this Mac", NOW)).toEqual({
      status: "Not read on this Mac yet",
      detail: null,
    });

    const failed = describeUsageMeter(
      reading({ windows: [], observedAt: null, readFailed: true }),
      NOW,
    );
    expect(describeUsageMeterLabel(failed, NOW)).toBe("Claude usage couldn't be read");

    const kept = describeUsageMeter(reading({ readFailed: true }), NOW);
    expect(kept.status).toBe("measured");
    expect(describeUsageProvenance(kept, "this Mac", NOW).status).toBe(
      "Couldn't refresh on this Mac",
    );
  });

  test("provenance separates the account's limits from this computer's reading", () => {
    const view = describeUsageMeter(reading(), NOW);
    expect(describeUsageProvenance(view, "this Mac", NOW)).toEqual({
      status: "Account limits · read on this Mac 5 min ago",
      detail: null,
    });
  });
});

describe("usage credits", () => {
  const usedUp = reading({
    credits: 1240.5,
    windows: [
      {
        id: "five_hour",
        label: "5-hour",
        usedPercent: 100,
        resetsAt: NOW + HOUR,
        durationMins: 300,
        scope: "account",
      },
      {
        id: "seven_day",
        label: "Weekly",
        usedPercent: 30,
        resetsAt: NOW + 72 * HOUR,
        durationMins: 7 * 24 * 60,
        scope: "account",
      },
    ],
  });

  test.each([
    [1240, "1,240"],
    [1240.1, "1,241"],
    [0.2, "1"],
    ["unlimited", "Unlimited"],
  ] as const)("%s reads as %s", (credits, expected) => {
    expect(formatUsageCredits(credits)).toBe(expected);
  });

  test("credits are in use only while the window that stops work first is used up", () => {
    expect(describeUsageMeter(usedUp, NOW).creditsInUse).toBe(true);
    expect(describeUsageMeter({ ...usedUp, credits: null }, NOW).creditsInUse).toBe(false);
    expect(describeUsageMeter(reading({ credits: 1240.5 }), NOW).creditsInUse).toBe(false);
  });

  test("a used-up window that has reset no longer draws on credits", () => {
    expect(describeUsageMeter(usedUp, NOW + 2 * HOUR).creditsInUse).toBe(false);
  });

  test("a model-only window that is used up does not draw on credits", () => {
    const view = describeUsageMeter(
      reading({
        credits: 1240.5,
        windows: [
          { ...usedUp.windows[1]!, usedPercent: 30 },
          { ...usedUp.windows[0]!, id: "fable", label: "Fable", scope: "model" },
        ],
      }),
      NOW,
    );
    expect(view.creditsInUse).toBe(false);
  });

  test("the rail announces credits only when they are carrying the account", () => {
    expect(describeUsageMeterLabel(describeUsageMeter(usedUp, NOW), NOW)).toBe(
      "Claude usage: 5-hour limit reached, resets in 1 h, 70% left in weekly window, using credits, 1,241 left",
    );
    expect(
      describeUsageMeterLabel(describeUsageMeter({ ...usedUp, credits: "unlimited" }, NOW), NOW),
    ).toBe(
      "Claude usage: 5-hour limit reached, resets in 1 h, 70% left in weekly window, using credits",
    );
    expect(
      describeUsageMeterLabel(describeUsageMeter(reading({ credits: 1240.5 }), NOW), NOW),
    ).toBe("Claude usage: 60% left in 5-hour window, 30% left in weekly window");
  });
});

describe("usage readings", () => {
  const codexAccount: CodexAccountSnapshot = {
    status: "ready",
    account: { type: "chatgpt", email: "dev@example.com", planType: "plus" },
    requiresOpenAiAuth: false,
    rateLimits: {
      primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: NOW + HOUR },
      secondary: { usedPercent: 39, windowDurationMins: 7 * 24 * 60 },
    },
    rateLimitsUpdatedAt: NOW,
    rateLimitsReadFailed: false,
  };

  test("a Codex account reads its two windows and plan", () => {
    const codex = codexUsageReading(codexAccount);
    expect(codex?.plan).toBe("ChatGPT Plus");
    expect(codex?.windows.map((window) => [window.label, window.usedPercent])).toEqual([
      ["5-hour", 18],
      ["Weekly", 39],
    ]);
    expect(codex?.observedAt).toBe(NOW);
    expect(codexUsageReading({ ...codexAccount, account: null })).toBe(null);
    const apiKey = codexUsageReading({ ...codexAccount, account: { type: "apiKey" } });
    expect(apiKey?.metered).toBe(false);
    expect(describeUsageMeter(apiKey!, NOW).status).toBe("unmetered");
  });

  const withCredits = (
    credits: NonNullable<CodexAccountSnapshot["rateLimits"]>["credits"],
    planType = "plus",
  ) =>
    codexUsageReading({
      ...codexAccount,
      account: { type: "chatgpt", email: "dev@example.com", planType },
      rateLimits: { ...codexAccount.rateLimits, credits },
    })?.credits;

  test.each([
    ["a positive balance", { hasCredits: true, unlimited: false, balance: "1240.5" }, 1240.5],
    ["unlimited credits", { hasCredits: true, unlimited: true }, "unlimited"],
    ["a zero balance", { hasCredits: true, unlimited: false, balance: "0" }, null],
    ["a blank balance", { hasCredits: true, unlimited: false, balance: "  " }, null],
    ["an unknown balance", { hasCredits: true, unlimited: false }, null],
    ["an unreadable balance", { hasCredits: true, unlimited: false, balance: "soon" }, null],
    ["an account without credits", { hasCredits: false, unlimited: false, balance: "50" }, null],
    ["no report at all", undefined, null],
  ])("a personal Codex plan with %s", (_name, credits, expected) => {
    expect(withCredits(credits)).toBe(expected);
  });

  test.each(["free", "go", "plus", "prolite", "pro", "promax"])(
    "the %s plan's credits are the person's own",
    (planType) => {
      const credits = { hasCredits: true, unlimited: false, balance: "12" };
      expect(withCredits(credits, planType)).toBe(12);
    },
  );

  test.each(["team", "business", "enterprise", "edu", "unknown"])(
    "the %s plan's credits are not the person's own",
    (planType) => {
      const credits = { hasCredits: true, unlimited: false, balance: "12" };
      expect(withCredits(credits, planType)).toBe(null);
      expect(withCredits({ ...credits, unlimited: true }, planType)).toBe(null);
    },
  );

  test("a Codex API key has no credits to show", () => {
    expect(
      codexUsageReading({
        ...codexAccount,
        account: { type: "apiKey" },
        rateLimits: { credits: { hasCredits: true, unlimited: false, balance: "12" } },
      })?.credits,
    ).toBe(null);
  });

  test("a Codex catalog reading gives both account windows to the shared meter", () => {
    const provider = claudeProvider({
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      auth: { status: "authenticated", email: "dev@example.com", label: "ChatGPT Plus" },
      usageLimits: {
        checkedAt: new Date(NOW).toISOString(),
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "Session",
            usedPercent: 18,
            resetsAt: new Date(NOW + HOUR).toISOString(),
            windowDurationMins: 300,
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 39,
            windowDurationMins: 7 * 24 * 60,
          },
        ],
      },
    });
    const catalog = runtimeUsageReading(provider, false);
    const account = codexUsageReading(codexAccount)!;
    expect(catalog).toEqual({ ...account, key: "codex:dev@example.com|" });
    expect(describeUsageMeter(catalog, NOW).binding?.id).toBe("secondary");
    expect(runtimeUsageReading(provider, true)).toEqual({ ...catalog, readFailed: true });
  });

  test.each([
    { usageLimits: undefined, status: "unread", readFailed: false },
    {
      usageLimits: { checkedAt: new Date(NOW).toISOString(), windows: [] },
      status: "unread",
      readFailed: false,
    },
    {
      usageLimits: {
        checkedAt: new Date(NOW).toISOString(),
        windows: [],
        unavailable: { reason: "unsupported" as const },
      },
      // Nodex cannot see how the account is billed, so it claims no billing either way.
      status: "unread",
      readFailed: false,
    },
    {
      usageLimits: {
        checkedAt: new Date(NOW).toISOString(),
        windows: [],
        unavailable: { reason: "probeFailed" as const },
      },
      status: "unread",
      readFailed: true,
    },
  ])("OpenCode without reported windows is $status ($readFailed)", (expected) => {
    const catalog = runtimeUsageReading(
      claudeProvider({
        instanceId: "opencode:work",
        driver: "opencode",
        displayName: "OpenCode",
        auth: { status: "authenticated" },
        usageLimits: expected.usageLimits,
      }),
      false,
    );
    expect(catalog).toMatchObject({
      provider: "opencode",
      key: "opencode:instance:opencode:work",
      title: "OpenCode",
      metered: true,
      windows: [],
      observedAt: null,
      readFailed: expected.readFailed,
    });
    const view = describeUsageMeter(catalog, NOW);
    expect(view.status).toBe(expected.status);
    expect(view.binding).toBe(null);
  });

  test.each([
    ["opencode", "opencode"],
    ["opencode2", "opencode"],
    ["acp", "acp"],
  ] as const)("%s windows are account-wide and use the %s mark", (driver, kind) => {
    const catalog = runtimeUsageReading(claudeProvider({ driver }), false);
    expect(catalog.provider).toBe(kind);
    expect(catalog.windows.every((window) => window.scope === "account")).toBe(true);
    expect(describeUsageMeter(catalog, NOW).binding?.id).toBe("five_hour");
  });

  test("Claude accounts come from the provider snapshot the Agent already published", () => {
    const [claude] = claudeReadings([claudeProvider()]);
    expect(claude?.plan).toBe("Claude Max");
    expect(claude?.observedAt).toBe(NOW - 10 * 60_000);
    expect(claude?.windows.map((window) => [window.id, window.label, window.scope])).toEqual([
      ["seven_day_fable", "Weekly · Fable", "model"],
      ["five_hour", "5-hour", "account"],
    ]);
    expect(describeUsageMeter(claude!, NOW).binding?.id).toBe("five_hour");
  });

  test("only Claude accounts that can have limits get a meter", () => {
    expect(
      claudeReadings([
        claudeProvider({ enabled: false }),
        claudeProvider({ installed: false }),
        claudeProvider({ auth: { status: "unauthenticated" }, usageLimits: undefined }),
        claudeProvider({
          auth: { status: "authenticated", type: "apiKey", label: "Claude API Key" },
        }),
        claudeProvider({
          usageLimits: {
            checkedAt: new Date(NOW).toISOString(),
            windows: [],
            unavailable: { reason: "unsupported" },
          },
        }),
        { ...claudeProvider(), driver: "codex", instanceId: "codex" } as RuntimeProvider,
      ]),
    ).toEqual([]);
  });

  test("a new Agent can report one subscription account across profiles", () => {
    const reporter = claudeProvider({
      driver: "other-agent",
      instanceId: "work",
      displayName: "Other Agent",
    });
    const [account] = subscriptionUsageAccounts(
      read([reporter, { ...reporter, instanceId: "personal" }]),
    );
    expect(account).toMatchObject({
      instanceIds: ["work", "personal"],
      reading: { provider: "other-agent", title: "Other Agent", account: "dev@example.com" },
    });
  });

  test("a reading kept through a failed refresh stays dated by its own read and says so", () => {
    const kept = claudeProvider({
      usageLimits: {
        ...claudeProvider().usageLimits!,
        unavailable: { reason: "probeFailed" },
      },
    });
    const [account] = claudeReadings([kept]);
    expect(account?.readFailed).toBe(true);
    expect(account?.observedAt).toBe(NOW - 10 * 60_000);
    expect(describeUsageMeter(account!, NOW).status).toBe("measured");

    // Main could not read at all: everything it kept is marked the same way.
    const [unreachable] = subscriptionUsageAccounts(read([claudeProvider()], "unavailable"));
    expect(unreachable?.reading.readFailed).toBe(true);
  });

  test("only a snapshot Main has never read holds the Claude slot", () => {
    expect(subscriptionUsagePlaceholder(null)).toBe(null);
    expect(
      subscriptionUsagePlaceholder({ status: "loading", providers: null, reason: null }),
    ).toEqual({
      kind: "loading",
    });
    expect(
      subscriptionUsagePlaceholder({ status: "unavailable", providers: null, reason: "Timed out" }),
    ).toEqual({ kind: "unavailable", reason: "Timed out" });
    expect(
      subscriptionUsagePlaceholder({ status: "unavailable", providers: [], reason: "Timed out" }),
    ).toBe(null);
  });

  test("a signed-in account without a reading is shown as unread or failed", () => {
    const [unread] = claudeReadings([claudeProvider({ usageLimits: undefined })]);
    expect(unread?.observedAt).toBe(null);
    expect(unread?.readFailed).toBe(false);
    const [failed] = claudeReadings([
      claudeProvider({
        usageLimits: {
          checkedAt: new Date(NOW).toISOString(),
          windows: [],
          unavailable: { reason: "probeFailed" },
        },
      }),
    ]);
    expect(failed?.readFailed).toBe(true);
    expect(describeUsageMeter(failed!, NOW).status).toBe("unread");
  });

  test("instances that read one account share its freshest meter", () => {
    const older = claudeProvider({ instanceId: "claude-a" as RuntimeProvider["instanceId"] });
    const newer = claudeProvider({
      instanceId: "claude-b" as RuntimeProvider["instanceId"],
      displayName: "Claude (work)",
      usageLimits: {
        checkedAt: new Date(NOW).toISOString(),
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 80,
            windowDurationMins: 300,
          },
        ],
      },
    });
    const other = claudeProvider({
      instanceId: "claude-c" as RuntimeProvider["instanceId"],
      auth: { status: "authenticated", email: "other@example.com", label: "Claude Pro" },
    });
    const accounts = subscriptionUsageAccounts(read([older, newer, other]));
    expect(
      accounts.map(({ reading, instanceIds }) => [
        reading.account,
        reading.observedAt,
        reading.title,
        instanceIds,
      ]),
    ).toEqual([
      ["dev@example.com", NOW, "Claude", ["claude-a", "claude-b"]],
      ["other@example.com", NOW - 10 * 60_000, "Claude", ["claude-c"]],
    ]);
  });
  test("Antigravity binds the most constrained account quota and keeps every reported group label", () => {
    const windows = [
      {
        id: "gemini-5h",
        label: "Gemini · 5-hour",
        kind: "session",
        usedPercent: 60,
        windowDurationMins: 300,
      },
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        kind: "weekly",
        usedPercent: 40,
        windowDurationMins: 10080,
      },
      {
        id: "3p-weekly",
        label: "Claude & GPT · Weekly",
        kind: "weekly",
        usedPercent: 95,
        windowDurationMins: 10080,
      },
      {
        id: "3p-quota",
        label: "Claude & GPT · Reported quota",
        kind: "other",
        usedPercent: 50,
      },
    ] as const;
    const older = claudeProvider({
      instanceId: "antigravity-a" as RuntimeProvider["instanceId"],
      driver: "antigravity",
      auth: { status: "authenticated", type: "oauth-personal", email: "dev@example.com" },
      usageLimits: {
        checkedAt: new Date(NOW - HOUR).toISOString(),
        windows: [],
      },
    });
    const newer = claudeProvider({
      ...older,
      instanceId: "antigravity-b" as RuntimeProvider["instanceId"],
      auth: { status: "authenticated", type: "oauth-business", email: "dev@example.com" },
      usageLimits: {
        checkedAt: new Date(NOW).toISOString(),
        windows: [...windows],
      },
    });
    const accounts = subscriptionUsageAccounts(
      read([
        older,
        newer,
        { ...newer, auth: { status: "authenticated", type: "gemini-api-key" } },
        { ...newer, auth: { status: "unauthenticated", type: "oauth-personal" } },
      ]),
    );
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.instanceIds).toEqual(["antigravity-a", "antigravity-b"]);
    const view = describeUsageMeter(accounts[0]!.reading, NOW);
    expect(view.binding).toMatchObject({
      label: "Claude & GPT · Weekly",
      remainingPercent: 5,
    });
    expect(new Set(view.windows.map(({ label }) => label))).toEqual(
      new Set(windows.map(({ label }) => label)),
    );
    expect(view.windows.find(({ id }) => id === "3p-quota")?.durationMins).toBeNull();
  });
});
