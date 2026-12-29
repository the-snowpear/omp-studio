import type { InputPreferences, RichTextPart } from "@omp-studio/studio-protocol";
import { executionTargetLabel } from "../workspaces/remoteStatus";
import { hasSerializedReference } from "./serialize";
import { isSessionIdCandidate, parseSessionUri } from "./sessionUri";
import { pasteNeedsSecrets, protectLargePaste } from "./secretPaste";
import type { SecretsChannel } from "./useSecretsChannel";

export type PasteChoice = "wrapped" | "file" | "inline" | "editable" | "images" | "cancel";
export type PastePrompt = {
  lines: number;
  canFile: boolean;
  remote?: string;
  automatic?: boolean;
  secretProtected?: boolean;
  needsProtection?: boolean;
  imagePaths?: boolean;
};

type Target = { id: string | null; kind: "local" | "ssh" | "wsl"; name: string };

/** The Web client talks to its page origin, which need not be the user's computer. */
export function remotePasteTarget(target: Target, web?: Pick<Location, "hostname" | "host">): string | undefined {
  if (target.id !== null) return executionTargetLabel(target.kind, target.name || target.id);
  if (web && !/^(?:localhost|127(?:\.\d+){3}|\[::1\])$/iu.test(web.hostname)) return `Web · ${web.host}`;
  return undefined;
}

export function largePastePlan(plain: string, preferences: InputPreferences, copiedIdentity?: (text: string) => unknown) {
  const auto = preferences["paste.autoFileThreshold"] ?? 0;
  const menu = preferences["paste.largeMenuThreshold"];
  if (!plain || (!auto && !menu) || hasSerializedReference(plain)) return;
  const text = plain.replace(/\r\n?/gu, "\n");
  let lines = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines++;
  const autoFile = auto > 0 && lines > auto;
  const offerMenu = menu > 0 && lines >= menu;
  if (!autoFile && !offerMenu) return;
  const trimmed = text.trim();
  if (parseSessionUri(trimmed) || isSessionIdCandidate(trimmed) || copiedIdentity?.(trimmed)) return;
  return { text, lines, autoFile, offerMenu };
}

export type LargePastePlan = NonNullable<ReturnType<typeof largePastePlan>>;
type LargePasteResult = { choice: PasteChoice; safe?: readonly RichTextPart[]; sessionId?: string };

/** A remote file choice grants this paste only. Inline and cancel never authorize a detector round trip. */
export async function resolveLargePaste(plan: LargePastePlan, options: {
  remote: string | undefined;
  canFile: boolean;
  channel: SecretsChannel | undefined;
  prepare: (() => Promise<SecretsChannel | undefined>) | undefined;
  current: () => boolean;
  ask: (prompt: PastePrompt) => Promise<PasteChoice>;
}): Promise<LargePasteResult | undefined> {
  const { text, lines, autoFile, offerMenu } = plan;
  const { remote, canFile, current, ask } = options;
  const needsProtection = await pasteNeedsSecrets(text, null);
  if (!current()) return;
  if (remote) {
    if (!needsProtection && !offerMenu && !canFile) return { choice: "inline" };
    const choice = await ask({ lines, remote, canFile: canFile && !needsProtection, automatic: autoFile && canFile, needsProtection });
    if (!current() || choice === "cancel") return;
    if (choice !== "file" && !needsProtection) return { choice };
  }

  const channel = options.channel ?? (needsProtection ? await options.prepare?.() : undefined);
  if (!current()) return;
  const protectedPaste = await protectLargePaste(text, needsProtection, channel);
  if (!current()) return;
  if (remote) return protectedPaste ? { choice: "inline", ...protectedPaste } : { choice: "file" };
  if (autoFile && canFile && !protectedPaste) return { choice: "file" };
  const choice = offerMenu ? await ask({ lines, canFile: canFile && !protectedPaste, secretProtected: !!protectedPaste }) : "inline";
  if (!current() || choice === "cancel") return;
  return { choice, ...protectedPaste };
}
