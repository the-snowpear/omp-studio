import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** A discovered file ID or a legacy name-based selector. */
export type SkillSelector =
  | { readonly fileId: string }
  | { readonly name: string; readonly scope?: "user" | "project" };

const WINDOWS_PATH = /^(?:\\\\\?\\(?:UNC\\|[A-Za-z]:[/\\])|[A-Za-z]:[/\\]|\\\\)/;
const MAC_PRIVATE_ALIAS = /^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/u;

function normalizeSkillPath(filePath: string): string {
  if (WINDOWS_PATH.test(filePath)) {
    let normalized = filePath.replaceAll("\\", "/");
    if (/^\/\/\?\/unc\//i.test(normalized)) normalized = `//${normalized.slice(8)}`;
    else if (/^\/\/\?\/[A-Za-z]:\//.test(normalized)) normalized = normalized.slice(4);
    const prefix = normalized.startsWith("//") ? "//" : "";
    const rest = normalized.slice(prefix.length).replace(/\/+/g, "/");
    return `${prefix}${rest}`.toLowerCase();
  }
  return filePath.replace(/\/+/g, "/").replace(MAC_PRIVATE_ALIAS, "").normalize("NFC");
}

/** Compare Host and Runtime file identities without publishing Host paths. */
export function skillFileId(filePath: string): string {
  return bytesToHex(sha256(utf8ToBytes(normalizeSkillPath(filePath))));
}
