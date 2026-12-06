import { isMap, parseDocument, type Document } from "yaml";
import { hostText } from "./locale.js";
import { syncYamlDocument } from "./yaml-document.js";

type Scalar = string | number | boolean | null;

function editConfig(source: string, edit: (document: Document) => void): string {
  const document: Document = parseDocument(source, { prettyErrors: false });
  if (document.errors.length) {
    throw { code: "INVALID_ARGUMENT", message: document.errors[0]!.message };
  }
  if (document.contents !== null && !isMap(document.contents)) {
    throw { code: "INVALID_ARGUMENT", message: hostText("config.yml 必须是映射", "config.yml must be a mapping") };
  }
  if (!document.contents) document.contents = document.createNode({});
  edit(document);
  const output = document.toString({ lineWidth: 0 });
  return source.includes("\r\n") ? output.replace(/\n/g, "\r\n") : output;
}

export function upsertYamlRecordEntry(source: string, record: string, key: string, value: Scalar): string {
  return editConfig(source, document => {
    if (!isMap(document.get(record, true))) document.set(record, document.createNode({}));
    document.setIn([record, key], value);
  });
}

export function upsertNestedRecordList(source: string, record: string, key: string, items: readonly string[]): string {
  return editConfig(source, document => {
    if (!isMap(document.get(record, true))) document.set(record, document.createNode({}));
    document.setIn([record, key], document.createNode([...items]));
  });
}

export function upsertYamlStringList(source: string, key: string, items: readonly string[]): string {
  return editConfig(source, document => document.set(key, document.createNode([...items])));
}

export function deleteYamlRecordEntry(source: string, record: string, key: string): string {
  return editConfig(source, document => {
    if (isMap(document.get(record, true))) document.deleteIn([record, key]);
  });
}

export function replaceYamlRecordStrings(source: string, record: string, entries: Readonly<Record<string, string>>): string {
  return patchYamlRoot(source, root => { root[record] = { ...entries }; });
}

export function upsertYamlScalar(source: string, key: string, value: Scalar): string {
  return editConfig(source, document => document.set(key, value));
}

export function patchYamlRoot(source: string, mutate: (root: Record<string, unknown>) => void): string {
  return editConfig(source, document => {
    const previous = (document.toJS() ?? {}) as Record<string, unknown>;
    const next = structuredClone(previous);
    mutate(next);
    syncYamlDocument(document, previous, next);
  });
}
