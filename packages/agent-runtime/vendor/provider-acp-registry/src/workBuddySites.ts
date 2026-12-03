/** A site's execution identity also scopes its credentials, quotes and ongoing chats. */
export const workBuddySites = [
  {
    id: "international",
    instanceId: "acp-workbuddy",
    authMethod: "external",
    origin: "https://www.workbuddy.ai",
    usageUrl: "https://www.workbuddy.ai/profile/plans-usage",
    homeName: "workbuddy",
    displayName: "WorkBuddy · International",
  },
  {
    id: "china",
    instanceId: "acp-workbuddy-cn",
    authMethod: "internal",
    origin: "https://copilot.tencent.com",
    usageUrl: "https://www.workbuddy.cn/profile/plans-usage",
    homeName: "workbuddy-cn",
    displayName: "WorkBuddy · China",
  },
] as const;
export type WorkBuddySite = (typeof workBuddySites)[number];
export const workBuddySiteFor = (instanceId: string | undefined) =>
  workBuddySites.find((site) => site.instanceId === instanceId);
