export const EXECUTION_ACTIVITY_MAX_POINT_READS = 64;
/** User messages one `thread.message-turns` read may address. */
export const MESSAGE_TURNS_READ_LIMIT = 100;
export const SUBAGENT_OVERVIEW_BATCH_LIMIT = 100;
export const SUBAGENT_OVERVIEW_MAX_PAGE_SIZE = 64;
export const SUBAGENT_OVERVIEW_DEFAULT_LIMITS = { active: 4, terminal: 10 } as const;
export interface SubagentOverviewLimits {
  readonly active: number;
  readonly terminal: number;
}
