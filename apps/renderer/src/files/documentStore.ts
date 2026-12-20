import type { StudioClient } from "@omp-studio/client-contract";
import { FileDocument } from "./fileDocuments";
import { isUnresolved, type FileDocumentIdentity } from "./documentReducer";

const documents = new Map<string, FileDocument>();
const dirtyListeners = new Set<() => void>();
export function subscribeDirtyFiles(listener: () => void) {
  dirtyListeners.add(listener);
  return () => { dirtyListeners.delete(listener); };
}
export function fileDocumentKey(target: string | null, file: FileDocumentIdentity, preview: boolean) {
  return JSON.stringify([preview, target, file.workspaceId, file.source ?? "workspace", file.id]);
}
export function getFileDocument(target: string | null, file: FileDocumentIdentity, client: () => Promise<StudioClient>, preview: boolean): FileDocument {
  const key = fileDocumentKey(target, file, preview);
  const current = documents.get(key);
  if (current) {
    current.client = client;
    current.syncIdentity(file);
    return current;
  }
  const document = new FileDocument(file, client, preview, target);
  documents.set(key, document);
  if (!preview) document.subscribeStatus(() => { for (const listener of dirtyListeners) listener(); });
  return document;
}
export function dirtyFileDocuments() {
  return [...new Set(documents.values())].filter(item => !item.preview && isUnresolved(item.getSnapshot()));
}
export function releaseFileDocument(document: FileDocument) {
  if (isUnresolved(document.getSnapshot())) return;
  for (const [key, value] of documents) if (value === document) documents.delete(key);
  document.dispose();
}
