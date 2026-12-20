import type { StudioClient } from "@omp-studio/client-contract";
import { FileDocument } from "./fileDocuments";
import { isUnresolved, type FileDocumentIdentity } from "./documentReducer";

const documents = new Map<string, FileDocument>();
const dirtyListeners = new Set<() => void>();
export function subscribeDirtyFiles(listener: () => void) {
  dirtyListeners.add(listener);
  return () => { dirtyListeners.delete(listener); };
}
export function fileDocumentKey(target: string | null, file: FileDocumentIdentity, preview: boolean, binding?: string) {
  return JSON.stringify([preview, target, file.workspaceId, file.source ?? "workspace", file.id, preview ? "preview" : binding]);
}
export function getFileDocument(target: string | null, file: FileDocumentIdentity, client: () => Promise<StudioClient>, preview: boolean, binding?: string): FileDocument {
  const key = fileDocumentKey(target, file, preview, binding);
  const current = documents.get(key) ?? [...documents.values()].find(item => item.target === target && item.preview === preview &&
    fileDocumentKey(item.target, item.getSnapshot().file, preview, item.bindingKey) === key);
  if (current) {
    current.client = client;
    documents.set(key, current);
    current.syncIdentity(file);
    return current;
  }
  const document = new FileDocument(file, client, preview, target, binding);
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
