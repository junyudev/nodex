import { z } from "zod";
import {
  MINI_PET_FORMAT,
  isMiniPetId,
  MINI_PET_MAX_BYTES,
  MINI_PET_MAX_LAYERS,
  type MiniPetCatalogEntry,
  type MiniPetFile,
} from "./mini-pet";

export const MINI_PET_CATALOG_MAX_BYTES = 2 * 1024 * 1024;

export const MiniPetIdSchema = z.string().refine(isMiniPetId);

function boundedText(max: number) {
  return z
    .string()
    .max(max)
    .refine((text) => text.trim().length > 0);
}

function isRasterDataUrl(value: string): boolean {
  const header = /^data:image\/(?:webp|png);base64,/.exec(value)?.[0];
  if (!header) return false;
  const encoded = value.slice(header.length);
  if (encoded.length === 0 || encoded.length % 4 !== 0) return false;
  const body = encoded.replace(/={1,2}$/, "");
  return !/[^A-Za-z0-9+/]/.test(body);
}

function isWebSourceUrl(value: string): boolean {
  const url = URL.parse(value);
  return url !== null && (url.protocol === "https:" || url.protocol === "http:");
}

const Credit = z.strictObject({
  author: boundedText(256),
  source: boundedText(512).optional(),
  sourceUrl: boundedText(2048).refine(isWebSourceUrl).optional(),
  license: boundedText(2048),
});
const PetMetadata = {
  id: MiniPetIdSchema,
  name: boundedText(256),
  version: z.number().int().nonnegative(),
  credit: Credit,
};
const Coordinate = z.number().min(0).max(8192);
const Layer = z.strictObject({
  name: boundedText(128),
  x: Coordinate,
  y: Coordinate,
  width: Coordinate.positive(),
  height: Coordinate.positive(),
  image: z.string().refine(isRasterDataUrl),
});
const Pet = z.strictObject({
  ...PetMetadata,
  format: z.literal(MINI_PET_FORMAT),
  character: z.custom<object>(
    (value) => typeof value === "object" && value !== null && !Array.isArray(value),
  ),
  layers: z.array(Layer).min(1).max(MINI_PET_MAX_LAYERS),
});
const CatalogEntry = z.strictObject({
  ...PetMetadata,
  bytes: z.number().int().positive().max(MINI_PET_MAX_BYTES),
  preview: z
    .string()
    .max(256 * 1024)
    .refine(isRasterDataUrl)
    .optional(),
  url: boundedText(2048),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .length(64),
});
const Catalog = z.strictObject({ pets: z.array(CatalogEntry).max(128) });

function readJson(input: string | Uint8Array, maxBytes: number): unknown {
  if (
    (typeof input === "string" && input.length > maxBytes) ||
    (typeof input === "string" ? new TextEncoder().encode(input).length : input.byteLength) >
      maxBytes
  ) {
    throw new Error("The file exceeds the size limit.");
  }
  try {
    return JSON.parse(
      typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input),
    );
  } catch {
    throw new Error("The file is not valid UTF-8 JSON.");
  }
}

/** Validates the file envelope before Main admits its bytes. The puppet owns character validation. */
export function validateMiniPetFile(input: string | Uint8Array): MiniPetFile {
  const result = Pet.safeParse(readJson(input, MINI_PET_MAX_BYTES));
  if (!result.success) throw new Error("The file is not a valid Mini Pet.");
  return result.data;
}

/** Catalog URLs are public HTTPS, with local files available only through the development override. */
export function isMiniPetDownloadUrl(url: URL, allowFile: boolean): boolean {
  return (
    !url.username &&
    !url.password &&
    (url.protocol === "https:" || (allowFile && url.protocol === "file:" && !url.hostname))
  );
}

/** The catalog is a JSON object with a `pets` array of entries. */
export function parseMiniPetCatalog(
  input: string | Uint8Array,
  catalogUrl: URL,
  allowFile = false,
): readonly MiniPetCatalogEntry[] {
  const catalog = Catalog.parse(readJson(input, MINI_PET_CATALOG_MAX_BYTES));
  const ids = new Set<string>();
  return catalog.pets.map((entry) => {
    const url = URL.parse(entry.url, catalogUrl);
    if (!url || !isMiniPetDownloadUrl(url, allowFile)) {
      throw new Error("The Pet catalog contains an unsupported download URL.");
    }
    if (ids.has(entry.id)) throw new Error("The Pet catalog contains duplicate Pet ids.");
    ids.add(entry.id);
    return { ...entry, url: url.href, sha256: entry.sha256.toLowerCase() };
  });
}
