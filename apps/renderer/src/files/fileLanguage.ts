import { useMemo, useSyncExternalStore } from "react";
import { associationKey, useAssociations } from "../languages/associations";
import { matchingRule, resolveLanguage } from "../languages/resolve";
import type { FileDocument, FileDocumentSnapshot } from "./fileDocuments";

export function useFileLanguage(session: FileDocument, state: FileDocumentSnapshot, insensitive: boolean) {
  const manual = useSyncExternalStore(session.onLanguageChange, session.language);
  const scope = state.file.source ? undefined : associationKey(state.installation, session.target, state.file.workspaceId, session.preview);
  const rules = useAssociations(scope);
  const path = state.file.path;
  return useMemo(() => {
    const firstLine = state.base.sliceString(0, Math.min(200, state.base.length)).split("\n", 1)[0];
    const decision = resolveLanguage(path, { manual, rules, firstLine, insensitive });
    return { ...decision, manual, scope, rules, insensitive, match: matchingRule(path, rules, insensitive) };
  }, [path, state.base, manual, rules, scope, insensitive]);
}
export type FileLanguage = ReturnType<typeof useFileLanguage>;
export type SyntaxStatus = "loading" | "active" | "failed" | "overBudget" | "none";
