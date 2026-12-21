import type { GitCommitDiffReadModel, GitDiffReadModel } from "@omp-studio/client-contract";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { GitPatch } from "./GitPatch";
import { patchFor } from "./parsePatch";

export function DiffFailure({ cause, retry }: { cause: unknown; retry: () => void }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const tooLarge = cause && typeof cause === "object" && "reason" in cause && cause.reason === "diffTooLarge";
  const title = tooLarge ? (zh ? "补丁超过 2 MiB，请在外部 Git 工具中查看。" : "Patch exceeds 2 MiB. Use an external Git client.")
    : (zh ? "无法读取差异" : "Unable to read diff");
  const detail = tooLarge ? "" : hostErrorMessage(cause, "");
  return <div className="empty" role="alert"><p>{title}</p>{detail && <p>{detail}</p>}
    <button className="btn small outline" onClick={retry}>{zh ? "重试" : "Retry"}</button>
  </div>;
}

export function GitDiffBody({ diff, split, untracked }: {
  diff: GitDiffReadModel | GitCommitDiffReadModel; split: boolean; untracked?: boolean | undefined;
}) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  if (diff.binary) return <div className="empty">{zh ? "二进制文件，无法显示文本差异。" : "Binary file. No textual diff is available."}</div>;
  if (!diff.patch) return <div className="empty">{diff.truncated ? t("common.truncated") :
    untracked || ("untracked" in diff && diff.untracked) ? t("git.untrackedNoDiff") : t("git.noDiff")}</div>;
  const parsed = patchFor(diff);
  return <>
    {parsed.headers.has("rename") && <div className="diff-head-row">{zh ? "文件已改名" : "File renamed"}</div>}
    {parsed.headers.has("mode") && <div className="diff-head-row">{zh ? "文件模式变更" : "File mode changed"}</div>}
    <GitPatch path={diff.path} parsed={parsed} split={split} />
  </>;
}
