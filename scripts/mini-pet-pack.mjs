import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const flags = [
  "parts",
  "character",
  "id",
  "name",
  "author",
  "source",
  "source-url",
  "license",
  "version",
  "out",
];
const usage = `Usage: node scripts/mini-pet-pack.mjs ${flags.map((flag) => `--${flag} <value>`).join(" ")}`;
const require = createRequire(import.meta.url);
const scriptDir = fileURLToPath(new URL(".", import.meta.url));

function loadSharp() {
  try {
    require.resolve("sharp");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    return null;
  }
  return require("sharp");
}

function readJson(path) {
  return readFile(path, "utf8").then(JSON.parse);
}

async function loadSchema() {
  const bundle = await build({
    stdin: {
      contents: `
        export { MAX_LAYER_PIXELS, MAX_TEXTURE_SIDE, parsePetCharacter } from "../src/renderer/features/mini/pet/engine/character";
        export { MINI_PET_FORMAT, MINI_PET_ID_PATTERN, MINI_PET_MAX_BYTES, MINI_PET_MAX_LAYERS } from "../src/shared/mini-pet";
      `,
      resolveDir: scriptDir,
    },
    platform: "node",
    format: "esm",
    bundle: true,
    write: false,
  });
  const encoded = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

async function packLayer(dir, part, maxSide, sharp) {
  const { name, file, x, y, width, height } = part;
  if (
    typeof file !== "string" ||
    !/^[a-zA-Z0-9_-]+\.png$/.test(file) ||
    ![x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 8192) ||
    ![width, height].every((value) => Number.isInteger(value) && value > 0 && value <= maxSide)
  )
    throw new Error(`Invalid layer in the manifest: ${name}`);
  const png = await readFile(resolve(dir, file));
  if (
    png.length < 24 ||
    !png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
    png.toString("ascii", 12, 16) !== "IHDR" ||
    png.readUInt32BE(16) !== width ||
    png.readUInt32BE(20) !== height
  )
    throw new Error(`PNG dimensions do not match the manifest: ${file}`);
  const bytes = sharp
    ? await sharp(png, { limitInputPixels: maxSide ** 2 })
        .webp({ lossless: true })
        .toBuffer()
    : png;
  return {
    name,
    x,
    y,
    width,
    height,
    image: `data:image/${sharp ? "webp" : "png"};base64,${bytes.toString("base64")}`,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(flags.map((flag) => [flag, { type: "string" }])),
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  if (flags.some((flag) => !values[flag]?.trim())) throw new Error(usage);
  const { parts, id, name, author, source, license, out } = values;
  const sourceUrl = values["source-url"];
  const version = Number(values.version);
  const {
    MAX_LAYER_PIXELS,
    MAX_TEXTURE_SIDE,
    MINI_PET_FORMAT,
    MINI_PET_ID_PATTERN,
    MINI_PET_MAX_BYTES,
    MINI_PET_MAX_LAYERS,
    parsePetCharacter,
  } = await loadSchema();
  if (MINI_PET_ID_PATTERN.exec(id)?.[0] !== id || id.length > 128)
    throw new Error("Invalid Pet ID");
  if (!/^\d+$/.test(values.version) || !Number.isSafeInteger(version))
    throw new Error("Version must be a nonnegative integer");
  if (
    name.length > 256 ||
    author.length > 256 ||
    source.length > 512 ||
    license.length > 2048 ||
    sourceUrl.length > 2048
  ) {
    throw new Error("Pet metadata exceeds the file limits");
  }
  const link = URL.parse(sourceUrl);
  if (!link || (link.protocol !== "http:" && link.protocol !== "https:"))
    throw new Error("Source URL must be HTTP or HTTPS");

  const [data, manifest] = await Promise.all([
    readJson(values.character),
    readJson(resolve(parts, "manifest.json")),
  ]);
  const character = parsePetCharacter(data);
  if (!character) throw new Error("Invalid Pet character data");
  if (!manifest || !Array.isArray(manifest.parts) || !Array.isArray(manifest.alternates ?? []))
    throw new Error("Invalid parts manifest");
  const entries = [...manifest.parts, ...(manifest.alternates ?? [])];
  const expected = new Set(
    character.layers
      .filter(({ role }) => role !== "faceUnder" && role !== "faceOver")
      .map(({ name }) => name),
  );
  if (
    !entries.length ||
    entries.length > MINI_PET_MAX_LAYERS ||
    entries.length !== expected.size ||
    entries.some((entry) => !entry || !expected.delete(entry.name))
  ) {
    throw new Error("Manifest layers do not match the character");
  }

  const sharp = loadSharp();
  const layers = [];
  let pixels = 0;
  for (const entry of entries) {
    const layer = await packLayer(parts, entry, MAX_TEXTURE_SIDE, sharp);
    pixels += layer.width * layer.height;
    if (pixels > MAX_LAYER_PIXELS) throw new Error("Pet layers exceed the total pixel limit");
    layers.push(layer);
  }
  const pet = {
    format: MINI_PET_FORMAT,
    id,
    name,
    version,
    credit: { author, source, sourceUrl, license },
    character,
    layers,
  };
  const file = Buffer.from(`${JSON.stringify(pet)}\n`);
  if (file.length > MINI_PET_MAX_BYTES) throw new Error("Pet exceeds the file size limit");
  await writeFile(out, file);
  const sha256 = createHash("sha256").update(file).digest("hex");
  process.stdout.write(`${out}\n${file.length} bytes\nsha256 ${sha256}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
