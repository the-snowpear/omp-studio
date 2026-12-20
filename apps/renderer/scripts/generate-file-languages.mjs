// Do not import the CM extension registry into the file tree or transcript.
import { languages } from "@codemirror/language-data";
import { writeFile } from "node:fs/promises";

const entries = languages.map(({ name, alias, extensions, filename }) =>
  "  " + JSON.stringify({ name, aliases: [...new Set(alias)], extensions,
    ...(filename && { pattern: filename.source, flags: filename.flags }) }) + ",");
const target = new URL("../src/languages/codeMirrorMetadata.ts", import.meta.url);
await writeFile(target, [
  "// Generated with node apps/renderer/scripts/generate-file-languages.mjs",
  "export const codeMirrorMetadata: { name: string; aliases: string[]; extensions: string[]; pattern?: string; flags?: string }[] = [",
  ...entries, "];", "",
].join("\n"));
