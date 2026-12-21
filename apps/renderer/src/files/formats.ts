import { basename, resolveLanguage } from "../languages/resolve";
import { languageName } from "../languages/catalog";

type FileKind = "text" | "markdown" | "pdf" | "image" | "audio" | "video" | "spreadsheet" | "office";
export function extension(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}
export function fileKind(name: string): FileKind {
  const ext = extension(name);
  if (["md", "markdown", "mdx"].includes(ext)) return "markdown";
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(ext)) return "image";
  if (["mp4", "m4v", "webm", "mov", "mkv", "avi", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "ogg", "opus", "flac", "m4a", "aac"].includes(ext)) return "audio";
  if (["xls", "xlsx", "xlsm", "xlsb", "ods", "csv", "tsv"].includes(ext)) return "spreadsheet";
  if (["doc", "docx", "docm", "odt", "rtf", "ppt", "pptx", "pptm", "odp"].includes(ext)) return "office";
  return "text";
}
export const textEditable = (name: string) => ["text", "markdown"].includes(fileKind(name)) || ["csv", "tsv"].includes(extension(name));
// Badges describe file formats. A manual syntax override never changes the viewer or permissions.
const formats: Record<string, [string, string, string]> = {
  log: ["Log", "LOG", "gray"], lock: ["Lock", "LOCK", "gray"],
  env: ["Env", "ENV", "gray"], svg: ["SVG", "SVG", "amber"], csv: ["CSV", "CSV", "green"], tsv: ["TSV", "TSV", "green"],
  rtf: ["RTF", "RTF", "blue"], pdf: ["PDF", "PDF", "red"],
};
for (const ext of ["xls", "xlsx", "xlsm", "xlsb"]) formats[ext] = ["Excel", ext.toUpperCase(), "green"];
for (const ext of ["doc", "docx", "docm"]) formats[ext] = ["Word", ext.toUpperCase(), "blue"];
for (const ext of ["ppt", "pptx", "pptm"]) formats[ext] = ["PowerPoint", ext.toUpperCase(), "amber"];
const tones: Record<string, string> = {
  javascript: "amber", jsx: "amber", json: "amber", jsonc: "amber", rust: "amber", sql: "amber", xml: "amber",
  shellscript: "green", vue: "green", yaml: "red", toml: "red", java: "red", html: "red", svelte: "red", ruby: "red",
  kotlin: "accent", csharp: "accent", css: "accent", scss: "accent", less: "accent", plaintext: "gray",
};
const symbols: Record<string, string> = {
  json: "{ }", jsonc: "{ }", yaml: "YML", shellscript: "SH", powershell: "PS", docker: "DKR", make: "MK",
  cpp: "C++", csharp: "C#", cmake: "CMK", svelte: "SV", markdown: "MD",
};
const viewers = {
  image: ["图像", "Image", "IMG", "green"], audio: ["音频", "Audio", "AUD", "accent"],
  video: ["视频", "Video", "VID", "accent"], office: ["文档", "Document", "DOC", "blue"],
  spreadsheet: ["表格", "Spreadsheet", "XLS", "green"],
} as const;

export function fileBadge(path: string, zh: boolean): { label: string; badge: string; tone: string } {
  const name = basename(path), ext = extension(name), kind = fileKind(name);
  if (/^\.git(ignore|attributes)$/.test(name)) return { label: "Git", badge: "GIT", tone: "red" };
  if (Object.hasOwn(formats, ext)) {
    const [label, badge, tone] = formats[ext]!;
    return { label: zh && ext === "log" ? "日志" : label, badge, tone };
  }
  if (kind !== "text" && kind !== "markdown" && kind !== "pdf") {
    const [cn, en, badge, tone] = viewers[kind];
    return { label: zh ? cn : en, badge, tone };
  }
  const { language } = resolveLanguage(name);
  const badge = (ext || language?.name || "?").toUpperCase().slice(0, 4);
  if (!language) return { label: ext ? "." + ext : (zh ? "未识别" : "Unrecognized"), badge, tone: "gray" };
  return { label: languageName(language, zh), badge: symbols[language.id] ?? badge, tone: tones[language.id] ?? "blue" };
}
export function formatBytes(size: number | undefined): string {
  if (size === undefined || !Number.isFinite(size)) return "";
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB"]; let value = size / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
