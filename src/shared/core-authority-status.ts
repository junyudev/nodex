export type CoreAuthorityStatus =
  | { readonly kind: "ready" }
  | {
      readonly attempt: number;
      readonly kind: "recovering";
    }
  | {
      readonly kind: "unavailable";
      /** Nodex keeps reconnecting, gave up because it cannot succeed, or is shutting Core down. */
      readonly reason: "retrying" | "failed" | "stopped";
    };

export const CORE_AUTHORITY_STATUS_CHANNEL = "app:core-authority-status";
export const GET_CORE_AUTHORITY_STATUS_CHANNEL = "app:get-core-authority-status";
export const RETRY_CORE_AUTHORITY_CHANNEL = "app:retry-core-authority";
export const RELAUNCH_FOR_CORE_AUTHORITY_CHANNEL = "app:relaunch-for-core-authority";
