import { describe, expect, test } from "vitest";
import { MINI_PET_MAX_BYTES, MINI_PET_MAX_LAYERS } from "./mini-pet";
import { parseMiniPetCatalog, validateMiniPetFile } from "./mini-pet-validation";

const layer = {
  name: "body",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  image: "data:image/png;base64,AA==",
};
const pet = {
  format: 1,
  id: "small-cat",
  name: "Small Cat",
  version: 1,
  credit: { author: "Cat Artist", license: "Public domain" },
  character: {},
  layers: [layer],
};

describe("Mini Pet file validation", () => {
  test("accepts a minimal file and hands the character through", () => {
    const file = { ...pet, character: { example: ["opaque", 3] } };
    expect(validateMiniPetFile(new TextEncoder().encode(JSON.stringify(file)))).toEqual(file);
  });

  test.each([
    ["too large", () => new Uint8Array(MINI_PET_MAX_BYTES + 1)],
    ["bad id", () => JSON.stringify({ ...pet, id: "../cat" })],
    [
      "non-image data",
      () => JSON.stringify({ ...pet, layers: [{ ...layer, image: "data:text/html;base64,AA==" }] }),
    ],
    [
      "malformed base64",
      () => JSON.stringify({ ...pet, layers: [{ ...layer, image: "data:image/png;base64,A!==" }] }),
    ],
    ["non-finite geometry", () => JSON.stringify(pet).replace('"x":0', '"x":1e999')],
    [
      "extra layers",
      () => JSON.stringify({ ...pet, layers: Array(MINI_PET_MAX_LAYERS + 1).fill(layer) }),
    ],
    [
      "unsafe credit URL",
      () => JSON.stringify({ ...pet, credit: { ...pet.credit, sourceUrl: "javascript:alert(1)" } }),
    ],
    ["array character", () => JSON.stringify({ ...pet, character: [] })],
  ] as const)("rejects %s", (_kind, input) => {
    expect(() => validateMiniPetFile(input())).toThrow();
  });
});

describe("Mini Pet catalogs", () => {
  const catalogUrl = new URL("https://example.com/mini-pets/catalog.json");
  const entry = {
    id: pet.id,
    name: pet.name,
    version: pet.version,
    credit: pet.credit,
    bytes: 300,
    sha256: "A".repeat(64),
  };
  const catalog = (url: string) => JSON.stringify({ pets: [{ ...entry, url }] });

  test("validates entries and resolves URLs against the catalog", () => {
    expect(parseMiniPetCatalog(catalog("./cat.nodexpet"), catalogUrl)).toEqual([
      { ...entry, sha256: "a".repeat(64), url: "https://example.com/mini-pets/cat.nodexpet" },
    ]);
    expect(() =>
      parseMiniPetCatalog(
        JSON.stringify({ pets: [{ ...entry, sha256: "invalid", url: "/cat" }] }),
        catalogUrl,
      ),
    ).toThrow();
  });

  test("accepts only HTTPS and permits local files only with the override", () => {
    for (const url of ["http://example.com/cat", "file:///cat", "https://user@example.com/cat"]) {
      expect(() => parseMiniPetCatalog(catalog(url), catalogUrl)).toThrow();
    }
    const local = new URL("file:///fixtures/catalog.json");
    expect(parseMiniPetCatalog(catalog("cat.nodexpet"), local, true)[0]?.url).toBe(
      "file:///fixtures/cat.nodexpet",
    );
    expect(() =>
      parseMiniPetCatalog(catalog("file://host/fixtures/cat.nodexpet"), local, true),
    ).toThrow();
  });
});
