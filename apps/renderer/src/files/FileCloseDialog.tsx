import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { dirtyFileDocuments, subscribeDirtyFiles } from "./documentStore";
import { isUnresolved } from "./documentReducer";
import type { FileDocument } from "./fileDocuments";

type Request = { documents: FileDocument[]; resolve: (allow: boolean) => void; doc?: Document | undefined };
const queue: Request[] = [];
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const pending = (item: FileDocument) => isUnresolved(item.getSnapshot());
export function requestFileClose(documents: FileDocument[], doc?: Document): Promise<boolean> {
  const unresolved = [...new Set(documents)].filter(pending);
  if (!unresolved.length) return Promise.resolve(true);
  return new Promise(resolve => { queue.push({ documents: unresolved, resolve, doc }); notify(); });
}

function settle(request: Request, allow: boolean) {
  if (queue[0] !== request || allow && request.documents.some(pending)) return;
  queue.shift();
  request.resolve(allow);
  notify();
}

export function FileCloseDialog() {
  const fallbackDoc = useSurfaceDocument();
  const [, update] = useState(0);
  useEffect(() => { const changed = () => update(value => value + 1); listeners.add(changed); return () => { listeners.delete(changed); }; }, []);
  useEffect(() => {
    const api = globalThis.ompStudioChrome?.files;
    if (!api) {
      const before = (event: BeforeUnloadEvent) => {
        if (!dirtyFileDocuments().length) return;
        event.preventDefault();
        event.returnValue = "";
      };
      window.addEventListener("beforeunload", before);
      return () => window.removeEventListener("beforeunload", before);
    }
    const report = () => { void api.setDirty(dirtyFileDocuments().length); };
    report();
    const off = subscribeDirtyFiles(report);
    const close = api.onCloseRequested(id => {
      void requestFileClose(dirtyFileDocuments(), document).then(allow => api.finishClose(id, allow && !dirtyFileDocuments().length));
    });
    return () => { off(); close(); };
  }, []);
  const active = queue[0];
  if (!active) return null;
  const surface = active.doc && !active.doc.defaultView?.closed && active.doc.body ? active.doc : fallbackDoc;
  return createPortal(<CloseRequest request={active} surface={surface} />, surface.body);
}

function CloseRequest({ request, surface }: { request: Request; surface: Document }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [, update] = useState(0);
  const [failed, setFailed] = useState<Request>();
  useEffect(() => {
    const off = request.documents.map(item => item.subscribeStatus(() => update(value => value + 1)));
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); settle(request, false); }
    };
    surface.addEventListener("keydown", cancel);
    return () => { off.forEach(stop => stop()); surface.removeEventListener("keydown", cancel); };
  }, [request, surface]);
  const rows = request.documents.filter(pending).map(item => ({ item, state: item.getSnapshot() }));
  useEffect(() => { if (!rows.length) settle(request, true); }, [request, rows.length]);
  if (!rows.length) return null;
  const recovery = rows.some(row => row.state.recovery.length > 0);
  const saving = rows.some(row => row.state.saving);
  const verifying = rows.some(row => row.state.verifying);
  const discard = () => {
    for (const { item, state } of rows) item.discard(state.revision);
    settle(request, true);
  };
  const save = async () => {
    setFailed(undefined);
    if (verifying) {
      await Promise.all(rows.filter(row => row.state.verifying).map(row => row.item.refresh()));
    } else {
      const results = await Promise.all(rows.map(row => row.item.save()));
      if (!results.every(Boolean)) setFailed(request);
    }
    settle(request, true);
  };
  return <div className="file-dialog-backdrop"><section className="file-dialog" role="dialog" aria-modal="true" aria-label={zh ? "保存文件修改" : "Save file changes"}>
    <h3>{saving ? (zh ? "文件正在保存" : "Save in progress") : verifying ? (zh ? "尚未确认磁盘是否已更新" : "Save not confirmed") : (zh ? "保存文件修改？" : "Save changes to files?")}</h3>
    <p>{recovery ? (zh ? "请先回到文件窗口核对未同步的输入。" : "Check the unsynced input in the file window first.") : saving ? (zh ? "取消关闭不会停止写入。" : "Canceling close will not stop the write.") : verifying ? (zh ? "请重新核对，或返回文件窗口复制草稿。" : "Check again or return to the file to copy your draft.") : (zh ? "以下文件有未保存的内容。" : "The following files have unsaved changes.")}</p>
    <ul>{rows.map(({ state }, index) => <li key={index}>{state.file.path}</li>)}</ul>
    {failed === request && !verifying && <p role="alert">{zh ? "部分文件未保存，请返回文件窗口处理冲突或连接问题。" : "Some files could not be saved. Return to the file window to resolve conflicts or connection issues."}</p>}
    <footer>
      <button autoFocus className="btn outline" onClick={() => settle(request, false)}>{zh ? "取消" : "Cancel"}</button>
      {!saving && !verifying && !recovery && <button className="btn outline" onClick={discard}>{zh ? "不保存" : "Don't Save"}</button>}
      <button className="btn primary" disabled={saving || recovery || rows.some(row => row.state.reads.has("verify"))} onClick={() => void save()}>
        {saving ? (zh ? "正在保存…" : "Saving…") : verifying ? (zh ? "重新核对" : "Check again") : (zh ? "保存" : "Save")}
      </button>
    </footer>
  </section></div>;
}
