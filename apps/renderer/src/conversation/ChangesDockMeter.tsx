import { hasIncompleteChanges } from "./tools/extractChanges";
import { useMemo } from "react";
import { DockPanelMeter, type PanelStatusCount, type PanelStatusMeter } from "../dock/panelMeters";
import { useI18n } from "../i18n";
import { getPreviewChanges } from "../preview/fixtures";
import { usePreviewMode } from "../preview/PreviewContext";
import type { TimelineRow } from "./conversationViewModel";
import { sessionChangeScope, SESSION_CHANGE_LAST_ID, type TurnFileChange } from "./turnChanges";

type ChangeRow = Pick<TurnFileChange, "path" | "add" | "del" | "status" | "partial" | "replacements" | "linesUnknown">;

export type ChangesDockMeterInput = {
  /** 与面板默认口径一致：最近一轮的改动文件。 */
  files: readonly ChangeRow[];
  incomplete?: boolean;
  preview: boolean;
  marks: boolean;
  zh: boolean;
};

/** 折叠的 Changes 卡显示最近一轮的行数增减，展开后仍是逐文件 diff。 */
export function buildChangesDockMeter({ files, incomplete = false, preview, marks, zh }: ChangesDockMeterInput): PanelStatusMeter {
  const add = files.reduce((sum, file) => sum + file.add, 0);
  const del = files.reduce((sum, file) => sum + file.del, 0);
  const demo = preview && marks ? (zh ? "演示" : "Demo") : "";
  const unknown = zh ? "变更记录不完整" : "Incomplete changes";
  const emptyLabel = incomplete ? unknown : zh ? "本轮无改动" : "No changes";
  const counts: PanelStatusCount[] = add > 0 || del > 0
    ? [
        ...(add > 0 ? [{ id: "add", count: add, color: "var(--green)", label: "", prefix: "+" }] : []),
        ...(del > 0 ? [{ id: "del", count: del, color: "var(--red)", label: "", prefix: "−" }] : []),
      ]
    : files.length > 0
      // 只有二进制/重命名这类没有行数的改动时，退回文件数，别显示成「无改动」。
      ? [{ id: "files", count: files.length, color: "var(--text-3)", label: zh ? "个文件" : "files" }]
      : [];
  const fileCount = files.length === 0 ? emptyLabel : zh ? `${files.length} 个文件` : `${files.length} ${files.length === 1 ? "file" : "files"}`;
  const delta = add > 0 || del > 0 ? `${add > 0 ? `+${add}` : ""}${add > 0 && del > 0 ? " " : ""}${del > 0 ? `−${del}` : ""}` : undefined;
  const partial = files.some(file => file.partial) ? (zh ? "部分完成" : "Partial") : "";
  const label = [fileCount, delta, partial, incomplete && files.length && unknown, demo].filter(Boolean).join(" · ");
  const rows = files.slice(0, 8).map(file => {
    const size = file.replacements !== undefined ? (zh ? `替换 ${file.replacements} 处` : `${file.replacements} replacements`)
      : file.linesUnknown ? (zh ? "行数未知" : "Line counts unavailable") : "";
    const path = file.path + (file.add ? ` +${file.add}` : "") + (file.del ? ` −${file.del}` : "");
    return [path, file.status === "deleted" && (zh ? "已删除" : "Deleted"), size,
      file.partial && (zh ? "部分完成" : "Partial")].filter(Boolean).join(" · ");
  });
  return {
    kind: "status", total: add + del || files.length, counts, emptyLabel, stale: false,
    tone: "normal", label,
    badge: files.length,
    ...(delta === undefined ? {} : { note: fileCount }),
    detail: [
      `${zh ? "最近一轮" : "Latest turn"} · ${label}`,
      ...rows,
      files.length > rows.length ? "…" : undefined,
    ].filter(Boolean).join("\n"),
  };
}

/** 挂在对话区：折叠卡不挂载 Changes 正文，摘要直接读会话时间线。 */
export function ChangesDockMeter({ rows }: { rows: readonly TimelineRow[] }) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const meter = useMemo(() => {
    if (preview) {
      const files = getPreviewChanges(zh).turn.map(row => ({ path: row.file, add: row.add, del: row.del }));
      return buildChangesDockMeter({ files, preview, marks, zh });
    }
    const scope = sessionChangeScope(rows, SESSION_CHANGE_LAST_ID, zh);
    return buildChangesDockMeter({ files: scope.files, incomplete: hasIncompleteChanges(scope.segments), preview, marks, zh });
  }, [preview, rows, zh, marks]);
  return <DockPanelMeter id="changes" value={meter} />;
}
