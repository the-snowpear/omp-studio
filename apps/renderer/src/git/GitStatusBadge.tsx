import { useI18n } from "../i18n";
import { GIT_STATUS_META, type TreeGitStatus } from "./treeStatus";

/** Pair the visible status letter with a localized screen reader label. */
export function GitStatusBadge({ status }: { status: TreeGitStatus | undefined }) {
  const { resolvedLanguage } = useI18n();
  if (!status) return null;
  const meta = GIT_STATUS_META[status];
  return (
    <span className={`fstat ${meta.className}`}>
      <span aria-hidden="true">{meta.letter}</span>
      <span className="sr-only"> {meta[resolvedLanguage]}</span>
    </span>
  );
}
