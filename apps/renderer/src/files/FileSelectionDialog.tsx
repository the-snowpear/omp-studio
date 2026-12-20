import { useEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import type { EditorController } from "./FileTextEditor";
import type { ContextDestination, FileViewerActions, InsertOutcome } from "./fileActions";
import { inspectFileBackend } from "./fileBackend";
import type { FileDocument, FileDocumentSnapshot } from "./fileDocuments";
import { diskLines, rangeLabel, SELECTION_LIMIT, selectionText, type FileSelection } from "./selectionContext";

type Captured = {
  destination: ContextDestination;
  snapshot: FileDocumentSnapshot;
  selection?: FileSelection;
  editor: EditorController | null;
  cancel: AbortController;
};
type Choice = "location" | "selection";
type Failure = Exclude<InsertOutcome, "inserted"> | "disk";

function asSelection(request: Captured & { selection: FileSelection }) {
  const { selection, snapshot, destination } = request;
  return { kind: "selection", name: snapshot.file.name, lines: [selection.from, selection.to] as const,
    text: selection.text, revision: snapshot.revision, targetId: destination.targetId,
    source: snapshot.dirty || snapshot.external || snapshot.write ? "draft" : "disk" } as const;
}
const messages = {
  blocked: ["当前无法安全加入，请缩小选区或检查目标权限。", "Cannot add safely. Shorten the selection or check destination permissions."],
  failed: ["检测或插入失败，未添加内容。请重试。", "Check or insertion failed. Nothing added. Try again."],
  cancelled: ["选区或目标已改变，请重新选择。", "Selection or destination changed. Select again."],
  disk: ["无法核实原磁盘版本，请刷新后重新选择。", "Original disk version unverified. Refresh and select again."],
} as const;

export function useFileContextInsert(session: FileDocument, editor: RefObject<EditorController | null>,
  actions: FileViewerActions | undefined, active: boolean, notice: (text: string) => void) {
  const zh = useI18n().resolvedLanguage === "zh";
  const latest = useRef(actions); latest.current = actions;
  const inFlight = useRef<Captured | undefined>(undefined);
  const [request, display] = useState<Captured>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const cancel = (focus = true) => {
    inFlight.current?.cancel.abort();
    inFlight.current = undefined;
    display(undefined); setFailure(undefined); setBusy(false);
    if (focus) editor.current?.focus();
  };
  useEffect(() => {
    if (!active) cancel(false);
    return () => { inFlight.current?.cancel.abort(); inFlight.current = undefined; };
  }, [active, session]);

  const valid = (item: Captured) => {
    if (item !== inFlight.current || item.cancel.signal.aborted || latest.current?.destination()?.owner !== item.destination.owner ||
      session.getSnapshot().blocked) return false;
    if (!item.selection) return true;
    const selected = editor.current?.selection();
    return editor.current === item.editor && session.getSnapshot().revision === item.snapshot.revision &&
      selected?.start === item.selection.start && selected.end === item.selection.end && !selected.multiple;
  };

  const send = async (item: Captured, choice: Choice) => {
    const { snapshot, destination, selection } = item;
    const { file } = snapshot;
    const owner = latest.current;
    if (!owner || !valid(item)) return "cancelled";
    if (session.target !== destination.targetId) return "blocked";
    if (selection && choice === "selection") {
      return owner.addContext(asSelection({ ...item, selection }), () => valid(item));
    }
    let path = file.path;
    const lines = selection && diskLines(snapshot, selection);
    if (selection && !lines) return "disk";
    const current = () => {
      if (!valid(item)) return false;
      const state = session.getSnapshot();
      return !selection || state.base === snapshot.base && state.file.version === file.version && !!diskLines(state, selection);
    };
    if (!session.preview) {
      const client = await session.client();
      if (!current()) return "cancelled";
      if (!file.source && destination.workspaceId !== file.workspaceId) {
        const projects = await client.query("projects.list", {}, item.cancel.signal);
        const root = projects.workspaces.find(project => project.workspaceId === file.workspaceId)?.root;
        if (!root) return "blocked";
        path = root.replace(/[\\/]+$/, "") + "/" + path;
      }
      if (selection) {
        try {
          const disk = await inspectFileBackend(client, file, item.cancel.signal);
          if (disk.id !== file.id || disk.version !== file.version) return "disk";
        } catch { return "disk"; }
      }
    }
    if (!current()) return "cancelled";
    return owner.addContext({ kind: "location", path, label: file.name, targetId: session.target, lines }, current);
  };
  const submit = async (item: Captured, choice: Choice) => {
    if (busy || item !== inFlight.current) return;
    setBusy(true); setFailure(undefined);
    const outcome = await send(item, choice).catch(() => "failed" as const);
    if (item !== inFlight.current) return;
    setBusy(false);
    if (outcome === "inserted") {
      cancel(false);
      notice(zh ? "已加入对话草稿" : "Added to conversation draft");
    } else if (!item.selection || outcome === "cancelled") {
      cancel(); notice(messages[outcome][zh ? 0 : 1]);
    } else {
      setFailure(outcome);
      display(item);
    }
  };
  const begin = (selection?: FileSelection, alwaysChoose = false) => {
    if (inFlight.current || !active) return;
    const destination = actions?.destination();
    if (!destination || destination.targetId !== session.target) {
      notice(zh ? "请先在同一主机打开目标对话。" : "Open a conversation on the same Host first."); return;
    }
    if (selection?.multiple) {
      notice(zh ? "请只选择一个连续片段。" : "Select one contiguous excerpt."); return;
    }
    const snapshot = session.getSnapshot();
    const item: Captured = { destination, snapshot, editor: editor.current, cancel: new AbortController(), ...(selection ? { selection } : {}) };
    inFlight.current = item;
    if (selection && (alwaysChoose || snapshot.dirty || !diskLines(snapshot, selection))) display(item);
    else void submit(item, "location");
  };

  const dialog = request?.selection && <FileSelectionDialog
    item={request} selected={request.selection} snapshot={session.getSnapshot()} busy={busy} failure={failure}
    close={() => cancel()} choose={choice => void submit(request, choice)} />;
  return { begin, dialog };
}

function FileSelectionDialog({ item, selected, snapshot, busy, failure, close, choose }: {
  item: Captured; selected: FileSelection; snapshot: FileDocumentSnapshot; busy: boolean;
  failure: Failure | undefined; close: () => void; choose: (choice: Choice) => void;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const source = asSelection({ ...item, selection: selected });
  const moved = snapshot.revision !== item.snapshot.revision;
  const lines = failure !== "disk" && !moved && snapshot.base === item.snapshot.base && diskLines(snapshot, selected);
  const large = selectionText(source, zh).length > SELECTION_LIMIT;
  const title = zh ? "添加到对话" : "Add to conversation";
  return <div className="file-selection-backdrop" onMouseDown={event => { if (event.currentTarget === event.target) close(); }}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
    <section className="file-selection-dialog" role="dialog" aria-modal="true" aria-label={title}>
      <header><strong>{title}</strong><button autoFocus className="icon-btn" aria-label={zh ? "取消" : "Cancel"} onClick={close}><Icon name="x" extra="sm" /></button></header>
      <p><span>{source.name} · {rangeLabel(source.lines)}</span><Icon name="arrow-r" extra="sm" /><span>{item.destination.title}</span></p>
      <button className="file-selection-action" disabled={busy || !lines} onClick={() => choose("location")}>
        <Icon name="file" /><span><strong>{zh ? "引用磁盘位置" : "Reference disk location"}{lines ? " · " + rangeLabel(lines) : ""}</strong>
          <small>{lines ? (zh ? "按磁盘文件定位，不包含未保存文字。文件以后仍可能变化。" : "Link to the file on disk. Unsaved edits are excluded and the file may change.")
            : (zh ? "所选文字无法完整对应到当前磁盘版本。" : "The selection cannot be mapped to the current file on disk.")}</small></span>
      </button>
      <button className="file-selection-action" disabled={busy || moved || large} onClick={() => choose("selection")}>
        <Icon name="code" /><span><strong>{zh ? "附上当前选区" : "Attach current selection"}</strong>
          <small>{large ? (zh ? "选区超出检测上限，请缩小后重试。" : "Selection exceeds the scanning limit. Select less text.")
            : (zh ? "仅附上选中的文字和来源，源文件保持原样。" : "Attach the selected text with its source. The file stays unchanged.")}</small></span>
      </button>
      {moved || failure ? <p role="alert">{messages[moved ? "cancelled" : failure!][zh ? 0 : 1]}</p> : null}
      <footer>{busy ? (zh ? "正在核对…" : "Checking…") : (zh ? "只加入草稿，不会自动发送。" : "Added to the draft only. Nothing is sent.")}</footer>
    </section>
  </div>;
}
