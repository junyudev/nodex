import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** Request URLs can include arbitrarily large or private payloads. Cache only their digest. */
export const imageSourceIdentity = (source: string): string =>
  bytesToHex(sha256(utf8ToBytes(source)));
