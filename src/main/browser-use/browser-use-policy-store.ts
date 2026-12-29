import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import {
  DEFAULT_BROWSER_USE_POLICY,
  BrowserUsePolicyModesUpdateSchema,
  BrowserUseOriginRuleUpdateSchema,
  MAX_BROWSER_USE_POLICY_ORIGINS,
  normalizeBrowserUsePolicyOrigin,
  type BrowserUseOriginRuleUpdate,
  type BrowserUsePolicyModesUpdate,
  type BrowserUsePolicyResource,
  type BrowserUsePolicySnapshot,
} from "../../shared/browser-use-policy";
import { makeDurableFile } from "../durable-file";

type UnknownRecord = Record<string, unknown>;

const TABLE_BY_RESOURCE: Record<BrowserUsePolicyResource, string> = {
  origin: "origins",
  download: "downloads",
  upload: "uploads",
  fullCdp: "full_cdp",
};

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    try {
      const origin = normalizeBrowserUsePolicyOrigin(entry);
      if (seen.has(origin)) continue;
      seen.add(origin);
      result.push(origin);
    } catch {
      // Invalid rules disappear on the next successful user mutation.
    }
    if (result.length >= MAX_BROWSER_USE_POLICY_ORIGINS) break;
  }
  return result;
};

const readApprovalMode = (value: unknown): "alwaysAsk" | "neverAsk" =>
  value === "never_ask" ? "neverAsk" : "alwaysAsk";

const writeApprovalMode = (value: "alwaysAsk" | "neverAsk"): string =>
  value === "neverAsk" ? "never_ask" : "always_ask";

const readRuleTable = (
  config: UnknownRecord,
  resource: BrowserUsePolicyResource,
): { allowed: string[]; denied: string[] } => {
  const table = config[TABLE_BY_RESOURCE[resource]];
  if (!isRecord(table)) return { allowed: [], denied: [] };
  return {
    allowed: readStringArray(table.allowed),
    denied: readStringArray(table.denied),
  };
};

const projectSnapshot = (config: UnknownRecord): BrowserUsePolicySnapshot => {
  const origins = readRuleTable(config, "origin");
  const downloads = readRuleTable(config, "download");
  const uploads = readRuleTable(config, "upload");
  const fullCdp = readRuleTable(config, "fullCdp");
  return {
    fullCdpAccessEnabled: config.full_cdp_access_enabled === true,
    approvalMode: readApprovalMode(config.approval_mode),
    historyApprovalMode: readApprovalMode(config.history_approval_mode),
    downloadApprovalMode: readApprovalMode(config.download_approval_mode),
    uploadApprovalMode: readApprovalMode(config.upload_approval_mode),
    allowedOrigins: origins.allowed,
    deniedOrigins: origins.denied,
    allowedDownloadOrigins: downloads.allowed,
    deniedDownloadOrigins: downloads.denied,
    allowedUploadOrigins: uploads.allowed,
    deniedUploadOrigins: uploads.denied,
    allowedFullCdpOrigins: fullCdp.allowed,
    deniedFullCdpOrigins: fullCdp.denied,
  };
};

const copySnapshot = (current: BrowserUsePolicySnapshot): BrowserUsePolicySnapshot => ({
  ...current,
  allowedOrigins: [...current.allowedOrigins],
  deniedOrigins: [...current.deniedOrigins],
  allowedDownloadOrigins: [...current.allowedDownloadOrigins],
  deniedDownloadOrigins: [...current.deniedDownloadOrigins],
  allowedUploadOrigins: [...current.allowedUploadOrigins],
  deniedUploadOrigins: [...current.deniedUploadOrigins],
  allowedFullCdpOrigins: [...current.allowedFullCdpOrigins],
  deniedFullCdpOrigins: [...current.deniedFullCdpOrigins],
});

export interface BrowserUsePolicyReader {
  readonly snapshot: () => BrowserUsePolicySnapshot;
  readonly isExplicitlyDenied: (resource: BrowserUsePolicyResource, urlOrOrigin: string) => boolean;
}

export class BrowserUsePolicyRuntimeError extends Schema.TaggedError<BrowserUsePolicyRuntimeError>()(
  "BrowserUsePolicyRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface BrowserUsePolicyRuntime extends BrowserUsePolicyReader {
  readonly updateModes: (
    update: BrowserUsePolicyModesUpdate,
  ) => Effect.Effect<BrowserUsePolicySnapshot, BrowserUsePolicyRuntimeError>;
  readonly updateOriginRule: (
    update: BrowserUseOriginRuleUpdate,
  ) => Effect.Effect<BrowserUsePolicySnapshot, BrowserUsePolicyRuntimeError>;
}

interface BrowserUsePolicyState {
  readonly config: UnknownRecord;
  readonly snapshot: BrowserUsePolicySnapshot;
}

const policyState = (config: UnknownRecord): BrowserUsePolicyState => ({
  config,
  snapshot: projectSnapshot(config),
});

const runtimeError = (operation: string, cause: unknown): BrowserUsePolicyRuntimeError =>
  new BrowserUsePolicyRuntimeError({ operation, cause });

export const makeBrowserUsePolicyRuntime = (
  filePath: string,
): Effect.Effect<
  BrowserUsePolicyRuntime,
  BrowserUsePolicyRuntimeError,
  FileSystem.FileSystem | Scope.Scope
> =>
  Effect.gen(function* () {
    const file = yield* makeDurableFile<BrowserUsePolicyState>({
      filePath,
      empty: () => ({ config: {}, snapshot: DEFAULT_BROWSER_USE_POLICY }),
      decode: (contents) => policyState(parseToml(contents)),
      encode: ({ config }) => `${stringifyToml(config).trimEnd()}\n`,
    }).pipe(Effect.mapError((cause) => runtimeError("load", cause)));
    const snapshot = (): BrowserUsePolicySnapshot => copySnapshot(file.current().snapshot);
    const commit = (update: (config: UnknownRecord) => UnknownRecord) =>
      file
        .commit(({ config }) => policyState(update(config)))
        .pipe(
          Effect.map((state) => copySnapshot(state.snapshot)),
          Effect.mapError((cause) => runtimeError("save", cause)),
        );
    const isExplicitlyDenied = (
      resource: BrowserUsePolicyResource,
      urlOrOrigin: string,
    ): boolean => {
      let origin: string;
      try {
        origin = normalizeBrowserUsePolicyOrigin(urlOrOrigin);
      } catch {
        return false;
      }
      const current = file.current().snapshot;
      const originDenied = current.deniedOrigins.includes(origin);
      if (resource === "origin") return originDenied;
      const denied = {
        download: current.deniedDownloadOrigins,
        upload: current.deniedUploadOrigins,
        fullCdp: current.deniedFullCdpOrigins,
      }[resource];
      return originDenied || denied.includes(origin);
    };

    return {
      snapshot,
      isExplicitlyDenied,
      updateModes: (rawUpdate) =>
        Effect.try({
          try: () => BrowserUsePolicyModesUpdateSchema.parse(rawUpdate),
          catch: (cause) => runtimeError("validate-modes", cause),
        }).pipe(
          Effect.flatMap((update) =>
            commit((current) => {
              const config = { ...current };
              if (update.approvalMode !== undefined) {
                config.approval_mode = writeApprovalMode(update.approvalMode);
              }
              if (update.historyApprovalMode !== undefined) {
                config.history_approval_mode = writeApprovalMode(update.historyApprovalMode);
              }
              if (update.downloadApprovalMode !== undefined) {
                config.download_approval_mode = writeApprovalMode(update.downloadApprovalMode);
              }
              if (update.uploadApprovalMode !== undefined) {
                config.upload_approval_mode = writeApprovalMode(update.uploadApprovalMode);
              }
              if (update.fullCdpAccessEnabled !== undefined) {
                config.full_cdp_access_enabled = update.fullCdpAccessEnabled;
              }
              return config;
            }),
          ),
        ),
      updateOriginRule: (rawUpdate) =>
        Effect.try({
          try: () => BrowserUseOriginRuleUpdateSchema.parse(rawUpdate),
          catch: (cause) => runtimeError("validate-origin-rule", cause),
        }).pipe(
          Effect.flatMap((update) =>
            commit((config) => {
              const origin = normalizeBrowserUsePolicyOrigin(update.origin);
              const tableName = TABLE_BY_RESOURCE[update.resource];
              const table = isRecord(config[tableName]) ? { ...config[tableName] } : {};
              const selected = readStringArray(table[update.kind]);
              if (update.action === "remove") {
                table[update.kind] = selected.filter((entry) => entry !== origin);
              } else {
                const oppositeKind = update.kind === "allowed" ? "denied" : "allowed";
                table[update.kind] = selected.includes(origin)
                  ? selected
                  : [...selected, origin].slice(0, MAX_BROWSER_USE_POLICY_ORIGINS);
                table[oppositeKind] = readStringArray(table[oppositeKind]).filter(
                  (entry) => entry !== origin,
                );
              }
              return { ...config, [tableName]: table };
            }),
          ),
        ),
    } satisfies BrowserUsePolicyRuntime;
  });
