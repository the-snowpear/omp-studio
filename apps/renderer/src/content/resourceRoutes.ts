import { createContext } from "react";
import type { ForgeRepository } from "@omp-studio/client-contract";
import { parseMergeRequestLink } from "../git/mrLink";
import type { IconName } from "../icons";

const icons = {
  local: "file", artifact: "file-code", omp: "book", attachment: "attach", conflict: "diff",
  git: "branch", mr: "pull-request", proc: "console", session: "message",
  agent: "bot", skill: "layers", pr: "pull-request", issue: "alert-c",
} as const satisfies Record<string, IconName>;
type Scheme = keyof typeof icons;
type Handler = (target: string) => void;

export interface ResourceRoutes {
  preview: boolean;
  read?: Handler | undefined;
  local?: Handler | undefined;
  file?: Handler | undefined;
  session?: Handler | undefined;
  agent?: Handler | undefined;
  skill?: Handler | undefined;
  forge?: ((ref: ForgeRef) => void) | undefined;
  hasAgent?: ((id: string) => boolean) | undefined;
  /** resource.read has no child-session selector. Never resolve a child's private URI against its parent. */
  child?: boolean;
}
export const InternalResourceRouter = createContext<ResourceRoutes | null>(null);

export const resourcePattern = new RegExp(
  "(?<![a-z0-9+./:-])[a-z][a-z0-9+.-]*://[^\\s<>\\])\"'\\\\，。；！？、）]*", "giu",
);

function resourceParts(uri: string) {
  const colon = uri.indexOf("://");
  if (colon < 1 || /[\u0000-\u0020\\<>"']/u.test(uri)) return;
  const scheme = uri.slice(0, colon).toLowerCase();
  if (Object.hasOwn(icons, scheme)) return { scheme: scheme as Scheme, value: uri.slice(colon + 3) };
}

export function isResourceUri(uri: string) {
  return resourceParts(uri) !== undefined;
}

/** File links and search citations can reference Studio readers, never workspace actions. */
export function isResourceCitation(uri: string) {
  const parts = resourceParts(uri);
  if (!parts?.value) return false;
  if (parts.scheme === "mr") return parseMergeRequestLink(uri) !== undefined;
  return parts.scheme === "git" || parts.scheme === "proc" || parts.scheme === "session";
}

export type ForgeRef = { kind: "pr" | "issue"; project?: string; number?: string; diff?: boolean };

function parseForge(kind: ForgeRef["kind"], value: string): ForgeRef | undefined {
  const path = value.split(/[?#]/, 1)[0]!.replace(/\/$/u, "");
  if (!path) return { kind };
  const parts = path.split("/");
  const ref: ForgeRef = { kind };
  if (parts.length >= 2 && !(parts[1] === "diff" && /^\d+$/u.test(parts[0]!))) {
    const project = parts.splice(0, 2).join("/");
    if (!/^[a-z0-9][\w.-]*\/[a-z0-9_][\w.-]*$/iu.test(project)) return;
    ref.project = project;
  }
  if (!parts.length) return ref;
  const number = parts.shift()!;
  if (!/^[1-9]\d*$/u.test(number)) return;
  if (!parts.length) return { ...ref, number };
  if (kind === "pr" && /^diff(?:\/(?:all|[1-9]\d*))?$/u.test(parts.join("/"))) return { ...ref, number, diff: true };
}

/** Only construct HTTPS links from a known Forge project. Never forward an internal scheme to the shell. */
export function forgeUrl(ref: ForgeRef, repository?: ForgeRepository): string | undefined {
  const project = ref.project ?? repository?.ownerRepo;
  if (!project) return;
  const host = ref.project ? "github.com" : repository?.host;
  if (!host || !/^[\w.-]+(?::\d+)?$/u.test(host)) return;
  const section = ref.kind === "issue" ? "issues" : ref.number ? "pull" : "pulls";
  return "https://" + host + "/" + project + "/" + section + (ref.number ? "/" + ref.number : "") + (ref.diff ? "/files" : "");
}

export function resourceAction(uri: string, routes: ResourceRoutes, readOnly: boolean) {
  const parts = resourceParts(uri);
  if (!parts) return;
  const { scheme, value } = parts;
  const icon = icons[scheme];
  const open = (handler: Handler | undefined, target = value) => handler ? { icon, run: () => handler(target) } : undefined;
  const read = () => open(routes.read, scheme + "://" + value);
  const privateResource = routes.child && !routes.preview;
  switch (scheme) {
    case "agent":
      return !readOnly && value && (!routes.hasAgent || routes.hasAgent(value)) ? open(routes.agent) : undefined;
    case "skill":
      return !readOnly && value ? open(routes.skill, value.replace(/\/SKILL\.md$/iu, "")) : undefined;
    case "session":
      return !readOnly && routes.session && /^[\w-]+$/u.test(value) ? open(routes.session) : read();
    case "pr": case "issue": {
      if (readOnly || routes.preview) return;
      const ref = parseForge(scheme, value);
      if (!ref) return;
      const href = forgeUrl(ref);
      if (href) return { icon, href };
      const forge = routes.forge;
      return forge ? { icon, run: () => forge(ref) } : undefined;
    }
    case "mr": return parseMergeRequestLink(uri) ? read() : undefined;
    case "artifact": return !privateResource && /^\d+$/u.test(value) ? read() : undefined;
    case "local": {
      if (!value || privateResource) return;
      if (readOnly || /\.log$/iu.test(value)) return read();
      if (routes.local) return open(routes.local);
      if (routes.read) return read();
      // An offline workspace fallback is relative to this document's owner.
      if (/^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:$|\/)/iu.test(value)) return;
      return open(routes.file);
    }
    case "attachment": case "conflict": case "proc": return privateResource ? undefined : read();
    case "omp": case "git": return read();
  }
}
