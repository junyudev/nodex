import { execFile } from "./platform/node/child-stdio-errors";
import { hostCapabilities } from "../shared/host-capabilities";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { desktopCapturer, screen, type DesktopCapturerSource, type Rectangle } from "electron";

/** Holds the helper's longest text even when JSON escapes every character of it. */
const MAX_HELPER_OUTPUT_BYTES = 512 * 1024;
const MAX_CAPTURE_DIMENSION = 4_096;
const FIND_WINDOW_TIMEOUT_MS = 5_000;
/** Outlasts the helper's own traversal limit, so a slow app yields a partial tree. */
const READ_CONTENT_TIMEOUT_MS = 25_000;
const CAPTURE_WINDOW_TIMEOUT_MS = 15_000;

export interface HelperWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ComposerAppshotHelperTarget {
  readonly name: string;
  readonly bundleIdentifier: string;
  readonly processIdentifier: number;
  readonly windowId: number;
  readonly windowTitle: string | null;
  readonly bounds: HelperWindowBounds;
}

/** One window as its picture and its readable text; either can be missing without the other. */
export interface AppshotWindowCapture {
  /** `saved` once the PNG is at the requested path. */
  readonly picture: "saved" | "permission" | "failed";
  readonly text: string;
  readonly textOutcome: "read" | "permission" | "unreadable";
  readonly textTruncated: boolean;
}

/** The true native seam used by the Appshot Module in production and tests. */
export interface ComposerAppshotPlatform {
  readonly platform: NodeJS.Platform;
  readonly processIdentifier: number;
  readonly helperAvailable: () => boolean;
  /** Names the window directly behind Nodex without reading what it shows. */
  readonly findWindowBehind: (signal: AbortSignal) => Promise<ComposerAppshotHelperTarget | null>;
  /** Reads a window's accessibility tree. */
  readonly readWindowContent: (
    target: ComposerAppshotHelperTarget,
    signal: AbortSignal,
  ) => Promise<string>;
  /** Saves a picture of this window alone, and reads what it says, in one request. */
  readonly captureWindow: (
    target: ComposerAppshotHelperTarget,
    picturePath: string,
    signal: AbortSignal,
  ) => Promise<AppshotWindowCapture>;
  readonly listWindowSources: (thumbnailSize: {
    readonly width: number;
    readonly height: number;
  }) => Promise<readonly DesktopCapturerSource[]>;
  readonly displayScaleFactor: (bounds: HelperWindowBounds) => number;
  readonly createId: () => string;
}

export interface ComposerAppshotLiveConfig {
  readonly configuredHelperPath: string | null;
  readonly isPackaged: boolean;
  readonly platform: string;
  readonly projectRootPath: string;
  readonly resourcesPath: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized ? normalized : null;
}

export function parseComposerAppshotHelperTarget(
  value: unknown,
): ComposerAppshotHelperTarget | null {
  if (!isRecord(value)) return null;
  const name = nonEmptyString(value.name);
  const bundleIdentifier = nonEmptyString(value.bundleIdentifier);
  const processIdentifier = finiteNumber(value.processIdentifier);
  const windowId = finiteNumber(value.windowId);
  const windowTitle = value.windowTitle === null ? null : nonEmptyString(value.windowTitle);
  if (
    !name ||
    !bundleIdentifier ||
    processIdentifier === null ||
    !Number.isSafeInteger(processIdentifier) ||
    processIdentifier <= 0 ||
    windowId === null ||
    !Number.isSafeInteger(windowId) ||
    windowId <= 0 ||
    !isRecord(value.bounds)
  ) {
    return null;
  }
  const x = finiteNumber(value.bounds.x);
  const y = finiteNumber(value.bounds.y);
  const width = finiteNumber(value.bounds.width);
  const height = finiteNumber(value.bounds.height);
  if (x === null || y === null || width === null || height === null || width < 40 || height < 40) {
    return null;
  }
  return {
    name,
    bundleIdentifier,
    processIdentifier,
    windowId,
    windowTitle,
    bounds: { x, y, width, height },
  };
}

export function parseAppshotWindowCapture(value: unknown): AppshotWindowCapture {
  if (
    isRecord(value) &&
    (value.picture === "saved" || value.picture === "permission" || value.picture === "failed") &&
    (value.textOutcome === "read" ||
      value.textOutcome === "permission" ||
      value.textOutcome === "unreadable") &&
    typeof value.text === "string" &&
    typeof value.textTruncated === "boolean"
  )
    return {
      picture: value.picture,
      text: value.text,
      textOutcome: value.textOutcome,
      textTruncated: value.textTruncated,
    };
  throw new Error("Appshot helper returned an invalid window capture");
}

export function resolveComposerAppshotCaptureSize(input: {
  readonly bounds: HelperWindowBounds;
  readonly scaleFactor: number;
}): { readonly width: number; readonly height: number } {
  const scaleFactor = Number.isFinite(input.scaleFactor) ? Math.max(1, input.scaleFactor) : 1;
  const requestedWidth = Math.max(1, Math.ceil(input.bounds.width * scaleFactor));
  const requestedHeight = Math.max(1, Math.ceil(input.bounds.height * scaleFactor));
  const longestDimension = Math.max(requestedWidth, requestedHeight);
  const downscale =
    longestDimension > MAX_CAPTURE_DIMENSION ? MAX_CAPTURE_DIMENSION / longestDimension : 1;
  return {
    width: Math.max(1, Math.round(requestedWidth * downscale)),
    height: Math.max(1, Math.round(requestedHeight * downscale)),
  };
}

export function findComposerAppshotSource<
  T extends {
    readonly id: string;
    readonly name: string;
  },
>(sources: readonly T[], target: ComposerAppshotHelperTarget): T | null {
  const sourcePrefix = `window:${target.windowId}:`;
  const exact = sources.find((source) => source.id.startsWith(sourcePrefix));
  if (exact) return exact;
  const windowTitle = target.windowTitle?.trim();
  if (!windowTitle) return null;
  return sources.find((source) => source.name.trim() === windowTitle) ?? null;
}

export function resolveComposerAppshotWindowTitle(input: {
  readonly axTree: string;
  readonly fallback: string | null;
}): string | null {
  const firstLine = input.axTree.split(/\r?\n/u, 1)[0] ?? "";
  const accessibilityTitle = /^Window:\s*"(.*)",\s*App:/u.exec(firstLine)?.[1]?.trim() ?? "";
  if (accessibilityTitle) return accessibilityTitle;
  return input.fallback?.trim() || null;
}

export function createComposerAppshotImageName(appName: string, now: number): string {
  const normalized = appName.replace(/[/:]/gu, "-").replace(/\s+/gu, " ").trim() || "App";
  const timestamp = new Date(now).toISOString().replaceAll(":", "-");
  return `${normalized} Appshot ${timestamp}.png`;
}

function resolveComposerAppshotHelperExecutable(config: ComposerAppshotLiveConfig): string {
  if (config.configuredHelperPath) return resolve(config.configuredHelperPath);
  if (config.isPackaged) return resolve(config.resourcesPath, "bin", "nodex-appshot-helper");
  return resolve(
    config.projectRootPath,
    ".generated",
    "dev-runtime",
    "bin",
    "nodex-appshot-helper",
  );
}

function runComposerAppshotHelper(
  executable: string,
  args: readonly string[],
  timeout: number,
  signal: AbortSignal,
): Promise<unknown> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      executable,
      [...args],
      { encoding: "utf8", maxBuffer: MAX_HELPER_OUTPUT_BYTES, signal, timeout },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message || "Appshot helper failed"));
          return;
        }
        try {
          resolvePromise(JSON.parse(stdout));
        } catch (parseError) {
          reject(new Error("Appshot helper returned invalid JSON", { cause: parseError }));
        }
      },
    );
  });
}

export function makeComposerAppshotLivePlatform(
  config: ComposerAppshotLiveConfig,
): ComposerAppshotPlatform {
  const helperExecutable = resolveComposerAppshotHelperExecutable(config);
  return {
    platform: config.platform as NodeJS.Platform,
    processIdentifier: process.pid,
    helperAvailable: () =>
      hostCapabilities(config.platform).appshot && existsSync(helperExecutable),
    findWindowBehind: async (signal) =>
      parseComposerAppshotHelperTarget(
        await runComposerAppshotHelper(
          helperExecutable,
          ["window-behind", String(process.pid)],
          FIND_WINDOW_TIMEOUT_MS,
          signal,
        ),
      ),
    readWindowContent: async (target, signal) => {
      const content = await runComposerAppshotHelper(
        helperExecutable,
        ["window-content", String(target.processIdentifier), String(target.windowId)],
        READ_CONTENT_TIMEOUT_MS,
        signal,
      );
      if (!isRecord(content) || typeof content.axTree !== "string") {
        throw new Error("Appshot helper returned invalid window content");
      }
      return content.axTree;
    },
    captureWindow: async (target, picturePath, signal) =>
      parseAppshotWindowCapture(
        await runComposerAppshotHelper(
          helperExecutable,
          [
            "window-capture",
            String(target.processIdentifier),
            String(target.windowId),
            picturePath,
          ],
          CAPTURE_WINDOW_TIMEOUT_MS,
          signal,
        ),
      ),
    listWindowSources: (thumbnailSize) =>
      desktopCapturer.getSources({
        types: ["window"],
        thumbnailSize,
        fetchWindowIcons: true,
      }),
    displayScaleFactor: (bounds) => screen.getDisplayMatching(bounds as Rectangle).scaleFactor,
    createId: randomUUID,
  };
}
