/**
 * Mini's Pet: a character that stands where the dock would, and shows how your chats stand by
 * how it behaves. A Pet is data, never code: one file holding its layers and the numbers Nodex's
 * built-in puppet reads. Nodex ships none; a person downloads one from the catalog in Settings
 * or installs a file of their own.
 *
 * Main owns the installed Pets in the Profile, the catalog, and which Pet is chosen. The Mini
 * renderer draws the chosen Pet.
 */

/** What stands at Mini's base: the pill, or the chosen Pet. */
export const MINI_LOOKS = ["dock", "pet"] as const;
export type MiniLook = (typeof MINI_LOOKS)[number];

/** A Pet file's extension, and the format version its `format` field must carry. */
export const MINI_PET_FILE_EXTENSION = "nodexpet";
export const MINI_PET_FORMAT = 1;

/** A Pet file is refused beyond these. */
export const MINI_PET_MAX_BYTES = 12 * 1024 * 1024;
export const MINI_PET_MAX_LAYERS = 48;

/** Lowercase ASCII words joined by hyphens: a Pet's identity, also its file name on disk. */
export const MINI_PET_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether a value is a Pet id. Kept beside the pattern so settings can check one without the
 * file validator, which Main does not need before its first window. */
export const isMiniPetId = (id: unknown): id is string =>
  typeof id === "string" && id.length <= 128 && MINI_PET_ID_PATTERN.exec(id)?.[0] === id;

/** Who made the character, shown wherever the Pet is offered or chosen. */
export interface MiniPetCredit {
  readonly author: string;
  /** Where the design comes from: a work, a page. */
  readonly source?: string;
  readonly sourceUrl?: string;
  /** The terms the character is shared under, in the author's words. */
  readonly license: string;
}

/** One drawn layer, placed in the character's own pixel space. */
export interface MiniPetLayer {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** `data:image/webp;base64,…` or `data:image/png;base64,…`. Nothing else is accepted. */
  readonly image: string;
}

/**
 * A Pet file. `character` is what the puppet reads (rig measurements, face geometry, palettes);
 * its shape belongs to the renderer's puppet, which validates it before drawing.
 */
export interface MiniPetFile {
  readonly format: typeof MINI_PET_FORMAT;
  readonly id: string;
  readonly name: string;
  /** A whole number that grows with each revision of the same Pet. */
  readonly version: number;
  readonly credit: MiniPetCredit;
  readonly character: unknown;
  readonly layers: readonly MiniPetLayer[];
}

/** A Pet as Settings lists it. */
export interface MiniPetSummary {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly credit: MiniPetCredit;
  readonly bytes: number;
  /** A small still of the character, as a data URL, when the catalog or file offers one. */
  readonly preview?: string;
}

/** One entry of the catalog: a Pet Nodex can download, and the proof of what it should receive. */
export interface MiniPetCatalogEntry extends MiniPetSummary {
  readonly url: string;
  readonly sha256: string;
}

export type MiniPetInstall =
  | {
      readonly kind: "downloading";
      readonly id: string;
      readonly received: number;
      readonly total: number;
    }
  | { readonly kind: "failed"; readonly id: string | null; readonly reason: string };

/** Everything Settings shows about Pets. */
export interface MiniPetLibrary {
  readonly look: MiniLook;
  /** The chosen Pet; null until one is installed and chosen. */
  readonly petId: string | null;
  readonly installed: readonly MiniPetSummary[];
  /** Pets offered for download that are not installed, or installed in an older version. */
  readonly available: readonly MiniPetCatalogEntry[];
  /** Why the catalog could not be read, when it could not. */
  readonly catalogError: string | null;
  readonly install: MiniPetInstall | null;
}

/** What the Mini panel draws at its base. A `pet` look with no Pet chosen draws the dock. */
export type MiniBase =
  | { readonly look: "dock" }
  | { readonly look: "pet"; readonly pet: MiniPetFile };

/** The size of Mini's base in DIP, which Main keeps inside the work area. */
export interface MiniBaseSize {
  readonly width: number;
  readonly height: number;
}

/** The Pet's footprint in DIP: the box Main keeps on screen and docks previews beside. */
export const MINI_PET_SIZE: MiniBaseSize = { width: 132, height: 156 };

/** Main → the Mini renderer: what stands at the base and where the pointer has moved. */
export const MINI_BASE_CHANNEL = "mini:base";
export const MINI_CURSOR_CHANNEL = "mini:cursor";

/** Main → Settings renderers: the latest library snapshot. */
export const MINI_PET_LIBRARY_CHANNEL = "mini:pet:changed";
